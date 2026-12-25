// Real EC0.13 Work adapter for zy-life.
//
// Delegates through the existing muse-tasks route (`museTaskRoutes.research`), which:
//   - creates an independent Work session with the read-only `zy-analysis` preset,
//   - pins read-only permission + ask approval before the first prompt,
//   - reserves budget via `zyResearchBudget.reserve` (audited, rate-limited, STOP aware),
//   - records a durable task id in the existing muse-tasks index (EC0.13 task system).
// Task status/outcomes are read back through the same route's GET endpoint so we never
// duplicate execution or ledger logic.
import { createHash, randomUUID } from 'node:crypto';
import { fail, unsupported } from './errors.js';

const TASK_PATH = '/dsh-go/v1/muse/tasks';

function fakeRequest(method, body) {
  const buffer = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const listeners = new Map();
  const req = {
    method,
    headers: { ...(buffer ? { 'content-type': 'application/json' } : {}) },
    aborted: false,
    destroyed: false,
    resume() {},
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(cb);
      return req;
    },
    once(event, cb) { return req.on(event, cb); },
  };
  if (buffer) {
    const push = () => {
      const data = listeners.get('data') ?? [];
      const end = listeners.get('end') ?? [];
      if (end.length === 0) { setImmediate(push); return; }
      for (const cb of data) cb(buffer);
      for (const cb of end) cb();
    };
    setImmediate(push);
  }
  return req;
}

function fakeResponse() {
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const res = {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    writeHead(status, headers) {
      this.statusCode = status;
      if (headers) for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      if (chunk !== undefined) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      resolveDone();
    },
    async finished() {
      await done;
      const text = Buffer.concat(this.chunks).toString('utf8');
      let body;
      try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
      return { status: this.statusCode, body };
    },
  };
  return res;
}

function briefText(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function workGoalText({ kind, refId, title, description }) {
  const subject = kind === 'goal' ? '目标' : '点子';
  const parts = [
    `请围绕以下${subject}做一次只读公开资料研究（只使用公开信息，不修改本机文件，不执行任何外部副作用）：`,
    `标题：${briefText(title, 120)}`,
  ];
  if (description) parts.push(`背景：${briefText(description, 500)}`);
  parts.push(`交付要求：给出简洁结论（不超过约 800 字），列出关键依据来源链接；区分已核实事实、推断与未核实信息；如资料不足或访问受限请如实说明，不要编造。`);
  return parts.join('\n');
}

/**
 * @param {{webCtx: object, museTaskRoutes: object, now?: () => number}} deps
 */
export function createMuseWorkAdapter({ webCtx, museTaskRoutes, now = Date.now } = {}) {
  if (!museTaskRoutes || typeof museTaskRoutes.handle !== 'function' || !museTaskRoutes.index) {
    return { available: false, createWork: async () => unsupported('EC0.13 任务路由不可用'), getWork: async () => unsupported('EC0.13 任务路由不可用') };
  }

  async function callMuse(method, path, body) {
    const req = fakeRequest(method, body);
    const res = fakeResponse();
    const url = new URL(path, 'http://dsh-go.invalid');
    const handled = await museTaskRoutes.handle(req, res, url.pathname, url);
    if (!handled) return { status: 404, body: { error: { code: 'muse/not-found', message: 'muse route not matched' } } };
    return await res.finished();
  }

  function mapStatus(status) {
    if (status === 'completed') return 'completed';
    if (status === 'failed') return 'failed';
    if (status === 'cancelled') return 'cancelled';
    return 'running';
  }

  const adapter = {
    available: true,
    adapterName: 'ec013-muse-tasks-research',

    async createWork({ kind, refId, title, description, chatSessionId }) {
      const reserve = webCtx?.get?.('zyResearchBudget')?.reserve;
      if (typeof reserve !== 'function') {
        unsupported('宿主未配置委派授权预算（zyResearchBudget.reserve），无法提交真实 Work');
      }
      // Real original Chat session when supplied; otherwise a synthetic scope-only reference
      // (never a fabricated Chat session, and no Chat writeback is attempted for it).
      const chatRef = typeof chatSessionId === 'string' && chatSessionId.length > 0 && chatSessionId.length <= 200 && /^[\x21-\x7e]+$/.test(chatSessionId)
        ? chatSessionId : null;
      const chatFingerprint = createHash('sha256').update(chatRef ?? 'zy-life-synthetic').digest('hex').slice(0, 8);
      const requestId = `zylife-${kind}-${refId}-${chatFingerprint}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 120);
      if (requestId.length < 8) requestId.padEnd(8, '0');
      const chat = { sessionId: chatRef ?? `zylife-${kind}-${refId}`.slice(0, 200), scope: 'zy-life' };
      const goal = workGoalText({ kind, refId, title, description });
      let message;
      try {
        message = await museTaskRoutes.research({ chat, requestId, goal, depth: 'normal' }, reserve);
      } catch (error) {
        fail('zy/work-unavailable', 502, `EC0.13 任务委派失败：${briefText(error?.message ?? error, 200)}`);
      }
      // research() returns human text; a rejection budget/limit returns text without a task row.
      const key = `${chat.scope}\u0000${requestId}`;
      const row = await museTaskRoutes.index.get(key);
      if (!row) {
        fail('zy/work-unavailable', 502, `EC0.13 任务未创建：${briefText(message, 200)}`);
      }
      return {
        taskId: row.taskId,
        status: 'submitted',
        message: typeof message === 'string' ? message : undefined,
        workSessionId: row.work?.sessionId ?? null,
      };
    },

    async getWork(taskId) {
      const { status, body } = await callMuse('GET', `${TASK_PATH}/${encodeURIComponent(taskId)}`);
      if (status !== 200 || !body?.task) {
        fail('zy/work-unavailable', 502, body?.error?.message ?? 'EC0.13 任务状态读取失败');
      }
      const task = body.task;
      return {
        taskId,
        status: mapStatus(task.status),
        rawStatus: task.status,
        outcome: task.outcome ?? null,
        detail: task.detail ?? null,
        summary: typeof task.receipt?.summary === 'string' ? task.receipt.summary : (task.detail ?? null),
        workSessionId: task.work?.sessionId ?? null,
        review: task.control?.review ?? null,
        updatedAt: task.updatedAt ?? null,
        fetchedAt: new Date(now()).toISOString(),
      };
    },

    async supplementWork(taskId, note, requestId) {
      const row = await museTaskRoutes.index.list().then((rows) => rows.find((r) => r.taskId === taskId));
      if (!row) fail('zy/work-not-found', 404, 'EC0.13 任务不存在');
      if (typeof museTaskRoutes.supplement !== 'function') unsupported('任务补充不可用');
      const sessionId = row.work?.sessionId;
      if (!sessionId) unsupported('任务缺少会话引用，无法补充');
      const message = await museTaskRoutes.supplement(sessionId, String(note ?? '').slice(0, 500), requestId ?? `sup-${randomUUID().slice(0, 8)}`);
      return { taskId, message };
    },
  };
  return adapter;
}
