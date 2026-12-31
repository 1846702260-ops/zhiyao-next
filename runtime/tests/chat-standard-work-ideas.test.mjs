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
  // Browser targets come ONLY from explicit frozen targetUrls (never scraped from description/title).
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'] }).reason, 'browser-target-missing');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], description: '打开 https://example.org/x 看看', title: '看 https://example.org/x' }).reason, 'browser-target-missing', 'description/title links are never promoted to executable targets');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], targetUrls: ['https://evil.example.net/x'], acceptedScope: 'owner-confirmed-frozen-proposal' }).reason, 'browser-site-not-allowed');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], targetUrls: ['https://example.org/?a=b&c=d'] }).reason, 'owner-scope-required', 'browser requires owner-confirmed frozen scope');
  assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], targetUrls: ['https://example.org/?a=b&c=d'], acceptedScope: 'owner-confirmed-frozen-proposal' }).ok, true);
  // Non-real links (bare domain, javascript:, credentials, whitespace) are never accepted as targets.
  for (const bad of [['example.com'], ['javascript:alert(1)'], ['https://user:pass@example.org/x'], ['https://example.org/a b'], [42]]) {
    assert.equal(full.preflightCapabilities({ requiredCapabilities: ['work', 'browser'], targetUrls: bad, acceptedScope: 'owner-confirmed-frozen-proposal' }).reason, 'browser-target-missing', JSON.stringify(bad));
  }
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
    acceptedScope: 'owner-confirmed-frozen-proposal',
  });
  assert.equal(rig.calls.standard.length, 2);
  const browserInput = rig.calls.standard[1];
  assert.deepEqual(browserInput.plan.urls, ['https://example.org/links/5/0']);
  assert.match(browserInput.goal, /主人已确认的冻结目标网址/);
  // Browser without the owner-confirmed frozen scope is refused before any route call.
  await assert.rejects(() => rig.adapter.createWork({
    kind: 'idea', refId: 'idea-0004', title: '缺少确认范围', description: '查看页面。',
    chatSessionId: 'session-valid-chat', nativeRequestId: 'zylife-idea-idea-0004-chatA123',
    requireChatSession: true, requiredCapabilities: ['work', 'browser'], targetUrls: ['https://example.org/links/5/0'],
  }), (e) => e.code === 'zy/work-capability-unavailable' && /主人确认/.test(e.message));
  assert.equal(rig.calls.standard.length, 2);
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
    { title: '打开数字链接页面并核对结果', description: '打开 https://evil.example.net/links/5 看看页面内容并整理结论。', proposalType: 'work', category: '工程', topic: '页面核对', deliverable: '页面结论', firstStep: '读取页面', whyNow: '需要核对页面实际结果', whyRelevant: '与目标相关', constraints: [], requiredCapabilities: ['work', 'browser'], targetUrls: ['https://evil.example.net/links/5'], evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], feasibility: 'ready', relatedGoalId: null, scores: { personalRelevance: .8, expectedBenefit: .8, timeliness: .6, novelty: .4, goalAlignment: .7, uncertainty: .2, attentionCost: .2 } },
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
  PROPOSALS[0] = { ...PROPOSALS[0], title: '打开 httpbin 数字链接页面并核对', description: '打开 https://httpbin.org/links/5/0 看看页面内容并整理结论。', topic: 'httpbin核对', deliverable: '页面数字链接结论', targetUrls: ['https://httpbin.org/links/5/0'] };
  const generated2 = await life.generateIdeas({ requestId: 'std-g2', intent: '换个授权站点' });
  const idea2 = generated2.ideas[0];
  assert.ok(idea2, 'allowed browser card generated');
  const approval = {expectedVersion:idea2.proposalVersion,confirmedTargets:idea2.targetUrls};
  for (const confirmedTargets of [undefined, ['https://evil.example.net/']]) {
    await assert.rejects(life.ideaToWork(idea2.id,{...approval,confirmedTargets,chatSessionId:'session-aaaa1111-0000-4000-8000-000000000001'}),
      e=>e.code==='zy/owner-scope-required');
  }
  assert.equal(rig.calls.standard.length,0);
  const work = await life.ideaToWork(idea2.id, { ...approval, requestId: 'std-w2', chatSessionId: 'session-aaaa1111-0000-4000-8000-000000000001' });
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
  worker.followup=message=>{assert.equal(message.source.kind,'plugin:dsh-go-bridge');prompts+=1;};
  const ctl = {
    async create() { creates += 1; return { sessionId: worker.id }; },
    async resolveAgent() { return { agent: worker }; },
    async prompt() { assert.fail('derived Work uses native plugin source'); },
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

test('idea validation: explicit targetUrls keep only real http(s) links; browser without a real link downgrades', async () => {
  const { validateIdeaProposals } = await import('../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js');
  const refs = new Map([['goal-0001', { kind: 'goal', id: 'goal-0001', version: 1, observedAt: 'x' }]]);
  const caps = [
    { id: 'work', available: true, mode: 'research+standard' }, { id: 'browser', available: true }, { id: 'files', available: true },
    { id: 'search', available: true }, { id: 'web-read', available: true },
  ];
  const base = (over) => ({
    title: '打开链接页面核对结果', description: '打开给定页面并整理实际结论。', proposalType: 'work', category: '工程', topic: '链接核对',
    deliverable: '页面结论', firstStep: '打开页面', whyNow: '需要核对结果', whyRelevant: '与目标相关', constraints: [],
    requiredCapabilities: ['work', 'browser'], evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], feasibility: 'ready', relatedGoalId: null,
    scores: { personalRelevance: .8, expectedBenefit: .8, timeliness: .6, novelty: .4, goalAlignment: .7, uncertainty: .2, attentionCost: .2 }, ...over,
  });
  const out = validateIdeaProposals([
    base({ targetUrls: ['https://httpbin.org/links/5/0', 'example.com', 'javascript:alert(1)', 'https://user:pass@httpbin.org/x', '见官网'] }),
    base({ topic: '缺链接', deliverable: '缺链接说明', title: '缺真实链接的浏览器提案', targetUrls: ['example.com', 'not a link'] }),
  ], { allowedRefs: refs, capabilities: caps, maxItems: 2 });
  assert.equal(out.accepted.length, 2);
  const good = out.accepted.find((p) => p.topic === '链接核对');
  const bad = out.accepted.find((p) => p.topic === '缺链接');
  assert.deepEqual(good.targetUrls, ['https://httpbin.org/links/5/0']);
  assert.equal(good.feasibility, 'ready');
  assert.deepEqual(bad.targetUrls, []);
  assert.equal(bad.feasibility, 'needs-permission');
  assert.ok(bad.capabilityGaps.some((g) => g.id === 'browser' && g.reason === 'target-url-missing'));
});

test('Goal→standard from frozen idea: files/browser inherit capability, target scope, content version and growth snapshot; stale edits/drift/injection/replay handled honestly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zy-goal-std-'));
  const store = createZyStore({ filePath: join(dir, 'state.json') });
  const clock = { t: Date.parse('2026-12-28T02:00:00.000Z') };
  const CHAT = 'session-aaaa1111-0000-4000-8000-000000000001';
  const baseProposal = (over) => ({
    title: '默认标题提案', description: '默认描述，整理检查项。', proposalType: 'work', category: '工程', topic: '默认主题',
    deliverable: '默认交付', firstStep: '第一步', whyNow: '现在值得做', whyRelevant: '与目标相关', constraints: [],
    requiredCapabilities: ['work'], targetUrls: [], evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], feasibility: 'ready', relatedGoalId: null,
    scores: { personalRelevance: .8, expectedBenefit: .8, timeliness: .6, novelty: .4, goalAlignment: .7, uncertainty: .2, attentionCost: .2 }, ...over,
  });
  const PROPOSALS = [
    baseProposal({ title: '生成升级验收报告文件', description: '整理检查项并保存为工作区文件。', topic: '报告文件', deliverable: '报告文件', requiredCapabilities: ['work', 'files'] }),
    baseProposal({ title: '打开 httpbin 数字链接页面并核对', description: '打开 https://httpbin.org/links/5/0 看看页面内容并整理结论。', topic: 'httpbin页面', deliverable: '页面数字链接结论', category: '资料', requiredCapabilities: ['work', 'browser'], targetUrls: ['https://httpbin.org/links/5/0'] }),
    baseProposal({ title: '打开页面核对但缺少真实链接', description: '打开 https://httpbin.org/links/5/0 看看页面（该链接仅出现在描述里，未声明为目标）。', topic: '缺链接页面', deliverable: '缺失链接说明', category: '生活', requiredCapabilities: ['work', 'browser'], targetUrls: ['example.com'] }),
  ];
  const gen = async () => ({ proposals: PROPOSALS, budgetUsed: 1, calls: 1, usage: { calls: 1 } });
  const inspector = { async inspect(sel) { return { configured: Boolean(sel), selection: sel ?? null, available: Boolean(sel), costClass: 'free', costSource: 'test', reason: null }; } };
  const rig = adapterRig({ browserSupports: (urls) => urls.every((u) => u.includes('httpbin.org')) });
  const caps = [
    { id: 'chat', available: true }, { id: 'goals', available: true }, { id: 'work', available: true, mode: 'research+standard' },
    { id: 'web-read', available: true }, { id: 'search', available: true }, { id: 'memory', available: false, reason: 'memos-not-configured' },
    { id: 'browser', available: true }, { id: 'files', available: true },
  ];
  const life = createZyLife({
    store, now: () => clock.t, ideaGenerator: gen, ideaCapabilities: caps, workAdapter: rig.adapter, modelInspector: inspector,
    chatValidator: (id) => (id === CHAT ? { ok: true, sessionId: id } : { ok: false, reason: 'not-a-companion-chat-session' }),
    contextLoader: async () => ({ available: false, items: [], evidenceIds: [] }),
  });
  await store.mutate((d) => {
    d.goals.push({ id: 'goal-0001', title: '完成宿主升级验证', description: '核对升级项', category: 'other', phase: 'active', stage: 'planned', nextStep: '', important: false, requiresOwnerConfirm: false, source: { kind: 'manual' }, chatSessionId: null, evidence: [], progress: { evidenceCount: 0, lastEvidenceAt: null }, works: [], createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z', completedAt: null, completedBy: null });
  });
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 10 } });
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const generated = await life.generateIdeas({ requestId: 'gz-1' });
  assert.equal(generated.ideas.length, 3);
  const byTopic = (t) => generated.ideas.find((i) => i.topic === t);
  const filesIdea = byTopic('报告文件');
  const browserIdea = byTopic('httpbin页面');
  const missingIdea = byTopic('缺链接页面');
  assert.ok(filesIdea && browserIdea && missingIdea);
  assert.equal(filesIdea.feasibility, 'ready');
  assert.equal(browserIdea.feasibility, 'ready');
  assert.deepEqual(browserIdea.targetUrls, ['https://httpbin.org/links/5/0']);
  // Browser proposal whose only "links" are description text / non-real target is downgraded honestly.
  assert.equal(missingIdea.feasibility, 'needs-permission');
  assert.deepEqual(missingIdea.targetUrls, []);
  assert.ok(missingIdea.capabilityGaps.some((g) => g.id === 'browser' && g.reason === 'target-url-missing'));

  // --- files: Idea → Goal freezes capability/content/version; Goal → Work routes native standard.
  const { goal: filesGoal } = await life.ideaToGoal(filesIdea.id, { requestId: 'gz-g1' });
  assert.ok(filesGoal.proposalBinding && filesGoal.proposalBinding.contentHash);
  assert.deepEqual(filesGoal.proposalBinding.requiredCapabilities, ['work', 'files']);
  assert.equal(filesGoal.proposalBinding.generationRunId, generated.run.id);
  const filesWork = await life.goalToWork(filesGoal.id, { requestId: 'gz-w1', chatSessionId: CHAT });
  assert.equal(rig.calls.standard.length, 1);
  assert.equal(rig.calls.research.length, 0, 'idea-derived goal must not fall back to research');
  assert.equal(filesWork.work.requiredCapabilities.includes('files'), true);
  assert.deepEqual(filesWork.work.targetUrls, []);
  assert.equal(filesWork.work.acceptedScope, 'owner-confirmed-frozen-proposal');
  assert.equal(rig.calls.standard[0].taskModel.snapshot.id, filesWork.work.growthSnapshot.id);
  assert.equal(rig.calls.standard[0].taskModel.snapshot.runId, generated.run.id);
  assert.match(rig.calls.standard[0].goal, /生成升级验收报告文件/);
  // replay: same frozen link, no second dispatch.
  const filesReplay = await life.goalToWork(filesGoal.id, { requestId: 'gz-w1', chatSessionId: CHAT });
  assert.equal(filesReplay.work.id, filesWork.work.id);
  assert.equal(rig.calls.standard.length, 1);

  // --- browser: Goal inherits frozen explicit target + plan via broker allowlist + snapshot.
  const { goal: browserGoal } = await life.ideaToGoal(browserIdea.id, { requestId: 'gz-g2' });
  assert.deepEqual(browserGoal.proposalBinding.targetUrls, ['https://httpbin.org/links/5/0']);
  await assert.rejects(life.goalToWork(browserGoal.id,{chatSessionId:CHAT}),e=>e.code==='zy/owner-scope-required');
  for (const status of ['failed-retriable', 'unconfirmed']) {
    await store.mutate(doc => {
      doc.workLinks.push({ ...browserGoal.proposalBinding, id: 'pending-browser', kind: 'goal',
        refId: browserGoal.id, taskId: null, status, chatSessionId: CHAT });
    });
    await assert.rejects(life.goalToWork(browserGoal.id, { chatSessionId: CHAT, retry: true }),
      e => e.code === 'zy/owner-scope-required');
    assert.equal(rig.calls.standard.length, 1);
    await store.mutate(doc => { doc.workLinks = doc.workLinks.filter(l => l.id !== 'pending-browser'); });
  }
  const browserWork = await life.goalToWork(browserGoal.id, { confirmedTargets:browserGoal.proposalBinding.targetUrls,
    expectedVersion:browserGoal.proposalBinding.proposalVersion, requestId: 'gz-w2', chatSessionId: CHAT });
  assert.equal(rig.calls.standard.length, 2);
  assert.equal(rig.calls.research.length, 0);
  assert.deepEqual(rig.calls.standard[1].plan.urls, ['https://httpbin.org/links/5/0']);
  assert.equal(rig.calls.standard[1].plan.steps[0].proof, 'browser');
  assert.deepEqual(browserWork.work.targetUrls, ['https://httpbin.org/links/5/0']);
  assert.equal(browserWork.work.requiredCapabilities.includes('browser'), true);
  assert.equal(rig.calls.standard[1].taskModel.snapshot.id, browserWork.work.growthSnapshot.id);

  // --- source injection / non-real links: missing explicit target never becomes an executable URL.
  const { goal: missingGoal } = await life.ideaToGoal(missingIdea.id, { requestId: 'gz-g3' });
  await assert.rejects(() => life.goalToWork(missingGoal.id, { requestId: 'gz-w3', chatSessionId: CHAT }),
    (e) => e.code === 'zy/work-capability-unavailable' && e.status === 409 && /目标网址|真实/.test(e.message));
  assert.equal(rig.calls.standard.length, 2);
  assert.equal(rig.calls.research.length, 0);
  const docAfterMissing = await store.read();
  assert.ok(!docAfterMissing.workLinks.some((l) => l.refId === missingGoal.id), 'no placeholder for browser-target-missing refusal');

  // --- stale edit after conversion ("旧目标/撤销") and idea version drift are rejected on
  //     converted-but-not-yet-dispatched goals (existing frozen links replay as-is).
  const seedGoal = (d) => d.goals.push({ id: 'goal-0001', title: '完成宿主升级验证', description: '核对升级项', category: 'other', phase: 'active', stage: 'planned', nextStep: '', important: false, requiresOwnerConfirm: false, source: { kind: 'manual' }, chatSessionId: null, evidence: [], progress: { evidenceCount: 0, lastEvidenceAt: null }, works: [], createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z', completedAt: null, completedBy: null });
  async function freshLife(proposals, rigOptions = {}) {
    const dir2 = await mkdtemp(join(tmpdir(), 'zy-goal-std2-'));
    const store2 = createZyStore({ filePath: join(dir2, 'state.json') });
    const rig2 = adapterRig(rigOptions);
    const life2 = createZyLife({
      store: store2, now: () => clock.t, ideaCapabilities: caps, workAdapter: rig2.adapter, modelInspector: inspector,
      ideaGenerator: async () => ({ proposals, budgetUsed: 1, calls: 1, usage: { calls: 1 } }),
      chatValidator: (id) => (id === CHAT ? { ok: true, sessionId: id } : { ok: false, reason: 'not-a-companion-chat-session' }),
      contextLoader: async () => ({ available: false, items: [], evidenceIds: [] }),
    });
    await store2.mutate(seedGoal);
    await life2.updateSchedule({ budget: { maxModelUnitsPerDay: 10 } });
    await life2.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
    return { life: life2, store: store2, rig: rig2, dir: dir2 };
  }
  const staleSet = await freshLife([baseProposal({ title: '待编辑的浏览器目标', description: '打开 https://httpbin.org/links/5/0 页面并整理结论。', topic: '待编辑页面', category: '学习', deliverable: '待编辑结论', requiredCapabilities: ['work', 'browser'], targetUrls: ['https://httpbin.org/links/5/0'] })], { browserSupports: (urls) => urls.every((u) => u.includes('httpbin.org')) });
  const staleGen = await staleSet.life.generateIdeas({ requestId: 'gz-2' });
  const staleIdea = staleGen.ideas[0];
  assert.ok(staleIdea, 'stale edit fixture idea generated');
  const { goal: staleGoal } = await staleSet.life.ideaToGoal(staleIdea.id, { requestId: 'gz-g4' });
  assert.ok(staleGoal.proposalBinding);
  const updated = await staleSet.life.updateGoal(staleGoal.id, { description: '改成访问 https://evil.example.net/x 页面' });
  assert.equal(updated.id, staleGoal.id);
  await assert.rejects(() => staleSet.life.goalToWork(staleGoal.id, { requestId: 'gz-w4', chatSessionId: CHAT }),
    (e) => e.code === 'zy/goal-proposal-stale' && e.status === 409 && /已变更|不再匹配/.test(e.message));
  assert.equal(staleSet.rig.calls.standard.length, 0, 'stale goal never dispatches');
  await rm(staleSet.dir, { recursive: true, force: true });

  const driftSet = await freshLife([baseProposal({ title: '版本漂移测试点子', description: '整理检查项并保存为报告。', topic: '漂移测试', category: '工作', deliverable: '漂移报告', requiredCapabilities: ['work', 'files'] })]);
  const driftGen = await driftSet.life.generateIdeas({ requestId: 'gz-3' });
  const driftIdea = driftGen.ideas[0];
  assert.ok(driftIdea, 'drift fixture idea generated');
  const { goal: driftGoal } = await driftSet.life.ideaToGoal(driftIdea.id, { requestId: 'gz-g5' });
  await driftSet.store.mutate((d) => { const i = d.ideas.find((x) => x.id === driftIdea.id); i.proposalVersion = (i.proposalVersion ?? 1) + 1; });
  await assert.rejects(() => driftSet.life.goalToWork(driftGoal.id, { requestId: 'gz-w5', chatSessionId: CHAT }),
    (e) => e.code === 'zy/goal-proposal-stale' && e.status === 409);
  assert.equal(driftSet.rig.calls.standard.length, 0);
  await rm(driftSet.dir, { recursive: true, force: true });

  // --- legacy manual goal keeps original behavior (research path, no capability claims).
  const beforeResearch = rig.calls.research.length;
  const { goal: manualGoal } = await life.createGoal({ title: '手工目标保持原行为', description: '只读整理一下资料。' });
  const manualWork = await life.goalToWork(manualGoal.id, { requestId: 'gz-w6' });
  assert.equal(rig.calls.research.length, beforeResearch + 1);
  assert.equal(rig.calls.standard.length, 2);
  assert.equal(manualWork.work.requiredCapabilities, undefined);
  assert.equal(manualWork.work.acceptedScope, undefined);
  await rm(dir, { recursive: true, force: true });
});

test('real muse-tasks standardWork route through the adapter: files single dispatch and browser plan with accepted frozen targets + growthSnapshot', async (t) => {
  async function realRig(tag) {
    const root = await mkdtemp(join(tmpdir(), `muse-real-std-${tag}-`));
    t.after(async () => rm(root, { recursive: true, force: true }));
    const owner = { id: 'owner', session: { id: 'owner', header: { cwd: '/owner-ws' } }, model: { current: () => ({ provider: 'chat-route', model: 'chat-model', reasoningEffort: 'off' }) } };
    const selected = [];
    let workerModel = { provider: 'test-route', model: 'test-model', reasoningEffort: 'low' };
    const worker = {
      id: `worker-real-${tag}`, session: { header: { cwd: '/owner-ws' } },
      model: { current: () => workerModel, select: (sel) => { selected.push(sel); workerModel = sel; } },
      ctx: { get: (n) => (n === 'llm' ? { resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'off' }] } }), resolveCallConfig: async () => {} } : (n === 'tools' ? { restrict: () => () => {} } : undefined)) },
    };
    const state = { grants: 0, prompts: 0 };
    worker.followup=message=>{assert.equal(message.source.kind,'plugin:dsh-go-bridge');state.prompts+=1;};
    const services = {
      agents: { get: (id) => (id === 'owner' ? owner : undefined) },
      agentPresets: { presetForSession: (s) => (s === owner.session ? 'dsh-go-companion' : 'standard') },
      permissionPresets: { set: () => {}, current: () => 'workspace-write', resolve: (n) => ({ sandbox: n, approval: 'ask' }) },
      zyControlPolicy: { enabled: true },
      zyResearchBudget: {
        routes: async () => [{ provider: 'test-route', model: 'test-model', free: true, efforts: ['low', 'off'] }],
        reserve: async () => { state.grants += 1; return true; },
      },
      workspaceRegistry: { list: () => [{ id: 'ws-1', path: '/owner-ws' }] },
      zyBrowser: { supports: (urls) => urls.every((u) => u.includes('httpbin.org')), get: () => null, open: async () => true, close: async () => true },
    };
    const ctl = {
      async create() { return { sessionId: worker.id }; },
      async resolveAgent() { return { agent: worker }; },
      async prompt() { assert.fail('derived Work uses native plugin source'); },
      async rename() { return { title: 't', seq: 0 }; },
      async state() { return { cursor: 1, active: true, running: false, queue: [], pendingInput: [] }; },
      async events() { return { cursor: 1, records: [], hasMore: false }; },
    };
    services.sessionController = ctl;
    const webCtx = { get: (name) => services[name] };
    const deps = { send: (res, status, body) => { res.status = status; res.body = body; }, readBody: async (req) => Buffer.from(JSON.stringify(req.body ?? {})), filePath: join(root, 'muse-tasks.json') };
    const routes = createMuseTaskRoutes(webCtx, deps);
    const adapter = createMuseWorkAdapter({ webCtx, museTaskRoutes: routes });
    return { root, owner, worker, selected, state, routes, adapter };
  }

  // 1) files capability: native single dispatch, no plan, snapshot validated + applied on THIS session.
  const filesRig = await realRig('files');
  const snapFiles = { id: 'gws-files-1', owner: 'owner', nativeRequestId: 'goal-files-1', selection: { provider: 'test-route', model: 'test-model', reasoningEffort: 'low' }, costClass: 'paid', maxTasks: 1 };
  const files = await filesRig.adapter.createWork({
    kind: 'goal', refId: 'goal-files-1', title: '生成升级验收报告文件', description: '整理检查项并保存为工作区文件。',
    chatSessionId: 'owner', nativeRequestId: 'goal-files-1', growthSnapshot: snapFiles,
    requireChatSession: true, requiredCapabilities: ['work', 'files'], targetUrls: [], acceptedScope: 'owner-confirmed-frozen-proposal',
  });
  assert.equal(files.route, 'standard');
  assert.equal(filesRig.state.grants, 1);
  assert.equal(filesRig.state.prompts, 1);
  assert.deepEqual(filesRig.selected[0], { provider: 'test-route', model: 'test-model', reasoningEffort: 'low' });
  const filesRow = (await filesRig.routes.index.list()).find((r) => r.taskId === files.taskId);
  assert.equal(filesRow.standardWork, true);
  assert.equal(filesRow.plan, undefined);
  assert.equal(filesRow.growthSnapshotId, 'gws-files-1');
  assert.match(filesRow.permission, /^workspace-write:/);
  assert.ok(!filesRow.permission.includes('danger-full-access'));

  // 2) browser capability: validated plan with explicit frozen target, controlled browser metadata,
  //    allowlisted site only, snapshot applied.
  const browserRig = await realRig('browser');
  const snapBrowser = { id: 'gws-browser-1', owner: 'owner', nativeRequestId: 'goal-browser-1', selection: { provider: 'test-route', model: 'test-model', reasoningEffort: 'off' }, costClass: 'paid', maxTasks: 1 };
  const browser = await browserRig.adapter.createWork({
    kind: 'goal', refId: 'goal-browser-1', title: '打开 httpbin 数字链接页面并核对', description: '打开 https://httpbin.org/links/5/0 看看页面内容并整理结论。',
    chatSessionId: 'owner', nativeRequestId: 'goal-browser-1', growthSnapshot: snapBrowser,
    requireChatSession: true, requiredCapabilities: ['work', 'browser'], targetUrls: ['https://httpbin.org/links/5/0'], acceptedScope: 'owner-confirmed-frozen-proposal',
  });
  assert.equal(browser.route, 'standard');
  assert.equal(browserRig.state.grants, 1);
  assert.equal(browserRig.state.prompts, 1);
  const browserRow = (await browserRig.routes.index.list()).find((r) => r.taskId === browser.taskId);
  assert.ok(browserRow.plan && browserRow.plan.browserId, 'browser plan has a broker-scoped browserId');
  assert.deepEqual(browserRow.plan.urls, ['https://httpbin.org/links/5/0']);
  assert.equal(browserRow.plan.steps[0].proof, 'browser');
  assert.equal(browserRow.browser.origin, 'https://httpbin.org');
  assert.equal(browserRow.growthSnapshotId, 'gws-browser-1');
  assert.deepEqual(browserRig.selected[0], { provider: 'test-route', model: 'test-model', reasoningEffort: 'off' });
  // Unlisted site / non-real link / missing owner scope are refused before any reserve or prompt.
  for (const args of [
    { targetUrls: ['https://evil.example.net/x'], acceptedScope: 'owner-confirmed-frozen-proposal' },
    { targetUrls: ['example.com'], acceptedScope: 'owner-confirmed-frozen-proposal' },
    { targetUrls: ['https://httpbin.org/links/5/0'] },
  ]) {
    await assert.rejects(() => browserRig.adapter.createWork({ ...{ kind: 'goal', refId: 'goal-browser-bad', title: '不合法浏览器任务', description: '打开页面。', chatSessionId: 'owner', nativeRequestId: 'goal-browser-bad', requireChatSession: true, requiredCapabilities: ['work', 'browser'] }, ...args }), (e) => e.code === 'zy/work-capability-unavailable');
  }
  assert.deepEqual({ grants: browserRig.state.grants, prompts: browserRig.state.prompts }, { grants: 1, prompts: 1 }, 'no grant / no prompt for refused browser dispatch');
});
