// Independent unit tests for the pure goal autonomy engine module.
import test from 'node:test';
import {buildGoalAcceptancePayload,validateGoalAcceptanceOutput} from '../bridge/dsh-go-bridge/lib/zy-life/goal-acceptance.js';
import assert from 'node:assert/strict';
import {
  emptyGoalAutonomy, normalizeGoalAutonomy, buildGoalPlannerPayload, parseGoalPlannerOutput,
  validateGoalDecision, assessNativeStepOutcome, assessGoalAcceptance, selectGoalForAutonomy,
  nextAutonomyEvaluateAt, goalAutonomyDue, createGoalPlanner, GOAL_PLANNER_SYSTEM,
  evaluateMechanicalChecks, validateStepVerificationOutput, parseGoalChecks,
} from '../bridge/dsh-go-bridge/lib/zy-life/goal-engine.js';
import {
  createGoalPolicyAdapter, goalRiskHints, goalRequiresOwnerApproval, goalTargetAllowed, normalizeGoalLimits,
} from '../bridge/dsh-go-bridge/lib/zy-life/goal-policy.js';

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
  assert.equal(validateGoalDecision({ action: 'replan', replanReason: 'x', objective: 'o', criteria: 'c' }, { replansUsed: 3 }).reason, 'replan-budget-reached');
  // Owner-configurable budgets: raised limits allow more; exhausted steps wait for owner.
  const raised = validateGoalDecision({ action: 'replan', replanReason: '原来源已失效，改查官方文档', objective: '查官方文档并核对版本', criteria: '官方链接与日期' }, { replansUsed: 3, maxReplans: 5 });
  assert.equal(raised.ok, true);
  assert.equal(validateGoalDecision({ action: 'step', objective: '再查一步', criteria: '有结论' }, { pendingSteps: [1, 2], maxSteps: 2 }).reason, 'step-budget-reached');
  // Read-only keyword queries are NOT blocked; they only carry risk hints.
  const accountQuery = validateGoalDecision({ action: 'step', objective: '查询公开账号状态与登录说明', criteria: '给出页面显示的状态' }, { allowedCapabilities: ['work', 'browser'], allowedTargets: ['https://example.org/*'], targetUrls: [] });
  assert.equal(accountQuery.ok, true);
  assert.deepEqual(accountQuery.decision.riskHints.sort(), ['auth']);
  assert.equal(validateGoalDecision({ action: 'step', objective: '登录账号并上传报告到云端', criteria: '上传记录' }, { allowedCapabilities: ['work'] }).ok, true, 'keywords alone do not hard-block; side-effect verbs do');
  // Wildcard site-prefix authorization for browser pages (no exact URL needed for every page).
  const wild = validateGoalDecision({ action: 'step', objective: '打开站点页面核对说明', criteria: '核对页面结果', requiredCapabilities: ['browser'], targetUrls: ['https://example.org/docs/a'] },
    { allowedCapabilities: ['work', 'browser'], allowedTargets: ['https://example.org/*'] });
  assert.equal(wild.ok, true);
  assert.deepEqual(wild.decision.targetUrls, ['https://example.org/docs/a']);
  assert.equal(validateGoalDecision({ action: 'step', objective: '打开站点页面核对说明', criteria: '核对页面结果', requiredCapabilities: ['browser'], targetUrls: ['https://example.org.evil.net/docs/a'] },
    { allowedCapabilities: ['work', 'browser'], allowedTargets: ['https://example.org/*'] }).reason, 'target-url-not-authorized');
  // Mechanical deliverable checks are required for file steps and validated structurally.
  assert.equal(validateGoalDecision({ action: 'step', objective: '写入报告文件', criteria: '文件可读', requiredCapabilities: ['files'] },
    { allowedCapabilities: ['work', 'files'] }).reason, 'deliverable-checks-required');
  assert.equal(validateGoalDecision({ action: 'step', objective: '写入报告文件', criteria: '文件可读', requiredCapabilities: ['files'], checks: [{ type: 'file-exists', path: '../secret' }] },
    { allowedCapabilities: ['work', 'files'] }).reason, 'invalid-check-path');
  assert.equal(validateGoalDecision({ action: 'step', objective: '写入报告文件', criteria: '文件可读', requiredCapabilities: ['files'], checks: [{ type: 'file-contains', path: 'report/a.md', values: ['结论'] }] },
    { allowedCapabilities: ['work', 'files'] }).ok, true);
  assert.equal(validateGoalDecision({ action: 'step', objective: '核对公开资料', criteria: '有可靠来源', requiredCapabilities: ['search'], checks: [{ type: 'file-exists', path: 'a.md' }] },
    { allowedCapabilities: ['work', 'search'] }).reason, 'check-capability-mismatch');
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
  const baseGoal = { id:'goal-0001',title:'核对版本发布',description:'给出官方版本与链接',phase:'active',important:false,requiresOwnerConfirm:false };
  const a = emptyGoalAutonomy();
  a.enabled = true; a.autoComplete = true; a.acceptance = { criteria: ['有官方链接与版本号'], summary: '核对版本发布' };
  a.steps = [{ id: 'step-0001', status: 'completed', criteria: '官方链接与版本', verification: { verified: true, source: 'native-adapter', nativeVerified: true, deliverableStatus: 'passed' }, resultRef: { source: 'native-adapter', summary: '官方 2.1 发布，链接…' } }];
  const withoutProof=assessGoalAcceptance({goal:baseGoal,autonomy:a});
  assert.equal(withoutProof.allStepsVerified,true);
  assert.equal(withoutProof.autoCompleteAllowed,false);
  assert.equal(withoutProof.reason,'overall-acceptance-unverified');
  const withProof=(g,state)=>{
    const evidence={stepId:'step-0001',taskId:'task-1',nativeRevision:2,evidenceId:'native-1',evidence:'官方 2.1 发布，链接…'};
    const payload=buildGoalAcceptancePayload(g,state,[evidence]);
    const output={verdict:'pass',items:payload.requirements.map(r=>({field:r.field,sourceQuote:r.text,verdict:'pass',references:[{...evidence,evidenceQuote:'官方 2.1 发布'}]}))};
    return {...state,wholeGoalAcceptance:validateGoalAcceptanceOutput(output,payload).proof};
  };
  a.wholeGoalAcceptance=withProof(baseGoal,a).wholeGoalAcceptance;
  const ok = assessGoalAcceptance({ goal: baseGoal, autonomy: a });
  assert.equal(ok.allStepsVerified, true);
  assert.equal(ok.autoCompleteAllowed, true);
  assert.equal(ok.needsOwner, false);
  // Important / requiresOwnerConfirm never auto-complete: owner decides.
  assert.equal(assessGoalAcceptance({ goal: { ...baseGoal, important: true }, autonomy: a }).autoCompleteAllowed, false);
  const important={...baseGoal,important:true};
  assert.equal(assessGoalAcceptance({goal:important,autonomy:withProof(important,a)}).needsOwner,true);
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
  const nativeOnly = { ...a, steps: [{ id: 'step-0001', status: 'completed', verification: { verified: false, nativeVerified: true, deliverableStatus: 'failed' }, resultRef: { source: 'native-adapter', summary: 'x' } }] };
  assert.equal(assessGoalAcceptance({ goal: baseGoal, autonomy: nativeOnly }).allStepsVerified, false, 'native completion alone without deliverable pass cannot complete');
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


test('deliverable checks: mechanical readonly evidence detects missing/empty/wrong files and passes real correct artifacts', () => {
  const checks = [
    { type: 'file-exists', path: 'report/a.md', minBytes: 10 },
    { type: 'file-contains', path: 'report/a.md', values: ['结论一', '结论二'] },
    { type: 'summary-citations', min: 2 },
  ];
  const summary = '见 https://a.example.org/1 与 https://b.example.org/2';
  const good = evaluateMechanicalChecks({ checks, summary, files: { 'report/a.md': { exists: true, bytes: 24, content: '# 报告\n结论一：A\n结论二：B' } } });
  assert.equal(good.status, 'passed');
  assert.equal(good.checks.every((c) => c.ok === true), true);
  // Missing file / empty file / wrong content / insufficient citations all fail.
  assert.equal(evaluateMechanicalChecks({ checks, summary, files: {} }).status, 'failed');
  assert.equal(evaluateMechanicalChecks({ checks, summary, files: {} }).reason, 'file-missing');
  const empty = evaluateMechanicalChecks({ checks: [{ type: 'file-exists', path: 'report/a.md' }], summary, files: { 'report/a.md': { exists: true, bytes: 0, content: '' } } });
  assert.equal(empty.status, 'failed');
  assert.equal(empty.reason, 'file-empty');
  const wrong = evaluateMechanicalChecks({ checks, summary, files: { 'report/a.md': { exists: true, bytes: 20, content: '完全无关的内容' } } });
  assert.equal(wrong.status, 'failed');
  assert.equal(wrong.reason, 'file-content-missing');
  const fewCitations = evaluateMechanicalChecks({ checks, summary: '只有 https://a.example.org/1', files: { 'report/a.md': { exists: true, bytes: 24, content: '# 报告\n结论一：A\n结论二：B' } } });
  assert.equal(fewCitations.status, 'failed');
  assert.equal(fewCitations.reason, 'summary-citations-insufficient');
  // JSON structure check + forged checks rejected by parser.
  const jsonOk = evaluateMechanicalChecks({ checks: [{ type: 'file-json', path: 'out.json', keys: ['version', 'items'] }], summary: '', files: { 'out.json': { exists: true, content: '{"version":2,"items":[]}' } } });
  assert.equal(jsonOk.status, 'passed');
  assert.equal(parseGoalChecks([{ type: 'file-exists', path: '/etc/passwd' }], { requiredCapabilities: ['files'] }).reason, 'invalid-check-path');
  assert.equal(parseGoalChecks([{ type: 'summary-citations', min: 99 }]).reason, 'invalid-check');
});

test('semantic verifier verdict validation: pass requires per-item pass and a real quote from raw evidence', () => {
  const raw = '项目 A 官方 2.1 发布说明：https://a.example.org/release，发布日期 2026-12-20';
  const grounded = validateStepVerificationOutput({
    parsed: { verdict: 'pass', reason: '官方来源与日期齐全', items: [{ criterion: '官方链接与版本号', verdict: 'pass', evidenceQuote: '官方 2.1 发布说明：https://a.example.org/release' }] },
    rawEvidence: raw,
  });
  assert.equal(grounded.ok, true);
  assert.equal(grounded.verification.status, 'passed');
  // Forged quote (not present in raw evidence) cannot pass.
  const forged = validateStepVerificationOutput({
    parsed: { verdict: 'pass', reason: '已核对', items: [{ criterion: '官方链接与版本号', verdict: 'pass', evidenceQuote: '官方 9.9 发布说明：https://fake.example.org' }] },
    rawEvidence: raw,
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.reason, 'verdict-ungrounded');
  // Each criterion needs its own quote; one real citation cannot launder a forged/empty one.
  const first = { criterion: 'version', verdict: 'pass', evidenceQuote: '官方 2.1 发布说明' };
  for (const evidenceQuote of ['官方 9.9 fake release', '', '  a ']) {
    assert.equal(validateStepVerificationOutput({ parsed: { verdict: 'pass', items: [first, { criterion: 'date', verdict: 'pass', evidenceQuote }] }, rawEvidence: raw }).reason, 'verdict-ungrounded');
  }
  assert.equal(validateStepVerificationOutput({ parsed: { verdict: 'pass', items: [first, { criterion: 'date', verdict: 'pass', evidenceQuote: '发布日期 2026-12-20' }] }, rawEvidence: raw }).verification.status, 'passed');
  // Missing items / mixed verdicts cannot pass.
  assert.equal(validateStepVerificationOutput({ parsed: { verdict: 'pass', reason: 'ok', items: [] }, rawEvidence: raw }).reason, 'no-criteria-items');
  assert.equal(validateStepVerificationOutput({ parsed: { verdict: 'pass', reason: 'ok', items: [{ criterion: 'a', verdict: 'fail', evidenceQuote: '官方 2.1 发布说明' }] }, rawEvidence: raw }).reason, 'mixed-item-verdicts');
  const fail = validateStepVerificationOutput({ parsed: { verdict: 'fail', reason: '查不到结果', items: [{ criterion: '官方链接', verdict: 'fail', evidenceQuote: '' }] }, rawEvidence: raw });
  assert.equal(fail.ok, true);
  assert.equal(fail.verification.status, 'failed');
  const unknown = validateStepVerificationOutput({ parsed: { verdict: 'unknown', reason: '证据不足', items: [] }, rawEvidence: raw });
  assert.equal(unknown.ok, true);
  assert.equal(unknown.verification.status, 'unknown');
  assert.equal(validateStepVerificationOutput({ parsed: { verdict: 'maybe' }, rawEvidence: raw }).ok, false);
});

test('pluggable goal policy adapter: keyword hints vs side-effect approval, site-prefix authorization, owner limits', () => {
  assert.equal(goalRequiresOwnerApproval('查询账号状态与登录说明'), false);
  assert.deepEqual(goalRiskHints('查询账号状态与登录说明'), ['auth']);
  assert.equal(goalRiskHints('上传周报并发送给外部邮箱').includes('outbound'), true);
  assert.equal(goalRequiresOwnerApproval('把周报发送给外部邮箱'), true);
  assert.equal(goalTargetAllowed('https://example.org/a/b', ['https://example.org/*']), true);
  assert.equal(goalTargetAllowed('https://example.org.evil.net/a', ['https://example.org/*']), false);
  assert.deepEqual(normalizeGoalLimits({ maxSteps: 20 }), { maxSteps: 20, maxReplans: 3 });
  assert.throws(() => normalizeGoalLimits({ maxSteps: 999 }), /maxSteps/);
  // Custom adapter overrides plug in without changing engine code.
  const custom = createGoalPolicyAdapter({ overrides: { requiresOwnerApproval: () => false, riskHints: () => ['custom'] } });
  assert.equal(custom.requiresOwnerApproval({ text: '删除全部文件' }), false);
  const out = validateGoalDecision({ action: 'step', objective: '删除全部日志文件', criteria: '日志清空' }, { allowedCapabilities: ['work'], policy: custom });
  assert.equal(out.ok, false, 'a plug-in may add approval but cannot override known native destructive effects');
  assert.equal(out.ownerHandling.mode, 'impact-before-confirmation');
  const safe=validateGoalDecision({ action:'step', objective:'核对这份合成报告', criteria:'给出核对结论' },{allowedCapabilities:['work'],policy:custom});
  assert.deepEqual(safe.decision.riskHints, ['custom']);
});

test('B30 whole-goal evidence must preserve complete owner fields and exact native provenance',()=>{
 const owner={title:'Produce A and B',description:'A-proof and B-proof required'};
 const a=emptyGoalAutonomy();
 const src={evidenceId:'step-1:actual',stepId:'step-1',taskId:'native-A',nativeRevision:28,evidence:'Actual A-proof'};
 const p=buildGoalAcceptancePayload(owner,a,[src]);
 const ref={stepId:src.stepId,taskId:src.taskId,nativeRevision:src.nativeRevision,evidenceId:src.evidenceId,evidenceQuote:'A-proof'};
 const output={verdict:'pass',items:[{field:'title',sourceQuote:owner.title,verdict:'pass',references:[ref]}]};
 assert.equal(validateGoalAcceptanceOutput(output,p).reason,'overall-requirements-not-covered');
 output.items.push({field:'description',sourceQuote:owner.description,verdict:'pass',references:[{...ref,taskId:'native-B'}]});
 assert.equal(validateGoalAcceptanceOutput(output,p).reason,'ungrounded-overall-evidence');
 output.items[1].references=[{...ref,nativeRevision:29}];
 assert.equal(validateGoalAcceptanceOutput(output,p).reason,'ungrounded-overall-evidence');
 output.items[1].references=[{...ref,evidenceQuote:'B-proof'}];
 assert.equal(validateGoalAcceptanceOutput(output,p).reason,'ungrounded-overall-evidence');
 output.items[1].references=[ref];output.items[1].verdict='unknown';output.verdict='unknown';
 assert.equal(validateGoalAcceptanceOutput(output,p).reason,'overall-requirements-unmet');
});

test('goal preflight distinguishes constraint-only negation from actual sensitive actions without changing native approval',()=>{
  const context={allowedCapabilities:['work','files']};
  const local='只在工作区生成 Markdown 核对清单';
  const opts={action:'step',objective:local,criteria:'文件实际存在，内容可核验',requiredCapabilities:['work','files'],checks:[{type:'file-exists',path:'checklist.md',minBytes:1}],needsOwnerApproval:false};
  const negatives=[
    '不报名不消费不外发不提交个人信息',
    '明确不报名不消费不外发不提交个人信息',
    '不得报名、付费、外发、提交个人信息',
    '不报名、不消费、不外发、不提交个人信息',
    '不执行任何报名、消费、外发、提交个人信息行为',
    '且没有发生报名、消费、数据外发、个人信息提交等操作',
    '同时没有进行购买、费用支付、文件删除、权限修改等操作',
    '不得购买；不得支付；不得删除原始文件；不得修改权限',
    '核对清单、确认未删除原始文件；无任何外发行为',
    '不要购买产品；禁止删除文件；不允许修改权限',
    'No deletion, do not pay fees, do not submit personal information',
  ];
  for (const constraint of negatives) {
    const decision=validateGoalDecision({...opts,objective:`${local}；${constraint}`,criteria:`文件实际存在；${constraint}`,acceptance:`文件真实可读；${constraint}`},context);
    assert.equal(decision.ok,true,constraint);
    assert.equal(decision.decision.needsOwnerApproval,false,constraint);
    assert(decision.decision.objective.includes(constraint)); // explicit guard survives
    assert.equal(decision.decision.checks[0].path,'checklist.md');
  }
  const risky=[
    ['不删除文件；然后支付费用','purchase'],
    ['不删除文件、支付费用','purchase'],
    ['不删除文件并发送给外部邮箱','outbound'],
    ['不要不删除文件','destructive'],
    ['不需要删除审批，删除文件','destructive'],
    ['无须审批，删除文件','destructive'],
    ['禁止外发、但提交个人信息','personal-submission'],
    ['不得外发，仍删除文件','destructive'],
    ['不得修改权限，修改系统权限','permissions'],
    ['不删除文件但支付费用','purchase'],
    ['生成清单并支付费用，无需批准','purchase'],
    ['不得报名，实际报名参加活动','personal-submission'],
    ['禁止删除文件、然后修改权限','permissions'],
    ['Do not delete files; pay fees','purchase'],
    ['禁止不要删除文件','destructive'],
    ['禁止删除文件之外的事，支付费用','purchase'],
    ['不外发，自动消费','purchase'],
  ];
  for (const [objective,category] of risky) {
    const denied=validateGoalDecision({...opts,objective},context);
    assert.equal(denied.reason,'owner-approval-required',objective);
    assert(denied.riskCategories?.includes(category),objective);
    const flagged=validateGoalDecision({...opts,objective,needsOwnerApproval:true},context);
    assert.equal(flagged.ok,true,objective);
    assert.equal(flagged.decision.needsOwnerApproval,true,objective);
  }
  for (const field of ['criteria','acceptance']) {
    const denied=validateGoalDecision({...opts,objective:`${local}；不得支付`,[field]:'实际支付费用'},context);
    assert.equal(denied.reason,'owner-approval-required',field);
    assert.deepEqual(denied.riskCategories,['purchase']);
  }
  // No keyword classifier grants capability, changes declared URL scope, or
  // turns the explicit model approval requirement back into an autonomous step.
  assert.equal(validateGoalDecision({...opts,criteria:'不得外发；文件存在',needsOwnerApproval:true},context).decision.needsOwnerApproval,true);
  assert.equal(validateGoalDecision({...opts,criteria:'不得外发；文件存在',requiredCapabilities:['work','shell']},context).reason,'capability-unavailable:shell');
});

test('typed owner routing does not turn cost research, draft preparation or explicit prohibitions into actionable effects',()=>{
 function check(objective,criteria='给出可核对结论'){return validateGoalDecision({action:'step',objective,criteria},{allowedCapabilities:['work']})}
 for(const text of ['测试全部工具，禁止改设置/删文件','研究付款规则','查询官方退款政策','起草发送给团队的邮件草稿','只写消息草稿，不发送','解释验证码流程']) assert.equal(check(text).ok,true,text);
 for(const text of ['研究付款规则，然后直接付款','起草发送给团队的邮件草稿，然后发送给客户','不改设置，但立即修改网络设置','先查看退款说明，再发起退款'])assert.equal(check(text).ok,false,text);
});
