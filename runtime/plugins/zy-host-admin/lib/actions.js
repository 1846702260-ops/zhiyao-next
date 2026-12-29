import { OWNER_BUDGET_PATH, OWNER_BUDGET_ACTIONS, OWNER_BUDGET_GRANT, OWNER_BUDGET_REVOKE, readOwnerBudget, normalizeOwnerBudgetInput, listedBudgetSelection, ownerBudgetPlan, reconcileOwnerBudget } from './owner-budget.js';
import { readOwnerPolicy, publicOwnerPolicy, normalizeOwnerPolicyInput, ownerPolicyValue, OWNER_POLICY_PATH } from './owner-policy.js';
import { LEARNING_ACTION, readMemoryLearning, memoryLearningVersion, memoryLearningPlan, validLearningRequest } from './memory-learning.js';
import { randomBytes, createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  BACKUP_KINDS, appendAudit, BackupError, createBackup, preflightRestore,
  readBackupSummary, readRestoreCompletion, restoreIsolated, restoreRoot, verifyBackup,
} from './backup.js';
import { describeSettings, publicTrace, traceVersion } from './sections.js';
import { getScopedTrace, resolveMemosSubject } from './subject.js';
import { iso, sha256, truncate } from './util.js';

export const ACTIONS = Object.freeze([
  'growth.set-mode',
  'growth.set-approvals',
  'growth.set-model',
  'growth.set-budget',
  'growth.emergency-stop',
  'growth.resume',
  'task.cancel',
  'memory.update',
  'memory.delete',
  LEARNING_ACTION,
  'settings.update',
  'policy.update',
  ...OWNER_BUDGET_ACTIONS,
  'backup.create',
  'backup.verify',
  'backup.restore-preflight',
  'backup.restore-isolated',
]);

// Read-only actions do not need a durable receipt and must keep working even when the
// idempotency ledger is degraded (corrupt/unwritable). Everything else can have side effects
// and is refused before execution until the ledger is healthy again.
const PURE_ACTIONS = new Set(['backup.verify', 'backup.restore-preflight']);
// Serialize distinct learning writes within this host-admin handler. Native
// local Viewer is an external writer; fresh before/after reads detect observed
// conflicts but we do not claim native PATCH supports transactional CAS.
const learningLocks = new WeakMap();
async function serializedLearning(ctx, work) {
  const key=ctx.inflight;
  const before=learningLocks.get(key)??Promise.resolve();
  let unlock; const own=new Promise(resolve=>{unlock=resolve;});
  const tail=before.then(()=>own);learningLocks.set(key,tail);
  await before;
  try { return await work(); } finally { unlock();if(learningLocks.get(key)===tail)learningLocks.delete(key); }
}
const SCHEDULE_MODES = ['off', 'eco', 'balanced', 'active', 'custom'];
const APPROVAL_KEYS = ['paidModel', 'unknownCost', 'externalSideEffects', 'unattendedRun', 'majorUpdates'];
const BUDGET_KEYS = ['maxModelUnitsPerDay', 'maxRunsPerDay', 'maxItemsPerRun', 'maxReads', 'maxQueries', 'maxRemindersPerDay'];
const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;
const BACKUP_ID = /^bk-\d{8}-\d{6}-[a-f0-9]{6}$/;
const TERMINAL_TASK = ['completed', 'failed', 'stopped', 'cancelled'];
const TASK_ID = /^muse-[A-Za-z0-9_-]{8,120}$/;
const MEMORY_ID = /^[A-Za-z0-9_-]{6,80}$/;

function fail(status, code, message, extra = {}) {
  return { status, body: { v: 1, error: { code, message, ...extra } } };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

function valueHash(value) {
  return sha256(canonical(value));
}

function bodyFingerprint(action, body) {
  const { requestId, ...rest } = body;
  return sha256(canonical({ action, rest }));
}

export function actionFingerprint(action, body) {
  return bodyFingerprint(action, body);
}

function bridgeError(response, fallbackStatus = 502) {
  const status = response.status >= 400 && response.status < 500 ? response.status : fallbackStatus;
  const detail = response.error ?? response.data?.error?.message ?? response.data?.error ?? 'bridge request failed';
  return fail(status, 'native-bridge-error', String(detail));
}

async function readSchedule(ctx) {
  try {
    const response = await ctx.bridge.get('/v1/zy/schedule', { timeoutMs: 8000 });
    if (response.status !== 200 || !response.data?.schedule) return { ok: false, response };
    return { ok: true, schedule: response.data.schedule };
  } catch (error) {
    return { ok: false, response: { status: 0, error: error?.message ?? 'bridge unreachable' } };
  }
}

async function readTask(ctx, taskId) {
  try {
    const response = await ctx.bridge.get(`/v1/muse/tasks/${encodeURIComponent(taskId)}`, { timeoutMs: 8000 });
    if (response.status !== 200 || !response.data?.task) return { ok: false, response };
    return { ok: true, task: response.data.task };
  } catch (error) {
    return { ok: false, response: { status: 0, error: error?.message ?? 'bridge unreachable' } };
  }
}

function failFromSubject(subject) {
  if (subject.kind === 'auth-required') return fail(503, 'memory-auth-required', 'MemOS 已启用认证，宿主侧没有会话');
  if (subject.kind === 'subject-unknown') return fail(409, 'memory-subject-unknown', subject.error ?? 'MemOS 主体未知');
  return fail(503, 'memory-unavailable', subject.error ?? 'MemOS 不可达');
}

function normalizeTags(tags) {
  return [...new Set(tags)].sort();
}

function memoryField(key, value) {
  if (key === 'tags') return Array.isArray(value) ? normalizeTags(value.filter((tag) => typeof tag === 'string')) : value;
  return value;
}

function approvalsSnapshot(approvals) {
  const out = {};
  for (const key of APPROVAL_KEYS) out[key] = Boolean(approvals?.[key]);
  return out;
}

function safeResult(action, readback = {}) {
  switch (action) {
    case 'backup.create': return { backup: readback.backup };
    case 'backup.verify': return { verification: readback.verification };
    case 'backup.restore-preflight': return { preflight: readback.preflight };
    case 'backup.restore-isolated': return { restore: readback.restore };
    case 'memory.update': return { id: readback.entry?.id, verified: readback.verified === true };
    case 'memory.delete': return { id: readback.id, deleted: true, readback: { status: 404 }, verified: readback.verified === true };
    case LEARNING_ACTION: return { version: readback.version, configurationSaved: true, restartRequired: true, verified: readback.verified === true };
    case 'policy.update': return { revision: readback.revision, verified: readback.verified === true };
    case OWNER_BUDGET_GRANT:
    case OWNER_BUDGET_REVOKE: return {revision:readback.revision,grantId:readback.grantId,status:readback.status,verified:readback.verified===true};
    case 'settings.update': return { ns: readback.ns, revision: readback.revision, verified: readback.verified === true };
    case 'task.cancel': return { task: readback.task, cancelRequested: true, verified: readback.verified === true };
    default: return { verified: readback?.verified === true };
  }
}

function replayResponse(action, stored) {
  return { status: 200, body: { v: 1, action, ok: true, generatedAt: iso(), idempotent: true, readback: stored } };
}

function storeFailure(error) {
  const code = typeof error?.code === 'string' && error.code.startsWith('idempotency-') ? error.code : 'idempotency-unavailable';
  const extra = { degraded: true };
  if (Number.isInteger(error?.details?.limit)) { extra.limit = error.details.limit; extra.inFlight = error.details.inFlight ?? null; }
  return fail(503, code, truncate(error?.message ?? '幂等记录不可用，已拒绝副作用操作', 300), extra);
}

export async function runAction(ctx, body) {
  const action = body.action;
  if (typeof action !== 'string' || !ACTIONS.includes(action)) return fail(400, 'unknown-action', '不允许的动作');
  if (OWNER_BUDGET_ACTIONS.includes(action) && !normalizeOwnerBudgetInput(body)) return fail(400,'invalid-owner-budget','模型授权需要明确确认、有效期、调用上限、批准用途及原生模型；不接受凭据或额外字段');
  if (action===LEARNING_ACTION && !validLearningRequest(body)) return fail(400,'invalid-learning-settings','只允许明确确认的模式、独立模型及安全连接参数；不接收密钥或任意配置字段');
  const requestId = body.requestId ?? ctx.req.headers['idempotency-key'];
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return fail(400, 'invalid-request-id', 'requestId 必填（8–128 位 A-Za-z0-9_-）');

  const store = ctx.idempotency;
  const inflight = ctx.inflight;
  const key = `${ctx.ownerId}:${requestId}`;
  const fingerprint = bodyFingerprint(action, body);

  if (PURE_ACTIONS.has(action)) {
    try {
      const result = await executeAction(ctx, action, body, { plan: null, async setPlan() { throw new Error('pure action must not set a plan'); } });
      appendAudit(ctx.dshHome, { action, ok: result.status < 400, ...(result.status >= 400 ? { code: result.body?.error?.code ?? 'error' } : {}) });
      return result;
    } catch (error) {
      if (error instanceof BackupError) {
        appendAudit(ctx.dshHome, { action, ok: false, code: error.code });
        return fail(error.status, error.code, error.message);
      }
      appendAudit(ctx.dshHome, { action, ok: false, code: 'action-failed' });
      return fail(500, 'action-failed', truncate(error?.message ?? 'action failed', 300));
    }
  }

  const pending = inflight.get(key);
  if (pending) {
    if (pending.fingerprint !== fingerprint) return fail(409, 'idempotency-key-reused', '同一 requestId 已用于不同请求');
    const result = await pending.promise;
    if (result && result.status >= 200 && result.status < 300) {
      return { status: result.status, body: { ...result.body, idempotent: true } };
    }
    return result;
  }

  let settle;
  const promise = new Promise((resolve) => { settle = resolve; });
  const slot = { fingerprint, promise };
  inflight.set(key, slot);
  let result;
  try {
    result = action===LEARNING_ACTION
      ? await serializedLearning(ctx,()=>executeWithStore(ctx, store, key, action, body, fingerprint))
      : await executeWithStore(ctx, store, key, action, body, fingerprint);
  } catch (error) {
    result = fail(500, 'action-failed', truncate(error?.message ?? 'action failed', 300));
  } finally {
    inflight.delete(key);
  }
  settle(result);
  return result;
}

async function executeWithStore(ctx, store, key, action, body, fingerprint) {
  try {
    await store.ensureReady();
  } catch (error) {
    appendAudit(ctx.dshHome, { action, ok: false, code: error?.code ?? 'idempotency-store-degraded' });
    return storeFailure(error);
  }
  let existing;
  try {
    existing = await store.get(key);
  } catch (error) {
    appendAudit(ctx.dshHome, { action, ok: false, code: error?.code ?? 'idempotency-store-degraded' });
    return storeFailure(error);
  }
  if (existing) {
    if (existing.fingerprint !== fingerprint) return fail(409, 'idempotency-key-reused', '同一 requestId 已用于不同请求');
    if (existing.state === 'done') return replayResponse(action, existing.result);
    if (existing.state === 'in-flight') {
      // A persisted in-flight entry without a live singleflight slot means the process
      // stopped/uncertain after planning; reconcile against real state before any replay.
      const reconciled = await reconcileAction(ctx, action, existing);
      if (reconciled.kind === 'done') {
        try {
          await store.finish(key, reconciled.result);
        } catch (error) {
          appendAudit(ctx.dshHome, { action, ok: false, code: 'idempotency-finish-failed' });
          return fail(503, 'idempotency-finish-failed', '动作已执行，但受理结果未能持久化，结果未知；请用同一 requestId 重试核对', { reconcileRequired: true, degraded: true, reason: error?.message ?? null });
        }
        return replayResponse(action, reconciled.result);
      }
      if (reconciled.kind === 'unknown') {
        appendAudit(ctx.dshHome, { action, ok: false, code: 'outcome-unknown' });
        return fail(409, 'outcome-unknown', '上次操作结果未知，已拒绝盲目重放；请核对当前状态后再操作');
      }
      if (reconciled.kind === 'conflict') return fail(409, 'version-conflict', reconciled.message ?? '状态已变化，请刷新后重试');
      // kind === 'retry': proceed with the same persisted entry (same key).
    }
  } else {
    try {
      await store.begin(key, { action, fingerprint });
    } catch (error) {
      appendAudit(ctx.dshHome, { action, ok: false, code: error?.code ?? 'idempotency-persist-failed' });
      return storeFailure(error);
    }
  }

  const state = { plan: existing?.plan ?? null, planSet: existing?.plan !== undefined };
  const editor = {
    get plan() { return state.plan; },
    async setPlan(plan) { await store.setPlan(key, plan); state.plan = plan; state.planSet = true; },
  };

  try {
    const result = await executeAction(ctx, action, body, editor);
    if (result.status >= 200 && result.status < 300) {
      const safe = safeResult(action, result.body?.readback ?? {});
      try {
        await store.finish(key, safe);
      } catch (error) {
        appendAudit(ctx.dshHome, { action, ok: false, code: 'idempotency-finish-failed' });
        return fail(503, 'idempotency-finish-failed', '动作已执行，但受理结果未能持久化，结果未知；请用同一 requestId 重试核对', { reconcileRequired: true, degraded: true, reason: error?.message ?? null });
      }
      appendAudit(ctx.dshHome, { action, ok: true });
      return result;
    }
    if (result.status >= 500 && state.planSet) {
      // Keep the receipt/plan in-flight so a retry reconciles instead of blindly replaying.
      appendAudit(ctx.dshHome, { action, ok: false, code: result.body?.error?.code ?? 'error' });
      return result;
    }
    try { await store.remove(key); } catch { /* keep the original definite error; the store stays degraded for the next attempt */ }
    appendAudit(ctx.dshHome, { action, ok: false, code: result.body?.error?.code ?? 'error' });
    return result;
  } catch (error) {
    if (error?.idempotency === true || (typeof error?.code === 'string' && error.code.startsWith('idempotency-'))) {
      // setPlan failed before any side effect (planSet is only set after a durable write).
      if (!state.planSet) { try { await store.remove(key); } catch { /* best effort */ } }
      appendAudit(ctx.dshHome, { action, ok: false, code: error.code ?? 'idempotency-store-degraded' });
      return storeFailure(error);
    }
    if (error instanceof BackupError) {
      appendAudit(ctx.dshHome, { action, ok: false, code: error.code });
      if (error.definite || !state.planSet) { try { await store.remove(key); } catch { /* next retry is blocked by the degraded store */ } }
      return fail(error.status, error.code, error.message);
    }
    appendAudit(ctx.dshHome, { action, ok: false, code: 'action-failed' });
    if (!state.planSet) { try { await store.remove(key); } catch { /* next retry is blocked by the degraded store */ } }
    return fail(500, 'action-failed', truncate(error?.message ?? 'action failed', 300));
  }
}

async function reconcileAction(ctx, action, entry) {
  const plan = entry?.plan;
  try {
    // A plan is persisted before any side effect starts, so a missing plan means the action
    // never reached its mutation and is safe to execute again.
    if (!plan) return { kind: 'retry' };
    if (action === 'memory.update') {
      if (!plan?.id || !plan.targetHashes) return { kind: 'unknown' };
      const subject = await resolveMemosSubject(ctx.memos);
      if (!subject.ok) return { kind: 'unknown' };
      const got = await getScopedTrace(ctx.memos, subject, plan.id);
      if (!got.ok) return { kind: 'unknown' };
      const matches = Object.entries(plan.targetHashes).every(([field, hash]) => valueHash(memoryField(field, got.trace[field])) === hash);
      if (matches) return { kind: 'done', result: { id: plan.id, verified: true } };
      if (traceVersion(got.trace) === plan.expectedVersion) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'memory.delete') {
      if (!plan?.id) return { kind: 'unknown' };
      const subject = await resolveMemosSubject(ctx.memos);
      if (!subject.ok) return { kind: 'unknown' };
      const got = await getScopedTrace(ctx.memos, subject, plan.id);
      if (got.kind === 'not-found') return { kind: 'done', result: { id: plan.id, deleted: true, readback: { status: 404 }, verified: true } };
      if (got.ok && traceVersion(got.trace) === plan.expectedVersion) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === LEARNING_ACTION) {
      if(!plan?.baseHash||!plan.targetHash)return {kind:'unknown'};
      const read=await readMemoryLearning(ctx);if(!read.ok)return {kind:'unknown'};
      const version=memoryLearningVersion(read.setting);
      if(version===plan.targetHash)return {kind:'done',result:{version,configurationSaved:true,restartRequired:true,verified:true}};
      if(version===plan.baseHash)return {kind:'retry'};
      return {kind:'unknown'};
    }
    if (OWNER_BUDGET_ACTIONS.includes(action)) {
      const read=await readOwnerBudget(ctx);
      return read.ok?reconcileOwnerBudget(plan,read.budget):{kind:'unknown'};
    }
    if (action === 'policy.update') {
      if (!Number.isSafeInteger(plan.expectedRevision) || !plan.targetHash || !plan.baseHash) return { kind: 'unknown' };
      const read = await readOwnerPolicy(ctx);
      if (!read.ok) return { kind: 'unknown' };
      const hash = valueHash(ownerPolicyValue(read.policy));
      if (read.policy.revision === plan.expectedRevision + 1 && hash === plan.targetHash) {
        return { kind: 'done', result: { revision: read.policy.revision, verified: true } };
      }
      if (read.policy.revision === plan.expectedRevision && hash === plan.baseHash) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'settings.update') {
      if (!plan?.ns || !plan.targetHashes) return { kind: 'unknown' };
      const described = describeSettings(ctx.webCtx);
      const descriptor = described.items.find((item) => item.ns === plan.ns);
      if (!descriptor) return { kind: 'unknown' };
      const matches = Object.entries(plan.targetHashes).every(([field, hash]) => valueHash(descriptor.value?.[field]) === hash);
      if (matches) return { kind: 'done', result: { ns: plan.ns, revision: descriptor.revision, verified: true } };
      if (descriptor.revision === plan.expectedRevision) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'growth.set-mode') {
      if (!plan?.mode) return { kind: 'unknown' };
      const read = await readSchedule(ctx);
      if (!read.ok) return { kind: 'unknown' };
      if (read.schedule.mode === plan.mode) return { kind: 'done', result: { verified: true } };
      if (read.schedule.mode === plan.expectedMode) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'growth.set-approvals') {
      if (!plan?.patch || !plan?.expected) return { kind: 'unknown' };
      const read = await readSchedule(ctx);
      if (!read.ok) return { kind: 'unknown' };
      const current = approvalsSnapshot(read.schedule.approvals);
      const targetOk = Object.entries(plan.patch).every(([key, value]) => current[key] === Boolean(value));
      if (targetOk) return { kind: 'done', result: { verified: true } };
      const expectedOk = APPROVAL_KEYS.every((key) => current[key] === Boolean(plan.expected[key]));
      if (expectedOk) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'growth.emergency-stop' || action === 'growth.resume') {
      const read = await readSchedule(ctx);
      if (!read.ok) return { kind: 'unknown' };
      const target = action === 'growth.emergency-stop';
      if (read.schedule.emergencyStopped === target) return { kind: 'done', result: { verified: true } };
      return { kind: 'retry' };
    }
    if (action === 'growth.set-model') {
      if (!Object.hasOwn(plan ?? {}, 'selection')) return { kind: 'unknown' };
      const read = await readSchedule(ctx);
      if (!read.ok) return { kind: 'unknown' };
      const current = read.schedule.growthModelSelection ?? null;
      if (canonical(current) === canonical(plan.selection)) return { kind: 'done', result: { verified: true } };
      if (canonical(current) === canonical(plan.expectedSelection)) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'growth.set-budget') {
      if (!plan?.budget) return { kind: 'unknown' };
      const read = await readSchedule(ctx);
      if (!read.ok) return { kind: 'unknown' };
      const budget = read.schedule.budget ?? {};
      const targetOk = Object.entries(plan.budget).every(([key, value]) => budget[key] === value);
      if (targetOk) return { kind: 'done', result: { verified: true } };
      const expectedOk = Object.entries(plan.expected ?? {}).every(([key, value]) => budget[key] === value);
      if (expectedOk) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'task.cancel') {
      if (!plan?.taskId) return { kind: 'unknown' };
      const read = await readTask(ctx, plan.taskId);
      if (!read.ok) return { kind: 'unknown' };
      if (TERMINAL_TASK.includes(read.task.status)) {
        return { kind: 'done', result: { task: { taskId: plan.taskId, status: read.task.status, outcome: read.task.outcome ?? null, detail: read.task.detail ?? null }, cancelRequested: true, verified: true } };
      }
      if (read.task.status === plan.expectedStatus) return { kind: 'retry' };
      return { kind: 'unknown' };
    }
    if (action === 'backup.create') {
      if (!plan?.backupId) return { kind: 'unknown' };
      const summary = await readBackupSummary(ctx.dshHome, plan.backupId);
      if (summary) return { kind: 'done', result: { backup: summary, verified: false } };
      return { kind: 'retry' };
    }
    if (action === 'backup.restore-isolated') {
      if (!plan?.restoreDir || !plan?.backupId) return { kind: 'unknown' };
      const completion = await readRestoreCompletion(ctx.dshHome, plan.restoreDir);
      if (!completion || completion.id !== plan.backupId) return { kind: 'retry' };
      return {
        kind: 'done',
        result: {
          restore: {
            ok: completion.mismatches?.length === 0, id: plan.backupId, stage: 'restore-isolated',
            restoreDir: plan.restoreDir, dshHome: join(plan.restoreDir, 'dsh-home'),
            memoryExport: completion.memoryExport ? join(plan.restoreDir, completion.memoryExport) : null,
            restoredFiles: completion.restoredFiles, verifiedFiles: completion.verifiedFiles,
            mismatches: completion.mismatches ?? [], profileDirs: completion.profileDirs ?? [],
          },
        },
      };
    }
    // Pure read/verify actions: safe to execute again.
    return { kind: 'retry' };
  } catch {
    return { kind: 'unknown' };
  }
}

async function executeAction(ctx, action, body, state) {
  const ok = (data) => ({ status: 200, body: { v: 1, action, ok: true, generatedAt: iso(), readback: data } });
  const scheduleReadback = async () => {
    const read = await readSchedule(ctx);
    if (!read.ok) return null;
    return read.schedule;
  };

  if (action === 'growth.emergency-stop') {
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : '';
    await state.setPlan({ target: true });
    const response = await ctx.bridge.post('/v1/zy/schedule/stop', { reason }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const schedule = await scheduleReadback();
    if (!schedule) return fail(502, 'readback-failed', '急停已提交但回读失败');
    if (schedule.emergencyStopped !== true) return fail(502, 'readback-mismatch', '急停后回读未显示 emergencyStopped');
    return ok({ schedule, verified: true });
  }

  if (action === 'growth.resume') {
    await state.setPlan({ target: false });
    const response = await ctx.bridge.post('/v1/zy/schedule/resume', {}, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const schedule = await scheduleReadback();
    if (!schedule) return fail(502, 'readback-failed', '恢复已提交但回读失败');
    if (schedule.emergencyStopped === true) return fail(502, 'readback-mismatch', '恢复后回读仍为紧急停止');
    return ok({ schedule, verified: true });
  }

  if (action === 'growth.set-mode') {
    const { mode, expectedMode } = body;
    if (!SCHEDULE_MODES.includes(mode)) return fail(400, 'invalid-mode', `mode 必须是 ${SCHEDULE_MODES.join('/')}`);
    const before = await readSchedule(ctx);
    if (!before.ok) return fail(502, 'schedule-unavailable', '无法读取当前调度');
    if (before.schedule.mode !== expectedMode) return fail(409, 'version-conflict', '调度模式已变化，请刷新后重试', { actual: before.schedule.mode });
    if (before.schedule.emergencyStopped === true && mode !== 'off') return fail(409, 'emergency-stopped', '紧急停止中，请先恢复或保持 off');
    await state.setPlan({ mode, expectedMode });
    const response = await ctx.bridge.put('/v1/zy/schedule', { mode }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const schedule = await scheduleReadback();
    if (!schedule) return fail(502, 'readback-failed', '模式已提交但回读失败');
    if (schedule.mode !== mode) return fail(502, 'readback-mismatch', '模式回读不一致');
    return ok({ schedule, verified: true });
  }

  if (action === 'growth.set-approvals') {
    const patch = body.approvals;
    const expected = body.expected;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) return fail(400, 'invalid-approvals', 'approvals 必须是非空对象');
    for (const key of Object.keys(patch)) {
      if (!APPROVAL_KEYS.includes(key) || typeof patch[key] !== 'boolean') return fail(400, 'invalid-approvals', `不支持的授权字段：${key}`);
    }
    if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return fail(400, 'missing-expected', 'expected 必须携带当前 approvals');
    const before = await readSchedule(ctx);
    if (!before.ok) return fail(502, 'schedule-unavailable', '无法读取当前调度');
    if (before.schedule.emergencyStopped === true) return fail(409, 'emergency-stopped', '紧急停止中，请先恢复');
    const current = approvalsSnapshot(before.schedule.approvals);
    const normalizedExpected = approvalsSnapshot(expected);
    for (const key of APPROVAL_KEYS) {
      if (current[key] !== normalizedExpected[key]) return fail(409, 'version-conflict', '授权状态已变化，请刷新后重试', { field: key });
    }
    const planPatch = Object.fromEntries(Object.keys(patch).map((key) => [key, Boolean(patch[key])]));
    await state.setPlan({ patch: planPatch, expected: normalizedExpected });
    const response = await ctx.bridge.put('/v1/zy/schedule', { approvals: patch }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const schedule = await scheduleReadback();
    if (!schedule) return fail(502, 'readback-failed', '授权已提交但回读失败');
    for (const key of Object.keys(planPatch)) {
      if (Boolean(schedule.approvals?.[key]) !== planPatch[key]) return fail(502, 'readback-mismatch', `授权 ${key} 回读不一致`);
    }
    return ok({ schedule, verified: true });
  }

  if (action === 'growth.set-model') {
    let selection = body.selection;
    if (selection !== null && (typeof selection !== 'object' || Array.isArray(selection))) return fail(400, 'invalid-selection', 'selection 必须是 null 或 {provider, model[, reasoningEffort]}');
    if (selection !== null) {
      for (const key of Object.keys(selection)) if (!['provider', 'model', 'reasoningEffort'].includes(key)) return fail(400, 'invalid-selection', `selection 不支持字段 ${key}`);
      const provider = typeof selection.provider === 'string' ? selection.provider.trim() : '';
      const model = typeof selection.model === 'string' ? selection.model.trim() : '';
      if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(provider) || !/^[A-Za-z0-9._:/-]{1,120}$/.test(model)) return fail(400, 'invalid-selection', 'provider/model 必须是 1..120 位标识');
      const normalized = { provider, model };
      if (selection.reasoningEffort !== undefined && selection.reasoningEffort !== null) {
        const effort = typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : '';
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(effort)) return fail(400, 'invalid-selection', 'reasoningEffort 非法');
        normalized.reasoningEffort = effort;
      }
      selection = normalized;
    }
    const expectedSelection = body.expectedSelection === null || body.expectedSelection === undefined ? null : body.expectedSelection;
    const before = await readSchedule(ctx);
    if (!before.ok) return fail(502, 'schedule-unavailable', '无法读取当前调度');
    if (canonical(before.schedule.growthModelSelection ?? null) !== canonical(expectedSelection)) {
      return fail(409, 'version-conflict', '后台模型选择已变化，请刷新后重试', { actual: before.schedule.growthModelSelection ?? null });
    }
    await state.setPlan({ selection, expectedSelection });
    const response = await ctx.bridge.put('/v1/zy/schedule', { growthModelSelection: selection }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const schedule = await scheduleReadback();
    if (!schedule) return fail(502, 'readback-failed', '后台模型选择已提交但回读失败');
    if (canonical(schedule.growthModelSelection ?? null) !== canonical(selection)) return fail(502, 'readback-mismatch', '后台模型选择回读不一致');
    return ok({ schedule, verified: true });
  }

  if (action === 'growth.set-budget') {
    const patch = body.budget;
    const expected = body.expectedBudget;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) return fail(400, 'invalid-budget', 'budget 必须是非空对象');
    for (const [key, value] of Object.entries(patch)) {
      if (!BUDGET_KEYS.includes(key)) return fail(400, 'invalid-budget', `不支持的预算字段：${key}`);
      if (!Number.isInteger(value) || value < 0 || (key !== 'maxModelUnitsPerDay' && key !== 'maxRemindersPerDay' && value < 1)) return fail(400, 'invalid-budget', `预算字段 ${key} 非法`);
      if (key === 'maxReads' && value > 6) return fail(400, 'invalid-budget', 'maxReads 必须在 1..6');
      if (key === 'maxQueries' && value > 6) return fail(400, 'invalid-budget', 'maxQueries 必须在 1..6');
      if (key === 'maxRunsPerDay' && value > 96) return fail(400, 'invalid-budget', 'maxRunsPerDay 必须在 1..96');
      if (key === 'maxItemsPerRun' && value > 20) return fail(400, 'invalid-budget', 'maxItemsPerRun 必须在 1..20');
      if (key === 'maxRemindersPerDay' && value > 24) return fail(400, 'invalid-budget', 'maxRemindersPerDay 必须在 0..24');
    }
    if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return fail(400, 'missing-expected', 'expectedBudget 必须携带当前预算');
    const before = await readSchedule(ctx);
    if (!before.ok) return fail(502, 'schedule-unavailable', '无法读取当前调度');
    const current = before.schedule.budget ?? {};
    for (const key of Object.keys(patch)) {
      if (current[key] !== expected[key]) return fail(409, 'version-conflict', '预算已变化，请刷新后重试', { field: key });
    }
    const expectedPlan = Object.fromEntries(Object.keys(patch).map((key) => [key, current[key]]));
    await state.setPlan({ budget: patch, expected: expectedPlan });
    const response = await ctx.bridge.put('/v1/zy/schedule', { budget: patch }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const schedule = await scheduleReadback();
    if (!schedule) return fail(502, 'readback-failed', '预算已提交但回读失败');
    for (const [key, value] of Object.entries(patch)) {
      if (schedule.budget?.[key] !== value) return fail(502, 'readback-mismatch', `预算 ${key} 回读不一致`);
    }
    return ok({ schedule, verified: true });
  }

  if (action === 'task.cancel') {
    const { taskId, expectedStatus } = body;
    if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) return fail(400, 'invalid-task-id', 'taskId 无效');
    const before = await readTask(ctx, taskId);
    if (!before.ok) return fail(404, 'task-not-found', '任务不存在');
    const task = before.task;
    if (expectedStatus !== undefined && task.status !== expectedStatus) return fail(409, 'version-conflict', '任务状态已变化，请刷新后重试', { actual: task.status });
    if (TERMINAL_TASK.includes(task.status) || task.native?.active !== true) return fail(409, 'task-not-cancellable', '任务已结束，无法取消');
    const sessionId = task.work?.sessionId ?? task.workSessionId;
    if (typeof sessionId !== 'string' || !sessionId) return fail(409, 'task-no-session', '任务没有可取消的 Work 会话');
    const controller = (() => { try { return ctx.webCtx.get('sessionController'); } catch { return null; } })();
    if (!controller || typeof controller.cancel !== 'function') return fail(501, 'native-cancel-unavailable', '宿主未提供原生任务取消接口');
    await state.setPlan({ taskId, expectedStatus: task.status });
    try {
      await controller.cancel({ sessionId });
    } catch (error) {
      const code = error?.code ?? 'cancel-failed';
      const status = code === 'session/not-found' ? 409 : 502;
      return fail(status, 'native-cancel-failed', truncate(error?.message ?? '原生取消失败', 200), { nativeCode: code });
    }
    let latest = task;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const check = await readTask(ctx, taskId);
      if (check.ok) {
        latest = check.task;
        if (TERMINAL_TASK.includes(latest.status)) break;
      }
    }
    const terminal = TERMINAL_TASK.includes(latest.status);
    if (!terminal) {
      return fail(502, 'cancel-not-terminal', `取消请求已发送，但任务在 5 秒内未到达终态（当前 ${latest.status}）`, { taskId, status: latest.status });
    }
    return ok({
      task: { taskId, status: latest.status, outcome: latest.outcome ?? null, detail: latest.detail ?? null },
      cancelRequested: true, verified: terminal,
    });
  }

  if (action === 'memory.update' || action === 'memory.delete') {
    const id = body.id;
    if (typeof id !== 'string' || !MEMORY_ID.test(id)) return fail(400, 'invalid-memory-id', '记忆 ID 无效');
    if (typeof body.expectedVersion !== 'string' || !/^[a-f0-9]{8}$/.test(body.expectedVersion)) return fail(400, 'invalid-expected-version', 'expectedVersion 必填');
    const subject = await resolveMemosSubject(ctx.memos);
    if (!subject.ok) return failFromSubject(subject);
    const got = await getScopedTrace(ctx.memos, subject, id);
    if (!got.ok) {
      if (got.kind === 'not-found') return fail(404, 'memory-not-found', '记忆不存在或不属于当前主体');
      if (got.kind === 'auth-required') return fail(503, 'memory-auth-required', 'MemOS 已启用认证，宿主侧没有会话');
      return fail(502, 'memory-unavailable', got.error ?? 'MemOS 读取失败');
    }
    if (traceVersion(got.trace) !== body.expectedVersion) return fail(409, 'version-conflict', '记忆已变化，请刷新后重试');
    const encoded = encodeURIComponent(id);
    // Match the native owner-memory CAS for precisely the trace the owner saw,
    // in addition to the existing Web Admin optimistic-concurrency version.
    const row=got.trace;
    const nativeVersion=createHash('sha256').update(JSON.stringify([row.id,row.summary??null,
      row.userText??'',row.agentText??'',row.tags??[]])).digest('hex').slice(0,16);
    const grant={scope:{agentKind:subject.agentKind,profileId:subject.profileId},nativeVersion,expectedVersion:body.expectedVersion};

    if (action === 'memory.delete') {
      if (body.confirm !== true) return fail(400, 'confirmation-required', '删除记忆需要 confirm=true');
      await state.setPlan({ id, expectedVersion: body.expectedVersion });
      const deleted = await ctx.memos.del(`/api/v1/traces/${encoded}`, { timeoutMs: 6000, grant:{...grant,confirm:true} });
      if (!deleted.ok) {
        if (deleted.status === 401 || deleted.status === 403) return fail(503, 'memory-auth-required', 'MemOS 已启用认证，宿主侧没有会话');
        return fail(502, 'memory-delete-failed', deleted.error ?? 'MemOS 删除失败');
      }
      const readback = await getScopedTrace(ctx.memos, subject, id);
      if (readback.kind !== 'not-found') return fail(502, 'readback-mismatch', '删除后记忆仍可读取或回读失败');
      return ok({ id, deleted: true, readback: { status: 404 }, verified: true });
    }

    const patch = body.patch;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) return fail(400, 'invalid-patch', 'patch 必须是非空对象');
    for (const key of Object.keys(patch)) {
      if (!['summary', 'userText', 'agentText', 'tags'].includes(key)) return fail(400, 'invalid-patch-field', `不允许修改字段：${key}`);
    }
    if (patch.summary !== undefined && (typeof patch.summary !== 'string' || patch.summary.length > 4000)) return fail(400, 'invalid-patch', 'summary 必须是不超过 4000 字符的字符串');
    for (const key of ['userText', 'agentText']) {
      if (patch[key] !== undefined && (typeof patch[key] !== 'string' || patch[key].length > 8000)) return fail(400, 'invalid-patch', `${key} 必须是不超过 8000 字符的字符串`);
    }
    if (patch.tags !== undefined && (!Array.isArray(patch.tags) || patch.tags.length > 20 || patch.tags.some((tag) => typeof tag !== 'string' || tag.length > 80))) return fail(400, 'invalid-patch', 'tags 必须是最多 20 个字符串');
    const normalized = { ...patch };
    if (Array.isArray(normalized.tags)) normalized.tags = normalizeTags(normalized.tags);
    const targetHashes = Object.fromEntries(Object.entries(normalized).map(([key, value]) => [key, valueHash(memoryField(key, value))]));
    await state.setPlan({ id, expectedVersion: body.expectedVersion, targetHashes });
    const updated = await ctx.memos.patch(`/api/v1/traces/${encoded}`, normalized, { timeoutMs: 8000, grant });
    if (!updated.ok) {
      if (updated.status === 401 || updated.status === 403) return fail(503, 'memory-auth-required', 'MemOS 已启用认证，宿主侧没有会话');
      return fail(502, 'memory-update-failed', updated.error ?? 'MemOS 修改失败');
    }
    const readback = await getScopedTrace(ctx.memos, subject, id);
    if (!readback.ok) return fail(502, 'readback-failed', '修改后回读失败');
    for (const key of Object.keys(normalized)) {
      if (valueHash(memoryField(key, readback.trace[key])) !== targetHashes[key]) return fail(502, 'readback-mismatch', `字段 ${key} 回读不一致`);
    }
    return ok({ entry: publicTrace(readback.trace), verified: true });
  }

  if (action === LEARNING_ACTION) {
    const before=await readMemoryLearning(ctx);
    if(!before.ok)return fail(503,'memory-config-unavailable','当前可信宿主的原生记忆配置不可用');
    const plan=memoryLearningPlan(body,before.setting);
    if(!plan.ok){
      const messages={
        'version-conflict':'记忆设置已变化，请刷新再保存',
        'subject-verification-required':'当前原生插件与记忆主体未匹配，暂不能保存；可先核实宿主插件配置',
        'quota-confirmation-required':'需主人确认该独立端点和模型已有免费/硬额度；宿主不验证实际额度',
        'endpoint-change-unsafe':'当前存在凭据、专用模型或未关闭宿主桥接，拒绝更换端点并沿用旧密钥；请先在原生设置安全配置独立路线',
        'independent-route-unverified':'先关闭原生MemOS宿主模型桥接、配置可信独立模型及凭据、关闭回退并让L3/技能继承；再确认硬额度',
      };
      return fail(plan.code==='version-conflict'?409:400,plan.code,messages[plan.code]??'原生记忆学习设置无效');
    }
    const baseHash=memoryLearningVersion(before.setting);
    if(baseHash===plan.target)return ok({version:baseHash,configurationSaved:true,restartRequired:true,verified:true,value:before.public});
    await state.setPlan({baseHash,targetHash:plan.target});
    const latest=await readMemoryLearning(ctx);
    if(!latest.ok)return fail(503,'memory-config-unavailable','操作前原生记忆配置不可用，未写入');
    if(memoryLearningVersion(latest.setting)!==baseHash)return fail(409,'version-conflict','原生记忆设置已变化，未写入，请刷新');
    let response;
    try { response=await ctx.memos.patch('/api/v1/config',plan.patch,{timeoutMs:8000,grant:{}}); }
    catch { return fail(502,'memory-config-uncertain','原生保存结果未知，请用相同请求核对；不盲目重复'); }
    if(!response.ok){
      if(response.status>=400&&response.status<500)return fail(response.status,'memory-config-rejected','原生配置拒绝该设置');
      return fail(502,'memory-config-uncertain','原生保存结果未知，请用相同请求核对；不盲目重复');
    }
    const after=await readMemoryLearning(ctx);
    if(!after.ok||memoryLearningVersion(after.setting)!==plan.target)return fail(502,'memory-config-readback-unknown','已请求原生保存，但读回不一致；请核对原生设置');
    return ok({version:plan.target,configurationSaved:true,restartRequired:true,verified:true,value:after.public});
  }

  if (OWNER_BUDGET_ACTIONS.includes(action)) {
    const payload=normalizeOwnerBudgetInput(body);
    if(!payload)return fail(400,'invalid-owner-budget','模型授权输入无效');
    const before=await readOwnerBudget(ctx);
    if(!before.ok)return fail(503,'owner-budget-unavailable','宿主尚未提供原生模型费用授权，未修改');
    if(before.budget.revision!==payload.revision)return fail(409,'version-conflict','模型授权已变化，请刷新');
    if(payload.action==='grant'){
      if(payload.selection.provider===before.budget.legacy.provider&&payload.selection.model===before.budget.legacy.model)
        return fail(400,'legacy-route-unchanged','现有固定计费路线保持不变，不另建同一路线授权');
      const listed=await listedBudgetSelection(ctx,payload.selection);
      if(!listed.ok)return listed.unavailable
        ?fail(503,'model-catalog-unavailable','宿主模型目录不可用，未授权')
        :fail(400,'model-not-configured','只能授权真实原生目录里的已配置模型及有效推理强度');
    }else if(!before.budget.grants.some(g=>g.id===payload.grantId&&g.status==='approved')){
      return fail(400,'grant-not-active','该授权不存在或已撤销/过期，请刷新');
    }
    const plan=ownerBudgetPlan(payload,before.budget);
    await state.setPlan(plan);
    let response;
    try{response=await ctx.bridge.post(OWNER_BUDGET_PATH,payload,{timeoutMs:8000});}
    catch{return fail(502,'owner-budget-result-unknown','原生授权结果未知，请用同一 requestId 核对，勿重复授权');}
    if(response.status===409)return response.data?.error==='model-unavailable'
      ?fail(409,'model-unavailable','原生模型当前不能解析为可用配置，未授权')
      :fail(409,'version-conflict','模型授权已变化，请刷新');
    if(response.status===400)return fail(400,'owner-budget-rejected','原生授权服务拒绝了该输入');
    if(response.status!==200)return fail(502,'owner-budget-result-unknown','原生授权结果未知，请刷新并核对');
    const after=await readOwnerBudget(ctx);
    const verified=after.ok?reconcileOwnerBudget(plan,after.budget):{kind:'unknown'};
    if(verified.kind!=='done')return fail(502,'owner-budget-readback-unknown','原生写入后未能确认回读，请用同一请求核对');
    return ok({...verified.result,value:after.budget});
  }

  if (action === 'policy.update') {
    if (body.confirm !== true) return fail(400, 'confirmation-required', '修改主人策略需要明确确认');
    if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) return fail(400, 'invalid-revision', 'expectedRevision 必填');
    const before = await readOwnerPolicy(ctx);
    if (!before.ok) return fail(503, 'owner-policy-unavailable', '宿主原生主人策略不可用');
    if (before.policy.revision !== body.expectedRevision) return fail(409, 'version-conflict', '主人策略已变化，请刷新');
    let payload;
    try { payload = normalizeOwnerPolicyInput(body, before.policy); }
    catch { return fail(400, 'invalid-policy', '主人策略输入无效；仅支持现有能力、浏览器模式和 HTTPS 站点'); }
    const baseHash = valueHash(ownerPolicyValue(before.policy));
    const targetHash = valueHash(ownerPolicyValue(payload));
    if (baseHash === targetHash) return ok({ revision: before.policy.revision, value: publicOwnerPolicy(before.policy), verified: true });
    await state.setPlan({ expectedRevision: body.expectedRevision, baseHash, targetHash });
    let nativeResult;
    try { nativeResult = await ctx.bridge.post(OWNER_POLICY_PATH, payload, { timeoutMs: 8000 }); }
    catch { return fail(502, 'owner-policy-result-unknown', '原生写入结果未知，请用同一 requestId 核对'); }
    const readback = await readOwnerPolicy(ctx);
    if (!readback.ok) return fail(502, 'readback-failed', '主人策略写入后无法回读');
    const hash = valueHash(ownerPolicyValue(readback.policy));
    if (nativeResult.status === 200 && readback.policy.revision === body.expectedRevision + 1 && hash === targetHash) {
      return ok({ revision: readback.policy.revision, value: publicOwnerPolicy(readback.policy), verified: true });
    }
    if (nativeResult.status === 409) return fail(409, 'version-conflict', '主人策略已变化，请刷新');
    if (nativeResult.status === 400 && readback.policy.revision === body.expectedRevision && hash === baseHash) {
      return fail(400, 'owner-policy-rejected', '原生主人策略拒绝了输入');
    }
    return fail(502, 'readback-mismatch', '主人策略实际版本或字段未能确认，请核对原生状态');
  }

  if (action === 'settings.update') {
    const { ns, patch, expectedRevision } = body;
    if (typeof ns !== 'string' || !ctx.config.settingsNamespaces.includes(ns)) return fail(400, 'namespace-not-allowed', '该设置命名空间不在允许列表内');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) return fail(400, 'invalid-patch', 'patch 必须是非空对象');
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return fail(400, 'invalid-revision', 'expectedRevision 必填');
    const service = (() => { try { return ctx.webCtx.get('settings'); } catch { return null; } })();
    if (!service || typeof service.update !== 'function') return fail(501, 'settings-unavailable', '宿主 settings 服务不可用');
    const targetHashes = Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, valueHash(value)]));
    await state.setPlan({ ns, expectedRevision, targetHashes });
    try {
      await service.update(ns, patch, expectedRevision);
    } catch (error) {
      if (error?.code === 'settings/conflict' || /conflict/i.test(String(error?.code ?? ''))) return fail(409, 'version-conflict', '设置已被修改，请刷新后重试');
      return fail(400, 'settings-rejected', truncate(error?.message ?? '设置写入被拒绝', 240));
    }
    const readback = describeSettings(ctx.webCtx);
    const descriptor = readback.items.find((item) => item.ns === ns);
    if (!descriptor) return fail(502, 'readback-failed', '写入后无法回读设置');
    for (const key of Object.keys(patch)) {
      if (valueHash(descriptor.value?.[key]) !== targetHashes[key]) return fail(502, 'readback-mismatch', `字段 ${key} 回读不一致`);
    }
    return ok({ ns, revision: descriptor.revision, value: descriptor.value, verified: true });
  }

  if (action === 'backup.create') {
    const requested = Array.isArray(body.kinds) && body.kinds.length > 0 ? [...new Set(body.kinds)] : ['config', 'sessions', 'zy-life', 'memory'];
    for (const kind of requested) if (!BACKUP_KINDS.includes(kind)) return fail(400, 'invalid-backup-kind', `不支持的备份类别：${String(kind)}`);
    let backupId = state.plan?.backupId;
    if (!backupId) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      backupId = `bk-${stamp.slice(0, 8)}-${stamp.slice(8, 14)}-${randomBytes(3).toString('hex')}`;
    }
    await state.setPlan({ backupId, kinds: requested });
    const backup = await createBackup(ctx, { kinds: requested, id: backupId, signal: ctx.signal });
    return ok({ backup, verified: false });
  }
  if (action === 'backup.verify') {
    const verdict = await verifyBackup(ctx, body.id);
    return { status: verdict.ok ? 200 : 409, body: { v: 1, action, ok: verdict.ok, generatedAt: iso(), readback: { verification: verdict } } };
  }
  if (action === 'backup.restore-preflight') {
    const preflight = await preflightRestore(ctx, body.id);
    return { status: preflight.ok ? 200 : 409, body: { v: 1, action, ok: preflight.ok, generatedAt: iso(), readback: { preflight } } };
  }
  if (action === 'backup.restore-isolated') {
    if (body.confirm !== true) return fail(400, 'confirmation-required', '隔离实测恢复需要 confirm=true');
    if (typeof body.id !== 'string' || !BACKUP_ID.test(body.id)) return fail(400, 'invalid-backup-id', '备份 ID 无效');
    let restoreDir = state.plan?.restoreDir;
    if (!restoreDir) restoreDir = join(restoreRoot(ctx.dshHome), `${body.id}-${randomBytes(4).toString('hex')}`);
    await state.setPlan({ backupId: body.id, restoreDir });
    const restore = await restoreIsolated(ctx, body.id, { signal: ctx.signal, restoreDir });
    return { status: restore.ok ? 200 : 409, body: { v: 1, action, ok: restore.ok, generatedAt: iso(), readback: { restore } } };
  }
  return fail(400, 'unknown-action', '不允许的动作');
}
