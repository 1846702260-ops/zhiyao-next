// Review/receipt delivery tests for the field P0: Chat model differs from the task's authorized
// Work route, so model review admission is rejected; deterministic native receipts must still
// reach the same Chat with a stable reviewBlockedReason and zero extra model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMuseTaskRoutes, MUSE_TASKS_PATH } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import { deriveReceiptState, buildReceiptData, RECEIPT_EVENT_TYPE, REVIEW_BLOCKED_REASONS } from '../bridge/dsh-go-bridge/lib/companion/control-review.js';

const signal = () => new AbortController().signal;

function harness({ agentActive = true, budgetReview = () => true, summary = '已完成检查。', turnOutcome = 'completed', writer = true, chatModel = { provider: 'custom-go', model: 'chat-main', reasoningEffort: 'off' } } = {}) {
  const rootPromise = mkdtemp(join(tmpdir(), 'muse-review-'));
  return rootPromise.then((root) => {
    const owner = { id: 'owner', session: { id: 'owner', header: { cwd: '/owner-ws' } } };
    const worker = { id: 'worker-1', session: { header: { cwd: '/owner-ws' } }, model: { current: () => ({ provider: 'muse-route', model: 'work-model', reasoningEffort: 'off' }) } };
    const state = { followups: [], receipts: [], budgetReviewCalls: [], seq: 10, agentActive, chatModel: { ...chatModel }, reviewed: [], events: [], chatEvents: [] };
    owner.model = { current: () => state.chatModel };
    // Standard delegated Work uses the same native plugin notice as the
    // real rc.4 engine. Original Chat followups remain separate from worker input.
    worker.followup = message => {
      assert.equal(message.source.kind,'plugin:dsh-go-bridge');
      assert.match(message.id,/^muse-.*-p$/);
      state.workerPrompt=message;
    };
    const agents = new Map();
    if (agentActive) agents.set('owner', owner);
    const services = {
      agents: { get: (id) => agents.get(id) },
      agentPresets: { presetForSession: (s) => (s === owner.session ? 'dsh-go-companion' : 'standard') },
      permissionPresets: { set: () => {}, current: () => 'workspace-write', resolve: (n) => ({ sandbox: n, approval: 'ask' }) },
      zyControlPolicy: { enabled: true },
      zyResearchBudget: {
        routes: () => [{ provider: 'muse-route', model: 'work-model', free: true, efforts: ['default'] }],
        review: async (taskId, selection) => { state.budgetReviewCalls.push({ taskId, selection }); return budgetReview(state, taskId, selection); },
      },
      workspaceRegistry: { list: () => [{ id: 'ws-1', path: '/owner-ws' }] },
    };
    if (writer) services.zyTaskReceiptWriter = ({ session, type, data }) => { const seq = state.seq += 1; state.receipts.push({ session, type, data, seq }); return seq; };
    // Native session log read-back (fake Session.readEvents over the committed receipt records).
    owner.session.readEvents = async () => state.receipts.map((r) => ({ seq: r.seq, type: r.type, data: r.data, time: r.time ?? 1700000000000 }));
    const ctl = {
      async create() { return { sessionId: worker.id }; },
      async resolveAgent() { return { agent: worker }; },
      async prompt() { assert.fail('derived Work must use native plugin input, not owner RPC'); },
      async rename() { return { title: 't', seq: 0 }; },
      async state() { return { cursor: 4, active: false, running: false, queue: [], pendingInput: [] }; },
      async events({ address } = {}) {
        if (address?.sessionId === 'owner') return { cursor: state.chatEvents.length, records: state.chatEvents.map((e) => ({ type: 'event', event: e })), hasMore: false };
        return { cursor: state.events.length, records: state.events.map((e) => ({ type: 'event', event: e })), hasMore: false };
      },
    };
    services.sessionController = ctl;
    const webCtx = { get: (name) => services[name] };
    const deps = { send: (res, status, body) => { res.status = status; res.body = body; }, readBody: async (req) => Buffer.from(JSON.stringify(req.body ?? {})), filePath: join(root, 'muse-tasks.json') };
    const routes = createMuseTaskRoutes(webCtx, deps);
    function completeWorker(resultText = summary, outcome = turnOutcome) {
      state.events = [
        { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [state.workerPrompt] } },
        { seq: 2, type: 'turn/start', data: { turn: 1 } },
        ...(resultText ? [{ seq: 3, type: 'assistant/message', time: 1700000000000, data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: resultText }] } } }] : []),
        { seq: 4, type: 'turn/end', data: { turn: 1, reason: outcome === 'completed' ? { kind: 'completed' } : { kind: 'error', error: { message: 'boom' } } } },
      ];
    }
    async function submit(overrides = {}) {
      const onFollowup = (msg) => state.followups.push(msg);
      owner.followup = onFollowup;
      const out = await routes.standardWork({
        chat: { sessionId: 'owner' }, goal: overrides.goal ?? '检查工作区文件并汇报', operation: 'workspace',
        requestId: overrides.requestId ?? 'review-native-1',
        intent: overrides.intent ?? { ownerId: 'owner', hostId: 'current-host', chatSessionId: 'owner', currentEventId: '11111111-2222-4333-8444-555555555555', ownerEventIds: ['11111111-2222-4333-8444-555555555555'], intentRevision: 1, targetRefs: [] },
        ...(overrides.plan ? { plan: overrides.plan } : {}),
      }, () => true, signal());
      const ack = JSON.parse(out);
      const [row] = await routes.index.list();
      state.promptId = row.work.promptRequestId;
      assert.equal(state.workerPrompt.id,state.promptId);
      void ack;
      const get = async () => { const res = {}; await routes.handle({ method: 'GET', url: `${MUSE_TASKS_PATH}/${row.taskId}`, headers: {} }, res, `${MUSE_TASKS_PATH}/${row.taskId}`, new URL('http://x' + MUSE_TASKS_PATH + '/' + row.taskId)); return res.body.task; };
      return { row, taskId: row.taskId, workerId: worker.id, ack, get, completeWorker };
    }
    return { routes, services, state, owner, worker, submit, completeWorker, get root() { return root; }, async cleanup() { await rm(root, { recursive: true, force: true }); } };
  });
}

test('simple verified receipt: no extra model call, native plugin record carries real delivery evidence', async (t) => {
  const h = await harness({ summary: '已完成检查，共核对 3 个文件。' });
  t.after(() => h.cleanup());
  const { taskId, workerId, get, completeWorker } = await h.submit();
  completeWorker();
  await h.routes.onEnd(workerId);
  assert.equal(h.state.followups.length, 0, 'simple result must not trigger a model review turn');
  assert.equal(h.state.budgetReviewCalls.length, 0, 'simple result must not spend review budget');
  assert.equal(h.state.receipts.length, 1);
  const rec = h.state.receipts[0];
  assert.equal(rec.type, RECEIPT_EVENT_TYPE);
  assert.equal(rec.session, h.owner.session, 'record is appended to the same original Chat session');
  assert.equal(rec.data.kind, 'task-receipt');
  assert.equal(rec.data.reviewId, `rcpt-${taskId}`);
  assert.equal(rec.data.taskId, taskId);
  assert.equal(rec.data.originChatMessageId, '11111111-2222-4333-8444-555555555555');
  assert.equal(rec.data.state, 'completed');
  assert.equal(rec.data.verified, false);
  assert.match(rec.data.summary, /核对 3 个文件/);
  assert.equal(rec.data.reviewBlockedReason, undefined);
  const row = (await h.routes.index.list())[0];
  assert.equal(row.review, 'delivered');
  assert.equal(row.reviewMode, 'receipt');
  assert.equal(row.receiptDelivered, true);
  assert.equal(Number.isInteger(row.deliveredEventSeq), true);
  const view = await get();
  assert.equal(view.reviewState, 'delivered');
  assert.equal(view.reviewMode, 'receipt');
  assert.equal(view.reviewBlockedReason, null);
  assert.equal(view.receiptEventSeq, row.deliveredEventSeq);
  assert.equal(view.receiptEventType, RECEIPT_EVENT_TYPE);
  assert.equal(view.receipt.state, 'completed');
  assert.equal(view.deliveredMessageId, null);
  // Replaying onEnd / retryReviews never duplicates the native receipt record or bumps state again.
  const seqBefore = (await h.routes.index.list())[0].stateSeq;
  await h.routes.onEnd(workerId);
  await h.routes.retryReviews();
  assert.equal(h.state.receipts.length, 1);
  assert.equal((await h.routes.index.list())[0].stateSeq, seqBefore);
});

test('field P0: complex result with Chat model outside the task budget -> model review skipped, deterministic receipt delivered with stable reviewBlockedReason', async (t) => {
  const longSummary = '结论：' + '详细分析内容。'.repeat(140);
  const h = await harness({ summary: longSummary, budgetReview: () => false });
  t.after(() => h.cleanup());
  const { taskId, workerId, get, completeWorker } = await h.submit();
  completeWorker();
  await h.routes.onEnd(workerId);
  assert.equal(h.state.budgetReviewCalls.length, 1, 'native budget review is consulted for complex work');
  assert.deepEqual(h.state.budgetReviewCalls[0].selection, { provider: 'custom-go', model: 'chat-main', reasoningEffort: 'off' });
  assert.equal(h.state.followups.length, 0, 'no notice / model turn when review admission is denied');
  assert.equal(h.state.receipts.length, 1);
  const rec = h.state.receipts[0].data;
  assert.equal(rec.state, 'unverified');
  assert.equal(rec.verified, false);
  assert.equal(rec.reviewBlockedReason, 'chat_model_not_in_task_budget');
  assert.equal(rec.reviewBlockedMessage, REVIEW_BLOCKED_REASONS.chat_model_not_in_task_budget);
  assert.match(rec.reviewNote, /不代表模型复核/);
  assert.equal(rec.reviewId, `rcpt-${taskId}`);
  const row = (await h.routes.index.list())[0];
  assert.equal(row.review, 'delivered');
  assert.equal(row.reviewMode, 'receipt');
  assert.equal(row.reviewBlockedReason, 'chat_model_not_in_task_budget');
  assert.equal(row.receiptDelivered, true);
  assert.equal(row.deliveredMessageId, undefined);
  const view = await get();
  assert.equal(view.reviewState, 'delivered');
  assert.equal(view.reviewMode, 'receipt');
  assert.equal(view.reviewBlockedReason, 'chat_model_not_in_task_budget');
  assert.match(view.reviewBlockedMessage, /未执行模型复核/);
  assert.equal(view.receipt.state, 'unverified');
  assert.equal(view.control.review, 'queued', 'legacy wire enum stays compatible');
  assert.equal(view.control.reviewState, 'delivered');
  // Idempotent replay: no second budget review / no duplicate receipt / no model call.
  await h.routes.onEnd(workerId);
  await h.routes.retryReviews();
  assert.equal(h.state.budgetReviewCalls.length, 1);
  assert.equal(h.state.receipts.length, 1);
  assert.equal(h.state.followups.length, 0);
});

test('complex result with allowed Chat route uses the existing native model review once; delivery is confirmed only by real assistant event', async (t) => {
  const longSummary = '结论：' + '详细分析内容。'.repeat(140);
  const h = await harness({ summary: longSummary, budgetReview: () => true });
  t.after(() => h.cleanup());
  const { taskId, workerId, get, completeWorker } = await h.submit();
  completeWorker();
  await h.routes.onEnd(workerId);
  assert.equal(h.state.receipts.length, 0, 'model review path is used when the route is allowed');
  assert.equal(h.state.followups.length, 1);
  const notice = h.state.followups[0];
  assert.equal(notice.source.kind, 'plugin:dsh-go-bridge');
  let row = (await h.routes.index.list())[0];
  assert.equal(row.review, 'queued');
  assert.equal(row.reviewMode, 'model');
  assert.equal(row.reviewId, notice.id);
  // Notice alone is NOT delivery: reviewState is still queued before the assistant reply exists.
  assert.equal((await get()).reviewState, 'queued');
  // Real assistant reply after the notice in the Chat event log => delivered.
  h.state.chatEvents = [
    { seq: 1, type: 'turn/start', data: { turn: 5 } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'plugin:dsh-go-bridge', form: 'notice' }, id: notice.id } },
    { seq: 3, type: 'assistant/message', data: { turn: 5, message: { id: 'msg-final-1', role: 'assistant', content: [{ type: 'text', text: '最终答复' }] } } },
    { seq: 4, type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } },
  ];
  const rec = await h.routes.reconcileChatReviews('owner');
  assert.equal(rec.delivered, 1);
  row = (await h.routes.index.list())[0];
  assert.equal(row.review, 'delivered');
  assert.equal(row.reviewMode, 'model');
  assert.equal(row.deliveredMessageId, 'msg-final-1');
  // Replaying onEnd/retry never sends a second model review.
  await h.routes.onEnd(workerId);
  await h.routes.retryReviews();
  assert.equal(h.state.followups.length, 1);
  assert.equal(h.state.receipts.length, 0);
  const finalRes = {};
  await h.routes.handle({ method: 'GET', url: `${MUSE_TASKS_PATH}/${taskId}`, headers: {} }, finalRes, `${MUSE_TASKS_PATH}/${taskId}`, new URL('http://x' + MUSE_TASKS_PATH + '/' + taskId));
  assert.equal(finalRes.body.task.deliveredMessageId, 'msg-final-1');
});

test('model changed mid-review, budget error, failed task, plan states and reviewer unavailable fallbacks', async (t) => {
  // 1) Model changed during review admission -> no review, receipt with model_changed_during_review.
  const longSummary = '结论：' + '详细分析内容。'.repeat(140);
  const h1 = await harness({ summary: longSummary, budgetReview: (state) => { state.chatModel = { provider: 'custom-go', model: 'other-model', reasoningEffort: 'off' }; return true; } });
  t.after(() => h1.cleanup());
  const s1 = await h1.submit({ requestId: 'model-change-1' });
  h1.completeWorker();
  await h1.routes.onEnd(s1.workerId);
  assert.equal(h1.state.followups.length, 0);
  assert.equal(h1.state.receipts.length, 1);
  assert.equal(h1.state.receipts[0].data.reviewBlockedReason, 'model_changed_during_review');

  // 2) Budget service throws -> review_budget_unavailable receipt fallback (never blocked silent).
  const h2 = await harness({ summary: longSummary, budgetReview: () => { throw new Error('budget backend down'); } });
  t.after(() => h2.cleanup());
  const s2 = await h2.submit({ requestId: 'budget-throw-1' });
  h2.completeWorker();
  await h2.routes.onEnd(s2.workerId);
  assert.equal(h2.state.receipts.length, 1);
  assert.equal(h2.state.receipts[0].data.reviewBlockedReason, 'review_budget_unavailable');

  // 3) Failed Work task is reported as failed receipt without model call.
  const h3 = await harness({ summary: '', turnOutcome: 'error' });
  t.after(() => h3.cleanup());
  const s3 = await h3.submit({ requestId: 'failed-task-1' });
  h3.completeWorker('', 'error');
  await h3.routes.onEnd(s3.workerId);
  assert.equal(h3.state.receipts.length, 1);
  assert.equal(h3.state.receipts[0].data.state, 'failed');
  assert.equal(h3.state.receipts[0].data.verified, false);
  assert.equal(h3.state.followups.length, 0);

  // 4) Plan state projection: verified plan MUST keep the real summary + findings. A verified
  //    plan without a deliverable conclusion is pending verification, never bare success.
  const verifiedPlan = { plan: { stopReason: 'verified', steps: [{ proof: 'artifact', expect: '确认文件已写入', status: 'verified', refs: [3], finding: '回读文件内容一致' }] } };
  const dVerified = deriveReceiptState(verifiedPlan, { status: 'completed', receipt: { summary: '已完成并核对 3 个文件。' } });
  assert.equal(dVerified.state, 'verified');
  assert.equal(dVerified.verified, true);
  assert.match(dVerified.summary, /核对 3 个文件/, 'plan receipt keeps the real native summary');
  assert.equal(dVerified.plan.steps[0].finding, '回读文件内容一致');
  const dNeed = deriveReceiptState({ plan: { stopReason: 'verified', steps: [] } }, { status: 'completed' });
  assert.equal(dNeed.state, 'unverified', 'pending verification stays in the shipped client state vocabulary');
  assert.equal(dNeed.verified, false);
  assert.equal(dNeed.needsConclusion, true);
  assert.equal(dNeed.verificationLevel, 'plan-verified');
  assert.equal(deriveReceiptState({ plan: { stopReason: 'verified', steps: [] } }, { status: 'completed', receipt: { summary: 'x'.repeat(700) } }).mode, 'model', 'complex plan result still uses authorized model review');
  assert.equal(deriveReceiptState({ goal: '计算合计 3 个 20 元', plan: { stopReason: 'verified', steps: [] } }, { status: 'completed', receipt: { summary: '总价 60 元' } }).mode, 'model', 'calculation plan result still uses authorized model review');
  assert.equal(deriveReceiptState({ plan: { stopReason: 'missing_evidence' } }, { status: 'completed' }).state, 'unverified');
  assert.equal(deriveReceiptState({ plan: { stopReason: 'approval_rejected' } }, { status: 'completed' }).state, 'unverified');
  assert.equal(deriveReceiptState({}, { status: 'failed' }).state, 'failed');
  assert.equal(deriveReceiptState({}, { status: 'completed', receipt: null }).state, 'incomplete');
  assert.equal(deriveReceiptState({}, { status: 'completed', receipt: { summary: 'x'.repeat(700) } }).mode, 'model');
  assert.equal(deriveReceiptState({ goal: '计算合计 3 个 20 元', supplement: '' }, { status: 'completed', receipt: { summary: '总价 60 元' } }).mode, 'model');

  // 5) Inactive Chat: no delivery until the original Chat is active again; then idempotent retry.
  const h5 = await harness({ summary: '已完成检查，共核对 3 个文件。', agentActive: true });
  t.after(() => h5.cleanup());
  const s5 = await h5.submit({ requestId: 'inactive-chat-1' });
  h5.completeWorker();
  h5.services.agents.get = () => undefined; // Chat goes offline before the Work result is reviewed
  await h5.routes.onEnd(s5.workerId);
  assert.equal(h5.state.receipts.length, 0);
  let row5 = (await h5.routes.index.list())[0];
  assert.equal(row5.review, undefined);
  // Chat reopens (agent becomes active) -> retryReviews delivers once.
  h5.services.agents.get = (id) => (id === 'owner' ? h5.owner : undefined);
  await h5.routes.retryReviews();
  assert.equal(h5.state.receipts.length, 1);
  row5 = (await h5.routes.index.list())[0];
  assert.equal(row5.review, 'delivered');
  await h5.routes.retryReviews();
  assert.equal(h5.state.receipts.length, 1);

  // 6) Native receipt writer missing -> explicit blocked reason, then idempotent reconcile when available.
  const h6 = await harness({ summary: '已完成检查。', writer: false });
  t.after(() => h6.cleanup());
  const s6 = await h6.submit({ requestId: 'no-writer-1' });
  h6.completeWorker('已完成检查。');
  await h6.routes.onEnd(s6.workerId);
  let row6 = (await h6.routes.index.list())[0];
  assert.equal(row6.review, 'blocked');
  assert.equal(row6.reviewBlockedReason, 'native_receipt_unavailable');
  assert.equal(row6.receiptDelivered, undefined);
  // Writer becomes available -> retryReviews delivers the receipt and clears the delivery-block reason.
  h6.services.zyTaskReceiptWriter = ({ session, type, data }) => { h6.state.receipts.push({ session, type, data, seq: 99 }); return 99; };
  await h6.routes.retryReviews();
  assert.equal(h6.state.receipts.length, 1);
  row6 = (await h6.routes.index.list())[0];
  assert.equal(row6.review, 'delivered');
  assert.equal(row6.reviewMode, 'receipt');
  assert.equal(row6.reviewBlockedReason ?? null, null);
  assert.equal(row6.deliveredEventSeq, 99);
  await h6.routes.retryReviews();
  assert.equal(h6.state.receipts.length, 1);
});

test('previously blocked rows are reconciled idempotently to deterministic receipts when Chat becomes active', async (t) => {
  const h = await harness({ summary: '已完成检查。', agentActive: true });
  t.after(() => h.cleanup());
  const { workerId, completeWorker } = await h.submit({ requestId: 'legacy-blocked-1' });
  completeWorker();
  h.services.agents.get = () => undefined; // Chat offline when recovery first runs
  // Simulate a row left by the previous version: review='blocked' with a chat-model notice pending.
  await h.routes.index.mutate((doc) => {
    const row = doc.tasks[0];
    row.review = 'blocked';
    row.reviewId = 'legacy-notice';
    row.reviewMode = undefined;
  });
  // Chat still inactive -> no delivery, stays blocked.
  await h.routes.retryReviews();
  assert.equal(h.state.receipts.length, 0);
  h.services.agents.get = (id) => (id === 'owner' ? h.owner : undefined);
  await h.routes.retryReviews();
  assert.equal(h.state.receipts.length, 1, 'legacy blocked row receives one deterministic receipt');
  assert.equal(h.state.followups.length, 0, 'legacy blocked row is never auto model-reviewed');
  const row = (await h.routes.index.list())[0];
  assert.equal(row.review, 'delivered');
  assert.equal(row.reviewMode, 'receipt');
  assert.equal(row.reviewBlockedReason, 'chat_model_not_in_task_budget');
  await h.routes.retryReviews();
  await h.routes.onEnd(workerId);
  assert.equal(h.state.receipts.length, 1, 'replayed recovery never duplicates the receipt');
});

test('stateSeq covers native live/terminal/delivery transitions; view timing/perf use real row events only', async (t) => {
  const h = await harness({ summary: '已完成检查，共核对 3 个文件。' });
  t.after(() => h.cleanup());
  const { workerId, get, completeWorker } = await h.submit({ requestId: 'state-seq-1' });
  // After acceptance: submitted -> accepted.
  let row = (await h.routes.index.list())[0];
  const s1 = row.stateSeq;
  assert.equal(row.lastStatus, 'pending');
  assert.equal(typeof row.acceptedAtMs, 'number');
  let view = await get();
  assert.equal(view.controlState, 'accepted');
  assert.equal(view.stateSeq, s1);
  assert.equal(view.timing.createdToAcceptedMs >= 0, true);
  assert.equal(view.timing.terminalAt, null);

  // Native worker running -> live state transition bumps stateSeq and is persisted.
  h.state.events = [
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [h.state.workerPrompt] } },
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
  ];
  h.services.sessionController.state = async () => ({ cursor: 2, active: true, running: true, queue: [], pendingInput: [] });
  view = await get();
  assert.equal(view.controlState, 'running');
  const s2 = view.stateSeq;
  assert.ok(s2 > s1, `running bump ${s2} > ${s1}`);
  // Same state polled again never bumps again.
  view = await get();
  assert.equal(view.stateSeq, s2);

  // Native terminal transition -> completed bumps stateSeq and records terminalAtMs.
  completeWorker();
  h.services.sessionController.state = async () => ({ cursor: 5, active: false, running: false, queue: [], pendingInput: [] });
  view = await get();
  assert.equal(view.controlState, 'completed');
  const s3 = view.stateSeq;
  assert.ok(s3 > s2, `terminal bump ${s3} > ${s2}`);
  assert.equal(typeof view.terminalAt, 'string');
  assert.equal(view.timing.createdToTerminalMs >= 0, true);
  assert.equal(view.timing.createdToDeliveredMs, null);

  // Review delivery (native receipt) bumps stateSeq once and fills delivery timing.
  await h.routes.onEnd(workerId);
  row = (await h.routes.index.list())[0];
  assert.ok(row.stateSeq > s3, `delivery bump ${row.stateSeq} > ${s3}`);
  const s4 = row.stateSeq;
  view = await get();
  assert.equal(view.reviewState, 'delivered');
  assert.equal(view.stateSeq, s4);
  assert.equal(typeof view.timing.deliveredAt, 'string');
  assert.equal(view.timing.createdToDeliveredMs >= view.timing.createdToTerminalMs, true);
  // Replay GET/onEnd/retryReviews never bumps stateSeq or duplicates receipt.
  await h.routes.onEnd(workerId);
  await h.routes.retryReviews();
  assert.equal((await get()).stateSeq, s4);
  assert.equal(h.state.receipts.length, 1);

  // Host-side perf summary derives exclusively from real row timestamps.
  const { summarizeTaskRows } = await import('../bridge/dsh-go-bridge/lib/companion/control-perf.js');
  const perf = summarizeTaskRows(await h.routes.index.list());
  assert.equal(perf.count, 1);
  const byLabel = Object.fromEntries(perf.stages.map((s) => [s.label, s]));
  assert.equal(byLabel['received→accepted'].n, 1);
  assert.equal(byLabel['received→terminal'].n, 1);
  assert.equal(byLabel['received→delivered'].n, 1);
  assert.equal(byLabel['received→firstToken'].n, 0, 'backend cannot observe model first-token; stays empty instead of invented');
});


test('plan receipts keep real summary + plan findings + verification level; missing conclusion is pending-verification (unverified+needsConclusion) with Work link; complex plan still model-reviewed', async (t) => {
  // Unit: verified plan with summary + findings keeps everything (never a content-less "verified").
  const row = {
    taskId: 'task-plan-1', requestId: 'req-plan-1', chat: { sessionId: 'owner' }, originChatMessageId: 'msg-1', work: { sessionId: 'ws-plan-1' }, stateSeq: 4,
    plan: { stopReason: 'verified', steps: [{ proof: 'artifact', expect: '确认报告文件已写入', status: 'verified', refs: [3, 5], finding: '回读确认 3 条记录均在文件中' }] },
  };
  const view = { outcome: 'completed', controlState: 'completed', receipt: { summary: '已生成 report.md，包含 3 条结论。', seq: 12, sessionId: 'ws-plan-1', link: 'dsh-work://session/ws-plan-1' } };
  const state = deriveReceiptState(row, view);
  assert.equal(state.mode, 'receipt');
  assert.equal(state.state, 'verified');
  assert.equal(state.verified, true);
  assert.match(state.summary, /report\.md/);
  const data = buildReceiptData({ row, view, receiptState: state, reviewId: `rcpt-${row.taskId}` });
  assert.equal(data.state, 'verified');
  assert.match(data.summary, /3 条结论/);
  assert.equal(data.verification.level, 'plan-verified');
  assert.equal(data.verification.planVerified, true);
  assert.equal(data.verification.needsConclusion, false);
  assert.equal(data.plan.steps[0].finding, '回读确认 3 条记录均在文件中');
  assert.deepEqual(data.plan.steps[0].refs, [3, 5]);
  assert.equal(data.resultRef.link, 'dsh-work://session/ws-plan-1');
  assert.equal(data.resultRef.receiptSeq, 12);
  assert.match(data.message, /原生结果摘要/);
  // Verified plan with NO conclusion -> pending verification, never bare success; Work link attached.
  const missing = deriveReceiptState({ ...row, plan: { stopReason: 'verified', steps: [] } }, { outcome: 'completed', receipt: null });
  assert.equal(missing.state, 'unverified', 'state stays in the shipped client vocabulary');
  assert.equal(missing.verified, false);
  assert.equal(missing.needsConclusion, true);
  assert.equal(missing.verificationLevel, 'plan-verified');
  const missingData = buildReceiptData({ row, view: { ...view, receipt: { summary: '', seq: 13, sessionId: 'ws-plan-1', link: 'dsh-work://session/ws-plan-1' } }, receiptState: missing, reviewId: 'rcpt-x' });
  assert.equal(missingData.state, 'unverified');
  assert.equal(missingData.verification.needsConclusion, true);
  assert.equal(missingData.verification.level, 'plan-verified');
  assert.match(missingData.message, /待核/);
  assert.equal(missingData.resultRef.link, 'dsh-work://session/ws-plan-1');
  // Complex/calculation plan result -> model review path (not content-less receipt).
  assert.equal(deriveReceiptState(row, { ...view, receipt: { ...view.receipt, summary: '结论：' + '详细分析。'.repeat(200) } }).mode, 'model');
  assert.equal(deriveReceiptState({ ...row, goal: '计算 3 个 20 元合计' }, view).mode, 'model');

  // End-to-end: verified plan + short summary -> deterministic receipt carrying summary (no model call).
  const plan = { version: 2, steps: [], urls: [], remaining: 1, ownerTurnRef: 'owner', inputs: [] };
  const h1 = await harness({ summary: '已将结果写入报告文件，共核对 3 项。' });
  t.after(() => h1.cleanup());
  const s1 = await h1.submit({ requestId: 'plan-receipt-1', plan });
  h1.completeWorker('已将结果写入报告文件，共核对 3 项。');
  await h1.routes.onEnd(s1.workerId);
  assert.equal(h1.state.followups.length, 0);
  assert.equal(h1.state.receipts.length, 1);
  const rec1 = h1.state.receipts[0].data;
  assert.equal(rec1.state, 'verified');
  assert.equal(rec1.verified, true);
  assert.match(rec1.summary, /报告文件/);
  assert.equal(rec1.verification.level, 'plan-verified');
  assert.equal(rec1.plan.stopReason, 'verified');
  assert.ok(rec1.resultRef.link.startsWith('dsh-work://session/'));

  // End-to-end: verified plan without any deliverable conclusion -> needs-verification receipt + Work link.
  const h2 = await harness({ summary: '' });
  t.after(() => h2.cleanup());
  const s2 = await h2.submit({ requestId: 'plan-receipt-2', plan });
  h2.completeWorker('');
  await h2.routes.onEnd(s2.workerId);
  assert.equal(h2.state.followups.length, 0);
  assert.equal(h2.state.receipts.length, 1);
  const rec2 = h2.state.receipts[0].data;
  assert.equal(rec2.state, 'unverified');
  assert.equal(rec2.verified, false);
  assert.equal(rec2.verification.needsConclusion, true);
  assert.equal(rec2.verification.level, 'plan-verified');
  assert.match(rec2.message, /待核/);
  assert.ok(rec2.resultRef.link.startsWith('dsh-work://session/'));

  // End-to-end: complex plan result with allowed Chat route -> model review receives real summary + plan record.
  const longSummary = '结论：' + '详细分析内容。'.repeat(140);
  const h3 = await harness({ summary: longSummary, budgetReview: () => true });
  t.after(() => h3.cleanup());
  const s3 = await h3.submit({ requestId: 'plan-receipt-3', plan });
  h3.completeWorker(longSummary);
  await h3.routes.onEnd(s3.workerId);
  assert.equal(h3.state.receipts.length, 0);
  assert.equal(h3.state.followups.length, 1);
  assert.match(h3.state.followups[0].content[0].text, /原生验收记录/);
  assert.match(h3.state.followups[0].content[0].text, /详细分析内容/);
});

test('receipt durability: durable admission before append, native log is authoritative across crash windows, exactly one record', async (t) => {
  const ns = (name) => `rcpt-${name}`;

  // 1) Append committed to the native log, process crashed before index update -> read-back restores
  //    the index from the REAL record; no second append.
  {
    const h = await harness({ summary: '已完成检查，共核对 2 个文件。' });
    t.after(() => h.cleanup());
    const s = await h.submit({ requestId: 'crash-after-append' });
    h.completeWorker('已完成检查，共核对 2 个文件。');
    const rowBefore = (await h.routes.index.list())[0];
    assert.equal(rowBefore.review, undefined);
    // Native record exists in the session log without any local projection (simulated crash window).
    h.state.receipts.push({ session: h.owner.session, type: RECEIPT_EVENT_TYPE, data: { v: 1, kind: 'task-receipt', reviewId: ns(s.taskId), taskId: s.taskId, chatSessionId: 'owner', state: 'unverified', verified: false, summary: '原始待核', plan: { steps: [{ finding: '旧证据' }] }, resultRef: { workSessionId: s.workerId, receiptSeq: 8 } }, seq: 42, time: 1700000001234 });
    await h.routes.onEnd(s.workerId);
    assert.equal(h.state.receipts.length, 1, 'existing native record is restored, never re-appended');
    const row = (await h.routes.index.list())[0];
    assert.equal(row.review, 'delivered');
    assert.equal(row.reviewMode, 'receipt');
    assert.equal(row.receiptDelivered, true);
    assert.equal(row.deliveredEventSeq, 42, 'index adopts the real native seq');
    assert.equal(row.receiptDeliveredAtMs, 1700000001234, 'delivery time comes from the native record');
    assert.equal(row.receiptAdmission.state, 'confirmed');
    assert.equal(row.receiptAdmission.eventSeq, 42);
    assert.equal(row.receipt.summary, '原始待核');
    assert.equal(row.receipt.state, 'unverified');
    assert.equal(row.receipt.verified, false);
    assert.equal(row.receipt.plan.steps[0].finding, '旧证据');
    assert.equal(row.receipt.resultRef.receiptSeq, 8);
    const view = await s.get();
    assert.equal(view.reviewState, 'delivered');
    assert.equal(view.receiptEventSeq, 42);
    assert.equal(view.receipt.recoveredFromNativeLog, true);
    await h.routes.onEnd(s.workerId);
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length, 1);
  }

  // 2) Admission is written BEFORE the native append; a post-commit transport error still recovers
  //    from the real record (single event, delivered).
  {
    const h = await harness({ summary: '已完成检查。' });
    t.after(() => h.cleanup());
    let admissionAtAppend = null;
    h.services.zyTaskReceiptWriter = async ({ session, type, data }) => {
      const rows = await h.routes.index.list();
      admissionAtAppend = rows[0]?.receiptAdmission ?? null;
      const seq = h.state.seq += 1;
      h.state.receipts.push({ session, type, data, seq });
      throw new Error('transport error after commit');
    };
    const s = await h.submit({ requestId: 'commit-then-throw' });
    h.completeWorker('已完成检查。');
    await h.routes.onEnd(s.workerId);
    assert.ok(admissionAtAppend, 'durable admission exists before append');
    assert.equal(admissionAtAppend.state, 'appending');
    assert.equal(admissionAtAppend.reviewId, ns(s.taskId));
    assert.equal(h.state.receipts.length, 1);
    const row = (await h.routes.index.list())[0];
    assert.equal(row.review, 'delivered', 'post-commit error recovered from native log');
    assert.equal(row.reviewBlockedReason ?? null, null);
    assert.equal(row.deliveredEventSeq, h.state.receipts[0].seq);
    assert.equal(row.receiptAdmission.state, 'confirmed');
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length, 1);
  }

  // 3) Confirmed-absent failure -> blocked with admission kept; next retry appends exactly once.
  {
    const h = await harness({ summary: '已完成检查。' });
    t.after(() => h.cleanup());
    let fail = true;
    h.services.zyTaskReceiptWriter = async ({ session, type, data }) => {
      if (fail) throw new Error('before commit failure');
      const seq = h.state.seq += 1;
      h.state.receipts.push({ session, type, data, seq });
      return seq;
    };
    const s = await h.submit({ requestId: 'fail-before-commit' });
    h.completeWorker('已完成检查。');
    await h.routes.onEnd(s.workerId);
    let row = (await h.routes.index.list())[0];
    assert.equal(h.state.receipts.length, 0);
    assert.equal(row.review, 'blocked');
    assert.equal(row.reviewBlockedReason, 'native_receipt_unavailable');
    assert.equal(row.receiptAdmission.state, 'failed');
    assert.equal(row.receiptAdmission.attempts, 1);
    fail = false;
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length, 1);
    row = (await h.routes.index.list())[0];
    assert.equal(row.review, 'delivered');
    assert.equal(row.receiptAdmission.state, 'confirmed');
    assert.equal(row.receiptAdmission.attempts, 2);
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length, 1, 'never appended twice');
  }

  // 4) Unknown whether a previous append landed (no read-back API + append threw after write):
  //    stay unconfirmed (never re-append blindly); when read-back becomes available, the real
  //    record is found and the index is restored with the same single event.
  {
    const h = await harness({ summary: '已完成检查。' });
    t.after(() => h.cleanup());
    const readEvents = h.owner.session.readEvents;
    h.owner.session.readEvents = undefined;
    h.services.zyTaskReceiptWriter = async ({ session, type, data }) => {
      const seq = h.state.seq += 1;
      h.state.receipts.push({ session, type, data, seq });
      throw new Error('unknown transport outcome');
    };
    const s = await h.submit({ requestId: 'unknown-outcome' });
    h.completeWorker('已完成检查。');
    await h.routes.onEnd(s.workerId);
    assert.equal(h.state.receipts.length, 1, 'record committed but outcome unknown');
    let row = (await h.routes.index.list())[0];
    assert.equal(row.review, 'blocked');
    assert.equal(row.reviewBlockedReason, 'native_receipt_unavailable');
    assert.equal(row.receiptUnconfirmed, true);
    assert.equal(row.receiptDelivered, undefined, 'unknown outcome is never projected as delivered');
    // Writer would now succeed, but without read-back the host must not append a duplicate.
    h.services.zyTaskReceiptWriter = async ({ session, type, data }) => {
      const seq = h.state.seq += 1;
      h.state.receipts.push({ session, type, data, seq });
      return seq;
    };
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length, 1, 'unknown previous attempt is never appended again');
    row = (await h.routes.index.list())[0];
    assert.equal(row.review, 'blocked');
    assert.equal(row.receiptAdmission.state, 'failed');
    // Original native log becomes readable again -> existing record found, index restored.
    h.owner.session.readEvents = readEvents;
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length, 1, 'single native record');
    row = (await h.routes.index.list())[0];
    assert.equal(row.review, 'delivered');
    assert.equal(row.deliveredEventSeq, h.state.receipts[0].seq);
    assert.equal(row.receiptAdmission.state, 'confirmed');
    assert.equal(row.receiptUnconfirmed, false);
  }
});

test('ambiguous, corrupt and cross-session records never trigger append or a successful projection', async t => {
  const h = await harness({summary:'完成'});
  t.after(()=>h.cleanup());
  const s = await h.submit({requestId:'corrupt-event'});
  h.completeWorker('完成');
  const data = {v:1,kind:'task-receipt',reviewId:'rcpt-'+s.taskId, taskId:s.taskId,
    chatSessionId:'owner',state:'failed',verified:false,summary:'原事件失败'};
  for (const out of [undefined, 42, {seq:42,data:{...data,chatSessionId:'other'}},
    {seq:42,data:{...data,verified:true}},{seq:42,data:{...data,resultRef:{workSessionId:'other'}}}]) {
    h.services.zyTaskReceiptLookup=async()=>out;
    await h.routes.onEnd(s.workerId);
    await h.routes.retryReviews();
    assert.equal(h.state.receipts.length,0);
    assert.notEqual((await h.routes.index.list())[0].review,'delivered');
  }
  h.services.zyTaskReceiptLookup=async()=>({seq:42,data});
  await h.routes.retryReviews();
  const row=(await h.routes.index.list())[0];
  assert.equal(row.review,'delivered');
  assert.equal(row.receipt.state,'failed');
  assert.equal(row.receipt.verified,false);
});

test('simple task with authorized Chat route is reported naturally once, not only as a technical receipt', async (t) => {
  const h = await harness({ summary: '已完成检查，共核对 3 个文件。', chatModel: { provider: 'muse-route', model: 'work-model', reasoningEffort: 'off' } });
  t.after(() => h.cleanup());
  const { workerId, completeWorker } = await h.submit();
  completeWorker();
  await h.routes.onEnd(workerId);
  await h.routes.onEnd(workerId);
  assert.equal(h.state.followups.length, 1, 'one natural report notice is queued for the original Chat');
  assert.equal(h.state.receipts.length, 0, 'no technical receipt is emitted before the natural report');
  assert.equal(h.state.budgetReviewCalls.length, 1);
  assert.equal(h.state.budgetReviewCalls[0].selection.model, 'work-model');
  const text = h.state.followups[0].content[0].text;
  assert.match(text, /已完成检查，共核对 3 个文件。/);
  assert.match(text, /"status":"completed"/);
  const row = (await h.routes.index.list())[0];
  assert.equal(row.reviewMode, 'model');
  assert.equal(row.review, 'queued');
});

// Crash-window recovery: an admission may have crashed before/after enqueue. A
// stable native event cut plus live empty queue is required to fall back; never
// spend another model call for a pending/queued review. Positive native reply
// always wins, and independent results may share one completed Chat turn.
const nativeReviewNotice=(seq,id)=>({seq,type:'user/message',data:{id,source:{kind:'plugin:dsh-go-bridge',form:'notice'}}});
const nativeReviewStart=(seq,turn=7)=>({seq,type:'turn/start',data:{turn}});
const nativeReviewEnd=(seq,turn=7,kind='completed')=>({seq,type:'turn/end',data:{turn,reason:{kind}}});
const nativeReviewAnswer=(seq,id,turn=7)=>({seq,type:'assistant/message',data:{turn,message:{id,role:'assistant',content:[{type:'text',text:'两个执行结果分别核对。'}]}}});
function ownerIdle(h,cursor,extra={}) {
  const state=h.services.sessionController.state;
  h.services.sessionController.state=async(req)=>req?.sessionId==='owner'?{active:true,running:false,queue:[],pendingInput:[],cursor,...extra}:state(req);
}
async function seededReview(t,{state='pending',id='lost-review-id',...opts}={}){
  const h=await harness({summary:'复杂结果：'+ '各项合成证据。'.repeat(130),...opts});t.after(()=>h.cleanup());
  const s=await h.submit();s.completeWorker();
  await h.routes.index.mutate(d=>{Object.assign(d.tasks[0],{review:state,reviewId:id,reviewMode:'model',reviewAnchorSeq:-1});return true;});
  return h;
}
test('crashed pending model review recovers a native receipt exactly once with no second budget request',async t=>{
  const h=await seededReview(t);ownerIdle(h,0);
  await h.routes.retryReviews();
  let row=(await h.routes.index.list())[0];
  assert.equal(row.review,'delivered');assert.equal(row.reviewMode,'receipt');assert.equal(row.reviewBlockedReason,'review_interrupted');
  assert.equal(h.state.receipts.length,1);assert.equal(h.state.receipts[0].data.verified,false);
  assert.equal(h.state.followups.length,0);assert.equal(h.state.budgetReviewCalls.length,0);
  await h.routes.retryReviews();assert.equal(h.state.receipts.length,1);
});
test('pending native queue, running agent or changing event cut never authorizes replay or fallback; actual terminal reply wins',async t=>{
  const h=await seededReview(t);
  for(const extra of [{queue:[{id:'lost-review-id',placement:'queued',content:[]}]},{running:true},{pendingInput:['approval']},{cursor:99}]){
    ownerIdle(h,0,extra);await h.routes.retryReviews();assert.equal((await h.routes.index.list())[0].review,'pending');assert.equal(h.state.receipts.length,0);
  }
  h.state.chatEvents=[nativeReviewStart(1),nativeReviewNotice(2,'lost-review-id'),nativeReviewAnswer(3,'actual-answer'),nativeReviewEnd(4)];ownerIdle(h,4);
  await h.routes.retryReviews();const row=(await h.routes.index.list())[0];assert.equal(row.review,'delivered');assert.equal(row.deliveredMessageId,'actual-answer');assert.equal(h.state.receipts.length,0);assert.equal(h.state.followups.length,0);
});
test('queued notice that ended without a final reply recovers original Work receipt instead of hanging or inventing success',async t=>{
  const h=await seededReview(t,{state:'queued'});h.state.chatEvents=[nativeReviewStart(1),nativeReviewNotice(2,'lost-review-id'),nativeReviewEnd(3,7,'error')];ownerIdle(h,3);
  await h.routes.retryReviews();const row=(await h.routes.index.list())[0];assert.equal(row.review,'delivered');assert.equal(row.reviewBlockedReason,'review_interrupted');assert.equal(h.state.receipts.length,1);assert.equal(h.state.budgetReviewCalls.length,0);
});
test('long history recovery pins native cursor and pages back to exact review anchor; incomplete scan cannot prove absence',async t=>{
  const h=await seededReview(t);await h.routes.index.mutate(d=>{d.tasks[0].reviewAnchorSeq=70;return true;});
  const original=h.services.sessionController.events;
  const requests=[];let incomplete=true;
  const all=Array.from({length:141},(_,seq)=>({seq,type:'other',data:{}}));
  h.services.sessionController.events=async(req)=>{
    if(req.address?.sessionId!=='owner')return original(req);
    requests.push(req);if(incomplete&&req.beforeSeq!=null)throw Error('native history temporarily unreadable');
    const end=req.beforeSeq??141;const first=Math.max(0,end-60);
    return {cursor:140,records:all.slice(first,end).map(event=>({event})),hasMore:first>0};
  };
  ownerIdle(h,140);await h.routes.retryReviews();assert.equal((await h.routes.index.list())[0].review,'pending');assert.equal(h.state.receipts.length,0);
  incomplete=false;await h.routes.retryReviews();assert.equal((await h.routes.index.list())[0].review,'delivered');assert.equal(h.state.receipts.length,1);
  assert.ok(requests.some(r=>r.beforeSeq===81&&r.throughSeq===140));assert.equal(h.state.budgetReviewCalls.length,0);
});
test('coalesced native review notices use one real chat answer only when both belong to this Chat',async t=>{
  const h=await seededReview(t,{state:'queued',id:'review-a'});
  await h.routes.index.mutate(d=>{d.tasks.push({...structuredClone(d.tasks[0]),key:'fixture-second',taskId:'fixture-b',review:'pending',reviewId:'review-b'});return true;});
  h.state.chatEvents=[nativeReviewStart(1),nativeReviewNotice(2,'review-a'),nativeReviewNotice(3,'review-b'),nativeReviewAnswer(4,'combined-answer'),nativeReviewEnd(5)];ownerIdle(h,5);
  const out=await h.routes.reconcileChatReviews('owner');assert.equal(out.delivered,2);
  const rows=await h.routes.index.list();assert.ok(rows.every(r=>r.review==='delivered'&&r.deliveredMessageId==='combined-answer'));assert.equal(h.state.receipts.length,0);
});
test('concurrent retry cannot mistake in-flight budget admission for crashed pending review',async t=>{
  let release;let entered;const waiting=new Promise(r=>{release=r;});const started=new Promise(r=>{entered=r;});
  const h=await harness({summary:'详细合成结论：'+ '原始依据。'.repeat(150),budgetReview:()=>{entered();return waiting;}});t.after(()=>h.cleanup());
  const s=await h.submit();s.completeWorker();ownerIdle(h,0);
  const admission=h.routes.onEnd(s.workerId);await started;
  assert.equal((await h.routes.index.list())[0].review,'pending');await h.routes.retryReviews();assert.equal((await h.routes.index.list())[0].review,'pending');assert.equal(h.state.receipts.length,0);
  release(true);await admission;assert.equal((await h.routes.index.list())[0].review,'queued');assert.equal(h.state.followups.length,1);assert.equal(h.state.budgetReviewCalls.length,1);
});

test('native managed review keeps original growth purpose, current Chat model, and exact index provenance',async t=>{
  const selection={provider:'custom-go',model:'chat-main',reasoningEffort:'off'};
  const h=await harness({summary:'合成蓝色资料已回读核实。',chatModel:selection});t.after(()=>h.cleanup());
  const s=await h.submit();s.completeWorker();
  await h.routes.index.mutate(d=>{d.tasks[0].growthSnapshotId='growth-owner-approved';return true;});
  const entries=[];
  Object.assign(h.services.zyResearchBudget,{
    nativeReviewBudget:true,
    routes:(_id,context)=>context?.purpose==='growth'?[
      {provider:selection.provider,model:selection.model,efforts:['off'],meteredGrant:true,grantId:'approved-growth'}]:[],
    isAuthorized:(s,context)=>JSON.stringify(s)===JSON.stringify(selection)&&context?.purpose==='growth',
    review:(id,s,context)=>{entries.push({id,s,context});return true;},
  });
  await h.routes.onEnd(s.workerId);
  const [msg]=h.state.followups,[entry]=entries;
  assert.equal(h.state.followups.length,1);
  assert.match(msg.id,/^zy-review-[\da-f-]{36}$/);
  assert.deepEqual(entry,{id:s.taskId,s:selection,context:{purpose:'growth',requestId:s.row.requestId,reviewId:msg.id,sessionId:'owner'}});
  const [row]=await h.routes.index.list();
  assert.equal(row.reviewMode,'model');assert.equal(row.review,'queued');
  assert.deepEqual(row.reviewBudget,{reviewId:msg.id,selection,purpose:'growth'});
  assert.deepEqual(await h.routes.index.byBudgetReviews('owner',[msg.id]),
    [{reviewId:msg.id,requestId:s.row.requestId,taskId:s.taskId,selection,purpose:'growth'}]);
  assert.deepEqual(await h.routes.index.byBudgetReviews('other-owner',[msg.id]),[]);
  assert.deepEqual(await h.routes.index.byBudgetReviews('owner',['unknown']),[]);
  assert.deepEqual(h.owner.model.current(),selection);
  await h.routes.onEnd(s.workerId);assert.equal(entries.length,1);
});

test('fallback-only authorization cannot fund natural report in the original main Chat',async t=>{
  const selection={provider:'custom-go',model:'chat-main',reasoningEffort:'off'};
  const h=await harness({summary:'已完成合成文件读取。',chatModel:selection});t.after(()=>h.cleanup());
  const s=await h.submit();s.completeWorker();
  await h.routes.index.mutate(d=>{d.tasks[0].recoveryParentTaskId='original-work';return true;});
  const queries=[];
  Object.assign(h.services.zyResearchBudget,{
    nativeReviewBudget:true,
    routes:(_id,o)=>{queries.push(o?.purpose);return o?.purpose==='work-fallback'?[
      {provider:selection.provider,model:selection.model,efforts:['off'],meteredGrant:true,grantId:'fallback-only'}]:[];},
    isAuthorized:(_s,o)=>o?.purpose==='work-fallback',
    review:()=>assert.fail('must not borrow recovery budget for main Chat'),
  });
  await h.routes.onEnd(s.workerId);
  assert.deepEqual(queries,['work']);assert.equal(h.state.followups.length,0);
  assert.equal(h.state.receipts.length,1);
  assert.equal((await h.routes.index.list())[0].reviewMode,'receipt');
});

test('native receipt remains unconfirmed until actual flush, retries exact log without second append or review',async t=>{
  const h=await harness({summary:'原生只读报告。'});
  t.after(()=>h.cleanup());
  let durable=false, flushes=0;
  const s=await h.submit({requestId:'receipt-flush-boundary'});
  s.completeWorker();
  h.services.sessions={flush:async session=>{assert.equal(session,h.owner.session);flushes++;return durable;}};
  await h.routes.onEnd(s.workerId);
  let row=await h.routes.index.get(s.row.key);
  assert.equal(row.review,'blocked');
  assert.equal(row.receiptDelivered,undefined);
  assert.equal(row.receiptUnconfirmed,true);
  assert.equal(h.state.receipts.length,1);
  await h.routes.retryReviews();
  assert.equal(h.state.receipts.length,1);
  assert.equal((await h.routes.index.get(s.row.key)).review,'blocked');
  durable=true;
  await h.routes.retryReviews();
  row=await h.routes.index.get(s.row.key);
  assert.equal(row.review,'delivered');
  assert.equal(row.receiptDelivered,true);
  assert.equal(row.deliveredEventSeq,h.state.receipts[0].seq);
  assert.equal(h.state.receipts.length,1);
  assert.equal(h.state.followups.length,0);
  assert.ok(flushes>=3);
});

test('plan verdict must not label a changed or missing artifact as fully verified on return',()=>{
  const row={plan:{stopReason:'verified',steps:[{proof:'artifact',status:'verified'}]},
    executionEvidence:{coverage:'complete',facts:[],limitations:['durable-file-mismatch']}};
  const view={status:'completed',receipt:{summary:'原文件已写入。'}};
  const state=deriveReceiptState(row,view);
  assert.equal(state.verified,false);
  assert.equal(state.state,'unverified');
  assert.equal(state.verificationLevel,'plan-unverified');
  const data=buildReceiptData({row,view,receiptState:state,reviewId:'rcpt-proof'});
  assert.equal(data.verification.planVerified,false);
  assert.equal(data.verified,false);
  assert.deepEqual(data.executionEvidence.limitations,['durable-file-mismatch']);
});
