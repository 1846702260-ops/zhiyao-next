import * as defaultFs from 'node:fs';
import { dirname } from 'node:path';

const TTL_MS = 24 * 60 * 60 * 1000;
const LIMIT = 1000;

export class IdempotencyStoreError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'IdempotencyStoreError';
    this.idempotency = true;
    this.code = code;
    this.details = details;
  }
}

/**
 * Small persistent acceptance/receipt ledger for admin actions. Records only fingerprints,
 * safe plans and safe results — never request bodies, memory text or credentials.
 *
 * Failure semantics:
 * - A corrupt/unreadable receipt file is NOT treated as an empty ledger: the store stays
 *   degraded (read methods throw, side-effecting actions refuse) until the file is repaired
 *   or removed. Read-only admin sections never touch this store.
 * - begin/setPlan/finish must durably persist before the action proceeds/returns; write or
 *   rename failures throw instead of being swallowed. A failed finish leaves the on-disk
 *   in-flight plan intact so the caller can retry/reconcile instead of blindly replaying.
 * - In-flight entries are never pruned by TTL or capacity. Once done entries are pruned and
 *   the bounded limit is still full of unconfirmed in-flight entries, new side-effecting
 *   requests are refused with `idempotency-capacity`.
 */
export function createIdempotencyStore({ file, ttlMs = TTL_MS, limit = LIMIT, now = Date.now, fsOps = {} } = {}) {
  const io = { ...defaultFs, ...fsOps };
  const entries = new Map();
  let loaded = false;
  let loadError = null;
  let writeError = null;
  let chain = Promise.resolve();

  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

  function pruneInMemory() {
    const at = now();
    for (const [key, entry] of entries) {
      if (entry.state === 'done' && at - (entry.updatedAt ?? entry.startedAt ?? 0) > ttlMs) entries.delete(key);
    }
    while (entries.size > limit) {
      let oldestKey = null;
      let oldest = Infinity;
      for (const [key, entry] of entries) {
        if (entry.state !== 'done') continue;
        const stamp = entry.updatedAt ?? entry.startedAt ?? 0;
        if (stamp < oldest) { oldest = stamp; oldestKey = key; }
      }
      if (oldestKey === null) break;
      entries.delete(oldestKey);
    }
  }

  function entryProblem(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'entry 不是对象';
    if (typeof entry.action !== 'string' || !entry.action) return 'action 缺失';
    if (typeof entry.fingerprint !== 'string' || !entry.fingerprint) return 'fingerprint 缺失';
    if (entry.state !== 'in-flight' && entry.state !== 'done') return 'state 非法';
    if (entry.plan !== undefined && (entry.plan === null || typeof entry.plan !== 'object' || Array.isArray(entry.plan))) return 'plan 非法';
    if (entry.state === 'done' && (!entry.result || typeof entry.result !== 'object' || Array.isArray(entry.result))) return 'result 缺失';
    return null;
  }

  function loadOrRecover() {
    if (loaded && !loadError) return;
    let exists = false;
    let text = null;
    try { exists = io.existsSync(file); } catch (error) {
      loaded = true;
      loadError = `idempotency 记录无法检查：${error?.message ?? error}`;
      return;
    }
    if (exists) {
      try { text = io.readFileSync(file, 'utf8'); } catch (error) {
        loaded = true;
        loadError = `idempotency 记录读取失败：${error?.message ?? error}`;
        return;
      }
    }
    let raw = null;
    if (exists) {
      try { raw = JSON.parse(text); } catch (error) {
        loaded = true;
        loadError = `idempotency 记录文件不是有效 JSON：${error?.message ?? error}`;
        return;
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 1 || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
        loaded = true;
        loadError = 'idempotency 记录文件格式异常（需要 {v:1, entries:{...}}）';
        return;
      }
      const restored = new Map();
      for (const [key, entry] of Object.entries(raw.entries)) {
        const problem = entryProblem(entry);
        if (problem) {
          loaded = true;
          loadError = `idempotency 记录格式异常（${key}: ${problem}）`;
          return;
        }
        restored.set(key, entry);
      }
      entries.clear();
      for (const [key, entry] of restored) entries.set(key, entry);
    } else {
      entries.clear();
    }
    loaded = true;
    loadError = null;
    pruneInMemory();
  }

  async function persistSnapshot() {
    pruneInMemory();
    const snapshot = JSON.stringify({ v: 1, entries: Object.fromEntries(entries) });
    const run = chain.then(() => {
      const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      let fd = null;
      try {
        io.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        fd = io.openSync(tmp, 'w', 0o600);
        io.writeSync(fd, snapshot);
        io.fsyncSync(fd);
        io.closeSync(fd);
        fd = null;
        io.renameSync(tmp, file);
      } catch (error) {
        if (fd !== null) { try { io.closeSync(fd); } catch { /* ignore */ } }
        try { io.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        throw error;
      }
    });
    chain = run.catch(() => {});
    return run;
  }

  function assertReadable() {
    if (!loaded || loadError) loadOrRecover();
    if (loadError) throw new IdempotencyStoreError('idempotency-store-degraded', loadError, { degraded: true });
  }

  async function commit(key, apply) {
    assertReadable();
    const before = clone(entries.get(key));
    apply();
    try {
      await persistSnapshot();
      writeError = null;
    } catch (error) {
      if (before === undefined) entries.delete(key);
      else entries.set(key, before);
      writeError = `idempotency 记录写入失败：${error?.message ?? error}`;
      throw new IdempotencyStoreError('idempotency-persist-failed', writeError, { degraded: true, causeCode: error?.code });
    }
  }

  return {
    async ensureReady() {
      assertReadable();
      if (writeError) {
        try {
          await persistSnapshot();
          writeError = null;
        } catch (error) {
          writeError = `idempotency 记录不可写：${error?.message ?? error}`;
          throw new IdempotencyStoreError('idempotency-store-degraded', writeError, { degraded: true });
        }
      }
    },
    async health() {
      if (!loaded || loadError) loadOrRecover();
      let inFlight = 0;
      let done = 0;
      for (const entry of entries.values()) { if (entry.state === 'in-flight') inFlight += 1; else done += 1; }
      const reason = loadError ?? writeError;
      return {
        available: !reason, degraded: Boolean(reason), reason: reason ?? null,
        file: 'idempotency.json', entries: entries.size, inFlight, done, limit, ttlMs,
      };
    },
    async get(key) {
      assertReadable();
      return entries.get(key) ?? null;
    },
    async begin(key, { action, fingerprint }) {
      assertReadable();
      pruneInMemory();
      if (!entries.has(key) && entries.size >= limit) {
        let oldestDoneKey = null;
        let oldest = Infinity;
        for (const [entryKey, entry] of entries) {
          if (entry.state !== 'done') continue;
          const stamp = entry.updatedAt ?? entry.startedAt ?? 0;
          if (stamp < oldest) { oldest = stamp; oldestDoneKey = entryKey; }
        }
        if (oldestDoneKey !== null) entries.delete(oldestDoneKey);
      }
      if (!entries.has(key) && entries.size >= limit) {
        let inFlight = 0;
        for (const entry of entries.values()) if (entry.state === 'in-flight') inFlight += 1;
        throw new IdempotencyStoreError('idempotency-capacity', `幂等记录已达上限 ${limit} 且仍有 ${inFlight} 条未确认 in-flight；拒绝新的副作用请求，请先核对/处理未确认记录`, { degraded: true, limit, inFlight });
      }
      const entry = { action, fingerprint, state: 'in-flight', startedAt: now(), updatedAt: now() };
      await commit(key, () => { entries.set(key, entry); });
      return entry;
    },
    async setPlan(key, plan) {
      assertReadable();
      if (!entries.has(key)) throw new IdempotencyStoreError('idempotency-missing', '缺少幂等受理记录，已拒绝副作用操作', { degraded: true });
      await commit(key, () => {
        const entry = entries.get(key);
        entry.plan = clone(plan);
        entry.updatedAt = now();
      });
    },
    async finish(key, result) {
      assertReadable();
      if (!entries.has(key)) throw new IdempotencyStoreError('idempotency-missing', '缺少幂等受理记录，无法记录结果', { degraded: true });
      await commit(key, () => {
        const entry = entries.get(key);
        entry.state = 'done';
        entry.result = clone(result);
        entry.updatedAt = now();
        delete entry.plan;
      });
    },
    async remove(key) {
      assertReadable();
      if (!entries.has(key)) return;
      await commit(key, () => { entries.delete(key); });
    },
    async flush() { await chain; },
  };
}
