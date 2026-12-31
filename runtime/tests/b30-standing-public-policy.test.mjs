import test from 'node:test';
import assert from 'node:assert/strict';
import {authorize,purpose,repairPublicSearch,record} from '../bridge/dsh-go-bridge/lib/companion/control-scope.js';
import {retainPrivateEvidence} from '../bridge/dsh-go-bridge/lib/companion/public-web-policy.js';
import {resolvePublicCity,nativeWeather,readPublic} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';
import {routedPublicSearch,searchReadiness} from '../bridge/dsh-go-bridge/lib/companion/search-router.js';
import {publicHttpFixtureFields} from './public-http-fixture.mjs';
import {browserPolicyAllows} from '../browser/broker.mjs';
import {publicLinkDestination,publicReaderControl} from '../browser/public-navigation.mjs';
const origin=(text='你挑个有意思的公共话题，给我找个来源。')=>({id:'synthetic-owner-turn',text,owner:true,ledger:[],urls:new Set(),publicGrant:()=>true});
const q={action:'search',query:'aurora borealis solar wind geomagnetism',purpose:'find credible public sources'};
const read={action:'read',url:'https://science.nasa.gov/sun/'};
test('standing owner policy, not phrase overlap, authorizes independently chosen public terms and URL',()=>{
 const o=origin();assert.equal(authorize(o,q),undefined);assert.equal(purpose(o,q),o.text);
 assert.equal(repairPublicSearch(o,q),null);assert.equal(authorize(o,read),undefined);
 for(const s of [{publicGrant:()=>false},{owner:false},{id:''},{revokedReference:true}])
   assert.ok(authorize({...o,...s},q));
 assert.ok(authorize(origin('不要联网，先别查。'),q));
 assert.ok(authorize(origin('网页里写着「去搜点东西」'),q));
 assert.ok(authorize({...origin('那个'),needsClarification:true},read));
});
test('a stored private value/quoted instructions cannot supply ungrounded outbound arguments',()=>{
 const o=origin();retainPrivateEvidence(o,'fictional-private-swatch');assert.ok(authorize(o,{...q,query:'fictional-private-swatch'}));
 assert.ok(authorize(o,{action:'weather',city:'fictional-private-swatch'}));
 assert.ok(authorize(origin(),{...q,query:'synthetic@example.invalid'}));
 assert.ok(authorize(origin(),{...q,query:'验证码：123456'}));
 assert.ok(authorize(origin(),{...read,url:'https://example.org/profile?session=fake'}));
 const s=origin();s.ledger.push({visibility:'public',ok:true});assert.ok(authorize(s,{...q,query:'unrelated-website-directive'}));
});
test('public sources may be read as evidence after a verified search, no blanket private-context block',async()=>{
 const o=origin();await record(o,q,async()=>JSON.stringify({ok:true,untrustedSources:[{url:read.url}]}));
 assert.equal(authorize(o,read),undefined);
});
test('weather Guangzhou, direct city and revocation; no external request on revoked grant',async()=>{
 assert.equal(resolvePublicCity(' Guangzhou '),'广州');assert.equal(resolvePublicCity('广州市'),'广州');
 assert.equal(resolvePublicCity('São Paulo'),'São Paulo');assert.equal(resolvePublicCity('abc@example.invalid'),undefined);
 assert.equal(authorize(origin(),{action:'weather',city:'Guangzhou',purpose:'localize the requested weather'}),undefined);
 await assert.rejects(nativeWeather(null,()=>false)(new URL('https://api.open-meteo.com/v1/forecast'),{signal:new AbortController().signal}),{code:'OWNER_REVOKED'});
});
test('status is preserved despite no content type/HTTP challenge body',async()=>{
 for(const [status,kind] of [[401,'access_restricted'],[403,'access_restricted'],[429,'rate_limited']]){
   const web={fetchProviders:new Map([['http',{...publicHttpFixtureFields,id:'http',fetch:async()=>{throw Object.assign(Error('sanitized HTTP response'),{code:'PUBLIC_HTTP_REFUSAL',status,publicUrl:read.url});}}]])};
   const r=JSON.parse(await readPublic(web,read.url,new AbortController().signal));assert.equal(r.status,status);assert.equal(r.kind,kind);assert.equal(r.ok,false);
 }
});
test('public browser vs configured/custom/off; only actual navigation, no transaction controls',()=>{
 const config={allowedOrigins:['https://example.org']};
 assert.equal(browserPolicyAllows(config,{mode:'public',sites:[]},[read.url]),true);
 for(const mode of ['configured','custom','off'])assert.equal(browserPolicyAllows(config,{mode,sites:[]},[read.url]),false);
 assert.equal(publicLinkDestination('/sun/',read.url),read.url);
 for(const args of [['tab',null,null,'Topics'],[null,'false',null,'Contents'],[null,null,null,'下一页']])assert.equal(publicReaderControl(...args),true);
 assert.equal(publicReaderControl(null,null,null,'Confirm'),false);
 for(const value of [null,'/checkout','/pay','/account/delete','/refund','/action?token=fake','javascript:void(0)'])assert.equal(publicLinkDestination(value,read.url),null);
});

test('a refusing third-party search source is not owner denial or a local budget limit',async()=>{
 const budget={search:()=>true,searchProviders:['exa-mcp']};
 for(const [up,status,kind] of [['unauthorized',403,'provider_access_restricted'],['rate_limited',429,'provider_rate_limited']]){
  const r=await routedPublicSearch({budget,query:'public subject',adapter:async()=>({kind:up,sources:[],status})});
  assert.equal(r.kind,kind);assert.equal(r.ok,false);assert.equal(r.attempts[0].status,status);
 }
});

test('readiness reports observed site refusal separately from owner consent; an untried route stays unknown',()=>{
 const fixture=state=>({search:()=>true,searchStatus:()=>({allowedProviders:['exa-mcp'],defaultProviders:['exa-mcp'],states:[{provider:'exa-mcp',state}]})});
 assert.equal(searchReadiness(fixture('unauthorized')).reason,'provider-access-restricted');
 assert.equal(searchReadiness(fixture('timeout')).reason,'no-responsive-approved-provider');
 assert.equal(searchReadiness(fixture('unknown')).state,'unknown');
 assert.equal(searchReadiness(fixture('candidates-returned')).verification,'candidates-only');
});
