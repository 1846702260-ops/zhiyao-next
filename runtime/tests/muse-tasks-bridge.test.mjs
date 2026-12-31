// Muse Chat→Work 桥接（lib/muse-tasks.js）的零依赖测试：假 sessionController + 临时目录索引。
// 不需要 DSH 前缀；真实宿主联跑见 runtime/tests/muse-tasks/e2e.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createMuseTaskRoutes, deriveTaskStatus, deriveIds, idemKey, locateTaskTurn,
  parseSubmitRequest, MUSE_TASKS_PATH,
} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';

const post = (body) => ({ method: 'POST', url: MUSE_TASKS_PATH, headers: { 'content-type': 'application/json' }, body });
const get = (path = MUSE_TASKS_PATH, query = '') => ({ method: 'GET', url: path + query });

function harness({ tasks = [], controller, workspaces = [{ id: 'ws-1', path: '/ws/one' }], root } = {}) {
  const calls = { create: [], prompt: [], rename: [], state: [], events: [] };
  const sessions = new Map();
  for (const row of tasks) sessions.set(row.taskId, row);
  const ctl = controller ?? {
    async create(req) { calls.create.push(req); return { sessionId: `session-new-${calls.create.length}` }; },
    async prompt(req) { calls.prompt.push(req); return { accepted: true }; },
    async rename(req) { calls.rename.push(req); return { title: req.title, seq: 0 }; },
    async state({ sessionId }) { calls.state.push(sessionId); return { cursor: 1, active: true, running: false, queue: [], pendingInput: [] }; },
    async events({ address }) { calls.events.push(address.sessionId); return { cursor: 0, records: [], hasMore: false }; },
  };
  const services = { sessionController: ctl, workspaceRegistry: { list: () => workspaces } };
  const webCtx = { get: (name) => services[name] };
  const deps = {
    send: (res, status, body) => { res.status = status; res.body = body; },
    readBody: async (req) => Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body)),
  };
  if (root) deps.filePath = join(root, 'muse-tasks.json');
  const routes = createMuseTaskRoutes(webCtx, deps);
  async function call(req, url = new URL(req.url, 'http://dsh.invalid')) {
    const res = {};
    const handled = await routes.handle(req, res, url.pathname, url);
    assert.equal(handled, true);
    return res;
  }
  return { call, calls, routes, ctl, services };
}

const goal = '帮我调研一个开源项目并整理三条结论';
const submit = (overrides = {}) => ({
  v: 1, requestId: 'req-00000001', chat: { sessionId: 'chat-1', scope: 'host-a' }, goal, title: '调研开源项目', ...overrides,
});

test('parseSubmitRequest 拒绝缺失/非法字段并规范化合法输入', () => {
  assert.equal(parseSubmitRequest(null).ok, false);
  assert.equal(parseSubmitRequest(submit({ requestId: 'short' })).ok, false);
  assert.equal(parseSubmitRequest(submit({ requestId: 'bad id with space' })).ok, false);
  assert.equal(parseSubmitRequest(submit({ chat: { sessionId: 'has space' } })).ok, false);
  assert.equal(parseSubmitRequest(submit({ goal: '   ' })).ok, false);
  assert.equal(parseSubmitRequest(submit({ goal: 'x'.repeat(8001) })).ok, false);
  assert.equal(parseSubmitRequest(submit({ title: 'x'.repeat(81) })).ok, false);
  assert.equal(parseSubmitRequest(submit({ v: 2 })).ok, false);
  assert.equal(parseSubmitRequest(submit({ work: { cwd: 'relative/path' } })).ok, false);
  assert.equal(parseSubmitRequest(submit({ work: { sessionId: 's', cwd: '/a' } })).ok, false);
  assert.equal(parseSubmitRequest(submit({ work: { cwd: '/a', workspaceId: 'w' } })).ok, false);
  const ok = parseSubmitRequest(submit({ work: { workspaceId: 'ws-1' } }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.work, { workspaceId: 'ws-1' });
  assert.equal(ok.value.chat.scope, 'host-a');
});

test('deriveIds：同一幂等键永远同一 taskId / promptRequestId，不同 Chat 作用域互不相同', () => {
  const a = idemKey({ sessionId: 'chat-1', scope: 'host-a' }, 'req-00000001');
  const b = idemKey({ sessionId: 'chat-1', scope: 'host-b' }, 'req-00000001');
  assert.notEqual(a, b);
  assert.deepEqual(deriveIds(a), deriveIds(a));
  assert.notDeepEqual(deriveIds(a), deriveIds(b));
  assert.match(deriveIds(a).taskId, /^muse-[A-Za-z0-9_-]{22}$/);
  assert.equal(deriveIds(a).promptRequestId, `${deriveIds(a).taskId}-p`);
});

test('deriveTaskStatus：只按原生 state 与 turn/end 说话', () => {
  const pid = 'muse-x-p';
  const spliced = { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', rpcId: pid }, content: [{ type: 'text', text: 'g' }] }] } };
  const start = { seq: 2, type: 'turn/start', data: { turn: 1 } };
  const msg = { seq: 5, type: 'assistant/message', time: 1700000000000, data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '结论一。' }, { type: 'text', text: '结论二。' }] } } };
  const end = (kind, extra = {}) => ({ seq: 6, type: 'turn/end', data: { turn: 1, reason: { kind, ...extra } } });
  const idle = { cursor: 6, active: true, running: false, queue: [], pendingInput: [] };
  const events = [spliced, start, msg];

  // 待开始：消息已受理，尚无 turn/start
  let d = deriveTaskStatus({ state: idle, events: [spliced], promptRequestId: pid });
  assert.equal(d.status, 'pending');

  // 执行中
  d = deriveTaskStatus({ state: { ...idle, running: true }, events, promptRequestId: pid });
  assert.equal(d.status, 'running');
  assert.equal(d.receipt, null);

  // 待确认：running 仍为 true 但 pendingInput 含 approval（原生审批）
  d = deriveTaskStatus({ state: { ...idle, running: true, pendingInput: ['approval'] }, events, promptRequestId: pid });
  assert.equal(d.status, 'waiting_approval');
  assert.deepEqual(d.pendingInput, ['approval']);

  // 已完成 + 回执摘要（只取文本块）
  d = deriveTaskStatus({ state: idle, events: [...events, end('completed')], promptRequestId: pid });
  assert.equal(d.status, 'completed');
  assert.equal(d.outcome, 'completed');
  assert.deepEqual(d.receipt, { summary: '结论一。\n结论二。', seq: 5, at: 1700000000000 });

  // 失败（模型/执行错误）
  d = deriveTaskStatus({ state: idle, events: [...events, end('error', { error: { message: 'no API key' } })], promptRequestId: pid });
  assert.equal(d.status, 'failed');
  assert.equal(d.outcome, 'error');
  assert.equal(d.detail, 'no API key');
  assert.equal(d.receipt, null);

  // 中止 / 宿主停机收口 / 截断
  assert.equal(deriveTaskStatus({ state: idle, events: [...events, end('aborted', { reason: { kind: 'user' } })], promptRequestId: pid }).outcome, 'aborted');
  const disposed = deriveTaskStatus({ state: idle, events: [...events, end('aborted', { reason: { kind: 'disposed' } })], promptRequestId: pid });
  assert.equal(disposed.outcome, 'interrupted');
  assert.equal(disposed.status, 'failed');
  let interrupted = deriveTaskStatus({ state: { ...idle, active: false }, events: [...events, end('interrupted')], promptRequestId: pid });
  assert.equal(interrupted.status, 'failed');
  assert.equal(interrupted.outcome, 'interrupted');
  assert.equal(interrupted.native.active, false);
  const maxed = deriveTaskStatus({ state: idle, events: [...events, end('max-tokens')], promptRequestId: pid });
  assert.equal(maxed.status, 'completed');
  assert.equal(maxed.outcome, 'max_tokens');

  // 排队中（附带既有会话时，上一条还在跑，本条还在 queue）
  d = deriveTaskStatus({ state: { ...idle, running: true, queue: [{ id: 'm', placement: 'queued', rpcId: pid, content: [] }] }, events: [spliced], promptRequestId: pid });
  assert.equal(d.status, 'pending');

  // 不相关轮次的结束事件不能算到本任务头上：本任务 turn=1 仍在跑，turn=2 的 completed 与它无关
  const otherTurnEnd = { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } };
  d = deriveTaskStatus({ state: { ...idle, running: true }, events: [spliced, start, msg, otherTurnEnd, { seq: 10, type: 'turn/start', data: { turn: 2 } }], promptRequestId: pid });
  assert.equal(d.status, 'running');

  // 本任务 turn=1 已结束、同一会话后续 turn=2 仍在跑：本任务仍是 completed（不回退成 running）
  d = deriveTaskStatus({ state: { ...idle, running: true }, events: [spliced, start, msg, end('completed'), { seq: 8, type: 'turn/start', data: { turn: 2 } }], promptRequestId: pid });
  assert.equal(d.status, 'completed');
  assert.equal(d.native.turn, 1);

  // locateTaskTurn 能认 user/message 兜底
  assert.deepEqual(locateTaskTurn([{ seq: 3, type: 'user/message', data: { source: { rpcId: pid } } }, { seq: 4, type: 'turn/start', data: { turn: 1 } }], pid), { anchorSeq: 3, turn: 1, end: null });
});

test('POST 提交 → 201；同一 requestId 重放 → 200 同一任务且不重复 create/prompt；冲突 → 409', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-tasks-'));
  const h = harness({ root });
  const first = await h.call({ ...post(submit()), body: submit() });
  assert.equal(first.status, 201);
  assert.equal(first.body.task.status, 'pending');
  assert.equal(first.body.task.work.created, true);
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.calls.create[0], { workspaceId: 'ws-1' });
  assert.equal(h.calls.prompt.length, 1);
  assert.equal(h.calls.prompt[0].requestId, first.body.task.work.promptRequestId);
  assert.equal(h.calls.prompt[0].sessionId, first.body.task.work.sessionId);
  assert.equal(h.calls.prompt[0].mode, 'queue');
  assert.deepEqual(h.calls.prompt[0].content, [{ type: 'text', text: goal }]);
  assert.equal(h.calls.rename.length, 1);

  const again = await h.call({ ...post(submit()), body: submit() });
  assert.equal(again.status, 200);
  assert.equal(again.body.task.taskId, first.body.task.taskId);
  assert.equal(again.body.task.work.sessionId, first.body.task.work.sessionId);
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.prompt.length, 1);

  const conflict = await h.call({ ...post(submit({ goal: '完全不同的目标' })), body: submit({ goal: '完全不同的目标' }) });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'muse/request-conflict');

  // 不同 Chat 作用域用同一 requestId 是另一条任务
  const otherScope = submit({ chat: { sessionId: 'chat-1', scope: 'host-b' } });
  const second = await h.call({ ...post(otherScope), body: otherScope });
  assert.equal(second.status, 201);
  assert.notEqual(second.body.task.taskId, first.body.task.taskId);
  assert.equal(h.calls.create.length, 2);

  // 持久化索引：0600，且只有极小字段
  const info = await stat(join(root, 'muse-tasks.json'));
  assert.equal(info.mode & 0o777, 0o600);
  const doc = JSON.parse(await readFile(join(root, 'muse-tasks.json'), 'utf8'));
  assert.equal(doc.tasks.length, 2);
  assert.deepEqual(Object.keys(doc.tasks[0]).sort(), [
    'anchorSeq', 'chat', 'createdAtMs', 'goal', 'key', 'lastError', 'lastOutcome', 'lastStatus', 'phase',
    'requestId', 'taskId', 'title', 'updatedAtMs', 'work',
  ]);
});

test('并发同键提交只创建一次、只 prompt 一次', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-tasks-'));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    root,
    controller: {
      async create(req) { h.calls.create.push(req); await gate; return { sessionId: 'session-once' }; },
      async prompt(req) { h.calls.prompt.push(req); return { accepted: true }; },
      async rename() { return { title: 't', seq: 0 }; },
      async state() { return { cursor: 0, active: true, running: false, queue: [], pendingInput: [] }; },
      async events() { return { cursor: 0, records: [], hasMore: false }; },
    },
  });
  const calls = Array.from({ length: 8 }, () => h.call({ ...post(submit()), body: submit() }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const results = await Promise.all(calls);
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.prompt.length, 1);
  const ids = new Set(results.map((r) => r.body.task.taskId));
  assert.equal(ids.size, 1);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 200).length, 7);
});

test('prompt 被拒（无可用模型）如实报错；同键重试复用同一 promptRequestId 且不新建会话', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-tasks-'));
  let reject = true;
  const h = harness({
    root,
    controller: {
      async create() { h.calls.create.push(1); return { sessionId: 'session-retry' }; },
      async prompt(req) {
        h.calls.prompt.push(req);
        if (reject) throw Object.assign(new Error('no model'), { code: 'session/model-unavailable' });
        return { accepted: true };
      },
      async rename() { return { title: 't', seq: 0 }; },
      async state() { return { cursor: 0, active: true, running: false, queue: [], pendingInput: [] }; },
      async events() { return { cursor: 0, records: [], hasMore: false }; },
    },
  });
  const failed = await h.call({ ...post(submit()), body: submit() });
  assert.equal(failed.status, 409);
  assert.equal(failed.body.error.code, 'muse/model-unavailable');
  // 失败后读到的任务如实是失败（submit_failed），不伪装执行中
  const listed = await h.call({ method: 'GET', url: MUSE_TASKS_PATH, headers: {} });
  assert.equal(listed.body.tasks[0].status, 'failed');
  assert.equal(listed.body.tasks[0].outcome, 'submit_failed');

  reject = false;
  const retried = await h.call({ ...post(submit()), body: submit() });
  assert.equal(retried.status, 200);
  assert.equal(retried.body.task.status, 'pending');
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.prompt.length, 2);
  assert.equal(h.calls.prompt[0].requestId, h.calls.prompt[1].requestId);
  assert.equal(h.calls.prompt[0].sessionId, h.calls.prompt[1].sessionId);
});

test('附带既有 Work 会话：不新建会话，直接在该会话提交；不存在的会话如实 404', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-tasks-'));
  const h = harness({ root });
  const body = submit({ requestId: 'req-attach-01', work: { sessionId: 'session-keep' } });
  const res = await h.call({ ...post(body), body });
  assert.equal(res.status, 201);
  assert.equal(res.body.task.work.sessionId, 'session-keep');
  assert.equal(res.body.task.work.created, false);
  assert.equal(h.calls.create.length, 0);
  assert.equal(h.calls.rename.length, 0);
  assert.equal(h.calls.prompt[0].sessionId, 'session-keep');

  const missing = harness({
    root: await mkdtemp(join(tmpdir(), 'muse-tasks-')),
    controller: {
      async create() { throw new Error('should not create'); },
      async prompt() { throw new Error('should not prompt'); },
      async state() { throw Object.assign(new Error('not found'), { code: 'session/not-found' }); },
    },
  });
  const body2 = submit({ requestId: 'req-attach-02', work: { sessionId: 'session-ghost' } });
  const ghost = await missing.call({ ...post(body2), body: body2 });
  assert.equal(ghost.status, 404);
  assert.equal(ghost.body.error.code, 'muse/work-session-not-found');
  assert.equal(missing.calls.prompt.length, 0);
});

test('GET 单个/列表：实时状态、回执、chat 过滤、不存在 404、索引损坏 503', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-tasks-'));
  const events = [
    { seq: 4, type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', rpcId: 'PLACEHOLDER' }, content: [] }] } },
    { seq: 5, type: 'turn/start', data: { turn: 1 } },
    { seq: 8, type: 'assistant/message', time: 1700000001000, data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '完成：三条结论。' }] } } },
    { seq: 9, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  let promptId = '';
  const h = harness({
    root,
    controller: {
      async create() { return { sessionId: 'session-done' }; },
      async prompt(req) { promptId = req.requestId; return { accepted: true }; },
      async rename() { return { title: 't', seq: 0 }; },
      async state() { return { cursor: 9, active: false, running: false, queue: null, pendingInput: [] }; },
      async events() { return { cursor: 9, hasMore: false, records: events.map((e) => ({ type: 'event', event: JSON.parse(JSON.stringify(e).replaceAll('PLACEHOLDER', promptId)) })) }; },
    },
  });
  const created = await h.call({ ...post(submit()), body: submit() });
  const taskId = created.body.task.taskId;
  const one = await h.call(get(`${MUSE_TASKS_PATH}/${taskId}`));
  assert.equal(one.status, 200);
  assert.equal(one.body.task.status, 'completed');
  assert.equal(one.body.task.receipt.summary, '完成：三条结论。');
  assert.equal(one.body.task.receipt.sessionId, 'session-done');
  assert.equal(one.body.task.receipt.link, 'dsh-work://session/session-done');
  assert.equal(one.body.task.native.active, false);

  const other = submit({ requestId: 'req-other-01', chat: { sessionId: 'chat-2' }, goal: '另一件事' });
  await h.call({ ...post(other), body: other });
  const filtered = await h.call({ method: 'GET', url: MUSE_TASKS_PATH + '?chatSessionId=chat-2', headers: {} }, new URL('http://x/dsh-go/v1/muse/tasks?chatSessionId=chat-2'));
  assert.equal(filtered.body.tasks.length, 1);
  assert.equal(filtered.body.tasks[0].chat.sessionId, 'chat-2');

  const missing = await h.call(get(`${MUSE_TASKS_PATH}/muse-doesnotexist0000000`));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'muse/task-not-found');

  // 会话丢失：如实失败
  h.services.sessionController.state = async () => { throw Object.assign(new Error('gone'), { code: 'session/not-found' }); };
  const lost = await h.call(get(`${MUSE_TASKS_PATH}/${taskId}`));
  assert.equal(lost.body.task.status, 'failed');
  assert.equal(lost.body.task.outcome, 'session_missing');

  // 损坏的索引（宿主重启后重新读取时）：停止服务而不是当空文件重置（防止重复执行）
  await writeFile(join(root, 'muse-tasks.json'), '{not json');
  const fresh = harness({ root, controller: h.services.sessionController });
  const corrupt = await fresh.call(get(`${MUSE_TASKS_PATH}/${taskId}`));
  assert.equal(corrupt.status, 503);
  assert.equal(corrupt.body.error.code, 'muse/index-corrupt');
});

test('HTTP 层：非 JSON 415、非法 JSON 400、方法 405、缺 sessionController 503', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-tasks-'));
  const h = harness({ root });
  const notJson = await h.call({ method: 'POST', url: MUSE_TASKS_PATH, headers: { 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(notJson.status, 415);
  const badJson = await h.call({ method: 'POST', url: MUSE_TASKS_PATH, headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error.code, 'muse/invalid-json');
  const del = await h.call({ method: 'DELETE', url: MUSE_TASKS_PATH });
  assert.equal(del.status, 405);

  const down = harness({ root: await mkdtemp(join(tmpdir(), 'muse-tasks-')) });
  down.services.sessionController = undefined;
  const res = await down.call({ ...post(submit()), body: submit() });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'muse/unavailable');
});
test('controlled worker: strict preset, independent subtasks, durable replay, isolated status',async t=>{
  const root=await mkdtemp(join(tmpdir(),'zy-controlled-'));
  t.after(async()=> (await import('node:fs/promises')).rm(root,{recursive:true,force:true}));
  const h=harness({root});
  h.ctl.create=async req=>{
    assert.equal(req.agentPreset,'zy-analysis');
    return {sessionId:'worker',agentPreset:req.agentPreset};
  };
  const permCalls=[];
  h.services.permissionPresets={set:(sessionObj,name)=>{ if (name!=='read-only') throw new Error('bad preset'); permCalls.push(name); }};
  h.services.sessions={get:(id)=>id==='worker'?{id}:undefined};
  const input={chat:{sessionId:'chat'},requestId:'test-control',goal:'分析'};
  await Promise.all([1,2].map(()=>h.routes.research(input,()=>true)));
  assert.deepEqual(permCalls,['read-only']);
  // Fail closed: if permission pinning throws, worker prompt is never submitted.
  const h2=harness({root:await mkdtemp(join(tmpdir(),'zy-perm-fail-'))});
  h2.ctl.create=async req=>({sessionId:'w2',agentPreset:req.agentPreset});
  h2.services.sessions={get:()=>({id:'w2'})};
  h2.services.permissionPresets={set:()=>{ throw new Error('permission backend down'); }};
  await assert.rejects(h2.routes.research({chat:{sessionId:'chat2'},requestId:'test-perm-fail',goal:'分析'},()=>true));
  assert.equal(h2.calls.prompt.length,0);
  await new Promise(r=>setTimeout(r,50));
  await h.routes.research({...input,requestId:'test-other'},()=>true);
  await harness({root}).routes.research(input,()=>true);
  assert.equal(h.calls.prompt.length,2);
  assert.equal((await h.routes.index.list()).length,2);
  const conflictInput={...input,requestId:'test-conflict',requestHash:'hash-a'};
  await h.routes.research(conflictInput,()=>true);
  const promptsBefore=h.calls.prompt.length;
  assert.match(await h.routes.research({...conflictInput,requestHash:'hash-b'},()=>true),/同一子任务标识/);
  assert.equal(h.calls.prompt.length,promptsBefore);
  assert.match(await h.routes.progress('other'),/没有/);
  assert.deepEqual(JSON.parse(await h.routes.progress('chat')).tasks.map(t=>t.status),['pending','pending','pending']);
});

test('preset mismatch never prompts a standard agent',async()=>{
  const h=harness();
  await assert.rejects(h.routes.research({chat:{sessionId:'x'},requestId:'test-wrong',goal:'x'},()=>true));
  assert.equal(h.calls.prompt.length,0);
});

test('controlled analysis never reports truncated work as a finished answer', async t=>{
  const root=await mkdtemp(join(tmpdir(),'zy-truncated-'));
  t.after(async()=> (await import('node:fs/promises')).rm(root,{recursive:true,force:true}));
  const h=harness({root});
  h.ctl.create=async req=>({sessionId:'worker',agentPreset:req.agentPreset});
  await h.routes.research({chat:{sessionId:'c'},requestId:'test-trunc',goal:'分析'},()=>true);
  const [row]=await h.routes.index.list();
  h.ctl.events=async()=>({records:[
    {seq:1,type:'agent/inbox/spliced',data:{inserted:[{source:{kind:'user',rpcId:row.work.promptRequestId}}]}},
    {seq:2,type:'turn/start',data:{turn:1}},
    {seq:3,type:'assistant/message',data:{turn:1,content:[{type:'text',text:'未完成'}]}},
    {seq:4,type:'turn/end',data:{turn:1,reason:{kind:'max-tokens'}}},
  ].map(event=>({event}))});
  const {body:{task}}=await h.call(get(MUSE_TASKS_PATH+'/'+row.taskId));
  assert.equal(task.status,'failed');
  assert.equal(task.outcome,'max_tokens');
  assert.equal(task.receipt,null);
  await h.routes.index.mutate(doc=>{doc.tasks[0].review='queued';});
  assert.match(await h.routes.supplement('c','来迟了'),/未写入/);
});

test('owner dispatch: lost acknowledgement, concurrent taps and cold reopen never resend',async t=>{
  const root=await mkdtemp(join(tmpdir(),'zy-dispatch-'));
  t.after(async()=> (await import('node:fs/promises')).rm(root,{recursive:true,force:true}));
  const owner={id:'owner',session:{header:{cwd:'/owner-workspace'}}};
  const model={provider:'test',model:'local'};
  const worker={id:'native-session',session:{header:{cwd:'/owner-workspace'}},model:{current:()=>model},
    followup(message){sends++;assert.equal(preset,'workspace-write');assert.equal(message.source.kind,'plugin:dsh-go-bridge');assert.match(message.id,/^muse-.*-p$/);throw Error('disconnected');}};
  const signal=new AbortController().signal;
  let sends=0, creates=0, grants=0, preset='workspace-write';
  const input={chat:{sessionId:'owner'},goal:'copy fixture',operation:'workspace',requestId:'intent-123'};
  function open() {
    const h=harness({root});
    Object.assign(h.services,{
      zyControlPolicy:{enabled:true},
      agents:{get:id=>id==='owner'?owner:undefined},
      agentPresets:{presetForSession:s=>s===owner.session?'dsh-go-companion':'standard'},
      permissionPresets:{set:()=>assert.fail('must not rewrite policy'),current:()=>preset,resolve:name=>({sandbox:name,approval:'ask'})},
      zyResearchBudget:{routes:()=>[{provider:'test',model:'local',free:true,efforts:['default']}]},
    });
    Object.assign(h.ctl,{
      create:async req=>{creates++;assert.deepEqual(req,{agentPreset:'standard',cwd:'/owner-workspace'});return {sessionId:worker.id};},
      resolveAgent:async()=>({agent:worker}),
      prompt:async()=>assert.fail('derived brief must not impersonate a direct owner RPC'),
    });
    return h;
  }
  const reserve=()=>{grants++;return true;};
  const h=open();
  await Promise.all([1,2].map(()=>h.routes.standardWork(input,reserve,signal)));
  const [row]=await h.routes.index.list();
  assert.equal(row.phase,'unknown');
  const fresh=open();
  const replay=JSON.parse(await fresh.routes.standardWork(input,reserve,signal));
  assert.equal(replay.taskId,row.taskId);
  assert.equal(replay.sessionId,worker.id);
  assert.equal(replay.duplicate,true);
  assert.deepEqual([creates,sends,grants],[1,1,1]);
  await fresh.routes.standardWork({...input,chat:{sessionId:'other'}},reserve,signal);
  assert.equal(grants,1);
  assert.equal(row.permission,'workspace-write:workspace-write:ask');
  await fresh.routes.index.mutate(doc=>{doc.tasks[0].lastStatus='completed';});
  for (const [name,cwd,id] of [
    ['danger-full-access','/owner-workspace','native-session'],
    ['workspace-write','/another','native-session'],
    ['workspace-write','/owner-workspace','wrong-agent'],
  ]) {
    preset=name;
    worker.session.header.cwd=cwd;
    fresh.ctl.resolveAgent=async()=>({agent:{...worker,id}});
    await fresh.routes.standardWork({...input,requestId:crypto.randomUUID()},reserve,signal);
    assert.equal(sends,1);
    assert.equal((await fresh.routes.index.list()).length,1);
  }
  assert.equal(creates,4);
});
