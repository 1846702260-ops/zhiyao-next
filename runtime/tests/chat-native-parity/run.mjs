// Real isolated DSH rc.4 host: standard vs dsh-go-companion tool schemas, skills,
// native deny hook, synthetic MemOS six-tool discovery, live registry changes and
// direct Chat native execution. Local synthetic model only; never production 3081.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const bridgeDir = join(repoRoot, 'runtime', 'bridge', 'dsh-go-bridge');
const dshPrefix = process.env.DSH_PREFIX;
if (!dshPrefix) { console.error('DSH_PREFIX is required'); process.exit(2); }
const binJs = join(dshPrefix, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`); if (!ok) throw new Error('check failed: ' + name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, label, timeoutMs = 60000) => { const start = Date.now(); while (Date.now() - start < timeoutMs) { const v = await fn(); if (v) return v; await sleep(100); } throw new Error('timeout waiting for ' + label); };
const textOf = (value) => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join('\n');
  if (value && typeof value === 'object') {
    if (value.type === 'text' && typeof value.text === 'string') return value.text;
    if (Array.isArray(value.content)) return value.content.map(textOf).join('\n');
  }
  return '';
};
const sha = (value) => createHash('sha256').update(value).digest('hex');

const workRoot = process.env.PARITY_ROOT ? resolve(process.env.PARITY_ROOT) : await mkdtemp(join(tmpdir(), 'zy-chat-native-parity-'));
const homeDir = join(workRoot, 'home');
const dshHome = join(homeDir, '.dsh');
const cwd = join(workRoot, 'workspace');
await mkdir(cwd, { recursive: true });
await mkdir(dshHome, { recursive: true });
const marker = join(workRoot, 'parity-dynamic-on');
const fixtureFile = join(cwd, 'fixture.txt');
await writeFile(fixtureFile, 'PARITY_FIXTURE_CONTENT_42\n');

// ---- overlay: shared bridge rows + control overlay + fixture plugin ----
const patchText = await readFile(join(bridgeDir, 'cordis.patch.yml'), 'utf8');
const [, sharedRaw] = patchText.split('    # --- shared rows ---\n');
if (sharedRaw === undefined) throw new Error('shared rows marker missing');
let shared = sharedRaw.replace('name: dsh-go-bridge/companion/full-context', `name: ${join(bridgeDir, 'lib', 'companion', 'full-context.js')}`);
const { controlOverlay } = await import(join(bridgeDir, 'lib', 'companion', 'control-overlay.js'));
shared = controlOverlay(shared, bridgeDir) + `
    - id: parity-fixture
      name: ${join(here, 'fixture-plugin.mjs')}
      config:
        marker: ${JSON.stringify(marker)}
`;
const overlay = `- insert:\n    - id: dsh-go-bridge\n      name: ${join(bridgeDir, 'lib', 'index.js')}\n      config:\n        appExecHosts: true\n${shared}`;
const overlayPath = join(workRoot, 'overlay.yml');
await writeFile(overlayPath, overlay);

// ---- synthetic Messages-protocol model (local only) ----
const requests = [];
function sse(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`); }
function startText(res, text) {
  sse(res, 'message_start', { message: { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model: 'parity-model', content: [], usage: { input_tokens: 8, output_tokens: 1 } } });
  sse(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  sse(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
  sse(res, 'content_block_stop', { index: 0 });
  sse(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } });
  sse(res, 'message_stop', {});
}
function toolUse(res, name, input) {
  sse(res, 'message_start', { message: { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model: 'parity-model', content: [], usage: { input_tokens: 8, output_tokens: 1 } } });
  sse(res, 'content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_' + randomUUID(), name, input: {} } });
  sse(res, 'content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  sse(res, 'content_block_stop', { index: 0 });
  sse(res, 'message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 6 } });
  sse(res, 'message_stop', {});
}
function decide(body) {
  const system = textOf(body.system);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  const userText = textOf(lastUser?.content);
  const lastMessage = messages.at(-1);
  const lastResults = Array.isArray(lastMessage?.content) ? lastMessage.content.filter(c => c.type === 'tool_result') : [];
  if (/create a concise title|generate a (concise )?title|会话标题/i.test(system)) return { kind: 'text', text: 'Parity session' };
  if (lastResults.length) {
    const last = lastResults.at(-1);
    const out = textOf(last.content);
    return { kind: 'text', text: 'TOOL_DONE ' + out.replace(/\s+/g, ' ').slice(0, 140) };
  }
  if (userText.includes('PARITY_READ')) return { kind: 'tool', name: 'read', input: { file_path: fixtureFile } };
  if (userText.includes('PARITY_SKILL')) return { kind: 'tool', name: 'skill', input: { name: 'dsh-doc' } };
  if (userText.includes('PARITY_MEMOS')) return { kind: 'tool', name: 'memos_search', input: { query: '风筝', maxResults: 2 } };
  if (userText.includes('PARITY_DENY')) return { kind: 'tool', name: 'bash', input: { description: 'parity deny probe', command: 'echo PARITY_DENY' } };
  return { kind: 'text', text: 'PARITY_PLAIN_OK' };
}
const mock = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: 'parity-model', object: 'model' }] }));
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/messages') { res.writeHead(404).end(); return; }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const system = textOf(body.system);
  const all = JSON.stringify(body.messages ?? []);
  const nonce = [...all.matchAll(/nonce=([0-9a-f-]{36})/g)].at(-1)?.[1] ?? null;
  const entry = { at: Date.now(), sessionId: req.headers['x-deepseek-harness-session-id'] ?? null, nonce, model: body.model ?? null,
    systemHead: system.replace(/\s+/g, ' ').slice(0, 120), tools: Array.isArray(body.tools) ? body.tools : [] };
  requests.push(entry);
  const plan = decide(body);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  if (plan.kind === 'tool') toolUse(res, plan.name, plan.input); else startText(res, plan.text);
  res.end();
});
await new Promise(ok => mock.listen(0, '127.0.0.1', ok));
const mockPort = mock.address().port;

// ---- start real host ----
const hostLogs = [];
function startHost() {
  const child = spawn(process.execPath, [binJs, 'web', '--patch', overlayPath, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: workRoot,
    env: { ...process.env, HOME: homeDir, DSH_HOME: dshHome, TZ: 'Asia/Shanghai', LANG: 'C.UTF-8',
      DEEPSEEK_API_KEY: 'parity-isolated-key', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + mockPort },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, url: null, log: '' };
  const onData = d => { const s = String(d); state.log += s; hostLogs.push(s); const m = state.log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/); if (m) state.url = m[1]; };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  state.exited = new Promise(resolveExit => child.on('exit', (code, signal) => resolveExit({ code, signal })));
  return state;
}
async function stopHost(state) {
  if (!state || state.child.exitCode !== null) return;
  state.child.kill('SIGTERM');
  await Promise.race([state.exited, sleep(5000)]);
  if (state.child.exitCode === null) { state.child.kill('SIGKILL'); await state.exited; }
}
async function login(url) {
  const res = await fetch(url, { redirect: 'manual' });
  const cookie = (res.headers.getSetCookie?.() ?? []).map(c => c.split(';', 1)[0]).join('; ');
  if (!cookie) throw new Error('login failed: HTTP ' + res.status);
  return cookie;
}
function client(url, cookie) {
  const base = new URL(url).origin;
  const headers = { cookie, origin: base };
  return {
    base,
    async rpc(method, args) {
      const rpcId = randomUUID();
      const res = await fetch(`${base}/api/${method}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }) });
      const body = await res.json();
      if (!body?.result?.ok) throw new Error(`${method}: ${JSON.stringify(body?.result?.error)}`);
      return body.result.value;
    },
  };
}

const evidence = { at: new Date().toISOString(), kind: 'isolated synthetic parity', workRoot, dshPrefix, model: 'local synthetic Messages fixture; no real provider cost',
  checks, sessions: {}, schema: {}, tools: {}, dynamic: {}, timing: {} };
let host;
let exitCode = 1;
try {
  host = startHost();
  await waitFor(() => { if (host.child.exitCode !== null) throw new Error('host exited early'); return host.url; }, 'host startup', 180000);
  const cookie = await login(host.url);
  let api = client(host.url, cookie);
  const caps = await api.rpc('session/capabilities', {}).catch(() => null);
  evidence.host = { port: new URL(host.url).port, capabilities: caps };

  const sessions = {};
  for (const [key, agentPreset] of [['chat', 'dsh-go-companion'], ['standard', 'standard']]) {
    const created = await api.rpc('session/create', { request: { agentPreset, cwd } });
    sessions[key] = created.sessionId;
    // Pin the same owner permission preset on both sessions (native permission log event).
    const cmd = await api.rpc('commands/execute', { agentId: created.sessionId, line: '/permission workspace-write', submittedAttachments: [] });
    evidence.sessions[key] = { sessionId: created.sessionId, preset: agentPreset, permissionCommand: cmd?.result ?? cmd };
  }
  const eventsOf = async key => (await api.rpc('session/events', { request: { address: { kind: 'session', sessionId: sessions[key] }, maxMessages: 600 } })).records.map(r => r.event);
  const turns = { chat: 0, standard: 0 };
  async function ask(key, markerText) {
    const nonce = randomUUID();
    const text = `${markerText} nonce=${nonce}`;
    const before = requests.length;
    const beforeEvents = (await eventsOf(key)).length;
    const started = Date.now();
    await api.rpc('session/prompt', { request: { sessionId: sessions[key], requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] } });
    await waitFor(async () => (await eventsOf(key)).filter(e => e.type === 'turn/end').length > turns[key], `turn end ${key} ${markerText}`, 60000);
    turns[key]++;
    const reqs = requests.slice(before).filter(r => r.nonce === nonce);
    const events = (await eventsOf(key)).slice(beforeEvents);
    const toolCalls = events.filter(e => e.type === 'tool/call').map(e => ({ name: e.data.name, args: e.data.arguments ?? e.data.input ?? null }));
    const toolResults = events.filter(e => e.type === 'tool/result').map(e => ({ isError: e.data.isError ?? e.data.message?.isError ?? null, text: textOf(e.data.message?.content ?? e.data.content ?? e.data).replace(/\s+/g, ' ').slice(0, 500) }));
    evidence.timing[`${key}:${markerText}:${nonce}`] = { requestCount: reqs.length, totalMs: Date.now() - started, synthetic: true };
    return { nonce, requests: reqs, events, toolCalls, toolResults };
  }
  const canonical = (tools) => [...tools].sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const chatToolsRun = await ask('chat', 'PARITY_TOOLS');
  const stdToolsRun = await ask('standard', 'PARITY_TOOLS');
  const chatTools = canonical(chatToolsRun.requests[0]?.tools ?? []);
  const stdTools = canonical(stdToolsRun.requests[0]?.tools ?? []);
  const chatNative = chatTools.filter(t => t.name !== 'zy_read');
  evidence.schema.chat = { count: chatTools.length, names: chatTools.map(t => t.name), sha256: sha(JSON.stringify(chatTools)) };
  evidence.schema.standard = { count: stdTools.length, names: stdTools.map(t => t.name), sha256: sha(JSON.stringify(stdTools)) };
  evidence.schema.nativeEqual = JSON.stringify(chatNative) === JSON.stringify(stdTools);
  evidence.schema.missingFromChat = stdTools.filter(t => !chatNative.some(x => x.name === t.name)).map(t => t.name);
  evidence.schema.extraInChat = chatNative.filter(t => !stdTools.some(x => x.name === t.name)).map(t => t.name);
  evidence.schema.zyReadPresent = chatTools.some(t => t.name === 'zy_read');
  evidence.schema.models = { chat: chatToolsRun.requests[0]?.model, standard: stdToolsRun.requests[0]?.model };
  evidence.schema.systemPrompt = { chatHead: chatToolsRun.requests[0]?.systemHead, standardHead: stdToolsRun.requests[0]?.systemHead };
  evidence.schema.nativeTools = chatTools.filter(t => t.name !== 'zy_read');
  evidence.schema.chatFullTools = chatTools;
  evidence.schema.standardFullTools = stdTools;

  check('both sessions resolved with same cwd/preset', !!sessions.chat && !!sessions.standard, evidence.sessions);
  check('same model envelope for both tool schemas', evidence.schema.models.chat && evidence.schema.models.chat === evidence.schema.models.standard, evidence.schema.models);
  check('Chat native tool schema equals standard', evidence.schema.nativeEqual, { missing: evidence.schema.missingFromChat, extra: evidence.schema.extraInChat });
  check('Chat keeps zy_read compatibility tool', evidence.schema.zyReadPresent);
  check('Chat keeps Chen Zhiyao persona', /陈知遥/.test(chatToolsRun.requests[0]?.systemHead ?? '') || /陈知遥/.test(textOf(chatToolsRun.requests[0]?.system ?? '')), evidence.schema.systemPrompt);
  check('native web/fs/bash/skill tools present in Chat', ['bash','read','write','web_search','web_fetch','skill'].every(n => chatTools.some(t => t.name === n)));
  const memosNames = ['memos_search','memos_get','memos_timeline','memos_environment','memos_skill_list','memos_skill_get'];
  check('synthetic MemOS six tools discovered in Chat and Work', memosNames.every(n => chatTools.some(t => t.name === n) && stdTools.some(t => t.name === n)));

  // Direct native execution in Chat vs Work: skill, MemOS invoke, read, policy deny.
  for (const key of ['chat', 'standard']) {
    const skill = await ask(key, 'PARITY_SKILL');
    check(`${key} native skill tool invoked`, skill.toolCalls.some(c => c.name === 'skill') && skill.toolResults.some(r => r.text.length > 50), { calls: skill.toolCalls.map(c => c.name), result: skill.toolResults[0]?.text?.slice(0, 100) });
    const memos = await ask(key, 'PARITY_MEMOS');
    check(`${key} native memos_search invoked`, memos.toolCalls.some(c => c.name === 'memos_search') && memos.toolResults.some(r => r.text.includes('PARITY_MEMORY_BLUE')), memos.toolResults[0]?.text?.slice(0, 120));
    const read = await ask(key, 'PARITY_READ');
    check(`${key} native read readback`, read.toolCalls.some(c => c.name === 'read') && read.toolResults.some(r => r.text.includes('PARITY_FIXTURE_CONTENT_42')), read.toolResults[0]?.text?.slice(0, 120));
    const denied = await ask(key, 'PARITY_DENY');
    evidence.tools[`${key}_deny`] = denied.toolResults;
    check(`${key} native pre-execute deny applies`, denied.toolCalls.some(c => c.name === 'bash') && denied.toolResults.some(r => /parity native policy deny/i.test(r.text)), denied.toolResults[0]?.text?.slice(0, 160));
  }

  // Live dynamic registry: no stale cached schema.
  await writeFile(marker, 'on');
  const dynChat = await ask('chat', 'PARITY_DYNAMIC');
  const dynStd = await ask('standard', 'PARITY_DYNAMIC');
  await rm(marker, { force: true });
  const offChat = await ask('chat', 'PARITY_TOOLS');
  const offStd = await ask('standard', 'PARITY_TOOLS');
  evidence.dynamic = { on: { chat: dynChat.requests[0]?.tools?.some(t => t.name === 'parity_dynamic'), standard: dynStd.requests[0]?.tools?.some(t => t.name === 'parity_dynamic') },
    off: { chat: !offChat.requests[0]?.tools?.some(t => t.name === 'parity_dynamic'), standard: !offStd.requests[0]?.tools?.some(t => t.name === 'parity_dynamic') } };
  check('dynamic tool appears live in both presets', evidence.dynamic.on.chat && evidence.dynamic.on.standard);
  check('dynamic tool disappears live in both presets', evidence.dynamic.off.chat && evidence.dynamic.off.standard);

  // Native direct execution in Chat only for count/timing: already covered by loops above.
  evidence.ok = true;
  exitCode = 0;
  console.log('\nALL PARITY CHECKS PASSED (' + checks.length + ')');
} catch (error) {
  evidence.ok = false;
  evidence.error = String(error?.stack ?? error);
  console.error('\nPARITY FAILED:', error?.stack ?? error);
} finally {
  evidence.finishedAt = new Date().toISOString();
  evidence.checks = checks;
  await stopHost(host).catch(() => {});
  mock.closeAllConnections?.(); await new Promise(resolveClose => mock.close(resolveClose));
  await writeFile(join(workRoot, 'evidence.json'), JSON.stringify(evidence, null, 2));
  await writeFile(join(workRoot, 'host.log'), hostLogs.join('').replace(/token=[A-Za-z0-9_-]+/g, 'token=<redacted>'));
  console.log('evidence:', join(workRoot, 'evidence.json'));
}
process.exit(exitCode);
