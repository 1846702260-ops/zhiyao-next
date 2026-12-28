const SECTIONS = [
  { id: 'overview', label: '运行总览' },
  { id: 'models', label: '模型与用量' },
  { id: 'tasks', label: '任务与成长' },
  { id: 'memory', label: '记忆中心' },
  { id: 'permissions', label: '权限与配置' },
  { id: 'backup', label: '数据与备份' },
];

const state = {
  section: 'overview',
  token: 0,
  loading: false,
  loadedAt: null,
  cache: {},
  memory: { loaded: false, offset: 0, query: '', listData: null, loadingList: false, error: null },
  tasks: { offset: 0, limit: 10 },
  backup: { result: null },
};

const modal = document.getElementById('modal');
const modalBody = document.getElementById('modal-body');

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child?.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

function fmtTime(value) {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtTokens(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

const STATUS_KIND = { healthy: 'ok', ok: 'ok', present: 'ok', degraded: 'warn', warn: 'warn', unknown: 'muted', unavailable: 'bad', error: 'bad', corrupt: 'bad', 'corrupt-manifest': 'bad' };
const STATUS_LABEL = { healthy: '正常', ok: '正常', degraded: '降级', unavailable: '不可用', unknown: '未知', present: '已生成', corrupt: '损坏', 'corrupt-manifest': '清单损坏' };

function badge(status, label) {
  const kind = STATUS_KIND[status] ?? 'muted';
  return h('span', { class: `badge badge-${kind}` }, label ?? STATUS_LABEL[status] ?? status ?? '未知');
}
function tagLabel(tag) { return h('span', { class: 'badge badge-muted' }, tag); }

function card(title, options = {}, ...children) {
  const { badgeNode = null, hint = null, source = null, className = '' } = options;
  return h('section', { class: `card ${className}`.trim() },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', {}, title), hint ? h('p', { class: 'hint' }, hint) : null),
      badgeNode),
    ...children.filter((child) => child !== null && child !== undefined && child !== false),
    source ? h('p', { class: 'source' }, `来源：${source}`) : null);
}

function kv(rows) {
  const dl = h('dl', { class: 'kv' });
  for (const [key, value] of rows) {
    if (value === undefined) continue;
    const content = value === null ? '—' : value;
    dl.append(h('dt', {}, key), h('dd', {}, content));
  }
  return dl;
}

function errorsBox(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return h('div', { class: 'error-box' }, ...errors.map((error) => h('div', {}, `${error.source ?? '来源'}：${error.message ?? '错误'}`)));
}

function emptyBox(text) { return h('div', { class: 'empty' }, text); }
function mono(text) { return h('span', { class: 'mono' }, text); }

let toastTimer = null;
function toast(message, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  const raw = await response.text();
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  if (!response.ok) {
    const error = new Error(body?.error?.message ?? `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = body?.error?.code;
    throw error;
  }
  return body;
}

function openModal(build) {
  modalBody.replaceChildren();
  build(modalBody);
  modal.onclick = (event) => { if (event.target === modal) modal.close(); };
  if (!modal.open) modal.showModal();
}
function closeModal() { if (modal.open) modal.close(); }

function confirmDialog({ title, message, confirmLabel = '确认', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      modal.removeEventListener('close', onClose);
      if (modal.open) modal.close();
      resolve(value);
    };
    const onClose = () => finish(false);
    modal.addEventListener('close', onClose);
    openModal((root) => {
      root.append(
        h('h3', {}, title),
        h('p', { class: 'pre' }, message),
        h('div', { class: 'row end' },
          h('button', { type: 'button', class: 'btn', onClick: () => finish(false) }, '取消'),
          h('button', { type: 'button', class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onClick: () => finish(true) }, confirmLabel)),
      );
    });
  });
}

async function runAction(button, action, payload = {}, options = {}) {
  if (button?.dataset.pending === '1') return null;
  if (options.confirmText) {
    const ok = await confirmDialog({ title: options.confirmTitle ?? '确认操作', message: options.confirmText, confirmLabel: options.confirmLabel ?? '确认', danger: options.danger === true });
    if (!ok) return null;
  }
  if (button) { button.dataset.pending = '1'; button.disabled = true; }
  const requestId = `${action.replace(/[^a-zA-Z0-9]/g, '-')}-${crypto.randomUUID().replace(/-/g, '')}`.slice(0, 120);
  try {
    const result = await api('/zy-admin/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, requestId, ...payload }),
    });
    if (options.onSuccess) options.onSuccess(result);
    return result;
  } catch (error) {
    toast(`${error.code ? `${error.code}：` : ''}${error.message}`, true);
    return null;
  } finally {
    if (button) { delete button.dataset.pending; button.disabled = false; }
  }
}

function hashSection() {
  const id = location.hash.slice(1);
  return SECTIONS.some((section) => section.id === id) ? id : 'overview';
}

function renderNav() {
  const nav = document.getElementById('nav');
  nav.replaceChildren(...SECTIONS.map((section) => h('button', {
    type: 'button',
    'aria-current': section.id === state.section ? 'page' : null,
    onClick: () => { if (location.hash.slice(1) !== section.id) location.hash = section.id; else loadSection(section.id); },
  }, section.label)));
}

function go(id) {
  if (location.hash.slice(1) !== id) location.hash = id;
  else loadSection(id);
}

async function loadSection(id, { silent = false } = {}) {
  state.section = id;
  state.loading = !silent;
  if (!silent) state.loadedAt = null;
  renderNav();
  if (!silent) render();
  const token = ++state.token;
  let result;
  try {
    if (id === 'tasks') {
      const [tasksResult, growthResult] = await Promise.allSettled([
        api(`/zy-admin/api/tasks?limit=${state.tasks.limit}&cursor=${state.tasks.offset}`),
        api('/zy-admin/api/growth'),
      ]);
      result = {
        tasks: tasksResult.status === 'fulfilled' ? tasksResult.value : { status: 'unavailable', data: { tasks: [], total: 0, nextCursor: null, offset: 0 }, errors: [{ source: 'tasks', message: tasksResult.reason?.message ?? '加载失败' }] },
        growth: growthResult.status === 'fulfilled' ? growthResult.value : { status: 'unavailable', data: null, errors: [{ source: 'growth', message: growthResult.reason?.message ?? '加载失败' }] },
      };
    } else if (id === 'memory') {
      result = await api('/zy-admin/api/memory');
      if (state.memory.loaded) {
        try { state.memory.listData = await api(memoryListUrl()); state.memory.error = null; }
        catch (error) { state.memory.error = error.message; }
      }
    } else {
      result = await api(`/zy-admin/api/${id}`);
    }
    if (token !== state.token) return;
    state.cache[id] = result;
  } catch (error) {
    if (token !== state.token) return;
    state.cache[id] = { status: 'unavailable', data: null, errors: [{ source: 'admin-api', message: error.code ? `${error.code}：${error.message}` : error.message }] };
  }
  state.loading = false;
  state.loadedAt = Date.now();
  render();
}

/* ---------- section renderers ---------- */

function renderOverview(envelope) {
  const data = envelope?.data;
  if (!data) return [errorsBox(envelope?.errors), emptyBox('没有运行总览数据')];
  const nodes = [];
  nodes.push(errorsBox(envelope.errors));
  const health = data.health ?? {};
  const healthCards = [];
  const healthCard = (title, entry, rows = []) => card(title, { badgeNode: badge(entry?.status ?? 'unknown') }, kv(rows), [entry?.source ? h('p', { class: 'source' }, `来源：${entry.source}`) : null]);
  healthCards.push(healthCard('宿主 Web', health.webServer, [['状态', health.webServer?.source ?? '—']]));
  healthCards.push(healthCard('桥接 Bridge', health.bridge, [
    ['版本', health.bridge?.version ?? '—'],
    ['能力数', health.bridge?.capabilities ?? '—'],
    ['原因', health.bridge?.reason ?? null],
  ]));
  healthCards.push(healthCard('MemOS 记忆', health.memos, [
    ['版本', health.memos?.version ?? '—'],
    ['运行时长', Number.isFinite(health.memos?.uptimeMs) ? `${Math.round(health.memos.uptimeMs / 60000)} 分钟` : '—'],
    ['原因', health.memos?.reason ?? null],
  ]));
  healthCards.push(healthCard('受控浏览器', health.browser, [['原因', health.browser?.reason ?? null]]));
  const g = health.growth ?? {};
  healthCards.push(card('后台成长', { badgeNode: badge(g.status ?? 'unknown') }, kv([
    ['是否启用', g.enabled === true ? '已启用' : '未启用'],
    ['模式', g.mode ?? '—'],
    ['紧急停止', g.emergencyStopped === true ? '是' : '否'],
    ['下次运行', fmtTime(g.nextRunAt)],
    ['最近结果', g.lastResult ? `${g.lastResult.result ?? ''} ${g.lastResult.reason ?? ''}`.trim() || '—' : '—'],
    ['计划说明', g.planNote ?? null],
    ['原因', g.reason ?? null],
  ]),
  (g.recentActivity ?? []).length ? h('ul', { class: 'list' }, ...g.recentActivity.map((run) => h('li', { class: 'item' },
    h('div', { class: 'item-head' }, h('h4', {}, `${run.id ?? ''} · ${run.kind ?? ''}`), badge(run.result ?? 'unknown')),
    h('p', {}, `${run.trigger ?? ''} · 产出 ${run.produced ?? 0} · 完成 ${fmtTime(run.finishedAt)}${run.reason ? ` · ${run.reason}` : ''}`)))) : null,
  [g.source ? h('p', { class: 'source' }, `来源：${g.source}`) : null]));
  healthCards.push(healthCard('隧道', health.tunnel, [['原因', health.tunnel?.reason ?? null]]));
  nodes.push(h('div', { class: 'grid' }, ...healthCards));

  nodes.push(h('div', { class: 'grid' },
    card('版本与运行环境', {}, kv([
      ['DSH', data.versions?.dsh],
      ['Node', data.versions?.node],
      ['桥接 Bridge', data.versions?.bridge ?? '—'],
      ['后台插件', data.versions?.plugin],
      ['PID', data.runtime?.pid],
      ['运行时长', `${data.runtime?.uptimeSec ?? 0} 秒`],
      ['启动时间', fmtTime(data.runtime?.startedAt)],
      ['平台', data.runtime?.platform],
      ['DSH_HOME', mono(data.runtime?.dshHome)],
    ])),
    card('系统', {}, kv([
      ['采样时间', fmtTime(data.system?.now)],
      ['主机名', data.system?.hostname],
      ['CPU 核数', data.system?.cpuCount],
      ['负载', (data.system?.loadavg ?? []).map((n) => n.toFixed(2)).join(' / ')],
      ['内存', `${fmtBytes(data.system?.memory?.freeBytes)} 可用 / ${fmtBytes(data.system?.memory?.totalBytes)}`],
      ['进程 RSS', fmtBytes(data.system?.memory?.processRssBytes)],
      ['磁盘', data.system?.disk ? `${fmtBytes(data.system.disk.freeBytes)} 可用 / ${fmtBytes(data.system.disk.totalBytes)}` : '—'],
    ]))));
  if (Array.isArray(data.bridgeCapabilities)) {
    nodes.push(card('Bridge 能力', { hint: '宿主实际报告的 /dsh-go/v1/capabilities' }, h('div', { class: 'badge-list' }, ...data.bridgeCapabilities.map(tagLabel))));
  }
  nodes.push(h('p', { class: 'source' }, `来源：${envelope.source ?? 'zy-host-admin'}`));
  return nodes;
}

function renderBackgroundControls(bg) {
  const currentSelection = bg?.selection ?? null;
  const status = bg?.status ?? null;
  const providerInput = h('input', { type: 'text', value: currentSelection?.provider ?? '', placeholder: 'provider，如 lab', 'aria-label': '后台模型 provider' });
  const modelInput = h('input', { type: 'text', value: currentSelection?.model ?? '', placeholder: 'model，如 synthetic-slow', 'aria-label': '后台模型 model' });
  const effortInput = h('input', { type: 'text', value: currentSelection?.reasoningEffort ?? '', placeholder: '可选，如 off', 'aria-label': '后台模型推理强度' });
  providerInput.value = currentSelection?.provider ?? '';
  modelInput.value = currentSelection?.model ?? '';
  effortInput.value = currentSelection?.reasoningEffort ?? '';
  const saveModelBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存后台模型');
  saveModelBtn.addEventListener('click', () => {
    const provider = providerInput.value.trim();
    const model = modelInput.value.trim();
    const effort = effortInput.value.trim();
    if (!provider || !model) { toast('provider 和 model 不能为空', true); return; }
    const selection = { provider, model, ...(effort ? { reasoningEffort: effort } : {}) };
    if (JSON.stringify(selection) === JSON.stringify(currentSelection ?? {}) && !(currentSelection?.reasoningEffort && !effort)) { toast('后台模型未变化'); return; }
    runAction(saveModelBtn, 'growth.set-model', { selection, expectedSelection: currentSelection }, {
      confirmText: `将后台成长模型设为 ${provider}/${model}${effort ? `（${effort}）` : ''}。写入走 zy-life 原生 schedule 并回读；模型可用性与费用分类由宿主原生 inspectors 判定；变更模型会按原生语义清除付费/未知费用授权。`,
      onSuccess: () => { toast('后台模型已保存并回读'); loadSection('models', { silent: true }); },
    });
  });
  const clearModelBtn = h('button', { type: 'button', class: 'btn' }, '清空后台模型');
  clearModelBtn.addEventListener('click', () => {
    if (!currentSelection) { toast('当前未配置后台模型'); return; }
    runAction(clearModelBtn, 'growth.set-model', { selection: null, expectedSelection: currentSelection }, {
      confirmText: '清空后台成长模型选择？不会回退到 Chat/Work 默认模型；清空后后台运行会按原生规则跳过。',
      onSuccess: () => { toast('后台模型已清空'); loadSection('models', { silent: true }); },
    });
  });
  const budget = bg?.budget ?? {};
  const budgetFields = [
    ['maxModelUnitsPerDay', '每日模型单位', 0], ['maxRunsPerDay', '每日运行次数', 1], ['maxItemsPerRun', '每次条数', 1],
    ['maxReads', '每次阅读上限', 1], ['maxQueries', '每次查询上限', 1], ['maxRemindersPerDay', '每日提醒上限', 0],
  ];
  const budgetInputs = {};
  const budgetNodes = budgetFields.map(([key, label, min]) => {
    const input = h('input', { type: 'number', min: String(min), 'aria-label': label });
    input.value = budget[key] ?? '';
    budgetInputs[key] = input;
    return h('label', { class: 'field' }, h('span', {}, `${label}（${key}）`), input);
  });
  const saveBudgetBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存预算');
  saveBudgetBtn.addEventListener('click', () => {
    const patch = {};
    for (const [key] of budgetFields) {
      const raw = budgetInputs[key].value.trim();
      const value = Number(raw);
      if (raw === '' || !Number.isInteger(value)) { toast(`${key} 必须是整数`, true); return; }
      if (value !== budget[key]) patch[key] = value;
    }
    if (Object.keys(patch).length === 0) { toast('预算未变化'); return; }
    const expectedBudget = Object.fromEntries(budgetFields.map(([key]) => [key, budget[key] ?? 0]));
    runAction(saveBudgetBtn, 'growth.set-budget', { budget: patch, expectedBudget }, {
      confirmText: `将修改后台预算：${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(' · ')}。写入走 zy-life 原生 schedule 并回读；不会立即触发模型调用。`,
      onSuccess: () => { toast('预算已保存并回读'); loadSection('models', { silent: true }); },
    });
  });
  return card('后台模型与预算（原生控制）', {
    hint: '走 zy-life 原生 PUT /zy/schedule + 回读；不新建授权机制，不自动降级或回退模型',
    badgeNode: badge(status?.available === true ? 'ok' : (status ? 'unknown' : 'muted'), status ? (status.available === true ? `可用 · ${status.costClass ?? '—'}` : '不可用') : '未知'),
  },
  kv([
    ['当前选择', currentSelection ? `${currentSelection.provider} / ${currentSelection.model}${currentSelection.reasoningEffort ? `（${currentSelection.reasoningEffort}）` : ''}` : '未配置'],
    ['可用性', status ? String(status.available) : '—'],
    ['费用分类', status?.costClass ?? '—'],
    ['费用来源', status?.costSource ?? '—'],
    ['状态原因', status?.reason ?? null],
    ['检查时间', status?.checkedAt ? fmtTime(status.checkedAt) : '—'],
  ]),
  h('div', { class: 'stack' },
    h('div', { class: 'field-row' },
      h('label', { class: 'field' }, h('span', {}, 'Provider'), providerInput),
      h('label', { class: 'field' }, h('span', {}, 'Model'), modelInput),
      h('label', { class: 'field' }, h('span', {}, 'Reasoning effort（可选）'), effortInput)),
    h('div', { class: 'row' }, saveModelBtn, clearModelBtn)),
  h('div', { class: 'field-row' }, ...budgetNodes),
  h('div', { class: 'row' }, saveBudgetBtn),
  h('p', { class: 'source' }, '来源：GET /dsh-go/v1/zy/schedule；PUT with growthModelSelection / budget；状态来自宿主原生 growthModelStatus'));
}

function renderModels(envelope) {
  if (!envelope?.data) return [errorsBox(envelope?.errors), emptyBox('模型与用量数据不可用')];
  const { defaults, usage } = envelope.data;
  const nodes = [errorsBox(envelope.errors)];
  const chat = defaults?.chat;
  const chatValue = chat?.value ?? {};
  nodes.push(h('div', { class: 'grid' },
    card('Chat 默认模型', { hint: '来自宿主原生设置 agent-default-model', badgeNode: badge(chatValue.provider && chatValue.model ? 'ok' : 'unknown') },
      kv([['Provider', chatValue.provider ?? '未设置'], ['Model', chatValue.model ?? '未设置'], ['推理强度', chatValue.reasoningEffort ?? '—'], ['Revision', chat?.revision ?? '—']]),
      h('p', { class: 'source' }, `来源：${chat?.source ?? 'dsh-settings'}`)),
    card('后台成长模型', { hint: '独立于 Chat/Work 默认，不会静默回退', badgeNode: badge(defaults?.background?.selection ? 'ok' : 'unknown') },
      kv([
        ['选择', defaults?.background?.selection ? `${defaults.background.selection.provider} / ${defaults.background.selection.model}` : '未配置'],
        ['推理强度', defaults?.background?.selection?.reasoningEffort ?? '—'],
        ['可用性', defaults?.background?.status?.available === true ? '可用' : defaults?.background?.status ? '不可用' : '—'],
        ['费用分类', defaults?.background?.status?.costClass ?? '—'],
        ['状态原因', defaults?.background?.status?.reason ?? null],
        ['调度模式', defaults?.background?.mode ?? '—'],
      ]))));
  nodes.push(renderBackgroundControls(defaults?.background ?? {}));
  const work = defaults?.work ?? {};
  nodes.push(card('Work 实际使用模型', { hint: work.scope ?? '' },
    (work.observedModels ?? []).length
      ? h('ul', { class: 'list' }, ...work.observedModels.map((row) => h('li', { class: 'item' },
          h('div', { class: 'item-head' }, h('h4', {}, `${row.provider} / ${row.model}`), badge('ok', `${row.tasks} 个任务`)),
          h('p', {}, `推理强度：${row.reasoningEffort ?? '—'}`))))
      : emptyBox('最近任务中没有记录到 control.selection'),
    h('div', { class: 'badge-list' }, ...Object.entries(work.statusCounts ?? {}).map(([status, count]) => tagLabel(`${status} ${count}`))),
    h('p', { class: 'source' }, `来源：${work.source ?? 'muse tasks'}`)));
  nodes.push(card('用量与请求', { hint: usage?.scope ?? '', badgeNode: badge(usage?.failedRuns > 0 ? 'degraded' : 'ok') },
    h('div', { class: 'grid' },
      card('合计', { className: 'flat' }, kv([
        ['模型调用', usage?.requests ?? '—'],
        ['总 tokens', fmtTokens(usage?.tokens?.total)],
        ['输入', fmtTokens(usage?.tokens?.input)],
        ['输出', fmtTokens(usage?.tokens?.output)],
        ['缓存读', fmtTokens(usage?.tokens?.cacheRead)],
        ['缓存写', fmtTokens(usage?.tokens?.cacheWrite)],
        ['推理', fmtTokens(usage?.tokens?.reasoning)],
        ['有 usage 的运行', usage?.runsWithUsage ?? '—'],
        ['失败运行', usage?.failedRuns ?? '—'],
      ])),
      card('按模型', { className: 'flat' },
        (usage?.byModel ?? []).length
          ? h('ul', { class: 'list' }, ...usage.byModel.map((row) => h('li', { class: 'item' },
              h('h4', {}, `${row.provider} / ${row.model}`),
              h('p', {}, `调用 ${row.calls} · tokens ${fmtTokens(row.totalTokens)} · ${row.runs} 次运行`))))
          : emptyBox('运行记录中没有 usage'))),
    h('p', { class: 'source' }, `来源：${usage?.tokenSource ?? 'zy-life runs.usage'}`),
    h('p', { class: 'hint' }, usage?.cost?.note ?? '未推算供应商余额。')));
  if (usage?.ledger) {
    nodes.push(card('额度账本', { hint: '按模型单位记账，不是供应商订阅余额' }, kv([
      ['今日 runs', usage.ledger.runsToday ? JSON.stringify(usage.ledger.runsToday) : '—'],
      ['预算', usage.ledger.budget ? JSON.stringify(usage.ledger.budget) : '—'],
      ['授权', usage.ledger.approvals ? Object.entries(usage.ledger.approvals).map(([k, v]) => `${k}=${v}`).join(' · ') : '—'],
    ]), h('p', { class: 'source' }, usage.ledger.note)));
  }
  nodes.push(card('最近后台运行', {},
    (usage?.recentRuns ?? []).length
      ? h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ...['运行', '类型', '结果', '模型', 'tokens', '完成时间', '原因'].map((label) => h('th', {}, label)))),
          h('tbody', {}, ...usage.recentRuns.map((run) => h('tr', {},
            h('td', {}, run.id ?? '—'), h('td', {}, run.kind ?? '—'), h('td', {}, run.result ?? '—'),
            h('td', {}, run.usage ? `${run.usage.provider ?? ''}/${run.usage.model ?? ''}` : '—'),
            h('td', {}, run.usage ? `${fmtTokens(run.usage.totalTokens)} (${run.usage.calls ?? 0} 次)` : '—'),
            h('td', {}, fmtTime(run.finishedAt)), h('td', {}, run.reason ?? '—'))))))
      : emptyBox('暂无后台运行记录'),
    h('p', { class: 'source' }, `来源：${envelope.source ?? 'zy-host-admin'}`)));
  return nodes;
}

function renderGrowthCard(growth) {
  const s = growth?.schedule;
  if (!s) return card('后台成长与调度', { badgeNode: badge('unavailable') }, errorsBox(growth?.errors), emptyBox('zy-life 调度数据不可用'));
  const select = h('select', { 'aria-label': '调度模式' }, ...['off', 'eco', 'balanced', 'active', 'custom'].map((mode) => h('option', { value: mode, selected: mode === s.mode }, mode)));
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存模式');
  saveBtn.addEventListener('click', () => {
    const mode = select.value;
    if (mode === s.mode) { toast('模式未变化'); return; }
    const warn = mode !== 'off' && s.mode === 'off' ? `将从 off 切换到 ${mode}，会启用后台调度（按现有预算与授权运行）。` : `将调度模式从 ${s.mode} 改为 ${mode}。`;
    runAction(saveBtn, 'growth.set-mode', { mode, expectedMode: s.mode }, { confirmText: warn + ' 不会立即触发模型调用。', onSuccess: () => loadSection('tasks', { silent: true }) });
  });
  const stopBtn = h('button', { type: 'button', class: 'btn btn-danger' }, '后台急停');
  stopBtn.addEventListener('click', () => runAction(stopBtn, 'growth.emergency-stop', { reason: '管理后台手动急停' }, { confirmText: '确认急停后台成长？会取消当前运行并清空计划时间。', confirmLabel: '急停', danger: true, onSuccess: () => loadSection('tasks', { silent: true }) }));
  const resumeBtn = h('button', { type: 'button', class: 'btn' }, '恢复调度');
  resumeBtn.addEventListener('click', () => runAction(resumeBtn, 'growth.resume', {}, { confirmText: '确认清除紧急停止状态？', onSuccess: () => loadSection('tasks', { silent: true }) }));
  return card('后台成长与调度', { badgeNode: badge(s.emergencyStopped ? 'degraded' : 'ok', s.emergencyStopped ? '紧急停止' : (s.mode === 'off' ? '未启用' : '已启用')) },
    kv([
      ['模式', s.mode], ['启用标记', s.enabled === true ? 'true' : 'false'], ['紧急停止', s.emergencyStopped === true ? '是' : '否'],
      ['下次运行', fmtTime(s.nextRunAt)], ['最近运行', fmtTime(s.lastRunAt)],
      ['最近结果', s.lastResult ? JSON.stringify(s.lastResult) : '—'],
      ['计划说明', s.planNote ?? '—'], ['预算', s.budget ? JSON.stringify(s.budget) : '—'],
      ['授权', s.approvals ? Object.entries(s.approvals).map(([k, v]) => `${k}=${v}`).join(' · ') : '—'],
    ]),
    h('div', { class: 'field-row' }, h('label', { class: 'field' }, h('span', {}, '调度模式'), select), saveBtn, stopBtn, resumeBtn),
    h('p', { class: 'hint' }, '模式切换与急停走 zy-life 原生接口并回读；后台授权在“权限与配置”里修改。'),
    h('p', { class: 'source' }, '来源：GET/PUT /dsh-go/v1/zy/schedule·stop·resume'));
}

function taskTerminal(status) { return ['completed', 'failed', 'stopped', 'cancelled'].includes(status); }

function taskItem(task) {
  const actions = h('div', { class: 'item-actions' });
  const detailBtn = h('button', { type: 'button', class: 'btn btn-sm' }, '详情与原生日志');
  detailBtn.addEventListener('click', () => openTaskDetail(task.taskId));
  actions.append(detailBtn);
  if (!taskTerminal(task.status) && task.native?.active === true) {
    const cancelBtn = h('button', { type: 'button', class: 'btn btn-sm btn-danger' }, '取消任务');
    cancelBtn.addEventListener('click', () => runAction(cancelBtn, 'task.cancel', { taskId: task.taskId, expectedStatus: task.status }, {
      confirmText: `确认取消任务“${task.title ?? task.taskId}”？会调用原生会话取消。`, confirmLabel: '取消任务', danger: true,
      onSuccess: () => loadSection('tasks', { silent: true }),
    }));
    actions.append(cancelBtn);
  }
  return h('li', { class: 'item' },
    h('div', { class: 'item-head' }, h('h4', {}, task.title || task.taskId), badge(task.status)),
    h('p', {}, task.goal || '—'),
    h('p', {}, `ID ${task.taskId} · 更新 ${fmtTime(task.updatedAt ?? task.createdAt)} · 模型 ${task.model ? `${task.model.provider}/${task.model.model}` : '—'} · 复核 ${task.reviewState ?? '—'}`),
    task.browser?.url ? h('p', {}, `浏览器 ${task.browser.state ?? ''} · ${task.browser.url}`) : null,
    task.receipt?.summary ? h('p', {}, `回执：${task.receipt.summary}`) : null,
    actions);
}

function feedItem(item) {
  return h('li', { class: 'item' },
    h('div', { class: 'item-head' }, h('h4', {}, item.title || item.id), badge(item.verification ?? 'unknown')),
    h('p', {}, item.summary || '—'),
    h('p', {}, `ID ${item.id} · 生成 ${fmtTime(item.generatedAt)}${item.linkedTaskIds?.length ? ` · 任务 ${item.linkedTaskIds.join(', ')}` : ''}${item.linkedIdeaId ? ` · 点子 ${item.linkedIdeaId}` : ''}`));
}

function ideaItem(idea) {
  return h('li', { class: 'item' },
    h('div', { class: 'item-head' }, h('h4', {}, idea.title || idea.id), badge(idea.status ?? 'unknown')),
    h('p', {}, idea.description || '—'),
    h('p', {}, `ID ${idea.id} · ${idea.proposalType ?? '—'} · 可行性 ${idea.feasibility ?? '—'} · 转换 ${idea.conversionState ?? '—'} · 更新 ${fmtTime(idea.updatedAt)}`));
}

function goalItem(goal) {
  return h('li', { class: 'item' },
    h('div', { class: 'item-head' }, h('h4', {}, goal.title || goal.id), badge(goal.phase ?? 'unknown')),
    h('p', {}, goal.description || '—'),
    h('p', {}, `ID ${goal.id} · 阶段 ${goal.stage ?? '—'} · 更新 ${fmtTime(goal.updatedAt)}${goal.nextStep ? ` · 下一步 ${goal.nextStep}` : ''}`));
}

async function openTaskDetail(taskId) {
  openModal((root) => {
    root.append(h('h3', {}, '任务详情'), h('div', { class: 'loading' }, '正在读取真实任务状态与原生会话事件…'));
  });
  try {
    const result = await api(`/zy-admin/api/tasks?detail=${encodeURIComponent(taskId)}`);
    const data = result.data ?? {};
    const task = data.task;
    if (!task) throw new Error('任务不存在');
    openModal((root) => {
      root.append(
        h('h3', {}, task.title || task.taskId),
        h('div', { class: 'badge-list' }, badge(task.status), task.outcome ? badge('unknown', task.outcome) : null, task.reviewState ? badge('unknown', `复核 ${task.reviewState}`) : null),
        kv([
          ['任务 ID', mono(task.taskId)], ['Goal', task.goal || '—'], ['创建', fmtTime(task.createdAt)], ['更新', fmtTime(task.updatedAt)],
          ['结束', fmtTime(task.terminalAt)], ['Chat 会话', mono(task.chatSessionId ?? '—')], ['Work 会话', mono(task.workSessionId ?? '—')],
          ['模型', task.model ? `${task.model.provider}/${task.model.model} (${task.model.reasoningEffort ?? '—'})` : '—'],
          ['原生状态', task.native ? `active=${task.native.active} running=${task.native.running} queued=${task.native.queued} cursor=${task.native.cursor} turn=${task.native.turn}` : '—'],
          ['回执', task.receipt?.summary ?? '—'], ['Detail', task.detail ?? '—'],
        ]),
        h('h3', {}, '原生会话事件'),
        data.log?.available
          ? (data.log.events?.length
              ? h('ul', { class: 'list' }, ...data.log.events.map((ev) => h('li', { class: 'item' },
                  h('div', { class: 'item-head' }, h('h4', {}, `#${ev.seq ?? '—'} ${ev.type}`), h('span', { class: 'small' }, fmtTime(ev.at))),
                  ev.text ? h('p', { class: 'pre' }, ev.text) : h('p', {}, '（该事件无文本摘要）'))))
              : emptyBox('会话没有可读事件'))
          : emptyBox(data.log?.reason ?? '原生会话事件不可用'),
        h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn btn-primary', onClick: closeModal }, '关闭')),
      );
    });
  } catch (error) {
    openModal((root) => root.append(h('h3', {}, '任务详情'), h('div', { class: 'error-box' }, error.code ? `${error.code}：${error.message}` : error.message), h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn btn-primary', onClick: closeModal }, '关闭'))));
  }
}

function renderTasks(pack) {
  const tasksEnvelope = pack?.tasks;
  const growthEnvelope = pack?.growth;
  const nodes = [];
  nodes.push(errorsBox(tasksEnvelope?.errors), errorsBox(growthEnvelope?.errors));
  const data = tasksEnvelope?.data;
  const prevBtn = h('button', { type: 'button', class: 'btn btn-sm', disabled: (data?.offset ?? 0) <= 0 }, '上一页');
  prevBtn.addEventListener('click', () => { state.tasks.offset = Math.max(0, (data.offset ?? 0) - state.tasks.limit); loadSection('tasks', { silent: true }); });
  const nextBtn = h('button', { type: 'button', class: 'btn btn-sm', disabled: !data?.nextCursor }, '下一页');
  nextBtn.addEventListener('click', () => { state.tasks.offset = Number(data.nextCursor); loadSection('tasks', { silent: true }); });
  nodes.push(card('原生任务', {
    hint: `共 ${data?.total ?? '—'} 个最近任务 · 第 ${(data?.offset ?? 0) + 1}–${Math.min((data?.offset ?? 0) + (data?.tasks?.length ?? 0), data?.total ?? 0)} 个`,
    badgeNode: badge(tasksEnvelope?.status ?? 'unknown'),
  },
  h('div', { class: 'toolbar' }, prevBtn, nextBtn, data?.note ? h('span', { class: 'small' }, data.note) : null),
  (data?.tasks ?? []).length ? h('ul', { class: 'list' }, ...data.tasks.map(taskItem)) : emptyBox('暂无原生任务'),
  h('p', { class: 'source' }, `来源：${tasksEnvelope?.source ?? 'GET /dsh-go/v1/muse/tasks'}`)));

  nodes.push(renderGrowthCard(growthEnvelope?.data));

  const growth = growthEnvelope?.data;
  if (growth) {
    nodes.push(h('div', { class: 'grid' },
      card('动态 Feed', { badgeNode: badge('ok', `${growth.feed?.length ?? 0} 条`) }, (growth.feed ?? []).length ? h('ul', { class: 'list' }, ...growth.feed.map(feedItem)) : emptyBox('暂无动态')),
      card('点子 Ideas', { badgeNode: badge('ok', `${growth.ideas?.length ?? 0} 条`) }, (growth.ideas ?? []).length ? h('ul', { class: 'list' }, ...growth.ideas.map(ideaItem)) : emptyBox('暂无点子')),
      card('目标 Goals', { badgeNode: badge('ok', `${growth.goals?.length ?? 0} 条`) }, (growth.goals ?? []).length ? h('ul', { class: 'list' }, ...growth.goals.map(goalItem)) : emptyBox('暂无目标')),
      card('任务关联 Work Links', { badgeNode: badge('ok', `${growth.workLinks?.length ?? 0} 条`) },
        (growth.workLinks ?? []).length
          ? h('ul', { class: 'list' }, ...growth.workLinks.map((link) => h('li', { class: 'item' },
              h('div', { class: 'item-head' }, h('h4', {}, `${link.kind ?? ''} ${link.refId ?? ''}`), badge(link.status ?? 'unknown')),
              h('p', {}, `taskId ${link.taskId ?? '—'} · outcome ${link.outcome ?? '—'} · 更新 ${fmtTime(link.updatedAt)}`))))
          : emptyBox('暂无关联任务')),
    ));
    nodes.push(card('最近运行记录', { hint: growth.pageScope ?? '' },
      (growth.runs ?? []).length
        ? h('div', { class: 'table-wrap' }, h('table', {},
            h('thead', {}, h('tr', {}, ...['运行', '触发', '结果', '模型', 'tokens', '完成'].map((label) => h('th', {}, label)))),
            h('tbody', {}, ...growth.runs.map((run) => h('tr', {},
              h('td', {}, run.id ?? '—'), h('td', {}, run.trigger ?? '—'), h('td', {}, `${run.result ?? '—'}${run.reason ? ` (${run.reason})` : ''}`),
              h('td', {}, run.usage ? `${run.usage.provider ?? ''}/${run.usage.model ?? ''}` : '—'),
              h('td', {}, run.usage ? fmtTokens(run.usage.totalTokens) : '—'), h('td', {}, fmtTime(run.finishedAt)))))))
        : emptyBox('暂无运行记录')));
  }
  return nodes;
}

function memoryListUrl() {
  const params = new URLSearchParams({ list: '1', limit: '10', offset: String(state.memory.offset) });
  if (state.memory.query) params.set('q', state.memory.query);
  return `/zy-admin/api/memory?${params.toString()}`;
}

async function reloadMemoryList(offset) {
  if (offset !== undefined) state.memory.offset = offset;
  state.memory.loadingList = true;
  state.loadedAt = Date.now();
  render();
  try {
    state.memory.listData = await api(memoryListUrl());
    state.memory.error = null;
  } catch (error) {
    state.memory.error = error.code ? `${error.code}：${error.message}` : error.message;
  }
  state.memory.loadingList = false;
  render();
}

function editMemoryModal(entry, onDone) {
  const summaryInput = h('textarea', { maxlength: 4000, 'aria-label': '摘要' }, entry.summary ?? '');
  summaryInput.value = entry.summary ?? '';
  const tagsInput = h('input', { type: 'text', value: (entry.tags ?? []).join(', '), 'aria-label': '标签' });
  tagsInput.value = (entry.tags ?? []).join(', ');
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存修改');
  saveBtn.addEventListener('click', async () => {
    const patch = {};
    if (summaryInput.value !== (entry.summary ?? '')) patch.summary = summaryInput.value;
    const tags = tagsInput.value.split(',').map((tag) => tag.trim()).filter(Boolean);
    if (JSON.stringify(tags) !== JSON.stringify(entry.tags ?? [])) patch.tags = tags;
    if (Object.keys(patch).length === 0) { toast('没有修改'); return; }
    const result = await runAction(saveBtn, 'memory.update', { id: entry.id, expectedVersion: entry.version, patch }, {
      onSuccess: () => { closeModal(); toast('记忆已更新并回读'); onDone?.(); },
    });
    if (!result) return;
  });
  openModal((root) => {
    root.append(
      h('h3', {}, '编辑记忆'),
      h('p', { class: 'small' }, `ID ${entry.id} · version ${entry.version}`),
      h('label', { class: 'field' }, h('span', {}, '摘要（summary）'), summaryInput),
      h('label', { class: 'field' }, h('span', {}, '标签（逗号分隔，最多 20 个）'), tagsInput),
      h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn', onClick: closeModal }, '取消'), saveBtn),
    );
  });
}

// Client-side format guard only; the authenticated native action revalidates.
// In particular, an accidental URL secret must never be sent to the server.
function validLearningModel(value) {
  return typeof value==='string' && /^[A-Za-z0-9_./:-]{1,128}$/.test(value) && !/^(?:sk[-_]|bearer|secret|token[:_-]|key[:_-]|gh[pousr]_|github_pat_|AKIA|AIza|eyJ)/i.test(value);
}
function validLearningEndpoint(value) {
  if(typeof value!=='string'||!value||value.length>256||/[\u0000-\u0020]/.test(value))return false;
  try {const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)&&!/\.(local|internal|localhost|lan|home|onion)$/i.test(u.hostname)&&
    /^\/[A-Za-z0-9_./~-]{0,140}$/.test(u.pathname)&&!/(?:^|\/)(?:sk[-_]|gh[pousr]_|github_pat_|token[=:_\/-]|secret[=:_\/-]|api[_-]?key[=:_\/-])/i.test(u.pathname);}
  catch{return false;}
}
function memoryLearningCard(learning) {
  if (!learning?.available) return card('记忆学习设置', {},
    emptyBox('原生学习配置当前不可用或主体未核实；不显示虚假状态，也不允许保存。'));
  const problemLabels={
    'host-bridge-unverified':'原生MemOS插件来源或宿主模型桥接状态未核实',
    'host-bridge-enabled':'原生宿主模型桥接仍开启（App → 插件配置 → MemOS 的 hostLlmEnabled）',
    'independent-route-unconfigured':'可信独立 OpenAI-compatible 端点/模型尚未配置',
    'host-fallback-enabled':'原生模型失败回退到宿主的设置仍开启',
    'dedicated-slot-override':'独立 L3 或技能模型已有覆盖，未继承主学习模型',
    'credential-unverified':'独立模型没有已配置或引用的原生凭据',
  };
  const mode=h('select',{'aria-label':'记忆学习模式'},
    h('option',{value:'lightweight'},'轻量（暂停深度学习）'),
    h('option',{value:'full',disabled:!learning.independentConfigured&&learning.mode!=='full'},'完整（L2/L3/技能）'));
  mode.value=learning.mode;mode.disabled=!learning.canEditMode;
  const model=h('input',{type:'text','aria-label':'独立学习模型',maxLength:128,placeholder:'模型名称'});
  model.value=learning.model??'';model.disabled=!(learning.canChangeModel||learning.canPrepareEndpoint);
  const endpoint=learning.canPrepareEndpoint?h('input',{type:'url','aria-label':'首次独立模型 HTTPS 端点',maxLength:256,placeholder:'首次配置，例如 https://api.example.org/v1'}):null;
  const quota=h('input',{type:'checkbox','aria-label':'我确认独立模型的实际免费额度或硬配额'});
  const note=h('p',{class:'small'},'配置与原生保存的模型名称不等于实际生效。保存后需主人安排安全重启，不自动重启、探测外部模型或启动后台学习。轻量模式仍有基础摘要/召回，不保证零模型消耗。');
  const save=h('button',{type:'button',class:'btn btn-primary'},'保存记忆学习设置');
  const changed=()=>{
    const different=mode.value!==learning.mode||!model.disabled&&model.value.trim()!==(learning.model??'')||!!endpoint?.value.trim();
    save.disabled=!learning.canEditMode||!different;
  };
  for(const input of [mode,model,endpoint,quota])input?.addEventListener('input',changed);
  changed();
  save.addEventListener('click',()=>{
    const payload={expectedVersion:learning.version,mode:mode.value,confirm:true,quotaConfirmed:quota.checked};
    if(!model.disabled&&model.value.trim()!==(learning.model??''))payload.model=model.value.trim();
    if(endpoint?.value.trim()){payload.newEndpoint=endpoint.value.trim();payload.model=model.value.trim();}
    if(payload.model!==undefined&&!validLearningModel(payload.model)){toast('请填写有效模型名称，不要输入密钥。',true);return;}
    if(payload.newEndpoint!==undefined&&(!validLearningEndpoint(payload.newEndpoint)||payload.mode!=='lightweight')){toast('首次配置需保持轻量模式，填写无凭据、查询参数或密钥的 HTTPS 端点。',true);return;}
    const altering=payload.mode==='full'||payload.model!==undefined||payload.newEndpoint!==undefined;
    if(altering&&!quota.checked){toast('请先确认该独立模型的实际免费额度或服务商硬配额。',true);return;}
    runAction(save,'memory.learning.update',payload,{confirmText:'仅保存原生记忆配置，不会自动重启。'+(altering?'指定模型可能产生费用，确认实际服务商额度与凭据已由你核对。':'轻量仍保留基础记忆。'),
      onSuccess:()=>{toast('设置已保存并回读；需要安全重启才可能生效。');loadSection('memory',{silent:true});}});
  });
  return card('记忆学习设置', {badgeNode:badge('ok',learning.mode==='full'?'已保存完整模式':'已保存轻量模式')},
    kv([['保存的独立模型',`${learning.provider??'—'} / ${learning.model??'—'}`],
      ['端点（仅显示来源）',learning.endpointOrigin??'未配置或不可安全显示'],
      ['凭据',learning.credential==='configured-or-referenced'?'已配置或引用（未验证实际可用）':learning.credential==='absent'?'未配置':'无法确认'],
      ['宿主模型桥接（实际插件状态）',learning.hostLlmEnabled===false?'关闭':learning.hostLlmEnabled===true?'开启':'未核实'],
      ['失败回退',learning.fallbackToHost?'回退宿主':'不回退宿主'],['模型实际费用/余额','由服务商账单或硬配额核对，宿主未验证'],['运行状态','当前保存值，不代表已重启生效']]),
    (learning.reasons??[]).length?h('div',{class:'error-box'},...(learning.reasons??[]).map(r=>h('p',{},problemLabels[r]??'原生条件未确认'))):null,
    h('p',{class:'small'},'当前端点已有凭据时不能从这里更换地址；避免旧密钥被发往新服务。不要在此输入密钥，独立凭据通过宿主现有安全配置提供。'),
    h('label',{class:'field-row'},h('span',{},'学习模式'),mode),
    h('label',{class:'field-row'},h('span',{},'独立学习模型（同一端点）'),model),
    endpoint?h('label',{class:'field-row'},h('span',{},'首次安全配置独立端点（可选）'),endpoint):null,
    h('label',{class:'row'},quota,h('span',{},'我确认此独立模型已有实际免费额度或服务商硬配额。')),
    note,h('div',{class:'row'},save));
}

function renderMemory(envelope) {
  if (!envelope?.data) return [errorsBox(envelope?.errors), emptyBox('记忆状态不可用')];
  const status = envelope.data.status;
  const nodes = [errorsBox(envelope.errors),memoryLearningCard(envelope.data?.learning)];
  nodes.push(card('MemOS 状态', { badgeNode: badge(status?.state ?? 'unknown') },
    kv([
      ['版本', status?.version ?? '—'],
      ['主体', status?.namespace ? `${status.namespace.agentKind ?? '—'} / ${status.namespace.profileId ?? '—'}` : '—'],
      ['全局轨迹数', status?.counts?.traces ?? '—'],
      ['全局 Episode 数', status?.counts?.episodes ?? '—'],
      ['全局 Skills / Policies', status?.counts ? `${status.counts.skills ?? '—'} / ${status.counts.policies ?? '—'}` : '—'],
      ['计数口径', status?.countsScope ?? '—'],
      ['原因', status?.reason ?? null],
    ]),
    h('p', { class: 'source' }, `来源：${status?.source ?? 'MemOS'}`)));
  if (status?.state !== 'healthy') {
    nodes.push(h('div', { class: 'error-box' }, 'MemOS 当前不可用或需要认证，无法读取/修改记忆；不会以空列表假装数据为空。'));
  }

  const searchInput = h('input', { type: 'search', placeholder: '按关键词搜索记忆（在 MemOS 内过滤）', 'aria-label': '搜索记忆' });
  searchInput.value = state.memory.query;
  searchInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') startLoad(); });
  const loadBtn = h('button', { type: 'button', class: 'btn btn-primary' }, state.memory.loaded ? '重新加载' : '加载记忆');
  function startLoad() {
    state.memory.query = searchInput.value.trim();
    state.memory.loaded = true;
    reloadMemoryList(0);
  }
  loadBtn.addEventListener('click', startLoad);
  nodes.push(card('记忆词条', { hint: '页面首次打开只读状态；点击后才会分页加载词条，修改/删除需明确确认' },
    h('div', { class: 'field-row' }, searchInput, loadBtn)));

  if (state.memory.error) {
    nodes.push(h('div', { class: 'error-box' }, state.memory.error));
  } else if (state.memory.loadingList) {
    nodes.push(h('div', { class: 'loading' }, '正在加载记忆…'));
  } else if (!state.memory.loaded) {
    nodes.push(emptyBox('尚未加载词条。点击“加载记忆”从 MemOS 读取。'));
  } else {
    const listEnvelope = state.memory.listData;
    const list = listEnvelope?.data;
    const entries = list?.entries ?? [];
    const listProblem = listEnvelope && (listEnvelope.status !== 'ok' || (listEnvelope.errors ?? []).length > 0);
    if (listProblem) {
      nodes.push(errorsBox(listEnvelope.errors) ?? h('div', { class: 'error-box' }, `记忆列表状态：${listEnvelope.status ?? 'unknown'}`));
    }
    if (!entries.length) {
      if (!listProblem) nodes.push(emptyBox(state.memory.query ? `没有匹配“${state.memory.query}”的记忆` : '这个主体的 MemOS 中暂无记忆词条'));
    } else {
      const listNode = h('ul', { class: 'list' }, ...entries.map((entry) => {
        const editBtn = h('button', { type: 'button', class: 'btn btn-sm' }, '编辑');
        editBtn.addEventListener('click', () => editMemoryModal(entry, () => reloadMemoryList()));
        const deleteBtn = h('button', { type: 'button', class: 'btn btn-sm btn-danger' }, '删除');
        deleteBtn.addEventListener('click', () => runAction(deleteBtn, 'memory.delete', { id: entry.id, expectedVersion: entry.version, confirm: true }, {
          confirmText: `确认永久删除记忆 ${entry.id}？此操作不可恢复，会先做版本校验并回读 404。`, confirmLabel: '删除记忆', danger: true,
          onSuccess: () => reloadMemoryList(),
        }));
        return h('li', { class: 'item' },
          h('div', { class: 'item-head' }, h('h4', {}, entry.summary || '（无摘要）'), h('span', { class: 'small' }, fmtTime(entry.ts))),
          entry.userText ? h('p', {}, `用户：${entry.userText}`) : null,
          entry.agentText ? h('p', {}, `回复：${entry.agentText}`) : null,
          (entry.tags ?? []).length ? h('div', { class: 'badge-list' }, ...entry.tags.map(tagLabel)) : null,
          h('p', {}, `ID ${entry.id} · version ${entry.version} · turn ${entry.turnId ?? '—'} · session ${entry.sessionId ?? '—'}`),
          h('div', { class: 'item-actions' }, editBtn, deleteBtn));
      }));
      nodes.push(card('记忆词条列表', {
        badgeNode: badge('ok', `${entries.length} / ${list?.total ?? '?'} 条`),
        hint: state.memory.query ? `搜索：${state.memory.query}` : '按时间倒序',
      },
      listNode,
      h('div', { class: 'row' },
        (() => { const btn = h('button', { type: 'button', class: 'btn btn-sm', disabled: (list?.offset ?? 0) <= 0 }, '上一页'); btn.addEventListener('click', () => reloadMemoryList(Math.max(0, (list.offset ?? 0) - (list.limit ?? 10)))); return btn; })(),
        (() => { const btn = h('button', { type: 'button', class: 'btn btn-sm', disabled: !list?.nextCursor }, '下一页'); btn.addEventListener('click', () => reloadMemoryList(Number(list.nextCursor))); return btn; })(),
        h('span', { class: 'small' }, `offset ${list?.offset ?? 0}`))));
    }
  }
  return nodes;
}

function fieldControl(key, prop, current) {
  const schema = prop ?? {};
  let type = schema.type;
  let choices = Array.isArray(schema.enum) ? schema.enum.map((v) => [v, String(v)]) : null;
  if (!choices && Array.isArray(schema.anyOf)) {
    const items = schema.anyOf.filter((item) => item && Object.hasOwn(item, 'const'));
    if (items.length === schema.anyOf.length) choices = items.map((item) => [item.const, String(item.const)]);
  }
  if (Array.isArray(schema.oneOf)) {
    const items = schema.oneOf.filter((item) => item && Object.hasOwn(item, 'const'));
    if (items.length === schema.oneOf.length) choices = items.map((item) => [item.const, String(item.const)]);
  }
  if (choices) {
    const select = h('select', {}, ...choices.map(([value, label]) => h('option', { value: String(value), selected: String(current ?? '') === String(value) }, label)));
    select.value = String(current ?? '');
    return { node: select, read: () => { const match = choices.find(([value]) => String(value) === select.value); return match ? match[0] : select.value; } };
  }
  if (type === 'boolean') {
    const input = h('input', { type: 'checkbox' });
    input.checked = current === true;
    return { node: h('label', { class: 'check' }, input, h('span', {}, current === true ? '已开启' : '已关闭')), read: () => input.checked };
  }
  if (type === 'number' || type === 'integer') {
    const input = h('input', { type: 'number' });
    input.value = current ?? '';
    return { node: input, read: () => { const n = Number(input.value); return Number.isFinite(n) ? (type === 'integer' ? Math.trunc(n) : n) : input.value; } };
  }
  if (type === 'object' || type === 'array' || (current && typeof current === 'object')) {
    const input = h('textarea', { class: 'mono' }, '');
    input.value = JSON.stringify(current ?? (type === 'array' ? [] : {}), null, 2);
    return { node: input, read: () => { try { return JSON.parse(input.value); } catch { throw new Error(`${key} 不是合法 JSON`); } } };
  }
  const input = h('input', { type: 'text' });
  input.value = current ?? '';
  return { node: input, read: () => input.value };
}

function renderSettingDescriptor(descriptor) {
  const schema = descriptor.schema ?? {};
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : null;
  if (!properties || Object.keys(properties).length === 0) {
    return card(descriptor.ns, { hint: '该设置没有可表单化字段，仅显示当前值', badgeNode: badge('unknown', `rev ${descriptor.revision}`) },
      h('pre', { class: 'pre mono' }, JSON.stringify(descriptor.value ?? null, null, 2)));
  }
  const controls = new Map();
  const fields = [];
  for (const [key, prop] of Object.entries(properties)) {
    if (prop?.readOnly) continue;
    const current = descriptor.value?.[key];
    let control;
    try { control = fieldControl(key, prop, current); }
    catch { continue; }
    controls.set(key, { current, control });
    fields.push(h('label', { class: 'field' }, h('span', {}, prop?.title ?? key), control.node));
  }
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存设置');
  saveBtn.addEventListener('click', () => {
    let patch;
    try {
      patch = {};
      for (const [key, { current, control }] of controls) {
        const next = control.read();
        if (JSON.stringify(next) !== JSON.stringify(current)) patch[key] = next;
      }
    } catch (error) { toast(error.message, true); return; }
    if (Object.keys(patch).length === 0) { toast('没有修改'); return; }
    runAction(saveBtn, 'settings.update', { ns: descriptor.ns, patch, expectedRevision: descriptor.revision }, {
      confirmText: `将修改宿主设置 ${descriptor.ns}：${Object.keys(patch).join(', ')}。走原生 settings.update 并回读。`,
      onSuccess: (result) => { toast('设置已保存，回读 revision ' + (result?.readback?.revision ?? '—')); loadSection('permissions', { silent: true }); },
    });
  });
  return card(descriptor.ns, { hint: '原生设置（settings.describe）', badgeNode: badge('unknown', `rev ${descriptor.revision}`) },
    h('div', { class: 'stack' }, ...fields),
    h('div', { class: 'row end' }, saveBtn),
    descriptor.hasSecrets ? h('p', { class: 'hint' }, '该设置含密钥字段，已在宿主侧脱敏，不会下发浏览器。') : null);
}

function renderPermissions(envelope) {
  if (!envelope?.data) return [errorsBox(envelope?.errors), emptyBox('权限与配置数据不可用')];
  const nodes = [errorsBox(envelope.errors)];
  for (const group of envelope.data.groups ?? []) {
    if (group.id === 'settings') {
      nodes.push(card('宿主原生设置', { hint: group.note, source: group.source }));
      for (const descriptor of group.descriptors ?? []) nodes.push(renderSettingDescriptor(descriptor));
      if (!(group.descriptors ?? []).length) nodes.push(emptyBox('允许列表内的设置命名空间当前没有可用描述'));
    } else if (group.id === 'background') {
      const value = group.value;
      if (!value) { nodes.push(card(group.title, { badgeNode: badge('unavailable') }, emptyBox(group.note ?? '调度不可用'))); continue; }
      const current = value.approvals ?? {};
      const checkboxes = {};
      const list = ['paidModel', 'unknownCost', 'externalSideEffects', 'unattendedRun', 'majorUpdates'].map((key) => {
        const input = h('input', { type: 'checkbox' });
        input.checked = current[key] === true;
        checkboxes[key] = input;
        return h('label', { class: 'check' }, input, h('span', {}, key));
      });
      const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存授权');
      saveBtn.addEventListener('click', () => {
        const patch = {};
        for (const key of Object.keys(checkboxes)) {
          if (checkboxes[key].checked !== Boolean(current[key])) patch[key] = checkboxes[key].checked;
        }
        if (Object.keys(patch).length === 0) { toast('授权未变化'); return; }
        runAction(saveBtn, 'growth.set-approvals', { approvals: patch, expected: current }, {
          confirmText: `将修改后台授权：${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(' · ')}。保存不会立即触发模型调用，后续调度按新授权判定。`,
          onSuccess: () => loadSection('permissions', { silent: true }),
        });
      });
      nodes.push(card(group.title, { hint: group.note, source: group.source, badgeNode: badge(value.emergencyStopped ? 'degraded' : 'ok') },
        kv([['模式', value.mode], ['启用', String(value.enabled)], ['紧急停止', String(value.emergencyStopped)], ['后台模型', value.growthModelSelection ? `${value.growthModelSelection.provider}/${value.growthModelSelection.model}` : '未配置']]),
        h('div', { class: 'badge-list' }, ...list),
        h('div', { class: 'row end' }, saveBtn)));
    } else if (group.id === 'unified-policy') {
      const value = group.value;
      if (!group.available || !group.editable || !value) {
        nodes.push(card(group.title, { hint: group.note, source: group.source, badgeNode: badge('unavailable') }, emptyBox('宿主原生主人策略不可用')));
        continue;
      }
      const labels = { search: '搜索', read: '网页读取', weather: '天气', applications: '应用信息', env: '宿主环境', 'memory-search': '记忆查询', research: '调研', 'standard-work': '原生 Work 调度' };
      const switches = new Map();
      const checks = value.actions.map((action) => {
        const input = h('input', { type: 'checkbox', checked: !value.disabled.includes(action) });
        switches.set(action, input);
        return h('label', { class: 'check' }, input, h('span', {}, labels[action] ?? action));
      });
      const modeNames = { off: '关闭', configured: '宿主预设', custom: '自定义站点', public: '普通公网 HTTPS' };
      const mode = h('select', { 'aria-label': '浏览器策略' }, ...(value.modes ?? []).map((id) => h('option', { value: id, selected: id === value.mode }, modeNames[id] ?? id)));
      const sites = h('textarea', { 'aria-label': '自定义 HTTPS 站点', rows: 3, maxlength: 8256, value: value.sites.join('\n'), placeholder: '每行一个 HTTPS origin' });
      const saveBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '保存主人策略');
      saveBtn.addEventListener('click', () => {
        const disabled = [...switches].filter(([, input]) => !input.checked).map(([action]) => action);
        const origins = [...new Set(sites.value.split(/\r?\n/).map((site) => site.trim()).filter(Boolean))];
        runAction(saveBtn, 'policy.update', { expectedRevision: value.revision, mode: mode.value, disabled, sites: origins, confirm: true }, {
          confirmText: '将保存主人能力开关、浏览器范围和自定义 HTTPS 站点。原生宿主会校验、更新并回读实际策略；私有规则保持原样，敏感操作仍需原生授权。',
          onSuccess: () => loadSection('permissions', { silent: true }),
        });
      });
      nodes.push(card(group.title, { hint: group.note, source: group.source, badgeNode: badge('ok', `rev ${value.revision}`) },
        h('div', { class: 'badge-list' }, ...checks),
        h('label', { class: 'stack' }, '浏览器策略', mode),
        h('label', { class: 'stack' }, '自定义 HTTPS 站点（每行一个 origin）', sites),
        h('p', { class: 'hint' }, value.browserAvailable ? '宿主浏览器接线可用；保存策略不会立即打开网页。' : '当前宿主浏览器接线不可用；保存策略不代表浏览器已就绪。'),
        h('div', { class: 'row end' }, saveBtn)));
    } else if (group.id === 'capabilities') {
      const caps = group.value ?? {};
      nodes.push(card(group.title, { hint: '只读；来自桥接与 zy-life 的实际能力报告', badgeNode: badge('ok') },
        kv([
          ['访问鉴权', caps.routeAuthentication ?? '—'],
          ['Bridge 版本', caps.bridge?.version ?? '—'],
          ['浏览器', caps.browser ? `${caps.browser.status}${caps.browser.reason ? `（${caps.browser.reason}）` : ''}` : '—'],
          ['zy-life 合约', caps.zyLife?.contract ?? '—'],
        ]),
        h('div', { class: 'badge-list' }, ...(caps.bridge?.capabilities ?? []).map(tagLabel)),
        caps.zyLife?.capabilities?.length ? h('div', { class: 'badge-list' }, ...caps.zyLife.capabilities.map(tagLabel)) : null,
        caps.zyLife?.permissions?.notes?.length ? h('ul', { class: 'list' }, ...caps.zyLife.permissions.notes.map((note) => h('li', { class: 'item' }, h('p', {}, note)))) : null));
    } else {
      nodes.push(card(group.title, { hint: group.note, badgeNode: badge('unavailable', '待接入') }));
    }
  }
  return nodes;
}

function renderBackup(envelope) {
  if (!envelope?.data) return [errorsBox(envelope?.errors), emptyBox('备份数据不可用')];
  const data = envelope.data;
  const nodes = [errorsBox(envelope.errors)];
  nodes.push(h('div', { class: 'grid' }, ...(data.categories ?? []).map((category) => card(category.title, {
    badgeNode: badge(category.available === false ? (category.kind === 'phone-only' || category.kind === 'not-supported' ? 'unknown' : 'unavailable') : 'ok', category.available === false ? '不包含' : '可备份'),
  },
  kv([
    ['类别', category.id],
    ['文件数', category.files ?? '—'],
    ['体积', category.bytes !== null && category.bytes !== undefined ? fmtBytes(category.bytes) : '—'],
    ['说明', category.note ?? '—'],
  ])))));

  const kinds = data.supportedKinds ?? ['config', 'sessions', 'zy-life', 'memory'];
  const checks = {};
  const createBox = h('div', { class: 'badge-list' }, ...kinds.map((kind) => {
    const input = h('input', { type: 'checkbox' });
    input.checked = true;
    checks[kind] = input;
    return h('label', { class: 'check' }, input, h('span', {}, kind));
  }));
  const createBtn = h('button', { type: 'button', class: 'btn btn-primary' }, '生成安全备份');
  createBtn.addEventListener('click', async () => {
    const selected = kinds.filter((kind) => checks[kind]?.checked);
    if (!selected.length) { toast('至少选择一类', true); return; }
    const result = await runAction(createBtn, 'backup.create', { kinds: selected }, {
      confirmText: `将在宿主本地生成备份（${selected.join(' / ')}），排除凭据文件。备份不会被自动上传。`,
      onSuccess: (response) => { state.backup.result = { title: '备份已生成', value: response.readback }; },
    });
    if (result) loadSection('backup', { silent: true });
  });
  nodes.push(card('生成备份', { hint: '仅在点击后生成到宿主本地；下载也需主人点击', badgeNode: badge(data.memos?.available ? 'ok' : 'degraded', data.memos?.available ? 'MemOS 可用' : 'MemOS 不可用') },
    createBox,
    h('div', { class: 'row' }, createBtn),
    data.memos?.available === false ? h('p', { class: 'hint' }, `MemOS 不可用（${data.memos?.reason ?? '未知'}）：勾选 memory 将失败，不会生成假备份。`) : null));

  if (state.backup.result) {
    const title = state.backup.result.title;
    nodes.push(card(title, { className: 'flat' },
      h('pre', { class: 'pre mono' }, JSON.stringify(state.backup.result.value, null, 2).slice(0, 6000)),
      h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn btn-sm', onClick: () => { state.backup.result = null; render(); } }, '收起结果'))));
  }

  nodes.push(card('最近备份', { hint: '每个备份包含 manifest.json 与 SHA256SUMS', badgeNode: badge('ok', `${data.recentBackups?.length ?? 0} 个`) },
    (data.recentBackups ?? []).length
      ? h('ul', { class: 'list' }, ...data.recentBackups.map((backup) => {
          const verifyBtn = h('button', { type: 'button', class: 'btn btn-sm' }, '校验');
          verifyBtn.addEventListener('click', async () => {
            const res = await runAction(verifyBtn, 'backup.verify', { id: backup.id });
            if (res) { state.backup.result = { title: `校验 ${backup.id}`, value: res.readback }; render(); }
          });
          const preflightBtn = h('button', { type: 'button', class: 'btn btn-sm' }, '恢复预检');
          preflightBtn.addEventListener('click', async () => {
            const res = await runAction(preflightBtn, 'backup.restore-preflight', { id: backup.id });
            if (res) { state.backup.result = { title: `恢复预检 ${backup.id}`, value: res.readback }; render(); }
          });
          const restoreBtn = h('button', { type: 'button', class: 'btn btn-sm btn-danger' }, '隔离恢复实测');
          restoreBtn.addEventListener('click', async () => {
            const res = await runAction(restoreBtn, 'backup.restore-isolated', { id: backup.id, confirm: true }, {
              confirmText: '将在 zy-host-admin/restore 下的新隔离目录解包并逐文件校验，不改动正式宿主数据。确认继续？',
              confirmLabel: '隔离恢复',
            });
            if (res) { state.backup.result = { title: `隔离恢复 ${backup.id}`, value: res.readback }; render(); }
          });
          return h('li', { class: 'item' },
            h('div', { class: 'item-head' }, h('h4', {}, backup.id), badge(backup.status ?? 'unknown', backup.status === 'present' ? '已生成' : undefined)),
            h('p', {}, `${fmtTime(backup.createdAt)} · ${(backup.kinds ?? []).join(' / ')} · ${backup.totals?.files ?? 0} 文件 · ${fmtBytes(backup.totals?.bytes ?? 0)}`),
            h('div', { class: 'item-actions' }, verifyBtn, preflightBtn, restoreBtn,
              h('a', { class: 'btn btn-sm', href: `/zy-admin/api/backups/${encodeURIComponent(backup.id)}/download`, download: `zy-backup-${backup.id}.tar.gz` }, '下载 tar.gz')));
        }))
      : emptyBox('还没有备份；点击上方“生成安全备份”创建第一个。'),
    h('p', { class: 'source' }, `来源：${envelope.source ?? 'zy-host-admin'}`)));

  nodes.push(card('说明与限制', {}, h('ul', { class: 'list' }, ...(data.notes ?? []).map((note) => h('li', { class: 'item' }, h('p', {}, note)))),
    h('p', { class: 'hint' }, '恢复写入正式宿主数据与手机端换机备份不在第一版自动范围；手机 .enc 文件离开手机安全存储里的密钥不可恢复。')));

  const audit = data.recentAudit ?? [];
  nodes.push(card('最近操作审计', { hint: '仅记录 actor、action、time、result/error；不含正文与凭据' },
    audit.length
      ? h('ul', { class: 'list' }, ...audit.map((entry) => h('li', { class: 'item' },
          h('div', { class: 'item-head' }, h('h4', {}, entry.action ?? '—'), badge(entry.ok === true ? 'ok' : 'error', entry.ok === true ? '成功' : '失败')),
          h('p', {}, `${fmtTime(entry.at)}${entry.code ? ` · ${entry.code}` : ''}`))))
      : emptyBox('尚无操作记录')));

  return nodes;
}

/* ---------- render & load ---------- */

function render() {
  const app = document.getElementById('app');
  const meta = document.getElementById('updated');
  if (state.loading && !state.cache[state.section]) {
    app.replaceChildren(h('div', { class: 'loading' }, '正在加载…'));
    meta.textContent = '';
    return;
  }
  meta.textContent = state.loadedAt ? `更新于 ${fmtTime(state.loadedAt)}` : '';
  const envelope = state.cache[state.section];
  let nodes;
  if (!envelope) nodes = [emptyBox('暂无数据，点击刷新重试')];
  else if (state.section === 'overview') nodes = renderOverview(envelope);
  else if (state.section === 'models') nodes = renderModels(envelope);
  else if (state.section === 'tasks') nodes = renderTasks(envelope);
  else if (state.section === 'memory') nodes = renderMemory(envelope);
  else if (state.section === 'permissions') nodes = renderPermissions(envelope);
  else if (state.section === 'backup') nodes = renderBackup(envelope);
  else nodes = [emptyBox('未知分区')];
  if (envelope?.fatal) nodes = [h('div', { class: 'error-box' }, `加载失败：${envelope.fatal.message}`)];
  app.replaceChildren(...nodes.filter(Boolean));
}

let pollTimer = null;
let pollDelay = 20000;
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pollTick, delay);
}
async function pollTick() {
  if (document.hidden) { schedulePoll(5000); return; }
  if (state.section !== 'overview' || state.loading) { pollDelay = 20000; schedulePoll(5000); return; }
  try {
    const data = await api('/zy-admin/api/overview');
    if (state.section === 'overview' && !state.loading) {
      state.cache.overview = data;
      state.loadedAt = Date.now();
      render();
    }
    pollDelay = 20000;
  } catch {
    pollDelay = Math.min(60000, pollDelay * 2);
  }
  schedulePoll(pollDelay);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.section === 'overview') { pollDelay = 20000; schedulePoll(1000); }
});

document.getElementById('refresh').addEventListener('click', () => loadSection(state.section));
window.addEventListener('hashchange', () => {
  const id = hashSection();
  if (id !== state.section) { state.tasks.offset = 0; loadSection(id); }
});

state.section = hashSection();
renderNav();
loadSection(state.section);
schedulePoll(20000);
