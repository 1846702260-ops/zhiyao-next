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

import {workClaimMode} from '../bridge/dsh-go-bridge/lib/companion/owner-intent.js';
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
