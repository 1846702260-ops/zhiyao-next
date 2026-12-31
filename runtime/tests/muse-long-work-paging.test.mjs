import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveTaskStatus,locateTaskTurn,proveTaskTurnWindow,createMuseTaskRoutes} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
const pid='muse-native-exact-prompt',other='other-prompt';
const msg=(seq,id)=>({seq,type:'user/message',data:{id,source:{kind:'plugin:dsh-go-bridge'}}});
const spl=(seq,id)=>({seq,type:'agent/inbox/spliced',data:{inserted:[{id,source:{kind:'plugin:dsh-go-bridge'}}]}});
const start=(seq,turn)=>({seq,type:'turn/start',data:{turn}});
const end=(seq,turn)=>({seq,type:'turn/end',data:{turn,reason:{kind:'completed'}}});
const state={active:true,running:false,queue:[],pendingInput:[],cursor:12};
test('saved anchor absent cannot borrow a later turn even if native idle and completed',()=>{
 const result=deriveTaskStatus({state,events:[start(10,2),msg(11,other),end(12,2)],promptRequestId:pid,anchorSeq:4});
 assert.equal(result.status,'pending');assert.equal(result.outcome,'state_unavailable');assert.equal(result.native.turn,null);assert.equal(result.native.endSeq,null);
});
test('actual committed prompt selects its own later queued turn, not preceding unrelated turn',()=>{
 const es=[spl(4,pid),start(5,1),msg(6,other),end(7,1),start(8,2),msg(9,pid),{seq:10,type:'step/end',data:{turn:2}},end(11,2),start(12,3)];
 const loc=locateTaskTurn(es,pid);assert.equal(loc.anchorSeq,4);assert.equal(loc.turn,2);assert.equal(loc.end.seq,11);
 const w={events:es,integrity:true,earliest:4,cursor:12};
 assert.equal(proveTaskTurnWindow(w,pid,4),true);
 for(const damaged of [{...w,integrity:false},{...w,earliest:5},{...w,events:es.filter(e=>e.seq!==10)},{...w,events:es.filter(e=>e.seq!==9)},{...w,events:[...es.slice(0,6),es[5],...es.slice(6)]}])
   assert.equal(proveTaskTurnWindow(damaged,pid,4),false);
 const r=deriveTaskStatus({state:{...state,running:true,pendingInput:['other-approval']},events:es,promptRequestId:pid,anchorSeq:4});
 assert.equal(r.status,'completed');assert.equal(r.native.turn,2);assert.deepEqual(r.pendingInput,[]);
});
test('exact queued request and original approval state remain truthful',()=>{
 const r=deriveTaskStatus({state:{...state,running:true,queue:[{source:{kind:'plugin:dsh-go-bridge'},id:pid}]},events:[start(10,2)],promptRequestId:pid,anchorSeq:4});
 assert.equal(r.status,'pending');assert.equal(r.outcome,null);
 const a=deriveTaskStatus({state:{...state,running:true,pendingInput:['actual-approval']},events:[spl(4,pid),start(5,1),msg(6,pid)],promptRequestId:pid,anchorSeq:4});
 assert.equal(a.status,'waiting_approval');assert.equal(a.native.turn,1);
});

test('owner GET caches proven idle terminal, does not re-page on same cursor or a later running turn; regressed cursor invalidates',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const dir=await mkdtemp(join(tmpdir(),'zy-long-work-status-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 let cursor=10,running=false,pageReads=0,backReads=0;
 let log=[{seq:0,type:'permission/preset'},spl(1,pid),start(2,1),msg(3,pid),{seq:4,type:'step/start',data:{turn:1}},{seq:5,type:'step/end',data:{turn:1}},{seq:6,type:'step/start',data:{turn:1}},{seq:7,type:'assistant/message',data:{turn:1,message:{content:[{type:'text',text:'actual result'}]}}},{seq:8,type:'step/end',data:{turn:1}},{seq:9,type:'workspace/changes',data:{turn:1}},end(10,1)];
 const ctl={state:async()=>({cursor,active:true,running,queue:[],pendingInput:[]}),events:async({beforeSeq,throughSeq})=>{
  pageReads++;if(beforeSeq!==undefined)backReads++;
  const n=beforeSeq??cursor+1,cut=throughSeq??cursor,available=log.filter(e=>e.seq<n&&e.seq<=cut),chunk=available.slice(-4);
  return {cursor:cut,records:chunk.map(event=>({event})),hasMore:available.length>chunk.length};
 }};
 const routes=createMuseTaskRoutes({get:n=>n==='sessionController'?ctl:undefined},{filePath:join(dir,'tasks.json'),send:(res,status,body)=>Object.assign(res,{status,body})});
 const taskId='test-long-task',row={taskId,key:'test-long-key',requestId:'owner-long-1',chat:{sessionId:'owner-chat'},work:{sessionId:'native-work',promptRequestId:pid,created:true},goal:'synthetic long task',title:'synthetic',standardWork:true,nativePromptDurable:true,phase:'submitted',anchorSeq:1,acceptedAtMs:1000,createdAtMs:1000,updatedAtMs:1000,stateSeq:1,lastStatus:'pending'};
 await routes.index.mutate(d=>d.tasks.push(row));
 const get=async()=>{const path='/dsh-go/v1/muse/tasks/'+taskId,res={};await routes.handle({method:'GET',url:path},res,path,new URL('http://invalid'+path));assert.equal(res.status,200);return res.body.task;};
 const first=await get();assert.equal(first.status,'completed');assert.equal(first.native.endSeq,10);assert.ok(backReads>0);
 const reads=pageReads,backs=backReads;assert.equal((await get()).status,'completed');assert.equal(pageReads,reads);
 cursor=13;running=true;log.push(start(11,2),msg(12,other),{seq:13,type:'step/start',data:{turn:2}});
 const later=await get();assert.equal(later.status,'completed');assert.equal(later.native.endSeq,10);assert.equal(backReads,backs);
 cursor=0;running=false;
 const restored=await get();assert.equal(restored.outcome,'state_unavailable');assert.equal(restored.native.endSeq,null);
});
