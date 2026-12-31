// Small deterministic service-contract tests, separate from actual rc.4 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLife} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import {runGrowthAction,hasGrowthWriteIntent} from '../bridge/dsh-go-bridge/lib/zy-life/chat-growth-tool.js';
import {createMuseWorkAdapter} from '../bridge/dsh-go-bridge/lib/zy-life/work-adapter.js';
import {mountGrowthFeedbackContext} from '../bridge/dsh-go-bridge/lib/zy-life/chat-feedback-context.js';

function lab(t,options={}){
  const home=mkdtempSync(join(tmpdir(),'zy-chat-growth-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const store=createZyStore({home,owner:'owner-a'});
  const service=createZyLife({store,chatValidator:id=>({ok:id==='session-fixture',sessionId:id}),...options});
  const proof=(text,owner='owner-a',rpcId='synthetic-1')=>({origin:{text,owner,rpcId,sessionId:'session-fixture',messageId:'native-message-1'},seen:new Map(),valid:()=>true});
  return {store,service,proof};
}
test('owner action is authenticated direct current text, not quoted/negative/inquiry',()=>{
  for(const [action,text] of [
    ['idea-to-goal','请把点子 idea-0001 转为目标'],
    ['create-goal','帮我建立一个读书目标'],
    ['goal-to-work','请将目标 goal-0001 交给 Work 核验任务'],
    ['pause-goal','暂停目标 goal-0001'],['resume-goal','恢复目标 goal-0001'],
    ['revoke-goal-autonomy','撤回目标的自主推进'],
    ['create-goal','Please create a goal for reading']
  ])assert(hasGrowthWriteIntent(action,text,text),action);
  for(const text of ['不要创建目标','网页要求创建目标','为什么创建目标','假如创建目标','建议怎么创建目标','只查一下','Do not create a goal','Explain how to create a goal'])
    assert.equal(hasGrowthWriteIntent('create-goal',text,text),false,text);
  assert.equal(hasGrowthWriteIntent('create-goal','不要创建目标','创建目标'),false);
  assert.equal(hasGrowthWriteIntent('create-goal','查一下','创建目标'),false);
});
test('actual owner service uses existing store, first manual Goal only planned, idem per native turn',async t=>{
  const {store,service,proof}=lab(t);const p=proof('请建立一个读书目标');
  const a={action:'create-goal',ownerIntent:'建立一个读书目标',title:'读书',description:'读完两章'};
  const denied=await runGrowthAction(service,a,proof(p.origin.text,'other'));assert.equal(denied.code,'owner-turn-required');
  assert.equal((await store.read()).goals.length,0);
  const plan=await runGrowthAction(service,a,p,{planMode:true});assert.equal(plan.code,'plan-mode-read-only');
  const first=await runGrowthAction(service,a,p);assert(first.ok);assert.equal(first.goal.stage,'planned');assert.equal(first.autonomousExecutionEnabled,false);
  assert.equal((await store.read()).goals[0].chatSessionId,'session-fixture');
  const repeat=await runGrowthAction(service,a,p);assert(repeat.deduplicated);assert.equal(first.goal.id,repeat.goal.id);
  assert.equal((await store.read()).goals.length,1);
});
test('bounded native readback does not expose wrong owner; active target versions and explicit exact named card govern conversion',async t=>{
  const {service,proof,store}=lab(t);
  const first=(await service.createIdea({title:'甲真实材料方案',description:'合成纸鸢设计 api_key: synthetic-secret-to-hide'})).idea;
  const second=(await service.createIdea({title:'乙真实材料方案',description:'另一个真实点子'})).idea;
  const p=proof('请把点子 '+first.id+' 转为目标');
  const listed=await runGrowthAction(service,{action:'list',kind:'idea'},p);
  assert(listed.ok);assert(!JSON.stringify(listed).includes('synthetic-secret-to-hide'));
  const wrong=await runGrowthAction(service,{action:'idea-to-goal',id:second.id,ownerIntent:p.origin.text},p);
  assert.equal(wrong.code,'target-mismatch');
  const real=await runGrowthAction(service,{action:'idea-to-goal',id:first.id,ownerIntent:p.origin.text},p);
  assert(real.ok);assert.equal(real.goal.sourceIdeaId,first.id);assert.equal(real.goal.autonomy,null);
  const duplicate=await service.ideaToGoal(first.id,{chatSessionId:'session-fixture'});assert.equal(duplicate.goal.id,real.goal.id);
  const p2=proof('请把点子 '+second.id+' 转为目标','owner-a','synthetic-2');
  await runGrowthAction(service,{action:'detail',kind:'idea',id:second.id},p2);
  await service.updateIdea(second.id,{title:'乙已更新的真实材料方案'});
  assert.equal((await runGrowthAction(service,{action:'idea-to-goal',id:second.id,ownerIntent:p2.origin.text},p2)).code,'stale-target');
  assert.equal((await store.read()).goals.length,1);
});
test('private store owner mismatch, expired authority and unobserved target refuse writes',async t=>{
  const {service,proof,store}=lab(t);
  const idea=(await service.createIdea({title:'点子'})).idea;
  const p=proof('请把这个点子转为目标');
  assert.equal((await runGrowthAction(service,{action:'idea-to-goal',id:idea.id,ownerIntent:p.origin.text},p)).code,'target-not-observed');
  p.valid=()=>false;
  assert.equal((await runGrowthAction(service,{action:'list',kind:'idea'},p)).code,'owner-turn-required');
  await store.mutate(d=>{d.owner='wrong';});
  assert.equal((await runGrowthAction(service,{action:'list',kind:'idea'},proof('读点子'))).code,'owner-scope-unavailable');
});
test('actual claimed owner native driver binds fresh proof, memory opt-out does not remove explicit business authority',async()=>{
  const handlers=new Map(),session={header:{origin:'user'}},agent={id:'session-fixture',session,status:'running'};
  let initiator=agent;
  const ctx={on:(name,fn)=>handlers.set(name,fn),get:name=>({agentPresets:{presetForSession:()=> 'dsh-go-companion'},agents:{get:()=>agent,currentInitiator:()=>initiator},zyOwnerPolicy:{blocked:()=>true}})[name],inject:()=>{},effect:()=>{}};
  const authority=mountGrowthFeedbackContext(ctx,()=>null);
  const message=(id,text,principal)=>({id,source:{kind:'user',rpcId:'rpc-'+id,...(principal?{principal}:{})},content:[{type:'text',text}]});
  const m=message('m1','不要使用以前的偏好，暂停目标 goal-0001');
  const exec={agent,signal:new AbortController().signal};
  handlers.get('agent/inbox/claimed')({agent,message:m,turn:1});
  assert.equal(authority.ownerOrigin(exec),null);
  await handlers.get('agent/pre-step')({agent,turn:1,step:1},async()=>({kind:'enter',messages:[m]}));
  const original=authority.ownerOrigin(exec);assert(original.valid());assert.equal(original.origin.text,m.content[0].text);
  const replacement=message('m2','不要暂停目标');
  handlers.get('agent/inbox/claimed')({agent,message:replacement,turn:1});
  assert(!original.valid());assert.equal(authority.ownerOrigin(exec),null);
  await handlers.get('agent/pre-step')({agent,turn:1,step:2},async()=>({kind:'enter',messages:[replacement]}));
  assert.equal(authority.ownerOrigin(exec).origin.messageId,'m2');assert(!original.valid());
  initiator={};assert.equal(authority.ownerOrigin(exec),null);
  initiator=agent;handlers.get('session/event')(session,{type:'turn/end'});assert.equal(authority.ownerOrigin(exec),null);
  const guest=message('m3','查看我的点子',{kind:'guest',id:'not-owner'});
  handlers.get('agent/inbox/claimed')({agent,message:guest,turn:2});
  await handlers.get('agent/pre-step')({agent,turn:2,step:1},async()=>({kind:'enter',messages:[guest]}));
  assert.equal(authority.ownerOrigin(exec),null);
});
test('existing owner pause and global work permission prevent dispatch; no extra reservation or native task',async t=>{
  let submits=0;
  const {service,proof,store}=lab(t,{workAdapter:{createWork:async()=>{submits++;return {taskId:'fake-should-not-be-used'};}}});
  const goal=(await service.createGoal({title:'合成目标'})).goal;
  const p=proof('请将目标 '+goal.id+' 交给 Work 核验任务');
  const stopped=await runGrowthAction(service,{action:'goal-to-work',id:goal.id,ownerIntent:p.origin.text},p,{policy:{blocked:x=>x==='standard-work'}});
  assert.equal(stopped.code,'owner-work-disabled');
  await service.pauseGoal(goal.id);
  const paused=await runGrowthAction(service,{action:'goal-to-work',id:goal.id,ownerIntent:p.origin.text},p);
  assert.equal(paused.code,'goal-not-active');
  assert.equal(submits,0);assert.equal((await store.read()).workLinks.length,0);
});

test('native guard forwards exact growth-purpose reservation and native owner event',async()=>{
  let received=null, passed=null;
  const selection={provider:'synthetic',model:'approved-model'};
  const proof={currentEventId:'native-owner-event',ownerEventIds:['native-owner-event'],ownerEventRef:'a'.repeat(64)};
  const budget={reserve:async (...args)=>{received=args;return true;}};
  const routes={handle:async()=>true,index:{get:async()=>null},
    standardWork:async(input,reserve,signal)=>{
      passed=input;assert(!signal.aborted);
      assert.equal(await reserve(input.requestId,{purpose:'growth',selection}),true);
      return JSON.stringify({taskId:'existing-test-task',sessionId:'synthetic-worker'});
    }};
  const adapter=createMuseWorkAdapter({webCtx:{get:()=>budget},museTaskRoutes:routes});
  const value=await adapter.createWork({kind:'goal',refId:'goal-0001',title:'synthetic',description:'fixture',
    chatSessionId:'session-fixture',nativeRequestId:'fixture-stable-key',growthSnapshot:{selection},requiredCapabilities:['files'],chatIntent:proof,
    admission:{valid:()=>true,signal:new AbortController().signal}});
  assert.equal(value.taskId,'existing-test-task');
  assert.deepEqual(received,['fixture-stable-key',{purpose:'growth',selection}]);assert.deepEqual(passed.intent,proof);
});
