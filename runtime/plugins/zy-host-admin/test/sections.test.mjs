import assert from 'node:assert/strict';
import test from 'node:test';

import { buildMemory, buildOverview, buildPermissions } from '../lib/sections.js';
import { traceVersion } from '../lib/sections.js';
import { createHandler, resolveConfig } from '../lib/index.js';
import { postOriginProblem, readJson } from '../lib/util.js';
import { Readable } from 'node:stream';

function fakeMemos(traces, { namespace = { agentKind: 'lab-agent', profileId: 'lab-profile' }, auth = false } = {}) {
  const calls = [];
  return {
    calls,
    async get(pathname) {
      calls.push(pathname);
      if (pathname === '/api/v1/health') return { ok: true, status: 200, data: { ok: true, version: 'dev', namespace } };
      if (auth) return { ok: false, status: 401, code: 'unauthenticated', error: 'login required' };
      if (pathname === '/api/v1/overview') return { ok: true, status: 200, data: { traces: traces.length, episodes: traces.length, skills: { total: 0 }, policies: { total: 0 }, worldModels: 0 } };
      if (pathname.startsWith('/api/v1/traces?')) {
        const url = new URL(pathname, 'http://local');
        const limit = Number(url.searchParams.get('limit') ?? 50);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const ownerAgentKind = url.searchParams.get('ownerAgentKind');
        const ownerProfileId = url.searchParams.get('ownerProfileId');
        const matched = traces.filter((trace) => trace.ownerAgentKind === ownerAgentKind && trace.ownerProfileId === ownerProfileId);
        const page = matched.slice(offset, offset + limit);
        const nextOffset = offset + limit < matched.length ? offset + limit : null;
        return { ok: true, status: 200, data: { traces: page, total: matched.length, limit, offset, nextOffset } };
      }
      const match = /^\/api\/v1\/traces\/([^/]+)$/.exec(pathname);
      if (match) {
        const trace = traces.find((item) => item.id === decodeURIComponent(match[1]));
        return trace ? { ok: true, status: 200, data: trace } : { ok: false, status: 404, code: 'not_found', error: 'not found' };
      }
      return { ok: false, status: 404, error: 'not found' };
    },
  };
}

const owned = (id, extra = {}) => ({
  id, ownerAgentKind: 'lab-agent', ownerProfileId: 'lab-profile', episodeId: `ep-${id}`, sessionId: `s-${id}`,
  ts: 1000, turnId: 1, userText: `user ${id}`, agentText: `agent ${id}`, summary: `summary ${id}`, tags: ['t'], ...extra,
});

test('memory list/status/detail require trusted subject and scope every read', async () => {
  const traces = [
    owned('tr_own_1'),
    owned('tr_own_2'),
    owned('tr_foreign_1', { ownerProfileId: 'other-profile' }),
    owned('tr_foreign_2', { ownerAgentKind: 'other-agent' }),
    { id: 'tr_ownerless_1', ts: 1, userText: 'u', agentText: 'a', summary: 'no owner' },
  ];
  const memos = fakeMemos(traces);
  const ctx = { memos };

  const statusOnly = await buildMemory(ctx, new URL('http://local/zy-admin/api/memory'));
  assert.equal(statusOnly.data.listLoaded, false);
  assert.equal(statusOnly.data.status.state, 'healthy');
  assert.equal(statusOnly.data.entries.length, 0);
  assert.equal(statusOnly.data.status.counts.traces, traces.length, 'overview count is global and labelled');
  assert.match(statusOnly.data.status.countsScope, /全局计数/);
  assert.ok(!memos.calls.some((call) => call.startsWith('/api/v1/traces')), 'opening the section must not list memory entries');

  const listed = await buildMemory(ctx, new URL('http://local/zy-admin/api/memory?list=1&limit=10&offset=0&q=summary'));
  assert.equal(listed.status, 'ok');
  assert.deepEqual(listed.data.entries.map((entry) => entry.id).sort(), ['tr_own_1', 'tr_own_2']);
  const queryCall = memos.calls.find((call) => call.startsWith('/api/v1/traces?'));
  const query = new URL(queryCall, 'http://local').searchParams;
  assert.equal(query.get('ownerAgentKind'), 'lab-agent');
  assert.equal(query.get('ownerProfileId'), 'lab-profile');
  assert.equal(query.get('q'), 'summary');

  const ownDetail = await buildMemory(ctx, new URL('http://local/zy-admin/api/memory?detail=tr_own_1'));
  assert.equal(ownDetail.status, 'ok');
  assert.equal(ownDetail.data.entry.id, 'tr_own_1');

  for (const id of ['tr_foreign_1', 'tr_foreign_2', 'tr_ownerless_1', 'tr_missing_1']) {
    const detail = await buildMemory(ctx, new URL(`http://local/zy-admin/api/memory?detail=${id}`));
    assert.equal(detail.httpStatus, 404, `${id} must be rejected as not-found`);
    assert.equal(detail.status, 'not-found');
    assert.equal(detail.data.entry, null);
  }
});

test('memory refuses unknown subject and reports password-protected MemOS honestly', async () => {
  const noSubject = fakeMemos([owned('tr_own_1')], { namespace: { agentKind: 'lab-agent' } });
  const list = await buildMemory({ memos: noSubject }, new URL('http://local/zy-admin/api/memory?list=1'));
  assert.equal(list.status, 'unavailable');
  assert.equal(list.data.status.state, 'unavailable');
  assert.ok(list.errors.some((error) => error.code === 'subject-unknown'));
  assert.ok(!noSubject.calls.some((call) => call.startsWith('/api/v1/traces')), 'unknown subject must not read traces');
  const detail = await buildMemory({ memos: noSubject }, new URL('http://local/zy-admin/api/memory?detail=tr_own_1'));
  assert.equal(detail.httpStatus, 409);
  assert.equal(detail.data.entry, null);

  const protectedMemos = fakeMemos([owned('tr_own_1')], { auth: true });
  const protectedStatus = await buildMemory({ memos: protectedMemos }, new URL('http://local/zy-admin/api/memory'));
  assert.equal(protectedStatus.status, 'degraded');
  assert.equal(protectedStatus.data.status.authRequired, true);
  assert.match(protectedStatus.data.status.reason, /认证/);
  assert.equal(protectedStatus.data.status.counts, null);
  const protectedList = await buildMemory({ memos: protectedMemos }, new URL('http://local/zy-admin/api/memory?list=1'));
  assert.equal(protectedList.status, 'degraded');
  assert.equal(protectedList.data.listLoaded, false);
  assert.equal(protectedList.data.entries.length, 0);
  assert.ok(protectedList.errors.length > 0);

  const down = await buildMemory({ memos: { async get() { return { ok: false, status: 0, code: 'unreachable', error: 'MemOS 不可达' }; } } }, new URL('http://local/zy-admin/api/memory?list=1'));
  assert.equal(down.status, 'unavailable');
  assert.equal(down.data.status.state, 'unavailable');
  assert.equal(down.data.status.reason, 'MemOS 不可达');
  assert.ok(down.errors.length > 0);
});

test('trace version changes when content changes and public trace is truncated', async () => {
  const base = { id: 'tr_x', ts: 1, summary: 'a'.repeat(500), tags: ['z', 'a'] };
  const version = traceVersion(base);
  assert.notEqual(traceVersion({ ...base, summary: 'changed' }), version);
  assert.notEqual(traceVersion({ ...base, tags: ['a'] }), version);
  assert.equal(traceVersion({ ...base, extra: true }), version, 'version covers only mutable/identity fields');
});

test('permissions decodes schemastery refs and allowlists namespaces', async () => {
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
  const ctx = {
    bridge, config: { settingsNamespaces: ['permission'] },
    webCtx: { get: (name) => (name === 'settings' ? settings : name === 'permissionPresets' ? { names: ['read-only', 'workspace-write', 'danger-full-access'] } : null) },
    memos: { async get() { return { ok: false, status: 0 }; } },
  };
  const result = await buildPermissions(ctx);
  assert.equal(result.status, 'ok');
  const group = result.data.groups.find((entry) => entry.id === 'settings');
  assert.equal(group.descriptors.length, 1);
  assert.equal(group.descriptors[0].ns, 'permission');
  assert.equal(group.descriptors[0].schema.properties.defaultPreset.type, 'string');
  assert.deepEqual(group.descriptors[0].schema.properties.defaultPreset.enum, ['read-only', 'workspace-write', 'danger-full-access']);
  assert.equal(result.data.groups.find((entry) => entry.id === 'capabilities').value.browser.status, 'unavailable');
  assert.equal(result.data.groups.find((entry) => entry.id === 'unified-policy').available, false);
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
    dshHome: '/tmp', config: { tunnelUrl: '' },
  };
  const result = await buildOverview(ctx);
  assert.equal(result.status, 'degraded');
  assert.equal(result.data.health.bridge.status, 'healthy');
  assert.equal(result.data.health.memos.status, 'healthy');
  assert.equal(result.data.health.growth.status, 'unknown');
  assert.equal(result.data.health.browser.status, 'unavailable');
  assert.equal(result.data.health.tunnel.status, 'unknown');
  assert.ok(result.errors.some((error) => error.source === 'zy-life'));
});

test('postOriginProblem and readJson enforce request boundaries', async () => {
  const good = { headers: { 'content-type': 'application/json; charset=utf-8', host: '127.0.0.1:3098', origin: 'http://127.0.0.1:3098', 'sec-fetch-site': 'same-origin' } };
  assert.equal(postOriginProblem(good), null);
  assert.equal(postOriginProblem({ headers: { ...good.headers, 'content-type': 'text/plain' } }), 'unsupported-media-type');
  assert.equal(postOriginProblem({ headers: { ...good.headers, origin: undefined } }), 'missing-origin');
  assert.equal(postOriginProblem({ headers: { ...good.headers, origin: 'http://evil.example' } }), 'origin-mismatch');
  assert.equal(postOriginProblem({ headers: { ...good.headers, 'sec-fetch-site': 'cross-site' } }), 'cross-site');
  const stream = (text) => Readable.from(text === '' ? [] : [Buffer.from(text)]);
  assert.deepEqual(await readJson(stream('{"a":1}')), { a: 1 });
  await assert.rejects(() => readJson(stream('[]')), /JSON object/);
  await assert.rejects(() => readJson(stream('{bad')), /not valid JSON/);
  await assert.rejects(() => readJson(stream(JSON.stringify({ big: 'x'.repeat(200) })), 64), /too large/);
});

function mockResponse() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    res: {
      headersSent: false,
      writeHead(status, headers = {}) { out.status = status; out.headers = headers; this.headersSent = true; },
      end(body) { if (body !== undefined) out.body = Buffer.isBuffer(body) ? body.toString('utf8') : String(body); out.ended = true; },
      on() {}, off() {},
    },
  };
}

test('handler rejects non-owner peers and cross-site/plain POSTs before actions', async () => {
  const webCtx = { webServer: { getOrigin: () => 'http://127.0.0.1:3098' }, get: () => null, logger: { warn() {} } };
  const handle = createHandler(webCtx, resolveConfig({ memosUrl: 'http://127.0.0.1:1', dshHome: '/tmp/zy-admin-nonowner-test' }), { inflight: new Map() });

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
    await handle({ headers: {}, method: 'GET', url: '/zy-admin/admin.js' }, res, { principal: { kind: 'share-viewer' } });
    assert.equal(out.status, 403);
  }
  {
    const { out, res } = mockResponse();
    await handle({ headers: {}, method: 'GET', url: '/zy-admin/admin.js' }, res, { principal: { kind: 'owner' } });
    assert.equal(out.status, 200);
    assert.ok(out.body.includes('SECTIONS'));
  }
});

test('identity projection uses active host persona only, carries explicit confirmation and never invents identity', async () => {
  const identity = { id: 'synthetic-owner-persona', version: '1', name: 'Synthetic persona',
    identity: 'Owner authored fixture', approvalStatus: 'source-pending', nativeChatPrefix: 'NOT_EXPOSED_PRIVATE_PLUGIN_PROMPT',
    chatPrefix: 'NOT_EXPOSED_PLUGIN_PROMPT', apiKey: 'NOT_EXPOSED_KEY' };
  const ctx = { webCtx: { get(key) { assert.equal(key, 'dshGoPersona'); return identity; } },
    memos: { get() { throw Error('identity should not query memory'); } } };
  const view = await buildMemory(ctx, new URL('http://local/zy-admin/api/memory?identity=1'));
  assert.equal(view.status, 'ok');
  assert.equal(view.data.persona.confirmation, 'source-pending');
  assert.equal(view.data.persona.identity, identity.identity);
  assert.ok(!JSON.stringify(view).includes('NOT_EXPOSED'));
  identity.approvalStatus = 'owner-confirmed';
  assert.equal((await buildMemory(ctx, new URL('http://local/zy-admin/api/memory?identity=1'))).data.persona.confirmation, 'owner-confirmed');
  assert.equal((await buildMemory({ webCtx: { get() { return undefined; } } }, new URL('http://local/zy-admin/api/memory?identity=1'))).status, 'unavailable');
});
