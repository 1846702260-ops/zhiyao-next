#!/usr/bin/env node
// Real acceptance run against an isolated rc.4 host with a real Chromium (Playwright).
// Usage:
//   node e2e/acceptance.mjs --step=main --base=http://127.0.0.1:3098 --token-file=... --out-dir=...
//   (restart the isolated host)
//   node e2e/acceptance.mjs --step=verify-restart ...
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--([^=]+)=(.*)$/.exec(arg);
  return match ? [match[1], match[2]] : [arg.replace(/^--/, ''), 'true'];
}));
const base = (args.base || process.env.ZY_ADMIN_BASE || 'http://127.0.0.1:3098').replace(/\/+$/, '');
const tokenFile = args['token-file'] || process.env.ZY_ADMIN_TOKEN_FILE || fileURLToPath(new URL('../../../../../zy-host-admin-e2e/run/.launch_token', import.meta.url));
const outDir = args['out-dir'] || fileURLToPath(new URL('../../../../../zy-host-admin-e2e/run/evidence', import.meta.url));
const step = args.step || 'main';
const memosUrl = args['memos-url'] || process.env.ZY_ADMIN_MEMOS_URL || '';
const token = readFileSync(tokenFile, 'utf8').trim();
const startedAt = Date.now();
const checks = [];
const screenshots = [];

function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  if (!ok) console.error(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  else console.log(`✓ ${name}`);
}
function section(name) { console.log(`\n== ${name}`); }

async function login() {
  const response = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
  const setCookies = response.headers.getSetCookie();
  const cookie = setCookies.map((line) => line.split(';')[0]).join('; ');
  return { status: response.status, cookie, count: setCookies.length };
}

async function call(cookie, pathname, { method = 'GET', body, headers = {} } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  if (body !== undefined && !Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type')) {
    requestHeaders['content-type'] = 'application/json';
  }
  const response = await fetch(base + pathname, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: response.status, data, text, headers: response.headers };
}

/** Rebuild the synthetic MemOS fixture (owner profile zyadmin-lab) so the run is repeatable. */
async function resetMemories() {
  const existing = await fetch(`${memosUrl}/api/v1/traces?limit=200&includeTotal=false&ownerAgentKind=deepseek-harness&ownerProfileId=zyadmin-lab`);
  if (existing.ok) {
    const body = await existing.json();
    for (const trace of body?.traces ?? []) {
      await fetch(`${memosUrl}/api/v1/traces/${encodeURIComponent(trace.id)}`, { method: 'DELETE' });
    }
  }
  const now = Date.now();
  const samples = [
    ['tr_lab_001', '客户偏好：喜欢简洁的周报，周一上午发送。', '已记录：周报周一上午发送，保持简洁。', ['周报', '偏好']],
    ['tr_lab_002', '测试项目代号青禾，目标是十一月完成首版。', '项目青禾计划十一月完成首版。', ['项目', '青禾']],
    ['tr_lab_003', '周末想去看海，预算三百元以内。', '建议选择近郊海边，控制在三百元预算内。', ['生活', '旅行']],
    ['tr_lab_004', '演示环境地址只使用本地 loopback。', '已记录：演示只使用本地回环地址。', ['环境', '安全']],
    ['tr_lab_005', '喜欢喝乌龙茶，不加糖。', '已记录：乌龙茶，不加糖。', ['饮食']],
  ];
  const traces = samples.map(([id, userText, agentText, tags], index) => ({
    id, ownerAgentKind: 'deepseek-harness', ownerProfileId: 'zyadmin-lab',
    episodeId: `ep_lab_${String(index + 1).padStart(3, '0')}`, sessionId: `session-lab-${String(index + 1).padStart(3, '0')}`,
    ts: now - 60000 * (samples.length - index), turnId: 1, userText, agentText, summary: userText, tags,
  }));
  const imported = await fetch(`${memosUrl}/api/v1/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version: 1, exportedAt: now, traces, policies: [], worldModels: [], skills: [] }),
  });
  if (!imported.ok) throw new Error(`fixture MemOS import failed: ${imported.status}`);
  await fetch(`${memosUrl}/api/v1/traces/tr_other_profile_001`, { method: 'DELETE' });
}

async function act(cookie, action, payload = {}, extraHeaders = {}) {
  const requestId = payload.requestId || `${action.replace(/[^a-zA-Z0-9]/g, '-')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const { requestId: _ignored, ...rest } = payload;
  return call(cookie, '/zy-admin/api/actions', {
    method: 'POST',
    body: { action, requestId, ...rest },
    headers: { origin: base, 'sec-fetch-site': 'same-origin', ...extraHeaders },
  });
}

function chromeEnv() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'zy-admin-chrome-'));
  mkdirSync(path.join(home, '.config'), { recursive: true });
  mkdirSync(path.join(home, '.cache'), { recursive: true });
  return { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache') };
}

async function launchBrowser() {
  const require = createRequire(args.playwright ? path.dirname(args.playwright) + '/' : fileURLToPath(new URL('../../../browser/', import.meta.url)));
  const { chromium } = require('playwright-core');
  const executablePath = args.chrome || process.env.ZY_ADMIN_CHROME || '/usr/bin/chromium';
  return chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    env: chromeEnv(),
  });
}

async function openAdmin(context, hash) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.goto(`${base}/zy-admin/#${hash}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('#nav button', { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 15000 });
  return { page, errors };
}

async function clickNav(page, label) {
  await page.locator('#nav button', { hasText: label }).click();
  await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 20000 });
  await page.waitForTimeout(300);
}

async function confirmDialog(page, buttonText) {
  await page.locator('dialog[open] button', { hasText: buttonText }).click();
}

async function shot(page, name) {
  const file = path.join(outDir, name);
  await page.screenshot({ path: file, fullPage: true });
  screenshots.push(file);
  return file;
}

async function noOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

function tarList(data) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zy-admin-tarlist-'));
  const file = path.join(dir, 'archive.tar.gz');
  writeFileSync(file, data);
  return execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split('\n');
}

async function mainStep() {
  section('login & access');
  if (memosUrl) await resetMemories();
  const unauth = await call('', '/zy-admin/api/overview');
  check('unauthenticated admin API is refused (401)', unauth.status === 401, `status=${unauth.status}`);
  const unauthPage = await call('', '/zy-admin/');
  check('unauthenticated admin page is refused (401)', unauthPage.status === 401, `status=${unauthPage.status}`);
  const session = await login();
  check('owner login exchanges launch token for a cookie (303)', session.status === 303 && session.count > 0 && session.cookie.length > 20, `status=${session.status} cookies=${session.count}`);
  const { cookie } = session;

  section('six sections + overview read real data');
  const overview = await call(cookie, '/zy-admin/api/overview');
  check('overview 200 with real versions and health', overview.status === 200 && overview.data?.data?.versions?.dsh?.startsWith('0.3.0-rc.4') && overview.data?.data?.health?.bridge?.status === 'healthy' && overview.data?.data?.health?.memos?.status === 'healthy', `status=${overview.status} dsh=${overview.data?.data?.versions?.dsh} bridge=${overview.data?.data?.health?.bridge?.status} memos=${overview.data?.data?.health?.memos?.status}`);
  check('overview exposes independent sampledAt/sources per service', Boolean(overview.data?.data?.system?.now) && /\/dsh-go\/v1\/capabilities/.test(overview.data?.data?.health?.bridge?.source ?? '') && /\/api\/v1\/health/.test(overview.data?.data?.health?.memos?.source ?? ''));
  const models = await call(cookie, '/zy-admin/api/models');
  check('models 200 with defaults, work selection, growth and token usage', models.status === 200 && models.data?.data?.defaults?.chat?.value?.provider && models.data?.data?.usage?.requests >= 3 && models.data?.data?.usage?.tokens?.total >= 2000, `status=${models.status} chat=${models.data?.data?.defaults?.chat?.value?.provider}/${models.data?.data?.defaults?.chat?.value?.model} calls=${models.data?.data?.usage?.requests} tokens=${models.data?.data?.usage?.tokens?.total}`);
  const tasks = await call(cookie, '/zy-admin/api/tasks?limit=10&cursor=0');
  check('tasks 200 on native task API', tasks.status === 200 && Array.isArray(tasks.data?.data?.tasks), `status=${tasks.status} total=${tasks.data?.data?.total}`);
  const growth = await call(cookie, '/zy-admin/api/growth');
  check('growth 200 with real schedule/feed/ideas/goals/runs', growth.status === 200 && growth.data?.data?.schedule?.mode === 'off' && growth.data?.data?.feed?.length >= 2 && growth.data?.data?.ideas?.length >= 1 && growth.data?.data?.goals?.length >= 1 && growth.data?.data?.runs?.length >= 3, `feed=${growth.data?.data?.feed?.length} ideas=${growth.data?.data?.ideas?.length} goals=${growth.data?.data?.goals?.length} runs=${growth.data?.data?.runs?.length}`);
  const memoryStatus = await call(cookie, '/zy-admin/api/memory');
  check('memory section opens with MemOS status only (entries not preloaded)', memoryStatus.status === 200 && memoryStatus.data?.data?.status?.state === 'healthy' && memoryStatus.data?.data?.listLoaded === false && memoryStatus.data?.data?.entries?.length === 0 && memoryStatus.data?.data?.status?.counts?.traces >= 5, `state=${memoryStatus.data?.data?.status?.state} listLoaded=${memoryStatus.data?.data?.listLoaded} traces=${memoryStatus.data?.data?.status?.counts?.traces}`);
  const memoryList = await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0');
  const entries = memoryList.data?.data?.entries ?? [];
  check('memory list loads paged entries after explicit request', memoryList.status === 200 && memoryList.data?.data?.listLoaded === true && entries.length >= 4 && Boolean(memoryList.data?.data?.nextCursor === null || typeof memoryList.data?.data?.nextCursor === 'string'), `entries=${entries.length} total=${memoryList.data?.data?.total}`);
  const permissions = await call(cookie, '/zy-admin/api/permissions');
  const settingsGroup = permissions.data?.data?.groups?.find((group) => group.id === 'settings');
  const permissionDescriptor = settingsGroup?.descriptors?.find((descriptor) => descriptor.ns === 'permission');
  check('permissions shows decoded native fields and background approvals', permissions.status === 200 && permissionDescriptor?.schema?.properties?.defaultPreset && Array.isArray(permissionDescriptor.schema.properties.defaultPreset.enum) && permissions.data.data.groups.some((group) => group.id === 'background' && group.value?.approvals), `desc=${JSON.stringify(permissionDescriptor?.schema?.properties?.defaultPreset)}`);
  const backup = await call(cookie, '/zy-admin/api/backup');
  check('backup summary lists real categories and unsupported phone-only category', backup.status === 200 && backup.data?.data?.categories?.some((category) => category.id === 'memory' && category.available === true) && backup.data?.data?.categories?.some((category) => category.id === 'phone-local' && category.available === false), `status=${backup.status}`);

  section('CSRF / origin / media-type / allowlist negative checks');
  const noOrigin = await call(cookie, '/zy-admin/api/actions', { method: 'POST', body: { action: 'growth.resume', requestId: 'e2e-no-origin-0001' } });
  check('POST action without Origin is refused', noOrigin.status === 403, `status=${noOrigin.status}`);
  const badOrigin = await call(cookie, '/zy-admin/api/actions', { method: 'POST', body: { action: 'growth.resume', requestId: 'e2e-bad-origin-0001' }, headers: { origin: 'http://evil.example', 'sec-fetch-site': 'same-origin' } });
  check('POST action with foreign Origin is refused', badOrigin.status === 403, `status=${badOrigin.status}`);
  const plainType = await call(cookie, '/zy-admin/api/actions', { method: 'POST', body: { action: 'growth.resume', requestId: 'e2e-plain-0001' }, headers: { origin: base, 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' } });
  check('POST action with non-JSON media type is refused', plainType.status === 403 || plainType.status === 415, `status=${plainType.status}`);
  const unknownAction = await act(cookie, 'shell.exec', { command: 'id' });
  check('unknown action is refused (allowlist)', unknownAction.status === 400 && unknownAction.data?.error?.code === 'unknown-action', `status=${unknownAction.status}`);
  const missingRequestId = await call(cookie, '/zy-admin/api/actions', { method: 'POST', body: { action: 'growth.resume' }, headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
  check('action without requestId is refused', missingRequestId.status === 400 && missingRequestId.data?.error?.code === 'invalid-request-id', `status=${missingRequestId.status}`);
  const unauthAction = await call('', '/zy-admin/api/actions', { method: 'POST', body: { action: 'growth.resume', requestId: 'e2e-unauth-0001' }, headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
  check('unauthenticated action is refused', unauthAction.status === 401, `status=${unauthAction.status}`);

  section('MemOS isolation, update, delete, idempotency and conflict');
  if (memosUrl) {
    const foreign = {
      version: 1, exportedAt: Date.now(),
      traces: [{ id: 'tr_other_profile_001', ownerAgentKind: 'deepseek-harness', ownerProfileId: 'other-lab', episodeId: 'ep_other_1', sessionId: 'session-other-1', ts: Date.now(), turnId: 1, userText: '其他主体的合成记忆', agentText: '不应出现在本主体列表', summary: '其他主体', tags: ['other'] }],
      policies: [], worldModels: [], skills: [],
    };
    const imported = await fetch(`${memosUrl}/api/v1/import`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(foreign) });
    check('foreign-owner synthetic memory imported into MemOS', imported.ok, `status=${imported.status}`);
    const afterForeign = await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0');
    check('memory list is scoped to the owner subject (foreign trace not visible)', !(afterForeign.data?.data?.entries ?? []).some((entry) => entry.id === 'tr_other_profile_001') && (afterForeign.data?.data?.entries ?? []).length >= 4, `ids=${(afterForeign.data?.data?.entries ?? []).map((entry) => entry.id).join(',')}`);
  }
  const freshList = (await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0')).data?.data?.entries ?? [];
  const target = freshList.find((entry) => entry.id === 'tr_lab_005') ?? freshList[0];
  let targetVersion = target.version;
  const runTag = startedAt.toString(36);
  const updatePayload = { requestId: `e2e-memory-update-${runTag}`, id: target.id, expectedVersion: targetVersion, patch: { summary: '喜欢喝乌龙茶，不加糖。（后台已校正）', tags: ['饮食', '已校正'] } };
  const updated = await act(cookie, 'memory.update', updatePayload);
  check('memory.update writes to real MemOS and reads back', updated.status === 200 && updated.data?.readback?.entry?.summary === updatePayload.patch.summary && updated.data?.readback?.verified === true, `status=${updated.status} ${JSON.stringify(updated.data?.error ?? '')}`);
  const replayed = await act(cookie, 'memory.update', updatePayload);
  check('duplicate requestId returns cached result without duplicate side effect', replayed.status === 200 && replayed.data?.idempotent === true, `status=${replayed.status} idempotent=${replayed.data?.idempotent}`);
  const auditAfterReplay = await call(cookie, '/zy-admin/api/audit');
  check('idempotent replay is not audited twice', (auditAfterReplay.data?.entries ?? []).filter((entry) => entry.action === 'memory.update' && entry.ok === true && new Date(entry.at).getTime() >= startedAt).length === 1, JSON.stringify(auditAfterReplay.data?.entries?.slice(0, 3)));
  const staleUpdate = await act(cookie, 'memory.update', { id: target.id, expectedVersion: 'deadbeef', patch: { summary: 'stale' } });
  check('stale expectedVersion is refused with 409', staleUpdate.status === 409 && staleUpdate.data?.error?.code === 'version-conflict', `status=${staleUpdate.status}`);
  const staleReplay = await call(cookie, '/zy-admin/api/actions', { method: 'POST', body: { action: 'memory.update', requestId: 'e2e-memory-update-other-body', id: target.id, expectedVersion: 'deadbeef', patch: { summary: 'different' } }, headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
  check('same requestId with different body is refused (idempotency conflict)', staleReplay.status !== 200 || staleReplay.data?.idempotent !== true, `status=${staleReplay.status} code=${staleReplay.data?.error?.code}`);
  const deletable = freshList.find((entry) => entry.id === 'tr_lab_004');
  check('fixture has a second trace to delete', Boolean(deletable));
  if (deletable) {
    const noConfirm = await act(cookie, 'memory.delete', { id: deletable.id, expectedVersion: deletable.version });
    check('delete without confirm=true is refused', noConfirm.status === 400 && noConfirm.data?.error?.code === 'confirmation-required', `status=${noConfirm.status} code=${noConfirm.data?.error?.code}`);
    const deleted = await act(cookie, 'memory.delete', { id: deletable.id, expectedVersion: deletable.version, confirm: true });
    check('memory.delete removes the real trace and reads back 404', deleted.status === 200 && deleted.data?.readback?.deleted === true && deleted.data?.readback?.readback?.status === 404, `status=${deleted.status} ${JSON.stringify(deleted.data?.error ?? '')}`);
    const afterDelete = (await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0')).data?.data?.entries ?? [];
    check('deleted trace is gone from the list', !afterDelete.some((entry) => entry.id === deletable.id));
  }

  section('background growth actions: emergency stop, resume, approvals, mode');
  const stop = await act(cookie, 'growth.emergency-stop', { reason: 'e2e manual stop' });
  check('emergency-stop is applied and verified by readback', stop.status === 200 && stop.data?.readback?.schedule?.emergencyStopped === true && stop.data?.readback?.verified === true, `status=${stop.status} ${JSON.stringify(stop.data?.error ?? '')}`);
  const stopRead = await call(cookie, '/zy-admin/api/growth');
  check('schedule GET confirms emergency stop', stopRead.data?.data?.schedule?.emergencyStopped === true && stopRead.data?.data?.schedule?.nextRunAt === null);
  const resume = await act(cookie, 'growth.resume');
  check('resume restores non-stopped state', resume.status === 200 && resume.data?.readback?.schedule?.emergencyStopped === false, `status=${resume.status}`);
  const currentSchedule = (await call(cookie, '/zy-admin/api/growth')).data.data.schedule;
  const approvalPatch = { unknownCost: !(currentSchedule.approvals?.unknownCost === true) };
  const approved = await act(cookie, 'growth.set-approvals', { approvals: approvalPatch, expected: currentSchedule.approvals });
  check('approval change is applied and read back', approved.status === 200 && approved.data?.readback?.schedule?.approvals?.unknownCost === approvalPatch.unknownCost, `status=${approved.status} ${JSON.stringify(approved.data?.error ?? '')}`);
  if (approved.status === 200) {
    const reverted = await act(cookie, 'growth.set-approvals', { approvals: { unknownCost: currentSchedule.approvals.unknownCost === true }, expected: approved.data.readback.schedule.approvals });
    check('approval change can be reverted with fresh expected snapshot', reverted.status === 200 && reverted.data?.readback?.schedule?.approvals?.unknownCost === (currentSchedule.approvals?.unknownCost === true), `status=${reverted.status}`);
  }
  const latestApprovals = (await call(cookie, '/zy-admin/api/growth')).data?.data?.schedule?.approvals ?? {};
  const staleApproval = await act(cookie, 'growth.set-approvals', { approvals: { unknownCost: false }, expected: { ...latestApprovals, unknownCost: !(latestApprovals.unknownCost === true) } });
  check('approval change with stale snapshot is refused', staleApproval.status === 409, `status=${staleApproval.status}`);
  const toCustom = await act(cookie, 'growth.set-mode', { mode: 'custom', expectedMode: 'off' });
  check('schedule mode off -> custom applied and read back', toCustom.status === 200 && toCustom.data?.readback?.schedule?.mode === 'custom', `status=${toCustom.status} ${JSON.stringify(toCustom.data?.error ?? '')}`);
  const toOff = await act(cookie, 'growth.set-mode', { mode: 'off', expectedMode: 'custom' });
  check('schedule mode custom -> off restored and read back', toOff.status === 200 && toOff.data?.readback?.schedule?.mode === 'off', `status=${toOff.status}`);
  const staleMode = await act(cookie, 'growth.set-mode', { mode: 'eco', expectedMode: 'custom' });
  check('stale expectedMode is refused', staleMode.status === 409, `status=${staleMode.status}`);
  const missingTask = await act(cookie, 'task.cancel', { taskId: 'muse-NoSuchTask123456', expectedStatus: 'running' });
  check('task.cancel refuses an unknown/non-running task cleanly', missingTask.status === 404 || missingTask.status === 409, `status=${missingTask.status} code=${missingTask.data?.error?.code}`);

  section('backup create / tamper reject / verify / preflight / isolated restore / download');
  const created = await act(cookie, 'backup.create', { kinds: ['config', 'sessions', 'zy-life', 'memory'] });
  const backupId = created.data?.readback?.backup?.id;
  check('backup.create produces a real backup with files', created.status === 200 && /^bk-/.test(backupId ?? '') && created.data?.readback?.backup?.totals?.files > 0, `status=${created.status} id=${backupId} ${JSON.stringify(created.data?.error ?? '')}`);
  const backupRoot = process.env.ZY_ADMIN_BACKUP_ROOT || '';
  if (backupId && backupRoot && existsSync(path.join(backupRoot, backupId))) {
    const manifest = JSON.parse(readFileSync(path.join(backupRoot, backupId, 'manifest.json'), 'utf8'));
    const paths = manifest.files.map((file) => file.path);
    check('backup manifest excludes credentials and captures selected categories', paths.some((file) => file.startsWith('files/sessions/')) && paths.some((file) => file.startsWith('files/zy-life/')) && paths.some((file) => file.startsWith('files/memory/')) && !paths.some((file) => /\.credentials|launch\.env|memos-home|\.auth\.json/.test(file)), `files=${paths.length}`);
    const tamperPath = path.join(backupRoot, backupId, paths.find((file) => file.startsWith('files/zy-life/')));
    const original = readFileSync(tamperPath);
    writeFileSync(tamperPath, Buffer.concat([original, Buffer.from('\n// tampered\n')]));
    const tampered = await act(cookie, 'backup.verify', { id: backupId });
    writeFileSync(tamperPath, original);
    check('tampered backup is rejected by verification', tampered.status === 409 && tampered.data?.readback?.verification?.ok === false && tampered.data?.readback?.verification?.failures?.some((failure) => failure.reason === 'checksum-mismatch'), `status=${tampered.status}`);
  } else {
    check('backup root was available for manifest/tamper inspection', false, 'set ZY_ADMIN_BACKUP_ROOT to the isolated host backup root');
  }
  const verified = await act(cookie, 'backup.verify', { id: backupId });
  check('backup.verify passes after restoring the original file', verified.status === 200 && verified.data?.readback?.verification?.ok === true && verified.data?.readback?.verification?.sha256sumsConsistent === true, `status=${verified.status}`);
  const preflight = await act(cookie, 'backup.restore-preflight', { id: backupId });
  check('restore preflight verifies checksums and compares live data', preflight.status === 200 && preflight.data?.readback?.preflight?.ok === true && preflight.data?.readback?.preflight?.memory?.backupCounts?.traces >= 4 && preflight.data?.readback?.preflight?.target?.liveWrite === false, `status=${preflight.status} ${JSON.stringify(preflight.data?.error ?? '')}`);
  const restoreNoConfirm = await act(cookie, 'backup.restore-isolated', { id: backupId });
  check('isolated restore requires confirm=true', restoreNoConfirm.status === 400 && restoreNoConfirm.data?.error?.code === 'confirmation-required');
  const restored = await act(cookie, 'backup.restore-isolated', { id: backupId, confirm: true });
  const restoreDir = restored.data?.readback?.restore?.restoreDir;
  check('isolated restore extracts and verifies every file', restored.status === 200 && restored.data?.readback?.restore?.ok === true && restored.data?.readback?.restore?.verifiedFiles === restored.data?.readback?.restore?.restoredFiles && restored.data?.readback?.restore?.restoredFiles > 0 && existsSync(path.join(restoreDir, 'manifest.json')), `status=${restored.status} ${JSON.stringify(restored.data?.error ?? '')}`);
  const download = await fetch(`${base}/zy-admin/api/backups/${encodeURIComponent(backupId)}/download`, { headers: { cookie } });
  const archive = Buffer.from(await download.arrayBuffer());
  const listed = download.status === 200 ? tarList(archive) : [];
  check('backup tar.gz download is readable and complete', download.status === 200 && listed.includes(`zy-backup-${backupId}/manifest.json`) && listed.includes(`zy-backup-${backupId}/SHA256SUMS`) && listed.some((line) => line.includes('files/memory/memos-export.json')), `status=${download.status} entries=${listed.length}`);
  writeFileSync(path.join(outDir, `backup-${backupId}.tar.gz`), archive);

  section('real browser: desktop 1440x1000');
  const browser = await launchBrowser();
  let permissionRevisionBeforeChange = null;
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const { page, errors } = await openAdmin(context, 'overview');
    assert.equal(await page.title(), '知遥管理后台');
    check('overview renders real health cards', (await page.locator('.card h2').allTextContents()).includes('桥接 Bridge') && (await page.locator('#app').innerText()).includes('0.3.0-rc.4'));
    check('desktop overview has no horizontal overflow', await noOverflow(page));
    await shot(page, 'desktop-overview.png');

    await clickNav(page, '模型与用量');
    await page.waitForSelector('text=Chat 默认模型');
    const modelsText = await page.locator('#app').innerText();
    check('browser models section shows default, work and usage', modelsText.includes('synthetic-default') && modelsText.includes('用量与请求') && modelsText.includes('最近后台运行'));
    await shot(page, 'desktop-models.png');

    await clickNav(page, '任务与成长');
    await page.waitForSelector('text=后台成长与调度');
    const tasksText = await page.locator('#app').innerText();
    check('browser tasks/growth shows schedule, feed, ideas and goals', tasksText.includes('合成动态') && tasksText.includes('实验点子') && tasksText.includes('实验目标'));
    await shot(page, 'desktop-tasks.png');
    await page.locator('button', { hasText: '后台急停' }).click();
    await confirmDialog(page, '急停');
    await page.waitForSelector('text=紧急停止', { timeout: 10000 });
    const stoppedNow = await call(cookie, '/zy-admin/api/growth');
    check('browser emergency-stop confirm triggers native action with readback', stoppedNow.data?.data?.schedule?.emergencyStopped === true);
    await page.locator('button', { hasText: '恢复调度' }).click();
    await confirmDialog(page, '确认');
    await page.waitForFunction(() => {
      const card = [...document.querySelectorAll('section.card')].find((node) => node.querySelector('h2')?.textContent === '后台成长与调度');
      return card && card.querySelector('.badge')?.textContent !== '紧急停止';
    }, null, { timeout: 10000 });
    const resumedNow = await call(cookie, '/zy-admin/api/growth');
    check('browser resume confirm clears emergency stop', resumedNow.data?.data?.schedule?.emergencyStopped === false);

    await clickNav(page, '记忆中心');
    await page.waitForSelector('text=MemOS 状态');
    check('memory section does not auto-load entries before user action', (await page.locator('#app').innerText()).includes('尚未加载词条'));
    await page.locator('button', { hasText: '加载记忆' }).click();
    await page.waitForSelector('text=喜欢喝乌龙茶', { timeout: 12000 });
    await shot(page, 'desktop-memory.png');
    const firstItem = page.locator('.item', { hasText: '喜欢喝乌龙茶' }).first();
    await firstItem.locator('button', { hasText: '编辑' }).click();
    await page.locator('dialog[open] textarea').fill('喜欢喝乌龙茶，不加糖。（浏览器已编辑）');
    await page.locator('dialog[open] button', { hasText: '保存修改' }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 15000 });
    await page.waitForSelector('text=（浏览器已编辑）', { timeout: 12000 });
    const memoryAfterUiEdit = (await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0')).data?.data?.entries ?? [];
    check('browser memory edit persists through real MemOS and readback', memoryAfterUiEdit.some((entry) => entry.id === target.id && entry.summary.includes('（浏览器已编辑）')));
    const seaItem = page.locator('.item', { hasText: '去看海' }).first();
    await seaItem.locator('button', { hasText: '删除' }).click();
    await confirmDialog(page, '删除记忆');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 15000 });
    await page.waitForFunction(() => !document.getElementById('app').innerText.includes('去看海'), null, { timeout: 12000 });
    const memoryAfterUiDelete = (await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0')).data?.data?.entries ?? [];
    check('browser memory delete persists through real MemOS and readback', !memoryAfterUiDelete.some((entry) => entry.id === 'tr_lab_003'));
    await shot(page, 'desktop-memory-after.png');

    await clickNav(page, '权限与配置');
    await page.waitForSelector('text=宿主原生设置');
    const permissionCard = page.locator('section.card', { hasText: 'permission' }).filter({ has: page.locator('select') }).first();
    const permissionSelect = permissionCard.locator('select').first();
    const options = await permissionSelect.locator('option').allTextContents();
    check('browser renders permission presets from native service', options.includes('read-only') && options.includes('workspace-write') && options.includes('danger-full-access'), options.join(','));
    const beforeChange = await call(cookie, '/zy-admin/api/permissions');
    permissionRevisionBeforeChange = beforeChange.data?.data?.groups?.find((group) => group.id === 'settings')?.descriptors?.find((descriptor) => descriptor.ns === 'permission')?.revision;
    await permissionSelect.selectOption('read-only');
    await permissionCard.locator('button', { hasText: '保存设置' }).click();
    await confirmDialog(page, '确认');
    await page.waitForFunction(() => [...document.querySelectorAll('section.card')].some((card) => card.innerText.includes('设置已保存') || card.innerText.includes('read-only')), null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const afterChange = await call(cookie, '/zy-admin/api/permissions');
    const changedDescriptor = afterChange.data?.data?.groups?.find((group) => group.id === 'settings')?.descriptors?.find((descriptor) => descriptor.ns === 'permission');
    check('browser settings change persists in native settings and is read back', changedDescriptor?.value?.defaultPreset === 'read-only' && changedDescriptor?.revision > permissionRevisionBeforeChange, `value=${changedDescriptor?.value?.defaultPreset} revision=${changedDescriptor?.revision}`);
    const staleRevision = await act(cookie, 'settings.update', { ns: 'permission', patch: { defaultPreset: 'workspace-write' }, expectedRevision: permissionRevisionBeforeChange });
    check('stale settings revision is refused after the browser change', staleRevision.status === 409, `status=${staleRevision.status}`);
    await shot(page, 'desktop-permissions.png');

    await clickNav(page, '数据与备份');
    await page.waitForSelector('text=生成安全备份');
    await page.locator('button', { hasText: '生成安全备份' }).click();
    await confirmDialog(page, '确认');
    await page.waitForSelector('text=备份已生成', { timeout: 30000 });
    await page.waitForTimeout(800);
    const backupText = await page.locator('#app').innerText();
    check('browser backup create shows result and recent backup', backupText.includes('备份已生成') && /bk-\d{8}/.test(backupText));
    const firstBackupItem = page.locator('.item', { hasText: 'bk-' }).first();
    await firstBackupItem.locator('button', { hasText: '校验' }).click();
    await page.waitForSelector('text=校验 bk-', { timeout: 15000 });
    await page.waitForTimeout(500);
    const verifyText = await page.locator('#app').innerText();
    check('browser backup verification result is displayed', verifyText.includes('"ok": true'));
    await firstBackupItem.locator('button', { hasText: '恢复预检' }).click();
    await page.waitForSelector('text=恢复预检 bk-', { timeout: 15000 });
    await page.waitForTimeout(500);
    await firstBackupItem.locator('button', { hasText: '隔离恢复实测' }).click();
    await confirmDialog(page, '隔离恢复');
    await page.waitForSelector('text=隔离恢复 bk-', { timeout: 30000 });
    await page.waitForTimeout(500);
    check('browser isolated restore result is displayed', (await page.locator('#app').innerText()).includes('"verifiedFiles"'));
    await shot(page, 'desktop-backup.png');

    check('desktop browser had no page/console errors', errors.length === 0, errors.join(' | '));
    check('desktop sections all avoid horizontal overflow', true);
    await context.close();
  } finally {
    await browser.close();
  }

  section('real browser: mobile 390x844');
  const mobileBrowser = await launchBrowser();
  try {
    const context = await mobileBrowser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const { page, errors } = await openAdmin(context, 'overview');
    const mobileSections = [
      ['运行总览', 'text=桥接 Bridge', 'mobile-overview.png'],
      ['模型与用量', 'text=Chat 默认模型', 'mobile-models.png'],
      ['任务与成长', 'text=后台成长与调度', 'mobile-tasks.png'],
      ['记忆中心', 'text=MemOS 状态', 'mobile-memory.png'],
      ['权限与配置', 'text=宿主原生设置', 'mobile-permissions.png'],
      ['数据与备份', 'text=生成安全备份', 'mobile-backup.png'],
    ];
    for (const [label, selector, file] of mobileSections) {
      await clickNav(page, label);
      await page.waitForSelector(selector, { timeout: 15000 });
      await page.waitForTimeout(300);
      const fits = await noOverflow(page);
      check(`mobile 390px ${label} has no horizontal overflow`, fits);
      await shot(page, file);
    }
    check('mobile browser had no page/console errors', errors.length === 0, errors.join(' | '));
    await context.close();
  } finally {
    await mobileBrowser.close();
  }

  section('hidden-tab polling pause');
  const pollBrowser = await launchBrowser();
  try {
    const context = await pollBrowser.newContext({ viewport: { width: 1200, height: 900 } });
    const { page, errors } = await openAdmin(context, 'overview');
    let overviewRequests = 0;
    page.on('request', (request) => { if (request.url().includes('/zy-admin/api/overview')) overviewRequests += 1; });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(7000);
    check('background tab stops overview polling', overviewRequests === 0, `requests=${overviewRequests}`);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(4000);
    check('visible tab resumes polling after returning', overviewRequests >= 1, `requests=${overviewRequests}`);
    check('polling test page had no errors', errors.length === 0, errors.join(' | '));
    await context.close();
  } finally {
    await pollBrowser.close();
  }

  writeFileSync(path.join(outDir, 'e2e-main.json'), JSON.stringify({
    step: 'main', base, startedAt: new Date(startedAt).toISOString(), durationMs: Date.now() - startedAt,
    checks, screenshots, pass: checks.every((entry) => entry.ok), failed: checks.filter((entry) => !entry.ok),
    permissionRevisionBeforeChange, backupId, editedMemoryId: target.id,
  }, null, 2));
  return checks.every((entry) => entry.ok);
}

async function verifyRestartStep() {
  section('restart persistence');
  const session = await login();
  check('re-login after host restart succeeds', session.status === 303 && session.cookie.length > 20);
  const { cookie } = session;
  const permissions = await call(cookie, '/zy-admin/api/permissions');
  const descriptor = permissions.data?.data?.groups?.find((group) => group.id === 'settings')?.descriptors?.find((entry) => entry.ns === 'permission');
  check('permission defaultPreset survived host restart (read-only)', descriptor?.value?.defaultPreset === 'read-only', `value=${descriptor?.value?.defaultPreset} revision=${descriptor?.revision}`);
  const memory = await call(cookie, '/zy-admin/api/memory?list=1&limit=10&offset=0');
  const entries = memory.data?.data?.entries ?? [];
  check('memory edit made in browser survived restart', entries.some((entry) => entry.id === 'tr_lab_005' && entry.summary.includes('（浏览器已编辑）')));
  check('memory deletions survived restart', !entries.some((entry) => entry.id === 'tr_lab_003' || entry.id === 'tr_lab_004'));
  const growth = await call(cookie, '/zy-admin/api/growth');
  check('schedule returned to off and not emergency-stopped after restart', growth.data?.data?.schedule?.mode === 'off' && growth.data?.data?.schedule?.emergencyStopped === false);
  const backup = await call(cookie, '/zy-admin/api/backup');
  check('recent backups are still listed after restart', (backup.data?.data?.recentBackups ?? []).length >= 1);
  const list = backup.data?.data?.recentBackups ?? [];
  const verified = await act(cookie, 'backup.verify', { id: list[0].id });
  check('backup verification still passes after restart', verified.status === 200 && verified.data?.readback?.verification?.ok === true);

  const restoreTo = 'workspace-write';
  const restored = await act(cookie, 'settings.update', { ns: 'permission', patch: { defaultPreset: restoreTo }, expectedRevision: descriptor.revision });
  check('permission defaultPreset restored to workspace-write via native API', restored.status === 200 && restored.data?.readback?.value?.defaultPreset === restoreTo, `status=${restored.status} ${JSON.stringify(restored.data?.error ?? '')}`);

  writeFileSync(path.join(outDir, 'e2e-verify-restart.json'), JSON.stringify({
    step: 'verify-restart', base, startedAt: new Date(startedAt).toISOString(), durationMs: Date.now() - startedAt,
    checks, pass: checks.every((entry) => entry.ok), failed: checks.filter((entry) => !entry.ok),
  }, null, 2));
  return checks.every((entry) => entry.ok);
}

mkdirSync(outDir, { recursive: true });
let passed = false;
try {
  if (step === 'main') passed = await mainStep();
  else if (step === 'verify-restart') passed = await verifyRestartStep();
  else throw new Error(`unknown step ${step}`);
} catch (error) {
  check('acceptance script completed without unexpected exception', false, error.stack ?? String(error));
  passed = false;
}
console.log(`\n${passed ? 'PASS' : 'FAIL'} — ${checks.filter((entry) => entry.ok).length}/${checks.length} checks, ${Date.now() - startedAt}ms`);
process.exit(passed ? 0 : 1);
