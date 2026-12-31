import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBudget} from '../plugins/zy-research-budget/index.mjs';
import {ownerPolicy} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
import {routedPublicSearch,selectedSearchRoutes,searchReadiness} from '../bridge/dsh-go-bridge/lib/companion/search-router.js';
const ids=['exa-mcp','tavily-keyless','bing-rss'];
const query='Python 3.14 free threaded PEP 779';
const source={url:'https://peps.python.org/pep-0779/',title:'PEP 779 Python 3.14 free threaded',summary:'Official Python free threaded support proposal'};
function fixture(t,env={}){
 const dir=mkdtempSync(join(tmpdir(),'search-route-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 let clock=Date.UTC(2026,11,30);const budgetDir=join(dir,'budget');
 const make=extra=>createBudget({dir:budgetDir,env:{ZY_SEARCH_MIN_GAP_MS:'0',...env,...extra},now:()=>clock});
 const policy=()=>ownerPolicy(dir);
 let budget=make();
 return {budgetDir,dir,make,policy,budget,advance:ms=>clock+=ms,read:()=>JSON.parse(readFileSync(join(budgetDir,'state.json'),'utf8'))};
}
const ok=()=>({kind:'returned',sources:[source],physicalRequests:1,searchRequests:1,status:200});
test('previous implicit ledger and policy migrate without fabricated owner choice, counts or model mutations',t=>{
 const f=fixture(t);f.budget.search('prior','bing-rss');const previous=f.read();
 delete previous.searchDefaultProviders;delete previous.searchObservations;writeFileSync(join(f.budgetDir,'state.json'),JSON.stringify(previous));
 const p=f.policy();p.update({...p.snapshot(),rules:'synthetic preserved'});const old=p.snapshot();delete old.searchProviders;writeFileSync(join(f.dir,'zy-owner-policy.json'),JSON.stringify(old));
 const b=f.make(),policy=f.policy();
 assert.deepEqual(b.searchDefaults,ids);assert.equal(policy.snapshot().searchProviders,null);assert.equal(policy.snapshot().rules,'synthetic preserved');
 assert.deepEqual(b.snapshot().totals,{searchesTotal:1,tasksTotal:0,reviewsTotal:0});assert.equal(f.read().searchDefaultProviders,undefined);
 assert.deepEqual(selectedSearchRoutes(b,policy).selectedProviders,ids);assert.equal(searchReadiness(b,policy).state,'unknown');
 assert.equal(b.search('new','exa-mcp'),true);assert.deepEqual(f.make().searchDefaults,ids);
 assert.equal(f.read().searchesTotal,2);assert.equal(f.read().schemaVersion,previous.schemaVersion);
});
test('explicit host route, old custom SearXNG, owner exact order and old client omissions persist across restart',t=>{
 const f=fixture(t,{ZY_SEARCH_PROVIDERS:'bing-rss,tavily-keyless'});
 const p=f.policy(),b=f.budget;assert.deepEqual(b.searchDefaults,['bing-rss','tavily-keyless']);
 p.update({...p.snapshot(),searchProviders:['tavily-keyless','bing-rss']});const oldClient=p.snapshot();delete oldClient.searchProviders;
 p.update({...oldClient,chatAutoReasoning:true});
 assert.deepEqual(selectedSearchRoutes(f.make(),f.policy()).selectedProviders,['tavily-keyless','bing-rss']);
 p.update({...p.snapshot(),searchProviders:[]});assert.deepEqual(selectedSearchRoutes(b,p).selectedProviders,[]);
 p.update({...p.snapshot(),searchProviders:null});assert.deepEqual(selectedSearchRoutes(b,p).selectedProviders,['bing-rss','tavily-keyless']);
 const s=fixture(t,{ZY_SEARXNG_URL:'http://127.0.0.1:9999'});assert.deepEqual(s.budget.searchDefaults,['searxng','bing-rss']);
 const bad=f.make({ZY_SEARCH_PROVIDERS:'exa-mcp,paid-unknown'});assert.deepEqual(bad.searchDefaults,[]);assert.equal(bad.search('forbidden','exa-mcp'),false);
});
test('same native ledger pays one semantic attempt each, HTTP200 weak does not terminate, 429 cooldown skips across restart',async t=>{
 const f=fixture(t),seen=[],p=f.policy(),b=f.budget;
 const adapter=async(id)=>{seen.push(id);return id==='exa-mcp'?{kind:'rate_limited',status:200,physicalRequests:4,searchRequests:1,retryAfterMs:90000,sources:[]}:
   id==='tavily-keyless'?{kind:'returned',sources:[{url:'https://example.org/banana',title:'Banana harvest',summary:'fruit'}],physicalRequests:1,searchRequests:1}:ok();};
 const r=await routedPublicSearch({budget:b,policy:p,query,adapter});assert.equal(r.kind,'ok');assert.equal(r.provider,'bing-rss');assert.deepEqual(seen,ids);
 assert.deepEqual(r.attempts.map(x=>x.kind),['rate_limited','irrelevant','returned']);assert.equal(r.attempts[0].physicalRequests,4);
 assert.equal(f.read().searchesTotal,3);
 const again=await routedPublicSearch({budget:f.make(),policy:f.policy(),query,adapter});assert.equal(again.kind,'ok');
 assert.deepEqual(seen,[...ids,'tavily-keyless','bing-rss']);assert.equal(again.attempts[0].reason,'provider_cooldown');assert.equal(f.read().searchesTotal,5);
});
test('selected []/invalid/private/revoked/STOP do not send queries; explicit selected provider cannot fallback to unselected',async t=>{
 const f=fixture(t),b=f.budget,p=f.policy(),never=()=>assert.fail('external search forbidden');
 p.update({...p.snapshot(),searchProviders:[]});
 assert.equal((await routedPublicSearch({budget:b,policy:p,query,adapter:never})).kind,'unauthorized');
 p.update({...p.snapshot(),searchProviders:['tavily-keyless']});
 assert.equal((await routedPublicSearch({budget:b,policy:p,query:'私人地址资料',adapter:never})).kind,'invalid_query');
 assert.equal((await routedPublicSearch({budget:b,policy:p,query,allow:()=>false,adapter:never})).kind,'unauthorized');
 const r=await routedPublicSearch({budget:b,policy:p,query,adapter:async id=>{assert.equal(id,'tavily-keyless');return {kind:'empty',sources:[]};}});
 assert.equal(r.kind,'no_results');assert.equal(f.read().searchesTotal,1);assert.deepEqual(r.attempts.map(x=>x.provider),['tavily-keyless']);
 writeFileSync(join(f.budgetDir,'STOP'),'');assert.equal((await routedPublicSearch({budget:b,policy:p,query,adapter:never})).kind,'unauthorized');
});
test('revocation after first attempt returns no private stale result and never falls back; semantic weak is unverified only',async t=>{
 const f=fixture(t),p=f.policy();let calls=0;
 const r=await routedPublicSearch({budget:f.budget,policy:p,query,adapter:async()=>{calls++;p.update({...p.snapshot(),searchProviders:[]});return ok();}});
 assert.equal(calls,1);assert.equal(r.kind,'unauthorized');assert.equal(r.sources.length,0);
 p.update({...p.snapshot(),searchProviders:['exa-mcp']});
 const weak=await routedPublicSearch({budget:f.budget,policy:p,query:'公开春节假期',adapter:async()=>ok()});
 assert.equal(weak.kind,'weak_results');assert.equal(weak.quality,'unverified-leads');
});
test('revoke during admitted local pacing never debits another search or sends fallback',async t=>{
 let allow=true,calls=0,admissions=0;const budget={searchProvider:'bing-rss',search:()=>true,searchAdmission:()=>{admissions++;return {ok:false,reason:'min_gap',retryAfterMs:60}}};
 const timer=setTimeout(()=>allow=false,10);t.after(()=>clearTimeout(timer));
 const r=await routedPublicSearch({budget,query,allow:()=>allow,adapter:()=>calls++});
 assert.equal(r.kind,'unauthorized');assert.equal(calls,0);assert.equal(admissions,1);
});

test('same-turn parallel tool calls reserve local slots before async admission',async t=>{
 const f=fixture(t);let admit=0,physical=0;
 const budget={searchProvider:'bing-rss',search:()=>true,searchAdmission:async()=>{admit++;await new Promise(r=>setTimeout(r,30));return {ok:true};}};
 const shared={searchCount:0};
 const run=()=>routedPublicSearch({budget,query,origin:shared,maxAttempts:1,adapter:async()=>{physical++;return ok();}});
 const both=await Promise.all([run(),run()]);
 assert.deepEqual(both.map(x=>x.kind).sort(),['ok','rate_limited']);assert.equal(shared.searchCount,1);assert.equal(shared.searchPending,0);assert.equal(admit,1);assert.equal(physical,1);
});
