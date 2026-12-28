import test from 'node:test';
import assert from 'node:assert/strict';
import { createControl } from '../bridge/dsh-go-bridge/lib/companion/control.js';
import { validatePlan } from '../bridge/dsh-go-bridge/lib/companion/control-plan.js';
import { manager } from '../browser/broker.mjs';

const owner = { id: 'turn-1', text: '帮我查一下 Python 官网上的最新版本信息', authText: '帮我查一下 Python 官网上的最新版本信息', ledger: [] };
const step = { goal: '打开官网查看版本', expect: '拿到版本信息', proof: 'browser', url: 'https://www.python.org/downloads/' };

test('browser step URL is admitted only by the live browser policy', () => {
  const denied = validatePlan({ steps: [step] }, owner);
  assert.match(denied.error, /未获当前浏览器权限允许/);
  const allowed = validatePlan({ steps: [step] }, owner, {}, { supports: (urls) => urls.includes(step.url) });
  assert.equal(allowed.plan.urls[0], step.url);
  assert.equal(allowed.plan.steps[0].url, step.url);
  const privateUrl = validatePlan({ steps: [{ ...step, url: 'https://127.0.0.1/admin' }] }, owner, {}, { supports: () => false });
  assert.match(privateUrl.error, /未获当前浏览器权限允许/);
});

test('public browser policy allows ordinary public https sites and rejects private/credential URLs', () => {
  const fixture = 'http://127.0.0.1:50123';
  const service = manager({ root: '/tmp/test', hostId: 'h', ownerId: 'o', profileId: 'p', fixture,
    allowedOrigins: [fixture], allowPublicWeb: true, workerUid: process.getuid() + 1, launcher: '/bin/false' });
  assert.equal(service.supports(['https://www.python.org/downloads/']), true);
  assert.equal(service.supports(['https://example.org/search?q=python']), true);
  assert.equal(service.supports(['https://www.python.org/a', 'https://www.python.org/b']), true);
  for (const bad of ['http://example.org/', 'https://127.0.0.1/', 'https://localhost/', 'https://sub.localhost/',
    'https://printer.local/', 'https://example.org:8443/', 'https://user:pass@example.org/',
    'https://example.org/#fragment'])
    assert.equal(service.supports([bad]), false, bad);
  assert.equal(service.supports(['https://www.python.org/a', 'https://example.org/b']), false);
  const closed = manager({ root: '/tmp/test', hostId: 'h', ownerId: 'o', profileId: 'p', fixture,
    allowedOrigins: [fixture], workerUid: process.getuid() + 1, launcher: '/bin/false' });
  assert.equal(closed.supports(['https://www.python.org/downloads/']), false);
  assert.equal(closed.supports([fixture]), true);
});

test('owner intent dispatches a model-selected public page without an owner URL', async () => {
  const signal = new AbortController().signal;
  let captured = null;
  const routes = {
    standardWork: async input => { captured = input; return JSON.stringify({ taskId: 'task-public', status: 'accepted' }); },
    browser: { supports: urls => urls.includes('https://www.python.org/downloads/') },
  };
  const control = createControl(() => routes);
  const agent = { id: 'chat-public', session: {} };
  control.claim(agent, { source: { kind: 'user', rpcId: 'rpc-public' }, content: [{ type: 'text', text: owner.text }] }, 1);
  const output = await control.run({ action: 'standard-work', operation: 'workspace',
    objective: '查一下 Python 官网上的最新版本信息', criteria: '给出版本号和官网来源',
    steps: [step] }, { agent, signal }, () => true, null, {}, null);
  assert.equal(captured?.plan.urls[0], 'https://www.python.org/downloads/');
  assert.match(output, /accepted/);
});

test('without browser policy permission a model-selected URL never dispatches', async () => {
  const signal = new AbortController().signal;
  let called = false;
  const routes = { standardWork: async () => { called = true; return '{}'; }, browser: { supports: () => false } };
  const control = createControl(() => routes);
  const agent = { id: 'chat-closed', session: {} };
  control.claim(agent, { source: { kind: 'user', rpcId: 'rpc-closed' }, content: [{ type: 'text', text: owner.text }] }, 1);
  const output = await control.run({ action: 'standard-work', operation: 'workspace',
    objective: '查一下 Python 官网上的最新版本信息', criteria: '给出版本信息', steps: [step] },
  { agent, signal }, () => true, null, {}, null);
  assert.equal(called, false);
  assert.match(output, /未获当前浏览器权限允许|未启用此站点/);
});
