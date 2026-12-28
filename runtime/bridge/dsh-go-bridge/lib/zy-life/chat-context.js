// Read-only recent real Chat context for zy-life exploration (round 5).
//
// Reuses the existing DSH session storage layout under <DSH_HOME>/sessions/<workspace>/session-*/
// (session.v4.jsonl.zstd). Only companion Chat sessions are considered; work sessions
// (e.g. zy-analysis / standard) are skipped. Nothing is written back and no new chat engine
// or memory store is created. Reads are bounded: newest few sessions, completed user/assistant
// text messages only, redacted + truncated, with session/message evidence ids.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_SESSIONS_SCAN = 24;
const MAX_MESSAGES_PER_SESSION = 12;
const MAX_CONTEXT_ITEMS = 6;
const MAX_TEXT_CHARS = 180;

const SENSITIVE_PATTERNS = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[脱敏邮箱]'],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[脱敏手机号]'],
  [/(?<!\d)\d{17}[\dXx](?!\d)/g, '[脱敏证件号]'],
  [/\b(?:sk|ghp|gho|ghu|ghs|github_pat|xoxb|xoxp)[-_][A-Za-z0-9_-]{12,}\b/g, '[脱敏凭据]'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[脱敏长串]'],
];

export function redactSensitive(text) {
  let out = String(text ?? '');
  for (const [re, rep] of SENSITIVE_PATTERNS) out = out.replace(re, rep);
  return out;
}

function stripTagsAndSystem(text) {
  let value = String(text ?? '');
  // drop runtime/system reminder blocks and memory-recall wrappers if any leaked in
  value = value.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ');
  value = value.replace(/<memos_context>[\s\S]*?<\/memos_context>/gi, ' ');
  value = value.replace(/<[^>]+>/g, ' ');
  return value.replace(/\s+/g, ' ').trim();
}

function truncate(text, max = MAX_TEXT_CHARS) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** Read one session file (zstd jsonl) into header + ordered user/assistant messages. */
export function parseSessionBuffer(buffer) {
  let raw;
  try { raw = zlib.zstdDecompressSync(buffer).toString('utf8'); } catch { return null; }
  const lines = raw.split('\n').filter(Boolean);
  let header = null;
  const messages = [];
  for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;
    if (!header && obj.type === 'session') { header = obj; continue; }
    if (obj.type === 'user/message') {
      const data = obj.data || {};
      const sourceKind = data.source?.kind;
      if (sourceKind !== 'user') continue; // skip plugin notices / runtime context / memos recall
      const parts = Array.isArray(data.content) ? data.content : [];
      const text = stripTagsAndSystem(parts.filter((p) => p && p.type === 'text').map((p) => p.text).join(' '));
      if (text.length < 2) continue;
      messages.push({ role: 'user', text, messageId: String(data.id ?? obj.seq ?? ''), at: obj.time ?? null });
    } else if (obj.type === 'assistant/message') {
      const data = obj.data || {};
      const msg = data.message || {};
      const parts = Array.isArray(msg.content) ? msg.content : [];
      const text = stripTagsAndSystem(parts.filter((p) => p && p.type === 'text').map((p) => p.text).join(' '));
      if (text.length < 2) continue;
      messages.push({ role: 'assistant', text, messageId: String(msg.id ?? data.id ?? obj.seq ?? ''), at: obj.time ?? null });
    }
  }
  if (!header) return null;
  return { header, messages: messages.slice(-MAX_MESSAGES_PER_SESSION) };
}

export function isCompanionChat(sessionHeader) {
  const preset = String(sessionHeader?.agentPreset ?? '');
  return preset.includes('dsh-go-companion');
}

function tokensOf(text) {
  const value = String(text ?? '').toLowerCase();
  const tokens = new Set();
  for (const word of value.match(/[a-z0-9]{3,}/g) ?? []) tokens.add(word);
  const cjk = value.replace(/[^\u3400-\u9fff]/g, '');
  for (let i = 0; i + 1 < cjk.length; i += 1) tokens.add(cjk.slice(i, i + 2));
  return tokens;
}

function overlapCount(a, b) {
  let n = 0;
  for (const t of a) if (b.has(t)) n += 1;
  return n;
}

function listSessionDirs(home) {
  const root = path.join(home, 'sessions');
  const dirs = [];
  let workspaces = [];
  try { workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return dirs; }
  for (const ws of workspaces) {
    const wsDir = path.join(root, ws.name);
    let sessions = [];
    try { sessions = fs.readdirSync(wsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const s of sessions) {
      const file = path.join(wsDir, s.name, 'session.v4.jsonl.zstd');
      try {
        const st = fs.statSync(file);
        if (st.isFile()) dirs.push({ file, mtimeMs: st.mtimeMs, sessionDir: s.name, workspace: ws.name });
      } catch { /* skip */ }
    }
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return dirs;
}

/**
 * Select bounded recent relevant Chat context for one exploration round.
 * @param {object} opts
 * @param {string} [opts.home] DSH_HOME (contains sessions/)
 * @param {string} opts.instruction latest natural-language feed instruction
 * @param {Array} [opts.goals] active goals [{title,nextStep}]
 * @param {number} [opts.maxSessions=2]
 * @param {number} [opts.maxItems=MAX_CONTEXT_ITEMS]
 * @param {number} [opts.nowMs=Date.now()]
 */
export function loadRecentChatContext({ home, instruction = '', goals = [], maxSessions = 2, maxItems = MAX_CONTEXT_ITEMS, nowMs = Date.now() } = {}) {
  if (!home) return { available: false, degradedReason: 'dsh-home-not-configured', sessionsChecked: 0, items: [], evidenceIds: [], memoQuery: '' };
  const dirs = listSessionDirs(home);
  if (dirs.length === 0) return { available: false, degradedReason: 'no-session-storage', sessionsChecked: 0, items: [], evidenceIds: [], memoQuery: '' };
  const queryText = [instruction, ...goals.map((g) => `${g.title ?? ''} ${g.nextStep ?? ''}`)].join(' ');
  const queryTokens = tokensOf(queryText);
  const scored = [];
  let checked = 0;
  for (const entry of dirs.slice(0, MAX_SESSIONS_SCAN)) {
    let parsed = null;
    try { parsed = parseSessionBuffer(fs.readFileSync(entry.file)); } catch { parsed = null; }
    checked += 1;
    if (!parsed || !isCompanionChat(parsed.header)) continue;
    if (parsed.messages.length === 0) continue;
    const msgTokens = tokensOf(parsed.messages.slice(-6).map((m) => m.text).join(' '));
    const overlap = overlapCount(queryTokens, msgTokens);
    const ageMs = Math.max(0, nowMs - entry.mtimeMs);
    const recency = 1 / (1 + ageMs / (6 * 3600e3)); // half-life ~6h
    scored.push({ entry, parsed, overlap, recency, score: overlap * 2 + recency });
  }
  if (scored.length === 0) {
    return { available: false, degradedReason: checked === 0 ? 'no-sessions' : 'no-companion-chat-sessions', sessionsChecked: checked, items: [], evidenceIds: [], memoQuery: '' };
  }
  // Prefer relevant sessions; if none share keywords, fall back to most recent companion chats.
  const relevant = scored.filter((s) => s.overlap > 0).sort((a, b) => b.score - a.score);
  const pool = relevant.length > 0 ? relevant : [...scored].sort((a, b) => b.recency - a.recency);
  const picked = pool.slice(0, maxSessions);
  const candidates = [];
  const nowIso = new Date(nowMs).toISOString();
  for (const pickedSession of picked) {
    const nativeSession = String(pickedSession.parsed.header.id ?? pickedSession.entry.sessionDir);
    const shortSession = nativeSession.replace(/^session-/, '').slice(0, 8);
    // Collect both picked sessions before applying the limit: the most recent
    // owner correction must not be displaced merely because its session was
    // ranked second. IDs follow the real session/message, not traversal order.
    const recent = pickedSession.parsed.messages.slice(-4);
    if (!recent.some(m=>m.role==='user')) continue;
    for (const msg of recent) {
      const cleanText = truncate(redactSensitive(msg.text));
      if (!cleanText) continue;
      const atMs = typeof msg.at==='number' ? msg.at : Date.parse(msg.at??'');
      const at=Number.isFinite(atMs)&&Math.abs(atMs)<=8.64e15?new Date(atMs).toISOString():null;
      const evidenceId = `ctx-${createHash('sha256').update(JSON.stringify([nativeSession,msg.messageId,msg.role])).digest('hex').slice(0,20)}`;
      candidates.push({
        evidenceId,
        role: msg.role,
        text: cleanText,
        at,
        sessionIdShort: shortSession,
        messageIdShort: String(msg.messageId ?? '').slice(0, 8),
      });
    }
  }
  // Keep the newest actual owner turns and contextual replies together. Sort
  // bounded messages chronologically so later correction is visibly later.
  const items=candidates.sort((a,b)=>String(b.at??'').localeCompare(String(a.at??'')))
    .slice(0,maxItems).reverse();
  if (items.length === 0) {
    return { available: false, degradedReason: 'no-message-items', sessionsChecked: checked, items: [], evidenceIds: [], memoQuery: '' };
  }
  // MemOS recall query: explicit instruction first, then goals and a short glimpse of recent user chat.
  const userSnippets = items.filter((i) => i.role === 'user').slice(-2).reverse().map((i) => i.text.slice(0, 40));
  const memoQuery = truncate([instruction, ...goals.slice(0, 2).map((g) => g.nextStep || g.title || ''), ...userSnippets].filter(Boolean).join(' '), 160);
  return {
    available: true,
    sessionsChecked: checked,
    items,
    evidenceIds: items.map((i) => i.evidenceId),
    memoQuery,
    generatedAt: nowIso,
  };
}

/** Reject queries that could leak personal/recent-chat content into public search. */
export function queryLeakViolation(query, recentContextItems = []) {
  let q = String(query ?? '').normalize('NFKC').trim();
  for(let i=0;i<3&&/%[a-f0-9]{2}/i.test(q);i++){
    try{q=decodeURIComponent(q).normalize('NFKC');}catch{return 'encoded';}
  }
  if (!q) return 'empty';
  const sensitiveWord = /(密码|口令|密钥|私钥|api[_ ]?key|access[_ ]?token|secret|身份证|银行卡|手机号|微信号|家庭住址|家庭地址|住址|护照号)/i;
  if (sensitiveWord.test(q)) return 'sensitive-keyword';
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(q)) return 'email';
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(q)) return 'phone';
  if (/(?<!\d)\d{17}[\dXx](?!\d)/.test(q)) return 'id-number';
  if(/%[a-f0-9]{2}|https?:\/\/|@|[a-z0-9_-]{32,}/i.test(q))return 'encoded';
  const normalize=value=>String(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  if(/\d{7,}|password|apikey|accesstoken|secret|密码|密钥|住址|手机号/i.test(normalize(q)))return 'private';
  const qNorm = normalize(q);
  for (const item of recentContextItems) {
    const textNorm = normalize(item?.text ?? '');
    if (textNorm.length < 10) continue;
    // Any verbatim contiguous span (>=10 chars) copied from recent chat into a public query is blocked.
    for (let i = 0; i + 10 <= textNorm.length; i += 1) {
      const span = textNorm.slice(i, i + 10);
      if (qNorm.includes(span)) return 'verbatim-recent-chat';
    }
  }
  return null;
}

/**
 * Verify that a chatSessionId refers to a real companion Chat session under this DSH_HOME
 * (owner scope) — existing session directory + session header preset is companion Chat.
 * Never fabricates a session.
 */
export function verifyCompanionChatSession({ home, chatSessionId } = {}) {
  if (!home) return { ok: false, reason: 'no-dsh-home' };
  const raw = String(chatSessionId ?? '').trim().replace(/^session-/, '');
  if (!/^[0-9a-fA-F-]{8,72}$/.test(raw)) return { ok: false, reason: 'invalid-session-id-format' };
  const root = path.join(home, 'sessions');
  let workspaces = [];
  try { workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return { ok: false, reason: 'sessions-storage-unavailable' }; }
  const dirName = `session-${raw}`;
  for (const ws of workspaces) {
    const file = path.join(root, ws.name, dirName, 'session.v4.jsonl.zstd');
    try {
      if (!fs.statSync(file).isFile()) continue;
      const parsed = parseSessionBuffer(fs.readFileSync(file));
      if (!parsed || !parsed.header) continue;
      if (!isCompanionChat(parsed.header)) return { ok: false, reason: 'not-a-companion-chat-session' };
      return { ok: true, sessionId: String(parsed.header.id ?? dirName), preset: String(parsed.header.agentPreset ?? '') };
    } catch { /* try next workspace */ }
  }
  return { ok: false, reason: 'session-not-found-in-owner-scope' };
}
