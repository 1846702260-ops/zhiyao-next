// Goal autonomy end-to-end backend tests (synthetic adapter = real protocol shape; no paid calls).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {GOAL_ACCEPTANCE_PROTOCOL} from '../bridge/dsh-go-bridge/lib/zy-life/goal-acceptance.js';
import { createZyLife } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';

const CHAT = 'session-chat-goal-autonomy-0001';
const T0 = Date.parse('2026-12-28T09:00:00+08:00');
const isoAt = (ms) => new Date(ms).toISOString();

function makeAdapter() {
  let n = 0;
  const tasks = new Map();
  const creates = [];
  const cancels = [];
  const adapter = {
    available: true,
    workMode: 'research+standard-native',
    supportedCapabilities: ['work', 'research', 'web-read', 'search', 'chat', 'goals', 'files', 'browser'],
    unsupportedCapabilities: ['memory'],
    standardCapable: true,
    browserCapable: true,
    tasks, creates, cancels,
    preflightCapabilities({ requiredCapabilities = [] } = {}) {
      const missing = requiredCapabilities.filter((c) => adapter.unsupportedCapabilities.includes(c));
      if (missing.length) return { ok: false, reason: 'unsupported-capability', message: `unsupported: ${missing.join('/')}` };
      return { ok: true };
    },
    async createWork({ kind, refId, title, description, chatSessionId, nativeRequestId, requiredCapabilities = [], targetUrls = [], growthSnapshot, acceptedScope }) {
      n += 1;
      const taskId = `task-${String(n).padStart(3, '0')}`;
      const task = {
        taskId, kind, refId, title, description,
        chatSessionId: chatSessionId ?? null, nativeRequestId,
        requiredCapabilities: [...requiredCapabilities], targetUrls: [...targetUrls],
        growthSnapshotId: growthSnapshot?.id ?? null, growthSnapshotRunId: growthSnapshot?.runId ?? null,
        acceptedScope: acceptedScope ?? null,
        status: 'running', summary: '', nativeRevision: 1, nativeUpdatedAt: '2026-12-28T01:00:00.000Z', outcome: 'running', reviewState: 'waiting',
      };
      tasks.set(taskId, task);
      creates.push({ kind, refId, taskId, nativeRequestId, title, description, requiredCapabilities: task.requiredCapabilities, targetUrls: task.targetUrls, chatSessionId: chatSessionId ?? null, growthSnapshot });
      return { taskId, status: 'submitted', workSessionId: `ws-${taskId}` };
    },
    async getWork(taskId) {
      const t = tasks.get(taskId);
      if (!t) throw Object.assign(new Error('task not found'), { code: 'zy/work-not-found' });
      return {
        taskId, status: t.status, summary: t.summary ?? '',
        nativeRevision: t.nativeRevision, nativeUpdatedAt: t.nativeUpdatedAt,
        outcome: t.outcome ?? null, reviewState: t.reviewState ?? null,
      };
    },
    async findWorkByRequest({ nativeRequestId }) {
      for (const t of tasks.values()) {
        if (t.nativeRequestId === nativeRequestId) return { taskId: t.taskId, status: 'submitted', workSessionId: `ws-${t.taskId}` };
      }
      return null;
    },
    async cancelWork(taskId) {
      const t = tasks.get(taskId);
      if (!t) return { cancelled: false, reason: 'task-not-found' };
      cancels.push(taskId);
      t.status = 'cancelled';
      t.summary = t.summary || '原生任务已取消';
      t.nativeRevision += 1;
      t.nativeUpdatedAt = isoAt(T0 + t.nativeRevision * 1000);
      return { cancelled: true, taskId };
    },
  };
  return adapter;
}

function finishTask(adapter, taskId, { status = 'completed', summary, revision, updatedAt = null } = {}) {
  const t = adapter.tasks.get(taskId);
  assert.ok(t, `task ${taskId} exists`);
  t.status = status;
  t.summary = summary ?? '';
  t.nativeRevision = revision ?? (t.nativeRevision + 1);
  t.nativeUpdatedAt = updatedAt ?? isoAt(T0 + t.nativeRevision * 60000);
  t.outcome = status;
  return t;
}

const freeInspector = {
  async inspect(sel) {
    return { configured: Boolean(sel), selection: sel ?? null, available: Boolean(sel), costClass: 'free', costSource: 'test-free', reason: null };
  },
};

function makePlan(script) {
  const calls = [];
  let i = 0;
  const planner = async ({ selection, payload }) => {
    const idx = i;
    i += 1;
    const entry = typeof script === 'function' ? await script(payload, idx) : script[idx];
    calls.push({ selection, payload, entry });
    if (entry instanceof Error) throw entry;
    return {
      decision: entry,
      usage: { provider: selection?.provider ?? null, model: selection?.model ?? null, calls: 1, totalTokens: 123 },
    };
  };
  return { planner, calls };
}

function wholeAcceptanceFixture({selection,payload}) {
  // Synthetic verifier for positive control only. Adversarial cases below
  // separately return omitted, unknown and changed evidence.
  const references=payload.sources.filter(s=>s.evidence.length>=4).map(s=>({stepId:s.stepId,taskId:s.taskId,nativeRevision:s.nativeRevision,evidenceId:s.evidenceId,evidenceQuote:s.evidence.slice(0,Math.min(100,s.evidence.length))}));
  return {verdict:{verdict:'pass',reason:'fixture independent complete coverage',items:payload.requirements.map(r=>({field:r.field,sourceQuote:r.text,verdict:'pass',references}))},
    usage:{provider:selection.provider,model:selection.model,calls:1,totalTokens:80}};
}
async function setup({ script, adapter = makeAdapter(), inspector = freeInspector, autoComplete = true, goal = {}, chat = CHAT, schedulePatch = {}, limits = undefined, verifier = null, policy = null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'zy-goal-auto-'));
  const store = createZyStore({ filePath: join(dir, 'state.json') });
  const nowRef = { t: T0 };
  const plan = makePlan(script);
  const files = new Map();
  const reader = {
    async readFile({ path: rel }) {
      if (files.has(rel)) {
        const content = files.get(rel);
        return { exists: true, bytes: Buffer.byteLength(content, 'utf8'), content };
      }
      return { exists: false, reason: 'file-missing' };
    },
  };
  const verifierCalls = [];
  const defaultVerifier = async ({ selection, payload }) => {
    verifierCalls.push({ selection, payload });
    if(payload.protocol===GOAL_ACCEPTANCE_PROTOCOL)return wholeAcceptanceFixture({selection,payload});
    const summary = String(payload?.native?.summary ?? '');
    return {
      verdict: {
        verdict: 'pass',
        reason: '交付证据满足验收标准',
        items: [{ criterion: payload?.step?.criteria ?? '验收', verdict: 'pass', evidenceQuote: summary.slice(0, Math.min(18, summary.length)) }],
      },
      usage: { provider: selection?.provider ?? null, model: selection?.model ?? null, calls: 1, totalTokens: 60 },
    };
  };
  const life = createZyLife({
    store, now: () => nowRef.t, workAdapter: adapter, modelInspector: inspector, goalPlanner: plan.planner,
    goalVerifier: verifier ?? defaultVerifier,
    deliverableReader: reader,
    ...(policy ? { goalPolicy: policy } : {}),
    chatValidator: (id) => (id === chat ? { ok: true, sessionId: id } : { ok: false, reason: 'not-companion' }),
  });
  await life.updateSchedule({
    mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 20, maxItemsPerRun: 5 },
    timeWindow: { startHour: 0, endHour: 24 },
    budget: { maxRunsPerDay: 20, maxModelUnitsPerDay: 50, maxItemsPerRun: 5 },
    growthModelSelection: { provider: 'test-p', model: 'test-m', reasoningEffort: 'low' },
    goals: { enabled: true },
    ...schedulePatch,
  });
  const created = await life.createGoal({ title: '默认自主目标', description: '完成可验证的阶段性成果', chatSessionId: chat, ...goal });
  const goalId = created.goal.id;
  const enabled = await life.updateGoalAutonomy(goalId, { action: 'enable', autoComplete, ...(limits ? { limits } : {}) });
  await store.mutate((d) => { d.schedule.nextRunAt = isoAt(nowRef.t - 1000); });
  return {
    dir, store, nowRef, life, adapter, plan, goalId, enabled: enabled.goal, chat,
    files, reader, verifierCalls,
    writeFile(rel, content) { files.set(rel, content); },
    async tickAt(ms) { nowRef.t = ms; return life.tick({ nowMs: ms }); },
    async nextTick(extraMs = 0) {
      const doc = await store.read();
      const due = Date.parse(doc.schedule.nextRunAt ?? '');
      const t = Math.max(nowRef.t + 1, (Number.isNaN(due) ? nowRef.t : due) + extraMs);
      nowRef.t = t;
      return life.tick({ nowMs: t });
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

test('multi-step real-protocol flow: three distinct native Work steps accumulate trusted evidence and auto-complete an ordinary goal', async (t) => {
  const script = [
    { action: 'step', objective: '查证项目 A 的官方文档与最新版本说明', criteria: '给出官方链接与版本号', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '先取得一手资料', acceptance: '完成对照结论并交付可核验报告' },
    { action: 'step', objective: '查证项目 B 的官方文档与性能数据', criteria: '给出官方链接与性能数据', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '补齐第二方案资料' },
    { action: 'step', objective: '撰写并保存两项对照报告文件', criteria: '工作区报告文件存在且包含两项结论', requiredCapabilities: ['work', 'files'], checks: [{ type: 'file-exists', path: 'report/ocr-compare.md', minBytes: 12 }, { type: 'file-contains', path: 'report/ocr-compare.md', values: ['结论 A', '结论 B'] }], reason: '交付可核对报告' },
    { action: 'done', reason: '三项步骤均有原生验证结果，报告文件已交付，整体验收标准已满足' },
  ];
  const ctx = await setup({ script, goal: { title: '对比两款开源 OCR 并交付对照报告', description: '查证官方资料并落地工作区报告文件' } });
  t.after(() => ctx.cleanup());

  // Step 1.
  const first = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(first.runKind, 'goals');
  assert.equal(first.ran, true);
  assert.equal(first.goalAction, 'step');
  assert.equal(first.goal.workLinkId, undefined);
  assert.equal(ctx.adapter.creates.length, 1);
  const task1 = ctx.adapter.creates[0].taskId;
  let doc = await ctx.store.read();
  let goal = doc.goals[0];
  assert.equal(goal.autonomy.steps.length, 1);
  assert.equal(goal.autonomy.steps[0].status, 'dispatched');
  assert.equal(goal.autonomy.steps[0].taskId, task1);
  assert.equal(goal.autonomy.steps[0].requiredCapabilities.includes('files'), false);
  assert.equal(ctx.adapter.tasks.get(task1).chatSessionId, CHAT);
  assert.ok(ctx.adapter.tasks.get(task1).growthSnapshotId, 'autonomy step carries approved background snapshot');

  finishTask(ctx.adapter, task1, { summary: '项目 A 官方 2.1 发布说明：https://a.example.org/release', revision: 3 });
  const sync1 = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task1 });
  assert.equal(sync1.pending, false);
  doc = await ctx.store.read(); goal = doc.goals[0];
  assert.equal(goal.autonomy.steps[0].status, 'completed');
  assert.equal(goal.autonomy.steps[0].verification.verified, true);
  assert.equal(goal.autonomy.steps[0].verification.source, 'native-adapter+mechanical');
  assert.equal(goal.autonomy.steps[0].verification.nativeVerified, true);
  assert.equal(goal.autonomy.steps[0].verification.deliverableStatus, 'passed');
  assert.equal(goal.autonomy.steps[0].nativeVerification.verified, true);
  assert.equal(goal.autonomy.steps[0].deliverableVerification.mode, 'mechanical');
  assert.equal(goal.autonomy.steps[0].resultRef.nativeRevision, 3);
  assert.equal(goal.autonomy.state, 'idle', 'ordinary non-final step keeps evaluating');
  assert.equal(goal.evidence[0].kind, 'work');
  assert.equal(goal.evidence[0].provenance.verifiedBy, 'native-adapter');
  assert.equal(goal.evidence[0].provenance.taskId, task1);

  // Step 2: next tick planning sees real progress in its payload and issues a distinct native key.
  const second = await ctx.nextTick();
  assert.equal(second.ran, true);
  assert.equal(second.goalAction, 'step');
  assert.equal(ctx.plan.calls.length, 2);
  const payload2 = ctx.plan.calls[1].payload;
  assert.equal(payload2.evidence.length, 1);
  assert.equal(payload2.evidence[0].provenance, 'native-work');
  assert.equal(payload2.autonomy.steps[0].status, 'completed');
  assert.equal(payload2.autonomy.steps[0].verified, true);
  assert.equal(ctx.adapter.creates.length, 2);
  const task2 = ctx.adapter.creates[1].taskId;
  assert.notEqual(task2, task1);
  assert.notEqual(ctx.adapter.creates[1].nativeRequestId, ctx.adapter.creates[0].nativeRequestId, 'each step has its own stable native request id');
  finishTask(ctx.adapter, task2, { summary: '项目 B 官方文档：吞吐 2.4 倍，内存 1.2GB，https://b.example.org/docs', revision: 4 });
  await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });

  // Step 3 uses native standard Work capability (files) with the real chat session.
  const third = await ctx.nextTick();
  assert.equal(third.ran, true);
  assert.equal(third.goalAction, 'step');
  assert.equal(ctx.adapter.creates.length, 3);
  const task3 = ctx.adapter.creates[2].taskId;
  assert.notEqual(task3, task2);
  assert.deepEqual(ctx.adapter.creates[2].requiredCapabilities, ['work', 'files']);
  assert.equal(ctx.adapter.tasks.get(task3).chatSessionId, CHAT);
  assert.notEqual(ctx.adapter.creates[2].nativeRequestId, ctx.adapter.creates[1].nativeRequestId);
  finishTask(ctx.adapter, task3, { summary: '已写入工作区 report/ocr-compare.md，含 A/B 两项结论与来源', revision: 5 });
  ctx.writeFile('report/ocr-compare.md', '# OCR 对照报告\n结论 A：官方版本 2.1\n结论 B：吞吐 2.4 倍\n');
  const sync3 = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task3 });
  assert.equal(sync3.goal.phase, 'active', 'a verified step returns to planning; the goal is never self-completed before the planner signs off');
  assert.equal(sync3.goal.autonomy.state, 'idle');
  doc = await ctx.store.read(); goal = doc.goals[0];
  assert.equal(goal.evidence.length, 3);
  assert.deepEqual(goal.evidence.map((e) => e.provenance.taskId), [task1, task2, task3]);
  assert.deepEqual(goal.evidence.map((e) => e.provenance.verifiedBy), ['native-adapter', 'native-adapter', 'native-adapter']);
  assert.deepEqual(goal.autonomy.steps.map((s) => s.status), ['completed', 'completed', 'completed']);
  assert.equal(goal.autonomy.steps.every((s) => s.verification.verified === true && s.resultRef.source === 'native-adapter'), true);
  assert.equal(goal.autonomy.steps[2].deliverableVerification.checks.every((c) => c.ok === true), true);
  assert.equal(ctx.verifierCalls.length, 0, 'mechanical checks require no extra verifier model call');
  // Fourth evaluation: the planner suggests done; deterministic acceptance + owner autoComplete policy completes the ordinary goal.
  const pending = await ctx.nextTick();
  assert.equal(pending.goalAction,'done');
  assert.equal(pending.goal.phase,'active');
  assert.equal(pending.goal.autonomy.lastReason,'overall-acceptance-pending');
  const finished = await ctx.nextTick();
  assert.equal(finished.ran, true);
  assert.equal(finished.goalAction, 'done');
  assert.equal(finished.goal.phase, 'completed');
  assert.equal(finished.goal.completedBy, 'auto');
  assert.equal(finished.goal.completion.mode, 'auto-verified');
  assert.equal(finished.goal.completion.verifiedBy, 'native-adapter');
  assert.equal(finished.goal.stage, 'done');
  assert.equal(finished.goal.autonomy.state, 'completed');
  doc = await ctx.store.read(); goal = doc.goals[0];
  assert.equal(goal.phase, 'completed');
  assert.equal(goal.completion.mode, 'auto-verified');
  // Four goal planner runs + one independent whole-goal verifier, one model unit each; Work task cost is tracked separately (not called free).
  const goalRuns = doc.runs.filter((r) => r.kind === 'goals');
  assert.equal(goalRuns.length, 5);
  assert.equal(goalRuns.every((r) => r.result === 'ok' && r.actualUnits === 1 && r.growthModel.modelUnits === 1), true);
  assert.match(goalRuns[0].growthModel.workCostNote, /Work/);
  assert.equal(doc.schedule.runsToday.modelUnits, 5);
  assert.equal(doc.schedule.runsToday.count, 5);
  // Further ticks never dispatch more work for the completed goal.
  const after = await ctx.nextTick();
  assert.equal(after.ran, false);
  assert.equal(ctx.adapter.creates.length, 3);
  assert.equal(ctx.plan.calls.length, 4);
});

test('important goal never auto-completes: verified evidence waits for owner decision; owner manual completion is distinct', async (t) => {
  const ctx = await setup({
    script: [
      { action: 'step', objective: '核对重要目标的官方要求与截止日期', criteria: '给出官方要求与日期', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '查证' },
      { action: 'done', reason: '官方要求与截止日期已查证，但涉及重要决定，请主人确认是否提交' },
    ],
    autoComplete: true,
    goal: { title: '提交年度重要申请', description: '涉及重要决定，需要本人确认', important: true },
  });
  t.after(() => ctx.cleanup());
  const tick1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick1.ran, true);
  const taskId = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, taskId, { summary: '官方要求清单与截止日期已查证：https://example.org/requirements', revision: 2 });
  const synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId });
  assert.equal(synced.goal.phase, 'active', 'important goal is not auto-completed');
  assert.equal(synced.goal.autonomy.state, 'idle');
  // Planner suggests done with all steps verified, but an important goal always waits for owner confirmation.
  const pending = await ctx.nextTick();
  assert.equal(pending.goal.autonomy.lastReason,'overall-acceptance-pending');
  const tick2 = await ctx.nextTick();
  assert.equal(tick2.ran, true);
  assert.equal(tick2.goalAction, 'done');
  assert.equal(tick2.goal.phase, 'active', 'important goal is not auto-completed');
  assert.equal(tick2.goal.autonomy.state, 'needs_owner');
  assert.equal(tick2.goal.autonomy.blockedReason, 'owner-confirm-required');
  assert.equal(tick2.goal.stage, 'review');
  // Later ticks do not continue/finish it automatically.
  const later = await ctx.nextTick(3600e3);
  assert.equal(later.ran, false);
  assert.equal(ctx.adapter.creates.length, 1);
  // Owner explicitly completes: recorded as owner-manual, not native verification.
  const done = await ctx.life.completeGoal(ctx.goalId, { actor: 'owner', note: '主人确认已提交' });
  assert.equal(done.goal.phase, 'completed');
  assert.equal(done.goal.completedBy, 'owner');
  assert.equal(done.goal.completion.mode, 'owner-manual');
  assert.equal(done.goal.completion.verifiedBy, 'owner');
});

test('tracking a public event: wait consumes no model/work until due; new verified result updates evidence only when change arrives', async (t) => {
  const script = [
    { action: 'step', objective: '查阅项目官方发布页当前稳定版本与日期', criteria: '记录版本号与日期', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '建立基线' },
    { action: 'wait', reason: '当前无新变化，等待下一次检查', retryAfterMinutes: 720 },
    { action: 'step', objective: '再次核对官方发布页是否出现新版本或公告', criteria: '比较版本号与日期是否变化', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '到期复查' },
  ];
  const ctx = await setup({ script, autoComplete: false, goal: { title: '持续跟踪某开源项目的公开发布变化', description: '只在有变化时更新结论' } });
  t.after(() => ctx.cleanup());
  // Baseline step.
  const t1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(t1.ran, true);
  const task1 = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, task1, { summary: '基线：当前稳定版 1.0，发布日期 2026-12-20，见 https://example.org/releases', revision: 2 });
  await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task1 });
  let doc = await ctx.store.read();
  const baselineEvidenceCount = doc.goals[0].evidence.length;
  assert.equal(baselineEvidenceCount, 1);
  // Next evaluation: planner decides wait 12h (no work, no step).
  const t2 = await ctx.nextTick();
  assert.equal(t2.ran, true);
  assert.equal(t2.goalAction, 'wait');
  assert.equal(ctx.plan.calls.length, 2);
  assert.equal(ctx.adapter.creates.length, 1, 'wait creates no Work task');
  doc = await ctx.store.read();
  let goal = doc.goals[0];
  assert.equal(goal.autonomy.state, 'waiting');
  assert.equal(goal.autonomy.steps.filter((s) => s.status === 'completed').length, 1);
  const waitedUntil = Date.parse(goal.autonomy.nextEvaluateAt);
  assert.equal(waitedUntil, ctx.nowRef.t + 720 * 60e3);
  const modelUnitsAfterWait = doc.schedule.runsToday.modelUnits;
  const runsAfterWait = doc.runs.filter((r) => r.kind === 'goals').length;
  // Tick at the global slot 60m later, before the wait expires: no model call, no work, no ledger spend.
  const early = await ctx.nextTick();
  assert.equal(early.ran, false);
  assert.equal(early.reason, 'no-autonomous-goal');
  assert.equal(ctx.plan.calls.length, 2, 'no planner call while waiting');
  assert.equal(ctx.adapter.creates.length, 1);
  doc = await ctx.store.read();
  assert.equal(doc.schedule.runsToday.modelUnits, modelUnitsAfterWait);
  assert.equal(doc.runs.filter((r) => r.kind === 'goals').length, runsAfterWait);
  // Jump past the 12h wait; planner checks again and creates a second distinct step.
  const t3 = await ctx.tickAt(waitedUntil + 1000);
  assert.equal(t3.ran, true);
  assert.equal(t3.goalAction, 'step');
  assert.equal(ctx.adapter.creates.length, 2);
  const task2 = ctx.adapter.creates[1].taskId;
  assert.notEqual(task2, task1);
  assert.equal(ctx.plan.calls.length, 3);
  finishTask(ctx.adapter, task2, { summary: '发现新版本 1.1（2026-12-29 发布），存在公开变更，见 https://example.org/releases', revision: 3 });
  const synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });
  assert.equal(synced.goal.evidence.length, baselineEvidenceCount + 1, 'new evidence appended only from actual native result');
  assert.equal(synced.goal.evidence.at(-1).provenance.nativeRevision, 3);
  assert.equal(synced.goal.phase, 'active', 'autoComplete policy not granted: tracking does not self-complete');
});

test('vague/blocked goal: dynamic replan after a failed step, wait for owner input, no fake completion; goal edit pauses policy; revoke cancels native work', async (t) => {
  const script = [
    { action: 'step', objective: '直接读取本机旧照片目录并整理文件清单', criteria: '列出照片文件数量与目录', requiredCapabilities: ['work', 'files'], checks: [{ type: 'file-exists', path: 'photos/manifest.md' }], reason: '尝试自动化整理' },
    { action: 'replan', replanReason: '直接读取照片目录失败，改为基于主人提供的清单生成整理方案', objective: '根据主人提供的照片清单生成分类整理方案', criteria: '给出分类方案与相册结构', requiredCapabilities: ['work'], reason: '调整方向' },
    { action: 'blocked', reason: '需要主人确认是否按该方案创建实际相册与分享链接', needsOwner: true },
  ];
  const ctx = await setup({ script, autoComplete: false, goal: { title: '帮我把旧照片整理成可分享相册', description: '目标较模糊，需要逐步确认' } });
  t.after(() => ctx.cleanup());
  // Step 1 fails natively.
  const tick1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick1.ran, true);
  const task1 = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, task1, { status: 'failed', summary: '无法访问照片目录（无权限）', revision: 2 });
  const afterFail = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task1 });
  assert.equal(afterFail.goal.phase, 'active');
  assert.equal(afterFail.goal.autonomy.steps[0].status, 'failed');
  assert.equal(afterFail.goal.autonomy.steps[0].verification.verified, false);
  assert.equal(afterFail.goal.autonomy.state, 'blocked');
  assert.ok(afterFail.goal.evidence.some((e) => e.kind === 'review' && e.provenance.verifiedBy === 'native-adapter'));
  // Advance to a scheduled slot before the 15-minute backoff: no planner call is spent.
  const backoffAt = Date.parse(afterFail.goal.autonomy.nextEvaluateAt);
  await ctx.store.mutate((d) => { d.schedule.nextRunAt = isoAt(backoffAt - 1000); });
  const early = await ctx.tickAt(backoffAt - 1000);
  assert.equal(early.ran, false);
  assert.equal(early.reason, 'no-autonomous-goal');
  assert.equal(ctx.plan.calls.length, 1, 'backoff blocks re-planning until nextEvaluateAt');
  assert.equal(ctx.adapter.creates.length, 1);
  // Advance past backoff at the actual next scheduled slot: planner issues ONE replan;
  // old failed step superseded, new step distinct.
  const afterEarly = await ctx.store.read();
  const tick2At = Math.max(backoffAt + 1000, Date.parse(afterEarly.schedule.nextRunAt));
  const tick2 = await ctx.tickAt(tick2At);
  assert.equal(tick2.ran, true);
  assert.equal(tick2.goalAction, 'replan');
  assert.equal(ctx.adapter.creates.length, 2);
  const task2 = ctx.adapter.creates[1].taskId;
  assert.notEqual(task2, task1);
  assert.notEqual(ctx.adapter.creates[1].nativeRequestId, ctx.adapter.creates[0].nativeRequestId);
  let doc = await ctx.store.read(); let goal = doc.goals[0];
  assert.equal(goal.autonomy.replansUsed, 1);
  assert.equal(goal.autonomy.planVersion, 2);
  assert.equal(goal.autonomy.steps[0].status, 'superseded');
  assert.match(goal.autonomy.steps[0].supersededReason, /读取照片目录失败/);
  assert.equal(goal.autonomy.steps[1].status, 'dispatched');
  assert.equal(goal.autonomy.steps[1].replanReason.length > 0, true);
  finishTask(ctx.adapter, task2, { summary: '已生成照片分类方案与相册结构建议', revision: 3 });
  await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });
  // Next evaluation: blocked needing owner input; no completion faked.
  const tick3 = await ctx.nextTick();
  assert.equal(tick3.ran, true);
  assert.equal(tick3.goalAction, 'blocked');
  doc = await ctx.store.read(); goal = doc.goals[0];
  assert.equal(goal.phase, 'active', 'blocked goal is not considered complete');
  assert.equal(goal.autonomy.state, 'blocked');
  assert.equal(goal.autonomy.blockedReason, 'waiting-owner');
  assert.equal(goal.autonomy.nextEvaluateAt, null);
  const plannerCallsAtBlocked = ctx.plan.calls.length;
  const farLater = await ctx.nextTick(48 * 3600e3);
  assert.equal(farLater.ran, false);
  assert.equal(ctx.plan.calls.length, plannerCallsAtBlocked, 'waiting-owner goal is not re-evaluated/spent until owner acts');
  // Owner adds evidence: wakes evaluation, state returns to idle for next slot without resetting policy.
  const note = await ctx.life.addGoalEvidence(ctx.goalId, { text: '主人补充：同意方案，但先不要创建分享链接' });
  assert.equal(note.evidence.kind, 'owner');
  assert.equal(note.evidence.provenance.verifiedBy, 'owner');
  doc = await ctx.store.read(); goal = doc.goals[0];
  assert.equal(goal.autonomy.state, 'idle');
  assert.ok(goal.autonomy.nextEvaluateAt);
  // An owner's ordinary note may wake waiting/blocked steps, but never override an explicit pause.
  await ctx.life.updateGoalAutonomy(ctx.goalId, { action: 'pause' });
  const pausedNote = await ctx.life.addGoalEvidence(ctx.goalId, { text: '暂定补充信息，仍保持暂停' });
  assert.equal(pausedNote.goal.autonomy.state, 'paused');
  assert.equal(pausedNote.goal.autonomy.nextEvaluateAt, null);
  await ctx.life.updateGoalAutonomy(ctx.goalId, { action: 'resume' });
  // Goal content edit while policy active pauses autonomy and requires explicit re-confirmation.
  const edited = await ctx.life.updateGoal(ctx.goalId, { description: '修改后的目标范围：仅本地整理，不再分享' });
  assert.equal(edited.autonomy.state, 'paused');
  assert.equal(edited.autonomy.blockedReason, 'goal-updated-reapproval-required');
  const staleTick = await ctx.nextTick(3600e3);
  assert.equal(staleTick.ran, false);
  assert.equal(staleTick.reason, 'no-autonomous-goal');
  const resumed = await ctx.life.updateGoalAutonomy(ctx.goalId, { action: 'resume' });
  assert.equal(resumed.goal.autonomy.state, 'idle');
  assert.equal(resumed.goal.autonomy.enabled, true);
  // Changing the important flag while policy is active also requires re-confirmation
  // (prevents silently downgrading an important goal out of owner-confirm protection).
  const flagged = await ctx.life.updateGoal(ctx.goalId, { important: true });
  assert.equal(flagged.autonomy.state, 'paused');
  assert.equal(flagged.autonomy.blockedReason, 'goal-updated-reapproval-required');
  const resumedAgain = await ctx.life.updateGoalAutonomy(ctx.goalId, { action: 'resume' });
  assert.equal(resumedAgain.goal.autonomy.state, 'idle');

  // Revoke while a native task is running: native cancel requested, step policy_revoked, late completion ignored.
  const script2 = [
    { action: 'step', objective: '检查公开页面并整理摘要', criteria: '给出摘要', requiredCapabilities: ['work', 'search', 'web-read'], reason: '继续' },
  ];
  const ctx2 = await setup({ script: script2, autoComplete: true, goal: { title: '可撤回的自主目标', description: '测试撤回与在途任务取消' } });
  t.after(() => ctx2.cleanup());
  const run = await ctx2.tickAt(ctx2.nowRef.t);
  assert.equal(run.ran, true);
  const runningTask = ctx2.adapter.creates[0].taskId;
  const revoked = await ctx2.life.updateGoalAutonomy(ctx2.goalId, { action: 'revoke' });
  assert.equal(revoked.goal.autonomy.state, 'revoked');
  assert.equal(revoked.goal.autonomy.enabled, false);
  assert.equal(revoked.goal.autonomy.autoComplete, false);
  assert.equal(revoked.cancellations.length, 1);
  assert.equal(revoked.cancellations[0].taskId, runningTask);
  assert.equal(revoked.cancellations[0].cancelled, true);
  assert.deepEqual(ctx2.adapter.cancels, [runningTask]);
  let revGoal = (await ctx2.store.read()).goals[0];
  assert.equal(revGoal.autonomy.steps[0].status, 'policy_revoked');
  assert.equal(revGoal.autonomy.steps[0].failureReason, 'policy-revoked');
  assert.equal(revGoal.autonomy.steps[0].cancelResult.cancelled, true);
  assert.equal(revGoal.autonomy.steps[0].verification.verified, false);
  // Late native completion after revoke (race): real result recorded as lateNativeResult, goal still not completed/progressed.
  finishTask(ctx2.adapter, runningTask, { status: 'completed', summary: '撤回后才完成的结果', revision: 9 });
  await ctx2.life.syncWorkOutcome({ goalId: ctx2.goalId, taskId: runningTask });
  revGoal = (await ctx2.store.read()).goals[0];
  assert.equal(revGoal.phase, 'active');
  assert.equal(revGoal.autonomy.state, 'revoked');
  assert.equal(revGoal.autonomy.steps[0].status, 'policy_revoked');
  assert.equal(revGoal.autonomy.steps[0].lateNativeResult.status, 'completed');
  const callsAfterRevoke = ctx2.plan.calls.length;
  const laterRev = await ctx2.nextTick(24 * 3600e3);
  assert.equal(laterRev.ran, false);
  assert.equal(ctx2.plan.calls.length, callsAfterRevoke);
  assert.equal(ctx2.adapter.creates.length, 1);
});

test('deliverable verification (mechanical): non-empty summary with missing/wrong file fails; real correct artifact passes; no extra verifier call', async (t) => {
  const fileChecks = [
    { type: 'file-exists', path: 'report.md', minBytes: 8 },
    { type: 'file-contains', path: 'report.md', values: ['结论'] },
  ];
  const script = [
    { action: 'step', objective: '生成对照报告文件', criteria: '报告文件存在且包含结论', requiredCapabilities: ['work', 'files'], checks: fileChecks, reason: '写报告' },
    { action: 'replan', replanReason: '上次报告文件未真实落盘，改用明确文件写入步骤重做', objective: '确认生成对照报告文件', criteria: '报告文件存在且包含结论', requiredCapabilities: ['work', 'files'], checks: fileChecks, reason: '重做' },
    { action: 'replan', replanReason: '文件内容与验收不符，重新写入正确对照结论', objective: '写入包含结论的对照报告文件', criteria: '报告文件存在且包含结论', requiredCapabilities: ['work', 'files'], checks: fileChecks, reason: '修正文件内容' },
    { action: 'done', reason: '报告文件已按真实只读证据核验通过，可交付' },
  ];
  const ctx = await setup({ script, goal: { title: '生成并交付对照报告', description: '真实核对工作区文件' } });
  t.after(() => ctx.cleanup());

  const tick1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick1.goalAction, 'step');
  const task1 = ctx.adapter.creates[0].taskId;
  // Native completed with a plausible non-empty summary, but the claimed file does not exist.
  finishTask(ctx.adapter, task1, { summary: '已生成 report.md，内容完整、结论清晰', revision: 2 });
  let synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task1 });
  let goal = synced.goal;
  assert.equal(goal.phase, 'active', 'non-empty summary alone never auto-completes');
  assert.equal(goal.autonomy.steps[0].status, 'failed');
  assert.equal(goal.autonomy.steps[0].nativeVerification.verified, true, 'native terminal fact is recorded separately');
  assert.equal(goal.autonomy.steps[0].deliverableVerification.status, 'failed');
  assert.equal(goal.autonomy.steps[0].deliverableVerification.reason, 'file-missing');
  assert.equal(goal.autonomy.steps[0].verification.verified, false);
  assert.equal(goal.autonomy.state, 'blocked');
  assert.equal(goal.autonomy.blockedReason, 'deliverable-check-failed');
  assert.equal(ctx.verifierCalls.length, 0);

  // Retry #1: native completed, but the file exists with unrelated content → still fails.
  const tick2 = await ctx.nextTick();
  assert.equal(tick2.goalAction, 'replan');
  const task2 = ctx.adapter.creates[1].taskId;
  ctx.writeFile('report.md', '无关内容');
  finishTask(ctx.adapter, task2, { summary: '已写入 report.md 并完成', revision: 3 });
  synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });
  assert.equal(synced.goal.autonomy.steps[1].deliverableVerification.status, 'failed');
  assert.equal(synced.goal.autonomy.steps[1].deliverableVerification.reason, 'file-content-missing');
  assert.equal(synced.goal.phase, 'active');
  assert.equal(synced.goal.autonomy.steps[0].status, 'superseded');

  // Retry #2: the real correct artifact passes mechanical checks.
  const tick3 = await ctx.nextTick();
  assert.equal(tick3.goalAction, 'replan');
  const task3 = ctx.adapter.creates[2].taskId;
  ctx.writeFile('report.md', '# 对照报告\n结论：A 优于 B\n');
  finishTask(ctx.adapter, task3, { summary: '已写入 report.md 对照报告', revision: 4 });
  synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task3 });
  assert.equal(synced.goal.phase, 'active');
  assert.equal(synced.goal.autonomy.state, 'idle');
  assert.equal(synced.goal.autonomy.steps[2].deliverableVerification.status, 'passed');
  assert.equal(synced.goal.autonomy.steps[2].verification.verified, true);
  assert.equal(synced.goal.autonomy.steps[2].verification.source, 'native-adapter+mechanical');
  assert.equal(ctx.verifierCalls.length, 0, 'mechanical verification costs no extra model call');

  const pending = await ctx.nextTick();
  assert.equal(pending.goalAction,'done');
  assert.equal(pending.goal.phase,'active');
  assert.equal(pending.goal.autonomy.lastReason,'overall-acceptance-pending');
  const tick4 = await ctx.nextTick();
  assert.equal(tick4.goalAction, 'done');
  assert.equal(tick4.goal.phase, 'completed');
  assert.equal(tick4.goal.completion.mode, 'auto-verified');
  const doc = await ctx.store.read();
  assert.equal(doc.runs.filter((r) => r.trigger === 'verify').length, 0);
});

test('semantic verification: ungrounded forged pass is rejected as unknown (no auto-complete); grounded pass completes; verifier calls metered', async (t) => {
  const script = [
    { action: 'step', objective: '查证项目官方发布说明', criteria: '给出官方链接与版本日期', requiredCapabilities: ['work', 'search', 'web-read'], reason: '查证' },
    { action: 'replan', replanReason: '上次交付核验未能得到有据结论，重新核对并给出明确官方来源', objective: '再次核对官方发布说明并给出链接', criteria: '给出官方链接与版本日期', requiredCapabilities: ['work', 'search', 'web-read'], reason: '重试' },
    { action: 'done', reason: '原生结果与交付核验均通过，已满足验收标准' },
  ];
  const replies = [
    // Forged pass: quote does not exist in real raw evidence → rejected as unknown.
    ({ selection }) => ({
      verdict: { verdict: 'pass', reason: '已核对', items: [{ criterion: '官方链接', verdict: 'pass', evidenceQuote: '官方 9.9 发布说明 https://fake.example.org' }] },
      usage: { provider: selection.provider, model: selection.model, calls: 1, totalTokens: 30 },
    }),
    // Grounded pass quoting the real native summary.
    ({ selection }) => ({
      verdict: { verdict: 'pass', reason: '摘要含官方链接与版本日期', items: [{ criterion: '官方链接与版本日期', verdict: 'pass', evidenceQuote: '官方 2.1 发布说明：https://a.example.org/release' }] },
      usage: { provider: selection.provider, model: selection.model, calls: 1, totalTokens: 30 },
    }),
  ];
  let vi = 0;
  const verifier = async (args) => args.payload.protocol===GOAL_ACCEPTANCE_PROTOCOL?wholeAcceptanceFixture(args):replies[Math.min(vi++, replies.length - 1)](args);
  const ctx = await setup({ script, goal: { title: '查证官方发布说明', description: '语义验收示例' }, verifier });
  t.after(() => ctx.cleanup());

  const tick1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick1.goalAction, 'step');
  const task1 = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, task1, { summary: '官方 2.1 发布说明：https://a.example.org/release', revision: 2 });
  let synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task1 });
  assert.equal(synced.goal.phase, 'active');
  assert.equal(synced.goal.autonomy.steps[0].status, 'failed');
  assert.equal(synced.goal.autonomy.steps[0].deliverableVerification.status, 'unknown');
  assert.match(synced.goal.autonomy.steps[0].deliverableVerification.reason, /verdict-ungrounded/);
  assert.equal(synced.goal.autonomy.steps[0].verification.verified, false);
  assert.equal(synced.goal.autonomy.state, 'blocked');
  assert.equal(vi, 1);
  let doc = await ctx.store.read();
  assert.equal(doc.runs.filter((r) => r.trigger === 'verify').length, 1);
  assert.equal(doc.schedule.runsToday.modelUnits, 2, '1 planning unit + 1 verifier unit');

  const tick2 = await ctx.nextTick();
  assert.equal(tick2.goalAction, 'replan');
  const task2 = ctx.adapter.creates[1].taskId;
  finishTask(ctx.adapter, task2, { summary: '官方 2.1 发布说明：https://a.example.org/release', revision: 3 });
  synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });
  assert.equal(synced.goal.autonomy.state, 'idle');
  assert.equal(synced.goal.autonomy.steps[1].verification.verified, true);
  assert.equal(synced.goal.autonomy.steps[1].verification.source, 'native-adapter+semantic-verifier');
  assert.equal(synced.goal.autonomy.steps[1].deliverableVerification.mode, 'semantic');
  assert.equal(synced.goal.autonomy.steps[1].deliverableVerification.grounded, true);
  assert.equal(vi, 2);

  const pending = await ctx.nextTick();
  assert.equal(pending.goalAction,'done');
  assert.equal(pending.goal.phase,'active');
  assert.equal(pending.goal.autonomy.lastReason,'overall-acceptance-pending');
  const tick3 = await ctx.nextTick();
  assert.equal(tick3.goalAction, 'done');
  assert.equal(tick3.goal.phase, 'completed');
  doc = await ctx.store.read();
  const verifyRuns = doc.runs.filter((r) => r.trigger === 'verify');
  assert.equal(verifyRuns.length, 2);
  assert.equal(verifyRuns.every((r) => r.kind === 'goals' && r.growthModel.modelUnits === 1 && r.growthModel.selection.provider === 'test-p'), true);
  assert.equal(doc.runs.filter((r) => r.trigger === 'schedule').length, 4);
  assert.equal(doc.schedule.runsToday.modelUnits, 6, '3 planning + 2 step verification + 1 overall verification');
  assert.equal(doc.schedule.runsToday.count, 4, 'whole goal uses the regular scheduled slot; step verification does not');
});

test('owner-configurable step budget: limit pauses for owner (never claims completion); raising limits resumes and completes', async (t) => {
  const script = [
    { action: 'step', objective: '核查官方页面版本说明', criteria: '给出官方版本与链接', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '第一步' },
    { action: 'step', objective: '补充核对第二项官方说明', criteria: '给出第二项官方链接', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '第二步（应被预算拦截）' },
    { action: 'step', objective: '继续核对官方说明并汇总', criteria: '给出汇总与链接', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '主人调高预算后继续' },
    { action: 'done', reason: '步骤均已原生验证与交付核验通过' },
  ];
  const ctx = await setup({ script, limits: { maxSteps: 1, maxReplans: 0 }, goal: { title: '分步核对发布说明', description: '预算限制测试' } });
  t.after(() => ctx.cleanup());
  assert.equal(ctx.enabled.autonomy.limits.maxSteps, 1);
  assert.equal(ctx.enabled.autonomy.limits.maxReplans, 0);

  const tick1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick1.goalAction, 'step');
  const task1 = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, task1, { summary: '官方说明：https://a.example.org/release', revision: 2 });
  let synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task1 });
  assert.equal(synced.goal.autonomy.state, 'idle');

  const blocked = await ctx.nextTick();
  assert.equal(blocked.ran, true);
  assert.equal(blocked.goalAction, 'needs_owner');
  assert.equal(blocked.goal.phase, 'active', 'budget exhaustion never completes or fails the goal');
  assert.equal(blocked.goal.autonomy.state, 'needs_owner');
  assert.equal(blocked.goal.autonomy.blockedReason, 'step-budget-reached');
  assert.equal(blocked.goal.autonomy.nextEvaluateAt, null);
  assert.equal(ctx.plan.calls.length, 2);
  assert.equal(ctx.plan.calls[1].payload.budget.stepsRemaining, 0);
  assert.equal(ctx.adapter.creates.length, 1, 'no new work dispatched when budget reached');
  let doc = await ctx.store.read();
  assert.equal(doc.runs.find((r) => r.reason === 'step-budget-reached')?.result, 'ok');

  // Waiting for owner spends nothing; repeated ticks do not call the planner.
  const waiting = await ctx.nextTick();
  assert.equal(waiting.ran, false);
  assert.equal(ctx.plan.calls.length, 2);
  assert.equal(ctx.adapter.creates.length, 1);

  // Owner raises the budget and resumes the same policy.
  const continued = await ctx.life.updateGoalAutonomy(ctx.goalId, { action: 'resume', limits: { maxSteps: 3 } });
  assert.equal(continued.goal.autonomy.state, 'idle');
  assert.equal(continued.goal.autonomy.limits.maxSteps, 3);
  const tick2 = await ctx.nextTick();
  assert.equal(tick2.goalAction, 'step');
  const task2 = ctx.adapter.creates[1].taskId;
  finishTask(ctx.adapter, task2, { summary: '补充官方说明：https://b.example.org/docs', revision: 3 });
  synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });
  assert.equal(synced.goal.autonomy.state, 'idle');
  const pending = await ctx.nextTick();
  assert.equal(pending.goalAction,'done');
  assert.equal(pending.goal.phase,'active');
  assert.equal(pending.goal.autonomy.lastReason,'overall-acceptance-pending');
  const tick3 = await ctx.nextTick();
  assert.equal(tick3.goalAction, 'done');
  assert.equal(tick3.goal.phase, 'completed');
  assert.equal(tick3.goal.completion.mode, 'auto-verified');
  doc = await ctx.store.read();
  assert.equal(doc.runs.filter((r) => r.trigger === 'verify').length, 0);
});

test('S10 idempotency: same requestId across operations/entities/params conflicts; identical body reuses; S12 anchor cursor survives prepend', async (t) => {
  const ctx = await setup({ script: [], autoComplete: false, goal: { title: '幂等与分页测试', description: 'S10/S12' } });
  t.after(() => ctx.cleanup());
  const conflict = (code = 'zy/idempotency-conflict') => (error) => error && error.code === code;
  const i1 = await ctx.life.createIdea({ title: '想法一', description: '描述一', requestId: 'req-shared' });
  assert.equal(i1.deduplicated, false);
  const i1re = await ctx.life.createIdea({ title: '想法一', description: '描述一', requestId: 'req-shared' });
  assert.equal(i1re.deduplicated, true);
  assert.equal(i1re.idea.id, i1.idea.id);
  await assert.rejects(() => ctx.life.createIdea({ title: '想法二', description: '描述一', requestId: 'req-shared' }), conflict());
  await assert.rejects(() => ctx.life.createGoal({ title: '串键创建目标', requestId: 'req-shared' }), conflict());

  const fb = await ctx.life.feedbackIdea(i1.idea.id, { action: 'more', requestId: 'req-fb' });
  assert.equal(fb.deduplicated, false);
  const fbRe = await ctx.life.feedbackIdea(i1.idea.id, { action: 'more', requestId: 'req-fb' });
  assert.equal(fbRe.deduplicated, true);
  await assert.rejects(() => ctx.life.feedbackIdea(i1.idea.id, { action: 'not-interested', requestId: 'req-fb' }), conflict());

  const conv = await ctx.life.ideaToGoal(i1.idea.id, { requestId: 'req-conv' });
  const convRe = await ctx.life.ideaToGoal(i1.idea.id, { requestId: 'req-conv' });
  assert.equal(convRe.deduplicated, true);
  assert.equal(convRe.goal.id, conv.goal.id);
  const i2 = await ctx.life.createIdea({ title: '想法三', description: '描述三' });
  await assert.rejects(() => ctx.life.ideaToGoal(i2.idea.id, { requestId: 'req-conv' }), conflict());
  await assert.rejects(() => ctx.life.ideaToGoal(i2.idea.id, { requestId: 'req-conv', title: '不同标题' }), conflict());

  // S12 anchor cursor: dynamic prepend must not shift the next page into duplicates.
  const ga = await ctx.life.createGoal({ title: '分页目标 A', description: 'a' });
  const gb = await ctx.life.createGoal({ title: '分页目标 B', description: 'b' });
  const gc = await ctx.life.createGoal({ title: '分页目标 C', description: 'c' });
  const p1 = await ctx.life.listGoals({ limit: 1 });
  assert.equal(p1.items.length, 1);
  assert.match(p1.pageVersion ?? '', /^[0-9a-f]{12}$/);
  const firstId = p1.items[0].id;
  assert.equal(firstId, gc.goal.id);
  const gd = await ctx.life.createGoal({ title: '最新插入目标 D', description: 'd' });
  const p2 = await ctx.life.listGoals({ cursor: p1.nextCursor, limit: 2 });
  assert.equal(p2.items.some((x) => x.id === firstId), false, 'prepend does not duplicate the first page item');
  assert.deepEqual(p2.items.map((x) => x.id), [gb.goal.id, ga.goal.id]);
  assert.notEqual(gd.goal.id, p2.items[0].id);
  // A deleted boundary must not fall back to the old offset: A/B remain visible.
  await ctx.store.mutate(d => { d.goals = d.goals.filter(g => g.id !== firstId); });
  const afterDelete = await ctx.life.listGoals({ cursor: p1.nextCursor, limit: 2 });
  assert.deepEqual(afterDelete.items.map(x => x.id), [gb.goal.id, ga.goal.id]);
  // Old legacy offset cursor still decodes.
  const legacy = Buffer.from('o:1', 'utf8').toString('base64url');
  const pLegacy = await ctx.life.listGoals({ cursor: legacy, limit: 2 });
  assert.equal(pLegacy.items.length, 2);
});

test('reconcile unknown admission: submitting goal link is attached to the existing native task by request key, never re-dispatched', async (t) => {
  const script = [{ action: 'step', objective: '查证官方发布来源', criteria: '给出官方链接', requiredCapabilities: ['work', 'search', 'web-read'], checks: [{ type: 'summary-citations', min: 1 }], reason: '查证' }];
  const ctx = await setup({ script, autoComplete: false, goal: { title: '未知受理对账测试', description: 'simulate ack-lost admission' } });
  t.after(() => ctx.cleanup());
  const tick = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick.goalAction, 'step');
  const taskId = ctx.adapter.creates[0].taskId;
  const requestId = ctx.adapter.creates[0].nativeRequestId;
  assert.ok(requestId);
  // Simulate crash between native admission and local ack persistence, then restart recovery.
  await ctx.store.mutate((d) => {
    const g = d.goals.find((x) => x.id === ctx.goalId);
    const st = g.autonomy.steps[0];
    st.status = 'dispatched'; st.taskId = null; st.workLinkId = null;
    const link = d.workLinks.find((l) => l.goalStepId === st.id);
    link.taskId = null; link.status = 'submitting';
  });
  const rec = await ctx.life.reconcileGoalAutonomySteps({ nowMs: ctx.nowRef.t + 1000 });
  assert.equal(rec.attached, 1);
  assert.equal(ctx.adapter.creates.length, 1, 'unknown admission reconciliation never creates a second native task');
  let doc = await ctx.store.read();
  assert.equal(doc.goals[0].autonomy.steps[0].taskId, taskId);
  assert.ok(['dispatched', 'running'].includes(doc.goals[0].autonomy.steps[0].status));
  assert.equal(doc.workLinks.find((l) => l.goalStepId === doc.goals[0].autonomy.steps[0].id).taskId, taskId);
  finishTask(ctx.adapter, taskId, { summary: '官方来源：https://example.org/release', revision: 3 });
  const synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId });
  assert.equal(synced.goal.autonomy.steps[0].verification.verified, true);
  assert.equal(ctx.adapter.creates.length, 1);
});

test('B30 legacy truncated 50-step history cannot admit 51, even after resume; untruncated 25th preserved',async(t)=>{
  const plan={action:'step',objective:'Verify additional fixture report',criteria:'Check true report source',requiredCapabilities:['work','search','web-read'],checks:[{type:'summary-citations',min:1}],reason:'next test step'};
  const ctx=await setup({script:[plan,plan],limits:{maxSteps:50,maxReplans:10}});t.after(()=>ctx.cleanup());
  const history=(from,to)=>Array.from({length:to-from+1},(_,i)=>({id:'step-'+String(from+i).padStart(4,'0'),status:'superseded'}));
  // Before fix .slice(-24) made retained length the budget counter.
  await ctx.store.mutate(d=>{const a=d.goals[0].autonomy;a.steps=history(1,24);a.stepSeq=24;a.stepsConsumed=24;});
  const a=await ctx.tickAt(ctx.nowRef.t);
  assert.equal(a.goal.autonomy.steps.length,25);assert.equal(a.goal.autonomy.stepsConsumed,25);
  assert.equal(a.goal.autonomy.steps.at(-1).id,'step-0025');
  // Represent actual old truncated shape after 50 lifetime admissions.
  await ctx.store.mutate(d=>{const a=d.goals[0].autonomy;a.steps=history(27,50);a.stepSeq=50;delete a.stepsConsumed;a.state='idle';a.nextEvaluateAt=isoAt(ctx.nowRef.t);});
  await ctx.life.updateGoalAutonomy(ctx.goalId,{action:'pause'});
  await ctx.life.updateGoalAutonomy(ctx.goalId,{action:'resume'});
  const b=await ctx.nextTick();assert.equal(b.goalAction,'needs_owner');
  assert.equal(b.goal.autonomy.stepsConsumed,50);assert.equal(b.goal.autonomy.stepSeq,50);
  assert.equal(b.goal.autonomy.blockedReason,'step-budget-reached');assert.equal(ctx.adapter.creates.length,1);
  const reopened=createZyStore({filePath:join(ctx.dir,'state.json')});
  assert.equal((await reopened.read()).goals[0].autonomy.stepSeq,50);
  assert.equal(ctx.plan.calls.at(-1).payload.budget.stepsRemaining,0);
});

test('B30 whole goal verifies all owner fields, rejects changed checked file and pauses/revokes while verifier runs',async(t)=>{
  const step={action:'step',objective:'Write fixture file',criteria:'Check literal proof',requiredCapabilities:['work','files'],checks:[{type:'file-contains',path:'proof.txt',values:['A-proof']}],reason:'fixture'};
  const done={action:'done',reason:'planner proposed complete'};
  for(const variant of ['omit','unknown','changed','revoked']){
    let ctx,entered,release; const started=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
    const verifier=async args=>{
      const good=wholeAcceptanceFixture(args);
      if(variant==='omit')good.verdict.items=good.verdict.items.filter(i=>i.field==='title');
      if(variant==='unknown'){good.verdict.verdict='unknown';good.verdict.items.at(-1).verdict='unknown';}
      if(variant==='changed')ctx.writeFile('proof.txt','wrong artifact');
      if(variant==='revoked'){entered();await hold;}
      return good;
    };
    ctx=await setup({script:[step,done],goal:{title:'Produce A and B',description:'B also explicitly required'},verifier});
    t.after(()=>ctx.cleanup());
    await ctx.tickAt(ctx.nowRef.t);
    ctx.writeFile('proof.txt','A-proof');
    const task=ctx.adapter.creates[0].taskId;finishTask(ctx.adapter,task,{summary:'A-proof in file, no B yet',revision:2});
    await ctx.life.syncWorkOutcome({goalId:ctx.goalId,taskId:task});
    const pending=await ctx.nextTick();assert.equal(pending.goal.phase,'active');assert.ok(pending.goal.autonomy.completionPending);
    const pendingVerification=ctx.nextTick();
    if(variant==='revoked'){
      await started;
      assert.equal((await ctx.life.tick({nowMs:ctx.nowRef.t})).reason,'in-flight');
      assert.equal((await ctx.life.reconcileRuns()).reconciled,false);
      await ctx.life.updateGoalAutonomy(ctx.goalId,{action:'revoke'});release();
    }
    await pendingVerification;
    const final=(await ctx.store.read()).goals[0];
    assert.equal(final.phase,'active',variant);
    assert.equal(final.autonomy.wholeGoalAcceptance,null);
    assert.equal(final.autonomy.blockedReason,{'omit':'overall-requirements-not-covered','unknown':'overall-requirements-unmet','changed':'deliverable-evidence-changed','revoked':'owner-revoked'}[variant]);
  }
});

test('B30 one-unit shared daily quota resumes a pending semantic step on next owner window, without repeating Work',async(t)=>{
  const ctx=await setup({script:[{action:'step',objective:'Read published fixture result',criteria:'Return exact publication summary',requiredCapabilities:['work','search','web-read'],reason:'fixture'}],
   schedulePatch:{timeWindow:{startHour:8,endHour:23},budget:{maxRunsPerDay:20,maxModelUnitsPerDay:1,maxItemsPerRun:5}}});
  t.after(()=>ctx.cleanup());
  await ctx.tickAt(ctx.nowRef.t);const task=ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter,task,{summary:'Actual published fixture summary',revision:2});
  await ctx.life.syncWorkOutcome({goalId:ctx.goalId,taskId:task});
  let g=(await ctx.store.read()).goals[0];
  assert.equal(g.autonomy.steps[0].deliverableVerification.status,'pending');
  assert.equal(ctx.verifierCalls.length,0);
  assert.equal(g.autonomy.nextEvaluateAt,'2026-12-29T00:00:00.000Z');
  await ctx.tickAt(Date.parse('2026-12-29T08:01:00+08:00'));
  g=(await ctx.store.read()).goals[0];
  assert.equal(g.autonomy.steps[0].verification.verified,true);
  assert.equal(ctx.verifierCalls.length,1);assert.equal(ctx.adapter.creates.length,1);
  assert.equal((await ctx.store.read()).schedule.runsToday.modelUnits,1);
});

test('B30 late native admission after explicit goal revocation stays revoked and requests real cancellation',async t=>{
 const adapter=makeAdapter(),nativeCreate=adapter.createWork.bind(adapter);
 let entered,release;const started=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
 adapter.createWork=async args=>{entered();await hold;return nativeCreate(args);};
 const ctx=await setup({adapter,script:[{action:'step',objective:'Prepare isolated file',criteria:'Check fixture source',requiredCapabilities:['work','search','web-read'],checks:[{type:'summary-citations',min:1}],reason:'fixture'}]});
 t.after(()=>ctx.cleanup());
 const running=ctx.tickAt(ctx.nowRef.t);await started;
 await ctx.life.updateGoalAutonomy(ctx.goalId,{action:'revoke'});release();await running;
 const g=(await ctx.store.read()).goals[0],s=g.autonomy.steps[0];
 assert.equal(g.autonomy.state,'revoked');assert.equal(s.status,'policy_revoked');assert.equal(s.cancelResult.cancelled,true);
 assert.deepEqual(adapter.cancels,[s.taskId]);assert.equal(g.phase,'active');
});

test('native goal queue retains exact owner disposition and never dispatches an effect awaiting the owner',async t=>{
 const variants=[['直接付款','owner-performs'],['提交订单','owner-performs'],['发起退款','owner-performs'],
   ['发布这条帖子','preview-before-confirmation'],['发送给外部邮箱','preview-before-confirmation'],
   ['删除合成记录','impact-before-confirmation'],['更改网络设置','impact-before-confirmation'],['修改账号设置','impact-before-confirmation'],
   ['处理人机验证','owner-handoff']];
 for(const [objective,mode] of variants) await t.test(mode+': '+objective,async u=>{
   const c=await setup({script:[{action:'step',objective,criteria:'等待主人处理并回执',requiredCapabilities:['work'],needsOwnerApproval:true}]});
   u.after(c.cleanup);
   await c.nextTick();
   const state=(await c.store.read()).goals.find(g=>g.id===c.goalId).autonomy;
   assert.equal(state.state,'needs_owner');
   assert.equal(c.adapter.creates.length,0);
   const step=state.steps.at(-1);assert.ok(step);
   assert.equal(step.ownerHandling.mode,mode);assert.equal(step.authorizedScope.requiredOwnerAction,mode);
   assert.equal(step.status,'blocked');assert.equal(step.nativeRequestId,null);assert.equal(step.taskId,null);
   assert.equal(state.nextEvaluateAt,null);
 });
 const c=await setup({script:[{action:'step',objective:'查询官方退款政策',criteria:'列出公开链接和摘要',requiredCapabilities:['work','search'],needsOwnerApproval:false}]});
 t.after(c.cleanup);await c.nextTick();assert.equal(c.adapter.creates.length,1,'read-only policy lookup is ordinary');
});
