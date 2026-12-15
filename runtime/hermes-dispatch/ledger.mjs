import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const FIXED_SYNTHETIC_DIRECTORY = 'synthetic://hermes/read-only-list';
export const FIXED_SYNTHETIC_JOB_KIND = 'hermes.synthetic.readonly';
export const FIXED_SYNTHETIC_JOB_LABEL =
  'Hermes synthetic list (2 fixed entries, read-only)';
export const DEFAULT_TICKET_TTL_MS = 30_000;
export const MAX_TICKET_TTL_MS = 120_000;

const FIXED_SYNTHETIC_ENTRIES = Object.freeze([
  Object.freeze({ name: 'alpha.txt', content: 'hermes-synthetic-alpha\n' }),
  Object.freeze({ name: 'beta.txt', content: 'hermes-synthetic-beta\n' }),
]);

export const FIXED_SYNTHETIC_FILES = FIXED_SYNTHETIC_ENTRIES;

export const FIXED_SYNTHETIC_MANIFEST_DIGEST = createHash('sha256')
  .update(
    JSON.stringify(
      FIXED_SYNTHETIC_FILES.map((entry) => ({
        name: entry.name,
        content: entry.content,
      })),
    ),
  )
  .digest('hex');

const TICKET_KIND = 'hermes.synthetic.approval-ticket';
const TICKET_RECORDS = new WeakMap();

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeAuthenticatedContext(value) {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  const transportId = value.transportId;
  const hostId = value.hostId;
  const sessionId = value.sessionId;
  const taskId = value.taskId;
  if (
    !isNonEmptyString(transportId) ||
    !isNonEmptyString(hostId) ||
    !isNonEmptyString(sessionId) ||
    !isNonEmptyString(taskId)
  ) {
    return null;
  }
  return Object.freeze({ transportId, hostId, sessionId, taskId });
}

function sameContext(a, b) {
  return (
    a.transportId === b.transportId &&
    a.hostId === b.hostId &&
    a.sessionId === b.sessionId &&
    a.taskId === b.taskId
  );
}

function runFixedSyntheticReadonlyList(fixturePath, handle) {
  let cancelled = false;
  const done = Promise.resolve().then(() => {
    if (cancelled) return { status: 'killed' };
    const entries = readdirSync(fixturePath, { withFileTypes: true });
    const names = entries.map(x => x.name).sort();
    if (entries.some(x => !x.isFile()) || names.join(',') !== 'alpha.txt,beta.txt') {
      return { status: 'failed', detail: 'Synthetic directory does not match scope' };
    }
    handle.append(JSON.stringify({ directory: FIXED_SYNTHETIC_DIRECTORY, files: names }));
    return { status: 'completed' };
  }).catch(() => ({ status: 'failed', detail: 'Synthetic listing unavailable' }));
  return { done, cancel() { cancelled = true; } };
}

function extractJobId(started) {
  if (isNonEmptyString(started)) {
    return started;
  }
  if (started !== null && typeof started === 'object') {
    for (const key of ['id', 'jobId', 'job_id']) {
      if (isNonEmptyString(started[key])) {
        return started[key];
      }
    }
  }
  return null;
}

function rejected(code) {
  return Object.freeze({ ok: false, code });
}


/// Explicit installation step for a new isolated ledger; never called on boot.
/// If a runtime ledger is lost, do not use this to resume its previous identity.
export function initializeHermesSyntheticLedger(ledgerPath) {
  if (!isNonEmptyString(ledgerPath) || ledgerPath === ':memory:') {
    throw new Error('PERSISTENT_LEDGER_PATH_REQUIRED');
  }
  mkdirSync(dirname(ledgerPath), { recursive: true });
  closeSync(openSync(ledgerPath, 'wx', 0o600));
  const db = new DatabaseSync(ledgerPath);
  try {
    db.exec(`
      CREATE TABLE hermes_synthetic_tickets (
        ticket_hash TEXT PRIMARY KEY,
        transport_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        manifest_digest TEXT NOT NULL,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        claimed_at INTEGER,
        claim_state TEXT NOT NULL,
        job_id TEXT
      );

      CREATE UNIQUE INDEX hermes_single_logical_task
        ON hermes_synthetic_tickets (host_id, session_id, task_id);
    `);
  } finally {
    db.close();
  }
}

class SqliteClaimLedger {
  #db;
  #closed;
  #insert;
  #select;
  #claim;
  #recordStarted;
  #markFailed;
  #path;
  #identity;

  constructor(ledgerPath) {
    if (!isNonEmptyString(ledgerPath) || ledgerPath === ':memory:') {
      throw new Error('PERSISTENT_LEDGER_PATH_REQUIRED');
    }

    const file = lstatSync(ledgerPath);
    if (!file.isFile() || file.size === 0) throw new Error('LEDGER_UNAVAILABLE');
    this.#path = ledgerPath;
    this.#identity = [file.dev, file.ino];
    this.#closed = false;
    this.#db = new DatabaseSync(ledgerPath);
    this.#db.exec('PRAGMA journal_mode = WAL;');
    this.#db.exec('PRAGMA synchronous = FULL;');
    this.#db.exec('PRAGMA busy_timeout = 5000;');


    this.#insert = this.#db.prepare(`
      INSERT INTO hermes_synthetic_tickets (
        ticket_hash, transport_id, host_id, session_id, task_id,
        manifest_digest, issued_at, expires_at, claim_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued')
    `);

    this.#select = this.#db.prepare(`
      SELECT ticket_hash, transport_id, host_id, session_id, task_id,
             manifest_digest, issued_at, expires_at, claimed_at, claim_state, job_id
      FROM hermes_synthetic_tickets
      WHERE ticket_hash = ?
    `);

    this.#claim = this.#db.prepare(`
      UPDATE hermes_synthetic_tickets
      SET claimed_at = ?, claim_state = 'claimed'
      WHERE ticket_hash = ? AND claimed_at IS NULL AND claim_state = 'issued'
    `);

    this.#recordStarted = this.#db.prepare(`
      UPDATE hermes_synthetic_tickets
      SET claim_state = 'started', job_id = ?
      WHERE ticket_hash = ? AND claim_state = 'claimed'
    `);

    this.#markFailed = this.#db.prepare(`
      UPDATE hermes_synthetic_tickets
      SET claim_state = 'start_failed'
      WHERE ticket_hash = ? AND claim_state = 'claimed'
    `);
  }

  #available() {
    if (this.#closed) return false;
    try {
      const f = lstatSync(this.#path);
      return f.isFile() && f.size > 0 &&
        f.dev === this.#identity[0] && f.ino === this.#identity[1];
    } catch {
      return false;
    }
  }

  #rollback() {
    try {
      this.#db.exec('ROLLBACK');
    } catch {
      // The original failure is reported as LEDGER_UNAVAILABLE.
    }
  }

  issue({ ticketHash, context, nowMs, expiresAt }) {
    if (!this.#available()) return false;
    try {
      this.#insert.run(
        ticketHash,
        context.transportId,
        context.hostId,
        context.sessionId,
        context.taskId,
        FIXED_SYNTHETIC_MANIFEST_DIGEST,
        nowMs,
        expiresAt,
      );
      return true;
    } catch {
      return false;
    }
  }

  claimTicket({ ticketHash, context, nowMs }) {
    if (!this.#available()) return { ok: false, code: 'LEDGER_UNAVAILABLE' };
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      const row = this.#select.get(ticketHash);

      if (row === undefined) {
        this.#rollback();
        return { ok: false, code: 'TICKET_UNKNOWN' };
      }

      const bindingMatches =
        row.transport_id === context.transportId &&
        row.host_id === context.hostId &&
        row.session_id === context.sessionId &&
        row.task_id === context.taskId &&
        row.manifest_digest === FIXED_SYNTHETIC_MANIFEST_DIGEST;

      if (!bindingMatches) {
        this.#rollback();
        return { ok: false, code: 'TICKET_SCOPE_MISMATCH' };
      }

      if (row.claimed_at !== null) {
        this.#rollback();
        return { ok: false, code: 'TICKET_ALREADY_USED' };
      }

      if (nowMs >= Number(row.expires_at)) {
        this.#rollback();
        return { ok: false, code: 'TICKET_EXPIRED' };
      }

      const changed = this.#claim.run(nowMs, ticketHash);
      if (Number(changed.changes) !== 1) {
        this.#rollback();
        return { ok: false, code: 'TICKET_ALREADY_USED' };
      }

      this.#db.exec('COMMIT');
      return { ok: true };
    } catch {
      this.#rollback();
      return { ok: false, code: 'LEDGER_UNAVAILABLE' };
    }
  }

  recordJobStarted(ticketHash, jobId) {
    if (!this.#available()) return false;
    try {
      const changed = this.#recordStarted.run(jobId, ticketHash);
      return Number(changed.changes) === 1;
    } catch {
      return false;
    }
  }

  markStartFailed(ticketHash) {
    try {
      this.#markFailed.run(ticketHash);
    } catch {
      // The ticket remains consumed even if this bookkeeping update is lost.
    }
  }

  close() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    try {
      this.#db.close();
    } catch {
      // Close is best-effort for shutdown and test cleanup.
    }
  }
}

class HermesSyntheticApprovalBridge {
  #bridgeId;
  #jobs;
  #ledger;
  #now;
  #defaultTtlMs;
  #maxTtlMs;
  #fixturePath;

  constructor(options) {
    if (options === null || typeof options !== 'object') {
      throw new Error('OPTIONS_REQUIRED');
    }
    if (
      options.jobs === null ||
      typeof options.jobs !== 'object' ||
      typeof options.jobs.start !== 'function'
    ) {
      throw new Error('JOBS_API_REQUIRED');
    }
    if (!isNonEmptyString(options.ledgerPath)) {
      throw new Error('PERSISTENT_LEDGER_PATH_REQUIRED');
    }

    const maxTtlMs = options.maxTtlMs ?? MAX_TICKET_TTL_MS;
    if (
      !Number.isSafeInteger(maxTtlMs) ||
      maxTtlMs <= 0 ||
      maxTtlMs > MAX_TICKET_TTL_MS
    ) {
      throw new Error('INVALID_MAX_TTL');
    }

    const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TICKET_TTL_MS;
    if (
      !Number.isSafeInteger(defaultTtlMs) ||
      defaultTtlMs <= 0 ||
      defaultTtlMs > maxTtlMs
    ) {
      throw new Error('INVALID_DEFAULT_TTL');
    }

    const fixturePath = options.fixturePath;
    if (!isNonEmptyString(fixturePath) || !lstatSync(fixturePath).isDirectory()) {
      throw new Error('FIXED_FIXTURE_PATH_REQUIRED');
    }
    this.#fixturePath = fixturePath;
    this.#bridgeId = randomUUID();
    this.#jobs = options.jobs;
    this.#ledger = new SqliteClaimLedger(options.ledgerPath);
    this.#now = typeof options.now === 'function' ? options.now : Date.now;
    this.#defaultTtlMs = defaultTtlMs;
    this.#maxTtlMs = maxTtlMs;
  }

  /**
   * In-process trusted App confirmation bridge entry point.
   *
   * Must only be called after the authenticated App layer has obtained explicit
   * user approval for the exact transport/host/session/task scope. It is not a
   * network endpoint and must not be exposed to model/tool-calling code.
   */
  issueApprovedTicket({ authenticatedContext, ttlMs } = {}) {
    const context = normalizeAuthenticatedContext(authenticatedContext);
    if (context === null) {
      throw new Error('INVALID_AUTHENTICATED_CONTEXT');
    }

    const effectiveTtlMs = ttlMs === undefined ? this.#defaultTtlMs : ttlMs;
    if (
      !Number.isSafeInteger(effectiveTtlMs) ||
      effectiveTtlMs <= 0 ||
      effectiveTtlMs > this.#maxTtlMs
    ) {
      throw new Error('INVALID_TICKET_TTL');
    }

    const nowMs = this.#now();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new Error('CLOCK_UNAVAILABLE');
    }

    const ticketHash = createHash('sha256')
      .update(randomBytes(32))
      .digest('hex');
    const expiresAt = nowMs + effectiveTtlMs;

    const issued = this.#ledger.issue({
      ticketHash,
      context,
      nowMs,
      expiresAt,
    });
    if (!issued) {
      throw new Error('LEDGER_UNAVAILABLE');
    }

    const ticket = Object.freeze({ kind: TICKET_KIND });
    TICKET_RECORDS.set(
      ticket,
      Object.freeze({
        bridgeId: this.#bridgeId,
        ticketHash,
        context,
        expiresAt,
        manifestDigest: FIXED_SYNTHETIC_MANIFEST_DIGEST,
      }),
    );
    return ticket;
  }

  /**
   * Executes the single fixed synthetic-list job only after an opaque ticket
   * minted by this bridge matches the authenticated context and the durable
   * ledger atomically records the claim.
   */
  async executeApprovedReadonlyList({ authenticatedContext, ticket } = {}) {
    const context = normalizeAuthenticatedContext(authenticatedContext);
    if (context === null) {
      return rejected('INVALID_CONTEXT');
    }

    const record =
      ticket !== null &&
      (typeof ticket === 'object' || typeof ticket === 'function')
        ? TICKET_RECORDS.get(ticket)
        : undefined;

    if (record === undefined || record.bridgeId !== this.#bridgeId) {
      return rejected('INVALID_TICKET');
    }

    if (record.manifestDigest !== FIXED_SYNTHETIC_MANIFEST_DIGEST) {
      return rejected('MANIFEST_MISMATCH');
    }

    if (!sameContext(record.context, context)) {
      return rejected('TICKET_SCOPE_MISMATCH');
    }

    const nowMs = this.#now();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      return rejected('CLOCK_UNAVAILABLE');
    }

    const claim = this.#ledger.claimTicket({
      ticketHash: record.ticketHash,
      context,
      nowMs,
    });
    if (!claim.ok) {
      return rejected(claim.code);
    }

    let started;
    try {
      started = await this.#jobs.start({
        owner: context.sessionId,
        kind: FIXED_SYNTHETIC_JOB_KIND,
        label: FIXED_SYNTHETIC_JOB_LABEL,
        run: (handle) => runFixedSyntheticReadonlyList(this.#fixturePath, handle),
      });
    } catch {
      this.#ledger.markStartFailed(record.ticketHash);
      return rejected('JOB_START_FAILED');
    }

    const jobId = extractJobId(started);
    if (jobId === null) {
      this.#ledger.markStartFailed(record.ticketHash);
      return rejected('JOB_ID_MISSING');
    }

    const recorded = this.#ledger.recordJobStarted(record.ticketHash, jobId);
    if (!recorded) {
      return Object.freeze({
        ok: false,
        code: 'JOB_STARTED_LEDGER_RECORD_FAILED',
        jobId,
        taskId: context.taskId,
      });
    }

    return Object.freeze({
      ok: true,
      jobId,
      taskId: context.taskId,
    });
  }

  close() {
    this.#ledger.close();
  }
}

export function createHermesSyntheticApprovalBridge(options) {
  return new HermesSyntheticApprovalBridge(options);
}
