// Test-only HTTP driver for the isolated MemOS audit lab. It calls the real native
// sessionController.create/prompt/state/events so Chat/Work presets and the DSH agent loop are
// exercised exactly as the host does. Never loaded in production.
import { randomUUID } from 'node:crypto';

export const name = 'memos-audit-driver';

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readJson(req, limit = 128 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function textOf(event) {
  const data = event?.data ?? {};
  const blocks = [];
  const push = (value) => { if (typeof value === 'string' && value.length > 0) blocks.push(value); };
  if (event?.type === 'user/message' || event?.type === 'assistant/message') {
    const message = data.message ?? data;
    if (Array.isArray(message.content)) for (const block of message.content) push(block?.text);
    else push(message.text);
  } else if (event?.type === 'tool/call') {
    push(data.name);
    try { push(typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {})); } catch { /* ignore */ }
  } else if (event?.type === 'tool/result') {
    const content = data.message?.content ?? data.content ?? data.output ?? data.result;
    if (typeof content === 'string') push(content);
    else if (Array.isArray(content)) for (const block of content) push(typeof block === 'string' ? block : block?.text);
    else { try { push(JSON.stringify(content ?? {})); } catch { /* ignore */ } }
  }
  return blocks.join(' ').replace(/\s+/g, ' ').slice(0, 1400);
}

function summarizeEvent(record) {
  const event = record?.event ?? record;
  const data = event?.data ?? {};
  const source = data?.source?.kind ?? data?.message?.source?.kind ?? null;
  return {
    seq: event?.seq ?? null,
    type: event?.type ?? 'unknown',
    time: event?.time ?? event?.timestamp ?? null,
    source,
    messageId: data?.message?.id ?? data?.id ?? null,
    toolCallId: data?.callId ?? data?.toolCallId ?? data?.message?.toolCallId ?? null,
    toolName: event?.type === 'tool/call' ? data?.name ?? null : null,
    isError: data?.message?.isError ?? data?.isError ?? data?.error ?? null,
    text: textOf(event),
  };
}

async function readEvents(controller, sessionId, maxMessages = 300) {
  const page = await controller.events({ address: { kind: 'session', sessionId }, maxMessages }, new AbortController().signal);
  return Array.isArray(page?.records) ? page.records : [];
}

// Native history pages retain newest events but cap wire size. Counting
// visible turn/end rows stops advancing when old rows drop out. Use the
// actual monotonic native event sequence, never the visible page length.
const lastEndedSeq=records=>Math.max(-1,...records.filter(r=>(r?.event??r)?.type==='turn/end').map(r=>Number((r?.event??r)?.seq??r?.seq??-1)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForTurnEnd(controller, sessionId, beforeEnded, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  let state = null;
  let records = [];
  while (Date.now() < deadline) {
    records = await readEvents(controller, sessionId);
    state = await controller.state({ sessionId }, new AbortController().signal);
    const ended = lastEndedSeq(records);
    const queueEmpty = !state?.queue || state.queue.length === 0;
    if (ended > beforeEnded && state?.running === false && queueEmpty) {
      return { state, events: records.map(summarizeEvent), ended };
    }
    await sleep(120);
  }
  throw Object.assign(new Error(`turn did not finish within ${timeoutMs}ms`), { status: 504, state, events: records.map(summarizeEvent) });
}

async function handle(webCtx, req, res, peer) {
  if (peer?.principal?.kind !== 'owner') return send(res, 403, { v: 1, error: { code: 'forbidden', message: 'owner only' } });
  const url = new URL(req.url, 'http://127.0.0.1');
  const controller = webCtx.get?.('sessionController');
  if (req.method === 'GET' && url.pathname === '/memos-audit/stats') {
    const memory = process.memoryUsage();
    return send(res, 200, { v: 1, ok: true, now: Date.now(), rss: memory.rss, heapUsed: memory.heapUsed, external: memory.external, cpuUsage: process.cpuUsage(), uptimeSec: process.uptime() });
  }
  if (req.method === 'POST' && url.pathname === '/memos-audit/crash') {
    send(res, 200, { v: 1, ok: true, crashScheduled: true });
    setTimeout(() => process.exit(9), 50);
    return;
  }
  if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
    return send(res, 503, { v: 1, error: { code: 'session-controller-unavailable', message: 'sessionController unavailable' } });
  }
  if (req.method === 'POST' && url.pathname === '/memos-audit/session') {
    const body = await readJson(req);
    if (typeof body.prompt !== 'string' || body.prompt.length === 0) return send(res, 400, { v: 1, error: { code: 'prompt-required', message: 'prompt required' } });
    const createRequest = { cwd: typeof body.cwd === 'string' && body.cwd ? body.cwd : process.cwd() };
    if (typeof body.preset === 'string' && body.preset) createRequest.agentPreset = body.preset;
    if (typeof body.sessionId === 'string' && body.sessionId) createRequest.sessionId = body.sessionId;
    let created;
    try { created = await controller.create(createRequest); }
    catch (error) { return send(res, Number.isInteger(error?.status) ? error.status : 500, { v: 1, error: { code: error?.code ?? 'create-failed', message: String(error?.message ?? error) } }); }
    const sessionId = created?.sessionId;
    if (typeof sessionId !== 'string') return send(res, 502, { v: 1, error: { code: 'create-no-session', message: 'create returned no sessionId' } });
    if (typeof body.provider === 'string' && body.provider && typeof body.model === 'string' && body.model) {
      try {
        await controller.selectModel({
          sessionId, provider: body.provider, model: body.model,
          ...(typeof body.reasoningEffort === 'string' ? { reasoningEffort: body.reasoningEffort } : {}),
        });
      } catch (error) {
        return send(res, Number.isInteger(error?.status) ? error.status : 500, { v: 1, error: { code: error?.code ?? 'select-model-failed', message: String(error?.message ?? error) } });
      }
    }
    const before = await readEvents(controller, sessionId);
    const beforeEnded = lastEndedSeq(before);
    const requestId = typeof body.requestId === 'string' && body.requestId ? body.requestId : `audit-${randomUUID()}`;
    const started = Date.now();
    try {
      const accepted = await controller.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: body.prompt }] }, AbortSignal.timeout(15000));
      const finished = await waitForTurnEnd(controller, sessionId, beforeEnded, Number.isInteger(body.timeoutMs) ? body.timeoutMs : 40000);
      return send(res, 200, { v: 1, ok: true, sessionId, agentPreset: created?.agentPreset ?? null, accepted: accepted?.accepted === true, durationMs: Date.now() - started, state: finished.state, events: finished.events, llmLog: process.env.ZY_MEMOS_AUDIT_LLM_LOG ?? null });
    } catch (error) {
      return send(res, error?.status ?? 500, { v: 1, ok: false, sessionId, durationMs: Date.now() - started, error: { code: error?.code ?? 'turn-failed', message: String(error?.message ?? error) }, state: error?.state ?? null, events: error?.events ?? null });
    }
  }
  if (req.method === 'POST' && url.pathname === '/memos-audit/prompt') {
    const body = await readJson(req);
    if (typeof body.sessionId !== 'string' || !body.sessionId) return send(res, 400, { v: 1, error: { code: 'session-required', message: 'sessionId required' } });
    if (typeof body.prompt !== 'string' || !body.prompt.length) return send(res, 400, { v: 1, error: { code: 'prompt-required', message: 'prompt required' } });
    const before = await readEvents(controller, body.sessionId);
    const beforeEnded = lastEndedSeq(before);
    const requestId = typeof body.requestId === 'string' && body.requestId ? body.requestId : `audit-${randomUUID()}`;
    const started = Date.now();
    try {
      const accepted = await controller.prompt({ requestId, sessionId: body.sessionId, mode: 'queue', content: [{ type: 'text', text: body.prompt }] }, AbortSignal.timeout(15000));
      const finished = await waitForTurnEnd(controller, body.sessionId, beforeEnded, Number.isInteger(body.timeoutMs) ? body.timeoutMs : 40000);
      return send(res, 200, { v: 1, ok: true, sessionId: body.sessionId, accepted: accepted?.accepted === true, durationMs: Date.now() - started, state: finished.state, events: finished.events });
    } catch (error) {
      return send(res, error?.status ?? 500, { v: 1, ok: false, sessionId: body.sessionId, durationMs: Date.now() - started, error: { code: error?.code ?? 'turn-failed', message: String(error?.message ?? error) }, state: error?.state ?? null, events: error?.events ?? null });
    }
  }
  if (req.method === 'GET' && url.pathname === '/memos-audit/session') {
    const sessionId = url.searchParams.get('sessionId');
    if (!sessionId) return send(res, 400, { v: 1, error: { code: 'session-required', message: 'sessionId required' } });
    const records = await readEvents(controller, sessionId);
    const state = await controller.state({ sessionId }, new AbortController().signal);
    const presets = webCtx.get?.('agentPresets');
    const agents = webCtx.get?.('agents');
    let preset = null;
    try { const agent = agents?.get?.(sessionId); if (agent && presets?.presetForSession) preset = presets.presetForSession(agent.session) ?? null; } catch { /* optional */ }
    return send(res, 200, { v: 1, ok: true, sessionId, preset, state, events: records.map(summarizeEvent) });
  }
  return send(res, 404, { v: 1, error: { code: 'not-found', message: 'not found' } });
}

export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    const handler = async (req, res, peer) => {
      try { await handle(webCtx, req, res, peer); }
      catch (error) {
        if (!res.headersSent) send(res, Number.isInteger(error?.status) ? error.status : 500, { v: 1, error: { code: error?.code ?? 'internal', message: String(error?.message ?? error) } });
        else res.end();
      }
    };
    webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: '/memos-audit', handler }), 'memos-audit-driver: routes');
  });
}
