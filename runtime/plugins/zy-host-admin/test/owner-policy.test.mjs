import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runAction } from '../lib/actions.js';
import { createIdempotencyStore } from '../lib/idempotency.js';
import { buildPermissions } from '../lib/sections.js';

const SECRET_RULE = 'owner-private-rule-marker-do-not-send-to-admin';
const actions = ['search', 'read', 'weather', 'applications', 'env', 'memory-search', 'research', 'standard-work'];
function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'zy-admin-policy-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let policy = { source: 'owner', revision: 0, mode: 'configured', sites: [], disabled: [], actions, rules: SECRET_RULE, browserAvailable: true };
  let calls = 0;
  let throwAfterWrite = false;
  const bridge = {
    async get(path) {
      if (path === '/v1/owner-policy') return { status: 200, data: structuredClone(policy) };
      if (path === '/v1/capabilities') return { status: 200, data: { bridge: '0.4.0', capabilities: [] } };
      if (path === '/v1/zy/catalog') return { status: 200, data: {} };
      if (path === '/v1/zy/schedule') return { status: 200, data: { schedule: { mode: 'off' } } };
      return { status: 404, data: null };
    },
    async post(path, body) {
      assert.equal(path, '/v1/owner-policy');
      calls += 1;
      if (body.revision !== policy.revision) return { status: 409 };
      assert.equal(body.rules, policy.rules, 'native private rule is preserved on every update');
      policy = { ...policy, mode: body.mode, sites: body.sites, disabled: body.disabled, revision: policy.revision + 1 };
      if (throwAfterWrite) throw Error('synthetic response interruption');
      return { status: 200, data: structuredClone(policy) };
    },
  };
  const file = join(home, 'zy-host-admin', 'idempotency.json');
  const context = () => ({
    bridge, dshHome: home, req: { headers: {} }, ownerId: 'owner',
    webCtx: { get: () => null }, config: { settingsNamespaces: ['permission'] },
    idempotency: createIdempotencyStore({ file }), inflight: new Map(),
  });
  return {
    context, policy: () => policy, calls: () => calls,
    breakReply: () => { throwAfterWrite = true; },
    externalChange: () => { policy = { ...policy, revision: policy.revision + 1, rules: 'new native private rule' }; },
    ledger: () => readFileSync(file, 'utf8'),
    audit: () => readFileSync(join(home, 'zy-host-admin', 'audit.jsonl'), 'utf8'),
  };
}
const request = (id, extra = {}) => ({
  action: 'policy.update', requestId: id, expectedRevision: 0,
  mode: 'custom', disabled: ['search'], sites: ['https://example.org/'], confirm: true, ...extra,
});

test('permissions displays actual native owner revision/capabilities; never exports private rules', async (t) => {
  const f = setup(t);
  const result = await buildPermissions(f.context());
  const group = result.data.groups.find((x) => x.id === 'unified-policy');
  assert.equal(group.available, true);
  assert.equal(group.editable, true);
  assert.equal(group.action, 'policy.update');
  assert.equal(group.value.revision, 0);
  assert.deepEqual(group.value.actions, actions);
  assert.deepEqual(group.value.modes, ['off', 'configured', 'custom', 'public']);
  assert.equal(group.value.rules, undefined);
  assert.ok(!JSON.stringify(result).includes(SECRET_RULE));
});

test('native owner policy CAS write, readback and restart idempotency; no private rules in admin/ledger/audit', async (t) => {
  const f = setup(t);
  const body = request('policy-write-0001');
  const first = await runAction(f.context(), body);
  assert.equal(first.status, 200);
  assert.equal(first.body.readback.revision, 1);
  assert.ok(first.body.readback.verified);
  assert.deepEqual(first.body.readback.value.sites, ['https://example.org']);
  assert.equal(f.policy().rules, SECRET_RULE);
  assert.ok(!JSON.stringify(first).includes(SECRET_RULE));
  assert.ok(!f.ledger().includes(SECRET_RULE));
  assert.ok(!f.audit().includes(SECRET_RULE));
  const repeat = await runAction(f.context(), body);
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.idempotent, true);
  assert.equal(f.calls(), 1);
  assert.equal((await runAction(f.context(), request('policy-write-0001', { disabled: ['read'] }))).status, 409);
  assert.equal((await runAction(f.context(), request('policy-write-0002'))).status, 409);
  assert.equal(f.calls(), 1);
});

test('owner policy rejects unconfirmed, foreign/unknown fields, rule injection and unsafe URLs before native write', async (t) => {
  const f = setup(t);
  const invalid = [
    { confirm: false }, { expectedRevision: -1 }, { rules: 'attacker' },
    { disabled: ['not-an-action'] }, { mode: 'anything' }, { sites: ['http://example.org'] },
    { sites: ['https://127.0.0.1'] }, { sites: ['https://x.internal'] },
    { sites: ['https://example.org/path'] }, { sites: ['https://user:pass@example.org'] },
    { sites: ['https://example.org?token=private'] }, { sites: ['https://example.org:9999'] },
  ];
  for (const [i, extra] of invalid.entries()) {
    const result = await runAction(f.context(), request('policy-invalid-' + i, extra));
    assert.equal(result.status, 400, JSON.stringify(extra));
  }
  assert.equal(f.calls(), 0);
});

test('interrupted post is reconciled by native revision+state hash without repeating the write', async (t) => {
  const f = setup(t);
  f.breakReply();
  const body = request('policy-crash-0001');
  const first = await runAction(f.context(), body);
  assert.equal(first.status, 502);
  assert.equal(f.policy().revision, 1);
  assert.ok(!f.ledger().includes(SECRET_RULE));
  const again = await runAction(f.context(), body);
  assert.equal(again.status, 200);
  assert.equal(again.body.idempotent, true);
  assert.equal(again.body.readback.revision, 1);
  assert.equal(f.calls(), 1);
});

test('late external owner change after interrupted write cannot be marked done or replayed', async (t) => {
  const f = setup(t);
  f.breakReply();
  const body = request('policy-crash-0002');
  assert.equal((await runAction(f.context(), body)).status, 502);
  f.externalChange();
  const repeated = await runAction(f.context(), body);
  assert.equal(repeated.status, 409);
  assert.equal(repeated.body.error.code, 'outcome-unknown');
  assert.equal(f.calls(), 1);
});
