import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMuseTaskRoutes} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import {createReviewRecovery} from '../bridge/dsh-go-bridge/lib/companion/review-recovery.js';

function queue() {
 const callbacks=[];
 return {schedule:fn=>callbacks.push(fn),
   get size(){return callbacks.length;},
   pop:()=>callbacks.shift()(),
   async drain(){for(let n=0;callbacks.length;n++){assert.ok(n<20,'no autonomous spin');await callbacks.shift()();}}};
}
const countRows=(pending)=>Array.from({length:200},(_,i)=>({taskId:'synthetic-task-'+i,key:'k-'+i,requestId:'r-'+i,
 chat:{sessionId:'old-chat-'+i},work:{sessionId:'worker-'+i,promptRequestId:'p-'+i},
 standardWork:true,phase:'submitted',lastStatus:i<pending?'pending':'completed',lastOutcome:i<pending?null:'completed',
 review:i<pending?null:'delivered',goal:'synthetic fixture '.repeat(80),createdAtMs:1,updatedAtMs:1,
 ...(i<pending?{}:{executionEvidence:{facts:Array.from({length:24},(_,n)=>({tool:'read',callSeq:n,resultSeq:n+1,status:'returned',kind:'file-read'}))}})}));
async function harness(t,rows,{ctl,services={},activeIds=new Set()}={}) {
 const root=await mkdtemp(join(tmpdir(),'zy-review-scope-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));const filePath=join(root,'index.json');
 await writeFile(filePath,JSON.stringify({v:1,tasks:rows}));
 const calls={list:0,chat:0,work:0,state:0,events:0,clonedRows:0,ids:[]};
 const base=ctl??{state:async()=>({cursor:0,active:false,running:false,queue:[],pendingInput:[]}),events:async()=>({cursor:0,records:[],hasMore:false})};
 const sessionController={...base,state:async(...args)=>{calls.state++;calls.ids.push(args[0].sessionId);return base.state(...args);},
  events:async(...args)=>{calls.events++;calls.ids.push(args[0].address?.sessionId);return base.events(...args);}};
 const all={agents:{get:()=>null},...services,sessionController};
 const routes=createMuseTaskRoutes({get:n=>all[n]},{filePath});
 await routes.index.list();
 for(const [k,field] of [['list','list'],['byChatSession','chat'],['byWorkSession','work']]){
   const original=routes.index[k];
   routes.index[k]=async(...args)=>{calls[field]++;const out=await original(...args);calls.clonedRows+=out.length;return out;};
 }
 const q=queue();
 const coordinator=createReviewRecovery({getTasks:()=>routes,isActiveChat:id=>activeIds.has(id),schedule:q.schedule});
 return {routes,calls,q,coordinator,activeIds,services:all};
}

for(const pending of [0,20,100]){
 test(`unrelated Chat end+idle coalesced: 200 retained tasks, ${pending} pending in other Chats, zero unrelated native history or cloned rows`,async t=>{
  const h=await harness(t,countRows(pending),{activeIds:new Set(['current-chat'])});
  h.coordinator.chat('current-chat');h.coordinator.chat('current-chat');h.coordinator.chat('current-chat');
  assert.equal(h.q.size,1);
  await h.q.drain();
  assert.deepEqual(h.calls,{list:0,chat:1,work:0,state:0,events:0,clonedRows:0,ids:[]});
  // Ordinary manual Work end remains exactly scoped, with no task row.
  h.coordinator.work('manual-work');await h.q.drain();
  assert.equal(h.calls.work,1);assert.equal(h.calls.clonedRows,0);assert.equal(h.calls.state,0);assert.equal(h.calls.events,0);
 });
}
test('scoped retry reviews only its own pending Work, excludes all other native state and history reads',async t=>{
 const h=await harness(t,countRows(100),{activeIds:new Set(['old-chat-2'])});
 h.coordinator.chat('old-chat-2');await h.q.drain();
 assert.equal(h.calls.list,0);assert.equal(h.calls.chat,2);assert.equal(h.calls.work,1);
 assert.equal(h.calls.clonedRows,3);assert.equal(h.calls.state,1);assert.equal(h.calls.events,1);
 assert.deepEqual(h.calls.ids,['worker-2','worker-2']);
});
test('one scoped pass at a time, burst while in flight merged once, new trigger during second retained',async()=>{
 const q=queue(),seen=[];let release,entered;
 const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
 const g1=gate(),g2=gate(),entered1=gate(),entered2=gate();
 const routes={async retryReviews(id){seen.push(id);
  if(seen.length===1){entered1.resolve();await g1.promise;}
  if(seen.length===2){entered2.resolve();await g2.promise;}}};
 const c=createReviewRecovery({getTasks:()=>routes,isActiveChat:id=>id==='owner',schedule:q.schedule});
 c.chat('owner');c.chat('owner');assert.equal(q.size,1);
 const first=q.pop();await entered1.promise;c.chat('owner');c.chat('owner');c.chat('owner');assert.equal(q.size,0);
 g1.resolve();await first;assert.equal(q.size,1);
 const second=q.pop();await entered2.promise;c.chat('owner');c.chat('owner');
 g2.resolve();await second;await q.drain();
 assert.deepEqual(seen,['owner','owner','owner']);
 c.dispose();c.chat('owner');assert.equal(q.size,0);
});
test('native added before visible agent, detach before pending pass, and later idle use same exact Chat authority',async()=>{
 const q=queue(),seen=[];let active=false;
 const c=createReviewRecovery({getTasks:()=>({retryReviews:async id=>seen.push(id)}),isActiveChat:id=>id==='owner'&&active,schedule:q.schedule});
 c.chat('owner');active=true;await q.drain();assert.deepEqual(seen,['owner']);
 c.chat('owner');active=false;await q.drain();assert.deepEqual(seen,['owner']);
 c.chat('owner');active=true;c.chat('other');await q.drain();assert.deepEqual(seen,['owner','owner']);
});

function terminalRow(){return {key:'scope-key',taskId:'scope-task',requestId:'scope-request',goal:'合成检查结果',standardWork:true,
 chat:{sessionId:'owner'},work:{sessionId:'worker',promptRequestId:'original-prompt'},cwd:'/synthetic',phase:'submitted',lastStatus:'pending',
 createdAtMs:1,updatedAtMs:1,stateSeq:0};}
function terminalEvents(){return [
 {seq:1,type:'agent/inbox/spliced',data:{inserted:[{source:{kind:'user',rpcId:'original-prompt'}}]}},
 {seq:2,type:'turn/start',data:{turn:1}},
 {seq:3,type:'assistant/message',data:{turn:1,message:{content:[{type:'text',text:'合成执行结果'}]}}},
 {seq:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
];}
async function terminalHarness(t,{active=false,firstFailure=false}={}){
 const commits=[];let writes=0;
 const activeIds=new Set(active?['owner']:[]);
 const owner={id:'owner',session:{id:'owner',seq:0,readEvents:async()=>commits},model:{current:()=>null},followup:()=>assert.fail('no model request')};
 const ctl={state:async({sessionId})=>({cursor:sessionId==='worker'?4:commits.length,active:sessionId==='owner'&&activeIds.has('owner'),running:false,queue:[],pendingInput:[]}),
  events:async({address})=>({cursor:address.sessionId==='worker'?4:commits.length,
    records:(address.sessionId==='worker'?terminalEvents():commits).map(event=>({event})),hasMore:false})};
 const services={agents:{get:id=>id==='owner'&&activeIds.has(id)?owner:null},agentPresets:{presetForSession:s=>s.id==='owner'?'dsh-go-companion':'standard'},
  zyTaskReceiptWriter:async({session,type,data})=>{assert.equal(session,owner.session);writes++;
    if(firstFailure&&writes===1)throw Error('synthetic temporarily failed before append');
    const seq=commits.length+1;commits.push({seq,type,data});return seq;}};
 const h=await harness(t,[terminalRow(),...countRows(10).slice(0,10)],{ctl,services,activeIds});
 return {...h,commits,writes:()=>writes};
}
test('terminal while original Chat inactive: exact original attach recovers once, other pending tasks untouched',async t=>{
 const h=await terminalHarness(t);
 h.coordinator.work('worker');await h.q.drain();
 assert.equal(h.commits.length,0);
 h.coordinator.chat('owner');h.activeIds.add('owner');await h.q.drain();
 assert.equal(h.commits.length,1);assert.equal(h.commits[0].data.taskId,'scope-task');
 h.coordinator.chat('owner');h.coordinator.work('worker');await h.q.drain();
 assert.equal(h.commits.length,1);assert.equal(h.writes(),1);assert.equal(h.calls.list,0);
 assert.ok(h.calls.ids.every(id=>id==='worker'||id==='owner'));
});
test('active original Chat: actual temporary native receipt failure gets one scoped retry, no unrelated model or Work',async t=>{
 const h=await terminalHarness(t,{active:true,firstFailure:true});
 h.coordinator.work('worker');await h.q.drain();
 assert.equal(h.writes(),2);assert.equal(h.commits.length,1);
 assert.equal((await h.routes.index.get('scope-key')).review,'delivered');
 assert.equal(h.calls.list,0);assert.ok(h.calls.ids.every(id=>id==='worker'||id==='owner'));
 h.coordinator.chat('owner');await h.q.drain();assert.equal(h.writes(),2);
});
