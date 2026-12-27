// Review/receipt delivery tests for the field P0: Chat model differs from the task's authorized
// Work route, so model review admission is rejected; deterministic native receipts must still
// reach the same Chat with a stable reviewBlockedReason and zero extra model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMuseTaskRoutes, MUSE_TASKS_PATH } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import { deriveReceiptState, RECEIPT_EVENT_TYPE, REVIEW_BLOCKED_REASONS } from '../bridge/dsh-go-bridge/lib/companion/control-review.js';

const signal = () => new AbortController().signal;

function harness({ agentActive = true, budgetReview = () => true, summary = '已完成检查。', turnOutcome = 'completed', writer = true, chatModel = { provider: 'custom-go', model: 'chat-main', reasoningEffort: 'off' } } = {}) {
  const rootPromise = mkdtemp(join(tmpdir(), 'muse-review-'));
  return rootPromise.then((root) => {
    const owner = { id: 'owner', session: { id: 'owner', header: { cwd: '/owner-ws' } } };
    const worker = { id: 'worker-1', session: { header: { cwd: '/owner-ws' } }, model: { current: () => ({ provider: 'muse-route', model: 'work-model', reasoningEffort: 'off' }) } };
    const state = { followups: [], receipts: [], budgetReviewCalls: [], seq: 10, agentActive, chatModel: { ...chatModel }, reviewed: [], events: [], chatEvents: [] };
    owner.model = { current: () => state.chatModel };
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
    if (writer) services.zyTaskReceiptWriter = ({ session, type, data }) => { state.receipts.push({ session, type, data }); return state.seq += 1; };
    const ctl = {
      async create() { return { sessionId: worker.id }; },
      async resolveAgent() { return { agent: worker }; },
      async prompt() { return { accepted: true }; },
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
        { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', rpcId: state.promptId }, content: [] }] } },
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
      }, () => true, signal());
      const ack = JSON.parse(out);
      const [row] = await routes.index.list();
      state.promptId = row.work.promptRequestId;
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

  // 4) Plan state projection: verified vs missing evidence vs failed.
  assert.equal(deriveReceiptState({ plan: { stopReason: 'verified' } }, { status: 'completed' }).state, 'verified');
  assert.equal(deriveReceiptState({ plan: { stopReason: 'verified' } }, { status: 'completed' }).verified, true);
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
  h6.services.zyTaskReceiptWriter = ({ session, type, data }) => { h6.state.receipts.push({ session, type, data }); return 99; };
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
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', rpcId: (await h.routes.index.list())[0].work.promptRequestId }, content: [] }] } },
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
