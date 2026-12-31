import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {activeMoreLike} from '../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';
import {createZyLife} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLifeRoutes} from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';
import {projectGrowthFeedback,mountGrowthFeedbackContext} from '../bridge/dsh-go-bridge/lib/zy-life/chat-feedback-context.js';

const at='2026-12-29T00:00:00.000Z';
const sample=()=>({owner:'owner',feedInstruction:{version:2},feedItems:[
  {id:'feed-0001',title:'正式公告 https://example.invalid/private password=FixtureSecret123456',topic:'开源工具',status:{feedback:'like'},feedbackAt:at,feedbackVersion:2},
  {id:'feed-0002',title:'旧方向拒绝',status:{feedback:'dislike'},feedbackAt:at,feedbackVersion:1},
  {id:'feed-0003',title:'本轮拒绝',status:{feedback:'dislike'},feedbackAt:at,feedbackVersion:2},
  {id:'feed-0004',title:'仅看过',status:{read:true},feedbackAt:at},
],ideas:[
  {id:'idea-0001',opportunityKey:'key1',title:'核验正式发行',topic:'升级',feedback:{decision:'more',at}},
  {id:'idea-0002',opportunityKey:'key2',title:'旧赞已撤销',feedback:{decision:null,revokedAt:at,at}},
  {id:'idea-0003',opportunityKey:'key3',title:'拒绝具体点子',feedback:{decision:'rejected',scope:'idea',decisionAt:at}},
  {id:'idea-0004',opportunityKey:'key4',title:'拒绝已撤主题',feedback:{decision:'rejected',scope:'topic',decisionAt:at}},
],ideaPreferences:{version:1,moreLike:[{key:'key1',title:'核验正式发行',at},{key:'key2',title:'旧赞已撤销',at},{key:'key3',title:'拒绝具体点子',at}],rejectedTopics:[{key:'archived',ideaId:'idea-0004',topic:'拒绝已撤主题',active:false,at}]}});

test('only current explicit owner actions projected; no external URL, raw secret, mere reading, old/revoked negatives or stale positive',()=>{
  const d=sample(),rows=projectGrowthFeedback(d);
  assert.equal(rows.length,4);assert.deepEqual(new Set(rows.map(r=>r.id)),new Set(['feed-0001','feed-0003','idea-0001','idea-0003']));
  assert.equal(rows.find(r=>r.id==='feed-0003').decision,'disliked-card');
  assert.equal(rows.find(r=>r.id==='idea-0003').decision,'reject-specific-idea');
  assert.deepEqual(activeMoreLike(d).map(p=>p.key),['key1']);
  const raw=JSON.stringify(rows);assert(!raw.includes('FixtureSecret'));assert(!raw.includes('https://'));assert(!raw.includes('仅看过'));
  assert.equal(raw.includes('拒绝已撤主题'),false);
});

test('real feedback service removes stale preference immediately on revoke/reject and same-time new owner more restores',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zy-chat-feedback-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=createZyStore({filePath:join(dir,'state.json')});
  const life=createZyLife({store,now:()=>Date.parse(at)});
  const idea=(await life.createIdea({title:'验证知识主题',description:'确定方向'})).idea;
  const one=await life.feedbackIdea(idea.id,{action:'more'});assert.equal(one.preferences.moreLike.length,1);
  assert(projectGrowthFeedback(await store.read()).some(r=>r.id===idea.id&&r.decision==='more-like-this'));
  await life.feedbackIdea(idea.id,{action:'read'});assert.equal(projectGrowthFeedback(await store.read()).length,1,'read never creates a second preference');
  const revoked=await life.feedbackIdea(idea.id,{action:'revoke'});assert.equal(revoked.preferences.moreLike.length,0);
  assert.equal(projectGrowthFeedback(await store.read()).length,0);
  assert.equal((await store.read()).ideaPreferences.moreLike.length,0,'operational state itself no longer contains positive');
  const again=await life.feedbackIdea(idea.id,{action:'more'});assert.equal(again.preferences.moreLike.length,1);
  const negative=await life.feedbackIdea(idea.id,{action:'not-interested'});assert.equal(negative.preferences.moreLike.length,0);
  assert.equal(projectGrowthFeedback(await store.read()).find(r=>r.id===idea.id).decision,'reject-specific-idea');
});

function lifecycle({preset='dsh-go-companion',projection=async()=>projectGrowthFeedback(sample()),registered=true,blocked=false,timeoutMs=80}={}){
  const handlers=new Map();const agent={id:'session-fixture',session:{}};let reads=[];
  let provider;
  const prompt={getContextOrder:()=>100,context:value=>{provider=value;return ()=>{provider=null;};}};
  const ctx={on:(name,fn)=>handlers.set(name,fn),get:name=>({systemPrompt:prompt,agentPresets:{presetForSession:()=>preset},agents:{get:()=>registered?agent:null},zyOwnerPolicy:{blocked:()=>blocked}})[name],inject:(_keys,fn)=>fn(ctx),effect:fn=>fn()};
  mountGrowthFeedbackContext(ctx,()=>async key=>{reads.push(key);return projection(key);},{timeoutMs});
  const msg=(id='m1',principal=undefined,text='推荐一些项目方向',kind='user')=>({id,role:'user',source:{kind,rpcId:`rpc-${id}`,...(principal?{principal}:{})},content:[{type:'text',text}]});
  const claim=(message,turn=1)=>handlers.get('agent/inbox/claimed')({agent,message,turn});
  const prep=(messages,turn=1,step=1,kind='enter')=>handlers.get('agent/pre-step')({agent,turn,step,signal:new AbortController().signal},async()=>({kind,messages}));
  return {agent,handlers,reads,msg,claim,prep,context:()=>provider?.text({agent})??''};
}

test('actual native lifecycle owner turn prepares minimized native runtime context and never changes the direct message',async()=>{
  const c=lifecycle();const m=c.msg();c.claim(m);
  assert.equal(c.context(),'');
  const x=await c.prep([m]);assert.equal(c.reads.length,1);assert.equal(c.reads[0],'owner');
  assert.equal(x.messages.length,1);assert.equal(x.messages[0],m);
  assert.match(c.context(),/主人本轮明确请求和新纠正优先/);
  assert.match(c.context(),/feed-0001/);
  assert.equal((await c.prep([m],1,2)).messages.length,1);
  assert.equal((await c.prep([m],1,1)).messages.length,1);assert.equal(c.reads.length,1);
});

test('owner id is exact, nonowner/forged/mixed/schedule/blocked or rejected admission never reads projection',async()=>{
  const allowed=lifecycle();let m=allowed.msg('x',{kind:'owner',id:'owner-a'});allowed.claim(m);await allowed.prep([m]);assert.deepEqual(allowed.reads,['owner-a']);
  for(const variant of ['guest','mixed','schedule','unknown','blocked','policy-rejected','negated','negated-simple','work','stale','replaced']){
    const c=lifecycle({blocked:variant==='blocked',preset:variant==='work'?'standard':'dsh-go-companion',registered:variant!=='stale'});
    m=c.msg('x',variant==='guest'?{kind:'guest',id:'viewer'}:undefined,variant==='negated'?'不要使用历史偏好来回答':variant==='negated-simple'?'不要用之前的偏好':'今日问题',variant==='schedule'?'schedule':'user');
    if(variant!=='unknown')c.claim(m);
    if(variant==='mixed')c.claim(c.msg('y',{kind:'owner',id:'other'}));
    const result=await c.prep(variant==='replaced'?[c.msg('new')]:[m],1,1,variant==='policy-rejected'?'reject':'enter');
    assert.equal(c.reads.length,0,variant);assert.equal(result.messages.length,1,variant);assert.equal(c.context(),'',variant);
  }
});

test('new owner turn reads current feedback after revoke, no stale cache, failures and latency preserve natural Chat',async()=>{
  let rows=projectGrowthFeedback(sample());const c=lifecycle({projection:async()=>rows});
  let m=c.msg('old');c.claim(m);assert.equal((await c.prep([m])).messages.length,1);assert(c.context().includes('feed-0001'));
  rows=[];m=c.msg('new');c.claim(m,2);assert.equal(c.context(),'');assert.equal((await c.prep([m],2)).messages.length,1);assert.equal(c.context(),'');assert.equal(c.reads.length,2);
  const slow=lifecycle({timeoutMs:20,projection:()=>new Promise(()=>{})});m=slow.msg();slow.claim(m);
  const before=Date.now();assert.equal((await slow.prep([m])).messages.length,1);assert(Date.now()-before<250);
  const failure=lifecycle({projection:()=>{throw Error('unavailable');}});m=failure.msg();failure.claim(m);assert.equal((await failure.prep([m])).messages.length,1);
});

test('internal route uses only actual matching owner store, never falls back to another owner or writes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zy-feedback-owner-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const own=createZyStore({home:dir,owner:'owner-a'}),other=createZyStore({home:dir,owner:'owner-b'});
  for(const [store,title] of [[own,'甲明确喜欢'],[other,'乙明确喜欢']])await store.mutate(d=>{d.feedItems=[{id:'feed-0001',title,status:{feedback:'like'},feedbackAt:at,feedbackVersion:0}];});
  const routes=createZyLifeRoutes({}, {home:dir,send(){},readBody(){},tickIntervalMs:0,recoveryDelayMs:60000});t.after(()=>routes.dispose());
  assert.equal((await routes.ownerGrowthFeedback('owner-a'))[0].title,'甲明确喜欢');
  assert.equal((await routes.ownerGrowthFeedback('owner-b'))[0].title,'乙明确喜欢');
  assert.deepEqual(await routes.ownerGrowthFeedback('absent'),[]);
  assert.equal((await own.read()).revision,1,'read-only projection');
  // Deliberately mis-stamped data is not treated as an owner-context proof.
  const bad=createZyStore({home:dir,owner:'bad-owner'});await bad.mutate(d=>{d.owner='owner-a';d.feedItems=[{id:'feed-0001',title:'not their data',status:{feedback:'like'}}];});
  assert.deepEqual(await routes.ownerGrowthFeedback('bad-owner'),[]);
});
