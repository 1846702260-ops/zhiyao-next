import { readFileSync, mkdirSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const TTL_MS = 24 * 60 * 60 * 1000;
const LIMIT = 1000;

/**
 * Small persistent acceptance/receipt store for admin actions. Records only fingerprints,
 * safe plans and safe results — never request bodies, memory text or credentials.
 * Writes are serialized and atomic (tmp + rename); a crash can lose only the last write.
 */
export function createIdempotencyStore({ file, ttlMs = TTL_MS, limit = LIMIT, now = Date.now } = {}) {
  const entries = new Map();
  let loaded = false;
  let chain = Promise.resolve();

  function prune() {
    const at = now();
    for (const [key, entry] of entries) {
      if (at - (entry.updatedAt ?? entry.startedAt ?? 0) > ttlMs) entries.delete(key);
    }
    while (entries.size > limit) {
      let oldestKey = null;
      let oldest = Infinity;
      for (const [key, entry] of entries) {
        const stamp = entry.updatedAt ?? entry.startedAt ?? 0;
        if (stamp < oldest) { oldest = stamp; oldestKey = key; }
      }
      if (oldestKey === null) break;
      entries.delete(oldestKey);
    }
  }

  function load() {
    if (loaded) return;
    loaded = true;
    try {
      if (!existsSync(file)) return;
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (raw?.v !== 1 || !raw.entries || typeof raw.entries !== 'object') return;
      for (const [key, entry] of Object.entries(raw.entries)) {
        if (entry && typeof entry === 'object') entries.set(key, entry);
      }
    } catch { /* corrupt store starts empty; reconcile protects side effects */ }
    prune();
  }

  function persist() {
    prune();
    const snapshot = JSON.stringify({ v: 1, entries: Object.fromEntries(entries) });
    chain = chain.then(async () => {
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        writeFileSync(tmp, snapshot, { mode: 0o600 });
        renameSync(tmp, file);
      } catch { /* persistence failure is surfaced by readback/reconcile, not by logging content */ }
    }).catch(() => {});
    return chain;
  }

  return {
    async get(key) { load(); return entries.get(key) ?? null; },
    async begin(key, { action, fingerprint }) {
      load();
      const entry = { action, fingerprint, state: 'in-flight', startedAt: now(), updatedAt: now() };
      entries.set(key, entry);
      await persist();
      return entry;
    },
    async setPlan(key, plan) {
      load();
      const entry = entries.get(key);
      if (!entry) return;
      entry.plan = plan;
      entry.updatedAt = now();
      await persist();
    },
    async finish(key, result) {
      load();
      const entry = entries.get(key);
      if (!entry) return;
      entry.state = 'done';
      entry.result = result;
      entry.updatedAt = now();
      delete entry.plan;
      await persist();
    },
    async remove(key) {
      load();
      entries.delete(key);
      await persist();
    },
    async flush() { await chain; },
  };
}
