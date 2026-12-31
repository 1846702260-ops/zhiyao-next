// The original host budget, versioned in the source repository. One service,
// one state.json; no credentials, provider HTTP calls or billing estimates.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

const PUBLIC_SEARCH_IDS=Object.freeze(['exa-mcp','tavily-keyless','bing-rss','searxng']);
const SEARCH_OUTCOMES=new Set(['returned','empty','irrelevant','weak_results','rate_limited','unavailable','unauthorized','invalid_response','timeout','cancelled']);
const PURPOSES = new Set(['work', 'work-fallback', 'growth']);
const LEGACY_EFFORTS = Object.freeze(['off', 'low', 'medium', 'high']);
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,120}$/;
const EFFORT = /^[A-Za-z0-9_-]{1,40}$/;
const OPAQUE = /^[\x21-\x7e]{1,256}$/;
const HASH = /^[a-f0-9]{64}$/;
// muse-tasks.js::deriveIds uses sha256(base64url).slice(0,22) + '-p'.
const CONTROLLED_PROMPT = /^muse-[A-Za-z0-9_-]{22}-p$/;
const REVIEW_NOTICE = /^zy-review-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const REVIEW_PURPOSES = new Set(['work', 'growth']);
const DAY = 86_400_000;
const CAPACITY = 50_000;
const MAX_GRANTS = 256;
const MAX_BINDINGS = 2048;
const DENIAL_CODES = new Set(['grant-revoked','grant-expired','daily-limit','stopped','selection-mismatch','binding-unverified']);
const fail = (code, message) => Object.assign(new Error(message), { code });
const reject = (code, reason) => ({ ok: false, code, reason });
const sha = value => createHash('sha256').update(String(value)).digest('hex');
const obj = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const counter = value => Number.isSafeInteger(value) && value >= 0;
const exactKeys = (value, keys) => obj(value) && Object.keys(value).every(k => keys.includes(k));
const sameSelection = (a, b) => a?.provider === b?.provider && a?.model === b?.model && (a?.reasoningEffort ?? null) === (b?.reasoningEffort ?? null);
const sameModel = (a, b) => a?.provider === b?.provider && a?.model === b?.model;
const routeKey = (sel, purpose) => sha(JSON.stringify([purpose, sel.provider, sel.model, sel.reasoningEffort ?? null]));
const dayOf = now => Math.floor(now / DAY);

function normalizeSelection(input) {
  if (!exactKeys(input, ['provider', 'model', 'reasoningEffort']) ||
      typeof input.provider !== 'string' || !MODEL_ID.test(input.provider) ||
      typeof input.model !== 'string' || !MODEL_ID.test(input.model) ||
      (input.reasoningEffort !== undefined && (typeof input.reasoningEffort !== 'string' || !EFFORT.test(input.reasoningEffort)))) {
    throw fail('invalid', '无效的原生模型选择');
  }
  return { provider: input.provider, model: input.model, ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) };
}
function purposeOf(input = {}) {
  const purpose = input.purpose ?? 'work';
  if (!PURPOSES.has(purpose)) throw fail('invalid', '无效的模型授权用途');
  return purpose;
}
function intEnv(env, name, fallback, min = 1) {
  const n = Number(env[name] || fallback);
  if (!Number.isSafeInteger(n) || n < min) throw fail('invalid', '预算环境配置无效');
  return n;
}
function checkedTime(now) {
  const n = now();
  if (!counter(n)) throw fail('unavailable', '宿主时钟无效');
  return n;
}
function fresh() {
  return { schemaVersion: 2, revision: 0, searchesTotal: 0, tasksTotal: 0, reviewsTotal: 0,
    grants: [], reservations: {}, growthBatches: {}, bindings: [], reviewAdmissions: {}, searchTimes: [], taskTimes: [], lastSearchAt: 0,
    legacySearchGuardUntil: 0, legacyTaskGuardUntil: 0, searchObservations:{}, updatedAt: null };
}
function safeArray(value, capacity) { return Array.isArray(value) && value.length <= capacity; }
function validateState(raw, now, limits) {
  if (!obj(raw) || !['searchesTotal', 'tasksTotal', 'reviewsTotal'].every(k => counter(raw[k]))) throw fail('unavailable', '预算账本损坏');
  // v2 is our schema; the original host had only counters and updatedAt.
  // No attempt to fabricate the old rolling windows from aggregate counts.
  if (raw.schemaVersion === undefined) {
    const updated = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : NaN;
    const last = Number.isFinite(updated) && updated <= now && updated >= 0 ? updated : now;
    return { ...fresh(), searchesTotal: raw.searchesTotal, tasksTotal: raw.tasksTotal, reviewsTotal: raw.reviewsTotal,
      updatedAt: typeof raw.updatedAt === 'string' && Number.isFinite(updated) ? raw.updatedAt : null,
      legacySearchGuardUntil: raw.searchesTotal ? last + limits.searchWindow : 0,
      legacyTaskGuardUntil: raw.tasksTotal ? last + limits.taskWindow : 0 };
  }
  if (raw.schemaVersion !== 2 || !counter(raw.revision) || !safeArray(raw.grants, MAX_GRANTS) ||
      !obj(raw.reservations) || Object.keys(raw.reservations).length > CAPACITY || !safeArray(raw.bindings, MAX_BINDINGS) ||
      !safeArray(raw.searchTimes, CAPACITY) || !safeArray(raw.taskTimes, CAPACITY) ||
      !raw.searchTimes.every(counter) || !raw.taskTimes.every(counter) || !counter(raw.lastSearchAt) ||
      !counter(raw.legacySearchGuardUntil) || !counter(raw.legacyTaskGuardUntil)) throw fail('unavailable', '预算账本格式损坏');
  // Existing schema-v2 ledgers predate native review admission.
  if (raw.reviewAdmissions === undefined) raw.reviewAdmissions = {};
  if (!obj(raw.reviewAdmissions) || Object.keys(raw.reviewAdmissions).length > CAPACITY ||
      !Object.entries(raw.reviewAdmissions).every(([id, proof]) => HASH.test(id) && typeof proof === 'string' && HASH.test(proof))) {
    throw fail('unavailable', '预算复核准入记录损坏');
  }
  if(raw.searchDefaultProviders!==undefined&&(!safeArray(raw.searchDefaultProviders,4)||new Set(raw.searchDefaultProviders).size!==raw.searchDefaultProviders.length||raw.searchDefaultProviders.some(id=>!PUBLIC_SEARCH_IDS.includes(id))))throw fail('unavailable','搜索路由配置损坏');
  if(raw.searchObservations===undefined)raw.searchObservations={};
  if(!obj(raw.searchObservations)||Object.entries(raw.searchObservations).some(([id,x])=>!PUBLIC_SEARCH_IDS.includes(id)||!exactKeys(x,['kind','at','retryAt'])||!SEARCH_OUTCOMES.has(x.kind)||!counter(x.at)||!counter(x.retryAt)))throw fail('unavailable','搜索状态证据损坏');
  const ids = new Set(), admittedCalls = new Set();
  for (const grant of raw.grants) {
    if (!obj(grant) || !HASH.test(grant.id) || ids.has(grant.id) || !PURPOSES.has(grant.purpose) ||
        !['approved', 'revoked'].includes(grant.status) || grant.providerCapConfirmed !== true || !counter(grant.confirmedAt) || (grant.generation!==undefined&&!counter(grant.generation)) || !counter(grant.expiresAt) || !counter(grant.day) ||
        !Number.isInteger(grant.maxCallsPerDay) || grant.maxCallsPerDay < 1 || grant.maxCallsPerDay > 100 ||
        !counter(grant.callsToday) || !safeArray(grant.callIds, CAPACITY) || !grant.callIds.every(id => HASH.test(id))) throw fail('unavailable', '预算授权数据损坏');
    const sel = normalizeSelection(grant.selection);
    if (routeKey(sel, grant.purpose) !== grant.id || new Set(grant.callIds).size !== grant.callIds.length) throw fail('unavailable', '预算授权身份损坏');
    ids.add(grant.id);
    for (const id of grant.callIds) {
      if (admittedCalls.has(id) || admittedCalls.size >= CAPACITY) throw fail('unavailable', '预算调用记录容量或身份损坏');
      admittedCalls.add(id);
    }
  }
  for (const [key, r] of Object.entries(raw.reservations)) {
    if (!HASH.test(key) || !obj(r) || !PURPOSES.has(r.purpose) || !counter(r.at) ||
        !(r.grantId === null || ids.has(r.grantId)) || !(r.selection === null || obj(r.selection))) throw fail('unavailable', '预算准入记录损坏');
    if (r.selection !== null) normalizeSelection(r.selection);
    if(r.admissionToken!==undefined&&(!HASH.test(r.admissionToken)||!['reserved','native-possible','closed-unsubmitted'].includes(r.admissionStage)))
      throw fail('unavailable','预算工作事务身份损坏');
    if(r.admissionToken===undefined&&r.admissionStage!==undefined)throw fail('unavailable','预算工作事务阶段缺少身份');
    if (r.grantId !== null && (!r.selection || routeKey(r.selection, r.purpose) !== r.grantId)) throw fail('unavailable', '预算准入身份损坏');
    if (r.lateBound !== undefined && (r.lateBound !== true || r.purpose !== 'work' || !r.grantId ||
        typeof r.boundSessionId !== 'string' || !OPAQUE.test(r.boundSessionId) ||
        typeof r.boundPromptRequestId !== 'string' || !OPAQUE.test(r.boundPromptRequestId))) throw fail('unavailable', '预算迟绑定身份损坏');
    if (r.lastDenial !== undefined && (!exactKeys(r.lastDenial,['code','at','sessionHash']) ||
        !DENIAL_CODES.has(r.lastDenial.code) || !counter(r.lastDenial.at) || !HASH.test(r.lastDenial.sessionHash))) throw fail('unavailable', '预算拒绝证据损坏');
    if (r.legacyBound !== undefined && (r.legacyBound !== true || r.purpose !== 'work' || r.selection !== null || r.grantId !== null)) throw fail('unavailable','预算旧路线绑定身份损坏');
  }
  // Additive schema-v2 extension: the existing grant ledger also holds in-flight
  // growth pipeline slots. A pre-upgrade file has none; never fabricate usage.
  if (raw.growthBatches === undefined) raw.growthBatches = {};
  if (!obj(raw.growthBatches) || Object.keys(raw.growthBatches).length > CAPACITY)
    throw fail('unavailable', '增长额度预留账本损坏');
  const batchCalls = new Set();
  for (const [id,b] of Object.entries(raw.growthBatches)) {
    if (!HASH.test(id) || !obj(b) || !['active','closed'].includes(b.status) ||
        !counter(b.day) || !counter(b.expiresAt) || !counter(b.grantConfirmedAt) || !counter(b.grantGeneration) ||
        !(b.grantId === null || ids.has(b.grantId)) || !Number.isInteger(b.requiredCalls) ||
        b.requiredCalls < 1 || b.requiredCalls > 3 || !counter(b.consumedCalls) ||
        b.consumedCalls > b.requiredCalls || !safeArray(b.callHashes,3) || b.callHashes.length !== b.consumedCalls)
      throw fail('unavailable', '增长额度预留记录损坏');
    const sel=normalizeSelection(b.selection);
    if (b.grantId!==null && routeKey(sel,'growth')!==b.grantId) throw fail('unavailable','增长预留授权不匹配');
    for (const h of b.callHashes) {
      if (!HASH.test(h) || batchCalls.has(h) || (b.grantId!==null && !raw.grants.find(g=>g.id===b.grantId)?.callIds.includes(h))) throw fail('unavailable','增长调用编号冲突');
      batchCalls.add(h);
    }
  }
  const sessions = new Set();
  for (const b of raw.bindings) {
    if (!obj(b) || typeof b.sessionId !== 'string' || !OPAQUE.test(b.sessionId) || sessions.has(b.sessionId) ||
        typeof b.promptRequestId !== 'string' || !OPAQUE.test(b.promptRequestId) || !HASH.test(b.requestKey) ||
        !ids.has(b.grantId) || !PURPOSES.has(b.purpose) || !counter(b.at) || !(b.turn === null || counter(b.turn))) throw fail('unavailable', '预算会话绑定损坏');
    const r = raw.reservations[b.requestKey];
    if (!r || r.grantId !== b.grantId || r.purpose !== b.purpose || !sameSelection(normalizeSelection(b.selection), r.selection)) throw fail('unavailable', '预算会话绑定身份损坏');
    if (r.lateBound && (r.boundSessionId !== b.sessionId || r.boundPromptRequestId !== b.promptRequestId)) throw fail('unavailable', '预算迟绑定会话损坏');
    sessions.add(b.sessionId);
  }
  return raw;
}

/** Synchronous atomic local ledger. One running budget instance per configured directory. */
export function createBudget({ env = process.env, now = Date.now, io = fs, dir: explicitDir } = {}) {
  const provider = env.ZY_BUDGET_PROVIDER || 'antdigital-maas';
  const model = env.ZY_BUDGET_MODEL || 'deepseek-v4.1-flash-1214';
  normalizeSelection({ provider, model });
  const dir = explicitDir ?? (env.ZY_BUDGET_DIR || path.join(env.DSH_HOME?.trim() || path.join(homedir(), '.dsh'), 'budget-live'));
  const stateFile = path.join(dir, 'state.json');
  const stopFile = path.join(dir, 'STOP');
  const logFile = path.join(dir, 'budget.jsonl');
  const limits = {
    searchWindow: intEnv(env, 'ZY_SEARCH_WINDOW_MS', 60000), searches: intEnv(env, 'ZY_MAX_SEARCHES_PER_WINDOW', 8),
    searchGap: intEnv(env, 'ZY_SEARCH_MIN_GAP_MS', 1200, 0), taskWindow: intEnv(env, 'ZY_TASK_WINDOW_MS', 600000), tasks: intEnv(env, 'ZY_MAX_TASKS_PER_WINDOW', 8),
  };
  const legacy = Object.freeze({ provider, model, meteredGrant: true, efforts: LEGACY_EFFORTS });
  let state = fresh();
  let available = true;
  // Read only explicit configured state; a malformed/symlinked file is never silently reset.
  try {
    const stat = io.lstatSync(stateFile);
    if (!stat.isFile() || stat.isSymbolicLink()) throw fail('unavailable', '预算账本不是常规文件');
    state = validateState(JSON.parse(io.readFileSync(stateFile, 'utf8')), checkedTime(now), limits);
  } catch (error) {
    if (error?.code !== 'ENOENT') available = false;
  }
  // An explicitly supplied host list is the hard outbound allowlist. No
  // unknown/paid provider can be activated by a model or UI.
  const sxConfigured=typeof env.ZY_SEARXNG_URL==='string'&&!!env.ZY_SEARXNG_URL.trim();
  const supported=PUBLIC_SEARCH_IDS.filter(id=>id!=='searxng'||sxConfigured);
  const explicit=env.ZY_SEARCH_PROVIDERS!==undefined;
  const requested=explicit?String(env.ZY_SEARCH_PROVIDERS).split(',').map(s=>s.trim()).filter(Boolean):supported;
  const configured=explicit&&requested.some(id=>!supported.includes(id))?[]:[...new Set(requested)];
  // A stored explicit host list or configured SearXNG is preserved. The old
  // product's hard-coded Bing was not an owner choice: only a missing
  // selection migrates to the free-limited defaults, with Bing as fallback.
  // Freeze the default on any ledger write; owner override is separate.
  const defaults=explicit?configured:(state.searchDefaultProviders??(sxConfigured?['searxng','bing-rss']:['exa-mcp','tavily-keyless','bing-rss'])).filter(id=>configured.includes(id));
  state.searchDefaultProviders=[...defaults];
  const searchProviders=Object.freeze([...configured]),searchDefaults=Object.freeze([...defaults]);
  function stopped() {
    if (!available) return true;
    try { io.lstatSync(stopFile); return true; }
    catch (error) { return error?.code !== 'ENOENT'; }
  }
  function audit(event, fields = {}) {
    try {
      io.mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Only operational counters and already-sanitized identity hashes/flags.
      // Do not append model messages, provider errors, config or credential material.
      io.appendFileSync(logFile, `${JSON.stringify({ at: new Date(checkedTime(now)).toISOString(), event,
        searchesTotal: state.searchesTotal, tasksTotal: state.tasksTotal, reviewsTotal: state.reviewsTotal, ...fields })}\n`, { mode: 0o600 });
    } catch { /* state is the durable authority; a log failure never grants anything */ }
  }
  function commit(next) {
    if (!available) throw fail('unavailable', '预算账本不可用，停止新请求');
    const timestamp = checkedTime(now);
    next.updatedAt = new Date(timestamp).toISOString();
    validateState(next, timestamp, limits);
    const temporary = path.join(dir, `.budget-${randomUUID()}.tmp`);
    let fd;
    try {
      io.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fd = io.openSync(temporary, 'wx', 0o600);
      io.writeFileSync(fd, JSON.stringify(next), 'utf8'); io.fsyncSync(fd); io.closeSync(fd); fd = undefined;
      io.renameSync(temporary, stateFile);
      // Directory fsync makes rename durable over a power loss on the Linux host.
      let dfd;
      try { dfd = io.openSync(dir, 'r'); io.fsyncSync(dfd); } finally { if (dfd !== undefined) io.closeSync(dfd); }
      state = next;
    } catch {
      if (fd !== undefined) { try { io.closeSync(fd); } catch {} }
      try { io.unlinkSync(temporary); } catch {}
      // Rename may have succeeded before its acknowledgement. Never guess and
      // admit again in this process. An operator can inspect/restart safely.
      available = false;
      throw fail('unavailable', '预算账本写入或回读未确认，停止新请求');
    }
  }
  function isLegacy(sel) {
    return sameModel(sel, legacy) && (sel.reasoningEffort === undefined || LEGACY_EFFORTS.includes(sel.reasoningEffort));
  }
  const grantStatus = (grant, t) => grant.status === 'revoked' ? 'revoked' : t >= grant.expiresAt ? 'expired' : 'approved';
  function activeGrant(selection, purpose, t) {
    if (!available) return null;
    const grant = state.grants.find(g => sameSelection(g.selection, selection) && g.purpose === purpose && grantStatus(g, t) === 'approved');
    return grant ?? null;
  }
  function today(grant, t) { return dayOf(t) > grant.day ? 0 : grant.callsToday; }
  function grantUsable(grant, t) { return !!grant && dayOf(t) >= grant.day && today(grant, t) < grant.maxCallsPerDay; }
  const activeGrowthBatch = (b,t) => b.status==='active' && b.day===dayOf(t) && t<b.expiresAt;
  function growthReserved(grant,t,exceptKey=null) {
    if(!grant)return 0;
    return Object.entries(state.growthBatches).reduce((n,[id,b])=>n+(id!==exceptKey && b.grantId===grant.id &&
      activeGrowthBatch(b,t) && b.grantConfirmedAt===grant.confirmedAt && b.grantGeneration===(grant.generation??0) ? b.requiredCalls-b.consumedCalls : 0),0);
  }
  function growthPreflight({selection:input,requiredCalls=1}={}) {
    const t=checkedTime(now), day=dayOf(t);
    let selection;
    const view={purpose:'growth',requiredCalls,remainingCalls:null,reservedCalls:0,resetAt:new Date((day+1)*DAY).toISOString(),
      resetTimezone:'UTC',grantRevision:state.revision,legacyRoute:false,costClass:'unknown',localDailyLimitKnown:false,verifiedProviderBalance:false};
    const denied=code=>({...view,ok:false,code});
    try {selection=normalizeSelection(input);}catch{return denied('invalid-selection');}
    if(!Number.isInteger(requiredCalls)||requiredCalls<1||requiredCalls>3)return denied('invalid-required-calls');
    view.costClass=costClass(selection,{purpose:'growth'});
    if(stopped())return denied(available?'stopped':'ledger-unavailable');
    if(isLegacy(selection))return {...view,ok:true,code:null,legacyRoute:true};
    const configured=state.grants.find(g=>g.purpose==='growth'&&sameSelection(g.selection,selection));
    if(!configured)return denied('grant-missing');
    if(configured.status==='revoked')return denied('grant-revoked');
    if(t>=configured.expiresAt)return denied('grant-expired');
    if(day<configured.day)return denied('clock-unconfirmed');
    view.localDailyLimitKnown=true;
    view.reservedCalls=growthReserved(configured,t);
    view.remainingCalls=Math.max(0,configured.maxCallsPerDay-today(configured,t)-view.reservedCalls);
    return {...view,ok:view.remainingCalls>=requiredCalls,code:view.remainingCalls>=requiredCalls?null:'daily-limit'};
  }
  function reserveGrowthCalls({selection:input,runId,requiredCalls}={}){
    if(typeof runId!=='string'||!OPAQUE.test(runId))return {ok:false,code:'invalid-run'};
    const projected=growthPreflight({selection:input,requiredCalls});
    const t=checkedTime(now), key=sha(runId), old=state.growthBatches[key];
    if(old) {
      // A reserved run that already began is never restarted (even after a
      // crash); the native run ledger settles its actual/unknown consumption.
      if((!projected.legacyRoute && !activeGrant(old.selection,'growth',t)) || stopped() ||
         !sameSelection(old.selection,input)||old.requiredCalls!==requiredCalls||!activeGrowthBatch(old,t)||old.consumedCalls!==0)
        return {...projected,ok:false,code:'reservation-conflict'};
      const grant=activeGrant(old.selection,'growth',t);
      if(grant && (old.grantConfirmedAt!==grant.confirmedAt || old.grantGeneration!==(grant.generation??0) ||
        today(grant,t)+growthReserved(grant,t)>grant.maxCallsPerDay))
        return {...projected,ok:false,code:'reservation-stale'};
      return {...projected,ok:true,code:null,reservationExpiresAt:new Date(old.expiresAt).toISOString()};
    }
    if(!projected.ok)return projected;
    if(Object.keys(state.growthBatches).length>=CAPACITY)return {...projected,ok:false,code:'capacity'};
    const selection=normalizeSelection(input),grant=projected.legacyRoute?null:activeGrant(selection,'growth',t);
    const next=structuredClone(state);
    next.growthBatches[key]={status:'active',selection,grantId:grant?.id??null,grantConfirmedAt:grant?.confirmedAt??0,grantGeneration:grant?.generation??0,
      day:dayOf(t),expiresAt:Math.min((dayOf(t)+1)*DAY,grant?.expiresAt??Infinity,t+15*60_000),
      requiredCalls,consumedCalls:0,callHashes:[]};
    try {commit(next);audit('growth-batch-reserved',{runHash:key,requiredCalls,grantId:grant?.id??null});return {...projected,ok:true,code:null,reservationExpiresAt:new Date(next.growthBatches[key].expiresAt).toISOString()};}
    catch{return {...projected,ok:false,code:'reservation-unconfirmed'};}
  }
  function growthBatchStatus({selection,runId}={}) {
    const denied=code=>({ok:false,code});
    if(stopped())return denied(available?'stopped':'ledger-unavailable');
    if(typeof runId!=='string'||!OPAQUE.test(runId))return denied('invalid-run');
    const b=state.growthBatches[sha(runId)],t=checkedTime(now);
    if(!b||!sameSelection(b.selection,selection))return denied('reservation-missing');
    if(b.status!=='active')return denied('reservation-closed');
    if(!activeGrowthBatch(b,t))return denied('reservation-expired');
    if(b.consumedCalls>=b.requiredCalls)return denied('reservation-exhausted');
    if(b.grantId!==null){
      const grant=state.grants.find(g=>g.id===b.grantId);
      if(!grant||grant.status!=='approved')return denied('grant-revoked');
      if(t>=grant.expiresAt)return denied('grant-expired');
      if(grant.confirmedAt!==b.grantConfirmedAt||(grant.generation??0)!==b.grantGeneration)return denied('reservation-stale');
      if(dayOf(t)<grant.day||today(grant,t)+growthReserved(grant,t)>grant.maxCallsPerDay)return denied('daily-limit');
    }
    return {ok:true,code:null,consumedCalls:b.consumedCalls,remainingCalls:b.requiredCalls-b.consumedCalls};
  }
  function releaseGrowthCalls({selection,runId}={}){
    if(!available||typeof runId!=='string'||!OPAQUE.test(runId))return {ok:false,code:'release-unconfirmed'};
    const key=sha(runId),old=state.growthBatches[key];
    if(!old||!sameSelection(old.selection,selection))return {ok:false,code:'reservation-missing'};
    const result={ok:true,consumedCalls:old.consumedCalls,releasedCalls:old.requiredCalls-old.consumedCalls};
    if(old.status==='closed')return result;
    const next=structuredClone(state);next.growthBatches[key].status='closed';
    try{commit(next);audit('growth-batch-released',{runHash:key,consumedCalls:result.consumedCalls,releasedCalls:result.releasedCalls});return result;}
    catch{return {ok:false,code:'release-unconfirmed'};}
  }
  function searchStatus() {
    const t=checkedTime(now),times=prune(state.searchTimes,t,limits.searchWindow);
    const nextAllowedAt=Math.max(state.legacySearchGuardUntil,state.lastSearchAt?state.lastSearchAt+limits.searchGap:0,
      times.length>=limits.searches?(times[0]??t)+limits.searchWindow+1:0);
    return {allowedProviders:[...searchProviders],defaultProviders:[...searchDefaults],stopped:stopped(),available,
      remainingInWindow:available?Math.max(0,limits.searches-times.length):null,nextAllowedAt:available&&nextAllowedAt>t?nextAllowedAt:null,
      states:searchProviders.map(provider=>{const o=state.searchObservations?.[provider];return {provider,
        state:o?.retryAt>t?'rate-limited':!o||t-o.at>30*60000?'unknown':o.kind==='returned'?'candidates-returned':['empty','irrelevant','weak_results'].includes(o.kind)?'poor-results':o.kind,
        lastOutcome:o?.kind??null,observedAt:o?.at??null,retryAt:o?.retryAt>t?o.retryAt:null};})};
  }
  function snapshot() {
    const t = checkedTime(now);
    return { v: 1, revision: state.revision, legacy: { provider, model, efforts: [...LEGACY_EFFORTS], costClass: 'legacy-metered' },
      grants: state.grants.map(g => ({ id: g.id, selection: { ...g.selection }, purpose: g.purpose, status: grantStatus(g, t),
        expiresAt: g.expiresAt, maxCallsPerDay: g.maxCallsPerDay, callsToday: today(g, t),
        costClass: 'owner-approved-metered', verifiedProviderBalance: false,
        ...(g.purpose==='growth'?{reservedCalls:growthReserved(g,t),remainingCalls:Math.max(0,g.maxCallsPerDay-today(g,t)-growthReserved(g,t))}:{}) })),
      stopped: stopped(), available, dayTimeZone: 'UTC', nextResetAt: new Date((dayOf(t)+1)*DAY).toISOString(),
      search:searchStatus(),
      totals: { searchesTotal: available ? state.searchesTotal : null, tasksTotal: available ? state.tasksTotal : null, reviewsTotal: available ? state.reviewsTotal : null },
      health: { state: available ? 'ready' : 'unavailable', reason: available ? null : 'ledger-unavailable' },
      capacity: { grantsUsed: available ? state.grants.length : null, maxGrants: MAX_GRANTS, reservationsUsed: available ? Object.keys(state.reservations).length : null, maxReservations: CAPACITY,
        bindingsUsed: available ? state.bindings.length : null, maxBindings: MAX_BINDINGS, reviewAdmissionsUsed: available ? Object.keys(state.reviewAdmissions).length : null, maxReviewAdmissions: CAPACITY, callAdmissionsUsed: available ? state.grants.reduce((n,g)=>n+g.callIds.length,0) : null, maxCallAdmissions: CAPACITY } };
  }
  async function update(input, validateSelection) {
    if (!available) throw fail('unavailable', '预算账本不可用');
    if (!obj(input) || !counter(input.revision) || !['grant', 'revoke'].includes(input.action)) throw fail('invalid', '无效的预算授权操作');
    if (input.revision !== state.revision) throw fail('stale', '授权已变化，请刷新');
    const t = checkedTime(now);
    if (input.action === 'revoke') {
      if (!exactKeys(input, ['revision', 'action', 'grantId']) || typeof input.grantId !== 'string' || !HASH.test(input.grantId)) throw fail('invalid', '无效的授权编号');
      const next = structuredClone(state);
      const grant = next.grants.find(g => g.id === input.grantId);
      if (!grant) throw fail('invalid', '授权不存在');
      if (grant.status === 'revoked') return snapshot();
      grant.status = 'revoked'; grant.generation=next.revision+1; next.revision++; commit(next); audit('grant-revoked', { grantId: grant.id }); return snapshot();
    }
    if (!exactKeys(input, ['revision', 'action', 'selection', 'purpose', 'maxCallsPerDay', 'expiresInDays', 'confirmProviderCap']) ||
        input.confirmProviderCap !== true || !PURPOSES.has(input.purpose) ||
        !Number.isInteger(input.maxCallsPerDay) || input.maxCallsPerDay < 1 || input.maxCallsPerDay > 100 ||
        !Number.isInteger(input.expiresInDays) || input.expiresInDays < 1 || input.expiresInDays > 30) throw fail('invalid', '需主人确认独立服务商额度、用途及有限次数');
    const selection = normalizeSelection(input.selection);
    if (sameModel(selection, legacy)) throw fail('invalid', '现有宿主默认模型线路保持不变');
    if (typeof validateSelection !== 'function') throw fail('model-unavailable', '未提供原生模型验证');
    // Do not trust or persist the native resolver's raw config. It may contain
    // adapter credentials. The callback is a boolean validation, or returns
    // an exact public selection only; always retain the explicitly owner-set one.
    let validated;
    try { validated = await validateSelection({ ...selection }); }
    catch { throw fail('model-unavailable', '原生模型不可用或未配置'); }
    const publicValidated = validated?.available === true ? validated.selection : validated;
    if (validated?.available === false || (validated !== true && !sameSelection(publicValidated, selection))) throw fail('model-unavailable', '原生模型无法确认');
    if (!available) throw fail('unavailable', '预算账本不可用');
    if (input.revision !== state.revision) throw fail('stale', '授权已变化，请刷新');
    const stamp = checkedTime(now);
    const id = routeKey(selection, input.purpose);
    const next = structuredClone(state);
    // Each exact effort is its own independently confirmed, metered grant.
    // The bridge intersects exact route selections rather than taking the
    // first matching provider/model; no shared quota across efforts.
    let grant = next.grants.find(g => g.id === id);
    if (!grant) {
      if (next.grants.length >= MAX_GRANTS) throw fail('capacity', '授权目录已满');
      grant = { id, selection, purpose: input.purpose, day: dayOf(stamp), callsToday: 0, callIds: [] };
      next.grants.push(grant);
    }
    // Re-granting cannot erase calls already admitted today (including revoked ones).
    if (dayOf(stamp) > grant.day) { grant.day = dayOf(stamp); grant.callsToday = 0; }
    grant.status = 'approved'; grant.generation=next.revision+1; grant.providerCapConfirmed = true; grant.confirmedAt = stamp; grant.maxCallsPerDay = input.maxCallsPerDay; grant.expiresAt = stamp + input.expiresInDays * DAY;
    next.revision++; commit(next); audit('grant-approved', { grantId: id, purpose: input.purpose }); return snapshot();
  }
  function routes(_requestId, options = {}) {
    if (!available) return [];
    let purpose;
    try { purpose = purposeOf(options); } catch { return []; }
    const t = checkedTime(now);
    return [{ ...legacy, efforts: [...LEGACY_EFFORTS] }, ...state.grants.filter(g => g.purpose === purpose && grantStatus(g, t) === 'approved' && grantUsable(g, t) && (purpose!=='growth'||today(g,t)+growthReserved(g,t)<g.maxCallsPerDay))
      .map(g => ({ provider: g.selection.provider, model: g.selection.model, efforts: [g.selection.reasoningEffort ?? 'default'], meteredGrant: true, grantId: g.id }))];
  }
  function isAuthorized(input, options = {}) {
    if (stopped()) return false;
    try { const selection = normalizeSelection(input), t = checkedTime(now), purpose = purposeOf(options); const grant=activeGrant(selection,purpose,t);return isLegacy(selection) || (grantUsable(grant,t)&&(purpose!=='growth'||today(grant,t)+growthReserved(grant,t)<grant.maxCallsPerDay)); }
    catch { return false; }
  }
  function costClass(input, options = {}) {
    // Metered classification and current automation admission are independent
    // facts. A revoked/expired/spent-out grant is still known metered, not free
    // or unknown. An unreadable ledger cannot establish an additional grant.
    try {
      const selection = normalizeSelection(input), purpose = purposeOf({ ...options, purpose: options.purpose ?? 'growth' });
      return isLegacy(selection) || available && state.grants.some(g => g.purpose === purpose && sameSelection(g.selection, selection)) ? 'paid' : 'unknown';
    } catch { return 'unknown'; }
  }
  function prune(times, t, window) { return times.filter(at => t - at <= window); }
  function reserve(requestId, options = {}) {
    if (stopped()) return reject('stopped', '紧急停止或预算账本不可用，未委派');
    if (typeof requestId !== 'string' || !OPAQUE.test(requestId)) return reject('invalid', '无效的任务请求编号');
    let purpose, selection;
    const token=options.admissionToken;
    if(token!==undefined&&!HASH.test(token))return reject('invalid','无效工作准入身份');
    try { purpose = purposeOf(options); selection = options.selection == null ? null : normalizeSelection(options.selection); }
    catch { return reject('invalid', '无效的模型或用途选择'); }
    const t = checkedTime(now);
    const grant = selection && !isLegacy(selection) ? activeGrant(selection, purpose, t) : null;
    if (selection && !isLegacy(selection) && !grantUsable(grant, t)) return reject('route-revoked', '模型未获当前用途授权、次数已用完或时钟不可核对');
    const key = sha(requestId);
    const existing = state.reservations[key];
    if (existing) {
      if(existing.admissionToken!==token||existing.admissionStage==='closed-unsubmitted')return reject('request-conflict','原工作准入事务已关闭或身份不匹配');
      // The bridge initially reserves standard Work before reading the actual
      // native session selection. Subsequent selection-less replay is the same
      // request, but must still be authorized against the now-fixed grant.
      if (existing.lateBound && existing.purpose === purpose && selection === null) {
        const boundGrant = activeGrant(existing.selection, purpose, t);
        return boundGrant?.id === existing.grantId && grantUsable(boundGrant, t) ? true : reject('route-revoked', '已绑定模型授权失效或达到上限');
      }
      if (existing.purpose !== purpose || !sameSelection(existing.selection, selection) || existing.grantId !== (grant?.id ?? null)) return reject('request-conflict', '同一请求已用于其他模型或用途');
      return true;
    }
    if (Object.keys(state.reservations).length >= CAPACITY) return reject('capacity', '准入记录容量已满，未重复清理');
    const next = structuredClone(state);
    next.taskTimes = prune(next.taskTimes, t, limits.taskWindow);
    if (t < next.legacyTaskGuardUntil || next.taskTimes.length >= limits.tasks) { audit('reserve', { ok: false, why: 'rate_limit' }); return reject('rate-limit', '触发自动委派频率保护，非模型额度耗尽'); }
    next.taskTimes.push(t); next.tasksTotal++;
    next.reservations[key] = { at: t, purpose, selection, grantId: grant?.id ?? null, ...(token?{admissionToken:token,admissionStage:'reserved'}:{}) };
    try { commit(next); audit('reserve', { ok: true, requestHash: key, purpose, grantId: grant?.id ?? null }); return true; }
    catch { return reject('unavailable', '准入状态未确认，不重复委派'); }
  }
  // Only the trusted in-process task driver uses these three methods. No
  // raw route/prompt text is accepted from a tool or a public HTTP caller.
  function admissionState(requestId,admissionToken){
    if(!available||typeof requestId!=='string'||!OPAQUE.test(requestId)||!HASH.test(admissionToken??''))return 'unverified';
    const r=state.reservations[sha(requestId)];
    if(!r)return 'absent';
    return r.admissionToken===admissionToken?r.admissionStage:'unverified';
  }
  function workAdmissionReadback(requestId){
    if(!available||typeof requestId!=='string'||!OPAQUE.test(requestId))return {state:'unverified'};
    const key=sha(requestId),r=state.reservations[key];
    if(!r)return {state:'absent'};
    return {state:r.admissionStage??'legacy-unverified',bound:state.bindings.some(b=>b.requestKey===key),
      exactSelection:!!r.selection};
  }
  function markNativeSubmission(requestId,admissionToken){
    if(stopped()||admissionState(requestId,admissionToken)!=='reserved')return false;
    const next=structuredClone(state);
    next.reservations[sha(requestId)].admissionStage='native-possible';
    try{commit(next);audit('work-native-possible',{requestHash:sha(requestId)});return true;}catch{return false;}
  }
  function closeUnsubmitted(requestId,admissionToken){
    const stage=admissionState(requestId,admissionToken);
    if(stage==='absent'||stage==='closed-unsubmitted')return true;
    if(stage!=='reserved')return false;
    const key=sha(requestId),r=state.reservations[key];
    // A claimed native model request, even one later denied, is not a
    // proven pre-submission failure. Never release it or a historical
    // unjournaled request from an absence guess.
    if(state.bindings.some(b=>b.requestKey===key&&b.turn!==null)||r.lastDenial)return false;
    const next=structuredClone(state);
    next.reservations[key].admissionStage='closed-unsubmitted';
    next.bindings=next.bindings.filter(b=>b.requestKey!==key);
    const at=next.taskTimes.indexOf(r.at);if(at>=0)next.taskTimes.splice(at,1);
    // Keep the original immutable tombstone and historical attempt count.
    // Only the unused rolling admission slot is returned, not model calls.
    try{commit(next);audit('work-reservation-closed',{requestHash:key});return true;}catch{return false;}
  }
  function reviewIdentity(taskId, input, options) {
    if (!exactKeys(options, ['purpose','requestId','reviewId','sessionId']) ||
        !REVIEW_PURPOSES.has(options.purpose) || typeof options.reviewId !== 'string' || !REVIEW_NOTICE.test(options.reviewId) ||
        ![taskId, options.requestId, options.sessionId].every(x => typeof x === 'string' && OPAQUE.test(x))) throw fail('invalid','复核身份或用途无效');
    const selection = normalizeSelection(input);
    return { key:sha(options.reviewId), proof:sha(JSON.stringify([taskId,options.requestId,options.sessionId,
      selection.provider,selection.model,selection.reasoningEffort ?? null,options.purpose])) };
  }
  function reviewAuthorized(taskId, input, options) {
    try {
      const { key, proof } = reviewIdentity(taskId, input, options);
      return isAuthorized(input, {purpose:options.purpose}) && state.reviewAdmissions[key] === proof;
    } catch { return false; }
  }
  function review(taskId, input, options) {
    let selection; try { selection = normalizeSelection(input); } catch { return false; }
    if (stopped()) { audit('review',{ok:false,why:'emergency_stop'}); return false; }
    // Old bridge: retain compatibility for legacy only, without a new grant.
    let identity;
    if (options === undefined) {
      if (!isLegacy(selection)) return false;
    } else {
      try { identity = reviewIdentity(taskId,selection,options); } catch { return false; }
      if (!isAuthorized(selection,{purpose:options.purpose})) return false;
      const existing=state.reviewAdmissions[identity.key];
      if (existing !== undefined) return existing === identity.proof;
      if (Object.keys(state.reviewAdmissions).length >= CAPACITY) return false;
    }
    const next = structuredClone(state); next.reviewsTotal++;
    if (identity) next.reviewAdmissions[identity.key]=identity.proof;
    try { commit(next); audit('review', { ok: true, taskHash: typeof taskId === 'string' ? sha(taskId) : null }); return true; } catch { return false; }
  }
  function searchAdmission(_requestId, id) {
    const rejectSearch=(reason,retryAfterMs)=>{audit('search',{ok:false,why:reason,...(PUBLIC_SEARCH_IDS.includes(id)?{searchProvider:id}:{})});return {ok:false,reason,...(retryAfterMs>0?{retryAfterMs}:{})};};
    if(stopped())return rejectSearch(available?'emergency_stop':'ledger_unavailable');
    if(!searchProviders.includes(id))return rejectSearch('provider_mismatch');
    const t=checkedTime(now),next=structuredClone(state);
    next.searchTimes=prune(next.searchTimes,t,limits.searchWindow);
    const providerRetry=next.searchObservations?.[id]?.retryAt;
    if(providerRetry>t)return rejectSearch('provider_cooldown',providerRetry-t);
    if(t<next.legacySearchGuardUntil)return rejectSearch('rate_limit',next.legacySearchGuardUntil-t);
    if(next.searchTimes.length>=limits.searches)return rejectSearch('rate_limit',(next.searchTimes[0]??t)+limits.searchWindow+1-t);
    if(next.lastSearchAt>0&&t-next.lastSearchAt<limits.searchGap)return rejectSearch('min_gap',next.lastSearchAt+limits.searchGap-t);
    next.lastSearchAt=t;next.searchTimes.push(t);next.searchesTotal++;
    try{commit(next);audit('search',{ok:true,searchProvider:id,windowSearches:next.searchTimes.length});return {ok:true};}
    catch{return rejectSearch('ledger_unavailable');}
  }
  const search=(requestId,id)=>searchAdmission(requestId,id).ok;
  function observeSearch(id,kind,retryAfterMs=0){
    // Only the trusted in-process search router calls this. No query/result
    // body/credential leaves the existing single private ledger.
    if(!available||!searchProviders.includes(id)||!SEARCH_OUTCOMES.has(kind))return false;
    const t=checkedTime(now),next=structuredClone(state);
    const delay=kind==='rate_limited'?Math.max(1000,Math.min(86400000,Number.isSafeInteger(retryAfterMs)&&retryAfterMs>0?retryAfterMs:60000)):0;
    const prior=next.searchObservations[id];
    next.searchObservations[id]={kind,at:t,retryAt:delay?Math.max(prior?.retryAt??0,t+delay):(prior?.retryAt>t?prior.retryAt:0)};
    try{commit(next);return true;}catch{return false;}
  }
  function bindSession({ requestId, sessionId, promptRequestId, selection: input, purpose: rawPurpose = 'work' } = {}) {
    if (stopped()) return false;
    if (![requestId, sessionId, promptRequestId].every(id => typeof id === 'string' && OPAQUE.test(id))) return false;
    let selection, purpose; try { selection = normalizeSelection(input); purpose = purposeOf({ purpose: rawPurpose }); } catch { return false; }
    const t = checkedTime(now), requestKey = sha(requestId), r = state.reservations[requestKey];
    if (isLegacy(selection)) {
      if (r?.lateBound||r?.admissionStage==='closed-unsubmitted') return false;
      // Preserve the legacy unbound stream behavior, but prevent a standard
      // Work reservation already sent to legacy from being reassigned later.
      if (purpose === 'work' && r?.purpose === purpose && r.selection === null && r.grantId === null && !r.legacyBound) {
        const next = structuredClone(state); next.reservations[requestKey].legacyBound = true;
        try { commit(next); } catch { return false; }
      }
      return true;
    }
    const grant = activeGrant(selection, purpose, t);
    if (!grantUsable(grant, t) || !r || r.purpose !== purpose || r.admissionStage==='closed-unsubmitted') return false;
    const late = purpose === 'work' && r.selection === null && r.grantId === null && !r.legacyBound && !r.lateBound;
    if (!late && (r.grantId !== grant.id || !sameSelection(r.selection, selection))) return false;
    if (r.lateBound && (r.boundSessionId !== sessionId || r.boundPromptRequestId !== promptRequestId)) return false;
    const existing = state.bindings.find(b => b.sessionId === sessionId || b.requestKey === requestKey);
    if (existing) return existing.sessionId === sessionId && existing.requestKey === requestKey && existing.promptRequestId === promptRequestId && sameSelection(existing.selection, selection);
    // The late binding remains immutable even after native turn/end removes
    // the running binding; do not recreate a completed authorization.
    if (r.lateBound || state.bindings.length >= MAX_BINDINGS) return false;
    const next = structuredClone(state);
    if (late) Object.assign(next.reservations[requestKey], {selection, grantId: grant.id, lateBound:true, boundSessionId:sessionId, boundPromptRequestId:promptRequestId});
    next.bindings.push({ at: t, requestKey, sessionId, promptRequestId, selection, purpose, grantId: grant.id, turn: null });
    try { commit(next); return true; } catch { return false; }
  }
  function binding(sessionId) { const b = state.bindings.find(row => row.sessionId === sessionId); return b ? structuredClone(b) : null; }
  function claimSession(sessionId, turn) {
    if (!counter(turn) || !available) return false;
    const b = binding(sessionId); if (!b) return false;
    const r=state.reservations[b.requestKey];if(r?.admissionToken&&r.admissionStage!=='native-possible')return false;
    if (b.turn === turn) return true;
    if (b.turn !== null && b.turn !== turn) return false;
    const next = structuredClone(state); next.bindings.find(row => row.sessionId === sessionId).turn = turn;
    try { commit(next); return true; } catch { return false; }
  }
  function releaseSession(sessionId) {
    if (!binding(sessionId)) return true;
    if (!available) return false;
    const next = structuredClone(state); next.bindings = next.bindings.filter(b => b.sessionId !== sessionId);
    try { commit(next); return true; } catch { return false; }
  }
  // Hook-only evidence: the exact reservation and native session identity.
  // No model text, underlying provider exception, or post hoc inference.
  function recordDenial({requestKey, sessionId, code, managed} = {}) {
    if (!available || !HASH.test(requestKey ?? '') || !DENIAL_CODES.has(code) ||
        typeof sessionId !== 'string' || !OPAQUE.test(sessionId)) return false;
    const r = state.reservations[requestKey], b = binding(sessionId);
    if (!r?.grantId || !(b?.requestKey === requestKey ||
        managed?.managed === true && managed.grantId === r.grantId && managed.purpose === r.purpose &&
        sameSelection(managed.selection, r.selection) && typeof managed.requestId === 'string' && sha(managed.requestId) === requestKey &&
        (!r.lateBound || r.boundSessionId === sessionId))) return false;
    const next = structuredClone(state);
    next.reservations[requestKey].lastDenial = {code, at:checkedTime(now), sessionHash:sha(sessionId)};
    try { commit(next); return true; } catch { return false; }
  }
  function denial(requestId,sessionId) {
    if (!available || typeof requestId !== 'string' || !OPAQUE.test(requestId) || typeof sessionId !== 'string' || !OPAQUE.test(sessionId)) return null;
    const d=state.reservations[sha(requestId)]?.lastDenial;
    return d?.sessionHash === sha(sessionId) ? structuredClone(d) : null;
  }
  function denialCode(binding, selection) {
    if (!available) return 'binding-unverified';
    if (stopped()) return 'stopped';
    if (!binding || binding.turn === null) return 'binding-unverified';
    if (!sameSelection(binding.selection,selection)) return 'selection-mismatch';
    const grant=state.grants.find(g=>g.id===binding.grantId);
    if (!grant) return 'binding-unverified';
    if (grant.status==='revoked') return 'grant-revoked';
    const stamp=checkedTime(now);
    if (stamp>=grant.expiresAt) return 'grant-expired';
    if (dayOf(stamp)>=grant.day && today(grant,stamp)>=grant.maxCallsPerDay) return 'daily-limit';
    return null;
  }
  function authorizeCall({ selection: input, purpose: rawPurpose = 'work', callId, requestKey, sessionId, growthRunId } = {}) {
    if (stopped()) return false;
    let selection, purpose; try { selection = normalizeSelection(input); purpose = purposeOf({ purpose: rawPurpose }); } catch { return false; }
    const r=requestKey&&state.reservations[requestKey];if(r?.admissionToken&&r.admissionStage!=='native-possible')return false;
    let batchKey=null,batch=null;
    if(growthRunId!==undefined){
      if(purpose!=='growth'||typeof growthRunId!=='string'||!OPAQUE.test(growthRunId)||typeof callId!=='string'||!OPAQUE.test(callId))return false;
      batchKey=sha(growthRunId);batch=state.growthBatches[batchKey];
      const t=checkedTime(now);
      if(!batch||!activeGrowthBatch(batch,t)||!sameSelection(batch.selection,selection)||batch.consumedCalls>=batch.requiredCalls)return false;
      const h=sha(callId);
      if(Object.values(state.growthBatches).some(b=>b.callHashes.includes(h))||state.grants.some(g=>g.callIds.includes(h)))return false;
      if(isLegacy(selection)){
        if(batch.grantId!==null)return false;
        const next=structuredClone(state);next.growthBatches[batchKey].consumedCalls++;next.growthBatches[batchKey].callHashes.push(h);
        try{commit(next);audit('growth-batch-call-admitted',{runHash:batchKey,purpose});return true;}catch{return false;}
      }
    }
    if(isLegacy(selection))return true;
    if (callId !== undefined && (typeof callId !== 'string' || !OPAQUE.test(callId))) return false;
    const t = checkedTime(now), grant = activeGrant(selection, purpose, t), day = dayOf(t);
    if (!grant || day < grant.day || today(grant, t) >= grant.maxCallsPerDay) return false;
    if(purpose==='growth'){
      if(batch && (batch.grantId!==grant.id||batch.grantConfirmedAt!==grant.confirmedAt||batch.grantGeneration!==(grant.generation??0)||
          today(grant,t)+growthReserved(grant,t)>grant.maxCallsPerDay))return false;
      if(!batch && today(grant,t)+growthReserved(grant,t)>=grant.maxCallsPerDay)return false;
    }
    const callHash = callId === undefined ? null : sha(callId);
    // A repeated explicit call id cannot cause a second upstream send. Native
    // streams without call ids get a per-invocation id from the integration.
    if (callHash && (state.grants.some(g => g.callIds.includes(callHash)) || state.grants.reduce((n, g) => n + g.callIds.length, 0) >= CAPACITY)) return false;
    const next = structuredClone(state), target = next.grants.find(g => g.id === grant.id);
    if (day > target.day) { target.day = day; target.callsToday = 0; }
    target.callsToday++; if (callHash) target.callIds.push(callHash);
    if(batch){next.growthBatches[batchKey].consumedCalls++;next.growthBatches[batchKey].callHashes.push(callHash);}
    // A later successful admission on this exact turn supersedes an earlier
    // denial for terminal-cause reporting; never attribute unrelated failures.
    if (typeof sessionId === 'string' && binding(sessionId)?.requestKey === requestKey &&
        next.reservations[requestKey]?.lastDenial?.sessionHash === sha(sessionId)) delete next.reservations[requestKey].lastDenial;
    try { commit(next); audit('model-call-admitted', { grantId: target.id, purpose, callsToday: target.callsToday, day }); return true; }
    catch { return false; }
  }
  if (available) audit('registered-v3', { provider, model, maxSearchesPerWindow: limits.searches, maxTasksPerWindow: limits.tasks });
  return { nativeReviewBudget:true, autoModel: false, searchProvider: searchDefaults[0]??null, searchProviders, searchDefaults, searchStatus, searchAdmission, observeSearch, chatRoutes: Object.freeze([legacy]),
    allowChat(_key, input) { let ok = false; try { ok = available && isLegacy(normalizeSelection(input)); } catch {} audit('allowChat', { ok }); return ok; },
    snapshot, update, routes, costClass, isAuthorized, reserve, admissionState, workAdmissionReadback, markNativeSubmission, closeUnsubmitted, growthPreflight, reserveGrowthCalls, growthBatchStatus, releaseGrowthCalls, review, reviewAuthorized, search, bindSession, releaseSession, binding, claimSession, authorizeCall, denial, denialCode, recordDenial,
    // Public snapshot contains no raw ledger, credential or local path.
    get available() { return available; } };
}
export const createResearchBudget = createBudget;

function matchesPrompt(message, binding) {
  return message?.source?.kind === 'user' && message.source.rpcId === binding.promptRequestId ||
    message?.source?.kind === 'plugin:dsh-go-bridge' && message.source.plugin === 'dsh-go-bridge' && message.id === binding.promptRequestId;
}
function manualOwner(message) {
  return message?.source?.kind === 'user' && typeof message.source.rpcId === 'string' &&
    (!message.source.principal || message.source.principal.kind === 'owner');
}

/** Existing native hooks, only for a bound new-grant automatic Work session. */
export function apply(ctx, options = {}) {
  if (ctx.get?.('zyResearchBudget')) throw fail('duplicate-budget', '已有预算服务，拒绝同时加载第二实例');
  const budget = createBudget(options);
  ctx.provide('zyResearchBudget', budget);
  const manualTurns = new Map();
  // Bounded, per-turn native identities only (never message contents). Needed
  // when a managed automatic binding is missing/corrupt but a later real
  // manual owner turn may legitimately use the same Work session.
  const claimedTurns = new Map();
  const rememberClaim = (id, message, turn) => {
    let row = claimedTurns.get(id);
    if (!row || row.turn !== turn) {
      if (claimedTurns.size >= MAX_BINDINGS) claimedTurns.delete(claimedTurns.keys().next().value);
      row = { turn, ownerRpcIds: [], bridgeIds: [], reviewIds: [], reviewComplete:true, invalidReview:false, complete: true }; claimedTurns.set(id, row);
    }
    if (manualOwner(message)) { if (row.ownerRpcIds.length < 32) row.ownerRpcIds.push(message.source.rpcId); else row.complete = false; }
    if (message?.source?.kind === 'plugin:dsh-go-bridge' && message.source.plugin === 'dsh-go-bridge' && typeof message.id === 'string') { if (row.bridgeIds.length < 32) row.bridgeIds.push(message.id); else row.complete = false; }
    if (typeof message?.id === 'string' && message.id.startsWith('zy-review-')) {
      if (message.source?.kind !== 'plugin:dsh-go-bridge' || message.source.plugin !== 'dsh-go-bridge' ||
          message.source.form !== 'notice' || !REVIEW_NOTICE.test(message.id)) {
        row.invalidReview=true; return;
      }
      if (!row.reviewIds.includes(message.id)) {
        if (row.reviewIds.length < 32) row.reviewIds.push(message.id); else row.reviewComplete = false;
      }
    }
  };
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const sessionId = agent?.session?.id ?? agent?.id;
    if (typeof sessionId !== 'string' || !counter(turn)) return;
    rememberClaim(sessionId, message, turn);
    const binding = budget.binding(sessionId);
    if (!binding) return;
    if (matchesPrompt(message, binding)) {
      manualTurns.delete(sessionId);
      budget.claimSession(sessionId, turn);
    } else if (manualOwner(message) && binding.turn !== turn) {
      // A genuinely claimed separate owner turn must not inherit an old
      // autonomous grant. Keep the original pending binding for its prompt.
      manualTurns.set(sessionId, turn);
    }
  });
  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id, turn = event?.data?.turn;
    if (event?.type !== 'turn/end' || typeof sessionId !== 'string' || !counter(turn)) return;
    const binding = budget.binding(sessionId);
    if (binding?.turn === turn) budget.releaseSession(sessionId);
    if (manualTurns.get(sessionId) === turn) manualTurns.delete(sessionId);
    if (claimedTurns.get(sessionId)?.turn === turn) claimedTurns.delete(sessionId);
  });
  ctx.on('agent/disposed', ({ agent }) => { const id = agent?.session?.id ?? agent?.id; if (id) { manualTurns.delete(id); claimedTurns.delete(id); } });
  // Native workflow()/subagent can create genuine child sessions without
  // traversing the Muse task bridge. The immutable native parent chain
  // identifies derived Chat work; manual standard Work keeps its existing
  // native authorization. Never parse the user/model's JS to infer a route,
  // silently change models or create another ledger.
  async function nativeDelegationRoot(agent,signal){
    let header=agent?.session?.header;const seen=new Set();
    if(header?.origin!=='subagent'||typeof header.parentSession!=='string')return 'ordinary';
    for(let depth=0;depth<64;depth++){
      if(signal?.aborted||seen.has(header.id))return 'unknown';seen.add(header.id);
      const parentId=header.parentSession;
      if(!parentId)return ['dsh-go-companion','dsh-go-companion-full'].includes(header.agentPreset)?'chat':typeof header.agentPreset==='string'?'ordinary':'unknown';
      const live=ctx.get?.('sessions')?.get?.(parentId)??ctx.get?.('agents')?.get?.(parentId)?.session;
      if(live?.header?.id===parentId){
        header=live.header;
        if(!header.parentSession){const preset=ctx.get?.('agentPresets')?.presetForSession?.(live)??header.agentPreset;
          return ['dsh-go-companion','dsh-go-companion-full'].includes(preset)?'chat':typeof preset==='string'?'ordinary':'unknown';}
      }else{
        let stored;try{stored=await ctx.get?.('sessionPersistence')?.stat?.(parentId,{signal});}catch{return 'unknown';}
        if(stored?.header?.id!==parentId)return 'unknown';header=stored.header;
      }
    }
    return 'unknown';
  }
  ctx.on('llm/stream', (options, next) => {
    const sessionId = options?.sessionId;
    const child=typeof sessionId==='string'?ctx.get?.('agents')?.get?.(sessionId):null;
    if(child?.session?.header?.origin==='subagent'&&child.session.header.parentSession&&ctx.get?.('zyControlPolicy')?.enabled){
      return (async function*(){
        const root=await nativeDelegationRoot(child,options.signal);
        if(root==='ordinary'){yield* next();return;}
        const deny=()=>fail('model-budget-denied','原生后台子任务模型的工作用途授权、额度或主人来源不可核对，未发起请求。');
        if(root!=='chat'||options.signal?.aborted||ctx.get?.('agents')?.get?.(sessionId)!==child)throw deny();
        const current=child.model?.current?.();
        const actual={provider:options.provider,model:options.model,...(options.reasoningEffort===undefined?{}:{reasoningEffort:options.reasoningEffort})};
        if(!current||!budget.isAuthorized(current,{purpose:'work'})||!budget.isAuthorized(actual,{purpose:'work'}))throw deny();
        const requestId='native-child-'+sha(sessionId);
        if(await budget.reserve(requestId,{purpose:'work',selection:current})!==true||
          options.signal?.aborted||!budget.authorizeCall({selection:actual,purpose:'work',callId:randomUUID()}))throw deny();
        yield* next();
      })();
    }
    if (typeof sessionId !== 'string' || manualTurns.has(sessionId)) return next();
    const binding = budget.binding(sessionId);
    if (!binding) {
      const claimed = claimedTurns.get(sessionId);
      const controlledClaim = !!claimed && [...claimed.ownerRpcIds, ...claimed.bridgeIds].some(id => CONTROLLED_PROMPT.test(id));
      if (claimed?.reviewIds.length || claimed?.invalidReview) {
        return (async function* () {
          const deny = () => fail('model-budget-denied', '自动任务回报授权或次数不可核对，未发起模型请求');
          const genuineManual = row => row?.ownerRpcIds.some(id=>!CONTROLLED_PROMPT.test(id));
          // Real owner input shares the ordinary Chat turn. Do not create a
          // second automatic call or block the owner's request on stale review.
          if (claimedTurns.get(sessionId)!==claimed || options.signal?.aborted) throw deny();
          if (genuineManual(claimed)) { yield* next(); return; }
          if (!claimed.reviewComplete || claimed.invalidReview) throw deny();
          const lookup = ctx.get?.('zyResearchBudgetReviewLookup');
          if (typeof lookup !== 'function') throw deny();
          const ids = [...claimed.reviewIds].sort();
          let reviews;
          try { reviews = await lookup(sessionId, ids); } catch { throw deny(); }
          const current=claimedTurns.get(sessionId);
          if (current !== claimed || options.signal?.aborted) throw deny();
          if (genuineManual(current)) { yield* next(); return; }
          if (!current.reviewComplete || current.invalidReview || JSON.stringify([...current.reviewIds].sort()) !== JSON.stringify(ids)) throw deny();
          const selection = {provider:options.provider,model:options.model,...(options.reasoningEffort===undefined?{}:{reasoningEffort:options.reasoningEffort})};
          const legacy=budget.snapshot().legacy;
          const isLegacySelection=sel=>sameModel(sel,legacy) && (sel?.reasoningEffort===undefined || legacy.efforts.includes(sel.reasoningEffort));
          // The trusted index must return exactly every claimed notice.
          if (!Array.isArray(reviews) || reviews.length!==ids.length || options.signal?.aborted) throw deny();
          const byId=new Map();
          for (const row of reviews) {
            if (!exactKeys(row,['reviewId','requestId','taskId','selection','purpose']) || !ids.includes(row.reviewId) || byId.has(row.reviewId) ||
                !(sameSelection(row.selection,selection) || isLegacySelection(row.selection) && isLegacySelection(selection)) || !budget.reviewAuthorized(row.taskId,row.selection,
                {purpose:row.purpose,requestId:row.requestId,reviewId:row.reviewId,sessionId})) throw deny();
            byId.set(row.reviewId,row);
          }
          // One physical stream, even for several coalesced native notices.
          // Every purpose must still be approved; debit the lexically first
          // notice's purpose once. Different purposes never borrow authority.
          if (!budget.authorizeCall({selection,purpose:byId.get(ids[0]).purpose,callId:randomUUID()})) throw deny();
          yield* next();
        })();
      }
      // Manual Chat and unrelated Agent presets have no new-grant Work
      // binding. Avoid reading the task index on their first model call.
      let preset;
      try {
        const agent = ctx.get?.('agents')?.get(sessionId);
        if (agent?.session) preset = ctx.get?.('agentPresets')?.presetForSession(agent.session);
      } catch { /* unknown preset must not suppress exact managed lookup */ }
      if (typeof preset === 'string' && preset !== 'standard' && preset !== 'zy-analysis' && !controlledClaim) return next();
      // Optional trusted lookup of the existing task index for damaged-ledger
      // recovery; never filter every ordinary manually selected model.
      const lookup = ctx.get?.('zyResearchBudgetSessionLookup');
      if (!lookup && !controlledClaim) return next();
      return (async function* () {
        let managed;
        try { if (typeof lookup === 'function') managed = await lookup(sessionId); } catch { /* unknown is not evidence to filter ordinary manual work */ }
        if (managed?.managed === true) {
          const claimed = claimedTurns.get(sessionId);
          const original = typeof managed.promptRequestId === 'string' && (claimed?.ownerRpcIds.includes(managed.promptRequestId) || claimed?.bridgeIds.includes(managed.promptRequestId));
          const genuineManual = managed.terminal === true && typeof managed.promptRequestId === 'string' && claimed?.complete === true && !original && claimed.ownerRpcIds.some(id => id !== managed.promptRequestId);
          if (!genuineManual) {
            if (typeof managed.requestId === 'string') budget.recordDenial({requestKey:sha(managed.requestId),sessionId,code:'binding-unverified',managed});
            throw fail('budget-binding-unavailable', '受控工作授权绑定不可核对，未发起模型请求');
          }
        } else {
          // Exact claimed derived native Work prompt is positive automation
          // evidence even if both durable stores are unavailable. An ordinary
          // user message is not. Nonlegacy automated calls need a binding.
          const current = { provider: options.provider, model: options.model, ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }) };
          const legacy = budget.snapshot().legacy;
          const legacySelection = sameModel(current, legacy) && (current.reasoningEffort === undefined || legacy.efforts.includes(current.reasoningEffort));
          if (controlledClaim && (!budget.available || !legacySelection)) throw fail('budget-binding-unavailable', '自动工作授权无法核对，未发起模型请求');
        }
        yield* next();
      })();
    }
    return (async function* () {
      // Re-read the binding and grant at actual iteration time, not merely
      // when the stream object was created; no external request on denial.
      const fresh = budget.binding(sessionId);
      const selection = { provider: options.provider, model: options.model, ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }) };
      if (options.signal?.aborted) throw fail('model-budget-denied', '模型请求已中止，未发起模型请求');
      let reason=budget.denialCode(fresh,selection);
      if (reason || !budget.authorizeCall({ selection, purpose: fresh.purpose, callId: randomUUID(), requestKey:fresh.requestKey, sessionId })) {
        reason=reason || budget.denialCode(fresh,selection) || 'binding-unverified';
        if (fresh) budget.recordDenial({requestKey:fresh.requestKey,sessionId,code:reason});
        throw fail('model-budget-denied', '当前受控工作模型授权或次数不可用，未发起模型请求');
      }
      yield* next();
    })();
  });
  return budget;
}
