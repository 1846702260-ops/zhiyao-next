import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {createZyLifeGenerator} from '../bridge/dsh-go-bridge/lib/zy-life/generator.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {probeOwnerMemory,recallOwnerMemory} from '../bridge/dsh-go-bridge/lib/zy-life/owner-memory.js';
import {createIdeaSignalProbe,createIdeaEngine} from '../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLife} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';

const own={ownerAgentKind:'deepseek-harness',ownerProfileId:'fixture-owner'};
const foreign={ownerAgentKind:'deepseek-harness',ownerProfileId:'other-fixture'};
const row=(id,summary,owner=own)=>({id,summary,userText:summary,tags:['zy:src:owner','zy:scope:durable','zy:msg:synthetic-owner-event'],ts:1234,...owner});
const hit=(id,snippet,owner=own,extra={})=>({refKind:'trace',refId:id,snippet,score:.88,...owner,...extra});
const old='主人偏好先看完整来源证据，再决定是否升级。';
const corrected='主人已纠正：只比较稳定版，预发行版本不再主动推荐。';
async function fixture(t){
  const state={agent:'deepseek-harness',profile:'fixture-owner',rows:[row('trace-1',old)],listUnavailable:false,hits:[hit('trace-1',old)],calls:[],onSearch:null};
  const server=createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost');state.calls.push({path:u.pathname,params:u.searchParams});
    let data;
    if(u.pathname==='/api/v1/health')data={namespace:{agentKind:state.agent,profileId:state.profile}};
    else if(u.pathname==='/api/v1/traces'){data={traces:state.rows,total:state.rows.filter(r=>r.ownerAgentKind===u.searchParams.get('ownerAgentKind')&&r.ownerProfileId===u.searchParams.get('ownerProfileId')).length};if(state.listUnavailable){res.statusCode=503;data={};}}
    else if(u.pathname.startsWith('/api/v1/traces/')){data=state.rows.find(r=>r.id===decodeURIComponent(u.pathname.split('/').at(-1)));if(!data){res.statusCode=404;data={};}}
    else if(u.pathname==='/api/v1/memory/search') {data={hits:state.hits};state.onSearch?.();}
    else{res.statusCode=404;data={};}
    res.setHeader('content-type','application/json');res.end(JSON.stringify(data));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {state,memosUrl:`http://127.0.0.1:${server.address().port}`};
}
const searchCount=s=>s.calls.filter(c=>c.path==='/api/v1/memory/search').length;
const noChat=()=>({available:false,items:[],evidenceIds:[]});
const selection={provider:'isolated',model:'synthetic'};
const proposal=(ref,title='按主人纠正整理稳定版核验清单')=>({title,description:'根据主人已经明确纠正的偏好，整理已证实资料，标出待核项。',proposalType:'work',category:'工程',topic:'版本核验',deliverable:'稳定版发布核验清单',firstStep:'检索正式发行的公开资料',whyNow:'最新主人偏好发生变化',whyRelevant:'符合主人对稳定版的明确要求',constraints:['只读核验'],requiredCapabilities:['work'],evidenceRefs:[{kind:'memory',id:ref}],feasibility:'ready',scores:{personalRelevance:.9,expectedBenefit:.9,timeliness:.8,novelty:.8,goalAlignment:.4,uncertainty:.1,attentionCost:.1}});

test('native owner revision probe is deterministic, scoped, no semantic call, correction/deletion changes signal',async t=>{
  const {state,memosUrl}=await fixture(t);
  const a=await probeOwnerMemory({memosUrl});assert(a.available);assert.equal(a.mode,'signal');
  assert.equal(a.memoryFingerprint,(await probeOwnerMemory({memosUrl})).memoryFingerprint);
  state.rows.push(row('foreign-only','别人的变化',foreign));
  assert.equal(a.memoryFingerprint,(await probeOwnerMemory({memosUrl})).memoryFingerprint);
  state.rows[0]=row('trace-1',corrected);
  const b=await probeOwnerMemory({memosUrl});assert.notEqual(a.memoryFingerprint,b.memoryFingerprint);
  state.rows=state.rows.slice(1);
  const c=await probeOwnerMemory({memosUrl});assert.notEqual(b.memoryFingerprint,c.memoryFingerprint);
  assert.equal(searchCount(state),0);
  assert(state.calls.filter(c=>c.path.endsWith('/traces')).every(c=>c.params.get('ownerAgentKind')==='deepseek-harness'&&c.params.get('ownerProfileId')==='fixture-owner'&&c.params.get('includeTotal')==='true'));
  assert.equal(JSON.stringify(c).includes(corrected),false,'probe does not retain content');
});

test('semantic recall includes only positively verified native owner IDs, never foreign, missing owner, hub or raw secret',async t=>{
  const {state,memosUrl}=await fixture(t);
  state.rows=[row('trace-1',corrected)];state.hits=[hit('trace-1',corrected+' 密钥=FixtureSecretNotPublic123'),hit('foreign','他人的内容被污染',foreign),hit('unknown','身份无法识别',{}),hit('hub','共享资料不属于本地主人',own,{shareScope:'hub'}),hit('trace-1',corrected)];
  const v=await recallOwnerMemory({memosUrl,query:'版本发布'});
  assert(v.available);assert.deepEqual(v.hits.map(x=>x.id),['mem-trace-trace-1']);
  assert.match(v.hits[0].snippet,/稳定版/);assert(!v.hits[0].snippet.includes('FixtureSecretNotPublic123'));
  assert.equal(searchCount(state),1);
  state.onSearch=()=>{state.profile='other-fixture';};
  assert.equal((await recallOwnerMemory({memosUrl,query:'版本发布'})).reason,'memos-subject-changed');
});

test('pinned MemOS bare hit is supported only after actual native-detail owner readback',async t=>{
  const {state,memosUrl}=await fixture(t);
  state.rows=[row('trace-1',corrected),row('trace-foreign','他人资料',foreign)];
  state.hits=[hit('trace-1',old,{}),hit('trace-foreign','他人资料',{}),hit('missing','已删除资料',{})];
  const result=await recallOwnerMemory({memosUrl,query:'主人版本偏好'});
  assert.deepEqual(result.hits.map(h=>h.id),['mem-trace-trace-1']);
  assert.match(result.hits[0].snippet,/只比较稳定版/);assert(!result.hits[0].snippet.includes('完整来源'));
  assert.equal(state.calls.filter(c=>c.path.startsWith('/api/v1/traces/')).length,3);
});

test('changed/revoked trusted subject and stale revision do not semantic search',async t=>{
  const {state,memosUrl}=await fixture(t);
  const a=await probeOwnerMemory({memosUrl});
  state.rows[0]=row('trace-1',corrected);
  assert.equal((await recallOwnerMemory({memosUrl,query:'版本发布',expectedProbe:a})).reason,'memos-signal-changed');
  state.agent='other-agent';
  assert.equal((await recallOwnerMemory({memosUrl,query:'版本发布'})).reason,'memos-subject-unverified');
  assert.equal(searchCount(state),0);
  assert.equal((await probeOwnerMemory({memosUrl:'https://example.invalid/'})).reason,'memos-url-not-local');
});

test('real idea generation calls native semantic recall once after admission, follows owner correction and stable reference',async t=>{
  const {state,memosUrl}=await fixture(t);
  const signalProbe=createIdeaSignalProbe({memosUrl,contextLoader:noChat});
  const a=await signalProbe({instruction:'关注发布版本'});
  const b=await signalProbe({instruction:'关注发布版本'});
  assert.equal(a.memoryFingerprint,b.memoryFingerprint);assert.equal(searchCount(state),0);
  let input;
  const engine=createIdeaEngine({memosUrl,callModel:async a=>{input=a.input;a.state.calls++;return JSON.stringify({proposals:[proposal(input.memories[0].id)]});}});
  const dir=mkdtempSync(join(tmpdir(),'a1-owner-memory-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=createZyStore({filePath:join(dir,'state.json')});
  let inspect='unknown';
  const life=createZyLife({store,ideaGenerator:engine,signalProbe,ideaCapabilities:[{id:'work',available:true}],modelInspector:{inspect:async sel=>({configured:true,selection:sel,available:true,costClass:inspect})}});
  await life.updateSchedule({growthModelSelection:selection,budget:{maxModelUnitsPerDay:6}});
  await assert.rejects(()=>life.generateIdeas({requestId:'not-approved'}),e=>e.code==='zy/model-cost-unknown');
  assert.equal(searchCount(state),0,'rejected growth cannot invoke semantic memory');
  inspect='free';
  state.rows[0]=row('trace-1',corrected);state.hits=[hit('trace-1',corrected)];
  const one=await life.generateIdeas({requestId:'owner-approved',intent:'关注发布版本'});
  assert.equal(one.ideas.length,1);assert.equal(searchCount(state),1);
  assert.equal(input.memories[0].snippet,corrected);assert.equal(input.memories[0].id,'mem-trace-trace-1');
  assert(one.ideas[0].evidenceRefs.some(r=>r.id==='mem-trace-trace-1'&&typeof r.version==='string'));
  const again=await life.generateIdeas({requestId:'owner-approved',intent:'关注发布版本'});
  assert.equal(again.deduplicated,true);assert.equal(searchCount(state),1,'idempotent replay never performs semantic recall');
});

test('concurrent memory correction removes stale proposals after actual call, does not silently retry',async t=>{
  const {state,memosUrl}=await fixture(t);
  const probe=createIdeaSignalProbe({memosUrl,contextLoader:noChat});
  const before=await probe({instruction:'关注发布版本'});
  let modelCalls=0;
  const engine=createIdeaEngine({memosUrl,callModel:async a=>{a.state.calls++;modelCalls++;state.rows[0]=row('trace-1',corrected);return JSON.stringify({proposals:[proposal(a.input.memories[0].id)]});}});
  const output=await engine({modelSelection:selection,instruction:'关注发布版本',inputProbe:before,maxItems:1});
  assert.equal(modelCalls,1);assert.equal(searchCount(state),1);
  assert.equal(output.proposals.length,0);assert.equal(output.memoryRefs.length,0);
  assert.equal(output.memory.reason,'memos-signal-changed');assert.equal(output.budgetUsed,1);
});


test('scheduled unchanged Feed recheck with native memory configured never invokes semantic recall',async t=>{
  const {state,memosUrl}=await fixture(t);
  const now=()=>Date.parse('2026-12-29T00:00:00Z');
  const xml='<rss><channel><item><title>稳定版公告</title><link>https://example.org/news/release</link><description>正式发行公告。</description></item></channel></rss>';
  const sha=x=>createHash('sha256').update(x).digest('hex');
  const url='https://example.org/feed.xml';let reads=0;
  // Deterministic public feed document fixture: no external network. The
  // actual generator's strict transport construction + known-URL policy run.
  const provider={id:'http',limits:{maxResponseBytes:1024*1024},followAndRead(){},requestOnce(){},readCapped(){},async fetch(request){reads++;assert.equal(request.url,url);return {statusCode:200,truncated:false,url,body:{kind:'xml',content:xml}};}};
  const gen=createZyLifeGenerator({memosUrl,now,webCtx:{get:key=>key==='web'?{selectFetchProvider:()=>provider}:null}});
  const feedback={liked:[],disliked:[]};const instruction='关注稳定版';
  const fp=(await probeOwnerMemory({memosUrl})).memoryFingerprint;
  const args={instruction,feedback,modelSelection:selection,trigger:'schedule',sources:[{url,kind:'rss',fingerprint:sha(xml)}],previousDiscovery:{at:now(),signal:sha(JSON.stringify([instruction,[],feedback,[],fp,selection]))}};
  const r=await gen(args);assert.equal(r.unchanged,true);assert.equal(r.usage.calls,0);assert.equal(reads,1);assert.equal(searchCount(state),0);
  // A real change opens actual semantic lookup and then the normal model
  // preparation path; this fixture deliberately has no generation model.
  state.rows[0]=row('trace-1',corrected);
  await assert.rejects(gen(args),e=>e.code==='LLM_UNAVAILABLE'&&e.zyUsage?.diagnostic?.physicalAdmission===false);assert.equal(searchCount(state),1);
});


test('approved generation can still recall after local trace-list failure with separately verified owner',async t=>{
  const {state,memosUrl}=await fixture(t);state.listUnavailable=true;
  const probe=createIdeaSignalProbe({memosUrl,contextLoader:noChat});
  const before=await probe({instruction:'主人版本偏好'});assert.equal(before.memory.available,false);assert(before.memory.owner);
  assert.equal(searchCount(state),0);
  const engine=createIdeaEngine({memosUrl,callModel:async a=>{a.state.calls++;return JSON.stringify({proposals:[proposal(a.input.memories[0].id)]});}});
  const result=await engine({modelSelection:selection,instruction:'主人版本偏好',inputProbe:before,maxItems:1});
  assert.equal(result.proposals.length,1);assert.equal(searchCount(state),1);
});
