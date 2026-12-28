import { appendAudit, BackupError, createBackup, preflightRestore, restoreIsolated, verifyBackup } from './backup.js';
import { describeSettings, publicTrace, traceVersion } from './sections.js';
import { iso, sha256, truncate } from './util.js';

export const ACTIONS = Object.freeze([
  'growth.set-mode',
  'growth.set-approvals',
  'growth.emergency-stop',
  'growth.resume',
  'task.cancel',
  'memory.update',
  'memory.delete',
  'settings.update',
  'backup.create',
  'backup.verify',
  'backup.restore-preflight',
  'backup.restore-isolated',
]);

const SCHEDULE_MODES = ['off', 'eco', 'balanced', 'active', 'custom'];
const APPROVAL_KEYS = ['paidModel', 'unknownCost', 'externalSideEffects', 'unattendedRun', 'majorUpdates'];
const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_LIMIT = 500;

function fail(status, code, message, extra = {}) {
  return { status, body: { v: 1, error: { code, message, ...extra } } };
}

function bridgeError(response, fallbackStatus = 502) {
  const status = response.status >= 400 && response.status < 500 ? response.status : fallbackStatus;
  const detail = response.error ?? response.data?.error?.message ?? response.data?.error ?? 'bridge request failed';
  return fail(status, 'native-bridge-error', String(detail));
}

async function bridgeRead(ctx, path) {
  const response = await ctx.bridge.get(path, { timeoutMs: 8000 });
  return response;
}

async function readSchedule(ctx) {
  const response = await bridgeRead(ctx, '/v1/zy/schedule');
  if (response.status !== 200 || !response.data?.schedule) return { ok: false, response };
  return { ok: true, schedule: response.data.schedule };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

function bodyFingerprint(action, body) {
  const { requestId, ...rest } = body;
  return sha256(canonical({ action, rest }));
}

export async function runAction(ctx, body) {
  const action = body.action;
  if (typeof action !== 'string' || !ACTIONS.includes(action)) return fail(400, 'unknown-action', '不允许的动作');
  const requestId = body.requestId ?? ctx.req.headers['idempotency-key'];
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return fail(400, 'invalid-request-id', 'requestId 必填（8–128 位 A-Za-z0-9_-）');

  const cache = ctx.actionCache;
  const cacheKey = `${ctx.ownerId}:${requestId}`;
  const fingerprint = bodyFingerprint(action, body);
  const now = Date.now();
  for (const [key, entry] of cache) if (now - entry.at > CACHE_TTL_MS) cache.delete(key);
  const cached = cache.get(cacheKey);
  if (cached) {
    if (cached.fingerprint !== fingerprint) return fail(409, 'idempotency-key-reused', '同一 requestId 已用于不同请求');
    return { status: cached.status, body: { ...cached.body, idempotent: true } };
  }

  let result;
  try {
    result = await executeAction(ctx, action, body);
  } catch (error) {
    if (error instanceof BackupError) result = fail(error.status, error.code, error.message);
    else result = fail(500, 'action-failed', truncate(error?.message ?? 'action failed', 300));
  }

  const ok = result.status >= 200 && result.status < 300;
  appendAudit(ctx.dshHome, { action, ok, ...(ok ? {} : { code: result.body?.error?.code ?? 'error' }) });
  if (ok) {
    cache.set(cacheKey, { at: now, fingerprint, status: result.status, body: result.body });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  }
  return result;
}

async function executeAction(ctx, action, body) {
  const ok = (data) => ({ status: 200, body: { v: 1, action, ok: true, generatedAt: iso(), readback: data } });

  if (action === 'growth.emergency-stop') {
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : '';
    const response = await ctx.bridge.post('/v1/zy/schedule/stop', { reason }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const readback = await readSchedule(ctx);
    if (!readback.ok) return fail(502, 'readback-failed', '急停已提交但回读失败');
    if (readback.schedule.emergencyStopped !== true) return fail(502, 'readback-mismatch', '急停后回读未显示 emergencyStopped');
    return ok({ schedule: readback.schedule, verified: true });
  }

  if (action === 'growth.resume') {
    const response = await ctx.bridge.post('/v1/zy/schedule/resume', {}, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const readback = await readSchedule(ctx);
    if (!readback.ok) return fail(502, 'readback-failed', '恢复已提交但回读失败');
    if (readback.schedule.emergencyStopped === true) return fail(502, 'readback-mismatch', '恢复后回读仍为紧急停止');
    return ok({ schedule: readback.schedule, verified: true });
  }

  if (action === 'growth.set-mode') {
    const { mode, expectedMode } = body;
    if (!SCHEDULE_MODES.includes(mode)) return fail(400, 'invalid-mode', `mode 必须是 ${SCHEDULE_MODES.join('/')}`);
    const before = await readSchedule(ctx);
    if (!before.ok) return fail(502, 'schedule-unavailable', '无法读取当前调度');
    if (before.schedule.mode !== expectedMode) return fail(409, 'version-conflict', '调度模式已变化，请刷新后重试', { actual: before.schedule.mode });
    if (before.schedule.emergencyStopped === true && mode !== 'off') return fail(409, 'emergency-stopped', '紧急停止中，请先恢复或保持 off');
    const response = await ctx.bridge.put('/v1/zy/schedule', { mode }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const readback = await readSchedule(ctx);
    if (!readback.ok) return fail(502, 'readback-failed', '模式已提交但回读失败');
    if (readback.schedule.mode !== mode) return fail(502, 'readback-mismatch', '模式回读不一致');
    return ok({ schedule: readback.schedule, verified: true });
  }

  if (action === 'growth.set-approvals') {
    const patch = body.approvals;
    const expected = body.expected;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) return fail(400, 'invalid-approvals', 'approvals 必须是非空对象');
    for (const key of Object.keys(patch)) {
      if (!APPROVAL_KEYS.includes(key) || typeof patch[key] !== 'boolean') return fail(400, 'invalid-approvals', `不支持的授权字段：${key}`);
    }
    if (!expected || typeof expected !== 'object') return fail(400, 'missing-expected', 'expected 必须携带当前 approvals');
    const before = await readSchedule(ctx);
    if (!before.ok) return fail(502, 'schedule-unavailable', '无法读取当前调度');
    if (before.schedule.emergencyStopped === true) return fail(409, 'emergency-stopped', '紧急停止中，请先恢复');
    for (const key of APPROVAL_KEYS) {
      const expectedValue = typeof expected[key] === 'boolean' ? expected[key] : false;
      if (Boolean(before.schedule.approvals?.[key]) !== expectedValue) {
        return fail(409, 'version-conflict', '授权状态已变化，请刷新后重试', { field: key });
      }
    }
    const response = await ctx.bridge.put('/v1/zy/schedule', { approvals: patch }, { timeoutMs: 8000 });
    if (response.status !== 200) return bridgeError(response);
    const readback = await readSchedule(ctx);
    if (!readback.ok) return fail(502, 'readback-failed', '授权已提交但回读失败');
    for (const key of Object.keys(patch)) {
      if (Boolean(readback.schedule.approvals?.[key]) !== Boolean(patch[key])) return fail(502, 'readback-mismatch', `授权 ${key} 回读不一致`);
    }
    return ok({ schedule: readback.schedule, verified: true });
  }

  if (action === 'task.cancel') {
    const { taskId, expectedStatus } = body;
    if (typeof taskId !== 'string' || !/^muse-[A-Za-z0-9_-]{8,120}$/.test(taskId)) return fail(400, 'invalid-task-id', 'taskId 无效');
    const before = await bridgeRead(ctx, `/v1/muse/tasks/${encodeURIComponent(taskId)}`);
    if (before.status !== 200 || !before.data?.task) return fail(404, 'task-not-found', '任务不存在');
    const task = before.data.task;
    if (expectedStatus !== undefined && task.status !== expectedStatus) return fail(409, 'version-conflict', '任务状态已变化，请刷新后重试', { actual: task.status });
    if (['completed', 'failed', 'stopped', 'cancelled'].includes(task.status) || task.native?.active !== true) {
      return fail(409, 'task-not-cancellable', '任务已结束，无法取消');
    }
    const sessionId = task.work?.sessionId ?? task.workSessionId;
    if (typeof sessionId !== 'string' || !sessionId) return fail(409, 'task-no-session', '任务没有可取消的 Work 会话');
    const controller = (() => { try { return ctx.webCtx.get('sessionController'); } catch { return null; } })();
    if (!controller || typeof controller.cancel !== 'function') return fail(501, 'native-cancel-unavailable', '宿主未提供原生任务取消接口');
    try {
      await controller.cancel({ sessionId });
    } catch (error) {
      const code = error?.code ?? 'cancel-failed';
      const status = code === 'session/not-found' ? 409 : 502;
      return fail(status, 'native-cancel-failed', truncate(error?.message ?? '原生取消失败', 200), { nativeCode: code });
    }
    let latest = task;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const check = await bridgeRead(ctx, `/v1/muse/tasks/${encodeURIComponent(taskId)}`);
      if (check.status === 200 && check.data?.task) {
        latest = check.data.task;
        if (['completed', 'failed', 'stopped', 'cancelled'].includes(latest.status)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return ok({ task: { taskId, status: latest.status, outcome: latest.outcome ?? null, detail: latest.detail ?? null }, cancelRequested: true, verified: ['completed', 'failed', 'stopped', 'cancelled'].includes(latest.status) });
  }

  if (action === 'memory.update' || action === 'memory.delete') {
    const id = body.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(id)) return fail(400, 'invalid-memory-id', '记忆 ID 无效');
    if (typeof body.expectedVersion !== 'string' || !/^[a-f0-9]{8}$/.test(body.expectedVersion)) return fail(400, 'invalid-expected-version', 'expectedVersion 必填');
    const encoded = encodeURIComponent(id);
    const current = await ctx.memos.get(`/api/v1/traces/${encoded}`, { timeoutMs: 5000 });
    if (current.status === 404) return fail(404, 'memory-not-found', '记忆不存在或已删除');
    if (!current.ok) return fail(502, 'memory-unavailable', current.error ?? 'MemOS 读取失败');
    if (traceVersion(current.data) !== body.expectedVersion) return fail(409, 'version-conflict', '记忆已变化，请刷新后重试');
    if (action === 'memory.delete') {
      if (body.confirm !== true) return fail(400, 'confirmation-required', '删除记忆需要 confirm=true');
      const deleted = await ctx.memos.del(`/api/v1/traces/${encoded}`, { timeoutMs: 5000 });
      if (!deleted.ok) return fail(502, 'memory-delete-failed', deleted.error ?? 'MemOS 删除失败');
      const readback = await ctx.memos.get(`/api/v1/traces/${encoded}`, { timeoutMs: 5000 });
      if (readback.status !== 404) return fail(502, 'readback-mismatch', '删除后记忆仍可读取');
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
    if (Array.isArray(normalized.tags)) normalized.tags = [...new Set(normalized.tags)].sort();
    const updated = await ctx.memos.patch(`/api/v1/traces/${encoded}`, normalized, { timeoutMs: 6000 });
    if (!updated.ok) return fail(502, 'memory-update-failed', updated.error ?? 'MemOS 修改失败');
    const readback = await ctx.memos.get(`/api/v1/traces/${encoded}`, { timeoutMs: 5000 });
    if (!readback.ok) return fail(502, 'readback-failed', '修改后回读失败');
    for (const key of Object.keys(normalized)) {
      const actual = readback.data?.[key];
      const expectedValue = normalized[key];
      if (key === 'tags') {
        const tags = Array.isArray(actual) ? [...new Set(actual)].sort() : actual;
        if (JSON.stringify(tags) !== JSON.stringify(expectedValue)) return fail(502, 'readback-mismatch', `字段 ${key} 回读不一致`);
      } else if (JSON.stringify(actual) !== JSON.stringify(expectedValue)) {
        return fail(502, 'readback-mismatch', `字段 ${key} 回读不一致`);
      }
    }
    return ok({ entry: publicTrace(readback.data), verified: true });
  }

  if (action === 'settings.update') {
    const { ns, patch, expectedRevision } = body;
    if (typeof ns !== 'string' || !ctx.config.settingsNamespaces.includes(ns)) return fail(400, 'namespace-not-allowed', '该设置命名空间不在允许列表内');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) return fail(400, 'invalid-patch', 'patch 必须是非空对象');
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return fail(400, 'invalid-revision', 'expectedRevision 必填');
    const service = (() => { try { return ctx.webCtx.get('settings'); } catch { return null; } })();
    if (!service || typeof service.update !== 'function') return fail(501, 'settings-unavailable', '宿主 settings 服务不可用');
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
      if (JSON.stringify(descriptor.value?.[key]) !== JSON.stringify(patch[key])) return fail(502, 'readback-mismatch', `字段 ${key} 回读不一致`);
    }
    return ok({ ns, revision: descriptor.revision, value: descriptor.value, schema: descriptor.schema, verified: true });
  }

  if (action === 'backup.create') {
    const backup = await createBackup(ctx, { kinds: body.kinds });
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
    const restore = await restoreIsolated(ctx, body.id);
    return { status: restore.ok ? 200 : 409, body: { v: 1, action, ok: restore.ok, generatedAt: iso(), readback: { restore } } };
  }
  return fail(400, 'unknown-action', '不允许的动作');
}
