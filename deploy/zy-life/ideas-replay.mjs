#!/usr/bin/env node
// Sanitized Ideas (zy-life/1 round 8) verification replay script.
//
// SECURITY / SAFETY
//  - No credentials or private chats are embedded. The launch token is read ONLY from env
//    DSH_ZY_TOKEN and never printed. Use a disposable isolated host (never production 3081/3080).
//  - Default mode is READ-ONLY: GET checks only.
//  - Write operations require explicit flags:
//      DSH_REPLAY_ALLOW_WRITES=1   allow POST/PUT against the isolated test host
//      DSH_REPLAY_ALLOW_PAID=1     allow configuring the paid background model + quota (test route)
//      DSH_REPLAY_WORK=1           allow submitting an existing generated idea to native Work
//      DSH_REPLAY_CHAT_ID=<id>     real/synthetic companion Chat session id bound to Work/review
//                                  (or let the script create a synthetic Chat through the test
//                                   harness route /zy-test-harness/chat when loaded by the host)
//  - Requires the isolated host to have an isolated DSH_HOME and test budget (see
//    docs/zy-ideas-verification.md). This script never increases real paid authorization.
//
// Usage:
//   DSH_ZY_URL=http://127.0.0.1:3090 DSH_ZY_TOKEN=... node deploy/zy-life/ideas-replay.mjs
//   DSH_REPLAY_ALLOW_WRITES=1 DSH_REPLAY_ALLOW_PAID=1 DSH_REPLAY_PROVIDER=... DSH_REPLAY_MODEL=... \
//     DSH_REPLAY_CHAT_ID=... node deploy/zy-life/ideas-replay.mjs
import process from 'node:process';

const base = (process.env.DSH_ZY_URL || 'http://127.0.0.1:3090').replace(/\/+$/, '');
const token = process.env.DSH_ZY_TOKEN || '';
const API = '/dsh-go/v1/zy';
const WRITES = process.env.DSH_REPLAY_ALLOW_WRITES === '1';
const ALLOW_PAID = process.env.DSH_REPLAY_ALLOW_PAID === '1';
const ALLOW_WORK = process.env.DSH_REPLAY_WORK === '1';
if (!token) { console.error('DSH_ZY_TOKEN is required (never commit or print it)'); process.exit(2); }

let cookie = '';
const results = [];
const ok = (name, pass, detail) => { results.push({ name, pass: Boolean(pass), ...(detail !== undefined ? { detail } : {}) }); console.log(`${pass ? '[PASS]' : '[FAIL]'} ${name}${detail !== undefined ? ' ' + JSON.stringify(detail).slice(0, 300) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  if (path.startsWith('/?')) {
    cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    return { status: res.status };
  }
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* text */ }
  return { status: res.status, json, text };
}

async function createSyntheticChat(text) {
  if (process.env.DSH_REPLAY_CHAT_ID) return { chatId: process.env.DSH_REPLAY_CHAT_ID, source: 'env' };
  const r = await req('POST', '/zy-test-harness/chat', { preset: 'dsh-go-companion', cwd: process.cwd(), text });
  if (r.status !== 200 || !r.json?.sessionId) {
    return { chatId: null, error: `synthetic Chat harness unavailable (HTTP ${r.status}); supply DSH_REPLAY_CHAT_ID for a disposable test Chat` };
  }
  return { chatId: r.json.sessionId, source: 'harness', active: r.json.active === true };
}

(async () => {
  const login = await req('GET', `/?token=${encodeURIComponent(token)}`);
  ok('login', [200, 302, 303].includes(login.status), { status: login.status });
  const cat = await req('GET', `${API}/catalog`);
  ok('catalog zy-life/1 + ideas capabilities', cat.status === 200 && cat.json?.contract === 'zy-life/1' && cat.json?.capabilities?.includes('ideas-generate') && cat.json?.capabilities?.includes('ideas-work-sync'),
    { caps: (cat.json?.capabilities ?? []).filter((c) => c.startsWith('ideas')) });
  const sch = await req('GET', `${API}/schedule`);
  ok('schedule view exposes independent ideas toggle + runKinds', sch.status === 200 && sch.json?.schedule?.ideas?.enabled === false && sch.json?.schedule?.runKinds?.feed && sch.json?.schedule?.runKinds?.ideas,
    { ideas: sch.json?.schedule?.ideas?.enabled, lastRunKind: sch.json?.schedule?.lastRunKind, budget: sch.json?.schedule?.budget?.maxModelUnitsPerDay, used: sch.json?.schedule?.runsToday?.modelUnits });
  const ideasRes = await req('GET', `${API}/ideas?limit=20`);
  const ideas = ideasRes.json?.items ?? [];
  ok('ideas list readable', ideasRes.status === 200 && Array.isArray(ideas), { count: ideas.length });
  const assistant = ideas.filter((i) => i.source?.kind === 'assistant');
  ok('assistant ideas carry evidence refs and conversion state', assistant.every((i) => Array.isArray(i.evidenceRefs) && i.evidenceRefs.length > 0 && i.conversionState),
    { assistantCount: assistant.length, sample: assistant[0] ? { id: assistant[0].id, refs: assistant[0].evidenceRefs.map((r) => r.kind), version: assistant[0].proposalVersion } : null });

  // Forged outcome must be rejected even on the real host; state must not change.
  const converted = ideas.find((i) => i.convertedTo?.kind === 'work' && i.convertedTo?.taskId);
  if (converted && WRITES) {
    const before = (await req('GET', `${API}/ideas/${encodeURIComponent(converted.id)}`)).json?.idea;
    const forged = await req('POST', `${API}/ideas/${encodeURIComponent(converted.id)}/work-outcome`, {
      taskId: converted.convertedTo.taskId,
      outcome: { status: 'failed', summary: 'replay forged outcome', review: 'delivered' },
    });
    const after = (await req('GET', `${API}/ideas/${encodeURIComponent(converted.id)}`)).json?.idea;
    ok('forged work-outcome rejected without state change', forged.status === 400 && forged.json?.error?.code === 'zy/owner-note-only' &&
      before?.result?.status === after?.result?.status && before?.chatWriteback?.state === after?.chatWriteback?.state,
      { status: forged.status, code: forged.json?.error?.code, result: after?.result?.status, writeback: after?.chatWriteback?.state });
    // Native readback only; never accepts a client-supplied status.
    const sync = await req('POST', `${API}/ideas/${encodeURIComponent(converted.id)}/work-sync`, { taskId: converted.convertedTo.taskId, requestId: 'replay-sync-1' });
    ok('work-sync reads native state and stays idempotent', sync.status === 200 && sync.json?.idea?.result?.status && sync.json?.deduplicated === true,
      { status: sync.status, result: sync.json?.idea?.result?.status, reviewState: sync.json?.idea?.result?.reviewState ?? null, chatWriteback: sync.json?.idea?.chatWriteback?.state ?? null });
  } else if (converted) {
    console.log('[SKIP] forged outcome/work-sync checks require DSH_REPLAY_ALLOW_WRITES=1');
  }

  // Optional: real generation + replay/review delivery using APPROVED isolated test quota only.
  if (WRITES) {
    const chat = await createSyntheticChat('我最近每次宿主升级都要重复整理验收清单，请记录这个重复困扰。');
    if (!chat.chatId) console.log('[SKIP] synthetic Chat:', chat.error);
    if (ALLOW_PAID && process.env.DSH_REPLAY_PROVIDER && process.env.DSH_REPLAY_MODEL) {
      const put = await req('PUT', `${API}/schedule`, {
        growthModelSelection: { provider: process.env.DSH_REPLAY_PROVIDER, model: process.env.DSH_REPLAY_MODEL },
        budget: { maxModelUnitsPerDay: Number(process.env.DSH_REPLAY_CAP || 1) },
        approvals: { paidModel: true, unattendedRun: true },
      });
      ok('isolated model/quota configured (test budget only)', put.status === 200 && put.json?.schedule?.growthModelStatus?.available === true,
        { selection: put.json?.schedule?.growthModelSelection, available: put.json?.schedule?.growthModelStatus?.available, costClass: put.json?.schedule?.growthModelStatus?.costClass });
      const rid = `replay-ideas-${Date.now()}`;
      const gen = await req('POST', `${API}/ideas/generate`, {
        requestId: rid, intent: '根据近期聊天和目标，给出具体可交付的机会提案；没有就返回空。', maxItems: 2, authorizePaidModel: true,
      });
      const run = gen.json?.run;
      ok('real generation succeeded within approved test quota', [200, 201].includes(gen.status) && run?.result === 'ok',
        { status: gen.status, code: gen.json?.error?.code, run: run?.id, produced: run?.produced, calls: run?.usage?.calls, totalTokens: run?.usage?.totalTokens, reserved: run?.reservedUnits, used: run?.budgetUsed });
      const replay = await req('POST', `${API}/ideas/generate`, { requestId: rid, authorizePaidModel: true });
      ok('same requestId replay deduplicates (no extra paid call)', replay.status === 200 && replay.json?.deduplicated === true && replay.json?.run?.id === run?.id,
        { status: replay.status, dedup: replay.json?.deduplicated, sameRun: replay.json?.run?.id === run?.id });
      const generated = gen.json?.ideas?.[0];
      if (generated && chat.chatId && ALLOW_WORK) {
        const tw = await req('POST', `${API}/ideas/${encodeURIComponent(generated.id)}/to-work`, {
          requestId: `replay-work-${generated.id}`, expectedVersion: generated.proposalVersion, chatSessionId: chat.chatId,
        });
        ok('idea delegated to native Work with inherited growth snapshot', tw.status === 201 && /^muse-/.test(tw.json?.work?.taskId ?? '') && Boolean(tw.json?.work?.growthSnapshot?.selection),
          { status: tw.status, code: tw.json?.error?.code, taskId: tw.json?.work?.taskId, snapshot: tw.json?.work?.growthSnapshot?.id });
        const replayTw = await req('POST', `${API}/ideas/${encodeURIComponent(generated.id)}/to-work`, {
          requestId: `replay-work-${generated.id}`, expectedVersion: generated.proposalVersion, chatSessionId: chat.chatId,
        });
        ok('to-work replay deduplicates', replayTw.status === 200 && replayTw.json?.deduplicated === true && replayTw.json?.work?.taskId === tw.json?.work?.taskId, { status: replayTw.status });
        const taskId = tw.json?.work?.taskId;
        if (taskId) {
          let task; let idea;
          for (let i = 0; i < 40; i += 1) {
            task = (await req('GET', `/dsh-go/v1/muse/tasks/${encodeURIComponent(taskId)}`)).json?.task ?? task;
            idea = (await req('GET', `${API}/ideas/${encodeURIComponent(generated.id)}`)).json?.idea ?? idea;
            if (task?.control?.reviewState === 'delivered' || (i > 12 && ['completed', 'failed'].includes(task?.status))) break;
            await sleep(5000);
          }
          ok('native Work completed and idea result written', task?.status === 'completed' && idea?.result?.status === 'completed' && idea?.conversionState === 'converted',
            { task: task?.status, reviewState: task?.control?.reviewState ?? null, ideaResult: idea?.result?.status ?? null, conversionState: idea?.conversionState ?? null });
          ok('Chat delivery state is honest (delivered only when native reviewState=delivered)', idea?.chatWriteback?.state === 'delivered' ? task?.control?.reviewState === 'delivered' : true,
            { chatWriteback: idea?.chatWriteback?.state ?? null, reviewState: task?.control?.reviewState ?? null, sessionId: idea?.chatWriteback?.sessionId ?? null });
        }
      } else if (generated && ALLOW_WORK)

        console.log('[SKIP] to-work verification requires a disposable companion Chat id (DSH_REPLAY_CHAT_ID or harness)');
    } else if (!ALLOW_PAID) {
      console.log('[SKIP] paid model configuration/generation requires DSH_REPLAY_ALLOW_PAID=1 and provider/model env');
    }
  } else {
    console.log('[SKIP] write checks skipped (set DSH_REPLAY_ALLOW_WRITES=1 to enable)');
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log(`IDEAS REPLAY: ${results.length - failed}/${results.length}${failed ? ' FAILED' : ''}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => { console.error('IDEAS REPLAY ERROR', String(error?.message ?? error)); process.exit(1); });
