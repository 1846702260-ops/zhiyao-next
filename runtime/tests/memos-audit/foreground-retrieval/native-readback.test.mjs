// Real MemOS SQLite, native owner records and host LLM client, synthetic
// transport only. No external fetch, real user data or official host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const pkg=process.env.ZY_MEMORY_FILTER_PACKAGE;
test('actual isolated native MemOS retains fresh verified candidates, scopes owner, fences forget during slow filter and survives restart', {skip:!pkg}, async t=>{
 const homeDir=await mkdtemp(join(tmpdir(),'memos-foreground-owner-isolated-'));
 const originalFetch=globalThis.fetch;let network=0;
 globalThis.fetch=()=>{network++;throw Error('external fetch not allowed')};
 const imp=p=>import(pathToFileURL(join(pkg,p)));
 const {bootstrapMemoryCoreFull}=await imp('dist/core/pipeline/memory-core.js');
 const {resolveHome,loadConfig}=await imp('dist/core/config/index.js');
 const {registerHostLlmBridge}=await imp('dist/core/llm/host-bridge.js');
 const {scopedNativeRecall}=await imp('dist/adapters/deepseek-harness/provenance.js');
 const owner={agentKind:'deepseek-harness',profileId:'fixture-memory-owner'};
 const other={...owner,profileId:'fixture-foreign-owner'};
 const home=resolveHome(owner.agentKind,homeDir);
 const cfg=(await loadConfig(home,owner.agentKind)).config;
 let route='slow',calls=[],aborts=0,gate=null;
 const makeBridge=()=>registerHostLlmBridge({
   id:'synthetic-isolated-host-transport',
   foregroundRouteKey:()=>route,
   async complete({messages,signal}){
     const actual=route;calls.push(actual);
     const callback=()=>({text:JSON.stringify({ranked:[1,2,3],sufficient:true}),model:actual,durationMs:5});
     if(actual==='forget-race'){
       if(gate)gate();
       return new Promise((yes,no)=>{
         const timer=setTimeout(()=>yes(callback()),200);
         signal?.addEventListener('abort',()=>{aborts++;clearTimeout(timer);no(signal.reason)},{once:true});
       });
     }
     return new Promise((yes,no)=>{
       const timer=setTimeout(()=>yes(callback()),actual==='slow'?2600:5);
       signal?.addEventListener('abort',()=>{aborts++;clearTimeout(timer);no(signal.reason)},{once:true});
     });
   }
 });
 const start=async()=>{
   makeBridge();
   const result=await bootstrapMemoryCoreFull({agent:owner.agentKind,namespace:owner,home,config:{
      ...cfg,algorithm:{...cfg.algorithm,lightweightMemory:{...cfg.algorithm.lightweightMemory,enabled:true},
      retrieval:{...cfg.algorithm.retrieval,llmFilterEnabled:true,llmFilterMinCandidates:1}},
      embedding:{...cfg.embedding,provider:'not-configured'},llm:{...cfg.llm,provider:'host',model:'synthetic',maxRetries:0}
   },autoRecovery:false,initLogging:false});
   await result.core.init();return result.core;
 };
 let core=await start();t.after(async()=>{await core.shutdown();registerHostLlmBridge(null);globalThis.fetch=originalFetch;await rm(homeDir,{recursive:true,force:true})});
 const remember=(quote,n,namespace=owner)=>core.mutateOwnerMemory(namespace,{action:'remember',category:'preference',quote,source:{userText:quote,origin:'chat',sessionId:'synthetic-owner-thread',turn:n,messageId:'synthetic-native-msg-'+n,at:Date.now()+n}});
 const a=await remember('I like cobalt kite festivals',1);
 const b=await remember('I collect cobalt kite drawings',2);
 assert.ok(a.verified&&b.verified);
 const original=(await core.exportBundle()).traces.find(x=>x.id===a.id);
 const foreign={...original,id:'synthetic-foreign-1234',ownerProfileId:other.profileId,
   userText:'I like foreign cobalt kite collections',summary:'I like foreign cobalt kite collections'};
 await core.importBundle({version:1,exportedAt:Date.now(),traces:[foreign],policies:[],worldModels:[],skills:[]});
 const query=()=>({agent:owner.agentKind,namespace:owner,sessionId:'synthetic-owner-thread',query:'cobalt kite',reason:'turn_start',deadlineAt:Date.now()+3000,llmFilterMalformedRetries:0});
 let begin=performance.now();
 const first=await core.searchMemory(query());
 const firstMs=Math.round(performance.now()-begin);
 assert.equal(first.retrievalQuality.mode,'native-degraded',JSON.stringify(first.retrievalQuality));
 assert.equal(first.retrievalQuality.reason,'foreground-timeout');
 assert.equal(first.retrievalQuality.semanticVerified,false);
 assert.equal(calls.filter(x=>x==='slow').length,1);
 assert.ok(first.hits.some(h=>h.refId===a.id||h.refId===b.id),JSON.stringify(first.hits));
 assert.ok(first.hits.every(h=>h.refId!==foreign.id));
 const context=await scopedNativeRecall(core,first,owner,'synthetic-owner-thread');
 assert.ok(context.includes('cobalt kite'));assert.ok(!context.includes('foreign'));
 begin=performance.now();
 const second=await core.searchMemory(query());
 const secondMs=Math.round(performance.now()-begin);
 assert.equal(calls.filter(x=>x==='slow').length,1);
 assert.ok(secondMs < 1000,`second physical filter was not avoided: ${secondMs}ms`);
 assert.equal(second.retrievalQuality.reason,'recent-filter-unavailable');
 assert.ok(second.hits.some(h=>h.refId===a.id||h.refId===b.id));
 route='fast';
 const healthy=await core.searchMemory(query());
 assert.equal(calls.filter(x=>x==='fast').length,1);
 assert.equal(healthy.retrievalQuality.semanticVerified,true);
 route='forget-race';
 let started;const entered=new Promise(r=>started=r);gate=started;
 const inflight=core.searchMemory(query());await entered;
 const before=await core.listOwnerDurable(owner,{});const target=before.entries.find(x=>x.id===a.id);
 assert.ok(target);
 const removed=await core.forgetOwnerExact(owner,{id:target.id,expectedVersion:target.version,confirm:true});assert.equal(removed.verified,true);
 const raced=await inflight;
 assert.equal(raced.retrievalQuality.reason,'owner-source-changed');
 assert.equal(raced.hits.length,0);assert.equal(raced.injectedContext,'');
 route='fast';const fresh=await core.searchMemory(query());
 assert.ok(fresh.hits.every(h=>h.refId!==a.id&&h.refId!==foreign.id));
 assert.ok(fresh.hits.some(h=>h.refId===b.id));
 await core.shutdown();
 core=await start();
 const after=await core.searchMemory(query());
 assert.ok(after.hits.every(h=>h.refId!==a.id&&h.refId!==foreign.id));
 assert.ok(after.hits.some(h=>h.refId===b.id));
 assert.equal(network,0);assert.ok(aborts>=1);
 console.log(JSON.stringify({syntheticOwnerFixture:true,externalRequests:network,firstMs,secondMs,slowPhysical:calls.filter(x=>x==='slow').length,aborts,nativeEvidenceRetained:true,ownerAndTombstoneSafe:true,restart:true,routeHealthy:true}));
});
