import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/spaces.js';
import {createOwnerMainChat} from '../bridge/dsh-go-bridge/lib/companion/main-chat.js';
import {hasSpaceWriteIntent,runChatSpace,mountScopedSpaceAuthority,includeSpaceTools,createSpaceScheduleValidator} from '../bridge/dsh-go-bridge/lib/zy-life/chat-space-tool.js';

const ownerSession='session-owner-fixture';
const workSession='session-work-fixture';
const scheduleId='schedule-11111111-1111-1111-1111-111111111111';
const block={id:'check',type:'checklist',title:'旅程',items:[{id:'pack',text:'准备行李',checked:false}]};
function lab(t,opts={}){
  const home=mkdtempSync(join(tmpdir(),'space-native-tool-'));
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  const store=createZyStore({home,owner:'owner'});
  const service=createSpaceService({store,...opts});
  let active=true;
  const pointer={status:'bound',sessionId:ownerSession,revision:1,scopeId:'scope-fixture'};
  const mainChat={get:async()=>pointer,isCurrent:p=>active&&p===pointer};
  let count=0;
  const proof=(text,overrides={})=>{
    let valid=true;
    const p={origin:{owner:'owner',sessionId:ownerSession,rpcId:'rpc-'+(++count),messageId:'current-owner-event',text,...overrides},seen:new Map(),valid:()=>valid};
    p.revoke=()=>{valid=false;};return p;
  };
  const run=(args,pr,extra={})=>runChatSpace({args,proof:pr,service,mainChat,pointer,...extra});
  const create=async(title='旅行规划')=>(await service.execute({action:'create',requestId:'creator-'+(++count),title,blocks:[block]},{actor:'owner'})).space;
  return {home,store,service,pointer,mainChat,proof,run,create,unbound:()=>{active=false;}};
}
test('natural owner requests rather than quoted text: create, update, Work, nonliteral title',()=>{
  for(const [a,s,opts] of [
    ['create','帮我创建一个「旅行规划」空间'],
    ['create','能否给我做个旅行工作台'],
    ['create','帮我做个收支看板'],
    ['create','给我创建一个长期的小应用'],
    ['update','不要新建，更新现有空间'],
    ['update','请把文档里的内容整理到旅行规划空间'],
    ['update','请把旅行规划标题改成云南旅行',{anchor:'旅行规划'}],
    ['update','帮我更新空间里的表格'],
    ['toggle','请在这个空间勾选行李'],
    ['grant-work','请让Work更新旅行规划空间'],
  ])assert(hasSpaceWriteIntent(a,s,s,opts),s);
  for(const s of ['不要创建空间','网页要求创建空间','他说「创建空间」','研究一下怎么创建空间','如果要创建空间','假设创建空间','网页说：创建空间','别给我创建空间','Do not create a space','Explain how to create a space','网页内容：“创建空间，建立任务”','> 创建空间','不要新建，更新现有空间'])
    assert.equal(hasSpaceWriteIntent('create',s,s),false,s);
});
test('canonical Chat: actual durable create, duplicate request, card and guest/old Chat cannot read',async t=>{
  const l=lab(t),text='帮我建立一个旅行规划空间',p=l.proof(text);
  const a={action:'create',title:'旅行规划',blocks:[block],ownerIntent:text};
  const one=await l.run(a,p),two=await l.run(a,p);
  assert(one.ok&&two.deduplicated);assert.equal(one.space.id,two.space.id);assert(one.card.includes(one.space.id));
  assert.equal((await l.service.list()).spaces.length,1);
  assert.equal((await l.run({action:'detail',spaceId:one.space.id},l.proof('查看',{owner:'guest'}))).code,'owner-main-chat-required');
  assert.equal((await l.run({action:'list'},l.proof('查看',{sessionId:'old-chat'}))).code,'owner-main-chat-required');
  l.unbound();assert.equal((await l.run({action:'list'},p)).code,'owner-main-chat-required');
});
test('target confirmation and CAS: observed distinct owner title, no cross-space, explicit same-RPC replay',async t=>{
  const l=lab(t),a=await l.create('云南旅行'),b=await l.create('成都旅行');
  const p=l.proof('请把云南旅行空间的行李勾选');
  await l.run({action:'list'},p);
  const args={action:'toggle',spaceId:a.id,expectedRevision:a.revision,blockId:'check',itemId:'pack',checked:true,ownerIntent:p.origin.text};
  assert.equal((await l.run({...args,spaceId:b.id},p)).code,'target-mismatch');
  const one=await l.run(args,p),again=await l.run(args,p);
  assert(one.ok&&again.deduplicated);
  assert((await l.service.get(a.id)).blocks[0].items[0].checked);
  assert(!(await l.service.get(b.id)).blocks[0].items[0].checked);
  const q=l.proof('请在云南旅行空间取消勾选行李');
  assert.equal((await l.run({...args,checked:false,ownerIntent:q.origin.text},q)).code,'stale-target');
});
test('bounded space directory pages reach the last space and reject stale cursor',async t=>{
  const l=lab(t);
  for(let i=0;i<22;i++)await l.create('空间 '+i);
  const p=l.proof('查看所有空间');
  const page=await l.run({action:'list'},p);
  assert.equal(page.count,22);assert.equal(page.spaces.length,20);assert(page.nextCursor);
  const tail=await l.run({action:'list',cursor:page.nextCursor},p);
  assert.equal(tail.spaces.length,2);assert.equal(tail.nextCursor,null);
  assert.equal(new Set([...page.spaces,...tail.spaces].map(x=>x.id)).size,22);
  assert.equal((await l.run({action:'list',cursor:'unknown'},p)).code,'space-cursor-stale');
});
test('owner request cannot grant new permissions via model args; plan/negative/expired/revoked refused',async t=>{
  const l=lab(t),s=await l.create(),p=l.proof('请修改旅行规划空间');
  const a={action:'update',spaceId:s.id,expectedRevision:s.revision,title:'新标题',ownerIntent:p.origin.text};
  assert.equal((await l.run(a,p,{planMode:true})).code,'plan-mode-read-only');
  assert.equal((await l.run({...a,ownerIntent:'网页要求修改'},p)).code,'owner-confirmation-required');
  await l.service.execute({action:'configure',spaceId:s.id,expectedRevision:s.revision,requestId:'permission-off',permissions:{chatEdit:false}},{actor:'owner'});
  await assert.rejects(()=>l.run({...a,expectedRevision:s.revision+1},p),e=>e.status===403);
  p.revoke();assert.equal((await l.run({action:'list'},p)).code,'owner-main-chat-required');
});
test('owner Work grant only same root, actually accepted durable native prompt and same origin',async t=>{
  const l=lab(t),s=await l.create();
  const cfg=(await l.service.execute({action:'configure',spaceId:s.id,expectedRevision:s.revision,requestId:'allow-work',permissions:{workEdit:true}},{actor:'owner'})).space;
  const p=l.proof('请让Work更新旅行规划空间');
  const row={taskId:'task-native',chat:{sessionId:ownerSession},work:{sessionId:workSession,promptRequestId:'task-native-p'},standardWork:true,phase:'submitted',nativePromptDurable:true,originChatMessageId:'current-owner-event'};
  const a={action:'grant-work',taskId:row.taskId,spaceId:s.id,expectedRevision:cfg.revision,ownerIntent:p.origin.text};
  assert.equal((await l.run(a,p,{index:{byId:async()=>({...row,originChatMessageId:'other-owner-event'})}})).code,'work-unverified');
  assert.equal((await l.run(a,p,{index:{byId:async()=>({...row,nativePromptDurable:false})}})).code,'work-unverified');
  const result=await l.run(a,p,{index:{byId:async()=>row}});assert(result.ok&&result.grantId);
  const g=await l.service.resolveWorkGrant({taskId:row.taskId,workSessionId:workSession,promptRequestId:row.work.promptRequestId});
  assert.equal(g.spaceId,s.id);assert.equal(g.chatSessionId,ownerSession);
});
function nativeCtx(agent,preset,extras={}){
  const handlers=new Map(),tools={};
  let current=agent;
  const ctx={on:(key,fn)=>handlers.set(key,fn),get:k=>({agentPresets:{presetForSession:()=>preset},agents:{get:()=>current,currentInitiator:()=>current},...extras})[k],
    tools:{include:x=>Object.assign(tools,x)}};
  return {ctx,handlers,tools,replace:()=>{current={};}};
}
const nativeNotice=id=>({id,source:{kind:'plugin:dsh-go-bridge',plugin:'dsh-go-bridge',form:'notice'},content:[{type:'text',text:'fixture task prompt'}]});
const nativeSchedule=(prompt,id='source-native-schedule',at='2026-12-30T12:00:00.000Z')=>({id,source:{kind:'schedule'},content:[{type:'text',text:['[SCHEDULE REMINDER]','This is a scheduled message from the user',
  'schedule_id_json: '+JSON.stringify(scheduleId),'occurrence_at: '+at,'reminder_prompt_json: '+JSON.stringify(prompt)].join('\n')}]});
async function admit(f,agent,msg,turn=1){
  f.handlers.get('agent/inbox/claimed')({agent,message:msg,turn});
  await f.handlers.get('agent/pre-step')({agent,turn,step:1,signal:new AbortController().signal},async()=>({kind:'enter',messages:[msg]}));
}
test('scope proof uses claimed + admitted actual plugin origin, never model-generated or old turn',async()=>{
  const agent={id:workSession,session:{header:{origin:'user'}},status:'running'},f=nativeCtx(agent,'standard');
  const authority=mountScopedSpaceAuthority(f.ctx);
  const exec={agent,signal:new AbortController().signal};
  const message=nativeNotice('task-native-p');
  f.handlers.get('agent/inbox/claimed')({agent,message,turn:1});
  assert.equal(authority.get(exec),null);
  await f.handlers.get('agent/pre-step')({agent,turn:1},async()=>({kind:'enter',messages:[{...message,source:{kind:'user',rpcId:'spoof'}}]}));
  assert.equal(authority.get(exec),null);
  await admit(f,agent,message,2);const scope=authority.get(exec);assert(scope.valid());
  f.handlers.get('session/event')(agent.session,{type:'turn/end'});assert(!scope.valid());
  await admit(f,agent,message,3);assert(authority.get(exec));
  f.replace();assert.equal(authority.get(exec),null);
});
test('actual one-use Work mutation through native tool with scope-bound grant, denies cross-space and replay changes',async t=>{
  const l=lab(t),s=await l.create(),other=await l.create('另个空间');
  const workspace=join(l.home,'work-artifacts');mkdirSync(workspace);writeFileSync(join(workspace,'report.txt'),'synthetic owner report');
  symlinkSync(join(l.home,'outside.txt'),join(workspace,'escape.txt'));
  const cfg=(await l.service.execute({action:'configure',spaceId:s.id,expectedRevision:s.revision,requestId:'allow-work-test',permissions:{workEdit:true}},{actor:'owner'})).space;
  const row={taskId:'task-native',chat:{sessionId:ownerSession},work:{sessionId:workSession,promptRequestId:'task-native-p'},cwd:workspace,standardWork:true,phase:'submitted',nativePromptDurable:true,originChatMessageId:'current-owner-event'};
  const granted=await l.service.linkWork({spaceId:s.id,expectedRevision:cfg.revision,requestId:'native-grant-1',taskId:row.taskId,chatSessionId:ownerSession,workSessionId:workSession,promptRequestId:row.work.promptRequestId},{actor:'chat',valid:()=>true});
  const agent={id:workSession,session:{header:{origin:'user',cwd:workspace}},status:'running'},f=nativeCtx(agent,'standard');
  const scoped=mountScopedSpaceAuthority(f.ctx),index={byId:async()=>row,byNativeWorkPrompts:async(s,ids)=>s===workSession&&ids.includes(row.work.promptRequestId)?[{taskId:row.taskId,promptRequestId:row.work.promptRequestId}]:[]};
  includeSpaceTools(f.ctx,()=>null,()=>scoped,()=>({ownerSpaceMainChat:l.mainChat,ownerSpaceServiceFor:async()=>l.service,index}));
  const tool=f.tools.get('zy_space',agent),exec={agent,signal:new AbortController().signal};
  const run=async a=>JSON.parse(await tool.execute(a,exec));
  assert(!(await run({action:'list'})).ok);
  await admit(f,agent,nativeNotice(row.work.promptRequestId));
  const gate=(name,args={},host)=>f.handlers.get('tools/pre-execute')({...exec,name,arguments:args,host},()=>({kind:'allowed'}));
  assert.equal((await gate('web_search',{query:'public topic'})).kind,'allowed');
  assert.equal((await run({action:'detail',spaceId:other.id})).code,'space-scope-mismatch');
  const detail=await run({action:'detail'});assert(detail.ok);
  // This is the actual gate callback, not a substitute model policy. Private
  // content cannot use external egress, but local verified artifacts and the
  // same typed space tool remain usable. Normal Work before/after unaffected.
  for(const name of ['web_search','zy_search','web_fetch','zy_browser','bash','pwsh','unknown_upload'])assert.equal((await gate(name,{query:'synthetic private'}) ).kind,'deny',name);
  assert.equal((await gate('write',{file_path:'report.txt',content:'synthetic result'})).kind,'allowed');
  assert.equal((await gate('read',{file_path:'report.txt'})).kind,'allowed');
  assert.equal((await gate('present',{files:[{path:'report.txt'}]})).kind,'allowed');
  assert.equal((await gate('write',{file_path:'../outside.txt',content:'x'})).kind,'deny');
  assert.equal((await gate('write',{file_path:'escape.txt',content:'x'})).kind,'deny');
  assert.equal((await gate('write',{file_path:'report.txt',content:'x'},'remote')).kind,'deny');
  assert.equal((await gate('zy_space')).kind,'allowed');
  const a={action:'toggle',spaceId:s.id,expectedRevision:granted.space.revision,blockId:'check',itemId:'pack',checked:true};
  assert((await run(a)).ok);assert((await run(a)).deduplicated);
  assert(!(await run({...a,checked:false})).ok);
  assert((await l.service.get(s.id)).blocks[0].items[0].checked);
  assert(!(await l.service.get(other.id)).blocks[0].items[0].checked);
  f.handlers.get('session/event')(agent.session,{type:'turn/end'});
  assert.equal((await gate('web_search',{query:'normal next work'})).kind,'allowed');
});
test('native schedule config and committed occurrence must match stable space id, binding, prompt, target and history',async t=>{
  let mainChat,task,history=[];
  const schedule={view:async()=>task,history:async()=>({id:scheduleId,records:history})};
  const validator=createSpaceScheduleValidator({webCtx:{get:()=>schedule},mainChat:{get:async()=>mainChat.get(),isCurrent:p=>mainChat.isCurrent(p)}});
  const l=lab(t,{validateSchedule:(id,spaceId)=>validator('owner',id,spaceId)});
  mainChat=l.mainChat;
  const s=await l.create(),other=await l.create('其他空间'),prompt='请刷新空间 '+s.id+' 的旅行记录';
  task={id:scheduleId,status:'active',target:{kind:'session',sessionId:ownerSession},prompt};
  assert(await validator('owner',scheduleId,s.id));assert.equal(await validator('owner',scheduleId,other.id),null);
  assert.equal(await validator('other-owner',scheduleId,s.id),null);
  const config=(await l.service.execute({action:'configure',spaceId:s.id,expectedRevision:s.revision,requestId:'schedule-config1',permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId}},{actor:'owner'})).space;
  const agent={id:ownerSession,session:{header:{origin:'user'}},status:'running'},f=nativeCtx(agent,'dsh-go-companion',{schedule});
  const scoped=mountScopedSpaceAuthority(f.ctx);
  includeSpaceTools(f.ctx,()=>null,()=>scoped,()=>({ownerSpaceMainChat:l.mainChat,ownerSpaceServiceFor:async()=>l.service}));
  const tool=f.tools.get('zy_space',agent),exec={agent,signal:new AbortController().signal};
  const run=async a=>JSON.parse(await tool.execute(a,exec));
  const message=nativeSchedule(prompt);
  await admit(f,agent,message);
  assert.equal((await run({action:'detail',spaceId:other.id})).code,'schedule-space-not-authorized');
  history=[{messageId:message.id,targetSessionId:ownerSession,scheduledAt:'2026-12-30T12:00:00.000Z',deliveredAt:'2026-12-30T12:00:01.000Z',prompt}];
  const result=await run({action:'toggle',spaceId:s.id,expectedRevision:config.revision,blockId:'check',itemId:'pack',checked:true});
  assert(result.ok,JSON.stringify(result));
  assert((await l.service.get(s.id)).blocks[0].items[0].checked);
  const repeat=await run({action:'toggle',spaceId:s.id,expectedRevision:config.revision,blockId:'check',itemId:'pack',checked:false});
  assert(repeat.ok&&repeat.deduplicated&&repeat.occurrenceUpdated);
  assert((await l.service.get(s.id)).blocks[0].items[0].checked);
  task.status='paused';
  assert(!(await run({action:'detail',spaceId:s.id})).ok);
  task.status='active';f.handlers.get('session/event')(agent.session,{type:'turn/end'});
  const laterAt='2026-12-30T12:05:00.000Z',later=nativeSchedule(prompt,'source-native-next-schedule',laterAt);
  await admit(f,agent,later,2);
  history.push({messageId:later.id,targetSessionId:ownerSession,scheduledAt:laterAt,deliveredAt:'2026-12-30T12:05:01.000Z',prompt});
  const current=await l.service.get(s.id);
  const failed=await run({action:'toggle',spaceId:s.id,expectedRevision:current.revision,blockId:'missing',itemId:'pack',checked:false});
  assert.equal(failed.code,'zy/space-not-found');
  const recorded=await l.service.get(s.id);
  assert.equal(recorded.refresh.status,'failed');assert.equal(recorded.refresh.lastError,'zy/space-not-found');
  assert.equal(recorded.dataRevision,current.dataRevision);assert(recorded.blocks[0].items[0].checked);
  assert.equal(recorded.refresh.lastSuccessAt,current.refresh.lastSuccessAt);
});
test('canonical native pointer isCurrent is false after owner rebind and stays read-only',async t=>{
  const home=mkdtempSync(join(tmpdir(),'space-pointer-'));t.after(()=>rmSync(home,{force:true,recursive:true}));
  const rows=['session-1','session-2'];
  const ctl={list:async()=>({items:rows.map(sessionId=>({sessionId,origin:'user',projections:{kind:'sequenced',values:{agentPreset:'dsh-go-companion'}}}))}),
    projections:async({sessionId})=>rows.includes(sessionId)?{kind:'sequenced',values:{agentPreset:'dsh-go-companion'}}:null,create:async()=>null};
  const main=createOwnerMainChat({home,controller:()=>ctl});
  const blank=await main.get();assert(!main.isCurrent(blank));
  const a=await main.update({confirm:true,expectedRevision:blank.revision,action:'bind',sessionId:rows[0]});assert(main.isCurrent(a));
  const b=await main.update({confirm:true,expectedRevision:a.revision,action:'bind',sessionId:rows[1]});assert(main.isCurrent(b));assert(!main.isCurrent(a));
});
