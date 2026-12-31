import test from 'node:test';
import assert from 'node:assert/strict';
import {createOwnerIntentAuthority} from '../bridge/dsh-go-bridge/lib/companion/owner-intent.js';
import {statusTaskOwnerAllowed} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';

const ownerMessage=text=>({type:'user/message',surfaceOp:'append',data:{role:'user',id:'current-owner-message',
  source:{kind:'user',rpcId:'current-owner-rpc',principal:{kind:'owner',id:'owner'}},content:[{type:'text',text}]}});
const foreignOwnerMessage=()=>({type:'user/message',surfaceOp:'append',data:{role:'user',id:'foreign-owner-message',
  source:{kind:'user',rpcId:'foreign-owner-rpc',principal:{kind:'owner',id:'other-owner'}},content:[{type:'text',text:'foreign owner history'}]}});

async function ownerStatusScope(events){
  const session={id:'session-owner-isolation',events:events.map((event,seq)=>({...event,seq}))};
  Object.defineProperty(session,'seq',{get(){return this.events.length}});
  session.readEvents=async(start,end)=>session.events.slice(start,end);
  const origin={owner:'owner',sessionId:session.id,messageId:'current-owner-message',rpcId:'current-owner-rpc',text:'查看任务状态'};
  const authority=createOwnerIntentAuthority({session,origin,valid:()=>true,policyRevision:()=>2,callId:'owner-isolation-call',now:()=>1000});
  const refs=await authority.workReferences();
  assert.equal(refs.ok,true);
  return refs;
}

test('bounded owner history cannot prove legacy canonical ownership; complete history keeps compatibility',async()=>{
  const complete=await ownerStatusScope([ownerMessage('查看任务状态')]);
  assert.equal(complete.eventCoverage,'complete');
  assert.equal(complete.statusOwnerScope.legacyCanonical,true);
  assert.equal(statusTaskOwnerAllowed({requestId:'legacy-owner-request'},complete.statusOwnerScope),true);

  const fillers=Array.from({length:4095},()=>({type:'turn/end',data:{}}));
  const bounded=await ownerStatusScope([foreignOwnerMessage(),...fillers,ownerMessage('查看任务状态')]);
  assert.equal(bounded.eventCoverage,'bounded');
  assert.equal(bounded.statusOwnerScope.legacyCanonical,false);
  assert.equal(statusTaskOwnerAllowed({requestId:'legacy-owner-request'},bounded.statusOwnerScope),false);
  assert.equal(statusTaskOwnerAllowed({scopeOwner:{ownerId:'owner'}},bounded.statusOwnerScope),true);
});

function statusControl(withCtx){
  const reads=[];
  const routes={progress:async(...args)=>{reads.push(args);return JSON.stringify({ok:true,legacy:true})}};
  const session={id:'session-owner-status',seq:1,readEvents:async()=>[]};
  const agent={id:session.id,session,status:'running'};
  const policy={blocked:()=>false,snapshot:()=>({revision:1})};
  const control=createControl(()=>routes,{...(withCtx?{ctx:{}}:{}),
    getService:name=>name==='agents'?{get:()=>agent,currentInitiator:()=>agent}:name==='zyOwnerPolicy'?policy:null});
  const run=args=>control.run(args,{agent,callId:'owner-status-call',signal:new AbortController().signal},()=>true,null,{}, {});
  return {control,agent,run,reads};
}

test('missing native message id cannot reach unscoped status progress',async()=>{
  const h=statusControl(true);
  h.control.claim(h.agent,{role:'user',source:{kind:'user',rpcId:'actual-rpc',principal:{kind:'owner',id:'owner'}},
    content:[{type:'text',text:'查看上次任务状态'}]},1);
  const result=JSON.parse(await h.run({action:'status',taskId:'any-task'}));
  assert.equal(result.ok,false);
  assert.equal(result.kind,'work_status_only');
  assert.deepEqual(result.references,[]);
  assert.equal(h.reads.length,0);
});

test('old pure adapters without host ctx keep unscoped status compatibility',async()=>{
  const h=statusControl(false);
  h.control.claim(h.agent,{id:'legacy-message-0001',role:'user',source:{kind:'user',rpcId:'legacy-rpc',principal:{kind:'owner',id:'owner'}},
    content:[{type:'text',text:'查看上次任务状态'}]},1);
  const result=JSON.parse(await h.run({action:'status',taskId:'legacy-task'}));
  assert.deepEqual(result,{ok:true,legacy:true});
  assert.deepEqual(h.reads,[['session-owner-status','legacy-task']]);
});
