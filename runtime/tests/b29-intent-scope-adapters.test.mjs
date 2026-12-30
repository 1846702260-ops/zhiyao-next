// Independently written from B28 real-owner failures; pure gates only. These
// probes never invoke an external network, model, production host, or store.
import test from 'node:test';
import assert from 'node:assert/strict';
import {authorize,resolveOwnerTargets,OWNER_CONTEXT_TTL_MS,purpose,record} from '../bridge/dsh-go-bridge/lib/companion/control-scope.js';
import {recall} from '../bridge/dsh-go-bridge/lib/companion/control-memory.js';
import {hasGrowthWriteIntent} from '../bridge/dsh-go-bridge/lib/zy-life/chat-growth-tool.js';

const A='https://example.org/a',B='https://example.org/b',now=1000000;
const origin=(text,extra={})=>({text,authText:text,owner:true,ledger:[],urls:new Set(),...extra});
const deny=(text,url,extra={})=>JSON.parse(authorize(origin(text,extra),{action:'read',url})??'null');
const opts=(text,history=[],additional={})=>({currentText:text,history,nowMs:now,...additional});
const history=[{text:'查看 '+A+' 和 '+B,at:now-1000,messageId:'native-old',eventRef:'rpc-old'}];

test('explicit same-turn URL plus cancellation is not an authorization',()=>{
  const r=resolveOwnerTargets(opts('算了，取消，'+A));
  assert.equal(r.revoked,true);
  assert.deepEqual(r.targetUrls,[]);
});
test('same-turn explicit public page denial cannot become permission by quoting exact URL',()=>{
  assert.equal(deny('不要打开 '+A,A)?.kind,'user_declined');
  assert.equal(deny('别访问这个网址 '+A,A)?.kind,'user_declined');
  const r=resolveOwnerTargets(opts('不要打开 '+A));
  assert.equal(r.revoked,true);assert.deepEqual(r.targetUrls,[]);
});
test('revocation dominates previously observed or exact known read target',()=>{
  assert.equal(deny('继续',A,{revokedReference:true,targetUrls:[A],urls:new Set([A])})?.kind,'reference_revoked');
  assert.equal(deny('取消刚才请求',A,{revokedReference:true,targetUrls:[A],urls:new Set([A])})?.kind,'reference_revoked');
});
test('ordinal resolution never bypasses consumed exact target; explicit repeat may reuse',()=>{
  const consumed={[B]:now-50};
  const r=resolveOwnerTargets(opts('打开第二个',history,{consumed}));
  assert.equal(r.consumed,true);assert.deepEqual(r.targetUrls,[]);
  const repeat=resolveOwnerTargets(opts('重新打开第二个',history,{consumed}));
  assert.deepEqual(repeat.targetUrls,[B]);
  const other=resolveOwnerTargets(opts('打开第一个',history,{consumed}));
  assert.deepEqual(other.targetUrls,[A]);
});
test('only new unrevoked explicit target clears old reference; unrelated prior expired stays blocked',()=>{
  const current=resolveOwnerTargets(opts('改看 '+A,history,{revokedAt:now-80}));
  assert.deepEqual(current.targetUrls,[A]);assert.equal(current.revoked,false);
  const expired=resolveOwnerTargets(opts('打开第二个',[{...history[0],at:now-OWNER_CONTEXT_TTL_MS-100}]));
  assert.equal(expired.expired,true);assert.deepEqual(expired.targetUrls,[]);
});
test('original known read still viable, but a consumed target or explicit private context is not a backdoor',()=>{
  assert.equal(authorize(origin('查看 '+A),{action:'read',url:A}),undefined);
  assert.equal(deny('继续',A,{consumedReference:true,targetUrls:[A],urls:new Set([A])})?.kind,'reference_consumed');
  assert.equal(deny('继续',A,{expiredReference:true,targetUrls:[A],urls:new Set([A])})?.kind,'reference_expired');
});
test('quoted growth verbs are not owner authority; valid direct instruction with quoted title still works',()=>{
  for(const t of ['这句话是“创建目标”','这句话是「创建目标」','他说的是“创建目标”','原文是\x60\x60\x60创建目标\x60\x60\x60'])
    assert.equal(hasGrowthWriteIntent('create-goal',t,t),false,t);
  const direct='请创建一个目标，标题为“每月复盘”';
  assert.equal(hasGrowthWriteIntent('create-goal',direct,'请创建一个目标'),true);
});


test('public research continuation uses only actual verified adjacent action scope',async()=>{
  const p={source:'native-adjacent-owner',action:'search',ownerMessageId:'native-owner-prior',text:'请调查公开的轨道天文台资料'};
  const o=origin('好',{verifiedPurpose:p,ownerCorpus:'我的私有文件和 unrelated synthetic text'});
  assert.equal(purpose(o,{action:'search'}),p.text);
  assert.equal(purpose(o,{action:'search',purpose:'调查公开的轨道天文台资料'}),'调查公开的轨道天文台资料');
  assert.equal(purpose(o,{action:'read'}),undefined);
  assert.equal(authorize(o,{action:'search',query:'轨道天文台'}),undefined);
  await record(o,{action:'search'},async()=>JSON.stringify({ok:true,sources:[]}));
  assert.equal(o.ledger[0].ownerMessageId,p.ownerMessageId);
  assert.deepEqual(o.ledger[0].ownerSpan,[0,p.text.length]);
  const noProof=origin('好',{ownerCorpus:p.text});
  assert.equal(JSON.parse(authorize(noProof,{action:'search',query:'轨道天文台',purpose:p.text})).kind,'invalid_purpose');
  const cancelled=origin('算了',{verifiedPurpose:p,revokedReference:true});
  assert.equal(JSON.parse(authorize(cancelled,{action:'search',query:'轨道天文台'})).kind,'reference_revoked');
  const denied=origin('好',{verifiedPurpose:{...p,text:'不要联网搜索轨道天文台'}});
  assert.equal(JSON.parse(authorize(denied,{action:'search',query:'轨道天文台'})).kind,'user_declined');
});
test('verified public destination and private memory scope remain distinct',async()=>{
  const p={source:'native-adjacent-owner',action:'read',ownerMessageId:'native-owner-read',text:'请查看公开的轨道天文台资料'};
  const o=origin('好',{verifiedPurpose:p});
  assert.equal(authorize(o,{action:'read',url:A}),undefined);
  const privateScope=origin('好',{verifiedPurpose:{...p,text:'查看我的私人资料'}});
  assert.equal(JSON.parse(authorize(privateScope,{action:'read',url:A})).kind,'private_context');
  let reads=0;
  const tools=new Map([['memos_search',{execute:async()=>{reads++;return {hits:[{refId:'synthetic-memo',snippet:'主人偏好清淡粤菜',score:1}]};}}]]);
  const mem={source:'native-adjacent-owner',action:'memory-search',ownerMessageId:'native-owner-mem',text:'你记得我偏好的粤菜吗'};
  assert.equal(JSON.parse(await recall(tools,origin('好',{verifiedPurpose:mem}),'粤菜',{})).kind,'memory_hits');
  assert.equal(JSON.parse(await recall(tools,origin('不要查记忆',{verifiedPurpose:mem}),'粤菜',{})).kind,'memory_not_requested');
  assert.equal(JSON.parse(await recall(tools,origin('好',{ownerCorpus:mem.text}),'粤菜',{})).kind,'clarify_memory_subject');
  assert.equal(reads,1);
});
