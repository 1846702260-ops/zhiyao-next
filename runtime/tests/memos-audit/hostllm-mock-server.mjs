#!/usr/bin/env node
// Test-only OpenAI-completions-compatible loopback server. It returns
// MissingSessionID when a session-bound route omits x-opencode-session and
// otherwise returns a deterministic main reply or a filter-shaped aux reply.
// No network, no real credentials, no real conversation data.
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--([^=]+)=(.*)$/.exec(arg);
  return match ? [match[1], match[2]] : [arg.replace(/^--/, ''), 'true'];
}));
const port = Number(args.port || 18995);
const out = args.out || '/tmp/hostllm-mock.jsonl';
const auxDelayMs = Number(args['aux-delay-ms'] || process.env.HOSTLLM_AUX_DELAY_MS || 0);
const mainText = args['main-text'] || 'OK';
const watchTokens = (args['watch-tokens'] || '').split(',').map((token) => token.trim()).filter(Boolean);
const skillGetFile = args['skill-get-file'] || '';
mkdirSync(path.dirname(out), { recursive: true });

function markersOf(text) {
  return [...new Set([...text.matchAll(/\[\[AUDIT_MAIN:([A-Za-z0-9_-]+)\]\]/g)].map((m) => m[1]))];
}
function promptShape(messages) {
  const text = JSON.stringify(messages ?? []);
  if (text.includes('CANDIDATES:')) return 'retrieval-filter';
  if (text.includes('USER:') || text.includes('ASSISTANT:')) return 'capture-aux';
  if (text.includes('Generate the session title')) return 'session-title';
  return 'other-aux';
}

const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* malformed request */ }
  const model = typeof body.model === 'string' ? body.model : '';
  const messageText = JSON.stringify(body.messages ?? []);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const hasToolResult = messages.some((message) => message?.role === 'tool');
  let skillGetId = '';
  if (skillGetFile && !hasToolResult) {
    try { skillGetId = readFileSync(skillGetFile, 'utf8').trim(); } catch { /* optional */ }
  }
  const shouldCallSkill = Boolean(skillGetId) && markersOf(messageText).some((marker) => marker.startsWith('SKILL_TRIAL'));
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  const mainShape = hasTools || messageText.includes('You are an AI agent powered by DeepSeek Harness');
  const mode = mainShape ? 'main' : 'aux';
  const requiresHeader = model === 'deepseek-v4.1-flash';
  const header = request.headers['x-opencode-session'];
  const record = {
    ts: new Date().toISOString(), path: request.url, model, mode,
    markers: markersOf(messageText), promptShape: mode === 'aux' ? promptShape(body.messages) : 'main',
    hasSessionHeader: typeof header === 'string' && header.length > 0,
    sessionHeader: typeof header === 'string' ? header : null,
    toolsCount: hasTools ? body.tools.length : 0,
    hasMemosContext: messageText.includes('<memos_context>'),
    watchedTokens: watchTokens.filter((token) => messageText.includes(token)),
    skillGetCall: shouldCallSkill ? skillGetId : null,
    status: 0,
  };
  if (request.url !== '/v1/chat/completions') {
    record.status = 404;
    appendFileSync(out, `${JSON.stringify(record)}\n`);
    response.writeHead(404).end();
    return;
  }
  if (requiresHeader && !record.hasSessionHeader) {
    record.status = 400;
    appendFileSync(out, `${JSON.stringify(record)}\n`);
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ type: 'MissingSessionID', message: 'Request is missing x-opencode-session header' }));
    return;
  }
  if (mode === 'aux' && auxDelayMs > 0) await delay(auxDelayMs);
  if (shouldCallSkill) await delay(Number(args['skill-get-delay-ms'] || 0));
  record.status = 200;
  appendFileSync(out, `${JSON.stringify(record)}\n`);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  if (shouldCallSkill) {
    for (const choice of [
      { delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: 'memos_skill_get', arguments: JSON.stringify({ id: skillGetId }) } }] }, finish_reason: null },
      { delta: {}, finish_reason: 'tool_calls' },
    ]) {
      response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, ...choice }] })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
    return;
  }
  const content = mode === 'main' ? mainText : '{"ranked":[1,2,3],"sufficient":true}';
  for (const choice of [
    { delta: { role: 'assistant', content }, finish_reason: null },
    { delta: {}, finish_reason: 'stop' },
  ]) {
    response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, ...choice }] })}\n\n`);
  }
  response.end('data: [DONE]\n\n');
});
server.listen(port, '127.0.0.1', () => {
  console.log(`hostllm mock server on http://127.0.0.1:${port}/v1 log=${out} auxDelayMs=${auxDelayMs}`);
});
