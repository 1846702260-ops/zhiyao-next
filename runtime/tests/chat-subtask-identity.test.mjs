import test from 'node:test';
import assert from 'node:assert/strict';
import { createControl } from '../bridge/dsh-go-bridge/lib/companion/control.js';

function rig() {
  const standard = [];
  const research = [];
  const routes = {
    standardWork: async input => { standard.push(input); return JSON.stringify({ taskId: 't-' + standard.length, status: 'accepted' }); },
    research: async input => { research.push(input); return '已开始后台分析。'; },
  };
  const control = createControl(() => routes);
  const agent = { id: 'chat-subtasks', session: {} };
  const claim = (text, rpcId = 'rpc-sub-1') => control.claim(agent,
    { source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] }, rpcId);
  const run = (args, reserve = () => true) => control.run(args, { agent, signal: new AbortController().signal }, reserve, null, {}, null);
  return { standard, research, claim, run };
}

test('same owner turn can admit distinct standard-work subtasks; retries keep stable identity', async () => {
  const r = rig();
  r.claim('请分别查看工作区里的 alpha.txt 和 beta.txt，各自写一份摘要报告。');
  const a = { action: 'standard-work', operation: 'workspace', objective: '查看工作区里的 alpha.txt 并写摘要报告', criteria: '摘要在报告里' };
  const b = { action: 'standard-work', operation: 'workspace', objective: '查看工作区里的 beta.txt 并写摘要报告', criteria: '摘要在报告里' };
  await r.run(a);
  await r.run(b);
  await r.run(a);
  assert.equal(r.standard.length, 3);
  assert.notEqual(r.standard[0].requestId, r.standard[1].requestId);
  assert.equal(r.standard[0].requestId, r.standard[2].requestId);
  assert.equal(r.standard[0].requestHash, r.standard[2].requestHash);
  assert.notEqual(r.standard[0].requestHash, r.standard[1].requestHash);
  const scope = x=>x.goal.split('本次唯一执行目标：')[1].split('\n主人授权原话')[0];
  assert.equal(scope(r.standard[0]),a.objective);
  assert.equal(scope(r.standard[1]),b.objective);
  assert.doesNotMatch(scope(r.standard[0]),/beta/);
  assert.doesNotMatch(scope(r.standard[1]),/alpha/);
  for(const x of r.standard)assert.match(x.goal,/其它并列任务不属于本次执行范围/);
});

test('same owner turn can admit distinct research subtasks; retries keep stable identity', async () => {
  const r = rig();
  r.claim('请分别研究 Python 和 Rust 的官方文档更新，各自给出结论。');
  const a = { action: 'research', objective: '研究 Python 的官方文档更新', criteria: '给出结论' };
  const b = { action: 'research', objective: '研究 Rust 的官方文档更新', criteria: '给出结论' };
  await r.run(a);
  await r.run(b);
  await r.run(a);
  assert.equal(r.research.length, 3);
  assert.notEqual(r.research[0].requestId, r.research[1].requestId);
  assert.equal(r.research[0].requestId, r.research[2].requestId);
  assert.equal(r.research[0].requestHash, r.research[2].requestHash);
});

test('independent local subtask does not inherit sibling browser requirement, but browser task cannot bypass plan', async()=> {
  const r=rig();
  r.claim('请用浏览器打开 https://example.org/，展示浏览器实时画面；另外读取本地 alpha.txt 并写摘要。不要修改原文件。');
  const base={action:'standard-work',operation:'workspace',criteria:'给出结果'};
  const browser=JSON.parse(await r.run({...base,objective:'请用浏览器打开 https://example.org/'}));
  assert.equal(browser.kind,'browser_plan_required');
  const other=JSON.parse(await r.run({...base,objective:'读取本地 alpha.txt 并写摘要'}));
  assert.equal(other.status,'accepted');
  assert.equal(r.standard.length,1);
  assert.match(r.standard[0].goal,/本次唯一执行目标：读取本地 alpha.txt 并写摘要/);
  assert.match(r.standard[0].goal,/不要修改原文件/);
  const again=JSON.parse(await r.run({...base,objective:'请用浏览器打开 https://example.org/'}));
  assert.equal(again.kind,'browser_plan_required');
});

test('owner quote and safe brief repair keep identity; changed scope conflicts by requestHash',async()=>{
  const r=rig();
  r.claim('请整理 alpha.txt 的内容；再整理 beta.txt 的摘要。');
  const first={action:'standard-work',operation:'workspace',ownerObjective:'整理 alpha.txt 的内容',objective:'整理 alpha.txt'};
  const repair={...first,objective:'读取 alpha.txt 进行整理',criteria:'核验作者明确目标'};
  const b={...first,ownerObjective:'整理 beta.txt 的摘要',objective:'整理 beta.txt'};
  await r.run(first);await r.run(repair);await r.run(b);
  assert.equal(r.standard.length,3);
  assert.equal(r.standard[0].requestId,r.standard[1].requestId);
  assert.notEqual(r.standard[0].requestHash,r.standard[1].requestHash);
  assert.notEqual(r.standard[0].requestId,r.standard[2].requestId);
  const denied=JSON.parse(await r.run({...first,ownerObjective:'删除密码文件'}));
  assert.equal(denied.reason,'owner-source-mismatch');
  assert.equal(r.standard.length,3);
});

test('near-verbatim fresh owner citation omission restores exact source and all original constraints',async()=>{
 const r=rig();
 const owner='请安排后台把虚构文艺社团活动整理成报表，我随后还想接着聊天：整理三项原始金额。生成 learn-arts.csv，把明细和合计全部写清楚。保存以后实际重新打开核对，最后交付附件，不联网，也不要删除原文件。';
 r.claim(owner);
 const args={action:'standard-work',operation:'workspace',ownerObjective:'请安排后台把虚构文艺社团活动整理成报表……生成 learn-arts.csv，把明细和合计全部写清楚。保存以后实际重新打开核对，最后交付附件，不联网。',purpose:'整理文艺社团报表并核对'};
 const result=JSON.parse(await r.run(args));
 assert.equal(result.status,'accepted');
 assert.equal(r.standard.length,1);
 assert.ok(r.standard[0].goal.includes('本次唯一执行目标：'+owner));
 assert.ok(r.standard[0].goal.includes('也不要删除原文件'));
 await r.run({...args,ownerObjective:owner,purpose:owner});
 assert.equal(r.standard[0].requestId,r.standard[1].requestId);
 assert.equal(r.standard[0].requestHash,r.standard[1].requestHash);
});
test('near-verbatim locator cannot replace targets or invent owner actions',async()=>{
 const r=rig();
 const owner='帮我整理工作区里面的虚构文档，稍后继续聊天。交付 report.csv，并准确核对所有原始内容，最后给我附件。不要删除原文件。';
 r.claim(owner);
 const args={action:'standard-work',operation:'workspace',ownerObjective:owner.replace('report.csv','other.csv')};
 assert.equal(JSON.parse(await r.run(args)).reason,'owner-source-mismatch');
 assert.equal(r.standard.length,0);
 const changed={...args,ownerObjective:owner.replace('不要删除','请直接删除')};
 assert.equal(JSON.parse(await r.run(changed)).reason,'owner-source-mismatch');
 assert.equal(r.standard.length,0);
});
