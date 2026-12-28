// Independent unit tests for the pure goal autonomy engine module.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyGoalAutonomy, normalizeGoalAutonomy, buildGoalPlannerPayload, parseGoalPlannerOutput,
  validateGoalDecision, assessNativeStepOutcome, assessGoalAcceptance, selectGoalForAutonomy,
  nextAutonomyEvaluateAt, goalAutonomyDue, createGoalPlanner, GOAL_PLANNER_SYSTEM,
} from '../bridge/dsh-go-bridge/lib/zy-life/goal-engine.js';

test('decision parsing/validation: strict JSON extraction and bounded step/replan/wait/blocked/done rules', () => {
  assert.equal(parseGoalPlannerOutput('').ok, false);
  assert.equal(parseGoalPlannerOutput('not json').ok, false);
  const fenced = parseGoalPlannerOutput('```json\n{"action":"wait","reason":"无新信息"}\n```');
  assert.equal(fenced.ok, true);
  assert.equal(fenced.decision.action, 'wait');

  // step: fills work capability, bounds text, preserves verifiable criteria.
  const step = validateGoalDecision({
    action: 'step', objective: '  查证某项目 2026 版本发布的官方说明  ', criteria: '给出官方链接与版本日期',
    requiredCapabilities: ['search', 'web-read'], reason: '需要先取得一手资料', acceptance: '有官方链接、版本号与日期',
  }, { allowedCapabilities: ['work', 'search', 'web-read', 'files', 'browser'], allowedTargets: [], pendingSteps: [] });
  assert.equal(step.ok, true);
  assert.equal(step.decision.action, 'step');
  assert.deepEqual(step.decision.requiredCapabilities, ['work', 'search', 'web-read']);
  assert.equal(step.decision.objective, '查证某项目 2026 版本发布的官方说明');
  assert.equal(step.decision.acceptance, '有官方链接、版本号与日期');

  // Active step blocks any new step/replan proposal (one bounded action at a time).
  const busy = validateGoalDecision({ action: 'step', objective: '另一个行动', criteria: '标准' },
    { activeStep: { id: 'step-0001' }, allowedCapabilities: ['work'] });
  assert.equal(busy.ok, false);
  assert.equal(busy.reason, 'active-step-not-finished');

  // Unknown/unavailable capability is rejected.
  assert.equal(validateGoalDecision({ action: 'step', objective: '读写记忆', criteria: '读取结果', requiredCapabilities: ['memory'] },
    { allowedCapabilities: ['work'] }).reason, 'capability-unavailable:memory');
  assert.equal(validateGoalDecision({ action: 'step', objective: '用系统权限执行任务', criteria: '校验执行结果', requiredCapabilities: ['shell'] },
    { allowedCapabilities: ['work'] }).reason, 'capability-unavailable:shell');

  // Browser targets: only owner-allowed targets; no invented URL; missing target rejected.
  assert.equal(validateGoalDecision({ action: 'step', objective: '打开页面', criteria: '核对页面', requiredCapabilities: ['browser'] },
    { allowedCapabilities: ['work', 'browser'], allowedTargets: [] }).reason, 'browser-target-required');
  assert.equal(validateGoalDecision({ action: 'step', objective: '打开页面', criteria: '核对页面', requiredCapabilities: ['browser'], targetUrls: ['https://evil.example.net/x'] },
    { allowedCapabilities: ['work', 'browser'], allowedTargets: ['https://example.org/a'] }).reason, 'target-url-not-authorized');
  const browserOk = validateGoalDecision({ action: 'step', objective: '打开页面核对结果', criteria: '页面实际结果', requiredCapabilities: ['browser'], targetUrls: ['https://example.org/a', 'example.com'] },
    { allowedCapabilities: ['work', 'browser'], allowedTargets: ['https://example.org/a'] });
  assert.equal(browserOk.ok, true);
  assert.deepEqual(browserOk.decision.targetUrls, ['https://example.org/a']);
  // Non-browser steps never carry executable target URLs.
  const researchWithUrl = validateGoalDecision({ action: 'step', objective: '对照官方说明', criteria: '给出对照结论', requiredCapabilities: ['search'], targetUrls: ['https://example.org/a'] },
    { allowedCapabilities: ['work', 'search'], allowedTargets: ['https://example.org/a'] });
  assert.deepEqual(researchWithUrl.decision.targetUrls, []);

  // Risky actions require explicit owner approval, never silently executable.
  assert.equal(validateGoalDecision({ action: 'step', objective: '把报告发送给外部邮箱', criteria: '收到回复' },
    { allowedCapabilities: ['work'] }).reason, 'owner-approval-required');
  assert.equal(validateGoalDecision({ action: 'step', objective: '购买存储扩容套餐', criteria: '订单成功' },
    { allowedCapabilities: ['work'] }).reason, 'owner-approval-required');
  assert.equal(validateGoalDecision({ action: 'step', objective: '整理报告并发送给主人确认', criteria: '发送完成', needsOwnerApproval: false },
    { allowedCapabilities: ['work'] }).reason, 'owner-approval-required');
  const flagged = validateGoalDecision({ action: 'step', objective: '把报告发送到主人指定渠道', criteria: '发送记录', needsOwnerApproval: true },
    { allowedCapabilities: ['work'] });
  assert.equal(flagged.ok, true);
  assert.equal(flagged.decision.needsOwnerApproval, true);

  // Replan needs a reason and is bounded; wait/blocked/done parse cleanly.
  assert.equal(validateGoalDecision({ action: 'replan', objective: '改查另一来源', criteria: '有官方结论' },
    { allowedCapabilities: ['work'] }).reason, 'replan-reason-required');
  const replan = validateGoalDecision({ action: 'replan', replanReason: '原来源已失效，改查官方文档', objective: '查官方文档并核对版本', criteria: '官方链接与日期' },
    { allowedCapabilities: ['work'] });
  assert.equal(replan.ok, true);
  assert.equal(replan.decision.replanReason, '原来源已失效，改查官方文档');
  assert.equal(validateGoalDecision({ action: 'replan', replanReason: 'x', objective: 'o', criteria: 'c' }, { replansUsed: 3 }).reason, 'replan-limit-reached');
  const blocked = validateGoalDecision({ action: 'blocked', reason: '缺少账号权限', needsOwner: true }, {});
  assert.equal(blocked.ok, true);
  assert.equal(blocked.decision.needsOwner, true);
  const wait = validateGoalDecision({ action: 'wait', reason: '等待项目发布', retryAfterMinutes: 99999 }, {});
  assert.equal(wait.decision.retryAfterMinutes, 7 * 24 * 60);
  assert.equal(validateGoalDecision({ action: 'wait', reason: 'x', waitUntil: 'not-a-date' }, {}).reason, 'invalid-wait-until');
  assert.equal(validateGoalDecision({ action: 'done', reason: '证据齐全' }, {}).decision.action, 'done');
  assert.equal(validateGoalDecision({ action: 'hack' }, {}).reason, 'invalid-action');
  assert.equal(validateGoalDecision({ action: 'step', objective: 'abc', criteria: 'x' }, {}).reason, 'objective-required');
});

test('trusted native outcome assessment: only completed native result with summary and revision binding verifies a step', () => {
  const step = { id: 'step-0001', taskId: 'task-9', generation: 2, criteria: '官方链接与版本', nativeRequestId: 'req-1' };
  const pending = assessNativeStepOutcome({ step, info: { status: 'running' }, at: '2026-12-28T01:00:00Z' });
  assert.equal(pending.terminal, false);
  const mismatch = assessNativeStepOutcome({ step, info: { taskId: 'other', status: 'completed', summary: 'x', nativeRevision: 5 }, at: 't' });
  assert.equal(mismatch.terminal, false);
  assert.equal(mismatch.reason, 'task-id-mismatch');
  const ok = assessNativeStepOutcome({ step, info: { taskId: 'task-9', status: 'completed', summary: '已查明版本 2.1 并附官方链接', nativeRevision: 12, nativeUpdatedAt: '2026-12-28T01:02:00Z', reviewState: 'delivered' }, at: '2026-12-28T01:03:00Z' });
  assert.equal(ok.terminal, true);
  assert.equal(ok.status, 'completed');
  assert.equal(ok.verification.verified, true);
  assert.equal(ok.verification.source, 'native-adapter');
  assert.equal(ok.verification.taskId, 'task-9');
  assert.equal(ok.verification.stepId, 'step-0001');
  assert.equal(ok.verification.revision, 12);
  assert.equal(ok.resultRef.nativeRevision, 12);
  assert.equal(ok.resultRef.source, 'native-adapter');
  // No summary / no revision binding -> completed but NOT verified (never claims full delivery).
  const noSummary = assessNativeStepOutcome({ step, info: { taskId: 'task-9', status: 'completed', summary: '', nativeRevision: 12 }, at: 't' });
  assert.equal(noSummary.verification.verified, false);
  assert.equal(noSummary.failureReason, 'native-empty-summary');
  const noRev = assessNativeStepOutcome({ step, info: { taskId: 'task-9', status: 'completed', summary: '有结论' }, at: 't' });
  assert.equal(noRev.verification.verified, false);
  assert.equal(noRev.failureReason, 'native-revision-missing');
  const failed = assessNativeStepOutcome({ step, info: { taskId: 'task-9', status: 'failed', summary: '执行失败', nativeRevision: 13 }, at: 't' });
  assert.equal(failed.terminal, true);
  assert.equal(failed.verification.verified, false);
  assert.equal(failed.failureReason, 'native-failed');
  // updatedAt alone is an acceptable revision binding when nativeRevision is absent.
  const byTime = assessNativeStepOutcome({ step, info: { taskId: 'task-9', status: 'completed', summary: '完成', nativeUpdatedAt: '2026-12-28T01:05:00Z' }, at: 't' });
  assert.equal(byTime.verification.verified, true);
  assert.equal(byTime.verification.revisionBound, true);
});

test('goal acceptance: planner done alone cannot complete; requires all verified steps + criteria + owner autoComplete policy + ordinary goal', () => {
  const baseGoal = { id: 'goal-0001', phase: 'active', important: false, requiresOwnerConfirm: false };
  const a = emptyGoalAutonomy();
  a.enabled = true; a.autoComplete = true; a.acceptance = { criteria: ['有官方链接与版本号'], summary: '核对版本发布' };
  a.steps = [{ id: 'step-0001', status: 'completed', criteria: '官方链接与版本', verification: { verified: true, source: 'native-adapter' }, resultRef: { source: 'native-adapter', summary: '官方 2.1 发布，链接…' } }];
  const ok = assessGoalAcceptance({ goal: baseGoal, autonomy: a });
  assert.equal(ok.allStepsVerified, true);
  assert.equal(ok.autoCompleteAllowed, true);
  assert.equal(ok.needsOwner, false);
  // Important / requiresOwnerConfirm never auto-complete: owner decides.
  assert.equal(assessGoalAcceptance({ goal: { ...baseGoal, important: true }, autonomy: a }).autoCompleteAllowed, false);
  assert.equal(assessGoalAcceptance({ goal: { ...baseGoal, important: true }, autonomy: a }).needsOwner, true);
  assert.equal(assessGoalAcceptance({ goal: { ...baseGoal, requiresOwnerConfirm: true }, autonomy: a }).autoCompleteAllowed, false);
  // autoComplete not granted by owner -> waiting for owner, not completed.
  const noAuto = { ...a, autoComplete: false };
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: noAuto }).autoCompleteAllowed, false);
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: noAuto }).needsOwner, true);
  // Missing acceptance criteria blocks auto completion.
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: { ...a, acceptance: { criteria: [] } } }).autoCompleteAllowed, false);
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: { ...a, acceptance: { criteria: [] } } }).reason, 'acceptance-criteria-missing');
  // Pending / failed / unverified steps block.
  a.steps.push({ id: 'step-0002', status: 'running' });
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: a }).allStepsVerified, false);
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: a }).reason, 'steps-pending');
  const failedA = { ...a, steps: [{ id: 'step-0001', status: 'failed', verification: { verified: false, source: 'native-adapter' } }] };
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: failedA }).reason, 'steps-failed');
  const unverified = { ...a, steps: [{ id: 'step-0001', status: 'completed', verification: { verified: false }, resultRef: { source: 'native-adapter', summary: 'x' } }] };
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: unverified }).reason, 'verification-incomplete');
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: { ...a, steps: [] } }).reason, 'no-steps');
  // Already completed goal never re-completes.
  assert.equal(assessGoalAcceptance({ goal: { ...baseGoal, phase: 'completed' }, autonomy: a }).autoCompleteAllowed, false);
});

test('scheduler selection: old goals ignored, due/paused/active-step respected, round-robin fairness + next time', () => {
  const now = Date.parse('2026-12-28T10:00:00Z');
  const mk = (id, over = {}) => ({
    id, phase: 'active', title: id, updatedAt: '2026-12-27T00:00:00Z',
    autonomy: { ...emptyGoalAutonomy(), enabled: true, state: 'idle', nextEvaluateAt: new Date(now - 1000).toISOString(), lastEvaluatedAt: '2026-12-27T00:00:00Z', ...over },
  });
  const oldGoal = { id: 'goal-old', phase: 'active', title: 'old', updatedAt: '2026-12-27T00:00:00Z' };
  assert.equal(normalizeGoalAutonomy(oldGoal), null);
  assert.equal(goalAutonomyDue(oldGoal, now), false);
  const pausedGoal = mk('goal-paused', { state: 'paused' });
  assert.equal(goalAutonomyDue(pausedGoal, now), false);
  const activeStepGoal = mk('goal-busy', { steps: [{ id: 'step-0001', status: 'running' }] });
  assert.equal(goalAutonomyDue(activeStepGoal, now), false);
  const future = mk('goal-future', { nextEvaluateAt: new Date(now + 60e3).toISOString() });
  assert.equal(goalAutonomyDue(future, now), false);
  const needsOwner = mk('goal-owner', { state: 'needs_owner' });
  assert.equal(goalAutonomyDue(needsOwner, now), false);
  assert.equal(goalAutonomyDue(mk('goal-disabled', { enabled: false }), now), false);
  assert.equal(goalAutonomyDue({ ...mk('goal-paused-phase'), phase: 'paused' }, now), false);
  assert.equal(goalAutonomyDue({ ...mk('goal-completed-phase'), phase: 'completed' }, now), false);
  assert.equal(goalAutonomyDue(mk('goal-blocked-owner', { state: 'blocked', blockedReason: 'waiting-owner' }), now), false);
  assert.equal(goalAutonomyDue(mk('goal-blocked-temp', { state: 'blocked', blockedReason: 'temp' }), now), true);

  const g1 = mk('goal-a', { lastEvaluatedAt: '2026-12-27T01:00:00Z' });
  const g2 = mk('goal-b', { lastEvaluatedAt: '2026-12-27T05:00:00Z' });
  const g3 = mk('goal-c', { lastEvaluatedAt: '2026-12-27T03:00:00Z' });
  const goals = [oldGoal, pausedGoal, activeStepGoal, future, g1, g2, g3];
  // Least recently evaluated first; after selecting g2 (lastGoalId), next fair choice is g1.
  assert.equal(selectGoalForAutonomy({ goals, nowMs: now }).id, 'goal-a');
  assert.equal(selectGoalForAutonomy({ goals, nowMs: now, lastGoalId: 'goal-a' }).id, 'goal-c');
  assert.equal(selectGoalForAutonomy({ goals, nowMs: now, lastGoalId: 'goal-c' }).id, 'goal-b');
  assert.equal(selectGoalForAutonomy({ goals: [oldGoal, pausedGoal, future], nowMs: now }), null);
  // nextAutonomyEvaluateAt reports the nearest due/pending evaluation for active enabled goals.
  assert.equal(nextAutonomyEvaluateAt([oldGoal, g1]), now - 1000);
  const futureOnly = [mk('goal-1', { nextEvaluateAt: new Date(now + 5000).toISOString() }), mk('goal-2', { nextEvaluateAt: new Date(now + 2000).toISOString() })];
  assert.equal(nextAutonomyEvaluateAt(futureOnly), now + 2000);
  assert.equal(nextAutonomyEvaluateAt([oldGoal]), null);
});

test('planner adapter: uses only passed model selection, tracks usage, parses decision, never host default', async () => {
  const payload = buildGoalPlannerPayload({
    goal: { id: 'goal-1', title: '跟进项目发布', description: '持续跟踪公开变化', category: 'work', stage: 'planned', nextStep: '' },
    autonomy: { ...emptyGoalAutonomy(), enabled: true, state: 'idle', acceptance: { criteria: ['记录变化'], summary: null }, steps: [] },
    evidence: [{ id: 'ev-1', kind: 'owner', text: '关注版本发布', provenance: null }],
    capabilities: ['work', 'search', 'web-read'], allowedTargets: [], budget: { remainingModelUnits: 5 },
  });
  assert.equal(payload.protocol, 'zy-goal-autonomy/1');
  assert.equal(payload.evidence.length, 1);
  assert.equal(payload.allowedTargets.length, 0);
  assert.match(GOAL_PLANNER_SYSTEM, /一次只提出一个可验证的行动/);
  const calls = [];
  const planner = createGoalPlanner({
    webCtx: null,
    callModel: async ({ selection, system, input, state }) => {
      calls.push({ selection, system, input });
      state.calls += 1; state.totalTokens += 42;
      return JSON.stringify({ action: 'wait', reason: '暂无新信息，等待下一次公开更新', retryAfterMinutes: 720 });
    },
  });
  await assert.rejects(() => planner.plan({ selection: null, payload }), (e) => e.code === 'goal-model-not-configured');
  const out = await planner.plan({ selection: { provider: 'p', model: 'm', reasoningEffort: 'low' }, payload });
  assert.equal(out.ok, true);
  assert.equal(out.decision.action, 'wait');
  assert.equal(out.usage.calls, 1);
  assert.equal(out.usage.totalTokens, 42);
  assert.deepEqual(out.usage.provider, 'p');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].selection.model, 'm');
  assert.equal(calls[0].input.protocol, 'zy-goal-autonomy/1');
  // Bad JSON output is surfaced as an explicit parse failure (service treats as planner failure, no fake plan).
  const bad = createGoalPlanner({ webCtx: null, callModel: async ({ state }) => { state.calls += 1; return 'not json'; } });
  const badOut = await bad.plan({ selection: { provider: 'p', model: 'm' }, payload });
  assert.equal(badOut.ok, false);
  assert.equal(badOut.error, 'invalid-json');
});
