// zy-life: feed / ideas / goals business loop and the autonomous scheduler core.
//
// Business state only. Long-term memory remains MemOS; nothing here is written to or
// read from MemOS. The modules are intentionally storage-agnostic: callers pass a
// `store` (see store.js) plus optional adapters:
//   - generator: produces feed candidates (in production: public search + model;
//     in isolated drills: synthetic data / simulated model)
//   - workAdapter: submits Work to the existing EC0.13 task system and reports
//     task outcomes back
import { createHash } from 'node:crypto';
import { invalid, notFound, conflict, unsupported, fail } from './errors.js';
import { loadRecentChatContext } from './chat-context.js';
import { normalizeGrowthSelection, buildGrowthWorkSnapshot, growthSnapshotPolicy } from './model-adapter.js';
import { verifyCompanionChatSession } from './chat-context.js';
import { nativeWorkRequestId } from './work-adapter.js';
import fs from 'node:fs';
import path from 'node:path';

export const CONTRACT = 'zy-life/1';
export const ROOT = '/dsh-go/v1/zy';

export const FEED_VERIFICATIONS = ['verified', 'unverified', 'rumor', 'corrected'];
export const FEED_ACTIONS = ['read', 'like', 'dislike', 'discuss'];
export const IDEA_STATUSES = ['open', 'adopted', 'parked', 'converted', 'archived'];
export const IDEA_MANUAL_STATUSES = ['open', 'adopted', 'parked', 'archived'];
export const GOAL_PHASES = ['active', 'paused', 'completed'];
export const GOAL_STAGES = ['planned', 'in_progress', 'review', 'done', 'blocked'];
export const SCHEDULE_MODES = ['off', 'eco', 'balanced', 'active', 'custom'];

export const MODE_DEFAULTS = Object.freeze({
  eco: { intervalMinutes: 360, maxRunsPerDay: 2, maxItemsPerRun: 3 },
  balanced: { intervalMinutes: 120, maxRunsPerDay: 6, maxItemsPerRun: 5 },
  active: { intervalMinutes: 30, maxRunsPerDay: 16, maxItemsPerRun: 5 },
});

const DEFAULT_FEED_INSTRUCTION =
  '依据主人明确偏好、当前目标、近期需求和反馈探索有实质价值的新进展。尊重排除项，偶然提及不代表长期兴趣。核对原文、日期和适用条件，说明与主人的关系。没有值得推荐的新信息时保持空白。';

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_INSTRUCTION_CHARS = 2000;
// Candidates scored below this are treated as low-value noise and dropped.
export const MIN_VALUE_SCORE = 0.3;
// Event/publish dates older than this are "background" (must be dated explicitly).
export const STALE_DAYS = 30;
// Statement-date keywords that must not appear on undated/stale items as if fresh.
const FRESH_CLAIM_RE = /(刚刚|今天|今日|昨日|昨天|本周|最新|latest|newly released|just released)/i;
const FREE_TERMS_RE = /(免费\s*(API|api|额度|调用|模型|套餐|试用|领取|资源)|限免|优惠|折扣|白嫖)/;
const RUMOR_WORDS_RE = /(未核实|传闻|据说|小道消息|待证实)/;

// ---------------------------------------------------------------- utilities

const copy = (value) => structuredClone(value);
const iso = (ms) => new Date(ms).toISOString();
const pad = (n, width = 4) => String(n).padStart(width, '0');

function requireText(value, name, max) {
  if (typeof value !== 'string') invalid(`${name} 必须是字符串`);
  const text = value.trim();
  if (text.length === 0) invalid(`${name} 不能为空`);
  if (text.length > max) invalid(`${name} 超过最大长度 ${max}`);
  return text;
}

function optionalText(value, name, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') invalid(`${name} 必须是字符串`);
  const text = value.trim();
  if (text.length > max) invalid(`${name} 超过最大长度 ${max}`);
  return text;
}

function optionalChatRef(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200 || !/^[\x21-\x7e]+$/.test(value)) {
    invalid('chatSessionId 需为 1–200 位可见 ASCII（真实 Chat 会话 ID）');
  }
  return value;
}

function requireUrl(value, name) {
  let url;
  try { url = new URL(String(value)); } catch { return invalid(`${name} 不是合法 URL`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') invalid(`${name} 仅支持 http/https`);
  if (url.username || url.password) invalid(`${name} 不允许携带凭据`);
  return url.href;
}

function encodeCursor(offset) { return Buffer.from(`o:${offset}`, 'utf8').toString('base64url'); }
function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  let text;
  try { text = Buffer.from(String(cursor), 'base64url').toString('utf8'); } catch { return invalid('cursor 非法'); }
  const m = /^o:(\d+)$/.exec(text);
  if (!m) return invalid('cursor 非法');
  const offset = Number(m[1]);
  if (!Number.isSafeInteger(offset) || offset < 0) invalid('cursor 非法');
  return offset;
}

function page(items, { cursor, limit = 20 } = {}) {
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) invalid('limit 必须是 1..50 的整数');
  const offset = decodeCursor(cursor);
  const slice = items.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  return { items: slice, nextCursor: nextOffset < items.length ? encodeCursor(nextOffset) : null };
}

const normalizeKey = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const dedupeKeyOf = (title, url) => createHash('sha256').update(`${normalizeKey(title)}|${url ?? ''}`).digest('hex').slice(0, 24);

// Normalized URL for cross-round dedupe: drop tracking params, fragment, trailing slash, www.
function canonicalUrlOf(rawUrl) {
  try {
    const url = new URL(String(rawUrl));
    const drop = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'spm', 'from', 'share_token', 'fbclid', 'gclid']);
    for (const key of [...url.searchParams.keys()]) {
      if (drop.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) url.searchParams.delete(key);
    }
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    let pathname = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}${pathname}${url.search ? `?${url.searchParams.toString()}` : ''}`;
  } catch {
    return String(rawUrl ?? '').trim();
  }
}

function domainOf(rawUrl) {
  try { return new URL(String(rawUrl)).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

function parseDateMs(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function dateOnly(ms) {
  const d = new Date(ms + CST_OFFSET_MS);
  return d.toISOString().slice(0, 10);
}

/** Decide freshness & a human time notice from event/publish date. */
function freshnessOf({ eventAt, publishedAt }, nowMs) {
  const eventMs = parseDateMs(eventAt) ?? parseDateMs(publishedAt);
  if (eventMs === null) {
    return { freshness: 'unknown-date', timeNotice: '来源未给出可核实的发布/事件时间，时效未确认。', eventMs: null };
  }
  const ageDays = Math.floor((nowMs - eventMs) / 86400e3);
  if (ageDays > STALE_DAYS) {
    const months = Math.max(1, Math.round(ageDays / 30));
    return {
      freshness: 'background',
      timeNotice: `事件/发布时间 ${dateOnly(eventMs)}（距生成约 ${months} 个月），仅为背景资料，不代表近期新进展。`,
      eventMs,
    };
  }
  if (ageDays < -1) {
    return { freshness: 'unknown-date', timeNotice: `来源时间 ${dateOnly(eventMs)} 晚于当前时间，时间待核。`, eventMs };
  }
  return { freshness: 'fresh', timeNotice: `时间 ${dateOnly(eventMs)}（约 ${Math.max(0, ageDays)} 天内）。`, eventMs };
}

function normalizeUsage(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const json = JSON.stringify(value);
    if (json.length > 49152) return null;
    return JSON.parse(json);
  } catch { return null; }
}

function localParts(ms) {
  const cst = new Date(ms + CST_OFFSET_MS);
  return {
    date: cst.toISOString().slice(0, 10),
    hour: cst.getUTCHours(),
    minute: cst.getUTCMinutes(),
  };
}

function inWindow(ms, window) {
  const { hour } = localParts(ms);
  return hour >= window.startHour && hour < window.endHour;
}

function windowStartAfter(ms, window) {
  // Next startHour (CST) strictly after `ms` when outside the window.
  const { hour } = localParts(ms);
  const cst = new Date(ms + CST_OFFSET_MS);
  const dayStart = Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate()) - CST_OFFSET_MS;
  if (hour < window.startHour) return dayStart + window.startHour * 3600e3;
  return dayStart + 24 * 3600e3 + window.startHour * 3600e3;
}

function hasActiveGoal(doc, item) {
  return doc.goals.some(g => g.phase === 'active' && item.linkedGoalIds?.includes(g.id));
}

function clearInactiveReminders(doc) {
  for (const item of doc.feedItems) {
    if (item.pendingNotification && !hasActiveGoal(doc, item)) delete item.pendingNotification;
  }
}

// Inside the version commit. Count marks, never deliveries or model units.
// Quiet or excess updates stay unread without a later burst of notifications.
function markGoalUpdate(doc, item, at) {
  const s = doc.schedule;
  const ms = Date.parse(at);
  if (!s.approvals.majorUpdates || s.emergencyStopped || !inWindow(ms, s.timeWindow) ||
      item.verification !== 'verified' || !hasActiveGoal(doc, item)) return;
  const { date } = localParts(ms);
  const count = s.remindersToday?.date === date ? s.remindersToday.count : 0;
  if (count >= s.budget.maxRemindersPerDay) return;
  s.remindersToday = { date, count: count + 1 };
  item.pendingNotification = {
    eventKey: item.eventKey, eventVersion: item.eventVersion, at, kind: 'goal-progress'
  };
}

function effectiveSchedule(schedule) {
  const mode = schedule.mode;
  if (mode === 'custom') {
    const c = schedule.custom;
    return {
      intervalMinutes: c.intervalMinutes,
      maxRunsPerDay: c.maxRunsPerDay,
      maxItemsPerRun: c.maxItemsPerRun,
    };
  }
  const d = MODE_DEFAULTS[mode];
  if (!d) return null;
  return {
    intervalMinutes: d.intervalMinutes,
    maxRunsPerDay: Math.min(d.maxRunsPerDay, schedule.budget.maxRunsPerDay),
    maxItemsPerRun: Math.min(d.maxItemsPerRun, schedule.budget.maxItemsPerRun),
  };
}

function computeNextRun(schedule, fromMs) {
  const eff = effectiveSchedule(schedule);
  if (!eff) return null;
  let next = fromMs + eff.intervalMinutes * 60e3;
  if (!inWindow(next, schedule.timeWindow)) next = windowStartAfter(next, schedule.timeWindow);
  return iso(next);
}

// ---------------------------------------------------------------- views

function feedInstructionView(doc) {
  return {
    effectiveText: doc.feedInstruction.text || DEFAULT_FEED_INSTRUCTION,
    text: doc.feedInstruction.text,
    version: doc.feedInstruction.version,
    updatedAt: doc.feedInstruction.updatedAt,
    defaultExample: DEFAULT_FEED_INSTRUCTION,
    appliesTo: 'next-run',
    note: '更改已保存，将在下一版动态生效（已生成历史与正在运行的批次保留其原指令版本）；显式指令优先于 MemOS 兴趣；指令不是权限授权，不绕过预算/工具限制，保存不触发付费任务。',
  };
}

function itemView(item) {
  return copy(item);
}

function ideaView(idea) { return copy(idea); }
function goalView(goal) { return copy(goal); }

function normalizeLedger(shaped, today) {
  if (!shaped || shaped.date !== today) return { date: today, count: 0, modelUnits: 0, reservedUnits: 0, additions: [] };
  return {
    date: today,
    count: Number(shaped.count ?? 0),
    modelUnits: Number(shaped.modelUnits ?? 0),
    reservedUnits: Number(shaped.reservedUnits ?? 0),
    additions: Array.isArray(shaped.additions) ? shaped.additions : [],
  };
}

/** Unified approved model quota: approved daily amount + explicit manual additions - consumed - reserved. */
function modelQuota(schedule, ledger) {
  const approved = Math.max(0, Number(schedule?.budget?.maxModelUnitsPerDay ?? 0));
  const additions = (ledger.additions ?? []).reduce((sum, a) => sum + (Number(a?.units) || 0), 0);
  const limit = approved + additions;
  const consumed = Number(ledger.modelUnits ?? 0);
  const reserved = Number(ledger.reservedUnits ?? 0);
  return { approved, additions, limit, consumed, reserved, remaining: Math.max(0, limit - consumed - reserved) };
}

function scheduleView(schedule, nowMs = Date.now()) {
  const eff = effectiveSchedule(schedule);
  const today = localParts(nowMs).date;
  const runsToday = normalizeLedger(schedule.runsToday, today);
  const scheduled = schedule.enabled === true && schedule.emergencyStopped !== true &&
    typeof schedule.nextRunAt === 'string' && !Number.isNaN(Date.parse(schedule.nextRunAt));
  const planNote = scheduled ? null
    : schedule.emergencyStopped ? '紧急停止中，无计划时间（恢复前不会安排运行）。'
    : (schedule.mode === 'off' || !schedule.enabled) ? '调度未启用（off/暂停），无计划时间；保存指令不会触发运行。'
    : '暂无计划时间。';
  return {
    mode: schedule.mode,
    enabled: schedule.enabled,
    emergencyStopped: schedule.emergencyStopped,
    growthModelSelection: schedule.growthModelSelection ? copy(schedule.growthModelSelection) : null,
    stopReason: schedule.stopReason,
    timezone: 'Asia/Shanghai',
    scheduled,
    planNote,
    timeWindow: copy(schedule.timeWindow),
    budget: copy(schedule.budget),
    custom: copy(schedule.custom),
    approvals: copy(schedule.approvals),
    effective: eff,
    nextRunAt: scheduled ? schedule.nextRunAt : null,
    lastRunAt: schedule.lastRunAt,
    lastResult: schedule.lastResult ? copy(schedule.lastResult) : null,
    runsToday: copy(runsToday),
  };
}

function withInstruction(view, instruction) {
  return {
    ...view,
    effectiveInstructionVersion: instruction?.version ?? null,
    instructionSavedAt: instruction?.updatedAt ?? null,
  };
}

// ---------------------------------------------------------------- factory

/**
 * @param {object} opts
 * @param {ReturnType<import('./store.js').createZyStore>} opts.store
 * @param {() => number} [opts.now]
 * @param {Function|null} [opts.generator]
 * @param {object|null} [opts.workAdapter]
 * @param {() => boolean} [opts.isForegroundBusy]
 */
export function createZyLife({ store, now = Date.now, generator = null, workAdapter = null, isForegroundBusy = null, dshHome = process.env.DSH_HOME || null, contextLoader = null, modelInspector = null, chatValidator = null } = {}) {
  if (!store) throw new Error('createZyLife requires a store');
  let flight = null; // single-flight per owner: {token, requestId, runId, status, promise, controller, cancelRequested}

  /**
   * Validate a chatSessionId against real companion Chat sessions in this owner's DSH_HOME.
   * Invalid/unverifiable refs are rejected -> treated as "no original Chat" (never fabricated).
   * In isolated unit mode without session storage, legacy ASCII refs are accepted unverified.
   */
  function resolveChatRef(rawRef) {
    if (!rawRef) return { chatRef: null, rejectedReason: null };
    if (typeof chatValidator === 'function') {
      try {
        const v = chatValidator(rawRef);
        if (v && v.ok) return { chatRef: v.sessionId ?? rawRef, rejectedReason: null };
        return { chatRef: null, rejectedReason: v?.reason ?? 'invalid-chat-session' };
      } catch { return { chatRef: null, rejectedReason: 'chat-validator-error' }; }
    }
    if (dshHome && fs.existsSync(path.join(dshHome, 'sessions'))) {
      const v = verifyCompanionChatSession({ home: dshHome, chatSessionId: rawRef });
      if (v.ok) return { chatRef: v.sessionId ?? rawRef, rejectedReason: null };
      return { chatRef: null, rejectedReason: v.reason ?? 'invalid-chat-session' };
    }
    return { chatRef: rawRef, rejectedReason: null };
  }

  // ------------------------------------------------------------ feed: instruction

  async function getFeedInstruction() {
    const doc = await store.read();
    return feedInstructionView(doc);
  }

  async function setFeedInstruction({ text, expectedVersion } = {}) {
    if (typeof text !== 'string') invalid('text 必须是字符串');
    const trimmed = text.trim();
    if (trimmed.length > MAX_INSTRUCTION_CHARS) invalid(`text 超过最大长度 ${MAX_INSTRUCTION_CHARS}`);
    return store.mutate((doc) => {
      if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== doc.feedInstruction.version) {
        conflict('feedInstruction 版本冲突', { expectedVersion, actualVersion: doc.feedInstruction.version });
      }
      doc.feedInstruction = {
        text: trimmed,
        version: doc.feedInstruction.version + 1,
        updatedAt: iso(now()),
      };
      return feedInstructionView(doc);
    });
  }

  // ------------------------------------------------------------ feed: items & exploration

  function sourceView(src) {
    return {
      id: src.id, url: src.url, domain: src.domain, title: src.title, kind: src.kind, origin: src.origin,
      status: src.status, discoveredAt: src.discoveredAt, lastCheckedAt: src.lastCheckedAt, lastSuccessAt: src.lastSuccessAt,
      fingerprint: src.fingerprint, changed:src.changed, evidenceRef:src.evidenceRef,
      checks: src.checks, successes: src.successes, failures: src.failures, consecutiveFailures: src.consecutiveFailures,
      avgLatencyMs: src.avgLatencyMs, qualityScore: src.qualityScore, itemsProduced: src.itemsProduced, lastError: src.lastError, note: src.note, updatedAt: src.updatedAt,
    };
  }

  /** Persist model-discovered / checked sources as business state (not a memory system). */
  function applySourceOps(doc, ops, at) {
    const stats = { discovered: 0, updated: 0, paused: 0, retired: 0, resumed: 0 };
    if (!ops || typeof ops !== 'object') return stats;
    const find = (url) => doc.sources.find((s) => s.canonicalUrl === canonicalUrlOf(url));
    const checks = Array.isArray(ops.checks) ? ops.checks.slice(0, 11) : [];
    for (const check of checks) {
      if (typeof check?.url !== 'string' || !/^https?:\/\//i.test(check.url)) continue;
      let src = find(check.url);
      if (!src) {
        doc.counters.source += 1;
        src = {
          id: `src-${pad(doc.counters.source)}`,
          url: check.url.slice(0, 400), canonicalUrl: canonicalUrlOf(check.url), domain: domainOf(check.url),
          title: typeof check.title === 'string' && check.title.trim() ? check.title.trim().slice(0, 120) : domainOf(check.url),
          kind: ['rss', 'feed', 'api', 'web'].includes(check.kind) ? check.kind : 'web',
          origin: check.origin === 'subscribed' ? 'model-subscribed' : 'model-discovered',
          status: 'active', discoveredAt: at, lastCheckedAt: null, lastSuccessAt: null,
          checks: 0, successes: 0, failures: 0, consecutiveFailures: 0, avgLatencyMs: null,
          qualityScore: null, itemsProduced: 0, lastError: null, note: null, updatedAt: at,
        };
        doc.sources.unshift(src);
        stats.discovered += 1;
      }
      src.checks += 1;
      src.lastCheckedAt = at;
      if (check.ok === true) {
        if (/^[a-f0-9]{64}$/.test(check.fingerprint)) {
          src.changed = src.fingerprint !== check.fingerprint;
          src.fingerprint = check.fingerprint;
          src.evidenceRef = src.id + '@' + src.fingerprint;
          if(src.changed)src.lastChangedAt=at;
        }
        src.successes += 1; src.consecutiveFailures = 0; src.lastSuccessAt = at; src.lastError = null;
        const latency = Number.isFinite(check.latencyMs) ? check.latencyMs : null;
        if (latency !== null) src.avgLatencyMs = src.avgLatencyMs === null ? Math.round(latency) : Math.round(src.avgLatencyMs * 0.7 + latency * 0.3);
        const rate = src.successes / Math.max(1, src.checks);
        const speed = Math.max(0, 0.3 - ((src.avgLatencyMs ?? 3000) / 15000));
        src.qualityScore = Number(Math.min(1, rate * 0.7 + speed).toFixed(2));
        if (src.status === 'paused' && src.note === '连续失败≥3，自动暂停') { src.status = 'active'; src.note = '检查恢复正常，自动恢复'; }
      } else {
        src.failures += 1; src.consecutiveFailures += 1;
        src.lastError = String(check.error ?? 'check failed').slice(0, 150);
        if (src.consecutiveFailures >= 3 && src.status === 'active') { src.status = 'paused'; src.note = '连续失败≥3，自动暂停'; stats.paused += 1; }
      }
      src.updatedAt = at;
      stats.updated += 1;
    }
    const controls = Array.isArray(ops.controls) ? ops.controls.slice(0, 8) : [];
    for (const ctrl of controls) {
      if (typeof ctrl?.url !== 'string' || !['pause', 'resume', 'retire'].includes(ctrl.action)) continue;
      const src = find(ctrl.url);
      if (!src) continue;
      if (ctrl.action === 'pause' && src.status !== 'retired') { src.status = 'paused'; stats.paused += 1; }
      else if (ctrl.action === 'resume' && src.status !== 'retired') { src.status = 'active'; src.consecutiveFailures = 0; stats.resumed += 1; }
      else if (ctrl.action === 'retire') { src.status = 'retired'; stats.retired += 1; }
      if (typeof ctrl.reason === 'string' && ctrl.reason.trim()) src.note = ctrl.reason.trim().slice(0, 150);
      src.updatedAt = at;
    }
    doc.sources = doc.sources.slice(0, 100);
    return stats;
  }

  function sanitizeCandidate(candidate, { minValueScore = MIN_VALUE_SCORE, nowMs = now(), allowedEvidenceIds = null } = {}) {
    if (candidate === null || typeof candidate !== 'object') return { ok: false, reason: 'not-object' };
    let title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
    let summary = typeof candidate.summary === 'string' ? candidate.summary.trim() : '';
    let whyCreated = typeof candidate.whyCreated === 'string' ? candidate.whyCreated.trim() : '';
    if (title.length === 0 || title.length > 140) return { ok: false, reason: 'invalid-title' };
    if (summary.length < 5 || summary.length > 600) return { ok: false, reason: 'invalid-summary' };
    if (whyCreated.length === 0 || whyCreated.length > 400) return { ok: false, reason: 'missing-why-created' };
    // whyCreated may only cite context evidence ids that actually exist in this run's registry.
    if (/ctx-[a-z0-9-]+/i.test(whyCreated)) {
      const allowed = allowedEvidenceIds instanceof Set ? allowedEvidenceIds : new Set(Array.isArray(allowedEvidenceIds) ? allowedEvidenceIds : []);
      for (const ref of [...new Set(whyCreated.match(/ctx-[a-z0-9-]+/gi) ?? [])]) {
        if (!allowed.has(ref)) {
          whyCreated = whyCreated.split(ref).join('').replace(/[（(]\s*[)）]/g, '').replace(/依据近期对话\s*/g, '').replace(/\s{2,}/g, ' ').trim();
        }
      }
      if (whyCreated.length < 4) return { ok: false, reason: 'invalid-evidence-ref' };
    }
    if (typeof candidate.valueScore === 'number' && !Number.isNaN(candidate.valueScore) && candidate.valueScore < minValueScore) {
      return { ok: false, reason: 'low-value' };
    }
    let url;
    try { url = requireUrl(candidate.source?.url, 'source.url'); } catch { return { ok: false, reason: 'invalid-source-url' }; }
    const canonicalUrl = canonicalUrlOf(url);
    const sourceTitle = typeof candidate.source?.title === 'string' ? candidate.source.title.trim().slice(0, 160) : '';
    const publishedAt = parseDateMs(candidate.source?.publishedAt) !== null ? iso(parseDateMs(candidate.source.publishedAt)) : null;
    const eventAt = parseDateMs(candidate.eventAt) !== null ? iso(parseDateMs(candidate.eventAt)) : null;
    const originalTitle = title.slice(0, 140);
    const evidenceRaw = Array.isArray(candidate.evidence) ? candidate.evidence : [];
    const evidence = evidenceRaw
      .map((entry) => (typeof entry === 'string' ? { ref: entry.trim(), quote: null } : entry))
      .filter((entry) => entry && typeof entry.ref === 'string' && entry.ref.trim().length > 0)
      .slice(0, 6)
      .map((entry) => ({
        ref: entry.ref.slice(0, 500),
        fingerprint:entry.fingerprint, fetchedAt:entry.fetchedAt, publishedAt:entry.publishedAt, official:entry.official===true,
        quote: typeof entry.quote === 'string' && entry.quote.trim().length > 0 ? entry.quote.trim().slice(0, 500) : null,
      }));
    if (evidence.length === 0) return { ok: false, reason: 'missing-evidence' };
    const topic = typeof candidate.topic === 'string' ? candidate.topic.trim().toLowerCase().slice(0, 40) : '';
    const entity = typeof candidate.entity === 'string' ? candidate.entity.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 60) : '';
    const hasQuote = evidence.some((entry) => entry.quote !== null);
    const primarySource=evidence.some(e=>e.ref===url&&e.official&&e.quote?.length>=8&&
      /^[a-f0-9]{64}$/.test(e.fingerprint)&&parseDateMs(e.fetchedAt)!==null&&publishedAt&&
      parseDateMs(e.publishedAt)===parseDateMs(publishedAt));
    const fresh = freshnessOf({ eventAt, publishedAt }, nowMs);

    // Free API / discount claims must state eligibility, expiry and limits; otherwise not pushed.
    let terms = null;
    if (FREE_TERMS_RE.test(`${originalTitle} ${summary} ${topic}`)) {
      const raw = candidate.terms;
      const text = typeof raw === 'string' ? raw.trim()
        : raw && typeof raw === 'object' ? [raw.eligibility, raw.expiry, raw.limits].filter((v) => typeof v === 'string' && v.trim() !== '').join('；') : '';
      if (text.length < 4) return { ok: false, reason: 'missing-terms' };
      terms = text.slice(0, 200);
    }

    let verification = ['verified', 'unverified', 'rumor'].includes(candidate.verification) ? candidate.verification : 'unverified';
    let verificationNote = null;
    if (verification === 'verified') {
      if (!hasQuote) { verification = 'unverified'; verificationNote = '无正文逐字引文，降级为未核实'; }
      else if (!primarySource) { verification = 'unverified'; verificationNote = '缺少已确认的一手来源与正文日期；引文命中不等于事实已核实'; }
      else if (fresh.eventMs === null) { verification = 'unverified'; verificationNote = '缺少事件/发布时间，无法确认时效'; }
    }
    if (verification === 'rumor' && !RUMOR_WORDS_RE.test(`${originalTitle} ${summary}`)) {
      summary = `⚠️ 传闻（未核实）：${summary}`.slice(0, 600);
    }
    // Stale or undated material is never presented as fresh news.
    if (fresh.freshness === 'background') {
      if (verification === 'verified') { verification = 'unverified'; verificationNote = `${fresh.timeNotice}`; }
      summary = `【${fresh.timeNotice}】${summary}`.slice(0, 600);
      title = `【背景·${dateOnly(fresh.eventMs)}】${originalTitle}`.slice(0, 140);
    } else if (fresh.freshness === 'unknown-date') {
      if (verification === 'verified') { verification = 'unverified'; verificationNote = fresh.timeNotice; }
    }
    if (FRESH_CLAIM_RE.test(`${originalTitle} ${summary}`) && fresh.freshness !== 'fresh') {
      if (verification === 'verified') { verification = 'unverified'; verificationNote = verificationNote ?? '含时效性措辞但事件时间未确认或已过期'; }
      const neutral = text => text.replace(/(?:当前|目前)?最新(?:发布)?/g, '已列出').replace(/\blatest\b/ig, 'listed');
      title = neutral(title);
      summary = neutral(summary);
      if (fresh.freshness === 'unknown-date') {
        title = ('【日期待核】' + title).slice(0,140);
        summary = ('【' + fresh.timeNotice + '】' + summary).slice(0,600);
      }
    }
    let actionSuggestion = null;
    if (fresh.freshness !== 'background' && candidate.actionSuggestion && typeof candidate.actionSuggestion === 'object') {
      const label = typeof candidate.actionSuggestion.label === 'string' ? candidate.actionSuggestion.label.trim().slice(0, 40) : '';
      const kind = candidate.actionSuggestion.kind === 'start' ? 'start' : candidate.actionSuggestion.kind === 'discuss' ? 'discuss' : null;
      if (label.length > 0 && kind) actionSuggestion = { label, kind };
    }
    return {
      ok: true,
      value: {
        title,
        summary,
        whyCreated: whyCreated.slice(0, 400),
        needsBrowser: candidate.needsBrowser === true && url.startsWith('https://') && !primarySource,
        source: { url, title: sourceTitle, publishedAt },
        canonicalUrl,
        eventAt,
        publishedAt,
        fetchedAt: iso(nowMs),
        freshness: fresh.freshness,
        timeNotice: fresh.timeNotice,
        verification,
        verificationNote,
        evidence,
        actionSuggestion,
        terms,
        topic,
        entity,
        newProgress: candidate.newProgress === true,
        primarySource,
        dedupeKey: dedupeKeyOf(originalTitle, canonicalUrl),
      },
    };
  }

  function buildItem(doc, value, at) {
    doc.counters.feed += 1;
    return {
      id: `feed-${pad(doc.counters.feed)}`,
      eventKey: value.dedupeKey,eventVersion:1,unreadUpdate:false,lastMeaningfulChange:at,
      title: value.title,
      summary: value.summary,
      whyCreated: value.whyCreated,
      source: value.source,
      canonicalUrl: value.canonicalUrl,
      eventAt: value.eventAt,
      publishedAt: value.publishedAt,
      fetchedAt: value.fetchedAt,
      generatedAt: at,
      freshness: value.freshness,
      timeNotice: value.timeNotice,
      verification: value.verification,
      needsBrowser: value.needsBrowser,
      verificationNote: value.verificationNote,
      evidence: value.evidence,
      terms: value.terms,
      topic: value.topic,
      entity: value.entity,
      actionSuggestion: value.actionSuggestion,
      dedupeKey: value.dedupeKey,
      revisions: [],
      correctedAt: null,
      correctionTaskId: null,
      chatSessionId: null,
      createdAt: at,
      updatedAt: at,
      status: { read: false, feedback: null, discussed: false },
      linkedIdeaId: null,
      linkedGoalIds: [],
      linkedTaskIds: [],
      updates: [],
    };
  }

  /**
   * Run one exploration pass. Idempotent by `requestId`: the same id returns the same run
   * and never produces duplicate items. Generator output is validated before persistence:
   * a candidate without source URL + evidence + whyCreated is dropped (never fabricated).
   */
  function reconcileRunsInDoc(doc, nowMs) {
    const at = iso(nowMs);
    let changed = false;
    for (const run of doc.runs) {
      if (run.status !== 'running') continue;
      run.status = 'done';
      run.result = 'failed';
      run.reason = 'interrupted-by-restart';
      run.finishedAt = at;
      run.budgetUsed = run.reservedUnits ?? 0;
      run.actualUnits = run.reservedUnits ?? 0;
      run.usage = {
        calls: run.reservedUnits ?? 0,
        tokensUnknown: true,
        usageNote: 'orphan running run reconciled on startup; actual usage unknown, conservative reserved upper bound applied',
        interrupted: true,
      };
      if (doc.schedule?.lastResult?.runId === run.id) {
        doc.schedule.lastResult = { runId: run.id, result: 'failed', reason: 'interrupted-by-restart', produced: 0, at };
      }
      if (doc.schedule?.runsToday) {
        const ledger = normalizeLedger(doc.schedule.runsToday, doc.schedule.runsToday.date ?? localParts(nowMs).date);
        ledger.reservedUnits = Math.max(0, ledger.reservedUnits - (run.reservedUnits ?? 0));
        ledger.modelUnits += run.budgetUsed ?? run.reservedUnits ?? 0;
        doc.schedule.runsToday = ledger;
      }
      changed = true;
    }
    for (const resv of doc.reservations ?? []) {
      if (resv.status !== 'reserved') continue;
      const run = doc.runs.find((r) => r.id === resv.runId);
      if (run && run.status === 'running') continue;
      resv.status = 'interrupted';
      resv.actualUnits = resv.reservedUnits ?? 0;
      resv.settledAt = at;
      resv.note = 'orphan reservation reconciled; conservative reserved upper bound applied';
      changed = true;
    }
    if (doc.activeRun) { doc.activeRun = null; changed = true; }
    return changed;
  }

  function recordSkippedInDoc(doc, { trigger, requestId, instructionVersion, reason, nowMs, dueSlot = null }) {
    doc.counters.run += 1;
    const runId = `run-${pad(doc.counters.run)}`;
    const at = iso(nowMs);
    const run = {
      id: runId, kind: 'explore', trigger, status: 'done', result: 'skipped', reason,
      instructionVersion, dueSlot, requestId: requestId ?? null, startedAt: at, finishedAt: at,
      reservedUnits: 0, budgetUsed: 0, actualUnits: 0, produced: 0, duplicates: 0, invalid: 0,
      itemIds: [], updatedItemIds: [], usage: null,
    };
    doc.runs.unshift(run);
    doc.runs = doc.runs.slice(0, 200);
    if (requestId) doc.idem[requestId] = { kind: 'explore', id: runId, at };
    if (trigger === 'schedule') {
      doc.schedule.lastResult = { runId, result: 'skipped', reason, at };
      doc.schedule.nextRunAt = computeNextRun(doc.schedule, nowMs);
    }
    return { kind: 'skipped', run: copy(run), reason };
  }

  /**
   * Run one exploration pass with strict per-owner run control:
   *  - single flight (scheduled tick and manual explore share it)
   *  - atomic preflight inside one store.mutate: reconcile orphans, idempotency, emergency stop,
   *    authorization, remaining daily units, reserve units, register running run + reservation + idem
   *    and advance the scheduled slot BEFORE releasing the lock (never awaits model in the lock)
   *  - external abort signal (emergency stop) propagated to the generator
   *  - settlement in one mutate: actual calls/tokens (failures count; unknown => conservative bound),
   *    unused quota released, run finalized, nextRunAt already advanced at preflight
   */
  async function lookupExplore(requestId){
    if(typeof requestId!=='string'||!requestId||requestId.length>120)invalid('缺少有效请求编号');
    const doc=await store.read();
    const seen=doc.idem[requestId];
    if(seen?.kind!=='explore')return {state:flight?.requestId===requestId?'running':'absent'};
    const run=doc.runs.find(r=>r.id===seen.id);
    if(!run)return {state:'expired'};
    return {state:run.status==='running'?'running':'done',run:copy(run),
      items:doc.feedItems.filter(i=>i.runId===run.id).map(itemView),deduplicated:true};
  }

  async function explore({ requestId, trigger = 'manual', maxItems, budgetUnits, authorizePaidModel, authorizeUnknownCost, approvalScope, approvedAdditionalUnits } = {}) {
    if (!generator) unsupported('未配置探索生成能力，无法生成动态（不造假数据）');
    if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 120)) {
      invalid('requestId 必须是 1..120 字符的字符串');
    }
    if (!['manual', 'schedule'].includes(trigger)) invalid('trigger 必须是 manual/schedule');
    if (flight) {
      if (requestId && flight.requestId === requestId) return flight.promise;
      if (trigger === 'schedule') {
        return { ran: false, reason: 'in-flight', running: true, runId: flight.runId ?? null, requestId: flight.requestId ?? null, items: [] };
      }
      conflict('已有探索正在运行，请等待完成或先急停', { runId: flight.runId ?? null, status: flight.status ?? 'starting', requestId: flight.requestId ?? null });
    }
    const token = {};
    flight = { token, requestId: requestId ?? null, runId: null, status: 'starting', promise: null, controller: null, cancelRequested: false };
    const runPromise = exploreInner({ requestId, trigger, maxItems, budgetUnits, authorizePaidModel, authorizeUnknownCost, approvalScope, approvedAdditionalUnits, token });
    const wrapped = runPromise.then(
      (value) => { if (flight && flight.token === token) flight = null; return value; },
      (error) => { if (flight && flight.token === token) flight = null; throw error; },
    );
    flight.promise = wrapped;
    return wrapped;
  }

  async function exploreInner({ requestId, trigger, maxItems, budgetUnits, authorizePaidModel, authorizeUnknownCost, approvalScope, approvedAdditionalUnits, token }) {
    const startedAtMs = now();
    const preRead = await store.read();
    const rawSelection = preRead.schedule.growthModelSelection ?? null;
    const rawSelectionKey = JSON.stringify(rawSelection);
    let selectionInspection;
    if (modelInspector && typeof modelInspector.inspect === 'function') {
      try { selectionInspection = await modelInspector.inspect(rawSelection); }
      catch (error) { selectionInspection = { configured: rawSelection !== null, selection: rawSelection, available: false, costClass: 'unknown', costSource: 'inspector-error', reason: `inspector-error: ${String(error?.message ?? error).slice(0, 120)}` }; }
    } else if (typeof modelInspector === 'function') {
      try { selectionInspection = await modelInspector(rawSelection); }
      catch (error) { selectionInspection = { configured: rawSelection !== null, selection: rawSelection, available: false, costClass: 'unknown', costSource: 'inspector-error', reason: String(error?.message ?? error) }; }
    } else {
      selectionInspection = rawSelection
        ? { configured: true, selection: rawSelection, available: true, costClass: 'free', costSource: 'unit-no-inspector', reason: null }
        : { configured: false, selection: { provider: 'unit-isolated', model: 'mock-generator' }, available: true, costClass: 'free', costSource: 'unit-no-inspector', reason: null, legacyDefault: true };
    }
    const strictModel = Boolean(modelInspector);
    const pre = await store.mutate((doc) => {
      reconcileRunsInDoc(doc, startedAtMs);
      if (requestId && doc.idem[requestId]?.kind === 'explore') {
        const seen = doc.idem[requestId];
        const run = doc.runs.find((r) => r.id === seen.id);
        if (run) return { kind: 'idem', run: copy(run) };
        fail('zy/run-expired',409,'原探索明细已过期，未重新执行');
      }
      const s = doc.schedule;
      if (s.emergencyStopped) {
        if (trigger === 'schedule') return { kind: 'skipped-no-run', reason: 'emergency-stopped' };
        conflict('紧急停止中，请先恢复后再探索');
      }
      if (JSON.stringify(s.growthModelSelection ?? null) !== rawSelectionKey) {
        conflict('后台模型配置在预检期间变更，请重试', { reason: 'growth-model-changed' });
      }
      const nowMs = startedAtMs;
      const instructionText = doc.feedInstruction.text || DEFAULT_FEED_INSTRUCTION;
      const instructionVersion = doc.feedInstruction.version;
      const eff = effectiveSchedule(s) ?? { maxItemsPerRun: 5, maxRunsPerDay: 6, intervalMinutes: 120 };
      const limitItems = Number.isInteger(maxItems) && maxItems > 0 ? Math.min(maxItems, 20) : eff.maxItemsPerRun;
      const today = localParts(nowMs).date;
      const ledger = normalizeLedger(s.runsToday, today);
      let reservedUnits = 0;
      let dueSlot = null;
      const costClass = strictModel ? (selectionInspection?.costClass ?? 'unknown') : 'free';
      const snapshotSelection = strictModel ? (selectionInspection?.selection ?? null) : (selectionInspection?.selection ?? { provider: 'unit-isolated', model: 'mock-generator' });
      if (strictModel) {
        if (selectionInspection?.configured !== true || !snapshotSelection?.provider || !snapshotSelection?.model) {
          if (trigger === 'schedule') return recordSkippedInDoc(doc, { trigger, requestId, instructionVersion, reason: 'growth-model-not-configured', nowMs });
          fail('zy/model-not-configured', 409, '未配置独立后台模型 growthModelSelection，请先 PUT /schedule 设置（不会回退宿主默认模型）');
        }
        if (selectionInspection?.available !== true) {
          const why = String(selectionInspection?.reason ?? 'unknown').slice(0, 120);
          if (trigger === 'schedule') return recordSkippedInDoc(doc, { trigger, requestId, instructionVersion, reason: `growth-model-unavailable:${why}`.slice(0, 120), nowMs });
          fail('zy/model-unavailable', 409, `后台模型不可用：${why}`, { selection: snapshotSelection, reason: why });
        }
        if(trigger==='manual'&&approvalScope!==undefined&&
          (approvalScope?.provider!==snapshotSelection.provider||approvalScope?.model!==snapshotSelection.model||
           approvalScope?.reasoningEffort!==snapshotSelection.reasoningEffort||approvalScope?.costClass!==costClass||approvalScope?.budgetUnits!==budgetUnits||!Number.isInteger(budgetUnits)||
           budgetUnits<2||budgetUnits>3||approvedAdditionalUnits!==undefined))
          fail('zy/approval-changed',409,'后台模型、费率或额度已变化，请重新确认');
        if (costClass === 'paid' || costClass === 'unknown') {
          if (trigger === 'manual') {
            const authorized = authorizePaidModel === true && (costClass === 'paid' || authorizeUnknownCost === true);
            if (!authorized) {
              const code = costClass === 'paid' ? 'zy/model-authorization-required' : 'zy/model-cost-unknown';
              const msg = costClass === 'paid'
                ? '该后台模型为付费/计量模型，需本次显式授权 authorizePaidModel=true（不会自动切换或降级到其它模型）'
                : '该后台模型费用未知，需本次显式 authorizePaidModel=true 且 authorizeUnknownCost=true（不会自动切换模型）';
              fail(code, 409, msg, { selection: snapshotSelection, costClass, costSource: selectionInspection?.costSource ?? null });
            }
          } else if (s.approvals?.paidModel !== true || s.approvals?.unattendedRun !== true || (costClass==='unknown'&&s.approvals?.unknownCost!==true)) {
            return recordSkippedInDoc(doc, { trigger, requestId, instructionVersion, reason: costClass === 'paid' ? 'paid-authorization-required' : 'unknown-cost-not-authorized', nowMs });
          }
        }
      }
      if (trigger === 'schedule') {
        if (!strictModel && generator.requiresPaidModel === true && s.approvals?.paidModel !== true) {
          return recordSkippedInDoc(doc, { trigger, requestId, instructionVersion, reason: 'paid-model-not-approved', nowMs });
        }
        dueSlot = typeof s.nextRunAt === 'string' ? s.nextRunAt : null;
        if (!dueSlot || Number.isNaN(Date.parse(dueSlot))) {
          return { kind: 'skipped-no-run', reason: 'no-slot' };
        }
        if (nowMs < Date.parse(dueSlot)) {
          return { kind: 'skipped-no-run', reason: 'not-due' };
        }
      } else {
        if (!strictModel && authorizePaidModel === false) conflict('未授权本次模型调用');
      }
      // ---- Unified approved model quota ledger (manual & schedule share one ledger).
      // Boolean model authorization never exceeds the approved amount; a manual top-up must be
      // declared explicitly in the request and is recorded in the same ledger (idempotent per requestId).
      if (approvedAdditionalUnits !== undefined) {
        if (trigger !== 'manual') invalid('approvedAdditionalUnits 仅支持手动探索');
        if (!Number.isInteger(approvedAdditionalUnits) || approvedAdditionalUnits < 1 || approvedAdditionalUnits > 30) invalid('approvedAdditionalUnits 必须是 1..30 的整数');
        if (!requestId) invalid('手动追加额度需要 requestId 以便记入同一账本并防重放');
        if (!ledger.additions.some((a) => a.requestId === requestId)) {
          ledger.additions.push({ requestId, units: approvedAdditionalUnits, at: iso(nowMs), note: 'manual-explicit-approved-additional' });
        }
      }
      const quota = modelQuota(s, ledger);
      const perRunCap = Number.isInteger(budgetUnits) ? Math.max(0, budgetUnits) : 3;
      const reserveCap = Math.min(3, quota.remaining, perRunCap);
      if (reserveCap < 2) {
        if (trigger === 'schedule') {
          s.runsToday = ledger;
          return recordSkippedInDoc(doc, { trigger, requestId, instructionVersion, reason: 'model-budget-exhausted', nowMs, dueSlot });
        }
        fail('zy/model-budget-exhausted', 409,
          `已批准模型额度不足：剩余 ${quota.remaining} 单位，低于最低 PLAN+COMPOSE 2 次（已批准 ${quota.limit}，已用 ${quota.consumed}，已预留 ${quota.reserved}）。如需追加请在本次请求显式声明 approvedAdditionalUnits（另有已批准额度并记入同一账本）。`,
          { remaining: quota.remaining, limit: quota.limit, consumed: quota.consumed, reserved: quota.reserved, required: 2 });
      }
      reservedUnits = reserveCap;
      doc.counters.run += 1;
      const runId = `run-${pad(doc.counters.run)}`;
      doc.counters.reservation = (doc.counters.reservation ?? 0) + 1;
      const resvId = `resv-${pad(doc.counters.reservation)}`;
      const startedAt = iso(nowMs);
      const run = {
        id: runId, kind: 'explore', trigger, status: 'running', result: null, reason: null,
        instructionVersion, dueSlot, requestId: requestId ?? null, startedAt, finishedAt: null,
        reservedUnits, budgetUsed: 0, actualUnits: 0, produced: 0, duplicates: 0, invalid: 0, updated: 0,
        itemIds: [], updatedItemIds: [], budgetDate: ledger.date,
        growthModel: { configured: Boolean(strictModel ? selectionInspection?.configured : true), selection: snapshotSelection, costClass, costSource: selectionInspection?.costSource ?? 'unit-no-inspector', legacyInspector: !strictModel },
        authorization: trigger === 'manual'
          ? (strictModel && costClass === 'paid' ? 'manual-explicit-paid' : strictModel && costClass === 'unknown' ? 'manual-explicit-unknown-cost' : 'manual-explicit-owner-request')
          : (strictModel && costClass === 'paid' ? 'unattended-approved-paid' : strictModel && costClass === 'unknown' ? 'unattended-approved-unknown-cost' : 'unattended-schedule-approved'),
        usage: null,
      };
      doc.runs.unshift(run);
      doc.runs = doc.runs.slice(0, 200);
      doc.reservations = [{ id: resvId, runId, at: startedAt, trigger, budgetDate: ledger.date, reservedUnits, status: 'reserved', requestId: requestId ?? null }, ...(doc.reservations ?? [])].slice(0, 200);
      ledger.reservedUnits += reservedUnits;
      s.runsToday = ledger;
      if (trigger === 'schedule') {
        s.lastResult = { runId, result: 'running', at: startedAt };
        s.nextRunAt = computeNextRun(s, nowMs);
      }
      doc.activeRun = { runId, trigger, startedAt, reservedUnits, requestId: requestId ?? null };
      if (requestId) doc.idem[requestId] = { kind: 'explore', id: runId, at: startedAt };
      const activeGoals = doc.goals.filter((g) => g.phase === 'active').slice(0, 6).map((g) => ({ title: String(g.title ?? '').slice(0, 60), nextStep: String(g.nextStep ?? '').slice(0, 80), stage: g.stage }));
      const likedItems = doc.feedItems.filter((i) => i.status?.feedback === 'like');
      const dislikedItems = doc.feedItems.filter((i) => i.status?.feedback === 'dislike' && (i.feedbackVersion ?? 0) >= doc.feedInstruction.version);
      const topicKeyOf = (item) => String(item.topic || item.entity || '').trim().toLowerCase();
      const feedbackContext = {
        discussed: doc.feedItems.filter(i=>i.status?.discussed).slice(0,5).map(i=>topicKeyOf(i)||i.title),
        read: doc.feedItems.filter(i=>i.status?.read).slice(0,5).map(i=>topicKeyOf(i)||i.title),
        liked: [...new Set(likedItems.map((i) => topicKeyOf(i) || i.title).filter(Boolean).map((x) => String(x).slice(0, 40)))].slice(0, 5),
        disliked: [...new Set(dislikedItems.map((i) => topicKeyOf(i) || i.title).filter(Boolean).map((x) => String(x).slice(0, 40)))].slice(0, 5),
      };
      return {
        kind: 'run', run: copy(run), reservationId: resvId,
        instruction: instructionText, instructionVersion, limitItems, researchBudget: copy(s.budget),
        existingKeys: doc.feedItems.map((i) => i.dedupeKey),
        previousDiscovery: doc.lastFeedDiscovery,
        previousEvents: doc.feedItems.slice(0,16).map(i=>({entity:i.entity,url:i.source?.url,publishedAt:i.publishedAt,summary:i.summary.slice(0,140)})),
        existingTitles: doc.feedItems.slice(0, 30).map((i) => i.title),
        modelSelection: snapshotSelection,
        activeGoals, feedbackContext,
        activeSources: doc.sources.filter((x) => x.status === 'active').slice(0, 12).map(sourceView),
      };
    });

    if (flight && flight.token === token) {
      flight.runId = pre.run?.id ?? null;
      flight.status = pre.kind === 'run' ? 'running' : pre.kind;
    }
    if (pre.kind === 'idem') {
      const docNow = await store.read();
      return { run: pre.run, items: docNow.feedItems.filter((i) => i.runId === pre.run.id).map(itemView), deduplicated: true };
    }
    if (pre.kind === 'skipped') return { run: pre.run, items: [], skipped: pre.run.reason };
    if (pre.kind === 'skipped-no-run') return { run: null, items: [], skipped: pre.reason };

    // ---- recent real Chat context (read-only, bounded, degraded gracefully)
    let recentContext = { available: false, items: [], evidenceIds: [], degradedReason: 'not-loaded' };
    try {
      const loader = typeof contextLoader === 'function' ? contextLoader : loadRecentChatContext;
      const loaded = await loader({ home: dshHome, instruction: pre.instruction, goals: pre.activeGoals, nowMs: startedAtMs });
      if (loaded && Array.isArray(loaded.items)) {
        recentContext = {
          available: loaded.available === true,
          items: loaded.items.slice(0, 6),
          evidenceIds: Array.isArray(loaded.evidenceIds) ? loaded.evidenceIds.slice(0, 6) : loaded.items.map((i) => i.evidenceId).filter(Boolean),
          degradedReason: loaded.degradedReason ?? null,
        };
      } else {
        recentContext = { available: false, items: [], evidenceIds: [], degradedReason: 'invalid-context' };
      }
    } catch (error) { recentContext = { available: false, items: [], evidenceIds: [], degradedReason: `loader-error: ${String(error?.message ?? error).slice(0, 140)}` }; }

    const controller = new AbortController();
    if (flight && flight.token === token) {
      flight.controller = controller;
      if (flight.cancelRequested) controller.abort(new Error('emergency-stop'));
    }

    let produced = null;
    let failure = null;
    try {
      produced = await generator({
        instruction: pre.instruction,
        existingKeys: pre.existingKeys,
        previousDiscovery:pre.previousDiscovery,previousEvents:pre.previousEvents,
        existingTitles: pre.existingTitles,
        goals: pre.activeGoals,
        feedback: pre.feedbackContext,
        sources: pre.activeSources,
        recentContext: recentContext.items,
        contextEvidenceIds: recentContext.evidenceIds,
        contextAvailable: recentContext.available === true,
        modelSelection: pre.modelSelection,
        maxItems: pre.limitItems, researchBudget: pre.researchBudget,
        budgetUnits: pre.run.reservedUnits,
        trigger,
        now: now(),
        nowIso: iso(now()),
        signal: controller.signal,
      });
    } catch (error) {
      failure = error;
    }
    const cancelledRequested = Boolean(flight && flight.token === token && flight.cancelRequested);
    const usageFromError = failure ? normalizeUsage(failure?.zyUsage) : null;
    const usageRecord = normalizeUsage(produced?.usage) ?? usageFromError;
    const abortedBySignal = Boolean(failure && (failure?.name === 'AbortError' || failure?.code === 'ABORT_ERR' || failure?.zyUsage?.aborted === true || cancelledRequested || String(failure?.message ?? '').toLowerCase().includes('abort')));
    let actualUnits;
    let usageNote = null;
    if (produced) {
      actualUnits = Number.isFinite(produced.budgetUsed) ? Math.max(usageRecord?.calls??0, produced.budgetUsed) : (usageRecord?.calls ?? 1);
    } else if (failure && abortedBySignal) {
      actualUnits = usageRecord && Number.isFinite(usageRecord.calls) ? Math.max(0, usageRecord.calls) : pre.run.reservedUnits;
      usageNote = 'aborted/cancelled; in-flight remote calls may still be billed; token usage may be partial or unknown';
    } else if (usageRecord && Number.isFinite(usageRecord.calls)) {
      actualUnits = Math.max(0, usageRecord.calls);
    } else {
      actualUnits = pre.run.reservedUnits;
      usageNote = 'unknown usage after failure; conservative reserved upper bound applied';
    }

    return store.mutate((doc) => {
      const run = doc.runs.find((r) => r.id === pre.run.id);
      if (!run) notFound('运行记录丢失');
      if (run.status !== 'running') {
        return { run: copy(run), items: doc.feedItems.filter((i) => i.runId === run.id).map(itemView), deduplicated: true };
      }
      const at = iso(now());
      const nowMs = Date.parse(at);
      const cancelledFinal = Boolean(cancelledRequested || doc.schedule.emergencyStopped || run.cancelRequested === true);
      const failedFinal = !cancelledFinal && !produced;
      const overBudget = !cancelledFinal && !failedFinal && produced
        ? (Number.isFinite(produced.budgetUsed) ? produced.budgetUsed : 0) > pre.run.reservedUnits
        : false;
      const rawCandidates = produced && !cancelledFinal ? (Array.isArray(produced) ? produced : Array.isArray(produced.items) ? produced.items : []) : [];
      const allowedEvidenceIds = new Set(Array.isArray(recentContext.evidenceIds) ? recentContext.evidenceIds : []);
      const keys = new Set(doc.feedItems.map((i) => i.dedupeKey));
      const byCanonical = new Map(doc.feedItems.filter((i) => i.canonicalUrl).map((i) => [i.canonicalUrl, i]));
      for(const item of doc.feedItems)for(const revision of item.revisions??[]){
        const url=revision.previous?.source?.url;
        if(url&&!byCanonical.has(canonicalUrlOf(url)))byCanonical.set(canonicalUrlOf(url),item);
      }
      const byEntity = new Map(doc.feedItems.filter((i) => i.entity).map((i) => [i.entity, i]));
      const dislikedKeys = new Set(doc.feedItems.filter((i) => i.status?.feedback === 'dislike' && (i.feedbackVersion ?? 0) >= doc.feedInstruction.version)
        .flatMap((i) => [i.topic, i.entity].filter(Boolean).map((x) => String(x).toLowerCase())));
      const created = [];
      const updatedItemIds = [];
      let duplicates = 0;
      let invalidCount = 0;
      let overLimit = 0;
      let dislikedSkipped = 0;
      let progressUpdated = 0;
      const filtered = {};
      if (!overBudget && !cancelledFinal && !failedFinal) {
        for (const candidate of rawCandidates) {
          if (created.length >= pre.limitItems) { overLimit += 1; continue; }
          const verdict = sanitizeCandidate(candidate, { nowMs, allowedEvidenceIds });
          if (!verdict.ok) { invalidCount += 1; filtered[verdict.reason] = (filtered[verdict.reason] ?? 0) + 1; continue; }
          const value = verdict.value;
          if ((value.topic && dislikedKeys.has(value.topic)) || (value.entity && dislikedKeys.has(value.entity))) {
            dislikedSkipped += 1;
            filtered['disliked-topic'] = (filtered['disliked-topic'] ?? 0) + 1;
            continue;
          }
          const existing = byCanonical.get(value.canonicalUrl) || (value.entity && byEntity.get(value.entity));
          if (existing) {
            const oldTime = parseDateMs(existing.eventAt) ?? parseDateMs(existing.publishedAt);
            const nextTime = parseDateMs(value.eventAt) ?? parseDateMs(value.publishedAt);
            const prior = [existing,...existing.revisions.map(r=>r.previous).filter(Boolean)];
            const seen = prior.flatMap(i=>i.evidence??[]);
            const changed = value.evidence.some(e=>e.ref===value.source.url && e.quote?.length>=8 &&
              /^[a-f0-9]{64}$/.test(e.fingerprint) && !seen.some(old=>old.fingerprint===e.fingerprint ||
                (old.quote && normalizeKey(old.quote)===normalizeKey(e.quote))));
            const forward = nextTime!==null && (oldTime===null || nextTime>oldTime);
            const sameDay = nextTime!==null && nextTime===oldTime;
            const safeProgress = value.newProgress && !created.includes(existing) &&
              !updatedItemIds.includes(existing.id) && (forward || (sameDay && changed)) &&
              (existing.verification!=='verified'||value.verification==='verified') &&
              (!existing.evidence.some(e=>e.fingerprint)||changed) &&
              !prior.some(i=>normalizeKey(i.summary??'')===normalizeKey(value.summary));
            if (!safeProgress) {
              duplicates += 1;
              filtered['duplicate-entity']=(filtered['duplicate-entity']??0)+1;
              continue;
            }
            const {title,summary,source,eventAt,evidence,verification}=existing;
            existing.revisions.push({at,kind:'progress',previous:{title,summary,source,eventAt,evidence,verification},note:value.whyCreated});
            existing.updates.unshift({at,kind:'progress',text:value.summary.slice(0,200),source:value.source.url,eventAt:value.eventAt??value.publishedAt});
            existing.eventKey??=existing.dedupeKey;
            Object.assign(existing,value,{updatedAt:at,lastMeaningfulChange:at,eventVersion:(existing.eventVersion??1)+1,
              unreadUpdate:true,progressCount:(existing.progressCount??0)+1,lastRunId:run.id});
            existing.status.read = false;
            delete existing.pendingNotification;
            markGoalUpdate(doc, existing, at);
            byCanonical.set(value.canonicalUrl,existing);
            updatedItemIds.push(existing.id);
            progressUpdated++;
            continue;
          }
          if(keys.has(value.dedupeKey)){duplicates++;continue;}
          keys.add(value.dedupeKey);
          const item = buildItem(doc, value, at);
          if (value.canonicalUrl) byCanonical.set(value.canonicalUrl,item);
          item.runId = run.id;
          if (value.entity) byEntity.set(value.entity, item);
          created.push(item);
        }
      }
      const sourceOpsStats = (!cancelledFinal && !failedFinal && produced)
        ? applySourceOps(doc, produced?.sourceOps, at)
        : { discovered: 0, updated: 0, paused: 0, retired: 0, resumed: 0 };
      for (const item of created) doc.feedItems.unshift(item);

      const finalResult = cancelledFinal ? 'cancelled' : failedFinal ? 'failed' : overBudget ? 'rejected-budget' : 'ok';
      const finalReason = cancelledFinal
        ? (doc.schedule.emergencyStopped ? 'emergency-stop' : 'aborted')
        : failedFinal ? 'generator-error' : overBudget ? 'budget-overrun' : produced.unchanged?'sources-unchanged':null;
      if(finalResult==='ok'&&produced.discovery)doc.lastFeedDiscovery=produced.discovery;
      const finalUnits = cancelledFinal && !(usageRecord && Number.isFinite(usageRecord.calls))
        ? (pre.run.reservedUnits ?? 0)
        : Math.max(0, actualUnits);
      const finalUsage = usageRecord
        ? { ...usageRecord, ...(cancelledFinal ? { aborted: true } : {}), ...(usageNote ? { usageNote } : {}) }
        : (finalUnits > 0 ? { calls: finalUnits, tokensUnknown: true, ...(usageNote ? { usageNote } : {}) } : undefined);

      // Unified ledger settlement (manual & schedule): release this run's reservation, consume
      // actual units (failures/cancels/unknown conservative bounds are already in finalUnits).
      const budgetDate = run.budgetDate ?? localParts(nowMs).date;
      if (doc.schedule.runsToday?.date && doc.schedule.runsToday.date !== budgetDate) {
        // Day rolled over mid-run: keep today's ledger and conservatively account consumed units.
        const todayLedger = normalizeLedger(doc.schedule.runsToday, localParts(nowMs).date);
        todayLedger.modelUnits += finalUnits;
        doc.schedule.runsToday = todayLedger;
      } else {
        const settledLedger = normalizeLedger(doc.schedule.runsToday, budgetDate);
        settledLedger.reservedUnits = Math.max(0, settledLedger.reservedUnits - (run.reservedUnits ?? 0));
        settledLedger.modelUnits = Math.max(0, settledLedger.modelUnits + finalUnits);
        if (trigger === 'schedule' && finalResult === 'ok') settledLedger.count += 1;
        doc.schedule.runsToday = settledLedger;
      }
      if (trigger === 'schedule') {
        if (doc.schedule.emergencyStopped) doc.schedule.nextRunAt = null;
        else if (!doc.schedule.nextRunAt) doc.schedule.nextRunAt = computeNextRun(doc.schedule, nowMs);
        doc.schedule.lastResult = { runId: run.id, result: finalResult, reason: finalReason, produced: created.length, at };
      }
      Object.assign(run, {
        status: 'done', result: finalResult, reason: finalReason,
        error: failure ? String(failure?.message ?? failure).slice(0, 300) : null,
        finishedAt: at, reservedUnits: run.reservedUnits, budgetUsed: finalUnits, actualUnits: finalUnits,
        produced: created.length, duplicates, invalid: invalidCount, overLimit, dislikedSkipped, filtered,
        updated: progressUpdated, updatedItemIds, candidateCount: rawCandidates.length, sourceOps: sourceOpsStats,
        itemIds: created.map((i) => i.id),
        contextAvailable: recentContext.available === true,
        contextEvidenceIds: recentContext.evidenceIds ?? [],
        contextDegradedReason: recentContext.degradedReason ?? null,
        latencyMs: nowMs - Date.parse(run.startedAt),
        ...(finalUsage ? { usage: finalUsage } : {}),
      });
      const resv = (doc.reservations ?? []).find((r) => r.runId === run.id);
      if (resv) {
        Object.assign(resv, {
          status: cancelledFinal ? 'cancelled' : failedFinal ? 'consumed-failed' : overBudget ? 'rejected' : 'settled',
          actualUnits: finalUnits,
          inputTokens: finalUsage?.inputTokens ?? null,
          outputTokens: finalUsage?.outputTokens ?? null,
          totalTokens: finalUsage?.totalTokens ?? null,
          settledAt: at,
          ...(cancelledFinal ? { note: 'cancelled; in-flight remote calls may still be billed' } : {}),
          ...(failedFinal && usageNote ? { note: usageNote } : {}),
        });
      }
      if (doc.activeRun?.runId === run.id) doc.activeRun = null;
      return { run: copy(run), items: created.map(itemView) };
    });
  }

  async function listFeedItems({ cursor, limit, status, read } = {}) {
    const doc = await store.read();
    let items = doc.feedItems;
    if (status === 'unread') items = items.filter((i) => !i.status.read);
    if (status === 'liked') items = items.filter((i) => i.status.feedback === 'like');
    if (status === 'disliked') items = items.filter((i) => i.status.feedback === 'dislike');
    if (status === 'discussed') items = items.filter((i) => i.status.discussed);
    if (read === true) items = items.filter((i) => i.status.read);
    if (read === false) items = items.filter((i) => !i.status.read);
    const meaningfulAt = item => item.lastMeaningfulChange ?? item.createdAt;
    const paged = page([...items].sort((a,b)=>meaningfulAt(b).localeCompare(meaningfulAt(a))), {cursor,limit});
    return { items: paged.items.map(itemView), nextCursor: paged.nextCursor };
  }

  async function getFeedItem(id) {
    const doc = await store.read();
    const item = doc.feedItems.find((i) => i.id === id);
    if (!item) notFound('动态不存在');
    return itemView(item);
  }

  async function feedbackFeedItem(id, action, { chatSessionId, eventVersion } = {}) {
    if (!FEED_ACTIONS.includes(action)) invalid(`action 必须是 ${FEED_ACTIONS.join('/')}`);
    const rawChatRef = optionalChatRef(chatSessionId);
    const resolvedChat = resolveChatRef(rawChatRef);
    const chatRef = resolvedChat.chatRef;
    return store.mutate((doc) => {
      const item = doc.feedItems.find((i) => i.id === id);
      if (!item) notFound('动态不存在');
      const at = iso(now());
      if (eventVersion !== undefined && eventVersion !== (item.eventVersion ?? 1)) {
        conflict('动态已有新版本，请刷新后再操作');
      }
      item.unreadUpdate = false;
      delete item.pendingNotification;
      if (action === 'like' || action === 'dislike') item.feedbackVersion = doc.feedInstruction.version;
      if (action === 'read') item.status.read = true;
      if (action === 'like') { item.status.feedback = item.status.feedback === 'like' ? null : 'like'; item.status.read = true; }
      if (action === 'dislike') { item.status.feedback = item.status.feedback === 'dislike' ? null : 'dislike'; item.status.read = true; }
      if (action === 'discuss') {
        item.status.discussed = true; item.status.read = true;
        if (chatRef) item.chatSessionId = chatRef;
      }
      item.updatedAt = at;
      const view = itemView(item);
      if (action === 'discuss') {
        // Context handed to Chat: original post + verification + minimal evidence refs.
        view.discuss = {
          feedItemId: item.id,
          entry: 'chat',
          contextRef: { kind: 'feed_item', id: item.id, url: item.source?.url ?? null, verification: item.verification },
          post: { title: item.title, summary: item.summary, whyCreated: item.whyCreated, freshness: item.freshness, eventAt: item.eventAt ?? item.publishedAt ?? null, timeNotice: item.timeNotice ?? null },
          evidence: (item.evidence ?? []).slice(0, 3),
          chatSessionId: item.chatSessionId ?? null,
          ...(resolvedChat.rejectedReason ? { chatRefRejected: resolvedChat.rejectedReason } : {}),
        };
      }
      return view;
    });
  }

  // ------------------------------------------------------------ ideas

  function buildIdea(doc, { title, description, source, relatedFeedId, chatSessionId }, at) {
    doc.counters.idea += 1;
    return {
      id: `idea-${pad(doc.counters.idea)}`,
      title,
      description,
      source: source ?? { kind: 'manual' },
      status: 'open',
      relatedFeedId: relatedFeedId ?? null,
      chatSessionId: chatSessionId ?? null,
      convertedTo: null,
      discussed: false,
      createdAt: at,
      updatedAt: at,
    };
  }

  async function createIdea({ title, description, source, relatedFeedId, chatSessionId, requestId } = {}) {
    const cleanTitle = requireText(title, 'title', 140);
    const cleanDescription = optionalText(description, 'description', 2000);
    const kind = source?.kind === 'feed' ? 'feed' : 'manual';
    const resolvedChat = resolveChatRef(optionalChatRef(chatSessionId));
    const chatRef = resolvedChat.chatRef;
    return store.mutate((doc) => {
      if (requestId) {
        const seen = doc.idem[requestId];
        if (seen && seen.kind === 'idea-create') {
          const idea = doc.ideas.find((i) => i.id === seen.id);
          if (idea) return { idea: ideaView(idea), deduplicated: true };
        }
      }
      if (relatedFeedId !== undefined && relatedFeedId !== null) {
        const item = doc.feedItems.find((i) => i.id === relatedFeedId);
        if (!item) notFound('关联动态不存在');
        if (item.linkedIdeaId) {
          const existing = doc.ideas.find((i) => i.id === item.linkedIdeaId);
          if (existing) return { idea: ideaView(existing), deduplicated: true };
        }
      }
      const duplicate = doc.ideas.find((i) => i.status !== 'archived'
        && normalizeKey(i.title) === normalizeKey(cleanTitle)
        && normalizeKey(i.source?.feedItemId ?? '') === normalizeKey(relatedFeedId ?? ''));
      if (duplicate) return { idea: ideaView(duplicate), deduplicated: true };
      const at = iso(now());
      const relatedItem = relatedFeedId ? doc.feedItems.find((i) => i.id === relatedFeedId) : undefined;
      const idea = buildIdea(doc, {
        title: cleanTitle,
        description: cleanDescription,
        source: { kind, ...(relatedFeedId ? { feedItemId: relatedFeedId } : {}) },
        relatedFeedId: relatedFeedId ?? null,
        chatSessionId: chatRef ?? (relatedItem?.chatSessionId ? resolveChatRef(relatedItem.chatSessionId).chatRef : null),
      }, at);
      if (!idea.chatSessionId && resolvedChat.rejectedReason) idea.chatRefRejected = resolvedChat.rejectedReason;
      doc.ideas.unshift(idea);
      if (relatedItem) { relatedItem.linkedIdeaId = idea.id; relatedItem.updatedAt = at; }
      if (requestId) doc.idem[requestId] = { kind: 'idea-create', id: idea.id, at };
      return { idea: ideaView(idea), deduplicated: false };
    });
  }

  async function feedItemToIdea(itemId, { requestId, chatSessionId } = {}) {
    const doc = await store.read();
    const item = doc.feedItems.find((i) => i.id === itemId);
    if (!item) notFound('动态不存在');
    if (item.linkedIdeaId) {
      const existing = doc.ideas.find((i) => i.id === item.linkedIdeaId);
      if (existing) return { idea: ideaView(existing), deduplicated: true };
    }
    return createIdea({
      title: item.title,
      description: item.verification === 'verified' && item.source?.url
        ? ('优先核对原文（仅资料）' + item.source.url + '\n' + item.summary).slice(0, 2000)
        : item.summary,
      source: { kind: 'feed', feedItemId: item.id },
      relatedFeedId: item.id,
      chatSessionId: chatSessionId ?? item.chatSessionId ?? undefined,
      requestId,
    });
  }

  async function listIdeas({ cursor, limit, status } = {}) {
    const doc = await store.read();
    let ideas = doc.ideas;
    if (status !== undefined) {
      if (!IDEA_STATUSES.includes(status)) invalid(`status 必须是 ${IDEA_STATUSES.join('/')}`);
      ideas = ideas.filter((i) => i.status === status);
    }
    const paged = page(ideas, { cursor, limit });
    return { items: paged.items.map(ideaView), nextCursor: paged.nextCursor };
  }

  async function getIdea(id) {
    const doc = await store.read();
    const idea = doc.ideas.find((i) => i.id === id);
    if (!idea) notFound('点子不存在');
    return ideaView(idea);
  }

  async function updateIdea(id, patch = {}) {
    const allowed = ['status', 'description', 'discussed', 'title'];
    for (const key of Object.keys(patch)) if (!allowed.includes(key)) invalid(`不支持更新字段 ${key}`);
    return store.mutate((doc) => {
      const idea = doc.ideas.find((i) => i.id === id);
      if (!idea) notFound('点子不存在');
      if (patch.title !== undefined) idea.title = requireText(patch.title, 'title', 140);
      if (patch.description !== undefined) idea.description = optionalText(patch.description, 'description', 2000);
      if (patch.discussed !== undefined) {
        if (typeof patch.discussed !== 'boolean') invalid('discussed 必须是布尔值');
        idea.discussed = patch.discussed;
      }
      if (patch.status !== undefined) {
        if (patch.status === 'converted') conflict('converted 只能通过转目标/交 Work 达成');
        if (!IDEA_MANUAL_STATUSES.includes(patch.status)) invalid(`status 必须是 ${IDEA_MANUAL_STATUSES.join('/')}`);
        if (idea.status === 'converted') conflict('已转化的点子不能直接改状态');
        idea.status = patch.status;
      }
      idea.updatedAt = iso(now());
      return ideaView(idea);
    });
  }

  function buildGoal(doc, { title, description, category, nextStep, important, source, chatSessionId }, at) {
    doc.counters.goal += 1;
    return {
      id: `goal-${pad(doc.counters.goal)}`,
      title,
      description,
      category: category ?? 'other',
      phase: 'active',
      stage: 'planned',
      nextStep: nextStep ?? '',
      important: important === true,
      requiresOwnerConfirm: important === true,
      source: source ?? { kind: 'manual' },
      chatSessionId: chatSessionId ?? null,
      evidence: [],
      progress: { evidenceCount: 0, lastEvidenceAt: null },
      works: [],
      createdAt: at,
      updatedAt: at,
      completedAt: null,
      completedBy: null,
    };
  }

  async function ideaToGoal(ideaId, { requestId, title, important = false, chatSessionId } = {}) {
    const resolvedChat = resolveChatRef(optionalChatRef(chatSessionId));
    const chatRef = resolvedChat.chatRef;
    return store.mutate((doc) => {
      const idea = doc.ideas.find((i) => i.id === ideaId);
      if (!idea) notFound('点子不存在');
      if (requestId) {
        const seen = doc.idem[requestId];
        if (seen && seen.kind === 'idea-to-goal') {
          const goal = doc.goals.find((g) => g.id === seen.id);
          if (goal) return { goal: goalView(goal), deduplicated: true };
        }
      }
      if (idea.convertedTo?.kind === 'goal') {
        const goal = doc.goals.find((g) => g.id === idea.convertedTo.id);
        if (goal) return { goal: goalView(goal), deduplicated: true };
      }
      if (idea.convertedTo) conflict('该点子已转 Work，不能重复转目标');
      const at = iso(now());
      const relatedItem = idea.relatedFeedId ? doc.feedItems.find((i) => i.id === idea.relatedFeedId) : undefined;
      const goal = buildGoal(doc, {
        title: title !== undefined ? requireText(title, 'title', 140) : idea.title,
        description: idea.description ?? '',
        category: 'other',
        nextStep: '',
        important: important === true,
        source: { kind: 'idea', ideaId: idea.id, ...(idea.relatedFeedId ? { feedItemId: idea.relatedFeedId } : {}) },
        chatSessionId: chatRef ?? (idea.chatSessionId ? resolveChatRef(idea.chatSessionId).chatRef : null) ?? (relatedItem?.chatSessionId ? resolveChatRef(relatedItem.chatSessionId).chatRef : null),
      }, at);
      if (!goal.chatSessionId && resolvedChat.rejectedReason) goal.chatRefRejected = resolvedChat.rejectedReason;
      doc.goals.unshift(goal);
      idea.status = 'converted';
      idea.convertedTo = { kind: 'goal', id: goal.id };
      idea.updatedAt = at;
      if (relatedItem && !relatedItem.linkedGoalIds.includes(goal.id)) { relatedItem.linkedGoalIds.push(goal.id); relatedItem.updatedAt = at; }
      if (requestId) doc.idem[requestId] = { kind: 'idea-to-goal', id: goal.id, at };
      return { goal: goalView(goal), deduplicated: false };
    });
  }

  async function ideaToWork(ideaId, { requestId, chatSessionId } = {}) {
    if (!workAdapter || typeof workAdapter.createWork !== 'function') {
      unsupported('未配置 EC0.13 任务适配，无法交 Work');
    }
    const idea = await getIdea(ideaId);
    return submitWork({ kind: 'idea', refId: idea.id, title: idea.title, description: idea.description, requestId, chatSessionId });
  }

  // ------------------------------------------------------------ goals

  async function createGoal({ title, description, category, nextStep, important, source, chatSessionId, requestId } = {}) {
    const cleanTitle = requireText(title, 'title', 140);
    const cleanDescription = optionalText(description, 'description', 2000);
    const cleanNextStep = optionalText(nextStep, 'nextStep', 500);
    const cleanCategory = optionalText(category, 'category', 40) || 'other';
    const resolvedChat = resolveChatRef(optionalChatRef(chatSessionId));
    const chatRef = resolvedChat.chatRef;
    return store.mutate((doc) => {
      if (requestId) {
        const seen = doc.idem[requestId];
        if (seen && seen.kind === 'goal-create') {
          const goal = doc.goals.find((g) => g.id === seen.id);
          if (goal) return { goal: goalView(goal), deduplicated: true };
        }
      }
      const at = iso(now());
      const goal = buildGoal(doc, {
        title: cleanTitle, description: cleanDescription, category: cleanCategory,
        nextStep: cleanNextStep, important: important === true, source: source ?? { kind: 'manual' },
        chatSessionId: chatRef,
      }, at);
      if (!goal.chatSessionId && resolvedChat.rejectedReason) goal.chatRefRejected = resolvedChat.rejectedReason;
      doc.goals.unshift(goal);
      if (requestId) doc.idem[requestId] = { kind: 'goal-create', id: goal.id, at };
      return { goal: goalView(goal), deduplicated: false };
    });
  }

  async function listGoals({ cursor, limit, phase, status } = {}) {
    const doc = await store.read();
    let goals = doc.goals;
    const want = phase ?? status;
    if (want !== undefined) {
      if (!GOAL_PHASES.includes(want)) invalid(`phase 必须是 ${GOAL_PHASES.join('/')}`);
      goals = goals.filter((g) => g.phase === want);
    }
    const paged = page(goals, { cursor, limit });
    return { items: paged.items.map(goalView), nextCursor: paged.nextCursor };
  }

  async function getGoal(id) {
    const doc = await store.read();
    const goal = doc.goals.find((g) => g.id === id);
    if (!goal) notFound('目标不存在');
    return goalView(goal);
  }

  async function updateGoal(id, patch = {}) {
    const allowed = ['title', 'description', 'category', 'nextStep', 'stage', 'important', 'expectedUpdatedAt'];
    for (const key of Object.keys(patch)) if (!allowed.includes(key)) invalid(`不支持更新字段 ${key}`);
    return store.mutate((doc) => {
      const goal = doc.goals.find((g) => g.id === id);
      if (!goal) notFound('目标不存在');
      if (patch.expectedUpdatedAt !== undefined && patch.expectedUpdatedAt !== goal.updatedAt) {
        conflict('目标已被更新，请先刷新', { expectedUpdatedAt: patch.expectedUpdatedAt, actualUpdatedAt: goal.updatedAt });
      }
      if (patch.title !== undefined) goal.title = requireText(patch.title, 'title', 140);
      if (patch.description !== undefined) goal.description = optionalText(patch.description, 'description', 2000);
      if (patch.category !== undefined) goal.category = optionalText(patch.category, 'category', 40) || 'other';
      if (patch.nextStep !== undefined) goal.nextStep = optionalText(patch.nextStep, 'nextStep', 500);
      if (patch.stage !== undefined) {
        if (!GOAL_STAGES.includes(patch.stage)) invalid(`stage 必须是 ${GOAL_STAGES.join('/')}`);
        goal.stage = patch.stage;
      }
      if (patch.important !== undefined) {
        if (typeof patch.important !== 'boolean') invalid('important 必须是布尔值');
        goal.important = patch.important;
        if (patch.important) goal.requiresOwnerConfirm = true;
      }
      goal.updatedAt = iso(now());
      return goalView(goal);
    });
  }

  function addEvidenceTo(doc, goal, { text, kind = 'owner', source = null, taskId = null }, at) {
    const evidence = {
      id: `ev-${goal.evidence.length + 1}`,
      kind,
      text,
      source,
      taskId,
      at,
    };
    goal.evidence.push(evidence);
    goal.progress = { evidenceCount: goal.evidence.length, lastEvidenceAt: at };
    goal.updatedAt = at;
    return evidence;
  }

  async function addGoalEvidence(id, { text, kind = 'owner', source = null, requestId } = {}) {
    const cleanText = requireText(text, 'text', 1000);
    const allowedKinds = ['owner', 'work', 'research', 'review'];
    if (!allowedKinds.includes(kind)) invalid(`kind 必须是 ${allowedKinds.join('/')}`);
    return store.mutate((doc) => {
      const goal = doc.goals.find((g) => g.id === id);
      if (!goal) notFound('目标不存在');
      if (requestId && doc.idem[requestId]) {
        const seen = doc.idem[requestId];
        if (seen.kind === 'goal-evidence') {
          const stored = goal.evidence.find((e) => e.id === seen.id);
          if (stored) return { goal: goalView(goal), evidence: copy(stored), deduplicated: true };
        }
      }
      const duplicate = goal.evidence.find((e) => e.text === cleanText && e.kind === kind);
      if (duplicate) return { goal: goalView(goal), evidence: copy(duplicate), deduplicated: true };
      const at = iso(now());
      const evidence = addEvidenceTo(doc, goal, { text: cleanText, kind, source }, at);
      if (requestId) doc.idem[requestId] = { kind: 'goal-evidence', id: evidence.id, at };
      return { goal: goalView(goal), evidence: copy(evidence), deduplicated: false };
    });
  }

  async function pauseGoal(id) {
    return store.mutate((doc) => {
      const goal = doc.goals.find((g) => g.id === id);
      if (!goal) notFound('目标不存在');
      if (goal.phase === 'completed') conflict('已完成目标不能暂停');
      if (goal.phase === 'paused') return goalView(goal);
      goal.phase = 'paused';
      clearInactiveReminders(doc);
      goal.updatedAt = iso(now());
      return goalView(goal);
    });
  }

  async function resumeGoal(id) {
    return store.mutate((doc) => {
      const goal = doc.goals.find((g) => g.id === id);
      if (!goal) notFound('目标不存在');
      if (goal.phase === 'completed') conflict('已完成目标不能恢复');
      if (goal.phase === 'active') return goalView(goal);
      goal.phase = 'active';
      goal.updatedAt = iso(now());
      return goalView(goal);
    });
  }

  async function completeGoal(id, { actor = 'owner', note, requestId } = {}) {
    if (!['owner', 'auto'].includes(actor)) invalid('actor 只能是 owner 或 auto');
    const cleanNote = note === undefined ? '' : optionalText(note, 'note', 1000);
    return store.mutate((doc) => {
      const goal = doc.goals.find((g) => g.id === id);
      if (!goal) notFound('目标不存在');
      if (goal.phase === 'completed') return { goal: goalView(goal), deduplicated: true };
      if (actor === 'auto') {
        if (goal.requiresOwnerConfirm) conflict('重要目标需主人确认后才能完成', { code: 'zy/owner-confirm-required' });
        if (goal.evidence.length === 0) conflict('无进展证据，不能自动标记完成', { code: 'zy/evidence-required' });
      }
      const at = iso(now());
      if (cleanNote.length > 0) addEvidenceTo(doc, goal, { text: cleanNote, kind: 'owner' }, at);
      goal.phase = 'completed';
      clearInactiveReminders(doc);
      goal.stage = 'done';
      goal.completedAt = at;
      goal.completedBy = actor;
      goal.updatedAt = at;
      if (requestId) doc.idem[requestId] = { kind: 'goal-complete', id: goal.id, at };
      return { goal: goalView(goal), deduplicated: false };
    });
  }

  // ------------------------------------------------------------ Work integration (EC0.13)

  function workLink(doc, { kind, refId, title, taskId, status, at, workSessionId = null, chatSessionId = null }) {
    doc.counters.work += 1;
    const link = {
      id: `work-${pad(doc.counters.work)}`,
      kind,
      refId,
      title,
      taskId,
      status: status ?? 'submitted',
      workSessionId,
      chatSessionId,
      createdAt: at,
      updatedAt: at,
      outcome: null,
    };
    doc.workLinks.unshift(link);
    return link;
  }

  const inFlightWorkLinks = new Set();

  /** Repair idea/goal/feed projections for a bound work link (idempotent, same taskId). */
  function projectWorkBinding(doc, link, at) {
    if (link.kind === 'idea') {
      const idea = doc.ideas.find((i) => i.id === link.refId);
      if (idea) {
        idea.status = 'converted';
        idea.convertedTo = { kind: 'work', id: link.id, taskId: link.taskId };
        idea.updatedAt = at;
      }
      return;
    }
    const goal = doc.goals.find((g) => g.id === link.refId);
    if (!goal) return;
    if (!goal.works.some((w) => w.taskId === link.taskId)) {
      goal.works.push({ linkId: link.id, taskId: link.taskId, status: link.status, submittedAt: at });
    }
    if (goal.stage === 'planned') goal.stage = 'in_progress';
    if (link.chatSessionId && !goal.chatSessionId) goal.chatSessionId = link.chatSessionId;
    goal.updatedAt = at;
    if (goal.source?.feedItemId) {
      const item = doc.feedItems.find((i) => i.id === goal.source.feedItemId);
      if (item && !item.linkedTaskIds.includes(link.taskId)) {
        item.linkedTaskIds.push(link.taskId);
        if (!item.linkedGoalIds.includes(goal.id)) item.linkedGoalIds.push(goal.id);
        item.updatedAt = at;
      }
    }
  }

  /** Bind a resolved native task to the local link with a unique upsert by native taskId. */
  function bindWorkInDoc(doc, { linkId, kind, refId, submitted, at }) {
    let link = doc.workLinks.find((l) => l.id === linkId);
    if (!link) notFound('本地 Work 关联丢失');
    const duplicate = doc.workLinks.find((l) => l.id !== link.id && l.kind === kind && l.refId === refId && l.taskId === submitted.taskId);
    if (duplicate) {
      doc.workLinks = doc.workLinks.filter((l) => l.id !== link.id);
      link = duplicate;
    }
    link.taskId = submitted.taskId;
    link.workSessionId = submitted.workSessionId ?? link.workSessionId ?? null;
    link.status = submitted.status === 'submit_failed' ? 'unconfirmed' : (submitted.status ?? 'submitted');
    link.updatedAt = at;
    link.submittedAt = link.submittedAt ?? at;
    link.boundAt = link.boundAt ?? at;
    link.error = submitted.status === 'submit_failed' ? 'native prompt submit_failed' : null;
    projectWorkBinding(doc, link, at);
    return { work: copy(link), deduplicated: false };
  }

  /** Query ONLY the native muse index for a link whose remote acceptance is unknown. */
  async function probeExistingLink(link) {
    if (!workAdapter || typeof workAdapter.findWorkByRequest !== 'function') return { status: 'error', error: 'adapter-no-probe' };
    try {
      const found = await workAdapter.findWorkByRequest({
        kind: link.kind, refId: link.refId, chatSessionId: link.chatSessionId ?? null, nativeRequestId: link.nativeRequestId,
      });
      if (!found) return { status: 'absent' };
      if (typeof found.taskId !== 'string' || found.taskId.length === 0) return { status: 'error', error: 'invalid-task-row' };
      const bound = await store.mutate((doc) => bindWorkInDoc(doc, { linkId: link.id, kind: link.kind, refId: link.refId, submitted: found, at: iso(now()) }));
      return { status: 'bound', ...bound };
    } catch (error) {
      return { status: 'error', error: String(error?.message ?? error).slice(0, 160) };
    }
  }

  /** Re-validate a persisted growth snapshot against current schedule/model availability. */
  async function validateGrowthSnapshotForDispatch(link) {
    if (!link?.growthSnapshot) return;
    const doc = await store.read();
    const policy = growthSnapshotPolicy(link.growthSnapshot, doc.schedule);
    if (!policy.ok) {
      fail('zy/work-model-revoked', 409, `后台模型快照已失效（${policy.reason}）：模型选择或授权已变更/撤销，未发起 Work 模型请求`, { reason: policy.reason, selection: link.growthSnapshot.selection });
    }
    if (modelInspector && typeof modelInspector.inspect === 'function') {
      const st = await modelInspector.inspect(link.growthSnapshot.selection);
      if (st?.available !== true) {
        fail('zy/work-model-unavailable', 409, `后台模型不可用：${st?.reason ?? 'unavailable'}（未发起 Work 模型请求）`, { selection: link.growthSnapshot.selection, reason: st?.reason ?? null });
      }
    }
  }

  async function submitWork({ kind, refId, title, description, requestId, chatSessionId, retry = false }) {
    if (!workAdapter || typeof workAdapter.createWork !== 'function') unsupported('未配置 EC0.13 任务适配，无法交 Work');
    const rawChat = optionalChatRef(chatSessionId);
    const explicitResolved = resolveChatRef(rawChat);
    const idemKeyName = `${kind}-to-work:${refId}`;
    // ---- Atomic preflight: one placeholder per source with a stable native request key.
    const pre = await store.mutate((doc) => {
      if (requestId && doc.idem[requestId]?.kind === idemKeyName) {
        const seen = doc.idem[requestId];
        const link = doc.workLinks.find((l) => l.id === seen.id);
        if (link && link.status !== 'failed-retriable' && link.taskId) return { kind: 'existing', link: copy(link), deduplicated: true };
      }
      const entity = kind === 'idea' ? doc.ideas.find((i) => i.id === refId) : doc.goals.find((g) => g.id === refId);
      if (!entity) notFound(kind === 'idea' ? '点子不存在' : '目标不存在');
      let chatRef = explicitResolved.chatRef;
      let rejectedReason = explicitResolved.rejectedReason;
      if (!chatRef && !rawChat) {
        const inherited = resolveChatRef(entity.chatSessionId ?? null);
        if (inherited.chatRef) chatRef = inherited.chatRef;
        else if (inherited.rejectedReason) rejectedReason = inherited.rejectedReason;
      }
      const existing = doc.workLinks.find((l) => l.kind === kind && l.refId === refId && !['failed', 'cancelled'].includes(l.status));
      if (existing) {
        if (existing.taskId) return { kind: 'existing', link: copy(existing), deduplicated: true };
        if (existing.status === 'failed-retriable') {
          if (existing.growthSnapshot) {
            const policy = growthSnapshotPolicy(existing.growthSnapshot, doc.schedule);
            if (!policy.ok) fail('zy/work-model-revoked', 409, `后台模型快照已失效（${policy.reason}），未发起 Work 模型请求`, { reason: policy.reason });
          }
          existing.status = 'submitting';
          existing.error = null;
          existing.updatedAt = iso(now());
          return {
            kind: 'dispatch', link: copy(existing),
            description: description ?? entity.description ?? '', title: title ?? entity.title,
          };
        }
        if (existing.status === 'unconfirmed' && retry === true) {
          if (existing.growthSnapshot) {
            const policy = growthSnapshotPolicy(existing.growthSnapshot, doc.schedule);
            if (!policy.ok) fail('zy/work-model-revoked', 409, `后台模型快照已失效（${policy.reason}），未发起 Work 模型请求`, { reason: policy.reason });
          }
          // Legitimate explicit retry after the caller confirmed "not accepted": same link + same
          // stable native request key; the native route remains idempotent for that key.
          existing.status = 'submitting';
          existing.error = null;
          existing.updatedAt = iso(now());
          return {
            kind: 'dispatch', link: copy(existing),
            description: description ?? entity.description ?? '', title: title ?? entity.title,
          };
        }
        // submitting / unconfirmed without explicit retry: probe the native index before deciding.
        return { kind: 'probe', link: copy(existing), deduplicated: true };
      }
      const at = iso(now());
      doc.counters.work += 1;
      const nativeRequestId = nativeWorkRequestId({ kind, refId, chatSessionId: chatRef });
      // Growth-originated goal (source feed item produced by a growth run) carries the approved
      // growth model/budget snapshot down to the native Work task (per-task config, no silent
      // switch, no host-default fallback). Non-growth goals keep the legacy path untouched.
      let growthSnapshot = null;
      if (kind === 'goal' && entity.source?.feedItemId) {
        const item = doc.feedItems.find((i) => i.id === entity.source.feedItemId);
        const srcRun = item?.runId ? doc.runs.find((r) => r.id === (item.lastRunId??item.runId)) : null;
        const gm = srcRun?.growthModel;
        if (gm && gm.configured === true && gm.legacyInspector !== true && gm.selection) {
          growthSnapshot = buildGrowthWorkSnapshot({
            owner: doc.owner, runId: srcRun.id, nativeRequestId, selection: gm.selection, costClass: gm.costClass, issuedAt: at,
          });
          if (!growthSnapshot) fail('zy/work-model-unavailable', 409, '成长模型快照无效，无法委派（未发起模型请求）');
          const policy = growthSnapshotPolicy(growthSnapshot, doc.schedule);
          if (!policy.ok) {
            fail('zy/work-model-revoked', 409, `后台模型选择或授权已变更/撤销（${policy.reason}），未发起 Work 模型请求`, { reason: policy.reason, selection: growthSnapshot.selection });
          }
        }
      }
      const link = {
        id: `work-${pad(doc.counters.work)}`, kind, refId, title: title ?? entity.title,
        taskId: null, status: 'submitting', nativeRequestId, workSessionId: null,
        chatSessionId: chatRef, ...(rejectedReason ? { chatRefRejected: rejectedReason } : {}),
        ...(growthSnapshot ? { growthSnapshot } : {}),
        createdAt: at, updatedAt: at, submittedAt: null, boundAt: null, outcome: null,
      };
      doc.workLinks.unshift(link);
      if (requestId) doc.idem[requestId] = { kind: idemKeyName, id: link.id, at };
      return {
        kind: 'dispatch', link: copy(link),
        description: description ?? entity.description ?? '', title: title ?? entity.title,
      };
    });
    if (pre.kind === 'existing') return { work: pre.link, deduplicated: true };
    if (pre.kind === 'probe') {
      const link = pre.link;
      const probe = await probeExistingLink(link);
      if (probe.status === 'bound') return { work: probe.work, deduplicated: true, rescued: true };
      if (probe.status === 'error') return { work: link, deduplicated: true, pending: link.status !== 'unconfirmed', probeError: probe.error };
      // Confirmed absent in the native index: never blind re-dispatch. Explicit retry on an
      // unconfirmed link is handled by the caller passing retry=true; submitting stays pending.
      return { work: link, deduplicated: true, pending: true, probe: { at: iso(now()), result: 'not-found' } };
    }

    const linkId = pre.link.id;
    const nativeRequestId = pre.link.nativeRequestId;
    const chatRef = pre.link.chatSessionId;
    inFlightWorkLinks.add(linkId);
    let submitted = null;
    let dispatchError = null;
    try {
      await validateGrowthSnapshotForDispatch(pre.link);
      submitted = await workAdapter.createWork({
        kind, refId, title: pre.title, description: pre.description,
        ...(chatRef ? { chatSessionId: chatRef } : {}), nativeRequestId,
        ...(pre.link.growthSnapshot ? { growthSnapshot: pre.link.growthSnapshot } : {}),
      });
      if (!submitted || typeof submitted.taskId !== 'string' || submitted.taskId.length === 0) {
        dispatchError = Object.assign(new Error('EC0.13 任务适配未返回有效 taskId'), { code: 'zy/work-unavailable' });
        submitted = null;
      }
    } catch (error) {
      dispatchError = error;
      submitted = null;
    }
    if (dispatchError && ['zy/work-model-unavailable', 'zy/work-model-revoked'].includes(dispatchError.code)) {
      // Model/authorization rejected before any model request: explicit reason, no rescue/retry loop.
      await store.mutate((doc) => {
        const l = doc.workLinks.find((x) => x.id === linkId);
        if (l && l.status === 'submitting' && !l.taskId) {
          l.status = 'failed-retriable';
          l.error = String(dispatchError.message).slice(0, 240);
          l.updatedAt = iso(now());
        }
      });
      inFlightWorkLinks.delete(linkId);
      fail(dispatchError.code, dispatchError.status ?? 409, dispatchError.message, dispatchError.details);
    }
    if (!submitted) {
      // Rescue: query the existing native index before any retry decision; never blind re-dispatch.
      let rescued = null;
      try {
        rescued = typeof workAdapter.findWorkByRequest === 'function'
          ? await workAdapter.findWorkByRequest({ kind, refId, chatSessionId: chatRef, nativeRequestId }) : null;
      } catch { rescued = null; }
      if (rescued && typeof rescued.taskId === 'string' && rescued.taskId.length > 0) {
        submitted = { ...rescued, status: rescued.status ?? 'submitted' };
      } else {
        const unconfirmed = dispatchError?.code === 'zy/work-unconfirmed';
        const failStatus = unconfirmed ? 'unconfirmed' : 'failed-retriable';
        const failed = await store.mutate((doc) => {
          const l = doc.workLinks.find((x) => x.id === linkId);
          if (l && l.status === 'submitting') {
            l.status = failStatus;
            l.error = String(dispatchError?.message ?? dispatchError).slice(0, 240);
            l.updatedAt = iso(now());
          }
          return l ? copy(l) : null;
        });
        inFlightWorkLinks.delete(linkId);
        if (unconfirmed) {
          // Explicit unconfirmed state persisted on the link; never auto-redispatched. Callers may
          // reconcile (probe native index) or pass retry=true only after confirming not accepted.
          fail('zy/work-unconfirmed', 502, `EC0.13 任务委派结果未确认：${String(dispatchError?.message ?? dispatchError).slice(0, 200)}`, { linkId, status: failed?.status ?? 'unconfirmed' });
        }
        fail('zy/work-unavailable', 502, `EC0.13 任务委派失败：${String(dispatchError?.message ?? dispatchError).slice(0, 200)}`);
      }
    }
    // ---- Bind atomically with a unique upsert by native taskId.
    const bound = await store.mutate((doc) => bindWorkInDoc(doc, { linkId, kind, refId, submitted, at: iso(now()) }));
    inFlightWorkLinks.delete(linkId);
    return bound;
  }

  /**
   * Restart/state-recovery reconciliation for WorkLinks stuck between "submitting/unconfirmed"
   * and "bound": query the native muse index by owner+stable nativeRequestId; bind atomically to
   * the same taskId and repair projections when present; otherwise keep an explicit
   * pending/unconfirmed state with probe metadata (never blind re-dispatch, never a new task DB).
   */
  async function reconcileWorkLinks() {
    if (!workAdapter || typeof workAdapter.findWorkByRequest !== 'function') return { checked: 0, bound: 0, pending: 0, errors: 0 };
    const doc = await store.read();
    const targets = doc.workLinks.filter((l) => !l.taskId && ['submitting', 'unconfirmed'].includes(l.status) && !inFlightWorkLinks.has(l.id));
    const summary = { checked: targets.length, bound: 0, pending: 0, errors: 0, items: [] };
    for (const link of targets) {
      const probe = await probeExistingLink(link);
      if (probe.status === 'bound') {
        summary.bound += 1;
        summary.items.push({ id: link.id, result: 'bound', taskId: probe.work?.taskId ?? null });
        continue;
      }
      summary.pending += 1;
      if (probe.status === 'error') summary.errors += 1;
      const at = iso(now());
      const updated = await store.mutate((d) => {
        const l = d.workLinks.find((x) => x.id === link.id);
        if (!l || l.taskId) return l ? copy(l) : null;
        if (l.status === 'submitting') l.status = 'unconfirmed';
        l.probe = { at, result: probe.status === 'error' ? 'probe-error' : 'not-found', ...(probe.error ? { error: probe.error } : {}) };
        l.updatedAt = at;
        return copy(l);
      });
      summary.items.push({ id: link.id, result: probe.status === 'error' ? 'probe-error' : 'pending', status: updated?.status ?? link.status });
    }
    return summary;
  }

  async function goalToWork(goalId, { requestId, chatSessionId, retry = false } = {}) {
    const goal = await getGoal(goalId);
    return submitWork({ kind: 'goal', refId: goal.id, title: goal.title, description: goal.description, requestId, chatSessionId, retry });
  }

  /**
   * Record the outcome of a linked Work task, then feed it back into the goal and the
   * original feed item (复核 → 目标进展/动态反馈).
   */
  async function recordWorkOutcome({ goalId, taskId, outcome, requestId } = {}) {
    if (typeof taskId !== 'string' || taskId.length === 0) invalid('taskId 不能为空');
    if (!outcome || typeof outcome !== 'object' || !['completed', 'failed', 'running', 'cancelled'].includes(outcome.status)) {
      invalid('outcome.status 必须是 completed/failed/running/cancelled');
    }
    const summary = optionalText(outcome.summary, 'outcome.summary', 1000);
    return store.mutate((doc) => {
      const goal = doc.goals.find((g) => g.id === goalId);
      if (!goal) notFound('目标不存在');
      const link = doc.workLinks.find((l) => l.taskId === taskId && l.refId === goalId);
      if (!link) notFound('该目标没有关联这个 Work 任务');
      if (requestId && doc.idem[requestId]) {
        const seen = doc.idem[requestId];
        if (seen.kind === 'work-outcome' && seen.id === taskId) {
          return { goal: goalView(goal), work: copy(link), deduplicated: true };
        }
      }
      const at = iso(now());
      const already = link.outcome && link.outcome.status === outcome.status && link.outcome.summary === summary;
      link.status = outcome.status;
      link.updatedAt = at;
      if (!already) {
        link.outcome = { status: outcome.status, summary, at };
        const entry = goal.works.find((w) => w.taskId === taskId);
        if (entry) { entry.status = outcome.status; entry.updatedAt = at; }
        const existingOutcome = goal.evidence.find((e) => e.taskId === taskId && e.kind === (outcome.status === 'completed' ? 'work' : 'review') && e.text === (summary || `Work ${outcome.status}`));
        if (!existingOutcome) {
          addEvidenceTo(doc, goal, {
            text: summary || `Work ${outcome.status}`,
            kind: outcome.status === 'completed' ? 'work' : 'review',
            source: { kind: 'work', taskId },
            taskId,
          }, at);
        }
        if (outcome.status === 'completed') {
          if (goal.stage !== 'done') goal.stage = 'review';
          if (outcome.nextStep !== undefined) goal.nextStep = optionalText(outcome.nextStep, 'outcome.nextStep', 500);
        } else if (outcome.status === 'failed' && goal.phase === 'active') {
          goal.stage = 'blocked';
        }
        if (goal.source?.feedItemId) {
          const item = doc.feedItems.find((i) => i.id === goal.source.feedItemId);
          if (item) {
            if (!item.linkedTaskIds.includes(taskId)) item.linkedTaskIds.push(taskId);
            item.updates.unshift({
              at,
              kind: 'work-outcome',
              taskId,
              text: outcome.status === 'completed' ? `Work 已完成：${summary || '已交付'}` : `Work 状态：${outcome.status}${summary ? `：${summary}` : ''}`,
            });
            item.updates = item.updates.slice(0, 20);
            // A completed verification Work may correct the original post: mark it, rewrite
            // the summary prominently, keep the old text in revisions and retain sources.
            if(['completed','failed','cancelled'].includes(outcome.status)){
              delete item.pendingNotification;
              item.unreadUpdate=true;
              item.status.read=false;
              item.eventKey??=item.dedupeKey;
              item.eventVersion=(item.eventVersion??1)+1;
              item.lastMeaningfulChange=at;
            }
            if (outcome.status === 'completed' && /(?:^|[\s】])(?:更正|纠错|correction)[:：]/i.test(summary??'') && !item.correctedAt) {
              const correctedSummary = `【已更正·${dateOnly(Date.parse(at))} 复核 Work ${taskId}】以复核结论为准：${summary}`.slice(0, 600);
              item.revisions.push({
                at,
                kind: 'work-correction',
                taskId,
                previous: { title: item.title, summary: item.summary, verification: item.verification, eventAt: item.eventAt ?? item.publishedAt ?? null },
                note: 'Work 复核发现原摘要/时间有误，已更正；原内容保留于本修订记录与 updates。',
              });
              const baseTitle = item.title.replace(/^【背景·[^】]+】/, '');
              item.title = `【已更正】${baseTitle}`.slice(0, 140);
              item.summary = correctedSummary;
              item.verification = 'corrected';
              item.verificationNote = 'Work 复核后已更正，详见 summary 与 revisions';
              item.correctedAt = at;
              item.correctionTaskId = taskId;
              item.status.read = false;
            }
            item.updatedAt = at;
          }
        }
        goal.updatedAt = at;
      } else {
        // Idempotent projection repair (e.g. restart reconciliation bound a task whose outcome was
        // already recorded): ensure goal work entry / stage / feed linkage are consistent without
        // duplicating evidence or revisions.
        const entry = goal.works.find((w) => w.taskId === taskId);
        if (!entry) goal.works.push({ linkId: link.id, taskId, status: outcome.status, submittedAt: at });
        else if (entry.status !== outcome.status) { entry.status = outcome.status; entry.updatedAt = at; }
        if (outcome.status === 'completed' && goal.stage !== 'done' && goal.stage !== 'review') goal.stage = 'review';
        if (goal.source?.feedItemId) {
          const item = doc.feedItems.find((i) => i.id === goal.source.feedItemId);
          if (item && !item.linkedTaskIds.includes(taskId)) { item.linkedTaskIds.push(taskId); item.updatedAt = at; }
        }
        goal.updatedAt = at;
      }
      if (requestId) doc.idem[requestId] = { kind: 'work-outcome', id: taskId, at };
      return { goal: goalView(goal), work: copy(link), deduplicated: Boolean(already) };
    });
  }

  async function listWorkLinks({ goalId, ideaId, cursor, limit } = {}) {
    const doc = await store.read();
    let links = doc.workLinks;
    if (goalId !== undefined) links = links.filter((l) => l.kind === 'goal' && l.refId === goalId);
    if (ideaId !== undefined) links = links.filter((l) => l.kind === 'idea' && l.refId === ideaId);
    const paged = page(links, { cursor, limit });
    return { items: paged.items.map(copy), nextCursor: paged.nextCursor };
  }

  /**
   * Poll the real Work task through the adapter and, once it reaches a terminal state,
   * record the outcome (evidence + feed update) through recordWorkOutcome.
   */
  async function syncWorkOutcome({ goalId, taskId, requestId } = {}) {
    if (!workAdapter || typeof workAdapter.getWork !== 'function') {
      unsupported('未配置 EC0.13 任务状态读取适配，无法复核 Work 结果');
    }
    const goal = await getGoal(goalId);
    if (!goal.works.some((w) => w.taskId === taskId)) notFound('该目标没有关联这个 Work 任务');
    const info = await workAdapter.getWork(taskId);
    if (info.status === 'running') {
      return { goal, work: copy(info), pending: true, deduplicated: false };
    }
    const outcome = {
      status: info.status,
      ...(typeof info.summary === 'string' && info.summary.trim().length > 0 ? { summary: info.summary.trim().slice(0, 900) } : {}),
    };
    const recorded = await recordWorkOutcome({ goalId, taskId, outcome, requestId });
    return { goal: recorded.goal, work: { ...copy(info), outcome: recorded.work.outcome }, deduplicated: recorded.deduplicated, pending: false };
  }

  /**
   * Automatic idempotent writeback triggered when a tracked Work session ends its turn
   * (session/event turn/end). No timer and no second poller: it reuses the same
   * syncWorkOutcome path and dedupes on `auto-sync:<taskId>`.
   */
  async function autoSyncForSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return { checked: 0, updated: 0 };
    if (!workAdapter || typeof workAdapter.getWork !== 'function') return { checked: 0, updated: 0, unsupported: true };
    const doc = await store.read();
    const links = doc.workLinks.filter((l) => l.kind === 'goal' && l.workSessionId === sessionId && !['completed', 'failed', 'cancelled'].includes(l.status));
    let updated = 0;
    let pending = 0;
    for (const link of links) {
      try {
        const out = await syncWorkOutcome({ goalId: link.refId, taskId: link.taskId, requestId: `auto-sync:${link.taskId}` });
        if (out.pending !== true) updated += 1;
        else pending += 1;
      } catch { pending += 1; /* stay pending; next event/GET/recovery retries idempotently */ }
    }
    return { checked: links.length, updated, pending };
  }

  /** Minimal reliable recovery after a restart: poll pending goal Work links once. */
  async function recoverPendingWork() {
    if (!workAdapter || typeof workAdapter.getWork !== 'function') return { checked: 0, updated: 0 };
    // First reconcile unbound submitting/unconfirmed links against the native index (same taskId).
    let reconciled = null;
    try { reconciled = await reconcileWorkLinks(); } catch { reconciled = null; }
    const doc = await store.read();
    const links = doc.workLinks.filter((l) => l.kind === 'goal' && ['submitted', 'running'].includes(l.status));
    let updated = 0;
    for (const link of links) {
      try {
        const out = await syncWorkOutcome({ goalId: link.refId, taskId: link.taskId, requestId: `recover:${link.taskId}` });
        if (out.pending !== true) updated += 1;
      } catch { /* retry later via GET/work-sync or next turn/end */ }
    }
    return { checked: links.length, updated, reconciled };
  }

  // ------------------------------------------------------------ schedule

  async function growthModelStatus(selection) {
    if (modelInspector && typeof modelInspector.inspect === 'function') {
      try { return await modelInspector.inspect(selection ?? null); }
      catch (error) { return { configured: selection != null, selection: selection ?? null, available: false, costClass: 'unknown', costSource: 'inspector-error', reason: String(error?.message ?? error), checkedAt: iso(now()) }; }
    }
    if (typeof modelInspector === 'function') {
      try { return await modelInspector(selection ?? null); }
      catch (error) { return { configured: selection != null, selection: selection ?? null, available: false, costClass: 'unknown', costSource: 'inspector-error', reason: String(error?.message ?? error) }; }
    }
    return { configured: selection != null, selection: selection ?? null, available: true, costClass: 'free', costSource: 'unit-no-inspector', reason: null, checkedAt: iso(now()) };
  }

  async function getSchedule() {
    const doc = await store.read();
    const view = withInstruction(scheduleView(doc.schedule, now()), doc.feedInstruction);
    view.growthModelSelection = doc.schedule.growthModelSelection ?? null;
    view.growthModelStatus = await growthModelStatus(view.growthModelSelection);
    return view;
  }

  async function updateSchedule(patch = {}) {
    const allowed = ['mode', 'timeWindow', 'budget', 'custom', 'approvals', 'growthModelSelection'];
    for (const key of Object.keys(patch)) if (!allowed.includes(key)) invalid(`不支持字段 ${key}`);
    const updatedView = await store.mutate((doc) => {
      const s = doc.schedule;
      if (patch.growthModelSelection !== undefined) {
        let normalized;
        try { normalized = normalizeGrowthSelection(patch.growthModelSelection); }
        catch (error) { invalid(error?.message ?? 'growthModelSelection 非法'); }
        if(JSON.stringify(s.growthModelSelection??null)!==JSON.stringify(normalized)){
          s.approvals={...s.approvals,paidModel:false,unknownCost:false};
        }
        s.growthModelSelection = normalized;
      }
      if (patch.mode !== undefined) {
        if (!SCHEDULE_MODES.includes(patch.mode)) invalid(`mode 必须是 ${SCHEDULE_MODES.join('/')}`);
        if (s.emergencyStopped && patch.mode !== 'off') conflict('紧急停止中，请先恢复后再修改调度模式');
        s.mode = patch.mode;
      }
      if (patch.timeWindow !== undefined) {
        const { startHour, endHour } = patch.timeWindow ?? {};
        if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) invalid('timeWindow.startHour 必须是 0..23');
        if (!Number.isInteger(endHour) || endHour < 1 || endHour > 24) invalid('timeWindow.endHour 必须是 1..24');
        if (startHour >= endHour) invalid('timeWindow.startHour 必须小于 endHour');
        s.timeWindow = { startHour, endHour };
      }
      if (patch.budget !== undefined) {
        const { maxRunsPerDay, maxItemsPerRun, maxModelUnitsPerDay } = patch.budget ?? {};
        if (maxRunsPerDay !== undefined && (!Number.isInteger(maxRunsPerDay) || maxRunsPerDay < 1 || maxRunsPerDay > 96)) invalid('budget.maxRunsPerDay 必须是 1..96');
        if (maxItemsPerRun !== undefined && (!Number.isInteger(maxItemsPerRun) || maxItemsPerRun < 1 || maxItemsPerRun > 20)) invalid('budget.maxItemsPerRun 必须是 1..20');
        if (maxModelUnitsPerDay !== undefined && (!Number.isInteger(maxModelUnitsPerDay) || maxModelUnitsPerDay < 0)) invalid('budget.maxModelUnitsPerDay 必须是非负整数');
        for (const key of ['maxReads','maxQueries']) {
          const n = patch.budget?.[key];
          if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 6)) invalid('budget.'+key+' 必须是 1..6');
        }
        const reminders = patch.budget?.maxRemindersPerDay;
        if (reminders !== undefined && (!Number.isInteger(reminders) || reminders < 0 || reminders > 24)) {
          invalid('budget.maxRemindersPerDay 必须是 0..24');
        }
        if (reminders === 0) {
          for (const item of doc.feedItems) delete item.pendingNotification;
        }
        s.budget = {
          maxRemindersPerDay: reminders ?? s.budget.maxRemindersPerDay,
          maxReads: patch.budget?.maxReads ?? s.budget.maxReads ?? 3,
          maxQueries: patch.budget?.maxQueries ?? s.budget.maxQueries ?? 5,
          maxRunsPerDay: maxRunsPerDay ?? s.budget.maxRunsPerDay,
          maxItemsPerRun: maxItemsPerRun ?? s.budget.maxItemsPerRun,
          maxModelUnitsPerDay: maxModelUnitsPerDay ?? s.budget.maxModelUnitsPerDay,
        };
      }
      if (patch.custom !== undefined) {
        const { intervalMinutes, maxRunsPerDay, maxItemsPerRun } = patch.custom ?? {};
        if (intervalMinutes !== undefined && (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440)) invalid('custom.intervalMinutes 必须是 5..1440');
        if (maxRunsPerDay !== undefined && (!Number.isInteger(maxRunsPerDay) || maxRunsPerDay < 1 || maxRunsPerDay > 96)) invalid('custom.maxRunsPerDay 必须是 1..96');
        if (maxItemsPerRun !== undefined && (!Number.isInteger(maxItemsPerRun) || maxItemsPerRun < 1 || maxItemsPerRun > 20)) invalid('custom.maxItemsPerRun 必须是 1..20');
        s.custom = {
          intervalMinutes: intervalMinutes ?? s.custom.intervalMinutes,
          maxRunsPerDay: maxRunsPerDay ?? s.custom.maxRunsPerDay,
          maxItemsPerRun: maxItemsPerRun ?? s.custom.maxItemsPerRun,
        };
      }
      if (patch.approvals !== undefined) {
        const next = { ...s.approvals };
        for (const key of ['paidModel', 'unknownCost', 'externalSideEffects', 'unattendedRun', 'majorUpdates']) {
          if (patch.approvals[key] !== undefined) {
            if (typeof patch.approvals[key] !== 'boolean') invalid(`approvals.${key} 必须是布尔值`);
            next[key] = patch.approvals[key];
          }
        }
        if (next.externalSideEffects && !next.unattendedRun) invalid('启用外部副作用需同时声明 unattendedRun 授权');
        if (!next.majorUpdates) {
          for (const item of doc.feedItems) delete item.pendingNotification;
        }
        s.approvals = next;
      }
      const nowMs = now();
      const eff = effectiveSchedule(s);
      if (s.mode === 'off') {
        s.enabled = false;
        s.nextRunAt = null;
      } else {
        s.enabled = true;
        s.nextRunAt = computeNextRun(s, nowMs);
      }
      const view = withInstruction(scheduleView(s, nowMs), doc.feedInstruction);
      view.effective = eff;
      view.growthModelSelection = s.growthModelSelection ?? null;
      return view;
    });
    updatedView.growthModelStatus = await growthModelStatus(updatedView.growthModelSelection);
    return updatedView;
  }

  async function emergencyStop(reason = '') {
    const reasonText = optionalText(reason, 'reason', 200) || null;
    const view = await store.mutate((doc) => {
      const s = doc.schedule;
      s.emergencyStopped = true;
      for (const item of doc.feedItems) delete item.pendingNotification;
      s.enabled = false;
      s.stopReason = reasonText;
      s.nextRunAt = null;
      if (doc.activeRun) {
        doc.activeRun.cancelRequested = true;
        const run = doc.runs.find((r) => r.id === doc.activeRun.runId);
        if (run && run.status === 'running') run.cancelRequested = true;
      }
      return withInstruction(scheduleView(s, now()), doc.feedInstruction);
    });
    if (flight) {
      flight.cancelRequested = true;
      try { flight.controller?.abort(new Error('emergency-stop')); } catch { /* ignore */ }
    }
    view.growthModelSelection = view.growthModelSelection ?? null;
    view.growthModelStatus = await growthModelStatus(view.growthModelSelection);
    return view;
  }

  async function clearEmergencyStop() {
    const view = await store.mutate((doc) => {
      const s = doc.schedule;
      if (!s.emergencyStopped) return withInstruction(scheduleView(s, now()), doc.feedInstruction);
      s.emergencyStopped = false;
      s.stopReason = null;
      if (s.mode !== 'off') {
        s.enabled = true;
        s.nextRunAt = computeNextRun(s, now());
      }
      return withInstruction(scheduleView(s, now()), doc.feedInstruction);
    });
    view.growthModelSelection = view.growthModelSelection ?? null;
    view.growthModelStatus = await growthModelStatus(view.growthModelSelection);
    return view;
  }

  async function reconcileRuns() {
    return store.mutate((doc) => {
      // Delayed startup recovery can overlap a newly admitted manual run.
      // Admission already reconciles prior orphans before reserving its units.
      if (flight) return { reconciled: false };
      const changed = reconcileRunsInDoc(doc, now());
      return { reconciled: changed };
    });
  }

  async function listRuns({ cursor, limit } = {}) {
    const doc = await store.read();
    const paged = page(doc.runs, { cursor, limit });
    return { items: paged.items.map(copy), nextCursor: paged.nextCursor };
  }

  /**
   * One scheduler tick. Durable `nextRunAt` decides whether a run is due; single flight is
   * enforced by explore(); restart never replays missed runs in bulk and orphaned running
   * runs are reconciled conservatively instead of re-executing paid calls.
   */
  async function tick({ nowMs = now() } = {}) {
    if (flight) {
      const docNow = await store.read();
      return { ran: false, reason: 'in-flight', runId: flight.runId ?? null, schedule: withInstruction(scheduleView(docNow.schedule, nowMs), docNow.feedInstruction) };
    }
    const doc = await store.read();
    const s = doc.schedule;
    if (s.emergencyStopped) return { ran: false, reason: 'emergency-stopped', schedule: withInstruction(scheduleView(s, nowMs), doc.feedInstruction) };
    if (s.mode === 'off' || !s.enabled) return { ran: false, reason: 'disabled', schedule: withInstruction(scheduleView(s, nowMs), doc.feedInstruction) };
    if (!generator) return { ran: false, reason: 'unsupported', schedule: withInstruction(scheduleView(s, nowMs), doc.feedInstruction) };
    if (!s.nextRunAt) {
      const updated = await store.mutate((d) => {
        d.schedule.nextRunAt = computeNextRun(d.schedule, nowMs);
        return withInstruction(scheduleView(d.schedule, nowMs), d.feedInstruction);
      });
      return { ran: false, reason: 'scheduled', schedule: updated };
    }
    const due = Date.parse(s.nextRunAt);
    if (nowMs < due) return { ran: false, reason: 'not-due', nextRunAt: s.nextRunAt, schedule: withInstruction(scheduleView(s, nowMs), doc.feedInstruction) };
    const eff = effectiveSchedule(s);
    if (!inWindow(nowMs, s.timeWindow)) {
      const updated = await store.mutate((d) => {
        d.schedule.nextRunAt = iso(windowStartAfter(nowMs, d.schedule.timeWindow));
        return withInstruction(scheduleView(d.schedule, nowMs), d.feedInstruction);
      });
      return { ran: false, reason: 'outside-window', schedule: updated };
    }
    const today = localParts(nowMs).date;
    const runsToday = normalizeLedger(s.runsToday, today);
    if (runsToday.count >= Math.min(eff.maxRunsPerDay, s.budget.maxRunsPerDay)) {
      const updated = await store.mutate((d) => {
        d.schedule.nextRunAt = iso(windowStartAfter(nowMs + 24 * 3600e3, d.schedule.timeWindow));
        return withInstruction(scheduleView(d.schedule, nowMs), d.feedInstruction);
      });
      return { ran: false, reason: 'daily-budget', schedule: updated };
    }
    if (typeof isForegroundBusy === 'function' && isForegroundBusy() === true) {
      const updated = await store.mutate((d) => {
        d.schedule.nextRunAt = iso(nowMs + 5 * 60e3);
        return withInstruction(scheduleView(d.schedule, nowMs), d.feedInstruction);
      });
      return { ran: false, reason: 'foreground-busy', schedule: updated };
    }
    // Authorization / model quota / emergency stop are re-validated atomically inside explore()'s preflight.
    const explored = await explore({ trigger: 'schedule' });
    if (explored.running) {
      const docNow = await store.read();
      return { ran: false, reason: 'in-flight', runId: explored.runId ?? null, schedule: withInstruction(scheduleView(docNow.schedule, nowMs), docNow.feedInstruction) };
    }
    const schedule = await getSchedule();
    const okRun = explored.run?.result === 'ok' && explored.run?.status === 'done';
    return {
      ran: okRun,
      reason: okRun ? null : (explored.skipped ?? explored.run?.reason ?? 'no-items'),
      run: explored.run,
      items: explored.items ?? [],
      schedule,
    };
  }

  async function listSources({ status, cursor, limit } = {}) {
    const doc = await store.read();
    let list = doc.sources;
    if (status !== undefined) {
      if (!['active', 'paused', 'retired'].includes(status)) invalid('status 必须是 active/paused/retired');
      list = list.filter((s) => s.status === status);
    }
    const paged = page(list, { cursor, limit });
    return { items: paged.items.map(sourceView), nextCursor: paged.nextCursor };
  }

  async function updateSource(id, { action, note, title, kind } = {}) {
    return store.mutate((doc) => {
      const src = doc.sources.find((s) => s.id === id);
      if (!src) notFound('信息源不存在');
      const at = iso(now());
      if (action !== undefined) {
        if (!['pause', 'resume', 'retire'].includes(action)) invalid('action 必须是 pause/resume/retire');
        if (action === 'pause' && src.status !== 'retired') { src.status = 'paused'; src.note = optionalText(note, 'note', 150) || '主人/接口暂停'; }
        if (action === 'resume' && src.status !== 'retired') { src.status = 'active'; src.consecutiveFailures = 0; src.note = optionalText(note, 'note', 150) || null; }
        if (action === 'retire') { src.status = 'retired'; src.note = optionalText(note, 'note', 150) || '已淘汰'; }
      }
      if (title !== undefined) src.title = requireText(title, 'title', 120);
      if (kind !== undefined) {
        if (!['rss', 'feed', 'api', 'web'].includes(kind)) invalid('kind 必须是 rss/feed/api/web');
        src.kind = kind;
      }
      if (note !== undefined && action === undefined) src.note = optionalText(note, 'note', 150) || null;
      src.updatedAt = at;
      return sourceView(src);
    });
  }

  return {
    store,
    // feed
    getFeedInstruction, setFeedInstruction, explore, listFeedItems, getFeedItem, feedbackFeedItem, feedItemToIdea,
    listSources, updateSource, reconcileRuns, reconcileWorkLinks,
    // ideas
    createIdea, listIdeas, getIdea, updateIdea, ideaToGoal, ideaToWork,
    // goals
    createGoal, listGoals, getGoal, updateGoal, addGoalEvidence, pauseGoal, resumeGoal, completeGoal, goalToWork, recordWorkOutcome, syncWorkOutcome, autoSyncForSession, recoverPendingWork, listWorkLinks,
    // schedule
    lookupExplore, getSchedule, updateSchedule, emergencyStop, clearEmergencyStop, tick, listRuns,
  };
}

export { DEFAULT_FEED_INSTRUCTION };
