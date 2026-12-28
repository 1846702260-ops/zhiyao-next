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
