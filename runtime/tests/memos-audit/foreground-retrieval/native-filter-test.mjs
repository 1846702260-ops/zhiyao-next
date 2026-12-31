// Run original and staged native MemOS modules, not a reimplementation.
// All inputs and the in-memory model are synthetic.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
const [before,after]=process.argv.slice(2);assert.ok(before&&after);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function scenario(root,improved){
 const {llmFilterCandidates: filter}=await import(pathToFileURL(join(resolve(root),'dist/core/retrieval/llm-filter.js')));
 const config={llmFilterEnabled:true,llmFilterMinCandidates:1,llmFilterMaxKeep:2};
 let n=0,aborts=0,delay=70;
 const llm={completeJson:async(_messages,{signal})=>{n++;return new Promise((yes,no)=>{
   const timer=setTimeout(()=>yes({value:{ranked:[2]},sufficient:true}),delay);
   signal?.addEventListener('abort',()=>{clearTimeout(timer);aborts++;no(signal.reason)},{once:true});
 });}};
 const probe=(llmClient=llm,ids=['one','two','low'],bounded=true)=>filter({query:'synthetic calibration',ranked:ids.map((id,i)=>({candidate:{tier:'tier2',refKind:'trace',summary:id,agentText:'verified',traceId:id},relevance:[1,.85,.1][i]}))},
   {llm:llmClient,log:{debug(){},warn(){}},config,...(bounded?{timeoutMs:25,deadlineAt:Date.now()+500}:{})});
 const ms=[],out=[];
 for(let i=0;i<3;i++){const t=performance.now();const r=await probe();ms.push(Math.round(performance.now()-t));out.push(r.kept.map(x=>x.candidate.traceId));}
 assert.deepEqual(out,Array(3).fill(['one','two']));
 assert.equal(n,improved?1:3);
 const initialCalls=n;
 if(improved){
   // No cached results or texts. Changed/revoked candidates are not reinserted.
   const fresh=await probe(llm,['replacement','other','low']);assert.deepEqual(fresh.kept.map(x=>x.candidate.traceId),['replacement','other']);assert.equal(n,1);
   assert.equal(aborts,1);
   // Separate model client unaffected by the unhealthy route.
   const fast={completeJson:async()=>({value:{ranked:[2],sufficient:true}})};
   assert.equal((await probe(fast)).kept[0].candidate.traceId,'two');
   // Background / explicit unbounded retrieval stays able to use full filtering.
   delay=1;assert.equal((await probe(llm,undefined,false)).kept[0].candidate.traceId,'two');assert.equal(n,2);
   // Existing fast unbounded filter proves recovery without another scheduled call.
   const [a,b]=await Promise.all([probe(),probe()]);assert.equal(n,3);assert.ok([a,b].some(x=>x.outcome==='llm_filtered'));assert.ok([a,b].some(x=>x.outcome==='llm_failed_safe_cutoff'));
   assert.equal((await probe()).kept[0].candidate.traceId,'two');assert.equal(n,4);
 }
 return {initialCalls,ms,outcomes:out.length,aborts};
}
console.log(JSON.stringify({baseline:await scenario(before,false),candidate:await scenario(after,true),scope:'real-native-filter, synthetic latency, no actual provider'}));
