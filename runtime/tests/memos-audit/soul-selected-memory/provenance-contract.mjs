// Contract-level supplements to the real native E2E; use the actually pinned
// staged package. Never load the live MemOS DB or configuration.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
const path=process.env.ZY_MEMOS_TEST_STAGED;
assert.ok(path,'ZY_MEMOS_TEST_STAGED required');
const {validateOwnerMemoryArgs:validate}=await import(pathToFileURL(resolve(path,'dist/adapters/deepseek-harness/owner-memory.js')));
const state=(userText)=>({userText,promptResolved:true,captureQueued:false,turn:3,provenance:{source:'owner',surface:'chat',sessionId:'session-test',messageIds:['msg-test'],ownerParts:[{messageId:'msg-test',start:0,length:userText.length}]}});
const args=(quote)=>({action:'remember',quote,confidence:'explicit',category:'preference'});
test('typographic punctuation stores original exact substring',()=>{
 const r=validate(state('我喜欢，日落橙色。'),args('我喜欢, 日落橙色.'));
 assert.equal(r.ok,true);assert.equal(r.quote,'我喜欢，日落橙色。');
});
test('spaces separating Latin words or numeric tokens are not removed',()=>{
 for(const [text,quote] of [['I am not able.','I am notable.'],['我喜欢 1 2 型','我喜欢12型']]){
  assert.equal(validate(state(text),args(quote)).kind,'source-mismatch');
 }
});
test('meaningful sign never normalized away',()=>{
 assert.equal(validate(state('账户预算是-12元'),args('账户预算是12元')).kind,'source-mismatch');
});
test('conditional fields are directly repairable, and forget needs no new fact fields',()=>{
 const bad=validate(state('我喜欢绿色'),{action:'remember',quote:'我喜欢绿色'});
 assert.deepEqual(bad.requiredFields,['category','quote','confidence']);
 const forget=validate(state('请忘掉绿色偏好'),{action:'forget',instruction:'请忘掉绿色偏好'});
 assert.deepEqual(forget.requiredFields,['targetId','expectedVersion']);
 const missingReference=validate(state('请忘掉绿色偏好'),{action:'forget',instruction:'请忘掉绿色偏好',targetId:'tr_fixture',expectedVersion:'0123456789abcdef'});
 assert.deepEqual(missingReference.requiredFields,['reference']);
});
test('historical reference alone lacks current authorization',()=>{
 const r=validate(state('不要记住日落橙色'),{...args('我喜欢日落橙色'),instruction:'记住日落橙色',sourceMessageId:'old-test',sourceSeq:5,reference:'日落橙色'});
 assert.equal(r.kind,'explicit-request-required');
});
