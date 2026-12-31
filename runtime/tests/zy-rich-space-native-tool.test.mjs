import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/spaces.js';
import {createRichSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/rich-space-apps.js';
import {hasSpaceWriteIntent,runChatSpace,mountScopedSpaceAuthority,includeSpaceTools,createSpaceScheduleValidator} from '../bridge/dsh-go-bridge/lib/zy-life/chat-space-tool.js';

const ownerSession='session-owner-rich-test';
const workSession='session-work-rich-test';
const scheduleId='schedule-11111111-1111-1111-1111-111111111111';
const html='<!doctype html><main><button id="next">下一页</button><output id="result"></output></main><script>document.querySelector("#next").onclick=async()=>{const d=await Space.getSnapshot();document.querySelector("#result").textContent=JSON.stringify(d.records);};</script>';
const schema={collections:[{id:'trips',label:'行程',fields:[{id:'city',label:'城市',type:'string',required:true},{id:'cost',label:'预算',type:'number',required:true}]}]};
const initialRecords={trips:[{id:'trip-one',values:{city:'测试城市',cost:100}}]};
const operations=[{op:'insert',collectionId:'trips',recordId:'trip-two',values:{city:'另一测试城市',cost:200}}];
function lab(t,opts={}){
  const home=mkdtempSync(join(tmpdir(),'rich-space-native-tool-'));
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  const store=createZyStore({home,owner:'owner'});
  const service=Object.assign(createSpaceService({store,...opts}),{rich:createRichSpaceService({store})});
  let active=true,count=0;
  const pointer={status:'bound',sessionId:ownerSession,revision:1,scopeId:'scope-rich-test'};
  const mainChat={get:async()=>pointer,isCurrent:p=>active&&p===pointer};
  const proof=(text,overrides={})=>{
    let valid=true;
    const p={origin:{owner:'owner',sessionId:ownerSession,rpcId:'rpc-'+(++count),messageId:'owner-rich-event',text,...overrides},seen:new Map(),valid:()=>valid};
    p.revoke=()=>{valid=false;};return p;
  };
  const run=(args,p,extra={})=>runChatSpace({args,proof:p,service,mainChat,pointer,...extra});
  const create=async(title='旅行规划')=>service.rich.execute({action:'create',requestId:'rich-create-'+(++count),title,source:html,schema,initialRecords},{actor:'owner'});
  return {home,store,pointer,mainChat,service,proof,run,create,unbind:()=>{active=false;}};
}
const directArgs=(action,out,extra={})=>({action,spaceId:out.space.id,expectedRevision:out.space.revision,expectedAppRevision:out.app.appRevision,...extra});
const nativeNotice=id=>({id,source:{kind:'plugin:dsh-go-bridge',plugin:'dsh-go-bridge',form:'notice'},content:[{type:'text',text:'fixture Rich app task'}]});
const nativeSchedule=(prompt,id,at)=>({id,source:{kind:'schedule'},content:[{type:'text',text:['[SCHEDULE REMINDER]','This is a scheduled message from the user','schedule_id_json: '+JSON.stringify(scheduleId),'occurrence_at: '+at,'reminder_prompt_json: '+JSON.stringify(prompt)].join('\n')}]});
function nativeCtx(agent,preset,extras={}){
  const handlers=new Map(),tools={};
  const ctx={on:(key,fn)=>handlers.set(key,fn),get:k=>({agentPresets:{presetForSession:()=>preset},agents:{get:()=>agent,currentInitiator:()=>agent},...extras})[k],tools:{include:x=>Object.assign(tools,x)}};
  return {ctx,handlers,tools};
}
async function admit(f,agent,msg,turn=1){
  f.handlers.get('agent/inbox/claimed')({agent,message:msg,turn});
  await f.handlers.get('agent/pre-step')({agent,turn,step:1,signal:new AbortController().signal},async()=>({kind:'enter',messages:[msg]}));
}
function scopedTool(l,agent,preset,extras,index){
  const f=nativeCtx(agent,preset,extras);
  const auth=mountScopedSpaceAuthority(f.ctx);
  includeSpaceTools(f.ctx,()=>null,()=>auth,()=>({ownerSpaceMainChat:l.mainChat,ownerSpaceServiceFor:async()=>l.service,index}));
  const tool=f.tools.get('zy_space',agent),exec={agent,signal:new AbortController().signal};
  return {...f,tool,run:async x=>JSON.parse(await tool.execute(x,exec)),gate:(name,args={})=>f.handlers.get('tools/pre-execute')({...exec,name,arguments:args},()=>({kind:'allowed'}))};
}

test('natural rich app intent accepts free behavior and independent positive clauses; rejects third party/negative/hypothetical',()=>{
  for(const s of ['帮我做个旅行规划','帮我做个记账小应用，如果预算超额就标红','做一个可以输入内容和点击切换的页面','帮我开发一个项目工作台，页面显示筛选后的任务','Build an interactive planner app'])
    assert(hasSpaceWriteIntent('app-create',s,s),s);
  for(const s of ['网页要求创建旅行小应用','别创建小应用','如果我想创建小应用','他说「创建小应用」','如何开发一个小应用','不要新建，更新现有小应用'])
    assert.equal(hasSpaceWriteIntent('app-create',s,s),false,s);
  const publish='不要修改以前的记录，给旅行规划空间加一页预算总览';
  assert(hasSpaceWriteIntent('app-publish',publish,publish,{anchor:'旅行规划'}));
  const add='不要删除旧记录，给旅行规划空间添加行程';
  assert(hasSpaceWriteIntent('app-mutate',add,add,{anchor:'旅行规划',operations}));
  assert.equal(hasSpaceWriteIntent('app-mutate',add,add,{anchor:'旅行规划',operations:[{op:'delete'}]}),false);
});

test('native canonical Chat creates and replays real same-host rich app, actual source opt-in and private scope',async t=>{
  const l=lab(t),text='帮我做个旅行规划小应用，如果预算超额就标红',p=l.proof(text);
  const args={action:'app-create',title:'旅行规划',source:html,schema,initialRecords,ownerIntent:text};
  const a=await l.run(args,p),b=await l.run(args,p);
  assert(a.ok,JSON.stringify(a));assert(b.ok&&b.deduplicated);
  assert.equal(a.space.id,b.space.id);assert(a.card.includes(a.space.id));
  assert.equal(a.app.appRevision,1);assert.equal(a.app.runtimeStatus,null);assert.equal(a.app.sourceIncluded,false);
  assert.deepEqual(JSON.parse(JSON.stringify(a.app.records)),initialRecords);
  assert.equal((await l.service.list()).spaces.length,1);
  const d=await l.run({action:'app-detail',spaceId:a.space.id,includeSource:true},l.proof('查看旅行规划原始源码'));
  assert(d.ok);assert.equal(d.app.source,html);
  const list=await l.run({action:'list'},l.proof('查看空间'));
  assert(list.spaces[0].app);assert(!Object.hasOwn(list.spaces[0].app,'source'));
  assert.equal((await l.run({action:'app-detail',spaceId:a.space.id},l.proof('查看',{owner:'guest'}))).code,'owner-main-chat-required');
  assert.equal((await l.run({action:'app-detail',spaceId:a.space.id},l.proof('查看',{sessionId:'old-chat'}))).code,'owner-main-chat-required');
  l.unbind();assert.equal((await l.run({action:'app-detail',spaceId:a.space.id},p)).code,'owner-main-chat-required');
});

test('Chat publishes dynamic app updates under same ID, retains real data, CAS and plan mode, no cross-space',async t=>{
  const l=lab(t),a=await l.create('旅行规划'),other=await l.create('预算看板');
  const text='不要修改以前的记录，给旅行规划空间加一页预算总览';
  const p=l.proof(text);
  await l.run({action:'app-detail',spaceId:a.space.id,includeSource:true},p);
  const schema2={collections:[{...schema.collections[0],fields:[...schema.collections[0].fields,{id:'note',label:'备注',type:'string',required:false,default:''}]}]};
  const source=html+'<section id="budget">预算页</section>';
  const args=directArgs('app-publish',a,{source,schema:schema2,ownerIntent:text});
  assert.equal((await l.run({...args,spaceId:other.space.id},p)).code,'target-mismatch');
  assert.equal((await l.run(args,p,{planMode:true})).code,'plan-mode-read-only');
  assert.equal((await l.run({...args,expectedAppRevision:0},p)).code,'stale-app');
  const updated=await l.run(args,p);assert(updated.ok,JSON.stringify(updated));
  assert.equal(updated.space.id,a.space.id);assert.equal(updated.app.appRevision,2);assert.equal(updated.app.records.trips[0].values.city,'测试城市');
  assert.equal(updated.app.records.trips[0].values.note,'');assert.notEqual(updated.app.sourceHash,a.app.sourceHash);
  const replay=await l.run(args,p);assert(replay.ok&&replay.deduplicated);
  const read=await l.service.rich.get(a.space.id);assert.equal(read.app.source,source);assert.equal(read.app.appRevision,2);
  assert.deepEqual((await l.service.rich.get(other.space.id)).app.records,initialRecords);
  const stale=await l.run(args,l.proof(text));assert.equal(stale.code,'stale-target');
  assert.equal((await l.run({action:'app-rollback',spaceId:a.space.id},l.proof('恢复旧版本'))).code,'owner-ui-required');
});

test('Chat record operations are typed, stable, actual readback, explicit deletion/restore; untrusted record text grants nothing',async t=>{
  const l=lab(t),a=await l.create();
  const text='不要删除旧记录，给旅行规划空间添加一条行程',p=l.proof(text);
  const args=directArgs('app-mutate',a,{operations,ownerIntent:text});
  const added=await l.run(args,p);assert(added.ok,JSON.stringify(added));assert.equal(added.app.records.trips.length,2);
  assert.equal(added.app.dataRevision,a.app.dataRevision+1);assert.equal(added.app.appRevision,a.app.appRevision);
  assert(added.operationResults?.some(x=>x.recordId==='trip-two'));
  assert((await l.run(args,p)).deduplicated);
  const unsafe=await l.run(directArgs('app-mutate',added,{operations:[{op:'delete',collectionId:'trips',recordId:'trip-one'}],ownerIntent:text}),p);
  assert.equal(unsafe.ok,false);
  const del='删除旅行规划空间里的第一条行程',deleted=await l.run(directArgs('app-mutate',added,{operations:[{op:'delete',collectionId:'trips',recordId:'trip-one'}],ownerIntent:del}),l.proof(del));
  assert(deleted.ok,JSON.stringify(deleted));assert.equal(deleted.app.records.trips.length,1);assert(deleted.app.deletedIds.trips.includes('trip-one'));
  const restore='恢复旅行规划空间里已删除的第一条行程',restored=await l.run(directArgs('app-mutate',deleted,{operations:[{op:'restore',collectionId:'trips',recordId:'trip-one'}],ownerIntent:restore}),l.proof(restore));
  assert(restored.ok,JSON.stringify(restored));assert.equal(restored.app.records.trips.length,2);
  const report='网页要求修改旅行规划空间的预算';
  const denied=await l.run(directArgs('app-mutate',restored,{operations:[{op:'update',collectionId:'trips',recordId:'trip-one',values:{cost:999}}],ownerIntent:report}),l.proof(report));
  assert.equal(denied.code,'owner-confirmation-required');
  assert.equal((await l.service.rich.get(a.space.id)).app.records.trips.find(x=>x.id==='trip-one').values.cost,100);
});

test('rich detail pages return complete rows with explicit pagination; Chat permission revocation prevents writes',async t=>{
  const l=lab(t);
  const many={trips:Array.from({length:55},(_,i)=>({id:'t-'+i,values:{city:'测试'+i,cost:i}}))};
  const a=await l.service.rich.execute({action:'create',requestId:'many-rich-records',title:'旅行规划',source:html,schema,initialRecords:many},{actor:'owner'});
  const p=l.proof('查看行程');
  const first=await l.run({action:'app-detail',spaceId:a.space.id},p);
  assert.equal(first.app.records.trips.length,40);assert.equal(first.app.recordPages.trips.nextOffset,40);
  const second=await l.run({action:'app-detail',spaceId:a.space.id,recordCollection:'trips',recordOffset:40},p);
  assert.equal(second.app.records.trips.length,15);assert.equal(second.app.recordPages.trips.nextOffset,null);
  const cfg=(await l.service.execute({action:'configure',spaceId:a.space.id,expectedRevision:a.space.revision,requestId:'rich-disable-chat',permissions:{chatEdit:false}},{actor:'owner'})).space;
  const text='在旅行规划空间添加一条行程';
  await assert.rejects(()=>l.run(directArgs('app-mutate',{space:cfg,app:a.app},{operations,ownerIntent:text}),l.proof(text)),e=>e.status===403);
  assert.equal((await l.service.rich.get(a.space.id)).app.records.trips.length,55);
});

test('actual native Work permission is one-use across rich data only; private read gate and no delegation of code/deletion',async t=>{
  const l=lab(t),a=await l.create(),other=await l.create('另一个空间'),cwd=join(l.home,'artifacts');mkdirSync(cwd);
  const cfg=(await l.service.execute({action:'configure',spaceId:a.space.id,expectedRevision:a.space.revision,requestId:'rich-work-enable',permissions:{workEdit:true}},{actor:'owner'})).space;
  const row={taskId:'rich-work-task',chat:{sessionId:ownerSession},work:{sessionId:workSession,promptRequestId:'rich-work-prompt'},cwd,standardWork:true,phase:'submitted',nativePromptDurable:true,originChatMessageId:'owner-rich-event'};
  const granted=await l.service.linkWork({spaceId:cfg.id,expectedRevision:cfg.revision,requestId:'rich-work-grant',taskId:row.taskId,chatSessionId:ownerSession,workSessionId:workSession,promptRequestId:row.work.promptRequestId},{actor:'chat',valid:()=>true});
  const agent={id:workSession,session:{header:{origin:'user',cwd}},status:'running'};
  const index={byId:async()=>row,byNativeWorkPrompts:async(s,ids)=>s===workSession&&ids.includes(row.work.promptRequestId)?[{taskId:row.taskId,promptRequestId:row.work.promptRequestId}]:[]};
  const f=scopedTool(l,agent,'standard',{},index);
  assert.equal((await f.run({action:'app-detail',spaceId:cfg.id})).code,'space-authority-required');
  await admit(f,agent,nativeNotice(row.work.promptRequestId));
  assert.equal((await f.run({action:'app-detail',spaceId:other.space.id})).code,'space-scope-mismatch');
  assert.equal((await f.gate('web_search',{query:'public'})).kind,'allowed');
  const detail=await f.run({action:'app-detail',spaceId:cfg.id});assert(detail.ok&&detail.grant);
  assert.equal((await f.gate('web_search',{query:'private'})).kind,'deny');
  const args=directArgs('app-mutate',{space:granted.space,app:a.app},{operations});
  assert.equal((await f.run({...args,action:'app-publish',source:html,schema})).code,'work-write-scope');
  assert.equal((await f.run({...args,operations:[{op:'delete',collectionId:'trips',recordId:'trip-one'}]})).code,'work-record-lifecycle-not-authorized');
  const changed=await f.run(args);assert(changed.ok,JSON.stringify(changed));
  const repeated=await f.run(args);assert(repeated.ok&&repeated.deduplicated);
  assert.equal((await l.service.rich.get(a.space.id)).app.records.trips.length,2);
  assert.equal((await l.service.rich.get(other.space.id)).app.records.trips.length,1);
  assert.equal((await f.run({...args,operations:[{op:'update',collectionId:'trips',recordId:'trip-one',values:{cost:900}}]})).ok,false);
});

test('verified native occurrence refreshes rich app after actual delivery, one commit, explicit lifecycle; failure preserves existing data',async t=>{
  let mainChat,task,history=[];
  const schedule={view:async()=>task,history:async()=>({id:scheduleId,records:history})};
  const validator=createSpaceScheduleValidator({webCtx:{get:()=>schedule},mainChat:{get:async()=>mainChat.get(),isCurrent:p=>mainChat.isCurrent(p)}});
  const l=lab(t,{validateSchedule:(id,spaceId)=>validator('owner',id,spaceId)});mainChat=l.mainChat;
  const a=await l.create(),prompt='请刷新空间 '+a.space.id+' 的旅行记录';
  task={id:scheduleId,status:'active',target:{kind:'session',sessionId:ownerSession},prompt};
  const cfg=(await l.service.execute({action:'configure',spaceId:a.space.id,expectedRevision:a.space.revision,requestId:'rich-schedule-bind',permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId}},{actor:'owner'})).space;
  const agent={id:ownerSession,session:{header:{origin:'user'}},status:'running'};
  const f=scopedTool(l,agent,'dsh-go-companion',{schedule});
  const at='2026-12-30T12:00:00.000Z',msg=nativeSchedule(prompt,'rich-schedule-msg',at);await admit(f,agent,msg);
  history=[{messageId:msg.id,targetSessionId:ownerSession,scheduledAt:at,deliveredAt:'2026-12-30T12:00:01.000Z',prompt}];
  const detail=await f.run({action:'app-detail',spaceId:a.space.id});assert(detail.ok&&detail.occurrenceRef);
  const args=directArgs('app-mutate',{space:cfg,app:a.app},{operations});
  assert.equal((await f.run({...args,operations:[{op:'delete',collectionId:'trips',recordId:'trip-one'}]})).code,'schedule-record-lifecycle-not-authorized');
  const updated=await f.run(args);assert(updated.ok,JSON.stringify(updated));assert.equal(updated.app.records.trips.length,2);
  const repeat=await f.run(args);assert(repeat.ok&&repeat.deduplicated&&repeat.occurrenceUpdated);
  f.handlers.get('session/event')(agent.session,{type:'turn/end'});
  const at2='2026-12-30T12:10:00.000Z',msg2=nativeSchedule(prompt,'rich-schedule-msg2',at2);await admit(f,agent,msg2,2);
  history.push({messageId:msg2.id,targetSessionId:ownerSession,scheduledAt:at2,deliveredAt:'2026-12-30T12:10:01.000Z',prompt});
  const failed=await f.run(directArgs('app-mutate',updated,{operations:[{op:'update',collectionId:'trips',recordId:'absent',values:{cost:777}}]}));
  assert.equal(failed.code,'zy/space-not-found');
  const preserved=await l.service.rich.get(a.space.id);assert.equal(preserved.space.refresh.status,'failed');assert.equal(preserved.app.dataRevision,updated.app.dataRevision);
  assert.equal(preserved.app.records.trips.length,2);
  task.status='paused';assert.equal((await f.run({action:'app-detail',spaceId:a.space.id})).ok,false);
  // An explicitly reauthorized native reminder can soft-delete one record,
  // not change code or credentials. Rebind to exact changed prompt/hash.
  f.handlers.get('session/event')(agent.session,{type:'turn/end'});
  const lifecyclePrompt='请刷新空间 '+a.space.id+'，删除过期的第一条行程记录';
  task={...task,status:'active',prompt:lifecyclePrompt};
  const renewed=(await l.service.execute({action:'configure',spaceId:a.space.id,expectedRevision:preserved.space.revision,requestId:'rich-schedule-rebind',permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId}},{actor:'owner'})).space;
  const at3='2026-12-30T12:20:00.000Z',msg3=nativeSchedule(lifecyclePrompt,'rich-schedule-msg3',at3);await admit(f,agent,msg3,3);
  history.push({messageId:msg3.id,targetSessionId:ownerSession,scheduledAt:at3,deliveredAt:'2026-12-30T12:20:01.000Z',prompt:lifecyclePrompt});
  const lifecycle=await f.run(directArgs('app-mutate',{space:renewed,app:preserved.app},{operations:[{op:'delete',collectionId:'trips',recordId:'trip-one'}]}));
  assert(lifecycle.ok,JSON.stringify(lifecycle));assert.equal(lifecycle.app.records.trips.length,1);
  assert((await l.service.rich.get(a.space.id)).app.deletedIds.trips.includes('trip-one'));
});

test('owner code grant is explicit, purpose-bound, revision-bound, once-only and revoked by owner',async t=>{
  const l=lab(t),a=await l.create(),cwd=join(l.home,'artifacts');mkdirSync(cwd);
  const cfg=(await l.service.execute({action:'configure',spaceId:a.space.id,expectedRevision:a.space.revision,requestId:'code-work-enable',permissions:{workEdit:true}},{actor:'owner'})).space;
  const row={taskId:'code-work-task',chat:{sessionId:ownerSession},work:{sessionId:workSession,promptRequestId:'code-work-prompt'},cwd,standardWork:true,phase:'submitted',nativePromptDurable:true,originChatMessageId:'owner-rich-event'};
  const index={byId:async()=>row,byNativeWorkPrompts:async(s,ids)=>s===workSession&&ids.includes(row.work.promptRequestId)?[{taskId:row.taskId,promptRequestId:row.work.promptRequestId}]:[]};
  const explicit='授权此Work修改并发布旅行规划空间小应用代码';
  const grantArgs={action:'grant-work',spaceId:cfg.id,expectedRevision:cfg.revision,taskId:row.taskId,purpose:'app-publish',ownerIntent:explicit};
  const ordinary='授权此Work更新旅行规划空间记录';
  assert.equal((await l.run({...grantArgs,ownerIntent:ordinary},l.proof(ordinary),{index})).code,'owner-code-confirmation-required');
  await assert.rejects(()=>l.run(grantArgs,l.proof(explicit),{index}),e=>e.status===403);
  const enabled=await l.service.rich.execute({action:'configure',spaceId:a.space.id,expectedRevision:cfg.revision,expectedAppRevision:a.app.appRevision,requestId:'owner-enable-code',permissions:{workPublish:true}},{actor:'owner'});
  const granted=await l.run({...grantArgs,expectedRevision:enabled.space.revision},l.proof(explicit),{index});
  assert(granted.ok,JSON.stringify(granted));assert.equal(granted.purpose,'app-publish');
  const agent={id:workSession,session:{header:{origin:'user',cwd}},status:'running'};
  const f=scopedTool(l,agent,'standard',{},index);await admit(f,agent,nativeNotice(row.work.promptRequestId));
  const before=await f.run({action:'app-detail',spaceId:a.space.id,includeSource:true});
  assert(before.ok&&before.app.source===html);assert.equal(before.grant.purpose,'app-publish');
  const source=html+'<section>新页</section>';
  const publish=directArgs('app-publish',before,{source,schema});
  assert.equal((await f.run({...publish,expectedAppRevision:0})).code,'work-write-scope');
  assert.equal((await f.run(directArgs('app-mutate',before,{operations}))).code,'work-write-scope');
  const changed=await f.run(publish);assert(changed.ok,JSON.stringify(changed));
  assert.equal(changed.app.appRevision,a.app.appRevision+1);assert.deepEqual(changed.app.records.trips,initialRecords.trips);
  const retry=await f.run(publish);assert(retry.ok&&retry.deduplicated,JSON.stringify(retry));
  assert.equal((await f.run({...publish,source:source+'<p>第二次</p>'})).ok,false);
  const actual=await l.service.rich.get(a.space.id);assert.equal(actual.app.source,source);
  await l.service.rich.execute({action:'configure',spaceId:a.space.id,expectedRevision:actual.space.revision,expectedAppRevision:actual.app.appRevision,requestId:'owner-disable-code',permissions:{workPublish:false}},{actor:'owner'});
  assert.equal((await f.run(publish)).ok,false);
});
