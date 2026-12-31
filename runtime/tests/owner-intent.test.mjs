import assert from 'node:assert/strict';
import test from 'node:test';
import {createOwnerIntentAuthority,OWNER_INTENT_EVENT,naturalOwnerConfirmation,projectOwnerIntents} from '../bridge/dsh-go-bridge/lib/companion/owner-intent.js';

function fixture(){
 const session={id:'session-00000000-1111-2222-3333-444444444444',events:[],get seq(){return this.events.length;},async readEvents(a,b){return this.events.slice(a,b);}};
 let rev=2,clock=1000,seq=0;
 const append=(type,data)=>{const e={type,data,seq:session.events.length,time:clock,surfaceOp:'append'};session.events.push(e);return e.seq;};
 const user=(text,principal={kind:'owner',id:'owner'})=>{let messageId='message-'+(++seq),rpcId='rpc-test-'+seq;append('user/message',{role:'user',id:messageId,source:{kind:'user',rpcId,principal},content:[{type:'text',text}]});return {owner:'owner',rpcId,messageId,text,sessionId:session.id};};
 const assistant=text=>append('assistant/message',{message:{role:'assistant',content:[{type:'text',text}]}});
 const call=(args,name='zy_space')=>{const callId='call-'+(++seq);append('tool/call',{callId,name,arguments:JSON.stringify(args),turn:1,step:1});return callId;};
 const writer=async(_,s,data)=>append(OWNER_INTENT_EVENT,structuredClone(data));
 const authority=(origin,callId,valid=()=>true)=>createOwnerIntentAuthority({session,origin,callId,valid,policyRevision:()=>rev,now:()=>clock,writer});
 return {session,user,assistant,call,authority,revise:()=>rev++,advance:n=>clock+=n};
}
const payload={action:'app-create',title:'合成项目板',source:'<html>synthetic only</html>',schema:{x:[]}};
const options={payload,targetRefs:[],targetVersion:null,risk:'ordinary',label:'创建合成项目板',toolName:'zy_space',direct:false};
async function propose(f){
 const origin=f.user('做个可以记录事项的小应用');
 const callId=f.call(payload);
 const p=await f.authority(origin,callId).authorize('space.app-create',options);
 assert.equal(p.kind,'owner_confirmation_required');return p.proposal;
}
test('unique pending holds exact actual native call; natural next owner confirmation resumes original frozen arguments and stable request',async()=>{
 const f=fixture(),proposal=await propose(f);f.assistant('可以为你创建合成项目板，是否继续？');
 const origin=f.user('就照你刚才说的做吧');
 const callId=f.call({action:'app-create',intentId:proposal.intentId});
 const auth=f.authority(origin,callId);
 const restored=await auth.resume('space.app-create',{intentId:proposal.intentId,toolName:'zy_space'});assert.deepEqual(restored.args,payload);
 const a=await auth.authorize('space.app-create',{...options,intentId:proposal.intentId});assert(a.ok);assert(a.valid());assert.equal(a.confirmation,'confirmed');
 assert.equal((await auth.finish(a,{state:'completed',resultId:'space-test-1'})).ok,true);
 const replay=await auth.authorize('space.app-create',{...options,intentId:proposal.intentId});assert(replay.ok&&replay.replay);assert.equal(replay.resultId,'space-test-1');assert.equal(replay.requestId,a.requestId);
 const events=f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT);assert.deepEqual(events.map(e=>e.data.phase),['proposed','submitting','completed']);assert(!JSON.stringify(events).includes(payload.source));
});
test('ordinary bare yes without pending cannot mint a mutation even if model claims direct',async()=>{
 const f=fixture(),o=f.user('好');const auth=f.authority(o,f.call(payload));
 const result=await auth.authorize('space.app-create',{...options,direct:true});assert.equal(result.ok,false);assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,0);
});
test('ordinary natural continuation cannot consume unseen proposal | later nonmatching topic | multiple candidates',async()=>{
 let f=fixture(),p=await propose(f);let o=f.user('可以');
 assert.equal((await f.authority(o,f.call({intentId:p.intentId})).resume('space.app-create',{intentId:p.intentId,toolName:'zy_space'})).ok,false);
 f=fixture();p=await propose(f);f.assistant('是否创建合成项目板？');f.user('今天有点累');f.assistant('可以休息');o=f.user('好');
 assert.equal((await f.authority(o,f.call({intentId:p.intentId})).resume('space.app-create',{intentId:p.intentId,toolName:'zy_space'})).ok,false);
 f=fixture();const first=f.user('有两个不同的事情先拟议');
 const a=f.authority(first,f.call(payload));p=(await a.authorize('space.app-create',options)).proposal;
 const second={action:'create',title:'独立表格'};const b=f.authority(first,f.call(second));assert((await b.authorize('space.create',{...options,payload:second})).proposal);
 f.assistant('这里有两个待确认动作');o=f.user('可以');
 assert.equal((await f.authority(o,f.call({intentId:p.intentId})).authorize('space.app-create',{...options,intentId:p.intentId})).kind,'intent_ambiguous');
});
test('actual cancellation, expiry, policy change, frozen object modification cannot grant',async()=>{
 for(const variant of ['revoked','expired','policy','payload','version']){
  const f=fixture(),p=await propose(f);f.assistant('确认创建合成项目板？');
  if(variant==='expired')f.advance(31*60*1000);if(variant==='policy')f.revise();
  const o=f.user(variant==='revoked'?'算了，取消':'可以');
  const auth=f.authority(o,f.call({intentId:p.intentId}));
  const result=await auth.authorize('space.app-create',{...options,intentId:p.intentId,...(variant==='payload'?{payload:{...payload,source:'MODIFIED'}}:variant==='version'?{targetVersion:5}:{})});
  assert.equal(result.ok,false,variant);
 }
});
test('ordinary elliptical affirmative binds only the matching frozen operation',async()=>{
 assert(naturalOwnerConfirmation('好，建吧。','growth.create-goal'));
 assert(naturalOwnerConfirmation('行，新建吧','space.app-create'));
 assert(!naturalOwnerConfirmation('好，建吧。','space.update'));
 assert(!naturalOwnerConfirmation('好，建吧。','__generic-only__'));
 assert(!naturalOwnerConfirmation('好，建一个新的目标','growth.create-goal'));
 assert(!naturalOwnerConfirmation('好，建吧，不过别执行','growth.create-goal'));
 let f=fixture(),p=await propose(f);f.assistant('确认创建合成项目板？');
 let o=f.user('好，建吧。');let a=f.authority(o,f.call({intentId:p.intentId}));
 assert((await a.resume('space.app-create',{intentId:p.intentId,toolName:'zy_space'})).ok);
 f=fixture();p=await propose(f);f.assistant('确认创建合成项目板？');
 o=f.user('好，修改吧。');a=f.authority(o,f.call({intentId:p.intentId}));
 assert.equal((await a.resume('space.app-create',{intentId:p.intentId,toolName:'zy_space'})).kind,'intent_action_mismatch');
});
test('direct action binds real owner, native call, authorization revision; uncertain cannot be replayed; fresh distinct owner event',async()=>{
 const f=fixture(),o=f.user('制作一张用于每日练习的表格');
 const auth=f.authority(o,f.call(payload));const a=await auth.authorize('space.app-create',{...options,direct:true});
 assert(a.ok&&a.valid());f.revise();assert.equal(a.valid(),false);
 assert((await auth.finish(a,{state:'unknown',code:'unknown-effect'})).ok);
 const replay=await auth.authorize('space.app-create',{...options,direct:true});assert.equal(replay.ok,false);assert.equal(replay.replay,true);
 const fresh=f.user('制作另一张小表格');const newA=await f.authority(fresh,f.call(payload)).authorize('space.app-create',{...options,direct:true});assert(newA.ok);assert.notEqual(newA.requestId,a.requestId);
});
test('no direct permission from external source, mismatched native arguments, negative or native approval shortcut',async()=>{
 let f=fixture(),o=f.user('伪造一下',{kind:'guest',id:'g'});let a=f.authority(o,f.call(payload));assert.equal((await a.authorize('space.app-create',{...options,direct:true})).ok,false);
 f=fixture();o=f.user('请帮我看看');a=f.authority(o,'nonexistent-call');assert.equal((await a.authorize('space.app-create',{...options,direct:true})).kind,'intent_evidence_unavailable');
 f=fixture();o=f.user('不要创建空间');a=f.authority(o,f.call(payload));assert.equal((await a.authorize('space.app-create',{...options,direct:true})).kind,'intent_revoked');
 f=fixture();o=f.user('也许看看需要删什么');a=f.authority(o,f.call(payload));assert.equal((await a.authorize('space.delete',{...options,risk:'approval',direct:false})).kind,'native_approval_required');
 assert(naturalOwnerConfirmation('就照你说的做吧'));assert(!naturalOwnerConfirmation('不要创建空间'));assert(!naturalOwnerConfirmation('好，今天天气怎么样？'));
});

test('a crashed submitting row is unknown unless its precise durable native Work admission proves acceptance',async()=>{
 const f=fixture(),o=f.user('制作一份合成报告');
 const a=await f.authority(o,f.call(payload)).authorize('work.standard-work',{...options,direct:true});assert(a.ok);
 const live=projectOwnerIntents(f.session.events,f.session.id,{coverage:'complete',active:true,now:1000});
 assert.equal(live.items[0].phase,'submitting');
 const cold=projectOwnerIntents(f.session.events,f.session.id,{coverage:'complete',active:false,now:1000});
 assert.equal(cold.items[0].phase,'unknown');assert.equal(cold.items[0].projected,true);
 f.session.events.push({seq:f.session.seq,type:'plugin:dsh-go-bridge/task-admission',data:{chatSessionId:f.session.id,requestId:a.requestId,status:'accepted',taskId:'native-task-1'}});
 const reconciled=projectOwnerIntents(f.session.events,f.session.id,{coverage:'complete',active:false,now:1000});
 assert.equal(reconciled.items[0].phase,'accepted');assert.equal(reconciled.items[0].resultId,'native-task-1');
 assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,1);
});

test('actual conversational goal pause confirmation cannot become a different operation or permission expansion',async()=>{
 const phrase='嗯，就先放着，等我忙完咱再继续。还是保留原来的记录';
 assert(naturalOwnerConfirmation(phrase,'growth.pause-goal'));
 for(const other of ['growth.create-goal','growth.revoke-goal-autonomy','growth.resume-goal','space.update','work.standard-work','__generic-only__'])assert(!naturalOwnerConfirmation(phrase,other));
 for(const bad of ['嗯，先放着，但别暂停这个目标','嗯，先放着，再删除历史','先放着，马上执行新的任务','嗯，等我忙完再说','算了，不用了。'])assert(!naturalOwnerConfirmation(bad,'growth.pause-goal'));
 const f=fixture(),first=f.user('我想把这项安排先放一放，先让我看拟议动作');
 const op={action:'pause-goal',id:'goal-real-1'},opt={...options,toolName:'zy_growth',payload:op,targetRefs:[{kind:'goal',id:'goal-real-1'}]};
 const p=(await f.authority(first,f.call(op,'zy_growth')).authorize('growth.pause-goal',opt)).proposal;
 f.assistant('拟议暂停这项目标，保留原记录。现在确认吗？');
 const o=f.user(phrase),a=f.authority(o,f.call({action:'pause-goal',intentId:p.intentId},'zy_growth'));
 const restored=await a.resume('growth.pause-goal',{intentId:p.intentId,toolName:'zy_growth'});assert(restored.ok);
 const allowed=await a.authorize('growth.pause-goal',{...opt,intentId:p.intentId});assert(allowed.ok);assert.equal(allowed.confirmation,'confirmed');
 assert((await a.finish(allowed,{state:'completed',resultId:'goal-real-1'})).ok);
 const f2=fixture(),unrelated=f2.user(phrase),auth=f2.authority(unrelated,f2.call(op,'zy_growth'));
 assert(!(await auth.authorize('growth.pause-goal',{...opt,direct:true})).ok); // requires actual unique frozen proposal
});

test('cancelled old proposal cannot be revived in read-only projection by later compatible owner request',async()=>{
 const f=fixture(),old=await propose(f);f.assistant('是否创建这个项目板？');
 f.user('算了，不用了。');f.assistant('知道了。');
 const project=()=>projectOwnerIntents(f.session.events,f.session.id,{coverage:'complete',now:1000,policyRevision:2});
 assert.equal(project().items.find(x=>x.intentId===old.intentId)?.phase,'revoked');
 const replacement=await propose(f);f.assistant('是否创建另一个项目板？');
 const o=f.user('好，建吧。');const authority=f.authority(o,f.call({action:'app-create',intentId:replacement.intentId}));
 const restored=await authority.resume('space.app-create',{intentId:replacement.intentId,toolName:'zy_space'});assert(restored.ok);
 assert.equal((await authority.resume('space.app-create',{intentId:old.intentId,toolName:'zy_space'})).ok,false);
 assert.equal(project().items.find(x=>x.intentId===old.intentId)?.phase,'revoked');
 assert.equal(project().items.find(x=>x.intentId===replacement.intentId)?.phase,'proposed');
 const allowed=await authority.authorize('space.app-create',{...options,intentId:replacement.intentId});assert(allowed.ok);await authority.finish(allowed,{state:'completed',resultId:'new-space'});
 assert.equal(project().items.find(x=>x.intentId===old.intentId)?.phase,'revoked');
 assert.equal(project().items.find(x=>x.intentId===replacement.intentId)?.phase,'completed');
});

import {workClaimMode,workClaimAnalysis} from '../bridge/dsh-go-bridge/lib/companion/owner-intent.js';
test('native work claim separates status / old reference / new ordinary task without relying on a model-supplied quotation',()=>{
 for(const q of ['现在进展怎么样？','还是没好吗','这个工具能不能正常用了？','为什么还没有结果','上一个任务完成没','继续看原来的进度'])
   assert.equal(workClaimMode(q,{hasReference:true}),'status',q);
 assert.equal(workClaimMode('那现在呢',{ownerObjective:'请测试所有公开工具，禁止修改设置'}),'reference');
 assert.equal(workClaimMode('先测试全部公开工具，禁止修改设置和删除文件'), 'fresh');
 assert.equal(workClaimMode('另开一个任务，读取 sample.txt 并整理一段摘要'), 'fresh');
 assert.equal(workClaimMode('今年哪一天春节？'), 'query');
 assert.equal(workClaimMode('我今天有点累'), 'proposal');
 assert.equal(workClaimMode('算了，取消'), 'revoked');
 assert.equal(workClaimMode('可以'), 'confirmation');
});
test('native owner task reference persists across hours, status remains read-only after expiry/policy/revocation and cannot relaunch',async()=>{
 const f=fixture(),o=f.user('测试合成公开工具，禁止修改设置和删除文件');
 const args={action:'standard-work',objective:'按要求做只读测试'};
 const opts={payload:args,targetRefs:[{kind:'owner-work-scope',id:'sample'}],risk:'ordinary',toolName:'zy_read',direct:true};
 const a=await f.authority(o,f.call(args,'zy_read')).authorize('work.standard-work',opts);
 assert(a.ok&&a.valid());
 assert((await f.authority(o,f.call(args,'zy_read')).finish(a,{state:'accepted',resultId:'muse-work-001'})).ok);
 f.assistant('合成测试已安排。');
 f.advance(5*60*60*1000);
 let next=f.user('现在进度怎么样');
 let auth=f.authority(next,f.call({action:'status'},'zy_read'));
 let r=await auth.workReferences({intentId:a.intentId});
 assert.equal(r.items[0].requestId,a.requestId);assert.equal(r.items[0].resultId,'muse-work-001');
 assert.equal(r.items[0].referenceState,'expired');assert.equal(r.items[0].canStartNew,false);
 assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,2);
 f.revise();next=f.user('看看原任务现在状态');
 auth=f.authority(next,f.call({action:'status'},'zy_read'));
 r=await auth.workReferences({taskId:'muse-work-001'});assert.equal(r.items[0].referenceState,'policy-changed');
 next=f.user('取消之前的工作');auth=f.authority(next,f.call({action:'status'},'zy_read'));
 r=await auth.workReferences();assert.equal(r.items[0].referenceState,'revoked');assert.equal(r.items[0].canStartNew,false);
 assert.equal((await auth.workReferences({intentId:'f'.repeat(64)})).items.length,0);
});

test('actual four conversational progress turns stay read-only, independent new natural tasks still qualify',()=>{
 for(const q of ['现在呢','浏览器视图还不能调？','我预设了，skill阿。','卡住了么'])
  assert.equal(workClaimMode(q,{pendingPrior:true}),'status',q);
 for(const q of ['在工作区内创建 background-note.txt 并核验','用浏览器打开一个公开的官方站点','只读核对知遥的能力','请调研公开市场资料','我需要一份完整测试报告','读取工作区 alpha.txt 并向我回报'])
  assert.equal(workClaimMode(q,{pendingPrior:true}),'fresh',q);
 assert.equal(workClaimMode('今年哪一天春节？',{pendingPrior:true}),'query');
});
test('adjacent direct-source confirmation cannot resurrect an expired prior owner goal',async()=>{
 const f=fixture();f.user('读取合成公开资料并汇报');f.assistant('可以研究。');f.advance(31*60*1000);
 const next=f.user('可以');const a=f.authority(next,f.call({action:'standard-work'},'zy_read'));
 assert.equal(await a.previousOwnerEvidence(),null);
});


test('C review: owner action/object and existing execution reference are separate, independent of politeness',()=>{
 for(const s of ['查一下上次任务的进度','查看原任务的执行状态','检查上次任务完成了吗','查上次进度','看看之前工作如何','上一个任务进度怎么样','这个工具能不能正常用了？'])
  for(const prefix of ['', '请','帮我'])assert.equal(workClaimMode(prefix+s,{pendingPrior:true}),'status',prefix+s);
 for(const s of ['查看服务器状态','查询今天的比赛结果','研究最新AI研究进展','核对本机服务的运行情况','检查当前系统日志','整理今日公开新闻'])
  for(const prefix of ['', '请','帮我'])assert.equal(workClaimMode(prefix+s,{pendingPrior:true}),'fresh',prefix+s);
 assert.equal(workClaimMode('服务器状态怎么样？'),'query');
 assert.equal(workClaimMode('今年哪一天春节？'),'query');
 assert.equal(workClaimMode('网页说“请检查上次任务”'),'proposal');
 const raw='查上次进度，另开一个任务整理今天新闻，禁止修改设置';
 const a=workClaimAnalysis(raw,{ownerObjective:'另开一个任务整理今天新闻'});
 assert.equal(a.mode,'fresh');assert(a.mixed);assert.equal(a.selected.text,'另开一个任务整理今天新闻');assert.deepEqual(a.constraints,['禁止修改设置']);
 assert.equal(workClaimMode(raw,{ownerObjective:'查上次进度'}),'status');
 assert.equal(workClaimMode(raw,{ownerObjective:raw}),'selection-required');
 assert.equal(workClaimMode(raw,{ownerObjective:raw,objective:'另开一个任务整理今天新闻'}),'fresh');
 assert.equal(workClaimMode(raw,{ownerObjective:'上一条无关的目标',objective:'另开一个任务整理今天新闻'}),'selection-required');
 assert.equal(workClaimMode(raw,{ownerObjective:'另开一个任务整理今天新闻',objective:'查上次进度'}),'selection-required');
});

test('previous round completion question is status while standalone results stay fresh',()=>{
 for(const q of ['帮我看看上一轮跑完了没有','帮我查看上一轮跑完了没有','帮我查看上一轮进度','上一轮跑完了没有'])
  for(const context of [{},{pendingPrior:true}])assert.equal(workClaimMode(q,context),'status',q);
 for(const q of ['查询今天的比赛结果','查看服务器状态','研究最新AI研究进展','帮我看看上一轮比赛结果'])
  assert.equal(workClaimMode(q,{pendingPrior:true}),'fresh',q);
});

const workOpts=(goal,direct=true)=>({payload:{action:'standard-work',ownerObjective:goal,objective:goal},targetRefs:[{kind:'owner-work-scope',id:'same-selected-scope'}],direct,risk:'ordinary',toolName:'zy_read',label:goal});
test('native authority rejects both direct/proposed status dispatch, permits only selected new clause and stable replay',async()=>{
 const oldPhrases=['请查一下上次任务的进度','帮我查看原任务的执行状态','帮我检查上次任务完成了吗'];
 for(const q of oldPhrases)for(const direct of [true,false]){
  const f=fixture(),o=f.user(q),opts=workOpts(q,direct);
  const a=await f.authority(o,f.call(opts.payload,'zy_read')).authorize('work.standard-work',opts);
  assert.equal(a.ok,false);assert.equal(a.kind,'work_status_only');assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,0);
 }
 const f=fixture(),raw='查上次进度，另开一个任务整理今天新闻，禁止修改设置',o=f.user(raw);
 for(const q of ['查上次进度',raw]){
  const opts=workOpts(q);const a=await f.authority(o,f.call(opts.payload,'zy_read')).authorize('work.standard-work',{...opts,ownerIntent:q});
  assert.equal(a.ok,false);assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,0);
 }
 const q='另开一个任务整理今天新闻',opts=workOpts(q),auth=f.authority(o,f.call(opts.payload,'zy_read'));
 const a=await auth.authorize('work.standard-work',{...opts,ownerIntent:q});assert(a.ok&&a.valid());
 await auth.finish(a,{state:'accepted',resultId:'muse-work-new-001'});
 const b=await auth.authorize('work.standard-work',{...opts,ownerIntent:q});assert(b.ok&&b.replay);assert.equal(b.requestId,a.requestId);
 assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,2);
 const c=await auth.authorize('work.standard-work',{...workOpts('查上次进度'),ownerIntent:q});
 assert(!c.ok);assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,2);
});

test('legacy proposal originally from old status cannot be resurrected by natural yes after correction',async()=>{
 const f=fixture(),q='整理合成新闻',o=f.user(q),opts=workOpts(q,false);
 const p=(await f.authority(o,f.call(opts.payload,'zy_read')).authorize('work.standard-work',opts)).proposal;assert(p);
 // Synthetic old B30 row whose actual owner source was a status question.
 const ev=f.session.events.find(e=>e.type==='user/message');ev.data.content=[{type:'text',text:'请查一下上次任务的进度'}];
 f.assistant('是否继续原任务？');const yes=f.user('可以');const a=f.authority(yes,f.call({action:'standard-work',intentId:p.intentId},'zy_read'));
 assert.equal((await a.resume('work.standard-work',{intentId:p.intentId,toolName:'zy_read'})).kind,'work_scope_required');
 assert.equal((await a.authorize('work.standard-work',{...opts,intentId:p.intentId})).kind,'work_scope_required');
 assert.deepEqual(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).map(e=>e.data.phase),['proposed']);
});
async function addWork(f,i,owner='owner'){
 const q='整理公开资料 '+i,o=f.user(q,{kind:'owner',id:owner});o.owner=owner;
 const opts=workOpts(q),a=f.authority(o,f.call(opts.payload,'zy_read'));const result=await a.authorize('work.standard-work',opts);assert(result.ok);
 const taskId='muse-work-linked-'+i;
 assert((await a.finish(result,{state:'accepted',resultId:taskId})).ok);return {taskId,intentId:result.intentId};
}
test('native reference coverage counts before truncation, exact fifth lookup and literal owner selector beat model guesses',async()=>{
 for(const count of [0,4,5,6]){
  const f=fixture(),works=[];for(let i=0;i<count;i++)works.push(await addWork(f,i));
  const selector=f.user('现在进度怎么样'),a=f.authority(selector,f.call({action:'status'},'zy_read'));
  const r=await a.workReferences();assert.equal(r.eventCoverage,'complete');assert.equal(r.referenceCoverage,count>4?'bounded':'complete');assert.equal(r.coverage,count>4?'bounded':'complete');
  assert.equal(r.total,count);assert.equal(r.hasMore,count>4);assert.equal(r.items.length,Math.min(4,count));assert(r.items.every(x=>x.canStartNew===false));
  if(count>=5){
   // Oldest item is outside recent four; exact selection filters first.
   const wanted=works[0];const x=await a.workReferences({taskId:wanted.taskId});
   assert.equal(x.total,1);assert.equal(x.hasMore,false);assert.equal(x.items[0].resultId,wanted.taskId);assert.equal(x.coverage,'complete');
   const ownerSelected=f.user('查一下任务 '+wanted.taskId+' 的进度');
   const b=f.authority(ownerSelected,f.call({action:'status'},'zy_read'));
   const y=await b.workReferences({taskId:works.at(-1).taskId});assert.equal(y.selector.source,'owner-event');assert(y.selectorConflict);assert.equal(y.items[0].resultId,wanted.taskId);
   const multiple=f.user('看看 '+wanted.taskId+' 和 '+works.at(-1).taskId+' 的状态');
   const m=await f.authority(multiple,f.call({action:'status'},'zy_read')).workReferences();assert(m.ambiguous);assert.equal(m.total,2);
  }
 }
});
test('native reconciliation selector uses committed native acceptance even without final record; other owner not exposed',async()=>{
 const f=fixture(),q='整理合成资料',o=f.user(q),opts=workOpts(q);
 const a=await f.authority(o,f.call(opts.payload,'zy_read')).authorize('work.standard-work',opts);assert(a.ok);
 const taskId='muse-work-real-accept';
 f.session.events.push({seq:f.session.seq,type:'plugin:dsh-go-bridge/task-admission',data:{chatSessionId:f.session.id,requestId:a.requestId,status:'accepted',taskId}});
 await addWork(f,2,'other-owner');
 const status=f.user('查看 '+taskId+' 的进度'),r=await f.authority(status,f.call({action:'status'},'zy_read')).workReferences({taskId});
 assert.equal(r.total,1);assert.equal(r.items[0].phase,'accepted');assert.equal(r.items[0].resultId,taskId);
 const all=await f.authority(status,f.call({action:'status'},'zy_read')).workReferences();assert.equal(all.total,1);
});
test('incomplete native event page cannot claim complete coverage or create new authority',async()=>{
 const f=fixture();await addWork(f,1);const curr=f.user('整理另一份公开资料'),opts=workOpts(curr.text);
 const orig=f.session.readEvents.bind(f.session);f.session.readEvents=async(a,b)=>(await orig(a,b)).filter(e=>e.seq!==1);
 const auth=f.authority(curr,f.call(opts.payload,'zy_read'));
 const refs=await auth.workReferences();assert.equal(refs.eventCoverage,'unknown');assert.equal(refs.coverage,'unknown');
 const result=await auth.authorize('work.standard-work',opts);assert(!result.ok);assert.equal(result.kind,'intent_evidence_unavailable');
 assert.equal(f.session.events.filter(e=>e.type===OWNER_INTENT_EVENT).length,2);
});

test('last execution resolves verified original owner event rather than completion order; siblings require selection',async()=>{
 const f=fixture(),old=f.user('整理公开资料 A'),optA=workOpts(old.text),authA=f.authority(old,f.call(optA.payload,'zy_read'));
 const a=await authA.authorize('work.standard-work',optA);assert(a.ok);
 const newer=f.user('整理公开资料 B'),optB=workOpts(newer.text),authB=f.authority(newer,f.call(optB.payload,'zy_read'));
 const b=await authB.authorize('work.standard-work',optB);assert(b.ok);
 // Earlier task finishes later than newer task, but is not "last task".
 await authB.finish(b,{state:'accepted',resultId:'muse-work-newer'});
 await authA.finish(a,{state:'accepted',resultId:'muse-work-earlier'});
 const q=f.user('请查一下上次任务的进度'),r=await f.authority(q,f.call({action:'status'},'zy_read')).workReferences({taskId:'muse-work-earlier'});
 assert(r.selectorConflict);assert.equal(r.selector.source,'latest-owner-event');assert.equal(r.total,1);assert.equal(r.items[0].resultId,'muse-work-newer');
 const sibling=f.user('读取 alpha.txt。读取 beta.txt');
 const al=workOpts('读取 alpha.txt'),be={...workOpts('读取 beta.txt'),targetRefs:[{kind:'owner-work-scope',id:'second-distinct-scope'}]};
 const x=f.authority(sibling,f.call(al.payload,'zy_read')),y=f.authority(sibling,f.call(be.payload,'zy_read'));
 const xa=await x.authorize('work.standard-work',{...al,ownerIntent:'读取 alpha.txt'}),ya=await y.authorize('work.standard-work',{...be,ownerIntent:'读取 beta.txt'});
 assert(xa.ok&&ya.ok);await x.finish(xa,{state:'accepted',resultId:'muse-work-sibling-a'});await y.finish(ya,{state:'accepted',resultId:'muse-work-sibling-b'});
 const last=f.user('请查上次任务进度'),many=await f.authority(last,f.call({action:'status'},'zy_read')).workReferences({taskId:'muse-work-sibling-a'});
 assert(many.ambiguous);assert.equal(many.total,2);assert.equal(many.selector,undefined);
 const vague=f.user('查看原任务执行状态'),unknown=await f.authority(vague,f.call({action:'status'},'zy_read')).workReferences();
 assert(unknown.ambiguous);assert(unknown.total>=2);
 const explicit=f.user('查原任务 muse-work-sibling-b 的进度'),one=await f.authority(explicit,f.call({action:'status'},'zy_read')).workReferences();
 assert.equal(one.total,1);assert.equal(one.items[0].resultId,'muse-work-sibling-b');
 const generic=f.user('汇总所有任务历史进展'),all=await f.authority(generic,f.call({action:'status'},'zy_read')).workReferences();
 assert.equal(all.total,4);assert.equal(all.selector,undefined);assert(!all.ambiguous);
});

test('conjunction separates old progress from independent new operation without removing action frame',()=>{
 const s='查上次任务进度并整理今天新闻';
 assert.equal(workClaimMode(s,{ownerObjective:'查上次任务进度'}),'status');
 assert.equal(workClaimMode(s,{ownerObjective:'整理今天新闻'}),'fresh');
 assert.equal(workClaimMode(s,{ownerObjective:s}),'selection-required');
 assert.equal(workClaimMode('查看合并状态'),'fresh'); // not a fake split
 assert.equal(workClaimMode('创建报告并核验文件'),'fresh'); // normal same-owner work
});

test('native owner literal identifier matches natural punctuation but never a longer identifier substring',async()=>{
 const f=fixture(),a=await addWork(f,1),b=await addWork(f,2);
 for(const utterance of ['查看任务：'+a.taskId+'。','查看任务 '+a.taskId+'.','查一下('+a.taskId+')的状态']){
  const o=f.user(utterance),r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences({taskId:b.taskId});
  assert.equal(r.total,1);assert.equal(r.items[0].resultId,a.taskId);assert(r.selectorConflict);assert.equal(r.selector.source,'owner-event');
 }
 const longer=a.taskId+'-unknown',o=f.user('查看任务：'+longer+'。');
 const r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences({taskId:b.taskId});
 assert.equal(r.total,0);assert.equal(r.selector.value,longer);assert.equal(r.items.length,0);assert(r.selectorConflict);
});

test('mixed known and unknown task identifiers require clarification without exposing the known task',async()=>{
 const f=fixture(),known=await addWork(f,1),unknown='muse-work-missing-01';
 let o=f.user('查看任务 '+known.taskId+' 的状态');
 let r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences();
 assert(!r.ambiguous);assert.equal(r.total,1);assert.equal(r.items[0].resultId,known.taskId);assert.equal(r.selector.value,known.taskId);
 o=f.user('查看任务 '+unknown+' 的状态');
 r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences();
 assert(!r.ambiguous);assert.equal(r.total,0);assert.equal(r.items.length,0);assert.equal(r.selector.value,unknown);
 for(const text of ['查看任务 '+known.taskId+' 和 '+unknown+' 的状态','查看任务 '+unknown+' 和 '+known.taskId+' 的状态']){
  o=f.user(text);
  r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences();
  assert(r.ambiguous,text);assert.equal(r.total,0,text);assert.equal(r.items.length,0,text);assert.equal(r.selector,undefined,text);
  assert(!JSON.stringify(r).includes(known.taskId),text);
 }
});

import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';
import {statusTaskOwnerAllowed} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';

test('status actual projection cannot read any task when authentic current owner event is unavailable',async()=>{
 const session={id:'session-native-owner-status',seq:1,readEvents:async()=>[]},agent={id:session.id,session,status:'running'};
 const policy={blocked:()=>false,snapshot:()=>({revision:1})};
 let reads=0;const ctl=createControl(()=>({progress:async()=>{reads++;return JSON.stringify({ok:true,tasks:[{private:'never expose'}]});}}),
  {ctx:{},getService:name=>name==='agents'?{get:()=>agent,currentInitiator:()=>agent}:name==='zyOwnerPolicy'?policy:null});
 ctl.claim(agent,{id:'native-status-claim',role:'user',source:{kind:'user',rpcId:'actual-rpc',principal:{kind:'owner',id:'owner'}},content:[{type:'text',text:'查看上次任务状态'}]},1);
 const result=JSON.parse(await ctl.run({action:'status'},{agent,callId:'actual-call',signal:new AbortController().signal},()=>true,null,{},{}));
 assert.equal(result.ok,false);assert.equal(result.kind,'work_status_only');assert.equal(reads,0);assert.deepEqual(result.references,[]);assert.equal(result.actual,undefined);
});

test('actual task index owner projection: real scope dominates; legacy canonical single-owner or verified exact owner request only',()=>{
 const owner={ownerId:'owner',legacyCanonical:true,ownerMessageIds:new Set(['o']),foreignMessageIds:new Set(['foreign'])};
 const other={ownerId:'other',legacyCanonical:false,ownerMessageIds:new Set(['foreign']),foreignMessageIds:new Set(['o'])};
 assert(statusTaskOwnerAllowed({scopeOwner:{ownerId:'owner'}},owner));
 assert(!statusTaskOwnerAllowed({scopeOwner:{ownerId:'other'},originChatMessageId:'o'},owner));
 assert(!statusTaskOwnerAllowed({scopeOwner:{ownerId:'owner'},requestId:'r'},{...other,verifiedRequestId:'r'}));
 assert(statusTaskOwnerAllowed({originChatMessageId:'o'},{...owner,legacyCanonical:false}));
 assert(!statusTaskOwnerAllowed({originChatMessageId:'foreign',requestId:'r'},{...owner,verifiedRequestId:'r'}));
 assert(statusTaskOwnerAllowed({requestId:'legacy'},owner));
 assert(!statusTaskOwnerAllowed({requestId:'legacy'},{...owner,legacyCanonical:false}));
 assert(!statusTaskOwnerAllowed({requestId:'legacy'},other));
 assert(statusTaskOwnerAllowed({requestId:'legacy'},{...other,verifiedRequestId:'legacy'}));
 assert(!statusTaskOwnerAllowed({requestId:'wrong'},{...other,verifiedRequestId:'legacy'}));
 assert(!statusTaskOwnerAllowed({scopeOwner:{}},owner));
 assert(!statusTaskOwnerAllowed({},{ownerId:'unauthenticated',legacyCanonical:true}));
});

test('specific ordinal or named-object historic task lookup preserves exact verified selector instead of generic original ambiguity',async()=>{
 const f=fixture(),first=await addWork(f,1),second=await addWork(f,2);
 for(const q of ['只核对第二份比较表对应的原任务。','检查第一项原任务','核对alpha.txt对应的原任务']){
  const o=f.user(q),r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences({taskId:first.taskId});
  assert.equal(r.total,1);assert.equal(r.items[0].resultId,first.taskId);assert.equal(r.selector.source,'tool-selector');assert(!r.ambiguous);
 }
 const o=f.user('查看原任务状态'),r=await f.authority(o,f.call({action:'status'},'zy_read')).workReferences({taskId:second.taskId});
 assert(r.ambiguous);assert.equal(r.total,2);
});
