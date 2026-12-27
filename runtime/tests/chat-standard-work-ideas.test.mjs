// Stage-1 item 4: Ideas/Goal general native standard Work path, capability-based routing,
// growthSnapshot inheritance, honest degradation when a card cannot legally execute.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMuseWorkAdapter, buildStandardWorkGoal, collectWorkTargets } from '../bridge/dsh-go-bridge/lib/zy-life/work-adapter.js';
import { createZyLife } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import { createMuseTaskRoutes, MUSE_TASKS_PATH } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';

function adapterRig({ standardAvailable = true, browserSupports = () => true, standardReply = null } = {}) {
  const calls = { standard: [], research: [] };
  const rows = new Map();
  const routes = {
    handle: async () => false,
    index: {
      async get(key) { return rows.get(key) ?? null; },
      async list() { return [...rows.values()]; },
    },
    research: async (input) => {
      calls.research.push(input);
      const key = `${input.chat.scope}\u0000${input.requestId}`;
      const row = { taskId: `task-research-${calls.research.length}`, requestId: input.requestId, chat: input.chat, work: { sessionId: 'ws-research-1' } };
      rows.set(key, row);
      return '已开始后台分析，可以继续聊天。';
    },
    browser: { supports: (urls) => browserSupports(urls) },
  };
  if (standardAvailable) {
    routes.standardWork = async (input) => {
      calls.standard.push(input);
      if (standardReply) return typeof standardReply === 'function' ? standardReply(input) : standardReply;
      const key = `${input.chat.scope}\u0000${input.requestId}`;
      const row = { taskId: `task-standard-${calls.standard.length}`, requestId: input.requestId, chat: input.chat, work: { sessionId: 'ws-standard-1' } };
      rows.set(key, row);
      return JSON.stringify({ taskId: row.taskId, sessionId: row.work.sessionId, status: 'accepted' });
    };
  }
  const adapter = createMuseWorkAdapter({ webCtx: { get: (name) => (name === 'zyResearchBudget' ? { reserve: async () => true } : undefined) }, museTaskRoutes: routes });
  return { adapter, calls, rows, routes };
}

test('work adapter: honest capability declaration + preflight degradation for files/browser/memory', () => {
  const full = adapterRig({ browserSupports: (urls) => urls.every((u) => u.includes('example.org')) }).adapter;
  assert.equal(full.standardCapable, true);
  assert.equal(full.browserCapable, true);
  assert.deepEqual(full.unsupportedCapabilities, ['memory']);
  assert.ok(full.supportedCapabilities.includes('files') && full.supportedCapabilities.includes('browser'));
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'files'] }).ok, true);
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'memory'] }).reason, 'unsupported-capability');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'] }).reason, 'browser-target-missing');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], description: '打开 https://evil.example.net/x 看看' }).reason, 'browser-site-not-allowed');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], targetUrls: ['https://example.org/?a=b&c=d'] }).ok, true);
  // Research-only host (no native standard route): files/browser honestly unavailable.
  const researchOnly = adapterRig({ standardAvailable: false }).adapter;
  assert.equal(researchOnly.workMode, 'research-only');
  assert.ok(researchOnly.unsupportedCapabilities.includes('files') && researchOnly.unsupportedCapabilities.includes('browser'));
  assert.equal(researchOnly.preflightCapabilities({ requiredCapabilities: ['work', 'files'] }).reason, 'unsupported-capability');
});

test('work adapter routing: research-only cards use research; files/browser cards use native standard Work with growthSnapshot', async () => {
  const rig = adapterRig();
  const snapshot = { id: 'gws-idea-1', owner: 'owner', nativeRequestId: 'zylife-idea-idea-0001-chathash', selection: { provider: 'muse-route', model: 'work-model', reasoningEffort: 'low' }, costClass: 'paid', maxTasks: 1 };
  const requestId = 'zylife-idea-idea-0001-chatA123';
  // files card -> standard Work, no plan, snapshot inherited.
  const files = await rig.adapter.createWork({
    kind: 'idea', refId: 'idea-0001', title: '生成升级验收报告文件', description: '整理检查项并保存为工作区文件。',
    chatSessionId: 'session-valid-chat', nativeRequestId: requestId, growthSnapshot: snapshot,
    requireChatSession: true, requiredCapabilities: ['work', 'files'], targetUrls: [],
  });
  assert.equal(rig.calls.standard.length, 1);
  assert.equal(rig.calls.research.length, 0);
  assert.equal(rig.calls.standard[0].chat.sessionId, 'session-valid-chat');
  assert.equal(rig.calls.standard[0].chat.scope, 'zy-life');
  assert.equal(rig.calls.standard[0].operation, 'workspace');
  assert.equal(rig.calls.standard[0].taskModel.snapshot, snapshot, 'growthSnapshot inherited by native standard Work');
  assert.equal(rig.calls.standard[0].plan, undefined, 'files card is a native single dispatch (model chooses tools under native permission)');
  assert.match(rig.calls.standard[0].goal, /生成升级验收报告文件/);
  assert.equal(files.route, 'standard');
  assert.equal(files.taskId, 'task-standard-1');
  assert.equal(files.workSessionId, 'ws-standard-1');
  const found = await rig.adapter.findWorkByRequest({ kind: 'idea', refId: 'idea-0001', chatSessionId: 'session-valid-chat', nativeRequestId: requestId });
  assert.equal(found.taskId, 'task-standard-1');

  // Research-fit card -> zy-analysis research route, snapshot inherited.
  const research = await rig.adapter.createWork({
    kind: 'idea', refId: 'idea-0002', title: '整理方法对照', description: '只读公开资料总结方法。',
    chatSessionId: 'session-valid-chat', nativeRequestId: 'zylife-idea-idea-0002-chatA123', growthSnapshot: snapshot,
    requireChatSession: true, requiredCapabilities: ['work', 'search', 'web-read'], targetUrls: [],
  });
  assert.equal(rig.calls.research.length, 1);
  assert.equal(rig.calls.standard.length, 1);
  assert.equal(rig.calls.research[0].taskModel.snapshot, snapshot);
  assert.equal(research.route, 'research');
  assert.match(rig.calls.research[0].goal, /只读公开资料研究/);

  // Browser card with an allowed owner URL -> standard Work with a validated browser plan.
  const browser = await rig.adapter.createWork({
    kind: 'idea', refId: 'idea-0003', title: '打开页面核对数字链接', description: '查看 https://example.org/links/5/0 的实际页面内容。',
    chatSessionId: 'session-valid-chat', nativeRequestId: 'zylife-idea-idea-0003-chatA123',
    requireChatSession: true, requiredCapabilities: ['work', 'browser'], targetUrls: ['https://example.org/links/5/0'],
  });
  assert.equal(rig.calls.standard.length, 2);
  const browserInput = rig.calls.standard[1];
  assert.deepEqual(browserInput.plan.urls, ['https://example.org/links/5/0']);
  assert.equal(browserInput.plan.steps.length, 1);
  assert.equal(browserInput.plan.steps[0].proof, 'browser');
  assert.equal(browser.route, 'standard');
});

test('work adapter: standard Work refusals map to explicit typed failures (no fake results, no fallback route)', async () => {
  const snapshot = { id: 'gws-x', owner: 'owner', nativeRequestId: 'zylife-idea-idea-0009-chatA123', selection: { provider: 'p', model: 'm' }, maxTasks: 1 };
  const base = { kind: 'idea', refId: 'idea-0009', title: '写文件', description: '保存报告文件', chatSessionId: 'session-valid-chat', nativeRequestId: 'zylife-idea-idea-0009-chatA123', growthSnapshot: snapshot, requireChatSession: true, requiredCapabilities: ['work', 'files'], targetUrls: [] };
  for (const [reply, code, status] of [
    [JSON.stringify({ ok: false, code: 'muse/model-not-authorized', message: '后台模型不在已授权路线中' }), 'zy/work-model-unavailable', 409],
    ['当前宿主缺少已授权的标准执行能力，未提交。', 'zy/work-capability-unavailable', 409],
    ['未获可用预算或已取消，未提交。', 'zy/work-budget-unavailable', 409],
    ['已有后台任务，请等待完成。', 'zy/work-busy', 409],
    ['未确认标准工作受理，请核对授权、模型预算与原任务状态，勿重复提交。', 'zy/work-unconfirmed', 502],
  ]) {
    const rig = adapterRig({ standardReply: reply });
    await assert.rejects(() => rig.adapter.createWork(base), (e) => e.code === code && e.status === status, `${reply} -> ${code}`);
    assert.equal(rig.calls.research.length, 0, 'never silently falls back to research or fakes a result');
  }
  // Missing real companion chat is rejected before any route call.
  const rig = adapterRig();
  await assert.rejects(() => rig.adapter.createWork({ ...base, chatSessionId: undefined }), (e) => e.code === 'zy/chat-ref-required');
  assert.equal(rig.calls.standard.length, 0);
});

test('service preflight: unsupported capability cards fail before placeholder; capability gaps are honest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zy-std-svc-'));
  const store = createZyStore({ filePath: join(dir, 'state.json') });
  const clock = { t: Date.parse('2026-12-28T02:00:00.000Z') };
  const PROPOSALS = [
    { title: '打开数字链接页面并核对结果', description: '打开 https://evil.example.net/links/5 看看页面内容并整理结论。', proposalType: 'work', category: '工程', topic: '页面核对', deliverable: '页面结论', firstStep: '读取页面', whyNow: '需要核对页面实际结果', whyRelevant: '与目标相关', constraints: [], requiredCapabilities: ['work', 'browser'], evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], feasibility: 'ready', relatedGoalId: null, scores: { personalRelevance: .8, expectedBenefit: .8, timeliness: .6, novelty: .4, goalAlignment: .7, uncertainty: .2, attentionCost: .2 } },
  ];
  const gen = async () => ({ proposals: PROPOSALS, budgetUsed: 1, calls: 1, usage: { calls: 1 } });
  const inspector = { async inspect(sel) { return { configured: Boolean(sel), selection: sel ?? null, available: Boolean(sel), costClass: 'free', costSource: 'test', reason: null }; } };
  const rig = adapterRig({ browserSupports: (urls) => urls.every((u) => u.includes('httpbin.org')) });
  // Service-side ideaCapabilities says browser is available so the card is accepted for preflight.
  const caps = [
    { id: 'chat', available: true }, { id: 'goals', available: true }, { id: 'work', available: true, mode: 'research+standard' },
    { id: 'web-read', available: true }, { id: 'search', available: true }, { id: 'memory', available: false, reason: 'memos-not-configured' },
    { id: 'browser', available: true }, { id: 'files', available: true },
  ];
  const life = createZyLife({
    store, now: () => clock.t, ideaGenerator: gen, ideaCapabilities: caps, workAdapter: rig.adapter, modelInspector: inspector,
    chatValidator: (id) => (id === 'session-aaaa1111-0000-4000-8000-000000000001' ? { ok: true, sessionId: id } : { ok: false, reason: 'not-a-companion-chat-session' }),
    contextLoader: async () => ({ available: false, items: [], evidenceIds: [] }),
  });
  await store.mutate((d) => {
    d.goals.push({ id: 'goal-0001', title: '完成宿主升级验证', description: '核对升级项', category: 'other', phase: 'active', stage: 'planned', nextStep: '', important: false, requiresOwnerConfirm: false, source: { kind: 'manual' }, chatSessionId: null, evidence: [], progress: { evidenceCount: 0, lastEvidenceAt: null }, works: [], createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z', completedAt: null, completedBy: null });
  });
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 10 } });
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const generated = await life.generateIdeas({ requestId: 'std-g1' });
  const idea = generated.ideas[0];
  assert.ok(idea, 'browser card generated');
  assert.ok(idea.requiredCapabilities.includes('browser'));
  // Disallowed site -> refused at preflight (409) with no placeholder, no native dispatch.
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'std-w1', chatSessionId: 'session-aaaa1111-0000-4000-8000-000000000001' }),
    (e) => e.code === 'zy/work-capability-unavailable' && e.status === 409 && /浏览器|站点|范围/.test(e.message));
  let doc = await store.read();
  assert.equal(doc.workLinks.length, 0, 'no placeholder created for capability-gated refusal');
  assert.equal(rig.calls.standard.length, 0);
  assert.equal(rig.calls.research.length, 0);

  // Allowed owner site -> standard Work browser plan dispatched with approved growth snapshot.
  PROPOSALS[0] = { ...PROPOSALS[0], title: '打开 httpbin 数字链接页面并核对', description: '打开 https://httpbin.org/links/5/0 看看页面内容并整理结论。', topic: 'httpbin核对', deliverable: '页面数字链接结论' };
  const generated2 = await life.generateIdeas({ requestId: 'std-g2', intent: '换个授权站点' });
  const idea2 = generated2.ideas[0];
  assert.ok(idea2, 'allowed browser card generated');
  const work = await life.ideaToWork(idea2.id, { requestId: 'std-w2', chatSessionId: 'session-aaaa1111-0000-4000-8000-000000000001' });
  assert.ok(work.work.taskId);
  assert.equal(rig.calls.standard.length, 1);
  assert.equal(rig.calls.research.length, 0);
  const input = rig.calls.standard[0];
  assert.equal(input.chat.sessionId, 'session-aaaa1111-0000-4000-8000-000000000001');
  assert.deepEqual(input.plan.urls, ['https://httpbin.org/links/5/0']);
  assert.equal(input.taskModel.snapshot.id, work.work.growthSnapshot.id, 'standard Work inherits the generating run growth snapshot');
  doc = await store.read();
  const link = doc.workLinks.find((l) => l.id === work.work.id);
  assert.ok(link.growthSnapshot && link.growthSnapshot.selection.model === 'free-m');
  assert.ok(Array.isArray(link.targetUrls) && link.targetUrls.includes('https://httpbin.org/links/5/0'));
  await rm(dir, { recursive: true, force: true });
});

test('native standardWork applies a trusted taskModel snapshot on its own session, validates routes/capacity before reserve', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'muse-std-snap-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const owner = { id: 'owner', session: { id: 'owner', header: { cwd: '/owner-ws' } }, model: { current: () => ({ provider: 'chat-route', model: 'chat-model', reasoningEffort: 'off' }) } };
  const selected = [];
  let workerModel = { provider: 'chat-route', model: 'chat-model', reasoningEffort: 'off' };
  const worker = { id: 'worker-std', session: { header: { cwd: '/owner-ws' } }, model: { current: () => workerModel, select: (sel) => { selected.push(sel); workerModel = sel; } }, ctx: { get: (n) => (n === 'llm' ? { resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'off' }] } }), resolveCallConfig: async () => {} } : undefined) } };
  const services = {
    agents: { get: (id) => (id === 'owner' ? owner : undefined) },
    agentPresets: { presetForSession: (s) => (s === owner.session ? 'dsh-go-companion' : 'standard') },
    permissionPresets: { set: () => {}, current: () => 'workspace-write', resolve: (n) => ({ sandbox: n, approval: 'ask' }) },
    zyControlPolicy: { enabled: true },
    zyResearchBudget: { routes: async () => [{ provider: 'work-snapshot-route', model: 'snapshot-model', free: true, efforts: ['low', 'off'] }] },
    workspaceRegistry: { list: () => [{ id: 'ws-1', path: '/owner-ws' }] },
  };
  let grants = 0, prompts = 0, creates = 0, currentRoutes = services.zyResearchBudget.routes;
  const ctl = {
    async create() { creates += 1; return { sessionId: worker.id }; },
    async resolveAgent() { return { agent: worker }; },
    async prompt() { prompts += 1; return { accepted: true }; },
    async rename() { return { title: 't', seq: 0 }; },
    async state() { return { cursor: 1, active: true, running: false, queue: [], pendingInput: [] }; },
    async events() { return { cursor: 1, records: [], hasMore: false }; },
  };
  services.sessionController = ctl;
  const webCtx = { get: (name) => (name === 'zyResearchBudget' ? { ...services.zyResearchBudget, routes: async (...a) => currentRoutes(...a) } : services[name]) };
  const deps = { send: (res, status, body) => { res.status = status; res.body = body; }, readBody: async (req) => Buffer.from(JSON.stringify(req.body ?? {})), filePath: join(root, 'muse-tasks.json') };
  const routes = createMuseTaskRoutes(webCtx, deps);
  const requestId = 'std-snap-req-01';
  const snapshot = { id: 'gws-std-0001', owner: 'owner', nativeRequestId: requestId, selection: { provider: 'work-snapshot-route', model: 'snapshot-model', reasoningEffort: 'low' }, costClass: 'paid', maxTasks: 1 };
  const input = { chat: { sessionId: 'owner', scope: 'zy-life' }, goal: '生成报告文件', operation: 'workspace', requestId, taskModel: { snapshot }, intent: { currentEventId: '11111111-2222-4333-8444-555555555555', ownerEventIds: ['11111111-2222-4333-8444-555555555555'], intentRevision: 1 } };
  const out = JSON.parse(await routes.standardWork(input, () => { grants += 1; return true; }, new AbortController().signal));
  assert.equal(out.status, 'accepted');
  assert.equal(grants, 1);
  assert.equal(prompts, 1);
  assert.deepEqual(selected[0], { provider: 'work-snapshot-route', model: 'snapshot-model', reasoningEffort: 'low' }, 'approved snapshot selected on THIS standard session only');
  const rows = await routes.index.list();
  assert.equal(rows[0].growthSnapshotId, 'gws-std-0001');
  assert.equal(rows[0].selection.model, 'snapshot-model');
  assert.equal(rows[0].originChatMessageId, '11111111-2222-4333-8444-555555555555');
  // View exposes the standard task snapshot context; control.review lifecycle remains standard Work.
  const res = {};
  await routes.handle({ method: 'GET', url: `${MUSE_TASKS_PATH}/${rows[0].taskId}`, headers: {} }, res, `${MUSE_TASKS_PATH}/${rows[0].taskId}`, new URL('http://x' + MUSE_TASKS_PATH + '/' + rows[0].taskId));
  assert.equal(res.body.task.controlState, 'accepted');
  assert.equal(res.body.task.control.mode, 'analysis', 'legacy wire enum stays compatible');
  assert.equal(res.body.task.control.executionMode, 'standard-work');

  // Same snapshot id cannot be reused beyond maxTasks=1 (rejected before reserve/create/prompt).
  currentRoutes = async () => [{ provider: 'work-snapshot-route', model: 'snapshot-model', free: true, efforts: ['low', 'off'] }];
  const before = { grants, creates, prompts };
  const second = JSON.parse(await routes.standardWork({ ...input, requestId: 'std-snap-req-02', chat: { sessionId: 'owner', scope: 'zy-life' }, taskModel: { snapshot: { ...snapshot, nativeRequestId: 'std-snap-req-02' } } }, () => { grants += 1; return true; }, new AbortController().signal));
  assert.equal(second.ok, false);
  assert.equal(second.code, 'muse/model-snapshot-exhausted');
  assert.deepEqual({ grants, creates, prompts }, before, 'no reserve/create/prompt on exhausted snapshot');
  // Route no longer covering the snapshot selection -> explicit model-not-authorized, no consumption.
  currentRoutes = async () => [{ provider: 'other', model: 'other-model', free: true, efforts: ['low'] }];
  const third = JSON.parse(await routes.standardWork({ ...input, requestId: 'std-snap-req-03', taskModel: { snapshot: { ...snapshot, id: 'gws-std-0002', nativeRequestId: 'std-snap-req-03' } } }, () => { grants += 1; return true; }, new AbortController().signal));
  assert.equal(third.ok, false);
  assert.equal(third.code, 'muse/model-not-authorized');
  assert.deepEqual({ grants, creates, prompts }, before);
  // Helpers used by the adapter: URL collection + standard goal are bounded/deterministic.
  assert.deepEqual(collectWorkTargets('see https://a.example.org/x。', ['https://b.example.org/y'], 'https://a.example.org/x'), ['https://a.example.org/x', 'https://b.example.org/y']);
  assert.match(buildStandardWorkGoal({ kind: 'idea', refId: 'i1', title: '写文件', description: '背景', requiredCapabilities: ['work', 'files'] }), /原生权限|交付要求/);
});
