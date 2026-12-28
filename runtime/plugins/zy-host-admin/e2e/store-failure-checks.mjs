#!/usr/bin/env node
// Small negative evidence for the durable acceptance ledger. Prepare an isolated host whose
// <DSH_HOME>/zy-host-admin/idempotency.json is corrupt, start it, then run this script:
//   node e2e/store-failure-checks.mjs --base=http://127.0.0.1:3098 \
//     --token-file=<base>/run/.launch_token --dsh-home=<base>/run/dsh-home \
//     --memos-url=http://127.0.0.1:18998 --out-dir=<base>/run/evidence/review
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--([^=]+)=(.*)$/.exec(arg);
  return match ? [match[1], match[2]] : [arg.replace(/^--/, ''), 'true'];
}));
const pluginDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const runDir = path.resolve(pluginDir, '../../../../zy-host-admin-e2e/run');
const base = (args.base || 'http://127.0.0.1:3098').replace(/\/+$/, '');
const tokenFile = args['token-file'] || path.join(runDir, '.launch_token');
const dshHome = args['dsh-home'] || path.join(runDir, 'dsh-home');
const memosUrl = (args['memos-url'] || 'http://127.0.0.1:18998').replace(/\/+$/, '');
const outDir = args['out-dir'] || path.join(runDir, 'evidence', 'review');
const token = readFileSync(tokenFile, 'utf8').trim();
const runTag = Date.now().toString(36);
const ledgerPath = path.join(dshHome, 'zy-host-admin', 'idempotency.json');
const backupDir = path.join(dshHome, 'zy-host-admin', 'backups');
const checks = [];
const evidence = { runTag, startedAt: new Date().toISOString(), base, ledgerPath: '<DSH_HOME>/zy-host-admin/idempotency.json', metrics: {} };

mkdirSync(outDir, { recursive: true });
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  if (!ok) console.error(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  else console.log(`✓ ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(cookie, pathname, { method = 'GET', body, headers = {} } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(base + pathname, {
    method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual', signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: response.status, data, text };
}
async function act(cookie, action, payload) {
  return call(cookie, '/zy-admin/api/actions', {
    method: 'POST', body: { action, ...payload },
    headers: { origin: base, 'sec-fetch-site': 'same-origin' },
  });
}
async function memos(pathname, { method = 'GET', body } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(memosUrl + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: response.status, data, text };
}
function backupDirs() {
  return existsSync(backupDir) ? readdirSync(backupDir).filter((name) => name.startsWith('bk-')) : [];
}

let exitCode = 0;
try {
  const login = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
  const cookie = login.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
  check('owner login on host restarted with corrupt ledger', login.status === 303 && cookie.length > 0, `status=${login.status}`);

  const overview = await call(cookie, '/zy-admin/api/overview');
  const ledgerHealth = overview.data?.data?.health?.idempotency;
  check('overview exposes degraded idempotency health instead of treating it as empty',
    overview.status === 200 && ledgerHealth?.status === 'degraded' && typeof ledgerHealth?.reason === 'string' && ledgerHealth.reason.length > 0,
    JSON.stringify(ledgerHealth ?? null));
  evidence.metrics.health = ledgerHealth ?? null;

  const backupRead = await call(cookie, '/zy-admin/api/backup');
  check('read-only backup page keeps working while ledger is degraded', backupRead.status === 200 && Array.isArray(backupRead.data?.data?.recentBackups));
  const memoryRead = await call(cookie, '/zy-admin/api/memory?list=1&limit=20');
  check('read-only memory list keeps working while ledger is degraded', memoryRead.status === 200 && memoryRead.data?.data?.listLoaded === true);

  const health = await memos('/api/v1/health');
  const namespace = health.data?.namespace ?? {};
  const traceId = `tr_store_corrupt_${runTag}`;
  const imported = await memos('/api/v1/import', {
    method: 'POST',
    body: {
      version: 1, exportedAt: Date.now(),
      traces: [{
        id: traceId, ownerAgentKind: namespace.agentKind, ownerProfileId: namespace.profileId,
        episodeId: `ep_${traceId}`, sessionId: `session-${traceId}`, ts: Date.now(), turnId: 1,
        userText: 'store failure synthetic memory', agentText: 'unchanged if refused', summary: 'store failure synthetic memory', tags: ['store-failure'],
      }],
      policies: [], worldModels: [], skills: [],
    },
  });
  check('synthetic target memory imported for refusal checks', imported.status === 200 && imported.data?.imported === 1, JSON.stringify(imported.data ?? imported.text?.slice(0, 120)));
  const detail = await call(cookie, `/zy-admin/api/memory?detail=${encodeURIComponent(traceId)}`);
  const version = detail.data?.data?.entry?.version;
  const memoryEntry = detail.data?.data?.entry;

  const dirsBefore = backupDirs();
  const backupRequestId = `store-corrupt-backup-${runTag}`;
  const refusedBackup = await act(cookie, 'backup.create', { requestId: backupRequestId, kinds: ['config', 'sessions', 'zy-life'] });
  check('backup.create is refused with explicit degraded ledger error before creating anything',
    refusedBackup.status === 503 && refusedBackup.data?.error?.code === 'idempotency-store-degraded' && refusedBackup.data?.error?.degraded === true,
    `status=${refusedBackup.status} code=${refusedBackup.data?.error?.code}`);
  await sleep(200);
  check('no backup directory was created by the refused request', backupDirs().length === dirsBefore.length, `${dirsBefore.length}->${backupDirs().length}`);

  const refusedDelete = await act(cookie, 'memory.delete', { requestId: `store-corrupt-delete-${runTag}`, id: traceId, expectedVersion: version, confirm: true });
  const refusedUpdate = await act(cookie, 'memory.update', { requestId: `store-corrupt-update-${runTag}`, id: traceId, expectedVersion: version, patch: { summary: 'must-not-apply' } });
  check('memory.delete/update are refused while ledger is degraded',
    refusedDelete.status === 503 && refusedDelete.data?.error?.code === 'idempotency-store-degraded'
    && refusedUpdate.status === 503 && refusedUpdate.data?.error?.code === 'idempotency-store-degraded',
    `delete=${refusedDelete.status}/${refusedDelete.data?.error?.code} update=${refusedUpdate.status}/${refusedUpdate.data?.error?.code}`);
  const afterRefusal = await call(cookie, `/zy-admin/api/memory?detail=${encodeURIComponent(traceId)}`);
  check('memory content/version was not modified by the refused writes',
    afterRefusal.status === 200 && afterRefusal.data?.data?.entry?.summary === memoryEntry?.summary && afterRefusal.data?.data?.entry?.version === version);
  evidence.metrics.refused = {
    backup: { status: refusedBackup.status, code: refusedBackup.data?.error?.code },
    delete: { status: refusedDelete.status, code: refusedDelete.data?.error?.code },
    update: { status: refusedUpdate.status, code: refusedUpdate.data?.error?.code },
    backupsBefore: dirsBefore.length, backupsAfter: backupDirs().length,
  };

  const backupList = await call(cookie, '/zy-admin/api/backup');
  const latestBackup = backupList.data?.data?.recentBackups?.[0]?.id;
  const verify = await act(cookie, 'backup.verify', { requestId: `store-corrupt-verify-${runTag}`, id: latestBackup });
  check('pure read-only action backup.verify still succeeds while ledger is degraded',
    verify.status === 200 && verify.data?.readback?.verification?.ok === true,
    `backup=${latestBackup ?? 'none'} status=${verify.status}`);
  evidence.metrics.pureVerify = { status: verify.status, ok: verify.data?.readback?.verification?.ok === true };

  // Repair the ledger by removing the corrupt file; the running store must recover without restart.
  rmSync(ledgerPath, { force: true });
  const recovered = await act(cookie, 'backup.create', { requestId: backupRequestId, kinds: ['config', 'sessions', 'zy-life'] });
  check('same requestId succeeds after repairing the corrupt ledger without restarting the host',
    recovered.status === 200 && /^bk-/.test(recovered.data?.readback?.backup?.id ?? ''),
    `status=${recovered.status} code=${recovered.data?.error?.code}`);
  check('exactly one backup directory was created after recovery', backupDirs().length === dirsBefore.length + 1, `${dirsBefore.length}->${backupDirs().length}`);
  const overviewAfter = await call(cookie, '/zy-admin/api/overview');
  check('overview reports healthy idempotency ledger after repair', overviewAfter.data?.data?.health?.idempotency?.status === 'healthy', JSON.stringify(overviewAfter.data?.data?.health?.idempotency ?? null));
  evidence.metrics.recovered = {
    status: recovered.status, backupId: recovered.data?.readback?.backup?.id ?? null,
    backupsBefore: dirsBefore.length, backupsAfter: backupDirs().length,
    health: overviewAfter.data?.data?.health?.idempotency?.status ?? null,
  };

  await memos(`/api/v1/traces/${encodeURIComponent(traceId)}`, { method: 'DELETE' });
} catch (error) {
  check('store failure script completed without exception', false, error?.message ?? String(error));
  console.error(error?.stack ?? error);
  exitCode = 1;
} finally {
  const failed = checks.filter((entry) => !entry.ok).length;
  evidence.total = checks.length;
  evidence.passed = checks.length - failed;
  evidence.failed = failed;
  evidence.checks = checks;
  evidence.finishedAt = new Date().toISOString();
  const file = path.join(outDir, `store-failure-${runTag}.json`);
  writeFileSync(file, JSON.stringify(evidence, null, 2), { mode: 0o600 });
  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} — ${checks.length - failed}/${checks.length} checks evidence=${file}`);
  if (failed > 0) process.exitCode = 1;
  else process.exitCode = exitCode;
}
