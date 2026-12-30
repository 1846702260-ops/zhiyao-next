// Durable, owner-scoped JSON store for zy-life business state.
//
// Business state (feed items, ideas, goals, schedule settings, run ledger) is NOT
// long-term memory: MemOS stays the single long-term memory source. This file only
// holds the operational records of the zy-life modules so they survive restarts.
//
// Isolation: each owner gets a separate file (`<DSH_HOME>/zy-life/<ownerKey>/state.json`),
// and every mutating call is serialized through an in-process queue so concurrent
// requests cannot interleave a stale snapshot.
import * as fsp from 'node:fs/promises';
import { createHash,randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const queues = new Map();

function serialized(key, operation) {
  const run = (queues.get(key) ?? Promise.resolve()).then(operation);
  const tail = run.then(() => {}, () => {});
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

export const ZY_STORE_VERSION = 1;

/** Normalize an owner identity into a filesystem-safe directory key. */
export function ownerKeyOf(owner) {
  const raw = typeof owner === 'string' && owner.trim() !== '' ? owner.trim() : 'owner';
  if (/^[a-z0-9_-]{1,32}$/i.test(raw)) return raw;
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

export function defaultStorePath({ owner = 'owner', home } = {}) {
  const root = home || process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return join(root, 'zy-life', ownerKeyOf(owner), 'state.json');
}

export function emptyDoc({ owner = 'owner', now = Date.now() } = {}) {
  return {
    v: ZY_STORE_VERSION,
    owner,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    feedInstruction: { text: '', version: 0, updatedAt: null },
    feedItems: [],
    ideas: [],
    goals: [],
    workLinks: [],
    // Durable private spaces use this same owner transaction log, not MemOS.
    spaces: [],
    spaceOperations: {},
    spaceWorkGrants: [],
    spaceVersions: {},
    richSpaceApps: {},
    spaceRevision: 0,
    spaceScopeId: null,
    schedule: {
      mode: 'off',
      enabled: false,
      emergencyStopped: false,
      stopReason: null,
      timeWindow: { startHour: 8, endHour: 23 },
      budget: { maxRemindersPerDay: 2, maxQueries: 5, maxReads: 3, maxRunsPerDay: 6, maxItemsPerRun: 5, maxModelUnitsPerDay: 0 },
      custom: { intervalMinutes: 120, maxRunsPerDay: 6, maxItemsPerRun: 5 },
      approvals: { paidModel: false, externalSideEffects: false, unattendedRun: false },
      // Independent background model for zy-life growth runs (provider/model only, never secrets).
      // null means "not configured" — growth runs must not fall back to the host default model.
      growthModelSelection: null,
      // Ideas autonomous discovery is opt-in and off by default (does not inherit feed mode).
      // refreshMinutes is an explicit independent wake condition after unchanged inputs.
      ideas: { enabled: false, refreshMinutes: 360 },
      proactivePreparation: { enabled: false, version: 0 },
      // Goal autonomy scheduler opt-in (independent of feed/ideas; off by default).
      goals: { enabled: false, lastGoalId: null },
      lastRunKind: null,
      kinds: {
        feed: { lastRunAt: null, lastResult: null },
        ideas: { lastRunAt: null, lastResult: null },
        goals: { lastRunAt: null, lastResult: null },
      },
      nextRunAt: null,
      lastRunAt: null,
      lastResult: null,
      runsToday: { date: null, count: 0, modelUnits: 0 },
    },
    runs: [],
    reservations: [],
    sources: [],
    // Idea feedback preferences (topic-level rejections / more-like signals) and signal fingerprint.
    ideaPreferences: { version: 0, rejectedTopics: [], moreLike: [] },
    ideaSignal: { fingerprint: null, lastRunAt: null, lastSkipAt: null },
    idem: {},
    counters: { feed: 0, idea: 0, goal: 0, work: 0, run: 0, reservation: 0, source: 0 },
  };
}

/** Coerce older/partial files onto the current shape without inventing content. */
function normalizeDoc(raw, { owner, now }) {
  const base = emptyDoc({ owner, now });
  if (raw === null || typeof raw !== 'object') return base;
  const doc = { ...base, ...raw };
  doc.feedInstruction = { ...base.feedInstruction, ...(raw.feedInstruction ?? {}) };
  doc.schedule = { ...base.schedule, ...(raw.schedule ?? {}) };
  doc.schedule.timeWindow = { ...base.schedule.timeWindow, ...(raw.schedule?.timeWindow ?? {}) };
  doc.schedule.budget = { ...base.schedule.budget, ...(raw.schedule?.budget ?? {}) };
  doc.schedule.custom = { ...base.schedule.custom, ...(raw.schedule?.custom ?? {}) };
  doc.schedule.approvals = { ...base.schedule.approvals, ...(raw.schedule?.approvals ?? {}) };
  doc.schedule.runsToday = { ...base.schedule.runsToday, ...(raw.schedule?.runsToday ?? {}) };
  doc.schedule.ideas = { enabled: false, refreshMinutes: 360, ...(raw.schedule?.ideas ?? {}) };
  const prep=raw.schedule?.proactivePreparation;
  doc.schedule.proactivePreparation={enabled:prep?.enabled===true&&Number.isSafeInteger(prep?.version)&&prep.version>0,version:Number.isSafeInteger(prep?.version)&&prep.version>=0?prep.version:0};
  doc.schedule.goals = { enabled: false, lastGoalId: null, ...(raw.schedule?.goals ?? {}) };
  doc.schedule.kinds = {
    feed: { lastRunAt: null, lastResult: null, ...(raw.schedule?.kinds?.feed ?? {}) },
    ideas: { lastRunAt: null, lastResult: null, ...(raw.schedule?.kinds?.ideas ?? {}) },
    goals: { lastRunAt: null, lastResult: null, ...(raw.schedule?.kinds?.goals ?? {}) },
  };
  doc.schedule.lastRunKind = raw.schedule?.lastRunKind ?? null;
  doc.ideaPreferences = { ...base.ideaPreferences, ...(raw.ideaPreferences ?? {}) };
  doc.ideaPreferences.rejectedTopics = Array.isArray(doc.ideaPreferences.rejectedTopics) ? doc.ideaPreferences.rejectedTopics : [];
  doc.ideaPreferences.moreLike = Array.isArray(doc.ideaPreferences.moreLike) ? doc.ideaPreferences.moreLike : [];
  doc.ideaSignal = { ...base.ideaSignal, ...(raw.ideaSignal ?? {}) };
  doc.counters = { ...base.counters, ...(raw.counters ?? {}) };
  for (const key of ['feedItems', 'ideas', 'goals', 'workLinks', 'runs', 'reservations', 'sources']) {
    if (!Array.isArray(doc[key])) doc[key] = [];
  }
  if (doc.idem === null || typeof doc.idem !== 'object' || Array.isArray(doc.idem)) doc.idem = {};
  doc.owner = owner;
  doc.v = ZY_STORE_VERSION;
  return doc;
}

/**
 * @param {{filePath?: string, owner?: string, home?: string, io?: typeof fsp, now?: () => number}} opts
 */
export function createZyStore({ filePath, owner = 'owner', home, io = fsp, now = Date.now } = {}) {
  const path = filePath ?? defaultStorePath({ owner, home });

  async function load() {
    let raw;
    try {
      raw = await io.readFile(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw Object.assign(new Error('zy-life state file is not valid JSON'), { code: 'zy/corrupt-store', status: 500 });
    }
    return parsed;
  }

  function verifyCommit(guard) {
    // This must be synchronous: the check immediately before rename is the
    // last local authority fence before the atomic file commit begins.
    if(!guard)return;
    const checked=guard();
    if(checked&&typeof checked.then==='function')throw new TypeError('commitGuard must verify synchronously');
    if(checked===false)throw Object.assign(new Error('owner intent no longer valid'),{code:'zy/owner-intent-revoked',status:409});
  }

  async function save(doc,commitGuard) {
    await io.mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    let owned=false;
    try{
      await io.writeFile(temporary, JSON.stringify(doc, null, 2), { mode: 0o600,flag:'wx' });
      owned=true;
      verifyCommit(commitGuard);
      await io.rename(temporary, path);
      owned=false;
    }catch(error){
      // A failed/revoked commit must not expose a constructed successful result.
      // Remove only the exclusively created temporary for this invocation,
      // never the existing state file or another request's temporary.
      if(owned)try{await (typeof io.unlink==='function'?io.unlink(temporary):fsp.unlink(temporary));}catch{}
      throw error;
    }
  }

  async function read() {
    const raw = await load();
    return normalizeDoc(raw, { owner, now: now() });
  }

  /** Apply a mutation against the latest persisted document; persist only when it returns normally. */
  async function mutate(fn, { commitIf, commitGuard, protectOwner = false } = {}) {
    return serialized(path, async () => {
      const raw = await load();
      if(protectOwner && raw && raw.owner !== owner) {
        throw Object.assign(new Error('owner scope mismatch'), { status: 403, code: 'zy/owner-scope' });
      }
      const doc = normalizeDoc(raw, { owner, now: now() });
      const result = await fn(doc);
      if(commitIf && !commitIf(result)) return result;
      verifyCommit(commitGuard);
      doc.revision = (doc.revision ?? 0) + 1;
      doc.updatedAt = now();
      await save(doc,commitGuard);
      return result;
    });
  }

  return { path, owner, read, mutate, load };
}
