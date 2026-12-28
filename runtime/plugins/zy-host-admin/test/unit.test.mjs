import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import {
  backupArchive, backupRoot, createBackup, preflightRestore, restoreIsolated, verifyBackup,
} from '../lib/backup.js';
import { buildMemory, buildOverview, buildPermissions, publicTrace, traceVersion } from '../lib/sections.js';
import { createHandler, resolveConfig } from '../lib/index.js';
import { postOriginProblem, readJson } from '../lib/util.js';
import { tarGz } from '../lib/tar.js';

function fixtureHome() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'zy-admin-test-'));
  mkdirSync(path.join(home, 'profiles', 'lab'), { recursive: true });
  mkdirSync(path.join(home, 'sessions', 'ws'), { recursive: true });
  mkdirSync(path.join(home, 'zy-life', 'owner'), { recursive: true });
  writeFileSync(path.join(home, 'profiles', 'lab', 'package.json'), '{"name":"lab"}\n');
  writeFileSync(path.join(home, 'profiles', 'lab', 'cordis.patch.yml'), '- id: demo\n');
  writeFileSync(path.join(home, 'profile-secret.example'), 'ignored\n');
  writeFileSync(path.join(home, '.credentials.yaml'), 'SECRET: should-not-leave\n');
  mkdirSync(path.join(home, 'memos-home'), { recursive: true });
  writeFileSync(path.join(home, 'memos-home', 'config.yaml'), 'secret-token: keep-out\n');
  writeFileSync(path.join(home, 'sessions', 'ws', 'session.jsonl'), '{"type":"user/message"}\n');
  writeFileSync(path.join(home, 'zy-life', 'owner', 'state.json'), '{"ideas":[]}\n');
  return home;
}

test('postOriginProblem enforces JSON media type, same origin and non-cross-site', () => {
  const good = { headers: { 'content-type': 'application/json; charset=utf-8', host: '127.0.0.1:3098', origin: 'http://127.0.0.1:3098', 'sec-fetch-site': 'same-origin' } };
  assert.equal(postOriginProblem(good), null);
  assert.equal(postOriginProblem({ headers: { ...good.headers, 'content-type': 'text/plain' } }), 'unsupported-media-type');
  assert.equal(postOriginProblem({ headers: { ...good.headers, origin: undefined } }), 'missing-origin');
  assert.equal(postOriginProblem({ headers: { ...good.headers, origin: 'http://evil.example' } }), 'origin-mismatch');
  assert.equal(postOriginProblem({ headers: { ...good.headers, 'sec-fetch-site': 'cross-site' } }), 'cross-site');
  assert.equal(postOriginProblem({ headers: { ...good.headers, host: 'lab.example', origin: 'https://lab.example' } }), null);
});

test('readJson rejects arrays, invalid JSON and oversized bodies', async () => {
  const stream = (text) => Readable.from(text === '' ? [] : [Buffer.from(text)]);
  assert.deepEqual(await readJson(stream('{"a":1}')), { a: 1 });
  await assert.rejects(() => readJson(stream('[]')), /JSON object/);
  await assert.rejects(() => readJson(stream('{bad')), /not valid JSON/);
  await assert.rejects(() => readJson(stream(JSON.stringify({ big: 'x'.repeat(200) })), 64), /too large/);
});

test('tarGz produces an archive readable by system tar', () => {
  const archive = tarGz([
    { name: 'backup/manifest.json', data: '{"id":"bk"}\n' },
    { name: 'backup/files/long/' + 'd'.repeat(80) + '/file.txt', data: 'hello tar' },
  ]);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zy-admin-tar-'));
  const file = path.join(dir, 'a.tar.gz');
  writeFileSync(file, archive);
  const list = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split('\n');
  assert.equal(list.length, 2);
  assert.ok(list.some((line) => line.endsWith('manifest.json')));
  execFileSync('tar', ['-xzf', file, '-C', dir]);
  assert.equal(readFileSync(path.join(dir, 'backup', 'manifest.json'), 'utf8'), '{"id":"bk"}\n');
  const longFile = path.join(dir, 'backup', 'files', 'long', 'd'.repeat(80), 'file.txt');
  assert.equal(readFileSync(longFile, 'utf8'), 'hello tar');
});

test('backup create/verify/preflight/isolated restore/archive on synthetic data', async () => {
  const home = fixtureHome();
  const memos = {
    async get(pathname) {
      if (pathname === '/api/v1/export') {
        return { ok: true, status: 200, data: { version: 1, exportedAt: 1, traces: [{ id: 'tr_lab_1' }], policies: [], worldModels: [], skills: [] } };
      }
      if (pathname === '/api/v1/health') return { ok: true, status: 200, data: { version: 'dev' } };
      if (pathname === '/api/v1/overview') return { ok: true, status: 200, data: { traces: 1, policies: { total: 0 }, skills: { total: 0 }, worldModels: 0 } };
      return { ok: false, status: 404, error: 'not found' };
    },
  };
  const ctx = { dshHome: home, memos };
  const created = await createBackup(ctx, { kinds: ['config', 'sessions', 'zy-life', 'memory'] });
  assert.match(created.id, /^bk-\d{8}-\d{6}-[a-f0-9]{6}$/);
  assert.equal(created.totals.files, 5);
  const manifest = JSON.parse(readFileSync(path.join(backupRoot(home), created.id, 'manifest.json'), 'utf8'));
  const paths = manifest.files.map((file) => file.path);
  assert.ok(paths.includes('files/config/profiles/lab/package.json'));
  assert.ok(paths.includes('files/config/profiles/lab/cordis.patch.yml'));
  assert.ok(paths.includes('files/sessions/ws/session.jsonl'));
  assert.ok(paths.includes('files/zy-life/owner/state.json'));
  assert.ok(paths.includes('files/memory/memos-export.json'));
  assert.ok(!paths.some((file) => file.includes('.credentials') || file.includes('memos-home') || file.includes('profile-secret')));
  assert.ok(!JSON.stringify(manifest).includes('should-not-leave'));
  assert.ok(!JSON.stringify(manifest).includes('secret-token'));

  const verdict = await verifyBackup(ctx, created.id);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.checked, 5);
  assert.equal(verdict.sha256sumsConsistent, true);

  writeFileSync(path.join(backupRoot(home), created.id, 'files', 'zy-life', 'owner', 'state.json'), '{"tampered":true}\n');
  const bad = await verifyBackup(ctx, created.id);
  assert.equal(bad.ok, false);
  assert.ok(bad.failures.some((failure) => failure.path.endsWith('state.json') && failure.reason === 'checksum-mismatch'));

  const clean = await createBackup(ctx, { kinds: ['config', 'sessions', 'zy-life', 'memory'] });
  const preflight = await preflightRestore(ctx, clean.id);
  assert.equal(preflight.ok, true);
  assert.equal(preflight.differences.unchanged, 4);
  assert.equal(preflight.memory.backupCounts.traces, 1);
  assert.equal(preflight.memory.liveCounts.traces, 1);

  writeFileSync(path.join(home, 'zy-life', 'owner', 'state.json'), '{"ideas":[1]}\n');
  const changedPreflight = await preflightRestore(ctx, clean.id);
  assert.equal(changedPreflight.differences.changed, 1);

  const restored = await restoreIsolated(ctx, clean.id);
  assert.equal(restored.ok, true);
  assert.equal(restored.restoredFiles, 5);
  assert.equal(restored.verifiedFiles, 5);
  assert.ok(restored.restoreDir.startsWith(path.join(home, 'zy-host-admin', 'restore')));
  assert.equal(readFileSync(path.join(restored.restoreDir, 'files', 'zy-life', 'owner', 'state.json'), 'utf8'), '{"ideas":[]}\n');
  assert.equal(readFileSync(path.join(home, 'zy-life', 'owner', 'state.json'), 'utf8'), '{"ideas":[1]}\n', 'isolated restore must not touch live data');

  const archive = backupArchive(ctx, clean.id);
  assert.equal(archive.filename, `zy-backup-${clean.id}.tar.gz`);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zy-admin-archive-'));
  const tarFile = path.join(dir, archive.filename);
  writeFileSync(tarFile, archive.data);
  const listed = execFileSync('tar', ['-tzf', tarFile], { encoding: 'utf8' });
  assert.ok(listed.includes(`zy-backup-${clean.id}/manifest.json`));
  assert.ok(listed.includes(`zy-backup-${clean.id}/SHA256SUMS`));
  assert.ok(listed.includes('files/memory/memos-export.json'));

  await assert.rejects(() => createBackup(ctx, { kinds: ['phone-local'] }), /不支持的备份类别/);
  await assert.rejects(() => createBackup({ ...ctx, memos: { async get() { return { ok: false, status: 503, error: 'down', code: 'unreachable' }; } } }, { kinds: ['memory'] }), /MemOS 导出不可用/);
  assert.equal(existsSync(path.join(home, '.credentials.yaml')), true, 'live credentials stay in place, just excluded from backup');
});

test('memory envelope loads traces only when requested and reports unavailability honestly', async () => {
  const calls = [];
  const memos = {
    async get(pathname) {
      calls.push(pathname);
      if (pathname === '/api/v1/health') return { ok: true, status: 200, data: { ok: true, version: 'dev', namespace: { agentKind: 'deepseek-harness', profileId: 'lab' } } };
      if (pathname === '/api/v1/overview') return { ok: true, status: 200, data: { traces: 2, episodes: 2, skills: { total: 0 }, policies: { total: 0 }, worldModels: 0 } };
      if (pathname.startsWith('/api/v1/traces?')) return { ok: true, status: 200, data: { traces: [{ id: 'tr_lab_1', ts: 1, summary: 'hello', userText: 'u', agentText: 'a', tags: ['x'], ownerProfileId: 'lab' }], total: 2, nextOffset: 1 } };
      return { ok: false, status: 404, error: 'not found' };
    },
  };
  const ctx = { memos };
  const statusOnly = await buildMemory(ctx, new URL('http://local/zy-admin/api/memory'));
  assert.equal(statusOnly.data.listLoaded, false);
  assert.equal(statusOnly.data.status.counts.traces, 2);
  assert.ok(!calls.some((call) => call.startsWith('/api/v1/traces')), 'page open must not list memory entries');
  assert.equal(statusOnly.data.entries.length, 0);

  const listed = await buildMemory(ctx, new URL('http://local/zy-admin/api/memory?list=1&limit=5&offset=0&q=hello'));
  assert.equal(listed.data.listLoaded, true);
  assert.equal(listed.data.entries.length, 1);
  assert.equal(listed.data.nextCursor, '1');
  assert.match(listed.data.entries[0].version, /^[a-f0-9]{8}$/);
  const traceCall = calls.find((call) => call.startsWith('/api/v1/traces?'));
  assert.ok(traceCall.includes('q=hello'));
  assert.ok(traceCall.includes('ownerProfileId=lab'));
  assert.ok(!JSON.stringify(listed).includes('SECRET'));
  const version = listed.data.entries[0].version;
  assert.equal(traceVersion({ ...listed.data.entries[0], summary: 'changed' }) === version, false, 'summary change must invalidate version');
  assert.equal(publicTrace({ id: 'tr_x', ts: 1, summary: 'a'.repeat(500) }).summary.length, 400);

  const down = await buildMemory({ memos: { async get() { return { ok: false, status: 0, code: 'unreachable', error: 'MemOS 不可达' }; } } }, new URL('http://local/zy-admin/api/memory?list=1'));
  assert.equal(down.status, 'unavailable');
  assert.equal(down.data.status.state, 'unavailable');
  assert.equal(down.data.entries.length, 0);
  assert.ok(down.errors.length > 0);
  assert.equal(down.data.status.reason, 'MemOS 不可达');
});

test('permissions decode schemastery refs into editable fields and keep native allowlist', async () => {
  const settings = {
    describe() {
      return [
        { ns: 'permission', revision: 3, applies: 'live', value: { defaultPreset: 'workspace-write' }, base: {}, user: {}, schema: { uid: 20, refs: { 20: { type: 'object', dict: { defaultPreset: 21 } }, 21: { type: 'string', meta: {} } } } },
        { ns: 'not-allowed', revision: 0, value: { defaultPreset: 'x' }, schema: { uid: 1, refs: { 1: { type: 'object', dict: { defaultPreset: 2 } }, 2: { type: 'string' } } } },
      ];
    },
  };
  const bridge = {
    async get(pathname) {
      if (pathname === '/v1/capabilities') return { status: 200, data: { bridge: '0.4.0', capabilities: ['muse-tasks'] } };
      if (pathname === '/v1/zy/catalog') return { status: 200, data: { contract: 'zy-life/1', capabilities: ['schedule'], permissions: { scope: 'host-owner-only', notes: ['host-owner'] } } };
      if (pathname === '/v1/zy/schedule') return { status: 200, data: { schedule: { mode: 'off', enabled: false, emergencyStopped: false, approvals: { paidModel: false }, budget: {}, growthModelSelection: null } } };
      if (pathname === '/v1/browser/screen') return { status: 404, data: null };
      return { status: 404, data: null };
    },
  };
  const ctx = { bridge, config: { settingsNamespaces: ['permission'] }, webCtx: { get: (name) => (name === 'settings' ? settings : null) }, memos: { async get() { return { ok: false, status: 0 }; } } };
  const result = await buildPermissions(ctx);
  assert.equal(result.status, 'ok');
  const settingsGroup = result.data.groups.find((group) => group.id === 'settings');
  assert.equal(settingsGroup.descriptors.length, 1);
  assert.equal(settingsGroup.descriptors[0].ns, 'permission');
  assert.equal(settingsGroup.descriptors[0].schema.properties.defaultPreset.type, 'string');
  const capabilityGroup = result.data.groups.find((group) => group.id === 'capabilities');
  assert.equal(capabilityGroup.value.bridge.version, '0.4.0');
  assert.equal(capabilityGroup.value.browser.status, 'unavailable');
  assert.equal(result.data.groups.find((group) => group.id === 'unified-policy').available, false);
});

test('overview keeps partial failures visible and labels sources', async () => {
  const bridge = {
    async get(pathname) {
      if (pathname === '/v1/capabilities') return { status: 200, data: { bridge: '0.4.0', capabilities: ['a', 'b'] } };
      if (pathname === '/v1/zy/schedule') return { status: 500, data: { error: { message: 'schedule exploded' } } };
      if (pathname === '/v1/zy/schedule/runs?limit=3') return { status: 200, data: { items: [] } };
      if (pathname === '/v1/browser/screen') return { status: 404, data: null };
      return { status: 404, data: null };
    },
  };
  const ctx = {
    bridge,
    memos: { async get() { return { ok: true, status: 200, data: { ok: true, version: 'dev', uptimeMs: 5000 } }; } },
    dshHome: os.tmpdir(),
    config: { tunnelUrl: '' },
  };
  const result = await buildOverview(ctx);
  assert.equal(result.status, 'degraded');
  assert.equal(result.data.health.bridge.status, 'healthy');
  assert.equal(result.data.health.memos.status, 'healthy');
  assert.equal(result.data.health.growth.status, 'unknown');
  assert.equal(result.data.health.browser.status, 'unavailable');
  assert.equal(result.data.health.tunnel.status, 'unknown');
  assert.ok(result.errors.some((error) => error.source === 'zy-life'));
  assert.equal(result.data.versions.dsh, 'unknown', 'test process is not the dsh CLI entry'); 
});

function mockResponse() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    res: {
      headersSent: false,
      writeHead(status, headers = {}) { out.status = status; out.headers = headers; this.headersSent = true; },
      end(body) { if (body !== undefined) out.body = Buffer.isBuffer(body) ? body.toString('utf8') : String(body); out.ended = true; },
    },
  };
}

test('handler rejects non-owner peers and cross-site/plain POSTs before actions', async () => {
  const webCtx = {
    webServer: { getOrigin: () => 'http://127.0.0.1:3098' },
    get: () => null,
    logger: { warn() {} },
  };
  const handle = createHandler(webCtx, resolveConfig({ memosUrl: 'http://127.0.0.1:1' }), new Map());

  {
    const { out, res } = mockResponse();
    await handle({ headers: {}, method: 'GET', url: '/zy-admin/api/overview' }, res, { principal: { kind: 'share-viewer' } });
    assert.equal(out.status, 403);
    assert.equal(JSON.parse(out.body).error.code, 'forbidden');
  }
  {
    const { out, res } = mockResponse();
    const req = Readable.from([Buffer.from('{}')]);
    req.headers = { host: '127.0.0.1:3098', origin: 'http://evil.example', 'content-type': 'application/json' };
    req.method = 'POST'; req.url = '/zy-admin/api/actions';
    await handle(req, res, { principal: { kind: 'owner' } });
    assert.equal(out.status, 403);
    assert.equal(JSON.parse(out.body).error.code, 'origin-mismatch');
  }
  {
    const { out, res } = mockResponse();
    const req = Readable.from([Buffer.from('{"action":"unknown.action","requestId":"abcdefgh12345678"}')]);
    req.headers = { host: '127.0.0.1:3098', origin: 'http://127.0.0.1:3098', 'content-type': 'application/json' };
    req.method = 'POST'; req.url = '/zy-admin/api/actions';
    await handle(req, res, { principal: { kind: 'owner' } });
    assert.equal(out.status, 400);
    assert.equal(JSON.parse(out.body).error.code, 'unknown-action');
  }
  {
    const { out, res } = mockResponse();
    await handle({ headers: {}, method: 'GET', url: '/zy-admin/admin.js' }, res, { principal: { kind: 'owner' } });
    assert.equal(out.status, 200);
    assert.ok(out.body.includes('SECTIONS'));
  }
});
