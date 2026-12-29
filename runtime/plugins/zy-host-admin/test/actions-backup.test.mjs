import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  BACKUP_KINDS, BackupError, backupRoot, createBackup, preflightRestore,
  restoreIsolated, verifyBackup, backupArchiveStream, backupSummary, readBackupSummary, readAudit,
} from '../lib/backup.js';
import { actionFingerprint, runAction } from '../lib/actions.js';
import { createIdempotencyStore } from '../lib/idempotency.js';
import { traceVersion } from '../lib/sections.js';
import { createStreamRedactor } from '../lib/redact.js';

const SECRETS = {
  yamlKey: 'sk-labSYNTHETICKEY1234567890',
  yamlPassword: 'lab-password-123',
  bearer: 'lab.bearer.token.123456',
  sessionToken: 'ghp_SYNTHETICTOKEN1234567890abcdef',
  sessionPassword: 'lab-session-secret',
  zySecret: 'lab-zylife-secret',
  traceToken: 'sk-labTRACEKEY1234567890',
  credentials: 'do-not-copy-credential',
  launch: 'lab-fixed-launch-token-123456',
  memosConfig: 'memos-config-token-123456',
  foreign: 'foreign-only-memory-marker',
};

async function fixtureHome() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'zy-admin-home-'));
  await mkdir(path.join(home, 'profiles', 'lab'), { recursive: true });
  await mkdir(path.join(home, 'sessions', 'ws'), { recursive: true });
  await mkdir(path.join(home, 'zy-life', 'owner'), { recursive: true });
  await mkdir(path.join(home, 'memos-home'), { recursive: true });
  await writeFile(path.join(home, 'profiles', 'lab', 'package.json'), JSON.stringify({ name: 'lab-profile' }));
  await writeFile(path.join(home, 'profiles', 'lab', 'cordis.patch.yml'), [
    '- id: llm',
    `  apiKey: "${SECRETS.yamlKey}"`,
    `  password: ${SECRETS.yamlPassword}`,
    '  headers:',
    `    Authorization: "Bearer ${SECRETS.bearer}"`,
    `  model: keep-this-model-name`,
    '',
  ].join('\n'));
  await writeFile(path.join(home, 'profiles', 'lab', 'cordis.yml'), '[]\n');
  await writeFile(path.join(home, 'sessions', 'ws', 'session.jsonl'), `${JSON.stringify({ type: 'user/message', text: `ghp ${SECRETS.sessionToken}`, password: SECRETS.sessionPassword })}\n{"type":"assistant/message","text":"hello"}\n`);
  await writeFile(path.join(home, 'zy-life', 'owner', 'state.json'), JSON.stringify({ ideas: [], note: `secret=${SECRETS.zySecret}`, keep: 'visible-value' }));
  await writeFile(path.join(home, '.credentials.yaml'), `SECRET: ${SECRETS.credentials}\n`);
  await writeFile(path.join(home, 'launch.env'), `DSH_FIXED_LAUNCH_TOKEN=${SECRETS.launch}\n`);
  await writeFile(path.join(home, 'memos-home', 'config.yaml'), `token: ${SECRETS.memosConfig}\n`);
  return home;
}

function fakeMemos({ namespace = { agentKind: 'lab-agent', profileId: 'lab-profile' }, traces = [], auth = false, tombstones = [] } = {}) {
  return {
    async get(pathname) {
      if (pathname === '/api/v1/health') return { ok: true, status: 200, data: { version: 'test', namespace, paths: {} } };
      if (auth) return { ok: false, status: 401, code: 'unauthenticated', error: 'login required' };
      if (pathname === '/api/v1/owner-memory/forgotten') return {ok:true,status:200,data:{tombstones}};
      if (pathname === '/api/v1/overview') return { ok: true, status: 200, data: { traces: traces.length, episodes: traces.length, skills: { total: 0 }, policies: { total: 0 }, worldModels: 0 } };
      if (pathname.startsWith('/api/v1/traces?')) {
        const url = new URL(pathname, 'http://local');
        const filter = traces.filter((trace) => trace.ownerAgentKind === url.searchParams.get('ownerAgentKind') && trace.ownerProfileId === url.searchParams.get('ownerProfileId'));
        const limit = Number(url.searchParams.get('limit') ?? 50);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const page = filter.slice(offset, offset + limit);
        return { ok: true, status: 200, data: { traces: page, total: filter.length, nextOffset: offset + limit < filter.length ? offset + limit : null } };
      }
      return { ok: false, status: 404, error: 'not found' };
    },
  };
}

async function allBackupText(dir) {
  let text = '';
  for (const name of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue;
    text += await readFile(path.join(name.parentPath ?? name.path, name.name), 'utf8');
  }
  return text;
}

test('redactor handles YAML/JSON/env secrets, tokens and PEM blocks', () => {
  const input = [
    `apiKey: "${SECRETS.yamlKey}"`,
    `password: ${SECRETS.yamlPassword}`,
    `GITHUB_TOKEN=${SECRETS.sessionToken}`,
    `Authorization: Bearer ${SECRETS.bearer}`,
    '-----BEGIN PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAexamplekeybody',
    '-----END PRIVATE KEY-----',
    'keep: visible',
  ].join('\n');
  const redactor = createStreamRedactor();
  const out = Buffer.concat([redactor.push(Buffer.from(input.slice(0, 30))), redactor.push(Buffer.from(input.slice(30))), redactor.end()]).toString('utf8');
  for (const secret of [SECRETS.yamlKey, SECRETS.yamlPassword, SECRETS.sessionToken, SECRETS.bearer, 'MIIEowIBAAKCAQEAexamplekeybody']) {
    assert.ok(!out.includes(secret), `secret must be redacted: ${secret}`);
  }
  assert.ok(out.includes('keep: visible'));
  assert.ok(out.includes('<redacted>') || out.includes('REDACTED'));

  // Redaction must not corrupt JSON structure or mask numeric usage counters.
  const jsonLine = JSON.stringify({
    usage: { inputTokens: 820, outputTokens: 260, totalTokens: 1080, cacheReadTokens: 0, maxTokens: 4096 },
    note: `token=${SECRETS.traceToken}`,
  });
  const redactedJson = createStreamRedactor();
  const jsonOut = Buffer.concat([redactedJson.push(Buffer.from(jsonLine)), redactedJson.end()]).toString('utf8');
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.usage.inputTokens, 820);
  assert.equal(parsed.usage.outputTokens, 260);
  assert.equal(parsed.usage.totalTokens, 1080);
  assert.equal(parsed.usage.cacheReadTokens, 0);
  assert.equal(parsed.usage.maxTokens, 4096);
  assert.ok(!jsonOut.includes(SECRETS.traceToken));
  const numericSecret = createStreamRedactor();
  const numericOut = Buffer.concat([numericSecret.push(Buffer.from('{"password": 12345, "keep": "value"}')), numericSecret.end()]).toString('utf8');
  assert.equal(JSON.parse(numericOut).password, '<redacted>');
  assert.equal(JSON.parse(numericOut).keep, 'value');
});

test('backup streams, redacts known secrets, scopes MemOS to the trusted subject, verifies and restores isolated layout', async () => {
  const home = await fixtureHome();
  const traces = [
    { id: 'tr_lab_1', ownerAgentKind: 'lab-agent', ownerProfileId: 'lab-profile', episodeId: 'ep1', sessionId: 's1', ts: Date.now(), turnId: 1, userText: `note token=${SECRETS.traceToken}`, agentText: 'owned answer', summary: 'owned trace', tags: ['lab'] },
    { id: 'tr_lab_2', ownerAgentKind: 'lab-agent', ownerProfileId: 'lab-profile', episodeId: 'ep2', sessionId: 's2', ts: Date.now(), turnId: 1, userText: 'second', agentText: 'second answer', summary: 'second owned trace', tags: ['lab'] },
    { id: 'tr_foreign_1', ownerAgentKind: 'lab-agent', ownerProfileId: 'other-profile', episodeId: 'ep3', sessionId: 's3', ts: Date.now(), turnId: 1, userText: SECRETS.foreign, agentText: 'foreign answer', summary: SECRETS.foreign, tags: [] },
  ];
  const memos = fakeMemos({ traces });
  const ctx = { dshHome: home, memos, config: {} };

  const summary = await backupSummary(ctx);
  assert.equal(summary.data.memos.available, true);
  assert.equal(summary.data.recentBackups.length, 0);

  const created = await createBackup(ctx, { kinds: [...BACKUP_KINDS] });
  assert.match(created.id, /^bk-\d{8}-\d{6}-[a-f0-9]{6}$/);
  const dir = path.join(backupRoot(home), created.id);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.scope, { agentKind: 'lab-agent', profileId: 'lab-profile' });
  assert.deepEqual(manifest.redaction.rules.length > 0, true);
  const paths = manifest.files.map((file) => file.path);
  assert.ok(paths.includes('files/config/profiles/lab/cordis.patch.yml'));
  assert.ok(paths.includes('files/config/profiles/lab/package.json'));
  assert.ok(paths.includes('files/sessions/ws/session.jsonl'));
  assert.ok(paths.includes('files/zy-life/owner/state.json'));
  assert.ok(paths.includes('files/memory/memos-export.json'));
  assert.ok(!paths.some((file) => /\.credentials|launch\.env|memos-home/.test(file)));

  const backupText = await allBackupText(dir);
  for (const [name, secret] of Object.entries(SECRETS)) {
    if (name === 'foreign') continue;
    assert.ok(!backupText.includes(secret), `${name} plaintext leaked into backup`);
  }
  assert.ok(backupText.includes('keep-this-model-name'));
  assert.ok(backupText.includes('visible-value'));
  assert.ok(backupText.includes('<redacted>') || backupText.includes('REDACTED'));

  const exported = JSON.parse(await readFile(path.join(dir, 'files/memory/memos-export.json'), 'utf8'));
  assert.deepEqual(exported.scope, { agentKind: 'lab-agent', profileId: 'lab-profile' });
  assert.deepEqual(exported.traces.map((trace) => trace.id).sort(), ['tr_lab_1', 'tr_lab_2']);
  assert.ok(!JSON.stringify(exported).includes(SECRETS.foreign), 'foreign owner trace must not be exported');
  assert.ok(!JSON.stringify(exported).includes(SECRETS.traceToken), 'trace secret text must be redacted');
  assert.equal(exported.count, 2);

  const verified = await verifyBackup(ctx, created.id);
  assert.equal(verified.ok, true);
  assert.equal(verified.sha256sumsConsistent, true);
  assert.equal(verified.checked, manifest.files.length);

  const tamperTarget = path.join(dir, 'files/zy-life/owner/state.json');
  const original = readFileSync(tamperTarget);
  writeFileSync(tamperTarget, Buffer.concat([original, Buffer.from(' ')]));
  const tampered = await verifyBackup(ctx, created.id);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.failures.some((failure) => failure.reason === 'checksum-mismatch'));
  writeFileSync(tamperTarget, original);

  const preflight = await preflightRestore(ctx, created.id);
  assert.equal(preflight.ok, true);
  assert.equal(preflight.differences.unchanged, 2);
  assert.equal(preflight.differences.changed, 3, 'redacted files differ from raw live files');
  assert.match(preflight.redactionNote ?? '', /脱敏/);
  assert.equal(preflight.memory.backupCounts.traces, 2);
  assert.equal(preflight.memory.liveCounts.traces, 2);

  const restored = await restoreIsolated(ctx, created.id);
  assert.equal(restored.ok, true);
  assert.equal(restored.restoredFiles, manifest.files.length);
  assert.equal(restored.verifiedFiles, manifest.files.length);
  assert.ok(existsSync(path.join(restored.dshHome, 'profiles/lab/cordis.patch.yml')));
  assert.ok(existsSync(path.join(restored.dshHome, 'sessions/ws/session.jsonl')));
  assert.ok(existsSync(path.join(restored.dshHome, 'zy-life/owner/state.json')));
  assert.ok(existsSync(restored.memoryExport));
  assert.ok(existsSync(path.join(restored.restoreDir, '.complete.json')));
  assert.ok(existsSync(path.join(restored.restoreDir, 'restore-plan.json')));
  assert.ok(existsSync(path.join(restored.restoreDir, 'manifest.json')));
  assert.ok(existsSync(path.join(restored.restoreDir, 'SHA256SUMS')));
  const restoredState = readFileSync(path.join(restored.dshHome, 'zy-life/owner/state.json'), 'utf8');
  assert.ok(restoredState.includes('visible-value'));
  assert.ok(!restoredState.includes(SECRETS.zySecret));
  assert.ok(readFileSync(path.join(home, 'zy-life/owner/state.json'), 'utf8').includes(SECRETS.zySecret), 'live data unchanged');
  assert.equal(readFileSync(path.join(home, 'zy-life/owner/state.json'), 'utf8').includes('ideas'), true, 'live data unchanged');

  const archive = await backupArchiveStream(ctx, created.id);
  const chunks = [];
  for await (const chunk of archive.stream) chunks.push(Buffer.from(chunk));
  const tgz = path.join(home, 'archive.tar.gz');
  writeFileSync(tgz, Buffer.concat(chunks));
  const listed = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' });
  assert.ok(listed.includes(`zy-backup-${created.id}/manifest.json`));
  assert.ok(listed.includes(`zy-backup-${created.id}/SHA256SUMS`));
  assert.ok(listed.includes(`zy-backup-${created.id}/files/memory/memos-export.json`));
  assert.ok(!listed.includes('.credentials') && !listed.includes('launch.env'));
});

test('backup memory export requires trusted subject/auth and respects memory/disk gates before writing', async () => {
  const home = await fixtureHome();
  const unknown = fakeMemos({ namespace: { agentKind: 'lab-agent' } });
  await assert.rejects(() => createBackup({ dshHome: home, memos: unknown, config: {} }, { kinds: ['memory'] }), (error) => error instanceof BackupError && error.code === 'memory-subject-unknown' && error.status === 409);
  const authMemos = fakeMemos({ traces: [] });
  authMemos.get = async (pathname) => (pathname === '/api/v1/health' ? { ok: true, status: 200, data: { version: 't', namespace: { agentKind: 'a', profileId: 'p' } } } : { ok: false, status: 401, code: 'unauthenticated', error: 'login required' });
  await assert.rejects(() => createBackup({ dshHome: home, memos: authMemos, config: {} }, { kinds: ['memory'] }), (error) => error instanceof BackupError && error.code === 'memory-auth-required' && error.status === 503);
  assert.equal(readdirSync(path.join(home, 'zy-host-admin', 'backups')).length, 0, 'failed preconditions must not leave backups');

  const memos = fakeMemos({ traces: [{ id: 'tr_lab_1', ownerAgentKind: 'lab-agent', ownerProfileId: 'lab-profile', ts: 1, summary: 's' }] });
  const ctx = { dshHome: home, memos, config: {} };
  await assert.rejects(() => createBackup(ctx, { kinds: ['config'], availableMemoryBytes: 1024 }), (error) => error.code === 'insufficient-memory' && error.status === 503);
  await assert.rejects(() => createBackup(ctx, { kinds: ['config'], freeDiskBytes: 1024 }), (error) => error.code === 'insufficient-disk' && error.status === 507);
  const dirs = existsSync(path.join(home, 'zy-host-admin', 'backups')) ? readdirSync(path.join(home, 'zy-host-admin', 'backups')) : [];
  assert.equal(dirs.length, 0, 'gate failures must not create temp/final backups');
});

function fakeActionMemos(initialTraces, options = {}) {
  const { namespace = { agentKind: 'lab-agent', profileId: 'lab-profile' }, failReadbackAfterPatch = false, failReadbackAfterDelete = false, auth = false } = options;
  const traces = new Map(initialTraces.map((trace) => [trace.id, structuredClone(trace)]));
  const counts = { patch: 0, delete: 0 };
  let failPatchReadback = false;
  let failDeleteReadback = false;
  return {
    traces, counts,
    async get(pathname) {
      if (pathname === '/api/v1/health') return { ok: true, status: 200, data: { version: 't', namespace } };
      if (pathname === '/api/v1/overview') return auth ? { ok: false, status: 401, code: 'unauthenticated', error: 'login required' } : { ok: true, status: 200, data: { traces: traces.size } };
      if (auth) return { ok: false, status: 401, code: 'unauthenticated', error: 'login required' };
      const match = /^\/api\/v1\/traces\/([^/]+)$/.exec(pathname);
      if (!match) return { ok: false, status: 404, error: 'not found' };
      if (failPatchReadback || failDeleteReadback) {
        failPatchReadback = false;
        failDeleteReadback = false;
        return { ok: false, status: 0, code: 'timeout', error: 'readback timeout' };
      }
      const trace = traces.get(decodeURIComponent(match[1]));
      return trace ? { ok: true, status: 200, data: structuredClone(trace) } : { ok: false, status: 404, code: 'not_found', error: 'not found' };
    },
    async patch(pathname, patch) {
      counts.patch += 1;
      if (auth) return { ok: false, status: 401, code: 'unauthenticated', error: 'login required' };
      const id = decodeURIComponent(/^\/api\/v1\/traces\/([^/]+)$/.exec(pathname)[1]);
      const trace = traces.get(id);
      if (!trace) return { ok: false, status: 404, error: 'not found' };
      Object.assign(trace, structuredClone(patch));
      if (failReadbackAfterPatch) failPatchReadback = true;
      return { ok: true, status: 200, data: structuredClone(trace) };
    },
    async del(pathname) {
      counts.delete += 1;
      if (auth) return { ok: false, status: 401, code: 'unauthenticated', error: 'login required' };
      const id = decodeURIComponent(/^\/api\/v1\/traces\/([^/]+)$/.exec(pathname)[1]);
      traces.delete(id);
      if (failReadbackAfterDelete) failDeleteReadback = true;
      return { ok: true, status: 200, data: { deleted: true } };
    },
  };
}

function makeActionCtx(home, { memos, bridge, settings, config = {}, store } = {}) {
  return {
    dshHome: home, memos, bridge, ownerId: 'owner', signal: undefined, req: { headers: {} },
    webCtx: { get: (name) => (name === 'settings' ? settings : null) },
    config: { settingsNamespaces: ['permission'], ...config },
    idempotency: store ?? createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json') }),
    inflight: new Map(),
  };
}

const ownedTrace = (id, extra = {}) => ({
  id, ownerAgentKind: 'lab-agent', ownerProfileId: 'lab-profile', episodeId: `ep-${id}`, sessionId: `s-${id}`,
  ts: 1000, turnId: 1, userText: 'user text', agentText: 'agent text', summary: `summary ${id}`, tags: ['a'], ...extra,
});

test('memory actions enforce subject scope by id, not just on list', async () => {
  const home = await fixtureHome();
  const foreign = ownedTrace('tr_foreign_1', { ownerProfileId: 'other-profile', summary: 'foreign untouched' });
  const memos = fakeActionMemos([ownedTrace('tr_own_1'), foreign]);
  const ctx = makeActionCtx(home, { memos });
  const version = traceVersion(foreign);
  const updated = await runAction(ctx, { action: 'memory.update', requestId: 'scope-update-0001', id: foreign.id, expectedVersion: version, patch: { summary: 'pwned' } });
  assert.equal(updated.status, 404);
  assert.equal(updated.body.error.code, 'memory-not-found');
  const deleted = await runAction(ctx, { action: 'memory.delete', requestId: 'scope-delete-0001', id: foreign.id, expectedVersion: version, confirm: true });
  assert.equal(deleted.status, 404);
  assert.equal(deleted.body.error.code, 'memory-not-found');
  assert.equal(memos.counts.patch, 0);
  assert.equal(memos.counts.delete, 0);
  assert.equal(memos.traces.get(foreign.id).summary, 'foreign untouched');

  const unknownMemos = fakeActionMemos([ownedTrace('tr_own_1')], { namespace: { agentKind: 'lab-agent' } });
  const unknownCtx = makeActionCtx(home, { memos: unknownMemos });
  const blocked = await runAction(unknownCtx, { action: 'memory.update', requestId: 'scope-update-0002', id: 'tr_own_1', expectedVersion: 'deadbeef', patch: { summary: 'x' } });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, 'memory-subject-unknown');
  assert.equal(unknownMemos.counts.patch, 0);

  const authMemos = fakeActionMemos([ownedTrace('tr_own_1')], { auth: true });
  const authCtx = makeActionCtx(home, { memos: authMemos });
  const denied = await runAction(authCtx, { action: 'memory.delete', requestId: 'scope-delete-0002', id: 'tr_own_1', expectedVersion: traceVersion(ownedTrace('tr_own_1')), confirm: true });
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error.code, 'memory-auth-required');
  assert.equal(authMemos.counts.delete, 0);
  assert.equal(authMemos.traces.has('tr_own_1'), true);
});

test('memory update/delete persist receipts, replay after restart, and reconcile an unknown readback', async () => {
  const home = await fixtureHome();
  const memos = fakeActionMemos([ownedTrace('tr_own_1', { summary: 'before' }), ownedTrace('tr_own_2')], { failReadbackAfterPatch: true });
  const body = { action: 'memory.update', requestId: 'persist-update-0001', id: 'tr_own_1', expectedVersion: traceVersion(ownedTrace('tr_own_1', { summary: 'before' })), patch: { summary: 'after', tags: ['b', 'a', 'b'] } };
  const firstCtx = makeActionCtx(home, { memos });
  const first = await runAction(firstCtx, body);
  assert.equal(first.status, 502, 'readback failure leaves the outcome unknown/reconcilable');
  assert.equal(first.body.error.code, 'readback-failed');
  assert.equal(memos.counts.patch, 1);
  assert.equal(memos.traces.get('tr_own_1').summary, 'after');

  // Persisted in-flight entry: retry reconciles from real state instead of patching again.
  const secondCtx = makeActionCtx(home, { memos });
  const second = await runAction(secondCtx, body);
  assert.equal(second.status, 200);
  assert.equal(second.body.idempotent, true);
  assert.equal(memos.counts.patch, 1);
  const third = await runAction(secondCtx, body);
  assert.equal(third.body.idempotent, true);
  assert.equal(memos.counts.patch, 1);
  assert.equal(readAudit(home, 20).filter((entry) => entry.action === 'memory.update').length, 1, 'replays do not duplicate audit');

  const changedBody = { ...body, patch: { summary: 'different' } };
  const conflict = await runAction(secondCtx, changedBody);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'idempotency-key-reused');

  const deleteMemos = fakeActionMemos([ownedTrace('tr_own_2')], { failReadbackAfterDelete: true });
  const deleteBody = { action: 'memory.delete', requestId: 'persist-delete-0001', id: 'tr_own_2', expectedVersion: traceVersion(ownedTrace('tr_own_2')), confirm: true };
  const d1 = await runAction(makeActionCtx(home, { memos: deleteMemos }), deleteBody);
  assert.equal(d1.status, 502);
  assert.equal(deleteMemos.counts.delete, 1);
  const d2 = await runAction(makeActionCtx(home, { memos: deleteMemos }), deleteBody);
  assert.equal(d2.status, 200);
  assert.equal(d2.body.idempotent, true);
  assert.equal(deleteMemos.counts.delete, 1, 'reconcile must not delete twice');
});

test('settings.update reconciles unknown readback and rejects stale revisions', async () => {
  const home = await fixtureHome();
  let value = { defaultPreset: 'workspace-write' };
  let revision = 0;
  let updates = 0;
  let failDescribe = false;
  const settings = {
    describe() {
      if (failDescribe) { failDescribe = false; throw new Error('describe unavailable'); }
      return [{ ns: 'permission', revision, value: { ...value }, base: {}, user: {}, schema: { uid: 1, refs: { 1: { type: 'object', dict: { defaultPreset: 2 } }, 2: { type: 'string' } } } }];
    },
    async update(ns, patch, expected) {
      updates += 1;
      if (expected !== revision) throw Object.assign(new Error('stale'), { code: 'settings/conflict' });
      value = { ...value, ...patch };
      revision += 1;
      failDescribe = true; // simulate readback failure after a successful native write
    },
  };
  const ctx = makeActionCtx(home, { memos: fakeActionMemos([]), settings });
  const body = { action: 'settings.update', requestId: 'settings-persist-0001', ns: 'permission', patch: { defaultPreset: 'read-only' }, expectedRevision: 0 };
  const first = await runAction(ctx, body);
  assert.equal(first.status, 502);
  assert.equal(updates, 1);
  const retry = await runAction(makeActionCtx(home, { memos: fakeActionMemos([]), settings }), body);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.idempotent, true);
  assert.equal(updates, 1, 'retry reconciled instead of writing again');
  const stale = await runAction(makeActionCtx(home, { memos: fakeActionMemos([]), settings }), { action: 'settings.update', requestId: 'settings-persist-0002', ns: 'permission', patch: { defaultPreset: 'workspace-write' }, expectedRevision: 0 });
  assert.equal(stale.status, 409);
});

test('concurrent same-request backup.create executes once; restart replay reconciles and never creates another backup', async () => {
  const home = await fixtureHome();
  await writeFile(path.join(home, 'sessions', 'ws', 'big-ish.txt'), 'x'.repeat(200 * 1024));
  const memos = fakeMemos({ traces: [] });
  const body = { action: 'backup.create', requestId: 'concurrent-backup-0001', kinds: ['config', 'sessions', 'zy-life'] };
  const ctx = makeActionCtx(home, { memos });
  const [a, b] = await Promise.all([runAction(ctx, body), runAction(ctx, body)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.readback.backup.id, b.body.readback.backup.id);
  const dirs = readdirSync(backupRoot(home)).filter((name) => name.startsWith('bk-'));
  assert.equal(dirs.length, 1, 'singleflight must create exactly one backup');
  assert.equal(a.body.readback.backup.id, dirs[0]);
  assert.equal(a.body.idempotent === true ? 1 : 0, a.body.idempotent ? 1 : 0);

  const replayCtx = makeActionCtx(home, { memos });
  const replay = await runAction(replayCtx, body);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotent, true);
  assert.equal(replay.body.readback.backup.id, dirs[0]);
  assert.equal(readdirSync(backupRoot(home)).filter((name) => name.startsWith('bk-')).length, 1);
  assert.equal(readAudit(home, 20).filter((entry) => entry.action === 'backup.create').length, 1, 'waiters/replays must not duplicate audit');

  // Simulated crash after the backup was committed but before its receipt was stored.
  const known = await readBackupSummary(home, dirs[0]);
  const store = createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json') });
  const crashId = 'crash-reconcile-0001';
  const crashKey = `owner:${crashId}`;
  const crashBody = { action: 'backup.create', requestId: crashId, kinds: ['config'] };
  const oldHome = await fixtureHome();
  const crashCtx = makeActionCtx(oldHome, { memos });
  // create backup into oldHome under a planned id, then persist only the in-flight plan.
  const planned = await createBackup({ dshHome: oldHome, memos, config: {} }, { kinds: ['config'], id: `bk-20260101-010101-abcdef` });
  await crashCtx.idempotency.begin(crashKey, { action: 'backup.create', fingerprint: actionFingerprint('backup.create', crashBody) });
  await crashCtx.idempotency.setPlan(crashKey, { backupId: planned.id, kinds: ['config'] });
  const replayAfterCrash = await runAction(makeActionCtx(oldHome, { memos }), crashBody);
  assert.equal(replayAfterCrash.status, 200);
  assert.equal(replayAfterCrash.body.idempotent, true);
  assert.equal(replayAfterCrash.body.readback.backup.id, planned.id);
  assert.equal(readdirSync(backupRoot(oldHome)).filter((name) => name.startsWith('bk-')).length, 1);
  assert.ok(known);
});

test('isolated restore reconciles from completion receipt without duplicating a restore', async () => {
  const home = await fixtureHome();
  const memos = fakeMemos({ traces: [] });
  const ctx = makeActionCtx(home, { memos });
  const created = await createBackup({ dshHome: home, memos, config: {} }, { kinds: ['config', 'sessions', 'zy-life'] });
  const restoreDir = path.join(home, 'zy-host-admin', 'restore', `${created.id}-crashtest`);
  const body = { action: 'backup.restore-isolated', requestId: 'restore-crash-0001', id: created.id, confirm: true };
  const fingerprint = actionFingerprint('backup.restore-isolated', body);
  const store = ctx.idempotency;
  await store.begin('owner:restore-crash-0001', { action: body.action, fingerprint });
  await store.setPlan('owner:restore-crash-0001', { backupId: created.id, restoreDir });
  await restoreIsolated(ctx, created.id, { restoreDir });
  const dirsBefore = readdirSync(path.join(home, 'zy-host-admin', 'restore'));
  const replay = await runAction(makeActionCtx(home, { memos }), body);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotent, true);
  assert.equal(replay.body.readback.restore.restoreDir, restoreDir);
  assert.deepEqual(readdirSync(path.join(home, 'zy-host-admin', 'restore')), dirsBefore, 'reconcile must not create another restore directory');
});

test('backup create rejects too many files and invalid kinds cleanly', async () => {
  const home = await fixtureHome();
  const ctx = { dshHome: home, memos: fakeMemos({ traces: [] }), config: {} };
  await assert.rejects(() => createBackup(ctx, { kinds: ['invalid-kind'] }), (error) => error instanceof BackupError && error.status === 400 && error.code === 'invalid-backup-kind');
  await assert.rejects(() => createBackup(ctx, { kinds: ['config'], id: '../escape' }), (error) => error instanceof BackupError && error.status === 400);
  const ok = await createBackup(ctx, { kinds: ['config'] });
  assert.equal(statSync(path.join(backupRoot(home), ok.id, 'manifest.json')).isFile(), true);
});

test('corrupt or unreadable idempotency ledger is degraded, refuses side effects before mutation, and recovers after repair', async () => {
  const home = await fixtureHome();
  const ledger = path.join(home, 'zy-host-admin', 'idempotency.json');
  mkdirSync(path.dirname(ledger), { recursive: true });
  writeFileSync(ledger, '{"v":1,"entries":{"broken"');
  const memos = fakeActionMemos([ownedTrace('tr_own_1')]);
  const ctx = makeActionCtx(home, { memos });
  const health = await ctx.idempotency.health();
  assert.equal(health.degraded, true);
  assert.match(health.reason, /JSON/);

  const refused = await runAction(ctx, { action: 'backup.create', requestId: 'corrupt-backup-0001', kinds: ['config'] });
  assert.equal(refused.status, 503);
  assert.equal(refused.body.error.code, 'idempotency-store-degraded');
  assert.equal(refused.body.error.degraded, true);
  assert.equal(existsSync(backupRoot(home)) ? readdirSync(backupRoot(home)).length : 0, 0, 'corrupt ledger must block backup side effect');

  const update = await runAction(ctx, { action: 'memory.update', requestId: 'corrupt-memory-0001', id: 'tr_own_1', expectedVersion: traceVersion(ownedTrace('tr_own_1')), patch: { summary: 'must not apply' } });
  assert.equal(update.status, 503);
  assert.equal(update.body.error.code, 'idempotency-store-degraded');
  assert.equal(memos.counts.patch, 0);
  assert.equal(memos.traces.get('tr_own_1').summary, 'summary tr_own_1');
  const del = await runAction(ctx, { action: 'memory.delete', requestId: 'corrupt-memory-0002', id: 'tr_own_1', expectedVersion: traceVersion(ownedTrace('tr_own_1')), confirm: true });
  assert.equal(del.status, 503);
  assert.equal(del.body.error.code, 'idempotency-store-degraded');
  assert.equal(memos.counts.delete, 0);
  assert.equal(memos.traces.has('tr_own_1'), true);

  const summary = await backupSummary({ dshHome: home, memos: fakeMemos({ traces: [] }), config: {} });
  assert.equal(summary.status, 'ok', 'read-only sections must not depend on the idempotency ledger');
  const verified = await runAction(ctx, { action: 'backup.verify', requestId: 'corrupt-verify-0001', id: 'bk-20260101-010101-abcdef' });
  assert.equal(verified.status, 404);
  assert.notEqual(verified.body.error?.code, 'idempotency-store-degraded', 'pure read-only action keeps working while ledger is degraded');

  rmSync(ledger, { force: true });
  const recovered = await runAction(ctx, { action: 'backup.create', requestId: 'corrupt-backup-0001', kinds: ['config'] });
  assert.equal(recovered.status, 200);
  assert.match(recovered.body.readback.backup.id, /^bk-/);
  assert.equal(readdirSync(backupRoot(home)).filter((name) => name.startsWith('bk-')).length, 1);

  const dirLedger = path.join(home, 'zy-host-admin', 'second.json');
  mkdirSync(dirLedger);
  const dirStore = createIdempotencyStore({ file: dirLedger });
  await assert.rejects(() => dirStore.get('k'), (error) => error.code === 'idempotency-store-degraded');
});

test('ledger write/rename failures refuse before mutation; finish failures return unknown and reconcile after restart', async () => {
  {
    const home = await fixtureHome();
    let failWrite = true;
    const fsOps = { writeSync(...args) { if (failWrite) throw Object.assign(new Error('injected write failure'), { code: 'EIO' }); return nodeFs.writeSync(...args); } };
    const store = createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json'), fsOps });
    const memos = fakeActionMemos([ownedTrace('tr_own_1')]);
    const ctx = makeActionCtx(home, { memos, store });
    const body = { action: 'backup.create', requestId: 'write-fail-backup-0001', kinds: ['config'] };
    const failed = await runAction(ctx, body);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.error.code, 'idempotency-persist-failed');
    assert.equal(existsSync(backupRoot(home)) ? readdirSync(backupRoot(home)).length : 0, 0, 'begin persistence failure must occur before the side effect');
    assert.equal((await store.health()).degraded, true);
    failWrite = false;
    const retried = await runAction(ctx, body);
    assert.equal(retried.status, 200);
    assert.equal(readdirSync(backupRoot(home)).filter((name) => name.startsWith('bk-')).length, 1);
  }
  {
    const home = await fixtureHome();
    let renameCalls = 0;
    let failOn = 2; // 1 begin, 2 setPlan
    const fsOps = { renameSync(...args) { renameCalls += 1; if (renameCalls === failOn) throw Object.assign(new Error('injected rename failure'), { code: 'EIO' }); return nodeFs.renameSync(...args); } };
    const store = createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json'), fsOps });
    const memos = fakeActionMemos([ownedTrace('tr_own_1', { summary: 'before' })]);
    const ctx = makeActionCtx(home, { memos, store });
    const body = { action: 'memory.update', requestId: 'plan-fail-memory-0001', id: 'tr_own_1', expectedVersion: traceVersion(ownedTrace('tr_own_1', { summary: 'before' })), patch: { summary: 'after' } };
    const failed = await runAction(ctx, body);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.error.code, 'idempotency-persist-failed');
    assert.equal(memos.counts.patch, 0, 'setPlan persistence failure must refuse before PATCH');
    assert.equal(memos.traces.get('tr_own_1').summary, 'before');
    failOn = 0;
    const retried = await runAction(ctx, body);
    assert.equal(retried.status, 200);
    assert.equal(memos.counts.patch, 1);
    assert.equal(memos.traces.get('tr_own_1').summary, 'after');
  }
  {
    const home = await fixtureHome();
    let renameCalls = 0;
    let failOn = 3; // 1 begin, 2 setPlan, 3 finish
    const fsOps = { renameSync(...args) { renameCalls += 1; if (renameCalls === failOn) throw Object.assign(new Error('injected finish rename failure'), { code: 'EIO' }); return nodeFs.renameSync(...args); } };
    const store = createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json'), fsOps });
    const memos = fakeActionMemos([]);
    const ctx = makeActionCtx(home, { memos, store });
    const body = { action: 'backup.create', requestId: 'finish-fail-backup-0001', kinds: ['config'] };
    const unknown = await runAction(ctx, body);
    assert.equal(unknown.status, 503);
    assert.equal(unknown.body.error.code, 'idempotency-finish-failed');
    assert.equal(unknown.body.error.reconcileRequired, true);
    const dirs = readdirSync(backupRoot(home)).filter((name) => name.startsWith('bk-'));
    assert.equal(dirs.length, 1, 'the side effect ran exactly once before finish failed');
    failOn = 0;
    const replay = await runAction(makeActionCtx(home, { memos, store: createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json'), fsOps }) }), body);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.readback.backup.id, dirs[0]);
    assert.equal(readdirSync(backupRoot(home)).filter((name) => name.startsWith('bk-')).length, 1, 'reconcile after restart must not create another backup');
    assert.ok(readAudit(home, 50).some((entry) => entry.action === 'backup.create' && entry.ok === false && entry.code === 'idempotency-finish-failed'));
  }
  {
    const home = await fixtureHome();
    let renameCalls = 0;
    let failOn = 3;
    const fsOps = { renameSync(...args) { renameCalls += 1; if (renameCalls === failOn) throw Object.assign(new Error('injected finish rename failure'), { code: 'EIO' }); return nodeFs.renameSync(...args); } };
    const store = createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json'), fsOps });
    const memos = fakeActionMemos([ownedTrace('tr_own_1', { summary: 'before' })]);
    const ctx = makeActionCtx(home, { memos, store });
    const body = { action: 'memory.update', requestId: 'finish-fail-memory-0001', id: 'tr_own_1', expectedVersion: traceVersion(ownedTrace('tr_own_1', { summary: 'before' })), patch: { summary: 'after' } };
    const unknown = await runAction(ctx, body);
    assert.equal(unknown.status, 503);
    assert.equal(unknown.body.error.code, 'idempotency-finish-failed');
    assert.equal(memos.counts.patch, 1);
    failOn = 0;
    const replay = await runAction(makeActionCtx(home, { memos, store: createIdempotencyStore({ file: path.join(home, 'zy-host-admin', 'idempotency.json'), fsOps }) }), body);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent, true);
    assert.equal(memos.counts.patch, 1, 'reconcile after unknown finish must not PATCH again');
  }
});

test('TTL and capacity prune only done receipts and refuse new work instead of evicting in-flight entries', async () => {
  const home = await fixtureHome();
  let clock = 1_000_000;
  const file = path.join(home, 'zy-host-admin', 'idempotency.json');
  const store = createIdempotencyStore({ file, ttlMs: 1000, limit: 2, now: () => clock });
  const fp = 'fingerprint-test';
  await store.begin('owner:k-done', { action: 'backup.create', fingerprint: fp });
  await store.setPlan('owner:k-done', { backupId: 'bk-20260101-010101-abcdef' });
  await store.finish('owner:k-done', { verified: true });
  await store.begin('owner:k-flight', { action: 'memory.update', fingerprint: fp });
  await store.setPlan('owner:k-flight', { id: 'tr_1' });
  clock += 50000;
  await store.begin('owner:k-flight2', { action: 'memory.delete', fingerprint: fp });
  const flight = await store.get('owner:k-flight');
  assert.ok(flight, 'in-flight entry must survive TTL pruning');
  assert.equal(flight.state, 'in-flight');
  assert.deepEqual(flight.plan, { id: 'tr_1' });
  assert.equal(await store.get('owner:k-done'), null, 'done entries are pruned after TTL');
  await assert.rejects(
    () => store.begin('owner:k-flight3', { action: 'memory.update', fingerprint: fp }),
    (error) => error.code === 'idempotency-capacity' && error.details.limit === 2 && error.details.inFlight === 2,
  );
  assert.ok(await store.get('owner:k-flight'));
  assert.ok(await store.get('owner:k-flight2'));
  assert.equal(await store.get('owner:k-flight3'), null);

  clock += 10;
  await store.finish('owner:k-flight2', { id: 'tr_2', verified: true });
  await store.begin('owner:k-new', { action: 'memory.update', fingerprint: fp });
  assert.ok(await store.get('owner:k-flight'), 'capacity eviction must never remove in-flight entries');
  assert.ok(await store.get('owner:k-new'));
  assert.equal(await store.get('owner:k-flight2'), null, 'oldest done entry made room for the new entry');

  const reloaded = createIdempotencyStore({ file, ttlMs: 1000, limit: 2, now: () => clock });
  assert.ok(await reloaded.get('owner:k-flight'));
  assert.ok(await reloaded.get('owner:k-new'));
});

test('backup manifest marks opaque binary files as unscanned instead of claiming redacted coverage', async () => {
  const home = await fixtureHome();
  const binary = Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from('opaque-binary-secret-marker: sk-not-scanned-1234567890\n'), Buffer.alloc(1024, 7)]);
  await mkdir(path.join(home, 'sessions', 'ws'), { recursive: true });
  await writeFile(path.join(home, 'sessions', 'ws', 'blob.bin'), binary);
  const ctx = { dshHome: home, memos: fakeMemos({ traces: [] }), config: {} };
  const created = await createBackup(ctx, { kinds: ['sessions'] });
  const dir = path.join(backupRoot(home), created.id);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const blob = manifest.files.find((file) => file.path === 'files/sessions/ws/blob.bin');
  assert.equal(blob.scan, 'opaque-binary');
  assert.equal(blob.redacted, false);
  const text = manifest.files.find((file) => file.path.endsWith('session.jsonl'));
  assert.equal(text.scan, 'text');
  assert.equal(text.redacted, true);
  assert.equal(manifest.redaction.bestEffort, true);
  assert.equal(manifest.redaction.opaqueBinaryUnscanned, 1);
  assert.equal(manifest.redaction.textScanned, 1);
  assert.ok(manifest.redaction.note.includes('未扫描'));
  assert.deepEqual(readFileSync(path.join(dir, 'files/sessions/ws/blob.bin')), binary, 'opaque binary is passed through unchanged');
  assert.equal(existsSync(path.join(dir, 'files/sessions/ws/session.jsonl')), true);
  const summary = await backupSummary({ dshHome: home, memos: fakeMemos({ traces: [] }), config: {} });
  assert.equal(summary.data.categories.find((category) => category.id === 'sessions').note.includes('opaque-binary'), true);
});

test('ordinary config backup restores exact owner main Chat and immutable persona revisions without credentials',async t=>{
  const {createHash}=await import('node:crypto');const home=await fixtureHome();t.after(()=>rmSync(home,{recursive:true,force:true}));
  const identity={'dsh-go/owner-main-chat.json':JSON.stringify({v:1,scopeId:'7a0dc770-cbf2-46c1-9ced-49e75c303e4f',revision:1,sessionId:'session-synthetic-old',updatedAt:'2026-12-29T10:00:00Z',pending:null})+'\n','zy-owner-policy.json':JSON.stringify({revision:1,rules:'Only the synthetic owner may make decisions.'}),'zy-persona-profile/profile.json':JSON.stringify({revision:1,soulMarkdown:'Synthetic personality',avatarRef:null})};
  const previous=JSON.stringify({revision:0,soulMarkdown:'Synthetic earlier identity'}),sha=createHash('sha256').update(previous).digest('hex');identity[`zy-persona-profile/versions/0-${sha}.json`]=previous;
  for(const [rel,bytes] of Object.entries(identity)){const target=path.join(home,rel);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes);}
  const ctx={dshHome:home,config:{}},created=await createBackup(ctx,{kinds:['config']});const dir=path.join(backupRoot(home),created.id);const manifest=JSON.parse(readFileSync(path.join(dir,'manifest.json'),'utf8'));
  const restored=await restoreIsolated(ctx,created.id);assert.equal(restored.ok,true);
  for(const [rel,bytes] of Object.entries(identity)){const row=manifest.files.find(f=>f.path===`files/config/${rel}`);assert.ok(row?.ownerIdentity);assert.equal(row.redacted,false);assert.equal(readFileSync(path.join(restored.dshHome,rel),'utf8'),bytes);}
  assert.ok(!manifest.files.some(f=>f.path.includes('credentials')||f.path.includes('launch.env')));
  await writeFile(path.join(home,'zy-persona-profile/profile.json'),JSON.stringify({revision:2,soulMarkdown:'Bearer sk-testSENSITIVE12345678'}));await assert.rejects(()=>createBackup(ctx,{kinds:['config']}),e=>e.code==='identity-redaction-conflict');
});


test('isolated old memory export merges current exact forget witnesses rather than restoring erased memory', async () => {
  const home=await fixtureHome();
  const tombstones=[];
  const memos=fakeMemos({traces:[],tombstones});
  const old=await createBackup({dshHome:home,memos,config:{}},{kinds:['memory']});
  const witness={owner_agent_kind:'lab-agent',owner_profile_id:'lab-profile',target_id:'tr_deleted_fixture',source_id:'synthetic-source',digest:'a'.repeat(64),span_length:9,created_at:123,relearned_at:0};
  tombstones.push(witness);
  const restored=await restoreIsolated({dshHome:home,memos,config:{}},old.id);
  assert.equal(restored.ok,true);
  assert.match(restored.memoryExport,/memos-restore-export.json$/);
  const result=JSON.parse(await readFile(restored.memoryExport,'utf8'));
  assert.deepEqual(result.ownerForgetTombstones,[witness]);
  const original=JSON.parse(await readFile(path.join(backupRoot(home),old.id,'files/memory/memos-export.json'),'utf8'));
  assert.deepEqual(original.ownerForgetTombstones,[]);
});
