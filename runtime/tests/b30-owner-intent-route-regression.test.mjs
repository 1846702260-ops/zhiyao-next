import test from 'node:test';
import assert from 'node:assert/strict';
import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';
import {createOwnerIntentAuthority,OWNER_INTENT_EVENT} from '../bridge/dsh-go-bridge/lib/companion/owner-intent.js';

const sessionId='session-b30-u-route-regression';

function fixture(){
 const session={id:sessionId,events:[],get seq(){return this.events.length;},async readEvents(a,b){return this.events.slice(a,b);}};
 let n=0;
 const append=(type,data)=>{const e={type,data,seq:session.events.length,time:1000+n,surfaceOp:'append'};session.events.push(e);n++;return e.seq;};
 const owner=(text,{id,rpcId})=>{append('user/message',{role:'user',id,source:{kind:'user',rpcId,principal:{kind:'owner',id:'owner'}},content:[{type:'text',text}]});return {owner:'owner',rpcId,messageId:id,text,sessionId};};
 const call=(args,callId,name='zy_read')=>{append('tool/call',{callId,name,arguments:JSON.stringify(args),turn:1,step:1});return callId;};
 const writer=async(_,s,data)=>append(OWNER_INTENT_EVENT,structuredClone(data));
 const authority=(origin,callId)=>createOwnerIntentAuthority({session,origin,callId,valid:()=>true,policyRevision:()=>1,now:()=>Date.now(),writer});
 return {session,owner,call,append,authority};
}

const workOpts=goal=>({payload:{action:'standard-work',ownerObjective:goal,objective:goal},targetRefs:[{kind:'owner-work-scope',id:'owner-scope'}],direct:true,risk:'ordinary',toolName:'zy_read',label:goal});

function routeFor(f){
 const agent={id:sessionId,session:f.session,status:'running'};
 const policy={blocked:()=>false,snapshot:()=>({revision:1})};
 const services={agents:{get:id=>id===sessionId?agent:undefined,currentInitiator:()=>agent},zyOwnerPolicy:policy};
 const calls={standardWork:0,reserve:0,progress:0};
 const routes={
  standardWork:async()=>{calls.standardWork++;return JSON.stringify({taskId:'muse-work-dispatched-0001',status:'accepted'});},
  progress:async()=>{calls.progress++;return JSON.stringify({ok:true,tasks:[{taskId:'muse-work-pending-0001',state:'running'}]});},
 };
 const ctl=createControl(()=>routes,{ctx:{},getService:name=>services[name]});
 const claim=(text,id,rpcId)=>ctl.claim(agent,{id,source:{kind:'user',rpcId,principal:{kind:'owner',id:'owner'}},content:[{type:'text',text}]},1);
 const run=async(args,callId)=>JSON.parse(await ctl.run(args,{agent,callId,signal:new AbortController().signal},()=>{calls.reserve++;return true;},null,{},{}));
 return {agent,ctl,claim,run,calls};
}

test('pending prior work turns "帮我看看上一轮跑完了没有" into a progress read with zero dispatch and zero budget',async()=>{
 const f=fixture();
 const priorText='整理公开资料 A',priorOrigin=f.owner(priorText,{id:'message-prior-1',rpcId:'rpc-prior-1'}),priorCall=f.call(workOpts(priorText).payload,'call-prior-1');
 const submitted=await f.authority(priorOrigin,priorCall).authorize('work.standard-work',workOpts(priorText));
 assert.equal(submitted.ok,true,'fixture has a real pending native work record');
 const phrase='帮我看看上一轮跑完了没有',current=f.owner(phrase,{id:'message-current-1',rpcId:'rpc-current-1'}),currentCall=f.call({action:'standard-work',operation:'workspace',objective:phrase},'call-current-1');
 const r=routeFor(f);
 r.claim(phrase,'message-current-1','rpc-current-1');
 const result=await r.run({action:'standard-work',operation:'workspace',objective:phrase,criteria:'核对上一轮任务的执行进度'},currentCall);
 assert.equal(result.kind,'work_status_only','pending progress question must be read-only, not a fresh dispatch');
 assert.equal(result.admission,'not-requested');
 assert.equal(r.calls.standardWork,0,'no new worker was dispatched');
 assert.equal(r.calls.reserve,0,'no new model budget was reserved');
 assert.ok(r.calls.progress>0,'progress was actually queried');
});

test('a known and an unknown task identifier in the owner message never silently select the known one',async()=>{
 const f=fixture();
 const priorText='整理公开资料 B',priorOrigin=f.owner(priorText,{id:'message-prior-2',rpcId:'rpc-prior-2'}),priorCall=f.call(workOpts(priorText).payload,'call-prior-2');
 const auth=f.authority(priorOrigin,priorCall),submitted=await auth.authorize('work.standard-work',workOpts(priorText));
 assert.equal(submitted.ok,true);
 const known='muse-work-known-0001',unknown='muse-work-unknown-9999';
 assert.equal((await auth.finish(submitted,{state:'accepted',resultId:known})).ok,true);
 const phrase=`查看任务 ${known} 和 ${unknown} 的进度`;
 f.owner(phrase,{id:'message-current-2',rpcId:'rpc-current-2'});
 f.call({action:'status',taskId:known},'call-current-2');
 const r=routeFor(f);
 r.claim(phrase,'message-current-2','rpc-current-2');
 const result=await r.run({action:'status',taskId:known},'call-current-2');
 assert.equal(result.kind,'work_status_only');
 assert.equal(result.admission,'not-requested');
 assert.equal(result.selectionRequired,true,'known+unknown identifiers require an explicit selection');
 assert.equal(result.selector,undefined,'the known identifier is not silently chosen');
});
