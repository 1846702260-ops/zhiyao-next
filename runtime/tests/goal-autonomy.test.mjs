// Goal autonomy end-to-end backend tests (synthetic adapter = real protocol shape; no paid calls).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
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

async function setup({ script, adapter = makeAdapter(), inspector = freeInspector, autoComplete = true, goal = {}, chat = CHAT, schedulePatch = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'zy-goal-auto-'));
  const store = createZyStore({ filePath: join(dir, 'state.json') });
  const nowRef = { t: T0 };
  const plan = makePlan(script);
  const life = createZyLife({
    store, now: () => nowRef.t, workAdapter: adapter, modelInspector: inspector, goalPlanner: plan.planner,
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
  const enabled = await life.updateGoalAutonomy(goalId, { action: 'enable', autoComplete });
  await store.mutate((d) => { d.schedule.nextRunAt = isoAt(nowRef.t - 1000); });
  return {
    dir, store, nowRef, life, adapter, plan, goalId, enabled: enabled.goal, chat,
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
    { action: 'step', objective: '查证项目 A 的官方文档与最新版本说明', criteria: '给出官方链接与版本号', requiredCapabilities: ['work', 'search', 'web-read'], reason: '先取得一手资料', acceptance: '完成对照结论并交付可核验报告' },
    { action: 'step', objective: '查证项目 B 的官方文档与性能数据', criteria: '给出官方链接与性能数据', requiredCapabilities: ['work', 'search', 'web-read'], reason: '补齐第二方案资料' },
    { action: 'step', objective: '撰写并保存两项对照报告文件', criteria: '工作区报告文件存在且包含两项结论', requiredCapabilities: ['work', 'files'], reason: '交付可核对报告' },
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
  assert.equal(goal.autonomy.steps[0].verification.source, 'native-adapter');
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
  const sync3 = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task3 });
  assert.equal(sync3.goal.phase, 'active', 'a verified step returns to planning; the goal is never self-completed before the planner signs off');
  assert.equal(sync3.goal.autonomy.state, 'idle');
  doc = await ctx.store.read(); goal = doc.goals[0];
  assert.equal(goal.evidence.length, 3);
  assert.deepEqual(goal.evidence.map((e) => e.provenance.taskId), [task1, task2, task3]);
  assert.deepEqual(goal.evidence.map((e) => e.provenance.verifiedBy), ['native-adapter', 'native-adapter', 'native-adapter']);
  assert.deepEqual(goal.autonomy.steps.map((s) => s.status), ['completed', 'completed', 'completed']);
  assert.equal(goal.autonomy.steps.every((s) => s.verification.verified === true && s.resultRef.source === 'native-adapter'), true);
  // Fourth evaluation: the planner suggests done; deterministic acceptance + owner autoComplete policy completes the ordinary goal.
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
  // Four goal planner runs, one model unit each; Work task cost is tracked separately (not called free).
  const goalRuns = doc.runs.filter((r) => r.kind === 'goals');
  assert.equal(goalRuns.length, 4);
  assert.equal(goalRuns.every((r) => r.result === 'ok' && r.actualUnits === 1 && r.growthModel.modelUnits === 1), true);
  assert.match(goalRuns[0].growthModel.workCostNote, /Work/);
  assert.equal(doc.schedule.runsToday.modelUnits, 4);
  assert.equal(doc.schedule.runsToday.count, 4);
  // Further ticks never dispatch more work for the completed goal.
  const after = await ctx.nextTick();
  assert.equal(after.ran, false);
  assert.equal(ctx.adapter.creates.length, 3);
  assert.equal(ctx.plan.calls.length, 4);
});

test('important goal never auto-completes: verified evidence waits for owner decision; owner manual completion is distinct', async (t) => {
  const ctx = await setup({
    script: [
      { action: 'step', objective: '核对重要目标的官方要求与截止日期', criteria: '给出官方要求与日期', requiredCapabilities: ['work', 'search', 'web-read'], reason: '查证' },
      { action: 'done', reason: '官方要求与截止日期已查证，但涉及重要决定，请主人确认是否提交' },
    ],
    autoComplete: true,
    goal: { title: '提交年度重要申请', description: '涉及重要决定，需要本人确认', important: true },
  });
  t.after(() => ctx.cleanup());
  const tick1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(tick1.ran, true);
  const taskId = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, taskId, { summary: '官方要求清单与截止日期已查证', revision: 2 });
  const synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId });
  assert.equal(synced.goal.phase, 'active', 'important goal is not auto-completed');
  assert.equal(synced.goal.autonomy.state, 'idle');
  // Planner suggests done with all steps verified, but an important goal always waits for owner confirmation.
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
    { action: 'step', objective: '查阅项目官方发布页当前稳定版本与日期', criteria: '记录版本号与日期', requiredCapabilities: ['work', 'search', 'web-read'], reason: '建立基线' },
    { action: 'wait', reason: '当前无新变化，等待下一次检查', retryAfterMinutes: 720 },
    { action: 'step', objective: '再次核对官方发布页是否出现新版本或公告', criteria: '比较版本号与日期是否变化', requiredCapabilities: ['work', 'search', 'web-read'], reason: '到期复查' },
  ];
  const ctx = await setup({ script, autoComplete: false, goal: { title: '持续跟踪某开源项目的公开发布变化', description: '只在有变化时更新结论' } });
  t.after(() => ctx.cleanup());
  // Baseline step.
  const t1 = await ctx.tickAt(ctx.nowRef.t);
  assert.equal(t1.ran, true);
  const task1 = ctx.adapter.creates[0].taskId;
  finishTask(ctx.adapter, task1, { summary: '基线：当前稳定版 1.0，发布日期 2026-12-20', revision: 2 });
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
  finishTask(ctx.adapter, task2, { summary: '发现新版本 1.1（2026-12-29 发布），存在公开变更', revision: 3 });
  const synced = await ctx.life.syncWorkOutcome({ goalId: ctx.goalId, taskId: task2 });
  assert.equal(synced.goal.evidence.length, baselineEvidenceCount + 1, 'new evidence appended only from actual native result');
  assert.equal(synced.goal.evidence.at(-1).provenance.nativeRevision, 3);
  assert.equal(synced.goal.phase, 'active', 'autoComplete policy not granted: tracking does not self-complete');
});

test('vague/blocked goal: dynamic replan after a failed step, wait for owner input, no fake completion; goal edit pauses policy; revoke cancels native work', async (t) => {
  const script = [
    { action: 'step', objective: '直接读取本机旧照片目录并整理文件清单', criteria: '列出照片文件数量与目录', requiredCapabilities: ['work', 'files'], reason: '尝试自动化整理' },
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
