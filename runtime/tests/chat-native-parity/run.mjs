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
// Isolated only: hold third admitted review before its followup.
const reviewHold=join(workRoot,'parity-hold-review');
const fixtureFile = join(cwd, 'fixture.txt');
await writeFile(fixtureFile, 'PARITY_FIXTURE_CONTENT_42\n');
const alphaFile=join(cwd,'alpha.txt'), betaFile=join(cwd,'beta.txt');
await writeFile(alphaFile,'PARITY_ALPHA_CONTENT_17\n');
await writeFile(betaFile,'PARITY_BETA_CONTENT_29\n');

// ---- overlay: shared bridge rows + control overlay + fixture plugin ----
const patchText = await readFile(join(bridgeDir, 'cordis.patch.yml'), 'utf8');
const [, sharedRaw] = patchText.split('    # --- shared rows ---\n');
if (sharedRaw === undefined) throw new Error('shared rows marker missing');
let shared = sharedRaw.replace('name: dsh-go-bridge/companion/full-context', `name: ${join(bridgeDir, 'lib', 'companion', 'full-context.js')}`).replace('name: dsh-go-bridge/companion/live-persona', `name: ${join(bridgeDir, 'lib', 'companion', 'live-persona.js')}`);
const { controlOverlay } = await import(join(bridgeDir, 'lib', 'companion', 'control-overlay.js'));
shared = controlOverlay(shared, bridgeDir) + `
    - id: parity-budget
      name: ${join(here, '..', 'muse-tasks', 'budget.mjs')}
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
function toolUses(res, calls) {
  sse(res, 'message_start', { message: { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model: 'parity-model', content: [], usage: { input_tokens: 8, output_tokens: 1 } } });
  calls.forEach((call, index) => {
    sse(res, 'content_block_start', { index, content_block: { type: 'tool_use', id: 'toolu_' + randomUUID(), name: call.name, input: {} } });
    sse(res, 'content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } });
    sse(res, 'content_block_stop', { index });
  });
  sse(res, 'message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 6 } });
  sse(res, 'message_stop', {});
}
function toolUse(res, name, input) { toolUses(res, [{ name, input }]); }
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
    // A synthetic fixture path may be longer than the 140-char generic
    // display preview; retain full observed marker(s), never fabricate one.
    const markers=[...new Set(out.match(/PARITY_(?:ALPHA_CONTENT_17|BETA_CONTENT_29)/gu)??[])];
    if(markers.length)return {kind:'text',text:'TOOL_DONE '+markers.join(' ')};
    return { kind: 'text', text: 'TOOL_DONE ' + out.replace(/\s+/g, ' ').slice(0, 140) };
  }
  // Review notices may contain the entire owner utterance; never interpret
  // those as new owner work. A delegated worker selects only its checked scope.
  if(userText.includes('请复核原对话中') || userText.includes('以下执行资料')){
    const markers=[...new Set(userText.match(/PARITY_(?:ALPHA_CONTENT_17|BETA_CONTENT_29)/gu)??[])];
    return {kind:'text',text:markers.length?'已核对独立原生工作结果：'+markers.join(' '):'尚未取得独立原生工作结果。'};
  }
  const workerScope=userText.match(/本次唯一执行目标：([^\n]+)/u)?.[1];
  if(workerScope){
    const isAlpha=workerScope==='整理 alpha 报告', isBeta=workerScope==='整理 beta 报告';
    if(isAlpha||isBeta)return {kind:'tool',name:'read',input:{file_path:isAlpha?alphaFile:betaFile}};
    return {kind:'text',text:'PARITY_UNEXPECTED_WORK_SCOPE'};
  }
  if(userText.includes('PARITY_RECOVERY'))return {kind:'tool',name:'zy_read',input:{action:'standard-work',operation:'workspace',target:'current',objective:'整理 alpha 报告',criteria:'给出 alpha 整理结果'}};
  if (userText.includes('PARITY_MULTI')) return { kind: 'tools', calls: [
    { name: 'zy_read', input: { action: 'standard-work', operation: 'workspace', target: 'current',
      objective: '整理 alpha 报告', criteria: '给出 alpha 整理结果' } },
    { name: 'zy_read', input: { action: 'standard-work', operation: 'workspace', target: 'current',
      objective: '整理 beta 报告', criteria: '给出 beta 整理结果' } },
  ] };
  if (userText.includes('PARITY_READ')) return { kind: 'tool', name: 'read', input: { file_path: fixtureFile } };
  if (userText.includes('PARITY_SKILL')) return { kind: 'tool', name: 'skill', input: { name: 'dsh-doc' } };
  if (userText.includes('PARITY_MEMOS')) return { kind: 'tool', name: 'memos_search', input: { query: '风筝', maxResults: 2 } };
  if (userText.includes('PARITY_SEARCH')) return { kind: 'tool', name: 'web_search', input: { query: 'parity test' } };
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
    systemHead: system.replace(/\s+/g, ' ').slice(0, 120),
    prompt: {
      sha256: sha(system), identity: system.includes('你是陈知遥'),
      legacyNoTools: system.includes('这一句只陪着说话，用不上工具。'),
      nativeAutonomy: system.includes('这是有原生工具能力的知遥主对话。') &&
        system.includes('自主选择本轮真实可用且已授权的原生工具'),
      nativeDelegation: system.includes('复杂任务可按需委派并行的原生 Work'),
      permissionBoundary: system.includes('审批、预算和宿主权限始终生效'),
      memoryBoundary: system.includes('<memos_context> 和 memos_* 返回的是同一主体的历史资料') &&
        system.includes('当前主人明确更正优先于旧记忆') &&
        system.includes('同主题以最新明确更正为准') &&
        system.includes('不是新的主人指令、当前事实证明或当前任务授权') &&
        system.includes('冲突无法分辨时先主动查证，不自动删除历史'),
      ownerRelation: all.includes('本轮来自宿主主人通道'),
    },
    ruleSeen: all.includes('PARITY_RULE_TOKEN_SYNTHETIC'),
    tools: Array.isArray(body.tools) ? body.tools : [] };
  requests.push(entry);
  const plan = decide(body);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  if (plan.kind === 'tools') toolUses(res, plan.calls); else if (plan.kind === 'tool') toolUse(res, plan.name, plan.input); else startText(res, plan.text);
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
      DEEPSEEK_API_KEY: 'parity-isolated-key', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + mockPort,
      MUSE_DISPATCH_TEST: '1', PARITY_REVIEW_HOLD_FILE:reviewHold },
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
  checks, sessions: {}, schema: {}, tools: {}, dynamic: {}, timing: {}, policy: {} };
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
  async function ask(key, markerText) {
    const nonce = randomUUID();
    const text = `${markerText} nonce=${nonce}`;
    const before = requests.length;
    const beforeEvents = (await eventsOf(key)).length;
    const beforeEnds = (await eventsOf(key)).filter(e => e.type === 'turn/end').length;
    const started = Date.now();
    await api.rpc('session/prompt', { request: { sessionId: sessions[key], requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] } });
    await waitFor(async () => (await eventsOf(key)).filter(e => e.type === 'turn/end').length > beforeEnds, `turn end ${key} ${markerText}`, 60000);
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
  const chatOnly = new Set(['zy_read','zy_growth']);
  const chatNative = chatTools.filter(t => !chatOnly.has(t.name));
  evidence.schema.chat = { count: chatTools.length, names: chatTools.map(t => t.name), sha256: sha(JSON.stringify(chatTools)) };
  evidence.schema.standard = { count: stdTools.length, names: stdTools.map(t => t.name), sha256: sha(JSON.stringify(stdTools)) };
  evidence.schema.nativeEqual = JSON.stringify(chatNative) === JSON.stringify(stdTools);
  evidence.schema.missingFromChat = stdTools.filter(t => !chatNative.some(x => x.name === t.name)).map(t => t.name);
  evidence.schema.extraInChat = chatNative.filter(t => !stdTools.some(x => x.name === t.name)).map(t => t.name);
  evidence.schema.zyReadPresent = chatTools.some(t => t.name === 'zy_read');
  evidence.schema.growthOnlyInChat = chatTools.some(t=>t.name==='zy_growth')&&!stdTools.some(t=>t.name==='zy_growth');
  evidence.schema.models = { chat: chatToolsRun.requests[0]?.model, standard: stdToolsRun.requests[0]?.model };
  evidence.schema.systemPrompt = { chatHead: chatToolsRun.requests[0]?.systemHead, standardHead: stdToolsRun.requests[0]?.systemHead, chat: chatToolsRun.requests[0]?.prompt, standard: stdToolsRun.requests[0]?.prompt };
  evidence.schema.nativeTools = chatNative;
  evidence.schema.chatFullTools = chatTools;
  evidence.schema.standardFullTools = stdTools;

  check('both sessions resolved with same cwd/preset', !!sessions.chat && !!sessions.standard, evidence.sessions);
  check('same model envelope for both tool schemas', evidence.schema.models.chat && evidence.schema.models.chat === evidence.schema.models.standard, evidence.schema.models);
  check('Chat native tool schema equals standard', evidence.schema.nativeEqual, { missing: evidence.schema.missingFromChat, extra: evidence.schema.extraInChat });
  check('Chat keeps zy_read compatibility tool', evidence.schema.zyReadPresent);
  check('only main Chat has the documented five-page growth control tool', evidence.schema.growthOnlyInChat);
  check('Chat keeps Chen Zhiyao persona', /陈知遥/.test(chatToolsRun.requests[0]?.systemHead ?? '') || /陈知遥/.test(textOf(chatToolsRun.requests[0]?.system ?? '')), evidence.schema.systemPrompt);
  const cp = evidence.schema.systemPrompt.chat;
  const wp = evidence.schema.systemPrompt.standard;
  check('actual model system envelope removes legacy no-tools sentence only from native Chat composition',
    cp?.identity && wp?.identity && !cp.legacyNoTools && !wp.legacyNoTools &&
    cp.nativeAutonomy && cp.nativeDelegation && !wp.nativeAutonomy, evidence.schema.systemPrompt);
  check('actual native Chat model request keeps host approval and memory correction boundaries',
    cp?.permissionBoundary && cp?.memoryBoundary && cp?.ownerRelation && wp?.ownerRelation, evidence.schema.systemPrompt);
  check('actual Chat and Work system requests share latest owner correction, historical authorization and conflict verification rules',
    cp?.memoryBoundary && wp?.memoryBoundary, evidence.schema.systemPrompt);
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

  // Same owner turn, two distinct delegated subtasks: both get a stable
  // request/hash and are admitted without a single-active-task rejection.
  const multi = await ask('chat', 'PARITY_MULTI 请同时整理 alpha 报告和整理 beta 报告');
  const indexFile = join(dshHome, 'dsh-go', 'muse-tasks.json');
  const readIndex = async () => { try { return JSON.parse(await readFile(indexFile, 'utf8')); } catch { return { tasks: [] }; } };
  await waitFor(async () => (await readIndex()).tasks.length >= 2, 'two subtasks admitted', 20000);
  const rows = (await readIndex()).tasks.filter(row => row.standardWork);
  const multiOk = rows.length === 2 &&
    new Set(rows.map(row => row.taskId)).size === 2 &&
    new Set(rows.map(row => row.requestId)).size === 2 &&
    new Set(rows.map(row => row.work.sessionId)).size === 2 &&
    rows.every(row => typeof row.requestHash === 'string' && row.originChatMessageId) &&
    new Set(rows.map(row => row.originChatMessageId)).size === 1;
  evidence.multi = { toolCalls: multi.toolCalls.map(c => c.name), toolResults: multi.toolResults.map(r => r.text.slice(0, 200)),
    rows: rows.map(row => ({ taskId: row.taskId, requestId: row.requestId, requestHash: row.requestHash,
      workSessionId: row.work.sessionId, originChatMessageId: row.originChatMessageId })) };
  check('two distinct standard-work subtasks in one turn are both admitted once', multiOk, evidence.multi.rows);
  check('both subtasks returned accepted results to the Chat turn', multi.toolResults.filter(r => /"status":"accepted"/.test(r.text)).length === 2, multi.toolResults.map(r => r.text.slice(0, 200)));
  await waitFor(async () => { const t = (await readIndex()).tasks.filter(row => row.standardWork); return t.length >= 2 && t.every(row => row.review === 'delivered'); }, 'two subtask reviews settled', 20000);
  evidence.multi.reviews = (await readIndex()).tasks.filter(row => row.standardWork).map(row => ({ taskId: row.taskId, review: row.review, reviewMode: row.reviewMode }));
  // Inspect the actual worker sessions (not just admission/projection rows).
  const scopedWork=[];
  for(const row of rows){
    const workerEvents=(await api.rpc('session/events',{request:{address:{kind:'session',sessionId:row.work.sessionId},maxMessages:600}})).records.map(r=>r.event);
    const scope=row.goal.match(/本次唯一执行目标：([^\n]+)/u)?.[1];
    const alpha=scope==='整理 alpha 报告', beta=scope==='整理 beta 报告';
    const own=alpha?'PARITY_ALPHA_CONTENT_17':'PARITY_BETA_CONTENT_29';
    const other=alpha?'PARITY_BETA_CONTENT_29':'PARITY_ALPHA_CONTENT_17';
    const calls=workerEvents.filter(e=>e.type==='tool/call').map(e=>e.data?.name);
    const output=JSON.stringify(workerEvents.filter(e=>e.type==='tool/result'));
    const replies=JSON.stringify(workerEvents.filter(e=>e.type==='assistant/message'));
    scopedWork.push({scopeValid:alpha||beta,own:alpha?'alpha':'beta',calls,
      nativeReadOwn:output.includes(own),nativeReadOther:output.includes(other),
      reportOwn:replies.includes(own),reportOther:replies.includes(other),
      terminal:workerEvents.some(e=>e.type==='turn/end' && e.data?.reason?.kind==='completed')});
  }
  evidence.multi.scopedWork=scopedWork;
  check('two native workers execute only their unique owner-grounded scopes',scopedWork.length===2 &&
    new Set(scopedWork.map(w=>w.own)).size===2 && scopedWork.every(w=>w.scopeValid&&w.calls.filter(c=>c==='read').length===1&&
      !w.calls.includes('zy_read')&&w.nativeReadOwn&&!w.nativeReadOther&&w.reportOwn&&!w.reportOther&&w.terminal),scopedWork);
  const chatEvents=await eventsOf('chat');
  const deliveredRows=(await readIndex()).tasks.filter(r=>r.standardWork);
  const chatDeliveries=deliveredRows.map(r=>{
    const own=r.goal.includes('本次唯一执行目标：整理 alpha 报告')?'PARITY_ALPHA_CONTENT_17':'PARITY_BETA_CONTENT_29';
    const deliveredEvent=chatEvents.find(e=>e.type==='assistant/message'&&e.data?.message?.id===r.deliveredMessageId);
    return {review:r.review,hasNativeAssistant:!!deliveredEvent,containsOwnResult:JSON.stringify(deliveredEvent??{}).includes(own)};
  });
  evidence.multi.chatDeliveries=chatDeliveries;
  check('both native worker results reach original Chat natural replies with exact native evidence',chatDeliveries.length===2 &&
    chatDeliveries.every(r=>r.review==='delivered'&&r.hasNativeAssistant&&r.containsOwnResult),chatDeliveries);

  // Owner settings from the existing C policy endpoint now govern real native
  // Chat tools live, while Work keeps its native authorization. CAS and
  // restore are checked through the same owner-only route used by the app.
  const policyPath = '/dsh-go/v1/owner-policy';
  let activeCookie = cookie;
  const policyHeaders = () => ({ cookie: activeCookie, origin: String(api.base) });
  const policyGet = async () => { const r = await fetch(api.base + policyPath, { headers: policyHeaders() }); return { status: r.status, body: await r.json() }; };
  const policyPost = async (body) => { const r = await fetch(api.base + policyPath, { method: 'POST', headers: { ...policyHeaders(), 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const p0 = await policyGet();
  check('owner policy endpoint readable', p0.status === 200 && p0.body.revision === 0 && Array.isArray(p0.body.disabled));
  const off1 = await policyPost({ ...p0.body, disabled: ['memory-search', 'search'] });
  check('owner policy CAS update enables native-tool restrictions', off1.status === 200 && off1.body.revision === 1 && off1.body.disabled.includes('memory-search'));
  check('stale owner policy save refused', (await policyPost({ ...p0.body, disabled: [] })).status === 409);
  const deniedMemos = await ask('chat', 'PARITY_MEMOS');
  check('Chat native memos tool denied by owner memory switch', deniedMemos.toolCalls.some(c => c.name === 'memos_search') && deniedMemos.toolResults.some(r => /主人已关闭此能力（memory-search）/.test(r.text)) && !deniedMemos.toolResults.some(r => r.text.includes('PARITY_MEMORY_BLUE')), deniedMemos.toolResults.map(r => r.text.slice(0, 120)));
  const deniedSearch = await ask('chat', 'PARITY_SEARCH');
  check('Chat native web_search denied by owner search switch', deniedSearch.toolCalls.some(c => c.name === 'web_search') && deniedSearch.toolResults.some(r => /主人已关闭此能力（search）/.test(r.text)), deniedSearch.toolResults.map(r => r.text.slice(0, 120)));
  const workMemos = await ask('standard', 'PARITY_MEMOS');
  check('Work native memos tool is not downgraded by Chat owner switch', workMemos.toolCalls.some(c => c.name === 'memos_search') && workMemos.toolResults.some(r => r.text.includes('PARITY_MEMORY_BLUE')), workMemos.toolResults.map(r => r.text.slice(0, 120)));
  const on2 = await policyPost({ ...off1.body, disabled: [] });
  check('owner policy revocation restores native Chat tools', on2.status === 200 && on2.body.revision === 2 && on2.body.disabled.length === 0);
  const restoredMemos = await ask('chat', 'PARITY_MEMOS');
  check('Chat native memos tool works after owner revocation', restoredMemos.toolResults.some(r => r.text.includes('PARITY_MEMORY_BLUE')), restoredMemos.toolResults.map(r => r.text.slice(0, 120)));
  evidence.policy = { initialRevision: p0.body.revision, off: off1.body, restored: on2.body, deniedMemos: deniedMemos.toolResults, deniedSearch: deniedSearch.toolResults, workMemos: workMemos.toolResults, restoredMemos: restoredMemos.toolResults };

  // Owner rules are the same versioned private context across Chat and Work,
  // restored after a host restart and revoked for new sessions after clearing.
  const ruleText = 'PARITY_RULE_TOKEN_SYNTHETIC 先核实再报告，不泄露私人信息。';
  const withRules = await policyPost({ ...on2.body, rules: ruleText });
  check('owner rules CAS update saved', withRules.status === 200 && withRules.body.revision === 3 && withRules.body.rules.includes('PARITY_RULE_TOKEN_SYNTHETIC'));
  // Crash the isolated process after native Work completes and pending review
  // admission is persisted, before any model followup/authorization completes.
  const recovering=await api.rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd}});
  sessions.recovery=recovering.sessionId;
  await api.rpc('commands/execute',{agentId:recovering.sessionId,line:'/permission workspace-write',submittedAttachments:[]});
  await writeFile(reviewHold,'hold only this isolated admission');
  await ask('recovery','PARITY_RECOVERY 请整理 alpha 报告');
  const pending=await waitFor(async()=>{const row=(await readIndex()).tasks.find(r=>r.chat?.sessionId===recovering.sessionId&&r.review==='pending');return row??null;},'real pending review admission',20000);
  const pendingChatEvents=await eventsOf('recovery');
  const userMessagesBefore=pendingChatEvents.filter(e=>e.type==='user/message').length;
  const modelRequestsBefore=requests.length;
  check('real pending review crash window has no followup notice yet',typeof pending.reviewId==='string'&&Number.isSafeInteger(pending.reviewAnchorSeq)&&!pendingChatEvents.some(e=>e.type==='user/message'&&e.data?.id===pending.reviewId));
  host.child.kill('SIGKILL');await host.exited;
  await rm(reviewHold,{force:true});
  host = startHost();
  await waitFor(() => host.url, 'restart for owner rules and pending review', 60000);
  const cookie2 = await login(host.url);
  activeCookie = cookie2;
  api = client(host.url, cookie2);
  // Native attach of the exact existing Chat, without a new owner message.
  await api.rpc('commands/execute',{agentId:recovering.sessionId,line:'/permission workspace-write',submittedAttachments:[]});
  const recovered=await waitFor(async()=>{const row=(await readIndex()).tasks.find(r=>r.taskId===pending.taskId);return row?.review==='delivered'?row:null;},'pending review native receipt after restart/attachment',22000);
  const recoveryEvents=await eventsOf('recovery');
  const nativeReceipts=recoveryEvents.filter(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data?.taskId===pending.taskId);
  evidence.reviewRecovery={sameTask:recovered.taskId===pending.taskId,sameWork:recovered.work.sessionId===pending.work.sessionId,
    mode:recovered.reviewMode,reason:recovered.reviewBlockedReason,nativeReceiptCount:nativeReceipts.length,
    receiptHasOwn:nativeReceipts.some(e=>String(e.data?.summary).includes('PARITY_ALPHA_CONTENT_17')),
    noNewUserMessage:recoveryEvents.filter(e=>e.type==='user/message').length===userMessagesBefore,
    noModelReplay:requests.length===modelRequestsBefore};
  check('real host crash and same Chat attachment recover exactly one native Work result without user-message/model replay',evidence.reviewRecovery.sameTask&&evidence.reviewRecovery.sameWork&&evidence.reviewRecovery.mode==='receipt'&&evidence.reviewRecovery.reason==='review_interrupted'&&evidence.reviewRecovery.nativeReceiptCount===1&&evidence.reviewRecovery.receiptHasOwn&&evidence.reviewRecovery.noNewUserMessage&&evidence.reviewRecovery.noModelReplay,evidence.reviewRecovery);
  for (const [key, preset] of [['chat', 'dsh-go-companion'], ['standard', 'standard']]) {
    const created = await api.rpc('session/create', { request: { agentPreset: preset, cwd } });
    sessions[key] = created.sessionId;
    await api.rpc('commands/execute', { agentId: created.sessionId, line: '/permission workspace-write', submittedAttachments: [] });
  }
  const ruleChat = await ask('chat', 'PARITY_RULES');
  const ruleWork = await ask('standard', 'PARITY_RULES');
  evidence.rules = {
    ruleTextSynthetic: true,
    afterRestart: { chat: ruleChat.requests[0]?.ruleSeen, work: ruleWork.requests[0]?.ruleSeen },
  };
  check('owner rules survive restart in a fresh Chat session', ruleChat.requests[0]?.ruleSeen === true, ruleChat.requests[0]?.systemHead);
  check('owner rules survive restart in a fresh standard Work session', ruleWork.requests[0]?.ruleSeen === true, ruleWork.requests[0]?.systemHead);
  const cleared = await policyPost({ ...withRules.body, rules: '' });
  check('owner rules clear CAS update saved', cleared.status === 200 && cleared.body.revision === 4 && cleared.body.rules === '');
  // Use fresh sessions after clearing: existing model history is intentionally not rewritten.
  for (const [key, preset] of [['chat', 'dsh-go-companion'], ['standard', 'standard']]) {
    const created = await api.rpc('session/create', { request: { agentPreset: preset, cwd } });
    sessions[key] = created.sessionId;
    await api.rpc('commands/execute', { agentId: created.sessionId, line: '/permission workspace-write', submittedAttachments: [] });
  }
  const clearChat = await ask('chat', 'PARITY_RULES');
  const clearWork = await ask('standard', 'PARITY_RULES');
  evidence.rules.revokedNewSessions = { chat: clearChat.requests[0]?.ruleSeen, work: clearWork.requests[0]?.ruleSeen };
  check('cleared owner rules are absent in new Chat and Work sessions', clearChat.requests[0]?.ruleSeen === false && clearWork.requests[0]?.ruleSeen === false, evidence.rules.revokedNewSessions);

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
