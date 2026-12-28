#!/usr/bin/env node
// Review-round evidence script for the 5 rework items (isolated rc.4 host, real Chromium only in
// the existing acceptance script). Steps:
//   --step=main            subject scope by id, real task cancel, scoped/redacted backup,
//                          isolated restore, large-file load/latency/memory/cancel, concurrency +
//                          restart-persisted receipts, password-protected MemOS.
//   (restart isolated host)
//   --step=verify-restart  replay persisted receipts after restart, same-key-different-body 409.
//   --step=restore-boot    boot a second isolated rc.4 host from restoreDir, read real zy-life and
//                          native session state, native-import backup memory and read it back.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--([^=]+)=(.*)$/.exec(arg);
  return match ? [match[1], match[2]] : [arg.replace(/^--/, ''), 'true'];
}));
const pluginDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = path.resolve(pluginDir, '../../..');
const runDir = path.resolve(pluginDir, '../../../../zy-host-admin-e2e/run');
const base = (args.base || 'http://127.0.0.1:3098').replace(/\/+$/, '');
const tokenFile = args['token-file'] || path.join(runDir, '.launch_token');
const outDir = args['out-dir'] || path.join(runDir, 'evidence', 'review');
const dshHome = args['dsh-home'] || path.join(runDir, 'dsh-home');
const memosHome = args['memos-home'] || path.join(runDir, 'memos-home');
const memosUrl = (args['memos-url'] || 'http://127.0.0.1:18998').replace(/\/+$/, '');
const stateFile = args['state-file'] || path.join(outDir, 'review-state.json');
const step = args.step || 'main';
const nodeBin = process.execPath;
const dshBin = args['dsh-bin'] || process.env.ZY_ADMIN_DSH_BIN || '';
const token = readFileSync(tokenFile, 'utf8').trim();
const runTag = Date.now().toString(36);
const checks = [];
const evidence = { step, runTag, startedAt: new Date().toISOString(), base, memosUrl, metrics: {} };

mkdirSync(outDir, { recursive: true });

function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  if (!ok) console.error(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  else console.log(`✓ ${name}`);
}
function section(name) { console.log(`\n== ${name}`); }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function login() {
  const response = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
  const setCookies = response.headers.getSetCookie();
  return { status: response.status, cookie: setCookies.map((line) => line.split(';')[0]).join('; ') };
}

async function call(cookie, pathname, { method = 'GET', body, headers = {}, targetBase = base, timeoutMs = 30000 } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  if (body !== undefined && !Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type')) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(targetBase + pathname, {
    method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: response.status, data, text };
}

async function act(cookie, action, payload = {}, extraHeaders = {}) {
  const requestId = payload.requestId || `review-${action.replace(/[^a-zA-Z0-9]/g, '-')}-${runTag}-${randomBytes(3).toString('hex')}`;
  const { requestId: _ignored, ...rest } = payload;
  return call(cookie, '/zy-admin/api/actions', {
    method: 'POST', body: { action, requestId, ...rest },
    headers: { origin: base, 'sec-fetch-site': 'same-origin', ...extraHeaders },
  });
}

async function memosFetch(pathname, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers ?? {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(memosUrl + pathname, {
    method: options.method || 'GET', headers, body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 10000), redirect: 'manual',
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: response.status, data, text, headers: response.headers };
}

async function memosImportTraces(traces) {
  return memosFetch('/api/v1/import', { method: 'POST', body: { version: 1, exportedAt: Date.now(), traces, policies: [], worldModels: [], skills: [] } });
}
async function memosGetTrace(id) { return memosFetch(`/api/v1/traces/${encodeURIComponent(id)}`); }
async function memosDeleteTrace(id) { return memosFetch(`/api/v1/traces/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
// MemOS by-id reads are scoped to the active namespace, so foreign-owner fixtures are read from
// the unfiltered list to prove their stored ownership/content stays untouched.
async function memosFindTrace(id) {
  const listed = await memosFetch('/api/v1/traces?limit=200&includeTotal=true');
  return (listed.data?.traces ?? []).find((trace) => trace.id === id) ?? null;
}

function auditLineCount() {
  try {
    const text = readFileSync(path.join(dshHome, 'zy-host-admin', 'audit.jsonl'), 'utf8');
    return text.split('\n').filter(Boolean).length;
  } catch { return 0; }
}

async function waitFor(fn, { timeoutMs = 20000, intervalMs = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function writeLargeBinary(file, bytes) {
  await mkdir(path.dirname(file), { recursive: true });
  const fd = await open(file, 'w');
  const chunk = randomBytes(4 * 1024 * 1024);
  chunk[0] = 0; chunk[1] = 0; // binary marker for the streaming redactor passthrough
  let written = 0;
  try {
    while (written < bytes) {
      const length = Math.min(chunk.length, bytes - written);
      await fd.write(chunk, 0, length);
      written += length;
    }
  } finally { await fd.close(); }
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[index].toFixed(1));
}
function summarizeLatency(values) {
  return { count: values.length, p50: percentile(values, 50), p95: percentile(values, 95), max: values.length ? Number(Math.max(...values).toFixed(1)) : null };
}

async function stepMain() {
  const loginResult = await login();
  const cookie = loginResult.cookie;
  check('owner login via launch token', loginResult.status === 303 && cookie.length > 0, `status=${loginResult.status}`);
  const health = await memosFetch('/api/v1/health');
  const namespace = health.data?.namespace;
  check('MemOS health exposes trusted namespace', health.status === 200 && namespace?.agentKind && namespace?.profileId, JSON.stringify(namespace ?? null));
  const agentKind = namespace.agentKind;
  const profileId = namespace.profileId;

  // Cleanup leftovers from any previous interrupted run.
  try { rmSync(path.join(memosHome, '.auth.json'), { force: true }); } catch { /* none */ }

  // ---------------------------------------------------------------- 1. subject scope by id
  section('1. subject/credential scope: direct ID read/update/delete is owner-subject scoped');
  const ownId = `tr_review_own_${runTag}`;
  const foreignProfileId = `tr_review_foreign_profile_${runTag}`;
  const foreignAgentId = `tr_review_foreign_agent_${runTag}`;
  const deleteId = `tr_review_delete_${runTag}`;
  const now = Date.now();
  const ownTrace = {
    id: ownId, ownerAgentKind: agentKind, ownerProfileId: profileId, episodeId: `ep_${ownId}`, sessionId: `session-${ownId}`,
    ts: now - 5000, turnId: 1, userText: '审阅合成：主体内记忆，只允许当前主体读取和修改。', agentText: '已记录主体内合成记忆。', summary: '审阅合成：主体内记忆', tags: ['review', 'scope'],
  };
  const foreignProfile = {
    id: foreignProfileId, ownerAgentKind: agentKind, ownerProfileId: 'other-lab-profile', episodeId: `ep_${foreignProfileId}`, sessionId: `session-${foreignProfileId}`,
    ts: now - 4000, turnId: 1, userText: 'FOREIGN-PROFILE-SECRET：其他主体资料', agentText: 'foreign profile answer', summary: 'FOREIGN-PROFILE-SECRET：其他主体资料', tags: ['foreign'],
  };
  const foreignAgent = {
    id: foreignAgentId, ownerAgentKind: 'other-agent-kind', ownerProfileId: profileId, episodeId: `ep_${foreignAgentId}`, sessionId: `session-${foreignAgentId}`,
    ts: now - 3000, turnId: 1, userText: 'FOREIGN-AGENT-SECRET：其他代理主体资料', agentText: 'foreign agent answer', summary: 'FOREIGN-AGENT-SECRET：其他代理主体资料', tags: ['foreign'],
  };
  const deleteTrace = {
    id: deleteId, ownerAgentKind: agentKind, ownerProfileId: profileId, episodeId: `ep_${deleteId}`, sessionId: `session-${deleteId}`,
    ts: now - 2000, turnId: 1, userText: '审阅合成：准备删除并测试重启幂等。', agentText: '可删除。', summary: '审阅合成：重启幂等删除', tags: ['review', 'delete'],
  };
  for (const id of [ownId, foreignProfileId, foreignAgentId, deleteId]) await memosDeleteTrace(id);
  const imported = await memosImportTraces([ownTrace, foreignProfile, foreignAgent, deleteTrace]);
  check('synthetic owned/foreign traces imported into real MemOS', imported.status === 200 && imported.data?.invalid === 0, JSON.stringify(imported.data ?? imported.text?.slice(0, 200)));
  const foreignBeforeProfile = await memosFindTrace(foreignProfileId);
  const foreignBeforeAgent = await memosFindTrace(foreignAgentId);
  check('real MemOS preserves foreign owner namespaces on import',
    foreignBeforeProfile?.ownerProfileId === 'other-lab-profile' && foreignBeforeProfile?.ownerAgentKind === agentKind
    && foreignBeforeAgent?.ownerAgentKind === 'other-agent-kind' && foreignBeforeAgent?.ownerProfileId === profileId,
    JSON.stringify({ profile: foreignBeforeProfile?.ownerProfileId, agent: foreignBeforeAgent?.ownerAgentKind }));

  const listAll = await call(cookie, '/zy-admin/api/memory?list=1&limit=30');
  const listedIds = (listAll.data?.data?.entries ?? []).map((entry) => entry.id);
  check('admin memory list contains owned trace', listAll.status === 200 && listedIds.includes(ownId), `status=${listAll.status} ids=${listedIds.length}`);
  check('admin memory list hides foreign profile/agent traces', !listedIds.includes(foreignProfileId) && !listedIds.includes(foreignAgentId));

  const ownDetail = await call(cookie, `/zy-admin/api/memory?detail=${encodeURIComponent(ownId)}`);
  check('direct ID detail succeeds for owned trace', ownDetail.status === 200 && ownDetail.data?.data?.entry?.id === ownId, `status=${ownDetail.status}`);
  for (const id of [foreignProfileId, foreignAgentId]) {
    const detail = await call(cookie, `/zy-admin/api/memory?detail=${encodeURIComponent(id)}`);
    check(`direct ID detail rejects foreign trace (${id.includes('profile') ? 'other profile' : 'other agent'})`, detail.status === 404 && detail.data?.data?.entry == null, `status=${detail.status} code=${detail.data?.error?.code}`);
  }
  for (const id of [foreignProfileId, foreignAgentId]) {
    const update = await act(cookie, 'memory.update', { requestId: `review-foreign-update-${runTag}-${id}`, id, expectedVersion: 'deadbeef', patch: { summary: 'HACKED-FOREIGN' } });
    const remove = await act(cookie, 'memory.delete', { requestId: `review-foreign-delete-${runTag}-${id}`, id, expectedVersion: 'deadbeef', confirm: true });
    check(`memory.update rejects foreign trace by ID (${id.includes('profile') ? 'profile' : 'agent'})`, update.status === 404 && update.data?.error?.code === 'memory-not-found', `status=${update.status} code=${update.data?.error?.code}`);
    check(`memory.delete rejects foreign trace by ID (${id.includes('profile') ? 'profile' : 'agent'})`, remove.status === 404 && remove.data?.error?.code === 'memory-not-found', `status=${remove.status} code=${remove.data?.error?.code}`);
  }
  const foreignAfterProfile = await memosFindTrace(foreignProfileId);
  const foreignAfterAgent = await memosFindTrace(foreignAgentId);
  check('foreign trace content unchanged after rejected update/delete',
    JSON.stringify(foreignAfterProfile) === JSON.stringify(foreignBeforeProfile) && JSON.stringify(foreignAfterAgent) === JSON.stringify(foreignBeforeAgent));

  // ---------------------------------------------------------------- 2. real running task cancel
  section('2. real native Work task: run -> sessionController.cancel -> terminal state');
  const taskSubmit = await call(cookie, '/dsh-go/v1/muse/tasks', {
    method: 'POST',
    body: { requestId: `review-task-${runTag}`, chat: { sessionId: `session-review-chat-${runTag}` }, goal: '合成慢任务：验证原生取消终态（test-only mock 模型）', title: `审阅合成慢任务-${runTag}` },
  });
  check('native muse task submitted with test-only mock LLM', taskSubmit.status === 201 && taskSubmit.data?.task?.taskId, `status=${taskSubmit.status}`);
  const taskId = taskSubmit.data.task.taskId;
  const workSessionId = taskSubmit.data.task.work?.sessionId ?? taskSubmit.data.task.workSessionId;
  const running = await waitFor(async () => {
    const detail = await call(cookie, `/zy-admin/api/tasks?detail=${encodeURIComponent(taskId)}`);
    const t = detail.data?.data?.task;
    return t && t.status === 'running' && t.native?.active === true ? t : null;
  }, { timeoutMs: 20000, intervalMs: 150, label: 'task running' });
  check('task observed running with native.active true before cancel', running.native?.running === true, `status=${running.status}`);
  // Wait until the real turn has reached the LLM attempt so cancel targets an actively running
  // Work turn (cancelling an unconsumed queued prompt keeps it queued by native keepInbox).
  await waitFor(async () => {
    const log = await call(cookie, `/zy-admin/api/tasks?session=${encodeURIComponent(workSessionId)}`);
    const events = log.data?.data?.session?.log?.events ?? [];
    return events.some((event) => ['request/header', 'request/context', 'assistant/attempt', 'assistant/message'].includes(event.type)) ? events : null;
  }, { timeoutMs: 20000, intervalMs: 200, label: 'task model request started' });
  await sleep(400);
  const cancelRequestId = `review-cancel-${runTag}`;
  const cancel = await act(cookie, 'task.cancel', { requestId: cancelRequestId, taskId, expectedStatus: 'running' });
  check('task.cancel returns owner-verified terminal readback', cancel.status === 200 && cancel.data?.ok === true && cancel.data?.readback?.verified === true,
    `status=${cancel.status} task=${cancel.data?.readback?.task?.status}/${cancel.data?.readback?.task?.outcome}`);
  const terminalStatus = cancel.data?.readback?.task?.status;
  check('cancelled task reached real terminal state', ['failed', 'stopped', 'cancelled', 'completed'].includes(terminalStatus) && terminalStatus !== 'completed', `terminal=${terminalStatus}`);
  const afterCancel = await waitFor(async () => {
    const detail = await call(cookie, `/zy-admin/api/tasks?detail=${encodeURIComponent(taskId)}`);
    const t = detail.data?.data?.task;
    return t && t.native?.running !== true ? t : null;
  }, { timeoutMs: 10000, intervalMs: 150, label: 'task not running after cancel' });
  check('native task detail shows no longer running', afterCancel.native?.running !== true, `native=${JSON.stringify(afterCancel.native ?? null)}`);
  const auditAfterCancel = auditLineCount();
  const replayCancel = await act(cookie, 'task.cancel', { requestId: cancelRequestId, taskId, expectedStatus: 'running' });
  check('task.cancel replay after restart-free replay is idempotent and does not re-audit', replayCancel.status === 200 && replayCancel.data?.idempotent === true && auditLineCount() === auditAfterCancel,
    `status=${replayCancel.status} idem=${replayCancel.data?.idempotent} audit=${auditAfterCancel}->${auditLineCount()}`);

  // ---------------------------------------------------------------- 3. scoped/redacted backup + isolated restore
  section('3. scoped/redacted streamed backup + isolated restore receipt');
  const syntheticSecrets = {
    token: `ghp_REVIEWSYNTHETIC${runTag.toUpperCase().replace(/[^A-Z0-9]/g, 'X')}ABCDEFGH`, // length >= 20 after ghp_
    password: 'lab-review-password-123',
    key: `sk-reviewSYNTHETIC${runTag}KEY0123456789`,
  };
  const secretFile = path.join(dshHome, 'sessions', `review-synthetic-${runTag}`, 'note.txt');
  await mkdir(path.dirname(secretFile), { recursive: true });
  await writeFile(secretFile, [
    `GITHUB_TOKEN=${syntheticSecrets.token}`,
    `password: ${syntheticSecrets.password}`,
    `apiKey: "${syntheticSecrets.key}"`,
    'keep: visible-review-marker',
    '',
  ].join('\n'), { mode: 0o600 });
  const originalGrowth = await call(cookie, '/zy-admin/api/growth');
  const expectedZyLife = {
    feedIds: (originalGrowth.data?.data?.feed ?? []).map((item) => item.id).sort(),
    ideaIds: (originalGrowth.data?.data?.ideas ?? []).map((item) => item.id).sort(),
    goalIds: (originalGrowth.data?.data?.goals ?? []).map((item) => item.id).sort(),
    runIds: (originalGrowth.data?.data?.runs ?? []).map((item) => item.id).sort(),
  };
  check('original zy-life data non-empty before backup', expectedZyLife.feedIds.length > 0 && expectedZyLife.ideaIds.length > 0 && expectedZyLife.goalIds.length > 0 && expectedZyLife.runIds.length > 0, JSON.stringify(expectedZyLife));

  const backupRequestId = `review-restore-backup-${runTag}`;
  const backupResp = await act(cookie, 'backup.create', { requestId: backupRequestId, kinds: ['config', 'sessions', 'zy-life', 'memory'] });
  const backupId = backupResp.data?.readback?.backup?.id;
  check('scoped backup created', backupResp.status === 200 && /^bk-/.test(backupId ?? ''), `status=${backupResp.status} id=${backupId}`);
  const backupDir = path.join(dshHome, 'zy-host-admin', 'backups', backupId);
  const manifest = JSON.parse(readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  check('manifest scope is the trusted subject', manifest.scope?.agentKind === agentKind && manifest.scope?.profileId === profileId, JSON.stringify(manifest.scope));
  const manifestPaths = manifest.files.map((file) => file.path);
  check('session locks and other-owner memory are not in backup',
    !manifestPaths.some((file) => file.endsWith('.lock') || file.includes('.dsh-go-lifecycle')) && manifestPaths.some((file) => file === 'files/sessions/review-synthetic-' + runTag + '/note.txt'));
  const backupNote = readFileSync(path.join(backupDir, 'files', 'sessions', `review-synthetic-${runTag}`, 'note.txt'), 'utf8');
  check('synthetic secrets redacted in backup copy', backupNote.includes('visible-review-marker') && Object.values(syntheticSecrets).every((secret) => !backupNote.includes(secret)) && (backupNote.includes('<redacted>') || backupNote.includes('[REDACTED_TOKEN]')), backupNote.replace(/\n/g, ' | ').slice(0, 220));
  const memoryExport = JSON.parse(readFileSync(path.join(backupDir, 'files', 'memory', 'memos-export.json'), 'utf8'));
  const exportedIds = (memoryExport.traces ?? []).map((trace) => trace.id);
  check('memory export contains owned trace and no foreign traces', exportedIds.includes(ownId) && !exportedIds.includes(foreignProfileId) && !exportedIds.includes(foreignAgentId), `exported=${exportedIds.length}`);
  check('memory export scope matches trusted subject', memoryExport.scope?.agentKind === agentKind && memoryExport.scope?.profileId === profileId, JSON.stringify(memoryExport.scope));

  const verifyResp = await act(cookie, 'backup.verify', { requestId: `review-verify-${runTag}`, id: backupId });
  check('backup verify passes', verifyResp.status === 200 && verifyResp.data?.readback?.verification?.ok === true, `checked=${verifyResp.data?.readback?.verification?.checked}`);
  const preflightResp = await act(cookie, 'backup.restore-preflight', { requestId: `review-preflight-${runTag}`, id: backupId });
  check('preflight reports memory live count without writing', preflightResp.status === 200 && preflightResp.data?.readback?.preflight?.memory?.liveAvailable === true, `backupTraces=${preflightResp.data?.readback?.preflight?.memory?.backupCounts?.traces}`);
  const restoreResp = await act(cookie, 'backup.restore-isolated', { requestId: `review-restore-${runTag}`, id: backupId, confirm: true });
  const restoreDir = restoreResp.data?.readback?.restore?.restoreDir;
  check('isolated restore completes with receipt', restoreResp.status === 200 && restoreResp.data?.readback?.restore?.ok === true && existsSync(path.join(restoreDir, '.complete.json')), `dir=${restoreDir ?? 'none'}`);
  check('restore directory contains isolated sessions/zy-life/memory',
    existsSync(path.join(restoreDir, 'dsh-home', 'sessions')) && existsSync(path.join(restoreDir, 'dsh-home', 'zy-life', 'owner', 'state.json')) && existsSync(path.join(restoreDir, 'memory', 'memos-export.json')));
  const complete = JSON.parse(readFileSync(path.join(restoreDir, '.complete.json'), 'utf8'));
  check('restore receipt lists verified files and no mismatches', complete.restoredFiles > 0 && complete.mismatches.length === 0 && complete.verifiedFiles === complete.restoredFiles, `files=${complete.restoredFiles}`);

  const memoryEntriesForBoot = (memoryExport.traces ?? []).map((trace) => ({ id: trace.id, summary: trace.summary ?? '' })).sort((a, b) => a.id.localeCompare(b.id));

  // ---------------------------------------------------------------- 4. large-file backup: load/latency/memory/cancel
  section('4. large synthetic file: streaming backup latency/memory and cancellation cleanup');
  const largeDir = path.join(dshHome, 'sessions', `review-large-${runTag}`);
  const largeFile = path.join(largeDir, 'payload.bin');
  const largeBytes = 96 * 1024 * 1024;
  await writeLargeBinary(largeFile, largeBytes);
  await sleep(100);
  const beforeList = await call(cookie, '/zy-admin/api/backup');
  const beforeRss = (await call(cookie, '/zy-admin/api/overview')).data?.data?.runtime?.rssBytes;
  const latencies = { schedule: [], tasks: [], overview: [] };
  const rssSamples = [];
  let backupFinished = false;
  const perfRequestId = `review-perf-${runTag}`;
  const perfPromise = act(cookie, 'backup.create', { requestId: perfRequestId, kinds: ['config', 'sessions', 'zy-life'] }).then((value) => { backupFinished = true; return value; });
  const overviewBefore = await call(cookie, '/zy-admin/api/overview');
  rssSamples.push({ rssBytes: overviewBefore.data?.data?.runtime?.rssBytes ?? null, maxRssBytes: overviewBefore.data?.data?.runtime?.maxRssBytes ?? null });
  while (!backupFinished) {
    for (const [name, pathname] of [
      ['schedule', '/dsh-go/v1/zy/schedule'],
      ['tasks', '/dsh-go/v1/muse/tasks?limit=1'],
      ['overview', '/zy-admin/api/overview'],
    ]) {
      const started = performance.now();
      const response = await call(cookie, pathname);
      latencies[name].push(performance.now() - started);
      if (name === 'overview') rssSamples.push({ rssBytes: response.data?.data?.runtime?.rssBytes ?? null, maxRssBytes: response.data?.data?.runtime?.maxRssBytes ?? null });
    }
    await sleep(25);
  }
  const perfResp = await perfPromise;
  const perfBackupId = perfResp.data?.readback?.backup?.id;
  const maxRss = Math.max(...rssSamples.map((sample) => sample.maxRssBytes ?? 0));
  const maxLiveRss = Math.max(...rssSamples.map((sample) => sample.rssBytes ?? 0));
  const memoryDelta = maxRss - (rssSamples[0]?.maxRssBytes ?? 0);
  const latencySummary = { schedule: summarizeLatency(latencies.schedule), tasks: summarizeLatency(latencies.tasks), overview: summarizeLatency(latencies.overview) };
  evidence.metrics.largeBackup = {
    requestedBytes: largeBytes, backupId: perfBackupId, durationMs: perfResp.data?.readback?.backup?.createdAt ? null : null,
    concurrentRequests: { schedule: latencies.schedule.length, tasks: latencies.tasks.length, overview: latencies.overview.length },
    latencyMs: latencySummary, samples: rssSamples.length, rssBeforeBytes: beforeRss ?? rssSamples[0]?.rssBytes ?? null,
    rssMaxLiveBytes: maxLiveRss, maxRssBytes: maxRss, maxRssDeltaBytes: memoryDelta,
  };
  check('large backup succeeded via streaming', perfResp.status === 200 && /^bk-/.test(perfBackupId ?? ''), `status=${perfResp.status}`);
  check('native schedule/tasks/admin requests stayed responsive during backup',
    latencySummary.schedule.p95 !== null && latencySummary.schedule.p95 < 800 && latencySummary.tasks.p95 !== null && latencySummary.tasks.p95 < 800 && latencySummary.overview.p95 !== null && latencySummary.overview.p95 < 800,
    JSON.stringify(latencySummary));
  check('host RSS increase stayed far below the 96MiB file (streaming, not buffering)',
    maxRss > 0 && memoryDelta < 64 * 1024 * 1024, `delta=${(memoryDelta / 1024 / 1024).toFixed(1)}MiB rssMax=${(maxLiveRss / 1024 / 1024).toFixed(1)}MiB samples=${rssSamples.length}`);
  const afterPerfList = await call(cookie, '/zy-admin/api/backup');
  check('backup list grew by exactly one', (afterPerfList.data?.data?.recentBackups?.length ?? 0) === (beforeList.data?.data?.recentBackups?.length ?? 0) + 1);

  const abortRequestId = `review-abort-${runTag}`;
  const abortController = new AbortController();
  const abortPromise = fetch(`${base}/zy-admin/api/actions`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: base, accept: 'application/json' },
    body: JSON.stringify({ action: 'backup.create', requestId: abortRequestId, kinds: ['config', 'sessions', 'zy-life'] }),
    signal: abortController.signal,
  }).catch((error) => ({ aborted: error?.name === 'AbortError' || true }));
  await sleep(35);
  abortController.abort();
  await abortPromise;
  await sleep(1800);
  const tmpDirs = existsSync(path.join(dshHome, 'zy-host-admin', 'backups')) ? readdirSync(path.join(dshHome, 'zy-host-admin', 'backups')).filter((name) => name.startsWith('.tmp-')) : [];
  const backupDirsAfterAbort = existsSync(path.join(dshHome, 'zy-host-admin', 'backups')) ? readdirSync(path.join(dshHome, 'zy-host-admin', 'backups')).filter((name) => name.startsWith('bk-')) : [];
  const abortFinalDirs = backupDirsAfterAbort.filter((name) => name !== perfBackupId && !(beforeList.data?.data?.recentBackups ?? []).some((entry) => entry.id === name));
  evidence.metrics.abort = { abortedAtMs: 35, leftoverTmpDirs: tmpDirs, newFinalBackupDirs: abortFinalDirs, backupDirs: backupDirsAfterAbort.length };
  check('aborted large backup left no staging temp dirs', tmpDirs.length === 0, `tmp=${JSON.stringify(tmpDirs)}`);
  check('aborted large backup committed no final backup', abortFinalDirs.length === 0, `newFinals=${JSON.stringify(abortFinalDirs)}`);
  const retryAborted = await act(cookie, 'backup.create', { requestId: abortRequestId, kinds: ['config', 'sessions', 'zy-life'] });
  check('same requestId can be retried after cancellation', retryAborted.status === 200 && /^bk-/.test(retryAborted.data?.readback?.backup?.id ?? ''), `status=${retryAborted.status}`);

  // Clean large synthetic artifacts and their huge backups so later evidence/files stay small.
  for (const dirName of [perfBackupId, retryAborted.data?.readback?.backup?.id].filter(Boolean)) {
    try { await rm(path.join(dshHome, 'zy-host-admin', 'backups', dirName), { recursive: true, force: true }); } catch { /* best effort */ }
  }
  await rm(largeDir, { recursive: true, force: true });
  await rm(secretFile, { force: true }).catch(() => {});

  // ---------------------------------------------------------------- 5. concurrency + persisted receipts
  section('5. concurrency singleflight + persisted receipts across restart');
  const concurrentRequestId = `review-concurrent-backup-${runTag}`;
  const concurrentBody = { requestId: concurrentRequestId, kinds: ['config', 'sessions', 'zy-life'] };
  const listBeforeConcurrent = await call(cookie, '/zy-admin/api/backup');
  const results = await Promise.all([act(cookie, 'backup.create', concurrentBody), act(cookie, 'backup.create', concurrentBody), act(cookie, 'backup.create', concurrentBody)]);
  const concurrentIds = results.map((result) => result.data?.readback?.backup?.id);
  const listAfterConcurrent = await call(cookie, '/zy-admin/api/backup');
  evidence.metrics.concurrentBackup = { statuses: results.map((result) => result.status), backupIds: concurrentIds, dirsBefore: listBeforeConcurrent.data?.data?.recentBackups?.length, dirsAfter: listAfterConcurrent.data?.data?.recentBackups?.length };
  check('concurrent same-request backup.create all return 200', results.every((result) => result.status === 200));
  check('concurrent same-request backup.create produced exactly one backup', new Set(concurrentIds).size === 1 && /^bk-/.test(concurrentIds[0] ?? '') && (listAfterConcurrent.data?.data?.recentBackups?.length ?? 0) === (listBeforeConcurrent.data?.data?.recentBackups?.length ?? 0) + 1);
  check('at least one concurrent waiter is marked idempotent', results.filter((result) => result.data?.idempotent === true).length >= 1);

  const deleteVersionSource = await call(cookie, `/zy-admin/api/memory?detail=${encodeURIComponent(deleteId)}`);
  const deleteVersion = deleteVersionSource.data?.data?.entry?.version;
  const deleteRequestId = `review-delete-restart-${runTag}`;
  const deleteBody = { requestId: deleteRequestId, id: deleteId, expectedVersion: deleteVersion, confirm: true };
  const auditBeforeDelete = auditLineCount();
  const deleteResp = await act(cookie, 'memory.delete', deleteBody);
  check('owned memory delete succeeds with version check', deleteResp.status === 200 && deleteResp.data?.readback?.verified === true, `status=${deleteResp.status}`);
  check('memory delete audit recorded once', auditLineCount() === auditBeforeDelete + 1);
  const deletedDirect = await memosGetTrace(deleteId);
  check('deleted memory is absent in real MemOS', deletedDirect.status === 404);

  // ---------------------------------------------------------------- 6. password-protected MemOS
  section('6. password-protected MemOS: honest degraded state, no fake empty, writes refused');
  const password = `review-pass-${runTag}`;
  const authFile = path.join(memosHome, '.auth.json');
  let passwordEvidence = {};
  try {
    const setup = await memosFetch('/api/v1/auth/setup', { method: 'POST', body: { password } });
    check('MemOS password enabled on isolated instance', setup.status === 200 && setup.data?.ok === true && existsSync(authFile), `status=${setup.status}`);
    const lockedStatus = await call(cookie, '/zy-admin/api/memory');
    check('admin memory status reports degraded/authRequired when MemOS requires password',
      lockedStatus.status === 200 && lockedStatus.data?.status === 'degraded' && lockedStatus.data?.data?.status?.authRequired === true, `status=${lockedStatus.data?.status} state=${lockedStatus.data?.data?.status?.state}`);
    const lockedList = await call(cookie, '/zy-admin/api/memory?list=1');
    check('admin memory list reports auth error and does not pretend empty',
      lockedList.data?.status === 'degraded' && lockedList.data?.data?.listLoaded === false && (lockedList.data?.errors ?? []).some((error) => /认证|auth/i.test(error.code ?? error.message ?? '')), `status=${lockedList.data?.status} errors=${JSON.stringify((lockedList.data?.errors ?? []).map((e) => e.code))}`);
    const lockedDetail = await call(cookie, `/zy-admin/api/memory?detail=${encodeURIComponent(ownId)}`);
    check('admin memory detail is refused while MemOS requires password', lockedDetail.status === 503 && lockedDetail.data?.data?.entry == null, `status=${lockedDetail.status}`);
    const lockedUpdate = await act(cookie, 'memory.update', { requestId: `review-locked-update-${runTag}`, id: ownId, expectedVersion: 'deadbeef', patch: { summary: 'LOCKED-HACKED' } });
    const lockedDelete = await act(cookie, 'memory.delete', { requestId: `review-locked-delete-${runTag}`, id: ownId, expectedVersion: 'deadbeef', confirm: true });
    check('memory.update/delete refused while MemOS requires password', lockedUpdate.status === 503 && lockedDelete.status === 503 && lockedUpdate.data?.error?.code === 'memory-auth-required' && lockedDelete.data?.error?.code === 'memory-auth-required',
      `update=${lockedUpdate.status}/${lockedUpdate.data?.error?.code} delete=${lockedDelete.status}/${lockedDelete.data?.error?.code}`);
    const backupsBeforeLocked = (await call(cookie, '/zy-admin/api/backup')).data?.data?.recentBackups?.length ?? 0;
    const lockedBackup = await act(cookie, 'backup.create', { requestId: `review-locked-backup-${runTag}`, kinds: ['memory'] });
    const backupsAfterLocked = (await call(cookie, '/zy-admin/api/backup')).data?.data?.recentBackups?.length ?? 0;
    check('backup.create with memory fails honestly while MemOS requires password and creates no backup',
      lockedBackup.status === 503 && lockedBackup.data?.error?.code === 'memory-auth-required' && backupsAfterLocked === backupsBeforeLocked, `status=${lockedBackup.status} code=${lockedBackup.data?.error?.code}`);
    passwordEvidence = { lockedStatus: lockedStatus.data?.status, lockedList: lockedList.data?.status, lockedDetail: lockedDetail.status, lockedUpdate: lockedUpdate.status, lockedBackup: lockedBackup.status };
  } finally {
    rmSync(authFile, { force: true });
    await sleep(250);
  }
  const recoveredStatus = await call(cookie, '/zy-admin/api/memory');
  const ownAfterPassword = await memosGetTrace(ownId);
  check('removing isolated .auth.json restores MemOS access honestly', recoveredStatus.status === 200 && recoveredStatus.data?.data?.status?.authRequired !== true && recoveredStatus.data?.data?.status?.state === 'healthy', `state=${recoveredStatus.data?.data?.status?.state}`);
  check('owned trace content unchanged after password-mode refusal tests', ownAfterPassword.data?.summary === ownTrace.summary && ownAfterPassword.data?.userText === ownTrace.userText && ownAfterPassword.data?.agentText === ownTrace.agentText);
  evidence.metrics.memosPassword = passwordEvidence;

  // State needed by verify-restart and restore-boot.
  const auditCountAtEnd = auditLineCount();
  const state = {
    runTag, createdAt: new Date().toISOString(), namespace: { agentKind, profileId },
    originalMemosHome: memosHome, originalDshHome: dshHome,
    backupForRestore: { id: backupId, restoreDir, memoryIds: memoryExport.traces.map((trace) => trace.id), memoryEntries: memoryEntriesForBoot },
    expectedZyLife, sessionId: workSessionId, taskId,
    concurrentBackup: { request: { requestId: concurrentRequestId, kinds: concurrentBody.kinds }, backupId: concurrentIds[0] },
    deleteRequest: { requestId: deleteRequestId, body: deleteBody, id: deleteId },
    auditCountAtEnd, ownId,
  };
  writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  evidence.stateFile = stateFile;
  evidence.checks = checks;
}

async function stepVerifyRestart() {
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const loginResult = await login();
  const cookie = loginResult.cookie;
  check('owner login after host restart', loginResult.status === 303 && cookie.length > 0);
  const beforeList = await call(cookie, '/zy-admin/api/backup');
  const beforeCount = beforeList.data?.data?.recentBackups?.length ?? 0;
  const auditBefore = auditLineCount();

  const replayConcurrent = await act(cookie, 'backup.create', state.concurrentBackup.request);
  check('backup.create replayed after restart returns idempotent receipt with same backup id',
    replayConcurrent.status === 200 && replayConcurrent.data?.idempotent === true && replayConcurrent.data?.readback?.backup?.id === state.concurrentBackup.backupId,
    `status=${replayConcurrent.status} idem=${replayConcurrent.data?.idempotent}`);
  const afterList = await call(cookie, '/zy-admin/api/backup');
  check('restart replay created no new backup directory', (afterList.data?.data?.recentBackups?.length ?? 0) === beforeCount);

  const replayDelete = await act(cookie, 'memory.delete', state.deleteRequest.body);
  check('memory.delete replayed after restart returns idempotent receipt without error',
    replayDelete.status === 200 && replayDelete.data?.idempotent === true && replayDelete.data?.readback?.verified === true,
    `status=${replayDelete.status} idem=${replayDelete.data?.idempotent}`);
  const deletedDirect = await memosGetTrace(state.deleteRequest.id);
  check('deleted memory still absent after replay', deletedDirect.status === 404);

  const conflict = await act(cookie, 'backup.create', { ...state.concurrentBackup.request, kinds: ['config'] });
  check('same requestId with different body is rejected with 409', conflict.status === 409 && conflict.data?.error?.code === 'idempotency-key-reused', `status=${conflict.status} code=${conflict.data?.error?.code}`);

  const auditAfter = auditLineCount();
  check('restart replays appended no duplicate audit records', auditAfter === auditBefore, `audit=${auditBefore}->${auditAfter}`);
  evidence.metrics.restartReplay = { backupStatus: replayConcurrent.status, backupIdempotent: replayConcurrent.data?.idempotent === true, deleteStatus: replayDelete.status, deleteIdempotent: replayDelete.data?.idempotent === true, conflictStatus: conflict.status, auditBefore, auditAfter };
  evidence.checks = checks;
}

function spawnRestoredHost(restoreDir, originalDshHome, originalMemosHome) {
  const restoredHome = path.join(restoreDir, 'dsh-home');
  const profileDir = path.join(restoredHome, 'profiles', 'zyadmin');
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  let patch = readFileSync(patchPath, 'utf8');
  const restoredMemosHome = path.join(restoreDir, 'memos-home');
  if (patch.includes(originalMemosHome)) patch = patch.replaceAll(originalMemosHome, restoredMemosHome);
  if (/viewerPort:\s*18998/.test(patch)) patch = patch.replace(/viewerPort:\s*18998/g, 'viewerPort: 18999');
  if (!patch.includes(restoredMemosHome) || !/viewerPort:\s*18999/.test(patch)) {
    throw new Error('restored profile patch does not point at the isolated MemOS home/viewer port');
  }
  writeFileSync(patchPath, patch, { mode: 0o600 });

  const originalNodeModules = path.join(originalDshHome, 'profiles', 'zyadmin', 'node_modules');
  const restoredNodeModules = path.join(profileDir, 'node_modules');
  try { rmSync(restoredNodeModules, { recursive: true, force: true }); } catch { /* none */ }
  symlinkSync(originalNodeModules, restoredNodeModules, 'dir');

  mkdirSync(restoredMemosHome, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(restoredMemosHome, 'config.yaml'), readFileSync(path.join(originalMemosHome, 'config.yaml')), { mode: 0o600 });
  // Each boot re-verifies from a fresh MemOS DB so the import/read-back step is deterministic.
  rmSync(path.join(restoredMemosHome, 'data'), { recursive: true, force: true });

  const overlayPath = path.join(restoreDir, 'restore-overlay.yml');
  writeFileSync(overlayPath, [
    '- insert:',
    '    - id: dsh-go-bridge',
    `      name: ${path.join(repoRoot, 'runtime/bridge/dsh-go-bridge/lib/index.js')}`,
    '      config:',
    '        appExecHosts: false',
    '        legacyCompanionMemory: false',
    '    - id: zy-host-admin',
    `      name: ${path.join(pluginDir, 'lib/index.js')}`,
    '      config:',
    '        memosUrl: http://127.0.0.1:18999',
    '',
  ].join('\n'), { mode: 0o600 });

  const restoredToken = randomBytes(24).toString('base64url');
  if (!dshBin || !existsSync(dshBin)) throw new Error('restore-boot 需要 --dsh-bin=<已安装的 rc.4 dsh/lib/bin.js> 或 ZY_ADMIN_DSH_BIN');
  const env = { ...process.env, DSH_HOME: restoredHome, DSH_FIXED_LAUNCH_TOKEN: restoredToken, ZY_LIFE_MEMOS_URL: 'http://127.0.0.1:18999', PATH: `${path.dirname(nodeBin)}:${process.env.PATH ?? ''}` };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy', 'ZY_MOCK_LLM_DELAY_MS', 'ZY_LAB_GUEST_DEBUG']) delete env[key];
  const logPath = path.join(outDir, `restore-boot-${runTag}.log`);
  writeFileSync(logPath, '');
  const child = spawn(nodeBin, [
    dshBin,
    '--profile', 'zyadmin', '--patch', overlayPath, '--no-open', '--host', '127.0.0.1', '--port', '3099',
  ], { cwd: restoreDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => appendFileSync(logPath, chunk));
  child.stderr.on('data', (chunk) => appendFileSync(logPath, chunk));
  return { child, restoredToken, logPath, restoredHome, restoredMemosHome };
}

async function stepRestoreBoot() {
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const restoreDir = state.backupForRestore.restoreDir;
  check('restore directory from main step exists', existsSync(restoreDir));
  const boot = spawnRestoredHost(restoreDir, state.originalDshHome, state.originalMemosHome);
  const restoredBase = 'http://127.0.0.1:3099';
  let exited = null;
  boot.child.on('exit', (code, signal) => { exited = { code, signal }; });
  try {
    await waitFor(async () => {
      if (exited) throw new Error(`restored host exited early: ${JSON.stringify(exited)} log=${readFileSync(boot.logPath, 'utf8').slice(-500)}`);
      try {
        const response = await fetch(`${restoredBase}/?token=${encodeURIComponent(boot.restoredToken)}`, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
        return response.status === 303 ? response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ') : null;
      } catch { return null; }
    }, { timeoutMs: 60000, intervalMs: 500, label: 'restored host login' });
    const loginResp = await fetch(`${restoredBase}/?token=${encodeURIComponent(boot.restoredToken)}`, { redirect: 'manual' });
    const restoredCookie = loginResp.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
    await waitFor(async () => {
      try { const r = await fetch(`${restoredBase}/zy-admin/api/overview`, { headers: { cookie: restoredCookie }, signal: AbortSignal.timeout(2000) }); return r.status === 200; } catch { return false; }
    }, { timeoutMs: 45000, intervalMs: 500, label: 'restored admin overview' });
    await waitFor(async () => {
      try { const r = await fetch('http://127.0.0.1:18999/api/v1/health', { signal: AbortSignal.timeout(1500) }); return r.status === 200 ? r.json() : null; } catch { return null; }
    }, { timeoutMs: 30000, intervalMs: 500, label: 'restored MemOS health' });

    // zy-life restored data must match the original snapshot.
    const restoredGrowth = await call(restoredCookie, '/zy-admin/api/growth', { targetBase: restoredBase });
    const restoredZy = {
      feedIds: (restoredGrowth.data?.data?.feed ?? []).map((item) => item.id).sort(),
      ideaIds: (restoredGrowth.data?.data?.ideas ?? []).map((item) => item.id).sort(),
      goalIds: (restoredGrowth.data?.data?.goals ?? []).map((item) => item.id).sort(),
      runIds: (restoredGrowth.data?.data?.runs ?? []).map((item) => item.id).sort(),
    };
    check('restored host reads non-empty zy-life data', restoredZy.feedIds.length > 0 && restoredZy.ideaIds.length > 0 && restoredZy.goalIds.length > 0 && restoredZy.runIds.length > 0, JSON.stringify(restoredZy));
    check('restored zy-life ids match the backed-up original', JSON.stringify(restoredZy) === JSON.stringify(state.expectedZyLife), `expected=${JSON.stringify(state.expectedZyLife)}`);

    // Native session read from restored session files.
    const sessionResp = await call(restoredCookie, `/zy-admin/api/tasks?session=${encodeURIComponent(state.sessionId)}`, { targetBase: restoredBase });
    evidence.metrics.restoredSession = {
      status: sessionResp.status, envelope: sessionResp.data?.status, state: sessionResp.data?.data?.session?.state ?? null,
      events: (sessionResp.data?.data?.session?.log?.events ?? []).length, eventTypes: [...new Set((sessionResp.data?.data?.session?.log?.events ?? []).map((event) => event.type))],
    };
    check('restored host reads the cancelled work session via native sessionController',
      sessionResp.status === 200 && sessionResp.data?.status === 'ok' && sessionResp.data?.data?.session?.state != null && (sessionResp.data?.data?.session?.log?.events ?? []).length > 0,
      `status=${sessionResp.status} events=${evidence.metrics.restoredSession.events} state=${JSON.stringify(evidence.metrics.restoredSession.state)?.slice(0, 160)}`);

    // Fresh restored MemOS starts empty; import the backup's subject-scoped memory natively, then read it back.
    const emptyMemory = await call(restoredCookie, '/zy-admin/api/memory?list=1&limit=30', { targetBase: restoredBase });
    check('fresh restored MemOS starts empty before native import', emptyMemory.status === 200 && (emptyMemory.data?.data?.entries ?? []).length === 0, `entries=${(emptyMemory.data?.data?.entries ?? []).length}`);
    const exportPath = path.join(restoreDir, 'memory', 'memos-export.json');
    const exportBody = JSON.parse(readFileSync(exportPath, 'utf8'));
    const importResp = await fetch('http://127.0.0.1:18999/api/v1/import', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(exportBody), signal: AbortSignal.timeout(15000),
    });
    const importData = await importResp.json();
    check('native MemOS import accepts the restore memory export', importResp.status === 200 && importData?.imported === state.backupForRestore.memoryEntries.length && importData?.invalid === 0 && importData?.failed === 0,
      JSON.stringify(importData));
    const restoredMemory = await waitFor(async () => {
      const response = await call(restoredCookie, '/zy-admin/api/memory?list=1&limit=30', { targetBase: restoredBase });
      const entries = response.data?.data?.entries ?? [];
      return entries.length >= state.backupForRestore.memoryEntries.length ? entries : null;
    }, { timeoutMs: 8000, intervalMs: 250, label: 'restored memory list' });
    const actual = restoredMemory.map((entry) => ({ id: entry.id, summary: entry.summary ?? '' })).sort((a, b) => a.id.localeCompare(b.id));
    check('restored host reads back the same non-empty memory ids and summaries after native import',
      JSON.stringify(actual) === JSON.stringify(state.backupForRestore.memoryEntries), `actual=${JSON.stringify(actual).slice(0, 200)} expected=${JSON.stringify(state.backupForRestore.memoryEntries).slice(0, 200)}`);
    evidence.metrics.restoredMemory = { import: importData, ids: actual.map((item) => item.id) };
  } finally {
    boot.child.kill('SIGTERM');
    await waitFor(() => exited !== null, { timeoutMs: 8000, intervalMs: 200, label: 'restored host shutdown' }).catch(() => { boot.child.kill('SIGKILL'); });
  }
  evidence.checks = checks;
}

try {
  if (step === 'main') await stepMain();
  else if (step === 'verify-restart') await stepVerifyRestart();
  else if (step === 'restore-boot') await stepRestoreBoot();
  else throw new Error(`unknown step ${step}`);
} catch (error) {
  check(`step ${step} completed without exception`, false, error?.message ?? String(error));
  console.error(error?.stack ?? error);
} finally {
  const failures = checks.filter((entry) => !entry.ok).length;
  evidence.finishedAt = new Date().toISOString();
  evidence.total = checks.length;
  evidence.failed = failures;
  evidence.passed = checks.length - failures;
  evidence.checks = checks;
  const evidenceFile = path.join(outDir, `review-${step}-${runTag}.json`);
  writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2), { mode: 0o600 });
  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${checks.length - failures}/${checks.length} checks (${step}) evidence=${evidenceFile}`);
  if (failures > 0) process.exitCode = 1;
}
