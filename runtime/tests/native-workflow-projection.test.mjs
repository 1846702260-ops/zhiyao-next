import test from 'node:test';
import assert from 'node:assert/strict';
import {initWorkflowProjection,applyWorkflowProjection,nativeWorkflowTaskId,readNativeWorkflowTasks} from '../bridge/dsh-go-bridge/lib/companion/native-workflow-projection.js';
const parent='main-chat-test',child='child-1',callId='call-1',jobId='workflow-1',runId='run-1';
const fold=(es,header={id:parent,agentPreset:'dsh-go-companion'},inherit=0)=>es.reduce((s,e)=>applyWorkflowProjection(s,e),initWorkflowProjection(header,inherit));
const ev=(seq,type,data)=>({seq,type,data});
const owner=ev(2,'user/message',{id:'owner-message',role:'user',source:{kind:'user',rpcId:'rpc-real',principal:{kind:'owner',id:'owner'}},content:[{type:'text',text:'private synthetic owner text'}]});
const call=ev(3,'tool/call',{turn:1,callId,name:'workflow',arguments:JSON.stringify({meta:{name:'run-test'},script:'private synthetic script',run_in_background:true})});
const start=ev(4,'tool-workflow/run-start',{runId,name:'run-test'});
const job=ev(5,'job/registered',{owner:parent,kind:'workflow',jobId,label:'run-test',toolCall:{callId,rootCallId:callId},startedAt:1000});
const childStart=ev(6,'tool-workflow/agent-start',{runId,seq:1,childId:child,label:'synthetic report'});
const childEnd=ev(10,'tool-workflow/agent-end',{runId,seq:1,outcome:'completed'});
const finished=ev(12,'job/settled',{owner:parent,kind:'workflow',jobId,toolCall:{callId,rootCallId:callId},status:'completed',finishedAt:2000,producerReported:true});
test('exact native owner call and synchronous run/job pair; subsequent child events survive owner turn end without synthetic approval or raw payload',()=>{
 const s=fold([ev(1,'turn/start',{turn:1}),owner,call,start,job,childStart,ev(7,'turn/end',{turn:1}),ev(8,'turn/start',{turn:2}),ev(9,'user/message',{...owner.data,id:'different-owner-msg'}),childEnd,finished]);
 assert.equal(s.runs.length,1);assert.equal(s.runs[0].ownerMessageId,'owner-message');assert.equal(s.runs[0].children[0].outcome,'completed');assert.equal(s.runs[0].jobState,'completed');assert.equal(s.runs[0].children[0].childId,child);assert(!JSON.stringify(s).includes('private synthetic'));
});
test('foreground, manual standard, nested/forked, guest, foreign job, ambiguous nonadjacent run, and wrong root call do not become Work tasks',()=>{
 const base=[ev(1,'turn/start',{turn:1}),owner,call,start];
 for(const bad of [
  [...base.slice(0,2),{...call,data:{...call.data,arguments:JSON.stringify({meta:{name:'run-test'},run_in_background:false})}},start,job,childStart],
  [...base,{...job,data:{...job.data,kind:'bash'}},childStart],
  [...base,{...job,data:{...job.data,owner:'other'}},childStart],
  [...base,{...job,data:{...job.data,toolCall:{callId,rootCallId:'other'}}},childStart],
  [...base,{...job,seq:6},{...childStart,seq:7}],
  [base[0],{...owner,data:{...owner.data,source:{...owner.data.source,principal:{kind:'guest',id:'guest'}}}},call,start,job,childStart],
  [base[0],owner,call,ev(4,'tool-workflow/run-start',{runId:'other-run',name:'other-name'}),job,childStart]
 ])assert.equal(fold(bad).runs.length,0);
 assert.equal(fold([...base,job,childStart],{id:parent,agentPreset:'standard'}).runs.length,0);
 assert.equal(fold([...base,job,childStart],{id:parent,agentPreset:'dsh-go-companion',parentSession:'another'}).runs.length,0);
 assert.equal(fold([...base,job,childStart],undefined,1).runs.length,0);
});
test('duplicate child and uncorrelated terminal records never add or green a child',()=>{
 const s=fold([ev(1,'turn/start',{turn:1}),owner,call,start,job,childStart,{...childStart,seq:7},ev(8,'tool-workflow/agent-end',{runId:'other',seq:1,outcome:'completed'}),{...finished,data:{...finished.data,toolCall:{callId:'bad',rootCallId:'bad'}}}]);
 assert.equal(s.runs[0].children.length,1);assert.equal(s.runs[0].children[0].outcome,undefined);assert.equal(s.runs[0].jobState,'registered');
});
test('native projection reads exact real parent/header and terminal conjunction; missing end stays unknown, never fake receipt or deliverables',async()=>{
 const s=fold([ev(1,'turn/start',{turn:1}),owner,call,start,job,childStart,childEnd,finished]);
 const controller={projections:async({sessionId})=>({kind:'sequenced',values:{dshGoOwnerNativeWorkflows:sessionId===parent?{v:1,sessionId:parent,truncated:false,runs:s.runs}:{childProof:missing?null:{parentId:parent,startSeq:0,relaySeq:1,endSeq:4,turn:1,reason:'completed'}}}}),
  state:async()=>({cursor:5,active:false,running:false,pendingInput:[]}),events:async()=>({records:[{event:{type:'turn/end',seq:4,data:{turn:1,reason:{kind:'completed'}}}}]})};
 let wrong=false,missing=false;
 const ctx={get:(k)=>k==='sessionController'?controller:k==='sessionPersistence'?{stat:async(id)=>({header:id===parent?{id,parentSession:undefined,agentPreset:'dsh-go-companion'}:{id,parentSession:wrong?'different':parent,origin:'subagent',agentPreset:'dsh-go-companion',createdAt:1000}})}:null};
 const t=(await readNativeWorkflowTasks(ctx,parent)).rows[0];assert.equal(t.taskId,nativeWorkflowTaskId(parent,child));assert.equal(t.status,'completed');assert.equal(t.outcome,'native_workflow_child_completed_unverified');assert.equal(t.work.sessionId,child);assert.equal(t.originChatMessageId,'owner-message');assert(!('receipt'in t)&&!('deliverables'in t));
 wrong=true;assert.equal((await readNativeWorkflowTasks(ctx,parent)).rows.length,0);wrong=false;
 missing=true;controller.state=async()=>({cursor:6,active:false,running:false});controller.events=async()=>({records:[]});
 const u=(await readNativeWorkflowTasks(ctx,parent)).rows[0];assert.equal(u.status,'failed');assert.equal(u.outcome,'unavailable');
});

test('child proof pins original native parent relay and first turn end despite subsequent independent turn',()=>{
 const events=[ev(1,'turn/start',{turn:1}),ev(2,'user/message',{source:{kind:'agent-message',senderSessionId:parent}}),ev(4,'turn/end',{turn:1,reason:{kind:'error'}}),ev(5,'turn/start',{turn:2}),ev(6,'user/message',{source:{kind:'user',rpcId:'later'}}),ev(7,'turn/end',{turn:2,reason:{kind:'completed'}})];
 const p=fold(events,{id:child,origin:'subagent',agentPreset:'dsh-go-companion',parentSession:parent}).childProof;
 assert.deepEqual(p,{parentId:parent,turn:1,startSeq:1,relaySeq:2,endSeq:4,reason:'error'});
 const wrong=fold([{...events[0]}, {...events[1],data:{source:{kind:'agent-message',senderSessionId:'wrong'}}},...events.slice(2)],{id:child,origin:'subagent',agentPreset:'dsh-go-companion',parentSession:parent}).childProof;
 assert.equal(wrong.relaySeq,null);assert.equal(wrong.reason,'error');
});
