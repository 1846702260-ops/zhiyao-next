import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { iso, sha256 } from './util.js';
import { tarGz } from './tar.js';

export const BACKUP_KINDS = ['config', 'sessions', 'zy-life', 'memory'];
const BACKUP_ID = /^bk-\d{8}-\d{6}-[a-f0-9]{6}$/;
const MAX_FILES = 5000;
const MAX_BYTES = 256 * 1024 * 1024;

export class BackupError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function adminRoot(dshHome) { return join(dshHome, 'zy-host-admin'); }
export function backupRoot(dshHome) { return join(adminRoot(dshHome), 'backups'); }
export function auditPath(dshHome) { return join(adminRoot(dshHome), 'audit.jsonl'); }

export function appendAudit(dshHome, record) {
  try {
    mkdirSync(adminRoot(dshHome), { recursive: true, mode: 0o700 });
    writeFileSync(auditPath(dshHome), `${JSON.stringify({ at: iso(), actor: 'owner', ...record })}\n`, { flag: 'a', mode: 0o600 });
  } catch { /* audit must not break the action result */ }
}

export function readAudit(dshHome, limit = 20) {
  try {
    const lines = readFileSync(auditPath(dshHome), 'utf8').split('\n').filter(Boolean).slice(-limit);
    return lines.map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean).reverse();
  } catch {
    return [];
  }
}

function checkId(id) {
  if (typeof id !== 'string' || !BACKUP_ID.test(id)) throw new BackupError(400, 'invalid-backup-id', '备份 ID 无效');
}

function safeJoin(root, rel) {
  const base = resolve(root);
  const target = resolve(base, rel);
  if (target !== base && !target.startsWith(base + sep)) throw new BackupError(400, 'unsafe-path', '备份路径越界');
  return target;
}

function walkFiles(root) {
  const out = [];
  if (!existsSync(root)) return out;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, name.name);
      const rel = relative(root, full).split(sep).join('/');
      if (name.isSymbolicLink()) continue;
      if (name.isDirectory()) stack.push(full);
      else if (name.isFile()) out.push({ rel, full });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function directorySummary(dir) {
  const files = walkFiles(dir);
  let bytes = 0;
  for (const file of files) bytes += lstatSync(file.full).size;
  return { exists: existsSync(dir), files: files.length, bytes };
}

function configSources(dshHome) {
  const sources = [];
  const profilesDir = join(dshHome, 'profiles');
  if (existsSync(profilesDir)) {
    for (const name of readdirSync(profilesDir, { withFileTypes: true })) {
      if (!name.isDirectory()) continue;
      for (const file of ['package.json', 'cordis.patch.yml', 'cordis.yml']) {
        const full = join(profilesDir, name.name, file);
        if (existsSync(full) && lstatSync(full).isFile()) {
          sources.push({ source: `profiles/${name.name}/${file}`, full, rel: `profiles/${name.name}/${file}` });
        }
      }
    }
  }
  const homePatch = join(dshHome, 'cordis.patch.yml');
  if (existsSync(homePatch) && lstatSync(homePatch).isFile()) sources.push({ source: 'cordis.patch.yml', full: homePatch, rel: 'cordis.patch.yml' });
  return sources;
}

export async function backupSummary(ctx) {
  const health = await ctx.memos.get('/api/v1/health', { timeoutMs: 2500 });
  let dbInfo = null;
  const dbPath = health.ok ? health.data?.paths?.db : null;
  if (typeof dbPath === 'string' && existsSync(dbPath)) {
    try { dbInfo = { bytes: statSync(dbPath).size, file: dbPath }; } catch { dbInfo = null; }
  }
  const configFiles = configSources(ctx.dshHome);
  const configBytes = configFiles.reduce((sum, item) => sum + lstatSync(item.full).size, 0);
  const categories = [
    { id: 'config', title: '宿主配置（白名单文件）', kind: 'host', exists: configFiles.length > 0, files: configFiles.length, bytes: configBytes, note: '仅 profiles/*/{package.json,cordis.patch.yml,cordis.yml} 与首页 cordis.patch.yml；排除 .credentials.yaml、launch.env、MemOS 凭据。' },
    { id: 'sessions', title: '宿主任务/会话', kind: 'host', ...directorySummary(join(ctx.dshHome, 'sessions')) },
    { id: 'zy-life', title: '成长数据（Feed/Ideas/Goals/调度）', kind: 'host', ...directorySummary(join(ctx.dshHome, 'zy-life')) },
    { id: 'memory', title: 'MemOS 长期记忆（官方导出）', kind: 'memos', available: health.ok, files: null, bytes: dbInfo?.bytes ?? null, note: health.ok ? '通过 MemOS GET /api/v1/export 生成 JSON 导出；不直接复制数据库文件。' : `MemOS 不可用：${health.error ?? health.code ?? 'unreachable'}` },
    { id: 'attachments', title: '宿主附件', kind: 'not-supported', available: false, note: '第一版备份未包含宿主附件目录；如需请后续单独批准。' },
    { id: 'phone-local', title: '手机本地宠物/加密会话备份', kind: 'phone-only', available: false, note: '手机私有文件，宿主不可读；AES 密钥在手机安全存储，复制 .enc 不等于可恢复。' },
  ];
  let recent = [];
  const root = backupRoot(ctx.dshHome);
  if (existsSync(root)) {
    for (const name of readdirSync(root, { withFileTypes: true })) {
      if (!name.isDirectory() || !BACKUP_ID.test(name.name)) continue;
      try {
        const manifest = JSON.parse(readFileSync(join(root, name.name, 'manifest.json'), 'utf8'));
        recent.push({ id: manifest.id ?? name.name, createdAt: manifest.createdAt ?? null, kinds: manifest.kinds ?? [], totals: manifest.totals ?? { files: 0, bytes: 0 }, status: 'present' });
      } catch {
        recent.push({ id: name.name, createdAt: null, kinds: [], totals: { files: 0, bytes: 0 }, status: 'corrupt-manifest' });
      }
    }
  }
  recent.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  return {
    v: 1, section: 'backup', generatedAt: iso(), status: health.ok ? 'ok' : 'degraded',
    source: '宿主目录 stat + MemOS health/export + zy-host-admin 自建备份清单',
    data: {
      categories,
      supportedKinds: BACKUP_KINDS,
      recentBackups: recent.slice(0, 20),
      memos: { available: health.ok, version: health.ok ? health.data?.version ?? null : null, reason: health.ok ? null : (health.error ?? health.code ?? 'unreachable') },
      notes: [
        '备份仅在主人显式操作时生成到宿主本地；浏览器下载也需主人点击。',
        '恢复先做预检与隔离目录实测；写回正式宿主数据需主人按原生流程另行处理。',
        '不含 .credentials.yaml、launch.env、MemOS config.yaml/.auth.json 等凭据文件。',
      ],
    },
    errors: health.ok ? [] : [{ source: 'memos', message: health.error ?? health.code ?? 'unreachable' }],
  };
}

export async function createBackup(ctx, input) {
  const requested = Array.isArray(input?.kinds) && input.kinds.length > 0 ? input.kinds : ['config', 'sessions', 'zy-life', 'memory'];
  const kinds = [...new Set(requested)];
  for (const kind of kinds) if (!BACKUP_KINDS.includes(kind)) throw new BackupError(400, 'invalid-backup-kind', `不支持的备份类别：${String(kind)}`);

  const entries = [];
  const total = { files: 0, bytes: 0 };
  const push = (kind, rel, data, mode = 0o600) => {
    total.files += 1;
    total.bytes += data.length;
    if (total.files > MAX_FILES) throw new BackupError(413, 'backup-too-large', `备份文件数超过上限 ${MAX_FILES}`);
    if (total.bytes > MAX_BYTES) throw new BackupError(413, 'backup-too-large', `备份体积超过上限 ${MAX_BYTES} 字节`);
    entries.push({ kind, rel, data, mode });
  };

  if (kinds.includes('config')) {
    for (const item of configSources(ctx.dshHome)) {
      push('config', item.rel, readFileSync(item.full));
    }
  }
  for (const kind of ['sessions', 'zy-life']) {
    if (!kinds.includes(kind)) continue;
    const root = join(ctx.dshHome, kind);
    for (const file of walkFiles(root)) push(kind, file.rel, readFileSync(file.full));
  }
  if (kinds.includes('memory')) {
    const exported = await ctx.memos.get('/api/v1/export', { timeoutMs: 15000 });
    if (!exported.ok || !exported.data) {
      throw new BackupError(503, 'memory-unavailable', `MemOS 导出不可用，未生成备份（${exported.error ?? exported.code ?? 'unreachable'}）`);
    }
    push('memory', 'memos-export.json', Buffer.from(JSON.stringify(exported.data)));
  }

  const dshVersion = (() => {
    try {
      const entry = process.argv[1] ?? '';
      const pkg = JSON.parse(readFileSync(resolve(entry, '../../package.json'), 'utf8'));
      return pkg?.name === '@deepseek-ai/dsh' ? pkg.version : null;
    } catch { return null; }
  })();
  const now = Date.now();
  const stamp = new Date(now).toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const id = `bk-${stamp.slice(0, 8)}-${stamp.slice(8, 14)}-${randomBytes(3).toString('hex')}`;
  const root = backupRoot(ctx.dshHome);
  const staging = safeJoin(root, `.tmp-${id}`);
  const finalDir = safeJoin(root, id);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const files = [];
  for (const entry of entries) {
    const target = safeJoin(staging, `files/${entry.kind}/${entry.rel}`);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, entry.data, { mode: entry.mode });
    files.push({ path: `files/${entry.kind}/${entry.rel}`, kind: entry.kind, bytes: entry.data.length, sha256: sha256(entry.data) });
  }
  const manifest = {
    version: 1, id, createdAt: iso(now), kinds,
    host: { platform: process.platform, arch: process.arch, dshVersion, node: process.version },
    excluded: ['.credentials.yaml', 'launch.env', 'memos config.yaml / .auth.json', 'attachments', 'phone-local private data'],
    totals: { files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) },
    files,
  };
  writeFileSync(safeJoin(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  const sums = files.map((file) => `${file.sha256}  ${file.path}`).join('\n') + '\n';
  writeFileSync(safeJoin(staging, 'SHA256SUMS'), sums, { mode: 0o600 });
  renameSync(staging, finalDir);
  return {
    id, createdAt: manifest.createdAt, kinds, totals: manifest.totals,
    excluded: manifest.excluded,
    downloadUrl: `/zy-admin/api/backups/${id}/download`,
  };
}

function loadBackup(dshHome, id) {
  checkId(id);
  const root = backupRoot(dshHome);
  const dir = safeJoin(root, id);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new BackupError(404, 'backup-not-found', '备份不存在或 manifest 损坏');
  }
  if (manifest?.version !== 1 || !Array.isArray(manifest.files)) throw new BackupError(409, 'backup-invalid', '备份 manifest 格式不受支持');
  return { dir, manifest };
}

export async function verifyBackup(ctx, id) {
  const { dir, manifest } = loadBackup(ctx.dshHome, id);
  const failures = [];
  let checked = 0;
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || file.path.includes('..') || file.path.startsWith('/')) {
      failures.push({ path: String(file.path), reason: 'unsafe-path' });
      continue;
    }
    const full = safeJoin(dir, file.path);
    if (!existsSync(full)) { failures.push({ path: file.path, reason: 'missing' }); continue; }
    const data = readFileSync(full);
    checked += 1;
    if (data.length !== file.bytes || sha256(data) !== file.sha256) failures.push({ path: file.path, reason: 'checksum-mismatch' });
  }
  let sumsConsistent = false;
  try {
    const lines = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean);
    const expected = manifest.files.map((file) => `${file.sha256}  ${file.path}`);
    sumsConsistent = lines.length === expected.length && lines.every((line, index) => line === expected[index]);
  } catch {
    sumsConsistent = false;
  }
  if (!sumsConsistent) failures.push({ path: 'SHA256SUMS', reason: 'sums-mismatch' });
  return {
    ok: failures.length === 0,
    id,
    checked,
    declaredFiles: manifest.files.length,
    failures,
    sha256sumsConsistent: sumsConsistent,
  };
}

async function memoryDiff(ctx, manifest, dir) {
  const file = manifest.files.find((entry) => entry.kind === 'memory');
  if (!file) return null;
  let backupBundle = null;
  try { backupBundle = JSON.parse(readFileSync(safeJoin(dir, file.path), 'utf8')); } catch { return { error: '备份内 MemOS 导出无法解析' }; }
  const backupCounts = { traces: backupBundle?.traces?.length ?? 0, policies: backupBundle?.policies?.length ?? 0, worldModels: backupBundle?.worldModels?.length ?? 0, skills: backupBundle?.skills?.length ?? 0 };
  const health = await ctx.memos.get('/api/v1/health', { timeoutMs: 3000 });
  let liveCounts = null;
  if (health.ok) {
    const overview = await ctx.memos.get('/api/v1/overview', { timeoutMs: 3000 });
    if (overview.ok) liveCounts = { traces: overview.data?.traces ?? null, policies: overview.data?.policies?.total ?? null, worldModels: overview.data?.worldModels ?? null, skills: overview.data?.skills?.total ?? null };
  }
  return { backupCounts, liveCounts, liveAvailable: health.ok, note: '仅比较计数；记忆恢复走 MemOS 原生导入流程，不在本后台写入。' };
}

export async function preflightRestore(ctx, id) {
  const verification = await verifyBackup(ctx, id);
  if (!verification.ok) return { ok: false, id, stage: 'verify', verification, differences: null, safeToRestore: false };
  const { dir, manifest } = loadBackup(ctx.dshHome, id);
  const sources = new Map(configSources(ctx.dshHome).map((item) => [item.source, item.full]));
  const differences = { added: 0, changed: 0, unchanged: 0, samples: [] };
  for (const file of manifest.files) {
    if (file.kind === 'memory') continue;
    const inner = file.path.replace(`files/${file.kind}/`, '');
    let target;
    if (file.kind === 'config') target = sources.get(inner) ?? resolve(ctx.dshHome, inner);
    else target = resolve(ctx.dshHome, file.kind, inner);
    let status = 'added';
    if (existsSync(target)) {
      const current = readFileSync(target);
      status = sha256(current) === file.sha256 ? 'unchanged' : 'changed';
    }
    differences[status] += 1;
    if (status !== 'unchanged' && differences.samples.length < 12) differences.samples.push({ file: inner, kind: file.kind, status });
  }
  const memory = await memoryDiff(ctx, manifest, dir);
  return {
    ok: true, id, stage: 'preflight', verification, safeToRestore: true,
    target: { mode: 'compare-live-only', liveWrite: false, note: '预检只读比较当前宿主数据；实际写回需主人按原生流程确认。' },
    differences, memory,
  };
}

export async function restoreIsolated(ctx, id) {
  const verification = await verifyBackup(ctx, id);
  if (!verification.ok) return { ok: false, id, stage: 'verify', verification };
  const { dir, manifest } = loadBackup(ctx.dshHome, id);
  const suffix = randomBytes(4).toString('hex');
  const targetRoot = safeJoin(join(adminRoot(ctx.dshHome), 'restore'), `${id}-${suffix}`);
  mkdirSync(targetRoot, { recursive: true, mode: 0o700 });
  let restored = 0;
  const mismatches = [];
  for (const file of manifest.files) {
    const data = readFileSync(safeJoin(dir, file.path));
    const target = safeJoin(targetRoot, file.path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, data, { mode: 0o600 });
    if (sha256(readFileSync(target)) !== file.sha256) mismatches.push(file.path);
    restored += 1;
  }
  writeFileSync(safeJoin(targetRoot, 'manifest.json'), readFileSync(safeJoin(dir, 'manifest.json')), { mode: 0o600 });
  writeFileSync(safeJoin(targetRoot, 'SHA256SUMS'), readFileSync(safeJoin(dir, 'SHA256SUMS')), { mode: 0o600 });
  chmodSync(targetRoot, 0o700);
  return {
    ok: mismatches.length === 0,
    id, stage: 'restore-isolated',
    restoreDir: targetRoot,
    restoredFiles: restored,
    verifiedFiles: restored - mismatches.length,
    mismatches,
    note: '已写入隔离目录并逐文件校验；未改动任何正式宿主数据，MemOS 导出文件仅存放未导入。',
  };
}

export function backupArchive(ctx, id) {
  const { dir, manifest } = loadBackup(ctx.dshHome, id);
  const entries = [
    { name: `zy-backup-${id}/manifest.json`, data: readFileSync(join(dir, 'manifest.json')), mode: 0o600 },
    { name: `zy-backup-${id}/SHA256SUMS`, data: readFileSync(join(dir, 'SHA256SUMS')), mode: 0o600 },
  ];
  for (const file of manifest.files) {
    entries.push({ name: `zy-backup-${id}/${file.path}`, data: readFileSync(safeJoin(dir, file.path)), mode: 0o600 });
  }
  return { filename: `zy-backup-${id}.tar.gz`, data: tarGz(entries), manifest };
}
