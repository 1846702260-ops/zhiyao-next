import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMuseTaskRoutes } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import { recoveryDigest } from '../bridge/dsh-go-bridge/lib/companion/control-recovery.js';

const originalModel = {provider:'fixture-provider',model:'first',reasoningEffort:'off'};
const alternativeModel = {provider:'fixture-provider',model:'alternative',reasoningEffort:'off'};
const invalidModel = {provider:'fixture-provider',model:'unapproved',reasoningEffort:'off'};
const routeFor = model => ({provider:model.provider,model:model.model,free:true,efforts:['off','default']});
const goal = '只读查询当前工作区的合成记录，不修改文件。';
const ownerText = '查询当前工作区的合成记录，不修改文件。';
const ownerRpc = 'owner-rpc-fixture';
const ownerMessageId = 'owner-message-fixture';
const ownerRef = recoveryDigest(ownerRpc);
const ownerId = 'chat-owner-fixture';
const originalRequestId = 'original-request-fixture';
const permission = 'workspace-write:workspace-write:ask';
const cwd = '/owner-fixture-workspace';
const signal = () => new AbortController().signal;
const nativeEvent = (seq,type,data) => ({seq,type,data,time:1000+seq});
const ownerEvent = (seq,id,text) => nativeEvent(seq,'user/message',{
  id,source:{kind:'user',rpcId:id===ownerMessageId?ownerRpc:'later-owner-rpc',principal:{kind:'owner'}},
  content:[{type:'text',text}],
});

async function fixture(t, {failureCode='SERVER', effect=false, omitOwner=false, truncated=false}={}) {
  const root=await mkdtemp(join(tmpdir(),'zy-chat-recovery-admission-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const filePath=join(root,'muse-tasks.json');
  const workers=new Map(),events=new Map(),created=[],prompts=[],notices=[],selections=[],reserves=[];
  events.set(ownerId,omitOwner?[]:[ownerEvent(1,ownerMessageId,ownerText)]);
  let originalRoutes=[routeFor(originalModel),routeFor(alternativeModel)];
  let alternativeRoutes=[...originalRoutes];
  let reserveAction=()=>true, permissionName='workspace-write', policyEnabled=true;
  let ownerQueue=[];
  let promptAction=()=>{};
  let ownerSelection={...originalModel};
  const owner={id:ownerId,session:{id:ownerId,header:{cwd},seq:2},
    model:{current:()=>ownerSelection,select:model=>{ownerSelection=model;selections.push({id:ownerId,model});}},
    followup(message){
      notices.push(message);
      const log=events.get(ownerId),seq=(log.at(-1)?.seq??0)+1;
      log.push(nativeEvent(seq,'user/message',message));
    },
  };
  const foreign={id:'chat-foreign-fixture',session:{id:'chat-foreign-fixture',header:{cwd}},model:{current:()=>originalModel}};
  const reserve=async requestId=>{reserves.push(requestId);return reserveAction(requestId);};
  const budget={
    routes:async requestId=>requestId===originalRequestId?originalRoutes:alternativeRoutes,
    reserve, review:async()=>true,
  };
  const services={
    agents:{get:id=>id===ownerId?owner:id===foreign.id?foreign:workers.get(id)},
    sessions:{get:id=>workers.get(id)?.session},
    agentPresets:{presetForSession:s=>s.id===ownerId||s.id===foreign.id?'dsh-go-companion':workers.get(s.id)?.preset},
    permissionPresets:{
      current:()=>permissionName,
      resolve:name=>({sandbox:name,approval:'ask'}),
      set:()=>{throw Error('unexpected permission override');},
    },
    zyControlPolicy:{get enabled(){return policyEnabled;}},
    zyResearchBudget:budget,
    workspaceRegistry:{list:()=>[{id:'ws-fixture',path:cwd}]},
    sessionController:{
      async create(req){
        const id='worker-recovery-'+(created.length+1);
        const model={...originalModel};
        let selected=model;
        const worker={id,preset:req.agentPreset,session:{id,header:{cwd:req.cwd??cwd}},
          model:{current:()=>selected,select:selection=>{selected={...selection};selections.push({id,model:selection});}},
          followup(message){
            assert.equal(message.source.kind,'plugin:dsh-go-bridge');
            const req={sessionId:id,requestId:message.id,content:message.content,source:message.source};
            prompts.push(req);promptAction(req);
            const log=events.get(id),seq=log.length+1;
            log.push(nativeEvent(seq,'user/message',message));
          },
          ctx:{get:name=>name==='llm'?{
            resolveModelInfo:async()=>({reasoning:{efforts:[{id:'off'}]}}),
            resolveCallConfig:async()=>({}),
          }:undefined},
        };
        workers.set(id,worker);events.set(id,[]);created.push({id,req});
        return {sessionId:id,agentPreset:req.agentPreset};
      },
      async resolveAgent(id){return {agent:workers.get(id)};},
      async prompt(){assert.fail('derived Work uses exact native plugin notice');},
      async rename(){return {title:'fixture',seq:0};},
      async state({sessionId}){
        const log=events.get(sessionId)??[];
        return {active:false,running:false,cursor:log.at(-1)?.seq??0,queue:sessionId===ownerId?ownerQueue:[],pendingInput:[]};
      },
      async events({address:{sessionId}}){
        const log=events.get(sessionId)??[];
        return {cursor:log.at(-1)?.seq??0,records:log.map(event=>({event})),hasMore:truncated&&sessionId==='worker-recovery-1'};
      },
    },
  };
  const makeRoutes=()=>createMuseTaskRoutes({get:n=>services[n]},{send:()=>{},readBody:async()=>Buffer.from('{}'),filePath});
  let routes=makeRoutes();
  const input={chat:{sessionId:ownerId,scope:ownerId},requestId:originalRequestId,requestHash:'original-hash',operation:'workspace',goal,
    intent:{currentEventId:ownerMessageId,ownerEventIds:[ownerMessageId],ownerEventRef:ownerRef,intentRevision:1,targetRefs:[]},
    recoveryAuthorization:{version:1,kind:'user',messageId:ownerMessageId,textHash:recoveryDigest(ownerText),ownerRef},
  };
  // Native first admission uses its own reserve; only subsequent recovery
  // reserve uses the deliberately non-idempotent counter above.
  const original=JSON.parse(await routes.standardWork(input,()=>true,signal()));
  assert.equal(original.status,'accepted');
  const log=events.get(original.workSessionId);
  log.push(nativeEvent(2,'turn/start',{turn:1}));
  if(effect) log.push(nativeEvent(3,typeof effect==='string'?effect:'tool/call',{turn:1,step:1,callId:'effect',name:'write'}));
  log.push(nativeEvent(log.length+1,'turn/end',{turn:1,reason:{kind:'error',error:{code:failureCode,message:'synthetic '+failureCode}}}));
  await routes.onEnd(original.workSessionId);
  assert.equal(notices.length,1,'native authorized review delivered once');
  const parent=await routes.index.byId(original.taskId);
  assert.equal(parent.review,'queued');
  assert.equal(parent.reviewId,notices[0].id);
  const recoveryInput={chatSessionId:ownerId,reviewIds:[notices[0].id],taskId:parent.taskId,selection:alternativeModel};
  return {
    get routes(){return routes;},parent,original,notices,reserves,workers,created,prompts,selections,owner,recoveryInput,events,
    recover:(patch={},sig=signal())=>routes.recoverWork({...recoveryInput,...patch},reserve,sig).then(JSON.parse),
    rebuild(){routes=makeRoutes();},
    setReserve(fn){reserveAction=fn;},
    setRoutes(from,to){originalRoutes=from;alternativeRoutes=to;},
    setPermission(name){permissionName=name;},setPolicy(enabled){policyEnabled=enabled;},
    setOwnerQueue(queue){ownerQueue=queue;},setPrompt(fn){promptAction=fn;},
    revoke(){const chat=events.get(ownerId);chat.push(ownerEvent(chat.at(-1).seq+1,'owner-revocation-fixture','取消任务，不要再重试。'));},
    state:()=>routes.index.byId(parent.taskId),
  };
}

test('one real review opens one durable native alternative, replay and rebuild cannot reserve again', async t=>{
  const h=await fixture(t);
  assert.ok(h.parent.recoveryOffer);
  assert.equal(h.parent.recoveryOffer.proof.code,'SERVER');
  assert.equal(h.parent.permission,permission);
  assert.match(h.notices[0].content[0].text,/recover-work/);
  const [a,b]=await Promise.all([h.recover(),h.recover()]);
  assert.equal(a.ok,true);assert.equal(a.status,'accepted');
  assert.equal(b.ok,true);assert.equal(b.duplicate,true);assert.equal(a.taskId,b.taskId);
  assert.equal(h.reserves.length,1);assert.equal(h.created.length,2);assert.equal(h.prompts.length,2);
  const parent=await h.state(),child=await h.routes.index.byId(a.taskId);
  assert.equal(parent.recoveryAttempt.state,'accepted');
  assert.equal(parent.recoveryAttempt.taskId,child.taskId);
  assert.equal(child.recoveryParentTaskId,parent.taskId);
  assert.equal(child.recoveryInitialFailure,'SERVER');
  assert.equal(child.goal,parent.goal);assert.deepEqual(child.chat,parent.chat);
  assert.equal(child.cwd,parent.cwd);assert.equal(child.permission,parent.permission);
  assert.deepEqual(child.selection,alternativeModel);assert.deepEqual(parent.selection,originalModel);
  assert.equal(child.recoveryAuthorization,undefined);
  assert.deepEqual(h.owner.model.current(),originalModel);
  assert.deepEqual(h.workers.get(parent.work.sessionId).model.current(),originalModel);
  assert.deepEqual(h.selections,[{id:child.work.sessionId,model:alternativeModel}]);
  assert.equal(h.prompts[1].content[0].text,h.prompts[0].content[0].text);
  const checkProgress=async childStatus=>{
    const all=JSON.parse(await h.routes.progress(ownerId));
    assert.equal(all.ok,true);assert.equal(all.tasks.length,2);
    const original=all.tasks.find(x=>x.taskId===parent.taskId);
    const alternative=all.tasks.find(x=>x.taskId===child.taskId);
    assert.equal(original.status,'failed');assert.equal(original.outcome,'error');
    assert.equal(original.recoveryTaskId,child.taskId);
    assert.equal(original.recoveryState,'accepted');
    assert.equal(alternative.status,childStatus);
    assert.equal(alternative.recoveryParentTaskId,parent.taskId);
    // Exact status queries are independently scoped and preserve the same
    // native parent/child identities, without leaking into another Chat.
    for(const expected of [original,alternative]){
      const exact=JSON.parse(await h.routes.progress(ownerId,expected.taskId));
      assert.equal(exact.ok,true);assert.deepEqual(exact.tasks,[expected]);
      const foreign=JSON.parse(await h.routes.progress('chat-foreign-fixture',expected.taskId));
      assert.equal(foreign.kind,'task_not_found');
      assert.deepEqual(foreign.tasks,[]);assert.deepEqual(foreign.admissions,[]);
      assert.doesNotMatch(JSON.stringify(foreign),new RegExp(expected.taskId));
      // Status never reserves or replays a foreign native task.
      assert.equal(h.reserves.length,1);
    }
  };
  await checkProgress('pending');
  const log=h.events.get(child.work.sessionId);
  log.push(nativeEvent(2,'turn/start',{turn:1}));
  log.push(nativeEvent(3,'assistant/message',{turn:1,message:{id:'child-answer-fixture',content:[{type:'text',text:'合成备选检查完成'}]}}));
  log.push(nativeEvent(4,'turn/end',{turn:1,reason:{kind:'completed'}}));
  await checkProgress('completed');
  h.rebuild();
  const after=await h.recover();
  assert.equal(after.duplicate,true);assert.equal(after.taskId,child.taskId);
  assert.equal(h.reserves.length,1);
  const changed=await h.recover({selection:invalidModel});
  assert.equal(changed.kind,'recovery_already_attempted');
  assert.equal(h.reserves.length,1);
});

test('forged review, task and foreign Chat cannot begin another native task',async t=>{
  const h=await fixture(t);
  for(const patch of [
    {reviewIds:['forged-review-id']},{reviewIds:[]},
    {taskId:'muse-forged-task-id'},{chatSessionId:'chat-foreign-fixture'},
  ]) assert.equal((await h.recover(patch)).kind,'recovery_not_authorized');
  assert.equal(h.reserves.length,0);assert.equal(h.created.length,1);
  assert.equal((await h.state()).recoveryAttempt,undefined);
});

test('original model, unapproved model and unauthorized reasoning never reserve',async t=>{
  const h=await fixture(t);
  for(const selection of [originalModel,invalidModel,{...alternativeModel,reasoningEffort:'ultra'}])
    assert.equal((await h.recover({selection})).kind,'recovery_route_not_authorized');
  assert.equal(h.reserves.length,0);assert.equal(h.created.length,1);
});

test('current route revoked before recovery leaves durable parent untouched',async t=>{
  const h=await fixture(t);
  h.setRoutes([routeFor(originalModel)],[routeFor(originalModel),routeFor(alternativeModel)]);
  const r=await h.recover();
  assert.equal(r.ok,false);assert.equal(h.reserves.length,0);assert.equal(h.created.length,1);
  assert.equal((await h.state()).recoveryAttempt,undefined);
});

test('budget denial is durable and no non-idempotent reserve is repeated after restart',async t=>{
  const h=await fixture(t);
  h.setReserve(async requestId=>{
    const row=await h.state();assert.equal(row.recoveryAttempt.state,'admitting');
    assert.equal(row.recoveryAttempt.requestId,requestId);return false;
  });
  assert.equal((await h.recover()).kind,'recovery_budget_denied');
  assert.equal((await h.state()).recoveryAttempt.state,'budget-denied');
  h.rebuild();h.setReserve(()=>true);
  assert.equal((await h.recover()).kind,'recovery_already_attempted');
  assert.equal(h.reserves.length,1);assert.equal(h.created.length,1);
});

test('unknown reserve outcome is durable, even if provider later becomes available',async t=>{
  const h=await fixture(t);
  h.setReserve(()=>{throw Error('synthetic reserve connection lost after possible charge');});
  assert.equal((await h.recover()).kind,'recovery_unconfirmed');
  assert.equal((await h.state()).recoveryAttempt.state,'unconfirmed');
  h.rebuild();h.setReserve(()=>true);
  assert.equal((await h.recover()).kind,'recovery_already_attempted');
  assert.equal(h.reserves.length,1);assert.equal(h.created.length,1);
});

test('crash after durable admission, reserve, or unknown marker cannot reserve after index restart',async t=>{
  for(const state of ['admitting','reserved','unknown','unconfirmed']){
    const h=await fixture(t);
    // Reproduce the durable crash cut before a child row can be written.
    // This is the production task index/real reviewOffer, not a mock index.
    await h.routes.index.mutate(doc=>{
      const row=doc.tasks.find(x=>x.taskId===h.parent.taskId);
      row.recoveryAttempt={requestId:row.recoveryOffer.requestId,selection:alternativeModel,
        proof:row.recoveryOffer.proof,state,at:Date.now()};
    });
    h.rebuild();
    assert.equal((await h.state()).recoveryAttempt.state,state);
    assert.equal((await h.recover()).kind,'recovery_already_attempted');
    assert.equal(h.reserves.length,0);assert.equal(h.created.length,1);
  }
});

test('owner revocation before recovery and in-flight cancellation do not launch a child',async t=>{
  const h=await fixture(t);
  h.revoke();
  assert.equal((await h.recover()).ok,false);
  assert.equal(h.reserves.length,0);
  const fresh=await fixture(t);
  const abort=new AbortController();
  fresh.setReserve(()=>{abort.abort();return true;});
  assert.equal((await fresh.recover({},abort.signal)).kind,'recovery_cancelled');
  assert.equal((await fresh.state()).recoveryAttempt.state,'cancelled');
  fresh.rebuild();
  assert.equal((await fresh.recover()).kind,'recovery_already_attempted');
  assert.equal(fresh.reserves.length,1);assert.equal(fresh.created.length,1);
});

test('route revoked during non-idempotent reserve blocks child irreversibly',async t=>{
  const h=await fixture(t);
  h.setReserve(()=>{
    h.setRoutes([routeFor(originalModel)],[routeFor(originalModel),routeFor(alternativeModel)]);
    return true;
  });
  assert.equal((await h.recover()).kind,'recovery_route_not_authorized');
  assert.equal((await h.state()).recoveryAttempt.state,'route-revoked');
  h.rebuild();
  assert.equal((await h.recover()).kind,'recovery_already_attempted');
  assert.equal(h.reserves.length,1);assert.equal(h.created.length,1);
});

test('owner queues a cancellation while reserve is pending: do not start the alternative',async t=>{
  const h=await fixture(t);
  h.setReserve(()=>{
    h.setOwnerQueue([{rpcId:'queued-owner-stop',content:[{type:'text',text:'取消任务，不要再重试。'}]}]);
    return true;
  });
  assert.equal((await h.recover()).kind,'recovery_cancelled');
  assert.equal((await h.state()).recoveryAttempt.state,'cancelled');
  assert.equal(h.reserves.length,1);assert.equal(h.created.length,1);
  h.rebuild();assert.equal((await h.recover()).kind,'recovery_already_attempted');
  assert.equal(h.reserves.length,1);
});

test('native permission changed: never send child prompt with a different permission',async t=>{
  const h=await fixture(t);
  h.setPermission('read-only');
  const r=await h.recover();
  assert.equal(r.kind,'recovery_permission_changed');
  assert.equal((await h.state()).recoveryAttempt.state,'permission-changed');
  assert.equal(h.prompts.length,1,'no alternative model invocation or Work prompt');
  assert.equal(h.selections.length,0);
  assert.equal(h.reserves.length,1);
  h.rebuild();assert.equal((await h.recover()).kind,'recovery_already_attempted');
  assert.equal(h.reserves.length,1);
});

test('failed child cannot recursively begin a third attempt',async t=>{
  const h=await fixture(t);
  const r=await h.recover();assert.equal(r.ok,true);
  const child=await h.routes.index.byId(r.taskId);
  const log=h.events.get(child.work.sessionId);
  log.push(nativeEvent(2,'turn/start',{turn:1}));
  log.push(nativeEvent(3,'turn/end',{turn:1,reason:{kind:'error',error:{code:'SERVER',message:'synthetic child failed'}}}));
  await h.routes.onEnd(child.work.sessionId);
  const failed=await h.routes.index.byId(child.taskId);
  assert.equal(failed.review,'queued');assert.equal(failed.recoveryOffer,undefined);
  assert.match(h.notices.at(-1).content[0].text,/不重复交办、不调用工具/);
  assert.equal((await h.recover({taskId:failed.taskId,reviewIds:[failed.reviewId]})).kind,'recovery_not_authorized');
  assert.equal(h.reserves.length,1);assert.equal(h.created.length,2);
});

test('uncertain native child prompt admits no fresh child after restart',async t=>{
  const h=await fixture(t);
  h.setPrompt(()=>{throw Error('fixture connection lost at child prompt');});
  const r=await h.recover();
  assert.equal(r.kind,'recovery_unconfirmed');assert.ok(r.taskId);
  const parent=await h.state();
  assert.equal(parent.recoveryAttempt.state,'unconfirmed');
  assert.equal(parent.recoveryAttempt.taskId,r.taskId);
  h.rebuild();h.setPrompt(()=>{});
  const repeated=await h.recover();
  assert.equal(repeated.duplicate,true);assert.equal(repeated.status,'unconfirmed');
  assert.equal(repeated.taskId,r.taskId);assert.equal(h.reserves.length,1);assert.equal(h.prompts.length,2);
});

test('non-recoverable native outcomes, missing owner, partial log and tool effects never offer recovery',async t=>{
  for(const options of [
    {failureCode:'QUOTA'},{failureCode:'RATE_LIMIT'},{failureCode:'AUTH'},{effect:true},
    {effect:'workspace/changes'},{effect:'team/opened'},{effect:'job/started'},{omitOwner:true},{truncated:true},
  ]){
    const h=await fixture(t,options);
    assert.equal(h.parent.recoveryOffer,undefined,JSON.stringify(options));
    assert.equal((await h.recover()).kind,'recovery_not_authorized');
    assert.equal(h.reserves.length,0);assert.equal(h.created.length,1);
  }
});
