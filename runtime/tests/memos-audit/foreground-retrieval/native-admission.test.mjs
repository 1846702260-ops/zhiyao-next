// Real pinned native filter modules; simulated route/transport only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const old=process.env.ZY_MEMORY_FILTER_BASELINE;
const candidate=process.env.ZY_MEMORY_FILTER_PACKAGE;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const log={warn(){},debug(){}};
const config={llmFilterEnabled:true,llmFilterMinCandidates:1,llmFilterMaxKeep:3};
const input=(ids=['a','b','c'])=>({query:'synthetic retrieval topic',ranked:ids.map((id,i)=>({
 candidate:{tier:'tier2',refKind:'trace',refId:id,summary:id,userText:id,agentText:'confirmed'},
 relevance:[1,.8,.1][i],score:[1,.8,.1][i]
}))});
const opts=(llm,signal,deadlineAt=Date.now()+500,timeoutMs=35)=>({llm,signal,log,config,deadlineAt,timeoutMs});
const load=async pkg=>{
 const filter=await import(pathToFileURL(join(pkg,'dist/core/retrieval/llm-filter.js')));
 const bridge=await import(pathToFileURL(join(pkg,'dist/core/llm/host-bridge.js')));
 return {...filter,...bridge};
};
function transport({delay=80, ignoreAbort=false}={}){
 let calls=0,aborts=0;let observed=[];
 return {
 get calls(){return calls},get aborts(){return aborts},get observed(){return observed},
 completeJson(_messages,options){
   calls++;observed.push({timeoutMs:options.timeoutMs,malformedRetries:options.malformedRetries});
   return new Promise((yes,no)=>{
     const timer=setTimeout(()=>yes({value:{ranked:[2],sufficient:true}}),delay);
     options.signal?.addEventListener('abort',()=>{aborts++;if(!ignoreAbort){clearTimeout(timer);no(options.signal.reason)}},{once:true});
   });
 }
 };
}
async function absoluteTimeoutProbe(filter,llm){
 const ctl=new AbortController();
 const timer=setTimeout(()=>ctl.abort(new DOMException('request deadline exceeded','TimeoutError')),12);
 const result=await filter(input(),opts(llm,ctl.signal));clearTimeout(timer);return result;
}
test('B28 reproduces absolute deadline false-cancellation and cold parallel duplicate; candidate fixes both', {skip:!old||!candidate}, async ()=>{
 const b=await load(old), n=await load(candidate);
 const a=transport({delay:90}), z=transport({delay:90});
 await absoluteTimeoutProbe(b.llmFilterCandidates,a);
 await absoluteTimeoutProbe(n.llmFilterCandidates,z);
 await b.llmFilterCandidates(input(),opts(a)); // old did not record aborted TimeoutError
 const next=await n.llmFilterCandidates(input(['fresh','other','unrelated']),opts(z));
 assert.equal(a.calls,2);assert.equal(z.calls,1);
 assert.equal(next.degradationReason,'recent-filter-unavailable');
 assert.deepEqual(next.kept.map(x=>x.candidate.refId),['fresh','other']);
 const x=transport({delay:65}),y=transport({delay:65});
 await Promise.all([b.llmFilterCandidates(input(),opts(x)),b.llmFilterCandidates(input(),opts(x))]);
 const results=await Promise.all([n.llmFilterCandidates(input(),opts(y)),n.llmFilterCandidates(input(),opts(y))]);
 assert.equal(x.calls,2);assert.equal(y.calls,1);
 assert.ok(results.some(x=>x.degradationReason==='in-flight'));assert.equal(y.observed[0].malformedRetries,0);
});
test('cooldown spans ordinary turns, still admits one recovery probe; cancellation and physical settlement fenced', {skip:!candidate}, async ()=>{
 const {llmFilterCandidates:filter}=await load(candidate);
 const realNow=Date.now;
 let offset=0;Date.now=()=>realNow()+offset;
 try {
   const a=transport({delay:80,ignoreAbort:true});
   await filter(input(),opts(a));
   const busy=await filter(input(),opts(a));
   assert.equal(busy.degradationReason,'in-flight');assert.equal(a.calls,1);
   // Simulate successive ordinary turns 20 seconds apart, no new timers.
   await wait(75);offset=20_000;
   const recent=await filter(input(),opts(a));assert.equal(recent.degradationReason,'recent-filter-unavailable');
   assert.equal(a.calls,1);
   offset=60_001;
   const recovered=await Promise.all([filter(input(),opts(a,undefined,Date.now()+500,200)),filter(input(),opts(a,undefined,Date.now()+500,200))]);
   assert.equal(a.calls,2);assert.ok(recovered.some(r=>r.outcome==='llm_filtered'));assert.ok(recovered.some(r=>r.degradationReason==='in-flight'));
   const good=await filter(input(),opts(a,undefined,Date.now()+500,200));assert.equal(good.kept[0].candidate.refId,'b');
   const b=transport({delay:50});
   const cancel=new AbortController();
   const pending=filter(input(),opts(b,cancel.signal,Date.now()+500,200));cancel.abort(new DOMException('owner cancelled','AbortError'));
   const cancelled=await pending;assert.equal(cancelled.degradationReason,'request-cancelled');
   assert.equal((await filter(input(),opts(b,undefined,Date.now()+500,200))).outcome,'llm_filtered');
   const tight=transport();
   const reserved=await filter(input(),opts(tight,undefined,Date.now()+100,80));
   assert.equal(reserved.degradationReason,'deadline-reserve');assert.equal(tight.calls,0);
 }finally{Date.now=realNow}
});
test('actual route-key generations isolate model health, and existing unbounded fast work can clear it without an extra scheduled call', {skip:!candidate}, async ()=>{
 const n=await load(candidate);let route='slow',generation=1,calls={};
 const bridge={id:'synthetic-native-route',foregroundRouteKey:()=>JSON.stringify([generation,route]),complete(){throw Error('not used')}};
 n.registerHostLlmBridge(bridge);
 const llm={provider:'host',completeJson:async(_m,{signal})=>{
   const active=route;calls[active]=(calls[active]??0)+1;
   const timer=active==='slow'?90:1;
   return new Promise((yes,no)=>{
      const id=setTimeout(()=>yes({value:{ranked:[2],sufficient:true}}),timer);
      signal?.addEventListener('abort',()=>{clearTimeout(id);no(signal.reason)},{once:true});
   });
 }};
 const f=n.llmFilterCandidates;
 try{
  await f(input(),opts(llm));assert.equal(calls.slow,1);
  route='fast';assert.equal((await f(input(),opts(llm))).outcome,'llm_filtered');assert.equal(calls.fast,1);
  route='slow';assert.equal((await f(input(),opts(llm))).degradationReason,'recent-filter-unavailable');
  // This is an independently authorized original unbounded call; not a
  // new queue or maintenance model call. Its actual latency proves recovery.
  assert.equal((await f(input(),{llm,log,config})).outcome,'llm_filtered');
  await f(input(),opts(llm));assert.equal(calls.slow,3);
  generation++;await f(input(),opts(llm));assert.equal(calls.slow,4);
 } finally {n.registerHostLlmBridge(null)}
});
test('bounded widened recall uses fresh scoped native ranking without another physical filter; unbounded retains semantic filtering', {skip:!candidate}, async()=>{
 const n=await load(candidate), llm=transport({delay:1});
 const first=await n.llmFilterCandidates(input(),opts(llm));assert.equal(first.outcome,'llm_filtered');
 const widened=await n.llmFilterCandidates(input(['fresh','new','unrelated']),{...opts(llm),deferReason:'widened-native-only'});
 assert.equal(llm.calls,1);assert.equal(widened.degradationReason,'widened-native-only');assert.equal(widened.kept[0].candidate.refId,'fresh');
 const deep=await n.llmFilterCandidates(input(),{...opts(llm),deadlineAt:undefined,deferReason:'widened-native-only'});assert.equal(llm.calls,2);assert.equal(deep.outcome,'llm_filtered');
});
