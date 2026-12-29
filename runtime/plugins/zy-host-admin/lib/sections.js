import { readOwnerBudget, readOwnerBudgetCatalog, readOwnerBudgetModelDetails } from './owner-budget.js';
import { readOwnerPolicy, publicOwnerPolicy, OWNER_POLICY_MODES } from './owner-policy.js';
import { readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clampInt, iso, parseLimit, truncate } from './util.js';
import { getScopedTrace, resolveMemosSubject, subjectQuery } from './subject.js';
import { readMemoryLearning } from './memory-learning.js';

const PLUGIN_VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return 'unknown'; }
})();

function dshVersion() {
  const entry = process.argv[1] ?? '';
  if (!entry) return 'unknown';
  try {
    const pkg = JSON.parse(readFileSync(path.resolve(entry, '../../package.json'), 'utf8'));
    if (pkg?.name === '@deepseek-ai/dsh' && typeof pkg.version === 'string') return pkg.version;
  } catch { /* not the packaged CLI layout */ }
  return 'unknown';
}

async function bridgeGet(bridge, pathname, timeoutMs = 8000) {
  try {
    const response = await bridge.get(pathname, { timeoutMs });
    const ok = response.status >= 200 && response.status < 300;
    return {
      ok,
      status: response.status,
      data: response.data,
      error: ok ? null : (response.data?.error?.message ?? (typeof response.data?.error === 'string' ? response.data.error : null) ?? `bridge http ${response.status}`),
    };
  } catch (error) {
    return { ok: false, status: 0, data: null, error: `bridge ${error?.message ?? 'unreachable'}` };
  }
}

function settingsService(webCtx) {
  try { return webCtx.get?.('settings') ?? null; } catch { return null; }
}

export function describeSettings(webCtx) {
  const service = settingsService(webCtx);
  if (!service || typeof service.describe !== 'function') {
    return { ok: false, error: '宿主未挂载 settings 服务', items: [] };
  }
  try {
    const items = service.describe({ redactSecrets: true });
    return { ok: true, error: null, items: Array.isArray(items) ? items : [] };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), items: [] };
  }
}

function settingView(descriptor) {
  if (!descriptor) return null;
  return {
    ns: descriptor.ns,
    revision: descriptor.revision,
    applies: descriptor.applies ?? 'live',
    value: descriptor.value ?? null,
    base: descriptor.base ?? null,
    user: descriptor.user ?? null,
    schema: decodeFormSchema(descriptor.schema),
    hasSecrets: Array.isArray(descriptor.secrets) ? descriptor.secrets.length > 0 : Boolean(descriptor.secrets),
  };
}

/**
 * `dsh-settings` exposes schemastery's reference-serialized form ({uid, refs}) rather than JSON Schema.
 * Decode just the volatile object's field list the admin page renders.
 */
function decodeFormSchema(serialized) {
  if (!serialized || typeof serialized !== 'object') return null;
  if (serialized.properties && typeof serialized.properties === 'object') return serialized;
  if (!serialized.refs || typeof serialized.refs !== 'object') return null;
  const refs = serialized.refs;
  const resolve = (ref) => (typeof ref === 'number' || typeof ref === 'string' ? refs[ref] : ref);
  const root = resolve(serialized.uid);
  if (!root || !root.dict || typeof root.dict !== 'object') return { type: 'object', properties: {} };
  const properties = {};
  for (const [name, refId] of Object.entries(root.dict)) {
    const ref = resolve(refId);
    if (!ref || typeof ref !== 'object') continue;
    const meta = ref.meta && typeof ref.meta === 'object' ? ref.meta : {};
    const field = { type: ref.type ?? 'string' };
    if (typeof meta.title === 'string') field.title = meta.title;
    if (typeof meta.description === 'string') field.description = meta.description;
    if (meta.default !== undefined) field.default = meta.default;
    if (meta.min !== undefined) field.min = meta.min;
    if (meta.max !== undefined) field.max = meta.max;
    if (Array.isArray(ref.value)) field.enum = ref.value;
    else if (ref.value !== undefined && ref.type === 'const') field.enum = [ref.value];
    else if (Array.isArray(ref.list)) {
      const values = ref.list.map((item) => resolve(item)?.value);
      if (values.length === ref.list.length && values.every((value) => value !== undefined)) field.enum = values;
    }
    properties[name] = field;
  }
  return { type: 'object', properties };
}

function selectedSettings(webCtx, namespaces) {
  const described = describeSettings(webCtx);
  const allow = new Set(namespaces);
  const descriptors = described.items.filter((item) => allow.has(item.ns)).map(settingView);
  let presetNames = null;
  try {
    const names = webCtx.get?.('permissionPresets')?.names;
    if (Array.isArray(names) && names.every((name) => typeof name === 'string')) presetNames = names;
  } catch { /* permission presets are optional */ }
  if (presetNames) {
    for (const descriptor of descriptors) {
      if (descriptor?.ns === 'permission' && descriptor.schema?.properties?.defaultPreset) {
        descriptor.schema.properties.defaultPreset.enum = presetNames;
      }
    }
  }
  return { ...described, descriptors };
}

function diskUse(target) {
  try {
    const st = statfsSync(target, { bigint: true });
    const blockSize = Number(st.bsize);
    return {
      path: target,
      totalBytes: Number(st.blocks) * blockSize,
      freeBytes: Number(st.bavail) * blockSize,
    };
  } catch {
    return null;
  }
}

async function probeTunnel(url) {
  if (!url) return { status: 'unknown', reason: '未配置隧道探针（不读取 cloudflared 配置）', source: 'plugin config tunnelUrl' };
  try {
    const response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2000) });
    return { status: response.status < 500 ? 'healthy' : 'degraded', httpStatus: response.status, source: url };
  } catch (error) {
    return { status: 'unavailable', reason: error?.name === 'TimeoutError' ? 'timeout' : 'unreachable', source: url };
  }
}

function browserState(probe) {
  if (probe?.status === 200) return { status: 'healthy', source: 'GET /dsh-go/v1/browser/screen' };
  if (probe?.status === 404) return { status: 'unavailable', reason: '未加载受控浏览器插件', source: 'GET /dsh-go/v1/browser/screen' };
  if (probe?.status === 401 || probe?.status === 403) return { status: 'unknown', reason: `鉴权未通过 (${probe.status})`, source: 'GET /dsh-go/v1/browser/screen' };
  return { status: 'unknown', reason: probe?.error?.message ?? `status ${probe?.status ?? 0}`, source: 'GET /dsh-go/v1/browser/screen' };
}

export async function buildOverview(ctx) {
  const errors = [];
  const now = Date.now();
  const [caps, schedule, runs, memosHealth, browserProbe] = await Promise.all([
    bridgeGet(ctx.bridge, '/v1/capabilities', 3000),
    bridgeGet(ctx.bridge, '/v1/zy/schedule', 3000),
    bridgeGet(ctx.bridge, '/v1/zy/schedule/runs?limit=3', 3000),
    ctx.memos.get('/api/v1/health', { timeoutMs: 2000 }),
    ctx.bridge.get('/v1/browser/screen', { probe: true, timeoutMs: 2000 }).catch((error) => ({ status: 0, error })),
  ]);

  if (!caps.ok) errors.push({ source: 'bridge', message: caps.error });
  if (!schedule.ok) errors.push({ source: 'zy-life', message: schedule.error });
  if (!memosHealth.ok) errors.push({ source: 'memos', message: memosHealth.error ?? memosHealth.code });
  if (browserProbe.status === 0) errors.push({ source: 'browser', message: browserProbe.error?.message ?? 'unreachable' });

  const bridgeHealth = caps.ok && caps.data?.bridge
    ? { status: 'healthy', version: caps.data.bridge, capabilities: Array.isArray(caps.data.capabilities) ? caps.data.capabilities.length : 0, source: 'GET /dsh-go/v1/capabilities' }
    : { status: 'unavailable', reason: caps.error ?? 'unexpected response', source: 'GET /dsh-go/v1/capabilities' };

  const browserHealth = browserState(browserProbe);

  let memosState;
  if (memosHealth.ok && memosHealth.data?.ok) {
    memosState = { status: 'healthy', version: memosHealth.data.version ?? 'unknown', uptimeMs: memosHealth.data.uptimeMs ?? null, source: 'GET /api/v1/health' };
  } else if (memosHealth.status === 401 || memosHealth.status === 403) {
    memosState = { status: 'degraded', reason: 'MemOS 启用了密码保护，宿主侧无会话', source: 'GET /api/v1/health' };
  } else {
    memosState = { status: 'unavailable', reason: memosHealth.error ?? memosHealth.code ?? 'unreachable', source: 'GET /api/v1/health' };
  }

  let growth;
  const s = schedule.ok ? schedule.data?.schedule : null;
  if (!s) {
    growth = { status: 'unknown', reason: schedule.error ?? 'schedule unavailable', source: 'GET /dsh-go/v1/zy/schedule' };
  } else {
    const active = s.mode !== 'off' && s.enabled === true && s.emergencyStopped !== true;
    const recent = runs.ok && Array.isArray(runs.data?.items)
      ? runs.data.items.slice(0, 3).map((run) => ({
          id: run.id, kind: run.kind, trigger: run.trigger, result: run.result, reason: run.reason ?? null,
          finishedAt: run.finishedAt ?? null, produced: run.produced ?? 0,
        }))
      : [];
    growth = {
      status: 'healthy',
      enabled: active,
      mode: s.mode,
      enabledFlag: s.enabled === true,
      emergencyStopped: s.emergencyStopped === true,
      nextRunAt: s.nextRunAt ?? null,
      lastRunAt: s.lastRunAt ?? null,
      lastResult: s.lastResult ?? null,
      planNote: s.planNote ?? null,
      recentActivity: recent,
      source: 'GET /dsh-go/v1/zy/schedule + /runs',
    };
  }

  let idempotencyHealth = null;
  if (ctx.idempotency && typeof ctx.idempotency.health === 'function') {
    try {
      const health = await ctx.idempotency.health();
      idempotencyHealth = {
        status: health.available ? 'healthy' : 'degraded',
        reason: health.reason ?? null,
        entries: health.entries,
        inFlight: health.inFlight,
        done: health.done,
        limit: health.limit,
        source: 'zy-host-admin idempotency store',
      };
    } catch (error) {
      idempotencyHealth = { status: 'degraded', reason: error?.message ?? 'idempotency store unavailable', source: 'zy-host-admin idempotency store' };
    }
  }

  const mem = process.memoryUsage();
  const data = {
    versions: { dsh: dshVersion(), node: process.version, plugin: PLUGIN_VERSION, bridge: bridgeHealth.version ?? null },
    runtime: {
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      startedAt: iso(now - Math.round(process.uptime() * 1000)),
      platform: `${process.platform} ${process.arch}`,
      dshHome: ctx.dshHome,
      rssBytes: mem.rss,
      maxRssBytes: process.resourceUsage().maxRSS * 1024,
    },
    system: {
      now: iso(now),
      hostname: os.hostname(),
      cpuCount: os.cpus().length,
      loadavg: os.loadavg(),
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem(), processRssBytes: mem.rss },
      disk: diskUse(ctx.dshHome),
    },
    health: {
      webServer: { status: 'healthy', source: '当前请求由宿主 WebServer 处理' },
      bridge: bridgeHealth,
      memos: memosState,
      browser: browserHealth,
      growth,
      ...(idempotencyHealth ? { idempotency: idempotencyHealth } : {}),
      tunnel: await probeTunnel(ctx.config.tunnelUrl),
    },
    bridgeCapabilities: caps.ok && Array.isArray(caps.data?.capabilities) ? caps.data.capabilities : null,
  };
  return {
    v: 1,
    section: 'overview',
    generatedAt: iso(now),
    status: errors.length === 0 ? 'ok' : 'degraded',
    source: 'zy-host-admin host adapter (process/os/statfs + existing bridge/MemOS read routes)',
    data,
    errors,
  };
}

function usageFields(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const pick = (key) => (Number.isFinite(usage[key]) ? usage[key] : null);
  return {
    provider: usage.provider ?? null,
    model: usage.model ?? null,
    calls: pick('calls'),
    inputTokens: pick('inputTokens'),
    outputTokens: pick('outputTokens'),
    totalTokens: pick('totalTokens'),
    cacheReadTokens: pick('cacheReadTokens'),
    cacheWriteTokens: pick('cacheWriteTokens'),
    reasoningTokens: pick('reasoningTokens'),
    finishKind: usage.finishKind ?? null,
    estimatedCost: usage.estimatedCost ?? null,
    costNote: usage.estimatedCost === null ? '未内置单价；以控制台账单为准' : '运行记录中提供的估算值',
  };
}

export async function buildModels(ctx,url) {
  // Owner-authenticated existing models route: optional narrow detail read
  // for one actual catalog model, no additional configuration authority.
  if(url?.searchParams?.get('budgetDetails')==='1'){
    const details=await readOwnerBudgetModelDetails(ctx,url.searchParams.get('provider'),url.searchParams.get('model'));
    return {v:1,section:'models',generatedAt:iso(),status:details.available?'ok':'degraded',source:'zy-host-admin',
      data:{ownerBudgetModelDetails:details},errors:[]};
  }
  const errors = [];
  const [settings, tasks, schedule, runs, ownerBudget, budgetCatalog] = await Promise.all([
    Promise.resolve(selectedSettings(ctx.webCtx, ['agent-default-model'])),
    bridgeGet(ctx.bridge, '/v1/muse/tasks?limit=50', 8000),
    bridgeGet(ctx.bridge, '/v1/zy/schedule', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/schedule/runs?limit=30', 5000),
    readOwnerBudget(ctx), readOwnerBudgetCatalog(ctx),
  ]);
  if (!settings.ok) errors.push({ source: 'settings', message: settings.error });
  if (!tasks.ok) errors.push({ source: 'tasks', message: tasks.error });
  if (!schedule.ok) errors.push({ source: 'zy-life', message: schedule.error });
  if (!runs.ok) errors.push({ source: 'runs', message: runs.error });

  const chatDefault = settings.descriptors.find((d) => d.ns === 'agent-default-model') ?? null;
  const s = schedule.ok ? schedule.data?.schedule : null;
  const taskRows = tasks.ok && Array.isArray(tasks.data?.tasks) ? tasks.data.tasks : [];
  const workModels = new Map();
  const statusCounts = {};
  for (const task of taskRows) {
    const status = task?.status ?? 'unknown';
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
    const selection = task?.control?.selection;
    if (selection?.provider && selection?.model) {
      const key = `${selection.provider}\u0000${selection.model}\u0000${selection.reasoningEffort ?? ''}`;
      const row = workModels.get(key) ?? { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort ?? null, tasks: 0 };
      row.tasks += 1;
      workModels.set(key, row);
    }
  }

  const runRows = runs.ok && Array.isArray(runs.data?.items) ? runs.data.items : [];
  const totals = { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
  let usageRuns = 0;
  let failedRuns = 0;
  const growthModels = new Map();
  for (const run of runRows) {
    if (run?.result === 'failed' || run?.result === 'error') failedRuns += 1;
    const usage = run?.usage;
    if (!usage) continue;
    usageRuns += 1;
    for (const key of Object.keys(totals)) {
      if (Number.isFinite(usage[key])) totals[key] += usage[key];
    }
    const modelKey = `${usage.provider ?? '未知'}\u0000${usage.model ?? '未知'}`;
    const row = growthModels.get(modelKey) ?? { provider: usage.provider ?? '未知', model: usage.model ?? '未知', calls: 0, totalTokens: 0, runs: 0 };
    row.calls += Number.isFinite(usage.calls) ? usage.calls : 0;
    row.totalTokens += Number.isFinite(usage.totalTokens) ? usage.totalTokens : 0;
    row.runs += 1;
    growthModels.set(modelKey, row);
  }

  const data = {
    ownerBudget: ownerBudget.ok ? { ...ownerBudget.budget, catalog: budgetCatalog } : { available: false, catalog: budgetCatalog },
    defaults: {
      chat: chatDefault ? { ...settingView(chatDefault), source: 'dsh-settings agent-default-model' } : { value: null, source: 'dsh-settings', note: '未找到 agent-default-model 配置项' },
      work: {
        source: 'muse tasks collect control.selection；未记录时回退宿主默认',
        observedModels: [...workModels.values()],
        scope: `最近 ${taskRows.length} 个任务`,
        statusCounts,
      },
      background: s ? {
        selection: s.growthModelSelection ?? null,
        status: s.growthModelStatus ?? null,
        mode: s.mode,
        budget: s.budget ?? null,
        approvals: s.approvals ?? null,
        source: 'GET /dsh-go/v1/zy/schedule',
      } : { selection: null, status: null, source: 'zy-life schedule 不可用' },
    },
    usage: {
      unit: 'tokens',
      tokenSource: 'zy-life 运行记录 usage（真实模型返回的 usage，缺失字段不推算）',
      scope: `最近 ${runRows.length} 条后台成长运行记录`,
      requests: totals.calls,
      tokens: {
        input: totals.inputTokens, output: totals.outputTokens, total: totals.totalTokens,
        cacheRead: totals.cacheReadTokens, cacheWrite: totals.cacheWriteTokens, reasoning: totals.reasoningTokens,
      },
      runsWithUsage: usageRuns,
      failedRuns,
      byModel: [...growthModels.values()],
      ledger: s ? {
        runsToday: s.runsToday ?? null,
        budget: s.budget ?? null,
        approvals: s.approvals ?? null,
        note: '额度账本按单位记录，不是供应商订阅余额；未知项保持 null。',
      } : null,
      cost: { available: false, note: '未展示供应商订阅余额；estimatedCost 仅在运行记录提供时显示。' },
      recentRuns: runRows.slice(0, 12).map((run) => ({
        id: run.id, kind: run.kind, trigger: run.trigger, status: run.status, result: run.result,
        reason: run.reason ?? null, startedAt: run.startedAt ?? null, finishedAt: run.finishedAt ?? null,
        budgetUsed: run.budgetUsed ?? null, actualUnits: run.actualUnits ?? null, produced: run.produced ?? null,
        usage: usageFields(run.usage),
      })),
    },
  };
  return { v: 1, section: 'models', generatedAt: iso(), status: errors.length ? 'degraded' : 'ok', source: 'zy-host-admin', data, errors };
}

function taskSummary(task) {
  return {
    taskId: task.taskId,
    title: truncate(task.title ?? '', 120),
    goal: truncate(task.goal ?? '', 500),
    status: task.status ?? 'unknown',
    outcome: task.outcome ?? null,
    detail: task.detail ? truncate(task.detail, 300) : null,
    createdAt: task.createdAt ?? null,
    updatedAt: task.updatedAt ?? null,
    terminalAt: task.terminalAt ?? null,
    chatSessionId: task.chat?.sessionId ?? null,
    workSessionId: task.work?.sessionId ?? task.workSessionId ?? null,
    requestId: task.requestId ?? null,
    model: task.control?.selection ?? null,
    reviewState: task.reviewState ?? null,
    reviewMode: task.reviewMode ?? null,
    browser: task.browser ? {
      state: task.browser.state ?? null, url: task.browser.url ?? null, origin: task.browser.origin ?? null,
      controlEpoch: task.browser.controlEpoch ?? null, taskId: task.browser.taskId ?? null,
    } : null,
    receipt: task.receipt ? {
      state: task.receipt.state ?? null,
      verified: task.receipt.verified === true,
      summary: task.receipt.summary ? truncate(task.receipt.summary, 300) : null,
      stopReason: task.receipt.stopReason ?? null,
      message: task.receipt.message ? truncate(task.receipt.message, 200) : null,
    } : null,
    native: task.native ? {
      active: task.native.active === true,
      running: task.native.running === true,
      queued: task.native.queued === true,
      cursor: task.native.cursor ?? null,
      turn: task.native.turn ?? null,
    } : null,
    timing: task.timing ?? null,
  };
}

function extractEventText(event) {
  const data = event?.data;
  if (!data || typeof data !== 'object') return '';
  for (const candidate of [data.text, data.delta, data.message?.content, data.content, data.reason?.message]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
    if (Array.isArray(candidate)) {
      const joined = candidate
        .map((block) => (typeof block === 'string' ? block : block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
        .filter(Boolean).join(' ');
      if (joined.trim()) return joined;
    }
  }
  return '';
}

async function readSessionLog(webCtx, sessionId) {
  const controller = (() => { try { return webCtx.get?.('sessionController'); } catch { return null; } })();
  if (!controller || typeof controller.events !== 'function') {
    return { available: false, reason: 'sessionController 不可用', events: [] };
  }
  try {
    const page = await controller.events({ address: { kind: 'session', sessionId }, maxMessages: 40 }, new AbortController().signal);
    const records = Array.isArray(page?.records) ? page.records : [];
    return {
      available: true,
      hasMore: Boolean(page?.hasMore),
      events: records.slice(-40).map((record) => {
        const event = record?.event ?? {};
        return {
          seq: event.seq ?? null,
          type: event.type ?? 'unknown',
          at: event.at ?? event.timestamp ?? null,
          text: truncate(extractEventText(event), 280),
        };
      }),
    };
  } catch (error) {
    return { available: false, reason: `读取会话事件失败：${error?.code ?? error?.message ?? 'unknown'}`, events: [] };
  }
}

export async function buildTasks(ctx, url) {
  const sessionId = url.searchParams.get('session');
  if (sessionId) {
    if (!/^[A-Za-z0-9_.:-]{6,200}$/.test(sessionId)) {
      return { v: 1, section: 'tasks', generatedAt: iso(), status: 'invalid', httpStatus: 400, data: { session: null }, errors: [{ source: 'session', code: 'invalid-session-id', message: '会话 ID 无效' }] };
    }
    const controller = (() => { try { return ctx.webCtx.get?.('sessionController'); } catch { return null; } })();
    if (!controller || typeof controller.state !== 'function' || typeof controller.events !== 'function') {
      return { v: 1, section: 'tasks', generatedAt: iso(), status: 'unavailable', httpStatus: 503, data: { session: null }, errors: [{ source: 'session', code: 'native-session-unavailable', message: '宿主 sessionController 不可用' }] };
    }
    let state = null;
    let stateError = null;
    try {
      state = await controller.state({ sessionId }, new AbortController().signal);
    } catch (error) {
      stateError = error;
    }
    const log = stateError ? { available: false, reason: `读取会话状态失败：${stateError?.code ?? stateError?.message ?? 'unknown'}`, events: [] } : await readSessionLog(ctx.webCtx, sessionId);
    if (stateError) {
      const notFound = stateError?.code === 'session/not-found' || /not found/i.test(String(stateError?.message ?? ''));
      return {
        v: 1, section: 'tasks', generatedAt: iso(), status: notFound ? 'not-found' : 'unavailable', httpStatus: notFound ? 404 : 502,
        source: 'sessionController.state + events', data: { session: { sessionId, state: null, log } },
        errors: [{ source: 'session', code: stateError?.code ?? 'session-state-failed', message: String(stateError?.message ?? '读取会话失败') }],
      };
    }
    return {
      v: 1, section: 'tasks', generatedAt: iso(), status: 'ok', source: 'sessionController.state + events',
      data: { session: { sessionId, state, log } },
      errors: log.available ? [] : [{ source: 'session-log', message: log.reason }],
    };
  }
  const detailId = url.searchParams.get('detail');
  if (detailId) {
    const encoded = encodeURIComponent(detailId);
    const response = await bridgeGet(ctx.bridge, `/v1/muse/tasks/${encoded}`, 8000);
    if (!response.ok || !response.data?.task) {
      return { v: 1, section: 'tasks', generatedAt: iso(), status: 'unavailable', data: { task: null, log: null }, errors: [{ source: 'muse-tasks', message: response.error ?? '任务不存在' }] };
    }
    const task = response.data.task;
    const workSessionId = task.work?.sessionId ?? task.workSessionId ?? null;
    const log = workSessionId ? await readSessionLog(ctx.webCtx, workSessionId) : { available: false, reason: '该任务没有 Work 会话', events: [] };
    return {
      v: 1, section: 'tasks', generatedAt: iso(), status: 'ok',
      source: 'GET /dsh-go/v1/muse/tasks/<id> + sessionController.events',
      data: { task: taskSummary(task), detail: {
        originChatMessageId: task.originChatMessageId ?? null,
        reviewState: task.reviewState ?? null,
        reviewMode: task.reviewMode ?? null,
        reviewBlockedReason: task.reviewBlockedReason ?? null,
        deliveredMessageId: task.deliveredMessageId ?? null,
        receiptEventSeq: task.receiptEventSeq ?? null,
        timing: task.timing ?? null,
        control: task.control ? {
          mode: task.control.mode ?? null,
          executionMode: task.control.executionMode ?? null,
          selection: task.control.selection ?? null,
          review: task.control.review ?? null,
          reviewState: task.control.reviewState ?? null,
        } : null,
      }, log },
      errors: log.available ? [] : [{ source: 'session-log', message: log.reason }],
    };
  }
  const limit = parseLimit(url.searchParams.get('limit'), 10, 50);
  const cursor = clampInt(url.searchParams.get('cursor'), 0, 5000, 0);
  const response = await bridgeGet(ctx.bridge, '/v1/muse/tasks?limit=50', 10000);
  if (!response.ok) {
    return { v: 1, section: 'tasks', generatedAt: iso(), status: 'unavailable', data: { tasks: [], total: 0, nextCursor: null }, errors: [{ source: 'muse-tasks', message: response.error }] };
  }
  const tasks = Array.isArray(response.data?.tasks) ? response.data.tasks : [];
  const slice = tasks.slice(cursor, cursor + limit);
  const nextCursor = cursor + limit < tasks.length ? String(cursor + limit) : null;
  return {
    v: 1, section: 'tasks', generatedAt: iso(), status: 'ok',
    source: 'GET /dsh-go/v1/muse/tasks (返回最近 50 个任务，分页在宿主侧切片)',
    data: {
      tasks: slice.map(taskSummary),
      total: tasks.length,
      offset: cursor,
      limit,
      nextCursor,
      note: tasks.length >= 50 ? '仅展示最近 50 个原生任务；更早记录请到原生会话查看。' : null,
    },
    errors: [],
  };
}

export async function buildGrowth(ctx) {
  const errors = [];
  const [schedule, feed, ideas, goals, links, runs, preferences] = await Promise.all([
    bridgeGet(ctx.bridge, '/v1/zy/schedule', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/feed/items?limit=10', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/ideas?limit=10', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/goals?limit=10', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/work-links?limit=20', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/schedule/runs?limit=10', 5000),
    bridgeGet(ctx.bridge, '/v1/zy/ideas/preferences', 5000),
  ]);
  for (const [name, response] of [['schedule', schedule], ['feed', feed], ['ideas', ideas], ['goals', goals], ['work-links', links], ['runs', runs], ['idea-preferences', preferences]]) {
    if (!response.ok) errors.push({ source: name, message: response.error });
  }
  const feedItems = (feed.ok && Array.isArray(feed.data?.items) ? feed.data.items : []).map((item) => ({
    id: item.id, title: truncate(item.title ?? '', 160), summary: truncate(item.summary ?? '', 400),
    verification: item.verification ?? null, generatedAt: item.generatedAt ?? null, eventAt: item.eventAt ?? null,
    runId: item.runId ?? null, linkedIdeaId: item.linkedIdeaId ?? null,
    linkedGoalIds: Array.isArray(item.linkedGoalIds) ? item.linkedGoalIds : [],
    linkedTaskIds: Array.isArray(item.linkedTaskIds) ? item.linkedTaskIds : [],
    chatSessionId: item.chatSessionId ?? null, feedback: item.feedback ?? null,
  }));
  const ideasItems = (ideas.ok && Array.isArray(ideas.data?.items) ? ideas.data.items : []).map((idea) => ({
    id: idea.id, title: truncate(idea.title ?? '', 160), description: truncate(idea.description ?? '', 400),
    status: idea.status ?? null, proposalType: idea.proposalType ?? null, feasibility: idea.feasibility ?? null,
    source: idea.source ?? null, relatedFeedId: idea.relatedFeedId ?? null,
    linkedGoalIds: Array.isArray(idea.linkedGoalIds) ? idea.linkedGoalIds : [],
    conversionState: idea.conversionState ?? null, work: idea.work ?? null,
    requiredCapabilities: idea.requiredCapabilities ?? [], targetUrls: Array.isArray(idea.targetUrls) ? idea.targetUrls.slice(0, 6) : [],
    updatedAt: idea.updatedAt ?? null, createdAt: idea.createdAt ?? null,
  }));
  const goalsItems = (goals.ok && Array.isArray(goals.data?.items) ? goals.data.items : []).map((goal) => ({
    id: goal.id, title: truncate(goal.title ?? '', 160), description: truncate(goal.description ?? '', 400),
    phase: goal.phase ?? null, stage: goal.stage ?? null, important: goal.important === true,
    nextStep: goal.nextStep ? truncate(goal.nextStep, 240) : null, source: goal.source ?? null,
    work: goal.work ?? null, createdAt: goal.createdAt ?? null, updatedAt: goal.updatedAt ?? null,
  }));
  const linkItems = (links.ok && Array.isArray(links.data?.items) ? links.data.items : []).map((link) => ({
    id: link.id, kind: link.kind ?? null, refId: link.refId ?? null, taskId: link.taskId ?? null,
    status: link.status ?? null, outcome: link.outcome ?? null, updatedAt: link.updatedAt ?? null,
  }));
  const runItems = (runs.ok && Array.isArray(runs.data?.items) ? runs.data.items : []).map((run) => ({
    id: run.id, kind: run.kind, trigger: run.trigger, status: run.status, result: run.result,
    reason: run.reason ?? null, startedAt: run.startedAt ?? null, finishedAt: run.finishedAt ?? null,
    budgetUsed: run.budgetUsed ?? null, produced: run.produced ?? null, itemIds: Array.isArray(run.itemIds) ? run.itemIds : [],
    usage: usageFields(run.usage),
  }));
  return {
    v: 1, section: 'growth', generatedAt: iso(), status: errors.length ? 'degraded' : 'ok',
    source: 'zy-life/1 (GET schedule, feed/items, ideas, goals, work-links, schedule/runs, ideas/preferences)',
    data: {
      schedule: schedule.ok ? schedule.data?.schedule ?? null : null,
      feed: feedItems,
      ideas: ideasItems,
      goals: goalsItems,
      workLinks: linkItems,
      runs: runItems,
      preferences: preferences.ok ? preferences.data?.preferences ?? null : null,
      pageScope: '各列表最多最近 10 条（work-links 20 条）；完整分页由原生 API 提供',
    },
    errors,
  };
}

export async function buildPermissions(ctx) {
  const errors = [];
  const [caps, catalog, schedule, described, browserProbe, ownerPolicy] = await Promise.all([
    bridgeGet(ctx.bridge, '/v1/capabilities', 4000),
    bridgeGet(ctx.bridge, '/v1/zy/catalog', 4000),
    bridgeGet(ctx.bridge, '/v1/zy/schedule', 4000),
    Promise.resolve(selectedSettings(ctx.webCtx, ctx.config.settingsNamespaces)),
    ctx.bridge.get('/v1/browser/screen', { probe: true, timeoutMs: 2000 }).catch((error) => ({ status: 0, error })),
    readOwnerPolicy(ctx),
  ]);
  if (!caps.ok) errors.push({ source: 'bridge', message: caps.error });
  if (!catalog.ok) errors.push({ source: 'zy-catalog', message: catalog.error });
  if (!schedule.ok) errors.push({ source: 'schedule', message: schedule.error });
  if (!described.ok) errors.push({ source: 'settings', message: described.error });

  const s = schedule.ok ? schedule.data?.schedule : null;
  const groups = [
    {
      id: 'settings',
      title: '宿主原生设置（可编辑）',
      source: 'dsh-settings.describe(redactSecrets) + settings.update',
      editable: true,
      action: 'settings.update',
      descriptors: described.descriptors,
      note: described.ok ? '仅展示 allowlist 命名空间；修改走原生 settings.update，并在响应中返回新的 revision 与回读值。' : described.error,
    },
    {
      id: 'background',
      title: '后台与模型授权',
      source: 'zy-life schedule',
      editable: Boolean(s) && !(s?.emergencyStopped === true),
      action: 'growth.set-approvals',
      value: s ? {
        mode: s.mode, enabled: s.enabled, emergencyStopped: s.emergencyStopped,
        approvals: s.approvals, budget: s.budget, growthModelSelection: s.growthModelSelection,
      } : null,
      note: s?.emergencyStopped ? '紧急停止中：需先恢复后再修改授权/调度。' : '沿用 zy-life 原有审批语义；保存走 PUT /zy/schedule。',
    },
    {
      id: 'capabilities',
      title: '实际能力与访问边界（只读）',
      source: 'bridge capabilities + zy-life catalog',
      editable: false,
      value: {
        routeAuthentication: 'WebServer required + owner-only（guest/share-viewer 403）',
        bridge: caps.ok ? { version: caps.data?.bridge ?? null, capabilities: caps.data?.capabilities ?? [] } : null,
        zyLife: catalog.ok ? {
          contract: catalog.data?.contract ?? null,
          capabilities: catalog.data?.capabilities ?? [],
          permissions: catalog.data?.permissions ?? null,
        } : null,
        browser: browserState(browserProbe),
      },
    },
    {
      id: 'unified-policy',
      title: '统一主人开关与全局策略',
      source: 'GET/POST /dsh-go/v1/owner-policy（同一原生主人策略）',
      editable: ownerPolicy.ok,
      available: ownerPolicy.ok,
      action: ownerPolicy.ok ? 'policy.update' : null,
      value: ownerPolicy.ok ? { ...publicOwnerPolicy(ownerPolicy.policy), modes: [...OWNER_POLICY_MODES] } : null,
      note: ownerPolicy.ok
        ? '修改 Chat 能力与浏览器策略，使用原生 revision 写入、回读；私有主人规则保留于原生设置，不下发本后台。标准 Work 的原生权限不受此处开关影响。'
        : '当前宿主的原生主人策略不可用；不显示或保存虚假开关。',
    },
  ];
  return {
    v: 1, section: 'permissions', generatedAt: iso(), status: errors.length ? 'degraded' : 'ok',
    source: 'zy-host-admin view schema v1 (native settings + zy-life schedule + bridge capabilities)',
    data: { schemaVersion: 1, groups },
    errors,
  };
}

function traceVersion(trace) {
  const stable = JSON.stringify([trace?.id ?? '', trace?.ts ?? null, trace?.summary ?? null, trace?.userText ?? null, trace?.agentText ?? null, trace?.tags ?? null]);
  // FNV-1a is enough for an optimistic-concurrency token inside one owner's admin page.
  let hash = 0x811c9dc5;
  for (let i = 0; i < stable.length; i += 1) {
    hash ^= stable.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function publicTrace(trace) {
  return {
    id: trace.id,
    ts: trace.ts ?? null,
    summary: truncate(trace.summary ?? '', 400),
    userText: truncate(trace.userText ?? '', 400),
    agentText: truncate(trace.agentText ?? '', 400),
    tags: Array.isArray(trace.tags) ? trace.tags.slice(0, 12) : [],
    episodeId: trace.episodeId ?? null,
    sessionId: trace.sessionId ?? null,
    ownerAgentKind: trace.ownerAgentKind ?? null,
    ownerProfileId: trace.ownerProfileId ?? null,
    turnId: trace.turnId ?? null,
    version: traceVersion(trace),
  };
}

// Only the active runtime persona is projected. Do not include injected
// system-prompt text, model instructions, or a fabricated owner approval.
export function activePersonaView(webCtx) {
  try {
    const persona = webCtx.get?.('dshGoPersona');
    if (!persona || typeof persona.id !== 'string' || typeof persona.name !== 'string') return null;
    return {
      id: truncate(persona.id, 120), version: truncate(String(persona.version ?? ''), 80),
      name: truncate(persona.name, 100),
      identity: typeof persona.identity === 'string' ? truncate(persona.identity, 8000) : null,
      responsibilities: Array.isArray(persona.responsibilities)
        ? persona.responsibilities.filter(x => typeof x === 'string').slice(0, 30).map(x => truncate(x, 500))
        : null,
      confirmation: ['owner-confirmed', 'source-pending'].includes(persona.approvalStatus) ? persona.approvalStatus : 'not-provided-by-runtime',
    };
  } catch { return null; }
}

export async function buildMemory(ctx, url) {
  if (url.searchParams.get('identity') === '1') {
    const persona = activePersonaView(ctx.webCtx);
    return { v: 1, section: 'memory', generatedAt: iso(), status: persona ? 'ok' : 'unavailable',
      source: 'active dshGoPersona runtime registry',
      data: { persona }, errors: persona ? [] : [{ source: 'persona', code: 'persona-unavailable', message: '当前宿主人格不可读取' }] };
  }
  const errors = [];
  const source = 'MemOS viewer REST（宿主侧代理，不下发任何 MemOS 凭据）';
  const countsScope = 'MemOS /api/v1/overview 全局计数；词条与操作按当前可信宿主主体过滤';
  const subject = await resolveMemosSubject(ctx.memos, 3000);
  const detailId = url.searchParams.get('detail');
  const listMode = url.searchParams.get('list') === '1';

  if (!subject.ok) {
    const auth = subject.kind === 'auth-required';
    const status = {
      state: auth ? 'degraded' : 'unavailable', reason: subject.error, version: null, namespace: null,
      counts: null, authRequired: auth, countsScope, source,
    };
    errors.push({ source: 'memos', code: subject.kind, message: subject.error });
    const envelope = {
      v: 1, section: 'memory', generatedAt: iso(), status: status.state, source,
      data: { status, listLoaded: false, entries: [], entry: detailId ? null : undefined, total: null, nextCursor: null },
      errors,
    };
    if (detailId) envelope.httpStatus = subject.kind === 'subject-unknown' ? 409 : 503;
    return envelope;
  }

  const namespace = { agentKind: subject.agentKind, profileId: subject.profileId, profileLabel: subject.health?.namespace?.profileLabel ?? subject.profileId };
  const [overview,initialLearning] = await Promise.all([
    ctx.memos.get('/api/v1/overview', { timeoutMs: 3000 }),
    !detailId&&!listMode?readMemoryLearning(ctx,subject):Promise.resolve(null),
  ]);
  const authRequired = overview.status === 401 || overview.status === 403;
  if (authRequired) errors.push({ source: 'memos', code: 'memory-auth-required', message: 'MemOS 已启用认证，宿主侧没有会话；不读取也不修改词条' });
  else if (!overview.ok) errors.push({ source: 'memos', message: overview.error ?? overview.code ?? 'MemOS overview 不可用' });

  const status = {
    state: authRequired||!overview.ok ? 'degraded' : 'healthy',
    reason: authRequired ? 'MemOS 已启用认证，宿主侧没有会话；不读取也不修改词条' : !overview.ok?'记忆概览读取失败；不能据此宣称完全正常':null,
    version: subject.health?.version ?? null,
    namespace,
    counts: overview.ok ? {
      traces: overview.data?.traces ?? null,
      episodes: overview.data?.episodes ?? null,
      skills: overview.data?.skills?.total ?? null,
      policies: overview.data?.policies?.total ?? null,
      worldModels: overview.data?.worldModels ?? null,
    } : null,
    authRequired,
    countsScope,
    source,
  };

  if (detailId) {
    if (typeof detailId !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(detailId)) {
      return { v: 1, section: 'memory', generatedAt: iso(), status: 'invalid', httpStatus: 400, source, data: { status, entries: [], entry: null }, errors: [{ source: 'request', code: 'invalid-memory-id', message: '记忆 ID 无效' }] };
    }
    const got = await getScopedTrace(ctx.memos, subject, detailId);
    if (!got.ok) {
      const notFound = got.kind === 'not-found';
      return {
        v: 1, section: 'memory', generatedAt: iso(), status: notFound ? 'not-found' : 'unavailable',
        httpStatus: notFound ? 404 : (got.kind === 'auth-required' ? 503 : 502), source,
        data: { status, entries: [], entry: null },
        errors: [{ source: 'memos', code: notFound ? 'memory-not-found' : (got.kind === 'auth-required' ? 'memory-auth-required' : 'memory-unavailable'), message: notFound ? '记忆不存在或不属于当前主体' : got.error }],
      };
    }
    const entry = publicTrace(got.trace);
    return { v: 1, section: 'memory', generatedAt: iso(), status: 'ok', source, data: { status, listLoaded: false, entry, entries: [entry], total: null, nextCursor: null }, errors };
  }

  if (!listMode) {
    const learning = authRequired ? {ok:false,reason:'native-auth-required'} : initialLearning;
    return { v: 1, section: 'memory', generatedAt: iso(), status: authRequired||!overview.ok ? 'degraded' : 'ok', source, data: { status, learning:learning?.ok?{available:true,...learning.public}:{available:false,reason:learning?.reason??'config-unavailable'}, listLoaded: false, entries: [], total: null, nextCursor: null }, errors };
  }
  if (authRequired) {
    return { v: 1, section: 'memory', generatedAt: iso(), status: 'degraded', source, data: { status, listLoaded: false, entries: [], total: null, nextCursor: null }, errors };
  }

  const limit = parseLimit(url.searchParams.get('limit'), 10, 30);
  const offset = clampInt(url.searchParams.get('offset'), 0, 100000, 0);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
  const query = subjectQuery(subject, { limit: String(limit), offset: String(offset), includeTotal: 'true', ...(q ? { q } : {}) });
  const traces = await ctx.memos.get(`/api/v1/traces?${query}`, { timeoutMs: 6000 });
  if (traces.status === 401 || traces.status === 403) {
    errors.push({ source: 'memos', code: 'memory-auth-required', message: 'MemOS 已启用认证，宿主侧没有会话' });
    status.state = 'degraded';
    status.authRequired = true;
    status.reason = 'MemOS 已启用认证，宿主侧没有会话';
    return { v: 1, section: 'memory', generatedAt: iso(), status: 'degraded', source, data: { status, listLoaded: false, entries: [], total: null, nextCursor: null }, errors };
  }
  if (!traces.ok) {
    errors.push({ source: 'traces', message: traces.error ?? traces.code });
    return { v: 1, section: 'memory', generatedAt: iso(), status: 'degraded', source, data: { status, listLoaded: true, entries: [], total: null, nextCursor: null, query: q }, errors };
  }
  const rows = Array.isArray(traces.data?.traces) ? traces.data.traces : [];
  const nextOffset = traces.data?.nextOffset ?? (rows.length === limit ? offset + limit : null);
  return {
    v: 1, section: 'memory', generatedAt: iso(), status: 'ok', source: `${source} · GET /api/v1/traces`,
    data: {
      status,
      listLoaded: true,
      query: q,
      offset,
      limit,
      total: traces.data?.total ?? null,
      nextCursor: nextOffset === null || nextOffset === undefined ? null : String(nextOffset),
      entries: rows.map(publicTrace),
    },
    errors,
  };
}

export { traceVersion };
