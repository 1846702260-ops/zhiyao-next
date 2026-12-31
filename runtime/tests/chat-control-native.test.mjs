import {publicHttpFixtureFields} from './public-http-fixture.mjs';
// Stage-1 Chat control backend tests (d/chat-control-native):
// natural URL parsing / cross-turn owner intent, versioned capability catalog,
// natural on-demand memory, typed failures, and additive native Work contract fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createControl, typedError } from '../bridge/dsh-go-bridge/lib/companion/control.js';
import { links, isOwnerContinuation, priorOwnerUrls, authorize } from '../bridge/dsh-go-bridge/lib/companion/control-scope.js';
import { buildCapabilityCatalog, catalogDetail } from '../bridge/dsh-go-bridge/lib/companion/control-catalog.js';
import { createStageRecorder, summarizeSamples, percentile } from '../bridge/dsh-go-bridge/lib/companion/control-perf.js';
import { createMuseTaskRoutes, MUSE_TASKS_PATH } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';

const signal = new AbortController().signal;
const sha = (s) => createHash('sha256').update(s).digest('hex');

function ownerClient(routes = {}, opts = {}) {
  const ctl = createControl(() => routes, opts.getService ? { getService: opts.getService } : undefined);
  const agent = { id: opts.chatId ?? 'chat-native-1', session: {} };
  const exec = { agent, signal: opts.signal ?? signal };
  const claims = [];
  function claim(text, { principal = { kind: 'owner' }, rpcId } = {}) {
    ctl.end(agent.session);
    const rid = rpcId ?? `rpc-native-${claims.length + 1}`;
    const mid = opts.messageId ?? `msg-native-${claims.length + 1}`;
    claims.push({ rid, mid, text });
    ctl.claim(agent, { id: mid, source: { kind: 'user', rpcId: rid, principal }, content: [{ type: 'text', text }] }, claims.length);
  }
  return { claim, ctl, agent, exec, run: (args, web, tools, budget, reserve) => ctl.run(args, exec, reserve, web, budget, tools), claims };
}

test('URL extraction never swallows adjacent Chinese; continuation detection and prior owner URLs are bounded', () => {
  assert.deepEqual(links('打开https://httpbin.org/links/5/0 这个网页，点击数字1'), ['https://httpbin.org/links/5/0']);
  assert.deepEqual(links('https://httpbin.org打开这个'), ['https://httpbin.org']);
  assert.deepEqual(links('看 https://example.org/a?x=1。然后看看 (https://example.org/b).'), ['https://example.org/a?x=1', 'https://example.org/b']);
  assert.deepEqual(links('没有网址 https:// 和 http:// 无效'), []);
  assert.equal(isOwnerContinuation('打开'), true);
  assert.equal(isOwnerContinuation('打开这个页面'), true);
  assert.equal(isOwnerContinuation('帮我整理一份关于预算方法的详细报告并保存'), false);
  const now = Date.now();
  const turns = [
    { text: '先看 https://old.example.org/1', at: now - 3600e3 },
    { text: '打开 https://httpbin.org/links/5/0 这个页面', at: now - 1000 },
  ];
  assert.deepEqual(priorOwnerUrls(turns, { nowMs: now }), ['https://httpbin.org/links/5/0'], 'stale old URLs are outside the window');
  assert.deepEqual(priorOwnerUrls([{ text: 'x https://a.example.org/1 https://b.example.org/2', at: now }], { nowMs: now }).length, 2);
});

test('cross-turn owner continuation: prior owner URL authorizes read/browser dispatch in the same chat only', async () => {
  const fetched = [];
  const web = { fetchProviders: new Map([['http', { id: 'http', ...publicHttpFixtureFields, fetch: async ({ url }) => { fetched.push(url); return { statusCode: 200, body: { kind: 'text', content: 'ok' } }; } }]]), selectFetchProvider: () => assert.fail('paid') };
  const a = ownerClient();
  a.claim('我先发个网址 https://httpbin.org/links/5/0');
  const page = JSON.parse(await a.run({ action: 'read', url: 'https://httpbin.org/links/5/0' }, web));
  assert.equal(page.ok, true);
  // "打开" next turn (no URL in current message): owner-authorized continuation target.
  a.claim('打开');
  const cont = JSON.parse(await a.run({ action: 'read', url: 'https://httpbin.org/links/5/0' }, web));
  assert.equal(cont.ok, true, 'continuation resolves the URL literally sent by the owner in the previous turn');
  // Model-invented other URL is still rejected.
  assert.equal(JSON.parse(await a.run({ action: 'read', url: 'https://evil.example.com/' }, web)).kind, 'private_context');

  // Cross-session isolation: another chat saying only "打开" has no target URL.
  const b = ownerClient({}, { chatId: 'chat-other-2' });
  b.claim('打开');
  assert.equal(JSON.parse(await b.run({ action: 'read', url: 'https://httpbin.org/links/5/0' }, web)).kind, 'private_context');

  // Browser plan dispatch for a continuation: objective copies the prior owner message; body URL is the
  // owner URL from the previous turn; intent envelope carries the real owner event ids (never model text).
  let captured = null;
  const routes = { standardWork: async (input) => { captured = input; return JSON.stringify({ taskId: 'task-c', status: 'accepted' }); }, browser: { supports: (urls) => urls.every((u) => new URL(u).origin === 'https://httpbin.org') } };
  const c = ownerClient(routes);
  c.claim('帮我看看 https://httpbin.org/links/5/0 这个页面');
  c.claim('打开');
  const res = await c.run({
    action: 'standard-work', operation: 'workspace',
    objective: '帮我看看 https://httpbin.org/links/5/0 这个页面',
    criteria: '打开页面并报告结果',
    steps: [{ goal: '打开页面', expect: '页面出现数字链接', proof: 'browser' }],
  }, web, null, {}, () => true);
  assert.ok(captured, `dispatched: ${String(res).slice(0, 120)}`);
  assert.deepEqual(captured.plan.urls, ['https://httpbin.org/links/5/0']);
  assert.equal(captured.intent.currentEventId, 'msg-native-2', 'native message id, not rpc hash');
  assert.equal(captured.intent.ownerEventRef, sha('rpc-native-2'), 'rpc digest kept separately as ownerEventRef');
  assert.deepEqual(captured.intent.ownerEventIds, ['msg-native-1', 'msg-native-2']);
  assert.equal(captured.intent.intentRevision, 2);
  assert.equal(captured.intent.targetRefs[0].url, 'https://httpbin.org/links/5/0');
  assert.equal(captured.intent.targetRefs[0].source, 'previous-owner-message');
  assert.ok(captured.goal.includes('https://httpbin.org/links/5/0'));
  // Model-altered objective (URL replaced) is still rejected.
  c.claim('打开');
  const altered = await c.run({
    action: 'standard-work', operation: 'workspace',
    objective: '帮我看看 https://evil.example.com/links/5/0 这个页面',
    criteria: 'x', steps: [{ goal: '打开', expect: '页面', proof: 'browser' }],
  }, web, null, {}, () => true);
  const alt = JSON.parse(altered);
  assert.equal(alt.ok, false, 'altered objective is refused (invalid_brief or workIntent message)');

  // Non-browser research continuation also receives a target ref and owner corpus grounding.
  let researchInput = null;
  const r = ownerClient({ research: async (input) => { researchInput = input; return '已开始后台分析'; } });
  r.claim('查一下 https://example.org/report 这份报告');
  r.claim('继续');
  const reply = await r.run({ action: 'research', objective: '这份报告', criteria: '给出来源' }, web, null, {}, () => true);
  assert.equal(reply, '已开始后台分析');
  assert.equal(researchInput.intent.currentEventId, 'msg-native-2');
  assert.equal(researchInput.intent.ownerEventRef, sha('rpc-native-2'));
  assert.equal(researchInput.intent.ownerEventIds.length, 2);
});

test('external or guest text cannot supply owner authority; duplicate claims do not forge new intent revisions', async () => {
  const c = ownerClient();
  c.ctl.claim(c.agent, { source: { kind: 'user', text: '打开 https://evil.example.com/' }, content: [{ type: 'text', text: '打开 https://evil.example.com/' }] }, 1);
  assert.equal(JSON.parse(await c.run({ action: 'read', url: 'https://evil.example.com/' })).kind, 'unauthorized');
  const g = ownerClient();
  g.claim('打开 https://example.org/', { principal: { kind: 'guest' } });
  assert.equal(JSON.parse(await g.run({ action: 'read', url: 'https://example.org/' })).kind, 'unauthorized');
  // Duplicate native claim on same turn (replay) must not append history / bump revision.
  const d = ownerClient();
  d.claim('看 https://example.org/a', { rpcId: 'same-rpc' });
  d.ctl.claim(d.agent, { id: 'msg-native-1', source: { kind: 'user', rpcId: 'same-rpc', principal: { kind: 'owner' } }, content: [{ type: 'text', text: '看 https://example.org/a' }] }, 1);
  d.claim('打开', { rpcId: 'next-rpc' });
  const caps = JSON.parse(await d.run({ action: 'capabilities' }, null, null, {}, undefined));
  assert.equal(caps.catalog.scope.intentRevision, 2, 'duplicate claim does not bump intent revision');
  // Two real owner turns => two owner event ids in the next dispatch envelope.
  let captured = null;
  const d2 = ownerClient({ standardWork: async (input) => { captured = input; return JSON.stringify({ taskId: 't', status: 'accepted' }); }, browser: { supports: () => true } });
  d2.claim('看 https://example.org/a', { rpcId: 'r1' });
  d2.claim('打开');
  await d2.run({ action: 'standard-work', operation: 'workspace', objective: '看 https://example.org/a', criteria: '看页面', steps: [{ goal: '看', expect: '页面', proof: 'browser' }] }, null, null, {}, () => true);
  assert.deepEqual(captured.intent.ownerEventIds, ['msg-native-1', 'msg-native-2']);
  assert.equal(captured.intent.ownerEventRef, sha('rpc-native-2'));
});

test('versioned capability catalog reflects live services, gaps, detail, and keeps legacy fields', async () => {
  const routes = { research: async () => 'ok', standardWork: async () => 'ok', browser: { supports: () => true }, progress: async () => 'ok' };
  const web = { fetchProviders: new Map([['http', { id: 'http' }]]) };
  const tools = { get: (n) => (n === 'memos_search' ? { execute: async () => ({ hits: [] }) } : undefined) };
  const budget = { search: async () => true, searchProvider: 'bing-rss' };
  const c = ownerClient(routes);
  c.claim('梳理可用能力');
  const caps = JSON.parse(await c.run({ action: 'capabilities' }, web, tools, budget, () => true));
  assert.equal(caps.memory, true);
  assert.equal(caps.work, true);
  assert.equal(caps.research, true);
  const cat = caps.catalog;
  assert.equal(cat.schema, 'chat-control-catalog/v1');
  assert.match(cat.version, /^[a-f0-9]{12}$/);
  assert.equal(cat.scope.ownerId, 'owner');
  assert.equal(cat.scope.chatSessionId, 'chat-native-1');
  assert.ok(cat.routes.direct.includes('search') && cat.routes.direct.includes('read') && cat.routes.direct.includes('memory-search'));
  assert.deepEqual(cat.routes.nativeWork.sort(), ['browser-work', 'research', 'standard-work']);
  const byId = Object.fromEntries(cat.capabilities.map((x) => [x.id, x]));
  assert.equal(byId['standard-work'].availability.available, true);
  assert.equal(byId['standard-work'].costClass, 'unknown');
  assert.equal(byId['standard-work'].grantState, 'native-permission-and-approval');
  assert.equal(byId['browser-work'].availability.available, true);
  assert.equal(byId['memory-search'].availability.available, true);
  assert.equal(byId['read'].availability.available, true);
  assert.equal(cat.skills.registry, 'unavailable');
  assert.deepEqual(cat.skills.items, []);
  assert.equal(cat.tools.registry, 'unavailable');
  assert.ok(cat.skillsNote.length > 0);
  // availability.state distinguishes native-allowed / native-approval / budget-gated / unavailable.
  assert.equal(byId['clock'].availability.state, 'native-allowed');
  assert.equal(byId['standard-work'].availability.state, 'native-approval');
  assert.equal(byId['search'].availability.state, 'owner-scope-and-budget');
  // Detail on demand, including gaps.
  const detail = JSON.parse(await c.run({ action: 'capabilities', query: 'research' }, web, tools, budget, () => true));
  assert.equal(detail.catalog.detail.found, true);
  assert.equal(detail.catalog.detail.capability.id, 'research');
  const miss = JSON.parse(await c.run({ action: 'capabilities', query: 'nuclear' }, web, tools, budget, () => true));
  assert.equal(miss.catalog.detail.found, false);

  // Without live routes/reserve: capabilities honestly unavailable with reasons, never claimed.
  const bareClient = ownerClient({});
  bareClient.claim('梳理能力');
  const bare = JSON.parse(await bareClient.run({ action: 'capabilities' }, null, { get: () => undefined }, {}, undefined));
  const bareCat = bare.catalog;
  const gap = Object.fromEntries(bareCat.gaps.map((g) => [g.id, g.reason]));
  assert.equal(gap['research'], 'route-unavailable');
  assert.equal(gap['standard-work'], 'standard-work-unavailable');
  assert.equal(gap['browser-work'], 'browser-broker-unavailable');
  assert.equal(gap['search'], 'no-approved-provider');
  assert.equal(gap['memory-search'], 'memos-not-configured');
  assert.deepEqual(bareCat.routes.nativeWork, []);
  // With route but no budget adapter: budget-adapter-unavailable.
  const noReserve = JSON.parse(await c.run({ action: 'capabilities' }, null, null, {}, undefined));
  assert.ok(noReserve.catalog.gaps.some((g) => g.id === 'research' && g.reason === 'budget-adapter-unavailable'));
  const built = buildCapabilityCatalog({ routes, reserve: () => true });
  assert.equal(catalogDetail(built, 'browser-work').capability.availability.available, true);
  assert.equal(catalogDetail(built, '').found, false);
  // Different live service sets produce different catalog versions.
  assert.notEqual(built.version, buildCapabilityCatalog({ routes: {}, reserve: null }).version);
});

test('natural on-demand memory recall uses bounded owner context, returns provenance, and respects refusals', async () => {
  const c = ownerClient();
  let calls = 0;
  const tools = { get: (name) => {
    assert.equal(name, 'memos_search');
    return { execute: async ({ query, maxResults }) => {
      calls += 1;
      if (query === '粤菜') return { hits: [
        { refId: 'mem-1', snippet: '主人喜欢清淡粤菜和周末煲汤', score: 0.92, time: '2026-11-02T08:00:00Z' },
        { refId: 'mem-2', snippet: '无关的其他条目', score: 0.4 },
        { refId: 'mem-3', snippet: '粤菜做法涉及密码123', score: 0.9 },
      ] };
      return { hits: [] };
    } };
  } };
  c.claim('我其实比较喜欢吃清淡的粤菜');
  c.claim('你记得我饮食上喜欢什么吗');
  const out = JSON.parse(await c.run({ action: 'memory-search', query: '粤菜' }, null, tools));
  assert.equal(out.ok, true);
  assert.equal(out.kind, 'memory_hits');
  assert.deepEqual(out.hits.map((h) => h.refId), ['mem-1'], 'only relevant, non-sensitive hits with provenance');
  assert.equal(out.hits[0].time, '2026-11-02T08:00:00Z');
  assert.equal(out.hits[0].confidence, '检索线索，非已确认事实');
  assert.equal(calls, 1);

  // Arbitrary topic without owner grounding is refused; explicit negation is respected.
  c.claim('你记得我饮食上喜欢什么吗');
  const arbitrary = JSON.parse(await c.run({ action: 'memory-search', query: '无关主题' }, null, tools));
  assert.equal(arbitrary.kind, 'clarify_memory_subject');
  c.claim('别查记忆，我随便问问');
  const refused = JSON.parse(await c.run({ action: 'memory-search', query: '粤菜' }, null, tools));
  assert.equal(refused.kind, 'memory_not_requested');
  // Greeting never triggers memory.
  c.claim('你好');
  assert.equal(JSON.parse(await c.run({ action: 'memory-search', query: '粤菜' }, null, tools)).kind, 'memory_not_requested');
  // Guest cannot read memory.
  const g = ownerClient();
  g.claim('记得粤菜吗', { principal: { kind: 'guest' } });
  assert.equal(JSON.parse(await g.run({ action: 'memory-search', query: '粤菜' }, null, tools)).kind, 'unauthorized');
});

test('typed failures are machine-readable and uncertain effects are never blind-retried', () => {
  assert.equal(typedError({ code: 'muse/approval-required' }).kind, 'approval_required');
  assert.equal(typedError({ name: 'AbortError' }).kind, 'user_cancelled');
  assert.equal(typedError({ code: 'WEB_BLOCKED_URL' }).kind, 'denied');
  assert.equal(typedError({ code: 'zy/model-budget-exhausted' }).kind, 'budget_exhausted');
  assert.equal(typedError({ code: 'muse/unconfirmed' }).kind, 'unconfirmed_effect');
  assert.equal(typedError({ code: 'invalid_args' }).kind, 'invalid_args');
  assert.equal(typedError(new Error('socket hang up'), 'unconfirmed_effect').kind, 'unconfirmed_effect');
  assert.equal(typedError(new Error('ECONNREFUSED')).kind, 'provider_missing');
});

test('native Work bridge exposes additive control contract fields and monotonic stateSeq; HTTP cannot inject intent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'muse-native-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const owner = { id: 'owner', session: { header: { cwd: '/owner-ws' } } };
  const worker = { id: 'worker-1', session: { header: { cwd: '/owner-ws' } }, model: { current: () => ({ provider: 'test', model: 'local' }) },
    followup(message) { assert.equal(message.source.kind,'plugin:dsh-go-bridge'); assert.match(message.id,/^muse-.*-p$/); } };
  let events = [];
  const services = {
    agents: { get: (id) => (id === 'owner' ? owner : undefined) },
    agentPresets: { presetForSession: (s) => (s === owner.session ? 'dsh-go-companion' : 'standard') },
    permissionPresets: { set: () => {}, current: () => 'workspace-write', resolve: (n) => ({ sandbox: n, approval: 'ask' }) },
    zyControlPolicy: { enabled: true },
    zyResearchBudget: { routes: () => [{ provider: 'test', model: 'local', free: true, efforts: ['default'] }] },
    workspaceRegistry: { list: () => [{ id: 'ws-1', path: '/owner-ws' }] },
  };
  const ctl = {
    async create() { return { sessionId: worker.id }; },
    async resolveAgent() { return { agent: worker }; },
    async prompt() { return { accepted: true }; },
    async rename() { return { title: 't', seq: 0 }; },
    async state() { return { cursor: 1, active: true, running: false, queue: [], pendingInput: [] }; },
    async events() { return { cursor: 1, records: events.map((e) => ({ type: 'event', event: e })), hasMore: false }; },
  };
  services.sessionController = ctl;
  const webCtx = { get: (name) => services[name] };
  const deps = { send: (res, status, body) => { res.status = status; res.body = body; }, readBody: async (req) => Buffer.from(JSON.stringify(req.body ?? {})), filePath: join(root, 'muse-tasks.json') };
  const routes = createMuseTaskRoutes(webCtx, deps);
  const currentEventId = 'a'.repeat(64);
  const prevEventId = 'b'.repeat(64);
  const intent = {
    ownerId: 'owner', hostId: 'current-host', chatSessionId: 'owner',
    currentEventId, ownerEventIds: [prevEventId, currentEventId], intentRevision: 3,
    goal: '检查工作区文件', constraints: [], targetRefs: [{ kind: 'url', url: 'https://example.org/', source: 'previous-owner-message' }],
  };
  let grants = 0;
  const out = await routes.standardWork({ chat: { sessionId: 'owner' }, goal: '检查工作区文件并汇报', operation: 'workspace', requestId: 'intent-native-1', intent }, () => { grants += 1; return true; }, signal);
  const ack = JSON.parse(out);
  assert.equal(ack.status, 'accepted');
  assert.equal(grants, 1);
  let [row] = await routes.index.list();
  assert.equal(row.originChatMessageId, currentEventId);
  assert.deepEqual(row.ownerEventIds, [prevEventId, currentEventId]);
  assert.equal(row.intentRevision, 3);
  assert.deepEqual(row.intentTargets, [{ kind: 'url', url: 'https://example.org/', source: 'previous-owner-message' }]);
  assert.equal(typeof row.acceptedAtMs, 'number');
  const seqAccepted = row.stateSeq;
  assert.ok(Number.isInteger(seqAccepted) && seqAccepted >= 1, `stateSeq bumped on acceptance: ${seqAccepted}`);

  // GET view exposes additive fields + projected controlState/reviewState/resultRef.
  const call = async (req, path) => { const res = {}; const handled = await routes.handle(req, res, path, new URL('http://x' + path)); assert.equal(handled, true); return res; };
  const getTask = () => call({ method: 'GET', url: `${MUSE_TASKS_PATH}/${row.taskId}`, headers: {} }, `${MUSE_TASKS_PATH}/${row.taskId}`);
  let view = (await getTask()).body.task;
  assert.equal(view.originChatMessageId, currentEventId);
  assert.deepEqual(view.ownerEventIds, [prevEventId, currentEventId]);
  assert.equal(view.intentRevision, 3);
  assert.equal(typeof view.acceptedAt, 'string');
  assert.equal(view.workSessionId, worker.id);
  assert.equal(view.controlState, 'accepted');
  assert.equal(view.stateSeq, seqAccepted);

  // Native turn completed -> completed with resultRef; review is independent delivery state.
  events = [
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ id: row.work.promptRequestId, source: { kind: 'plugin:dsh-go-bridge' }, content: [] }] } },
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    { seq: 3, type: 'assistant/message', time: 1700000000000, data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '已完成检查。' }] } } },
    { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  ctl.state = async () => ({ cursor: 4, active: false, running: false, queue: [], pendingInput: [] });
  view = (await getTask()).body.task;
  assert.equal(view.status, 'completed');
  assert.equal(view.controlState, 'completed');
  assert.equal(view.resultRef.kind, 'receipt');
  assert.equal(view.resultRef.receiptSeq, 3);
  assert.equal(view.resultRef.workSessionId, worker.id);
  assert.equal(view.reviewState, null, 'delivery unconfirmed until native review admission/delivery');

  // Supplement mutates state -> stateSeq strictly increases.
  await routes.supplement('owner', '只看只读文件', 'sup-native-1');
  [row] = await routes.index.list();
  assert.ok(row.stateSeq > seqAccepted, `supplement bumped stateSeq ${row.stateSeq} > ${seqAccepted}`);

  // Review delivered is visible independently of Work result.
  await routes.index.mutate((doc) => { const r = doc.tasks[0]; r.review = 'delivered'; r.deliveredMessageId = 'msg-report-1'; r.deliveredAt = 1700000002000; });
  view = (await getTask()).body.task;
  assert.equal(view.status, 'completed');
  assert.equal(view.reviewState, 'delivered');
  assert.equal(view.deliveredMessageId, 'msg-report-1');
  assert.equal(view.control.reviewState, 'delivered');
  assert.equal(view.control.review, 'queued', 'legacy wire enum stays compatible');

  // HTTP POST cannot inject intent fields (only trusted in-process input can). With control
  // policy enabled the HTTP manual-work route is closed (403); disable it here to test parsing.
  services.zyControlPolicy = undefined;
  const postBody = { v: 1, requestId: 'http-no-intent', chat: { sessionId: 'chat-http' }, goal: '普通任务', intent: { currentEventId, ownerEventIds: [currentEventId], intentRevision: 9 } };
  const res = {};
  const handled = await routes.handle({ method: 'POST', url: MUSE_TASKS_PATH, headers: { 'content-type': 'application/json' }, body: postBody }, res, MUSE_TASKS_PATH, new URL('http://x' + MUSE_TASKS_PATH));
  assert.equal(handled, true);
  assert.equal(res.status, 201);
  const rows = await routes.index.list();
  const plain = rows.find((r) => r.requestId === 'http-no-intent');
  assert.equal(plain.originChatMessageId, undefined);
  assert.equal(plain.ownerEventIds, undefined);
  assert.equal(plain.intentRevision, undefined);
});

test('host-side perf recorder summarizes stage deltas P50/P95 and keeps unknown cost separate', () => {
  let t = 1000;
  const rec = createStageRecorder(() => t);
  rec.start('s1');
  t += 10; rec.mark('s1', 'modelStartAt');
  t += 100; rec.mark('s1', 'firstTokenAt');
  t += 40; rec.mark('s1', 'acceptedAt');
  t += 500; rec.mark('s1', 'terminalAt');
  t += 20; rec.mark('s1', 'deliveredAt');
  rec.finish('s1', { requests: 1, totalTokens: 120, cost: 'unknown' });
  rec.start('s2');
  t += 20; rec.mark('s2', 'modelStartAt');
  t += 200; rec.mark('s2', 'firstTokenAt');
  t += 10; rec.mark('s2', 'acceptedAt');
  t += 300; rec.mark('s2', 'terminalAt');
  rec.finish('s2', { requests: 1, totalTokens: 80, cost: 'paid' });
  // A repeated mark never overwrites the first observed stage time.
  rec.start('s3');
  rec.mark('s3', 'firstTokenAt', 5000);
  assert.equal(rec.mark('s3', 'firstTokenAt', 9999), 5000);
  rec.finish('s3', { cost: 'free' });

  const summary = summarizeSamples(rec.samples());
  assert.equal(summary.count, 3);
  const stage = (label) => summary.stages.find((s) => s.label === label);
  assert.equal(stage('received→firstToken').n, 3);
  assert.equal(stage('received→firstToken').p50, 220);
  assert.equal(stage('received→terminal').n, 2);
  assert.equal(stage('received→delivered').n, 1);
  assert.equal(stage('received→modelStart').p95, 19.5);
  assert.equal(summary.totals.requests, 3);
  assert.equal(summary.totals.tokens, 200);
  assert.equal(summary.totals.unknownCostSamples, 1);
  assert.equal(percentile([5, 1, 3], 0.5), 3);
  assert.equal(percentile([], 0.5), null);
});
