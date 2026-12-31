import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, lstat, statfs, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';
import { iso } from './util.js';
import { createStreamRedactor, REDACTION_RULES } from './redact.js';
import { tarHeader, tarPadding } from './tar.js';
import { resolveMemosSubject, subjectQuery, traceOwned } from './subject.js';

export const BACKUP_KINDS = ['config', 'sessions', 'zy-life', 'memory'];
const BACKUP_ID = /^bk-\d{8}-\d{6}-[a-f0-9]{6}$/;
const MAX_FILES = 5000;
const MAX_BYTES = 256 * 1024 * 1024;
const DEFAULT_MIN_FREE_MEMORY = 200 * 1024 * 1024;
const DEFAULT_MIN_FREE_DISK = 64 * 1024 * 1024;
const TRACE_PAGE = 100;

export class BackupError extends Error {
  constructor(status, code, message, definite = true) {
    super(message);
    this.status = status;
    this.code = code;
    this.definite = definite;
  }
}

function adminRoot(dshHome) { return join(dshHome, 'zy-host-admin'); }
export function backupRoot(dshHome) { return join(adminRoot(dshHome), 'backups'); }
export function restoreRoot(dshHome) { return join(adminRoot(dshHome), 'restore'); }
export function auditPath(dshHome) { return join(adminRoot(dshHome), 'audit.jsonl'); }

export function appendAudit(dshHome, record) {
  try {
    mkdirSyncSafe(adminRoot(dshHome));
    writeFileSync(auditPath(dshHome), `${JSON.stringify({ at: iso(), actor: 'owner', ...record })}\n`, { flag: 'a', mode: 0o600 });
  } catch { /* audit must not break the action result */ }
}
function mkdirSyncSafe(dir) {
  try { if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* best effort */ }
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

function abortError() { return new BackupError(499, 'aborted', '备份操作已取消', true); }
function throwIfAborted(signal) { if (signal?.aborted) throw abortError(); }
function yieldToEventLoop() { return new Promise((resolveTick) => setImmediate(resolveTick)); }

async function walkFiles(root) {
  const out = [];
  if (!existsSync(root)) return out;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const name of entries) {
      const full = join(dir, name.name);
      const rel = relative(root, full).split(sep).join('/');
      if (name.isSymbolicLink()) continue;
      if (name.isDirectory()) {
        if (name.name === '.dsh-go-lifecycle') continue; // ephemeral cross-process lock bookkeeping
        stack.push(full);
      }
      else if (name.isFile()) {
        if (name.name.endsWith('.lock')) continue; // session/runtime lock files are not restorable data
        try {
          const info = await stat(full);
          out.push({ rel, full, size: info.size, mtimeMs: info.mtimeMs });
        } catch { /* disappeared during snapshot */ }
      }
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

async function directorySummary(dir) {
  const files = await walkFiles(dir);
  let bytes = 0;
  for (const file of files) bytes += file.size;
  return { exists: existsSync(dir), files: files.length, bytes };
}

async function configSources(dshHome) {
  const sources = [];
  const profilesDir = join(dshHome, 'profiles');
  if (existsSync(profilesDir)) {
    let entries = [];
    try { entries = await readdir(profilesDir, { withFileTypes: true }); } catch { entries = []; }
    for (const name of entries) {
      if (!name.isDirectory()) continue;
      for (const file of ['package.json', 'cordis.patch.yml', 'cordis.yml']) {
        const full = join(profilesDir, name.name, file);
        try {
          const info = await stat(full);
          if (info.isFile()) sources.push({ source: `profiles/${name.name}/${file}`, full, rel: `profiles/${name.name}/${file}`, size: info.size });
        } catch { /* optional file */ }
      }
    }
  }
  const homePatch = join(dshHome, 'cordis.patch.yml');
  try {
    const info = await stat(homePatch);
    if (info.isFile()) sources.push({ source: 'cordis.patch.yml', full: homePatch, rel: 'cordis.patch.yml', size: info.size });
  } catch { /* optional */ }
  // The owner-only main Chat pointer and persona revisions are configuration,
  // not a new memory database. Preserve exact bytes so archived SHA-based
  // version names and stable host identity survive a restore. Only allowlist
  // regular files; never follow symlinks or include credentials/other state.
  const identityPaths=['dsh-go/owner-main-chat.json','zy-owner-policy.json','zy-persona-profile/profile.json'];
  try{
    const versions=join(dshHome,'zy-persona-profile','versions'),rootStat=await lstat(versions),profileDirStat=await lstat(join(dshHome,'zy-persona-profile'));
    if(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&profileDirStat.isDirectory()&&!profileDirStat.isSymbolicLink()){
      for(const name of await readdir(versions,{withFileTypes:true}))if(name.isFile()&&/^\d+-[a-f0-9]{64}\.json$/.test(name.name))identityPaths.push(`zy-persona-profile/versions/${name.name}`);
    }
  }catch(e){if(e?.code!=='ENOENT')throw e;}
  for(const rel of identityPaths){
    const full=safeJoin(dshHome,rel);
    try{
      const info=await lstat(full),parent=await lstat(dirname(full));
      if(info.isFile()&&!info.isSymbolicLink()&&parent.isDirectory()&&!parent.isSymbolicLink())sources.push({source:rel,rel,full,size:info.size,mtimeMs:info.mtimeMs,identity:true});
    }catch(e){if(e?.code!=='ENOENT')throw e;}
  }
  return sources;
}

async function hashFile(fullPath, signal) {
  const hash = createHash('sha256');
  let size = 0;
  const stream = createReadStream(fullPath);
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal);
      size += chunk.length;
      hash.update(chunk);
    }
  } catch (error) {
    stream.destroy();
    throw error;
  }
  return { size, sha256: hash.digest('hex') };
}

async function copyRedacted(srcFull, destFull, { mode = 0o600, signal, maxBytes } = {}) {
  const before = await stat(srcFull);
  await mkdir(dirname(destFull), { recursive: true, mode: 0o700 });
  const redactor = createStreamRedactor();
  const writer = createWriteStream(destFull, { mode });
  const hash = createHash('sha256');
  let bytes = 0;
  const write = async (buffer) => {
    if (!buffer || buffer.length === 0) return;
    bytes += buffer.length;
    if (maxBytes !== undefined && bytes > maxBytes) throw new BackupError(413, 'backup-too-large', '备份内容超过大小上限', true);
    hash.update(buffer);
    if (!writer.write(buffer)) await once(writer, 'drain');
  };
  const source = createReadStream(srcFull);
  try {
    for await (const chunk of source) {
      throwIfAborted(signal);
      await write(redactor.push(chunk));
      await yieldToEventLoop();
    }
    await write(redactor.end());
    writer.end();
    await once(writer, 'finish');
  } catch (error) {
    source.destroy();
    writer.destroy();
    await rm(destFull, { force: true }).catch(() => {});
    throw error;
  }
  const after = await stat(srcFull);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    await rm(destFull, { force: true }).catch(() => {});
    throw new BackupError(409, 'snapshot-changed', '文件在备份期间发生变化，已中止本次备份', true);
  }
  const scan = redactor.scan();
  return { bytes, sha256: hash.digest('hex'), sourceBytes: before.size, scan, redacted: scan === 'text' };
}

async function copyVerified(srcFull, destFull, expectedBytes, expectedSha, signal) {
  await mkdir(dirname(destFull), { recursive: true, mode: 0o700 });
  const hash = createHash('sha256');
  let bytes = 0;
  const writer = createWriteStream(destFull, { mode: 0o600 });
  const source = createReadStream(srcFull);
  try {
    for await (const chunk of source) {
      throwIfAborted(signal);
      bytes += chunk.length;
      hash.update(chunk);
      if (!writer.write(chunk)) await once(writer, 'drain');
      await yieldToEventLoop();
    }
    writer.end();
    await once(writer, 'finish');
  } catch (error) {
    source.destroy();
    writer.destroy();
    await rm(destFull, { force: true }).catch(() => {});
    throw error;
  }
  if (bytes !== expectedBytes || hash.digest('hex') !== expectedSha) {
    await rm(destFull, { force: true }).catch(() => {});
    throw new BackupError(409, 'checksum-mismatch', '恢复文件校验失败', false);
  }
  return { bytes };
}

function validatedForgetWitnesses(values,subject){
  if(!Array.isArray(values)||values.length>100000)throw new BackupError(503,'memory-forget-unavailable','遗忘记录无法确认，拒绝不完整备份/恢复。',true);
  return values.map(w=>{
    if(!w||w.owner_agent_kind!==subject.agentKind||w.owner_profile_id!==subject.profileId||
       !/^[a-f0-9]{64}$/.test(w.digest??'')||typeof w.target_id!=='string'||!w.target_id||w.target_id.length>160||
       typeof w.source_id!=='string'||!w.source_id||w.source_id.length>160||
       !Number.isSafeInteger(w.span_length)||w.span_length<1||w.span_length>200000||
       !Number.isSafeInteger(w.created_at)||w.created_at<1||!Number.isSafeInteger(w.relearned_at)||w.relearned_at<0)
      throw new BackupError(409,'memory-forget-invalid','遗忘记录来源或结构不匹配，拒绝备份/恢复。',true);
    return {owner_agent_kind:w.owner_agent_kind,owner_profile_id:w.owner_profile_id,target_id:w.target_id,source_id:w.source_id,
      digest:w.digest,span_length:w.span_length,created_at:w.created_at,relearned_at:w.relearned_at};
  });
}
function mergeForgetWitnesses(...groups){
  const byKey=new Map();
  for(const w of groups.flat()){
    const key=JSON.stringify([w.owner_agent_kind,w.owner_profile_id,w.target_id,w.source_id,w.digest]);
    const old=byKey.get(key);
    byKey.set(key,old?{...old,created_at:Math.min(old.created_at,w.created_at),relearned_at:Math.max(old.relearned_at,w.relearned_at)}:w);
  }
  return [...byKey.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([,w])=>w);
}
async function currentForgetWitnesses(ctx,subject){
  const result=await ctx.memos.get('/api/v1/owner-memory/forgotten',{timeoutMs:10000});
  if(result.status===401||result.status===403)throw new BackupError(503,'memory-auth-required','需要主人授权以读取遗忘记录，拒绝备份/恢复。',true);
  if(!result.ok)throw new BackupError(503,'memory-forget-unavailable','无法读取当前主人遗忘记录，拒绝不完整备份/恢复。',true);
  return mergeForgetWitnesses(validatedForgetWitnesses(result.data?.tombstones,subject));
}
// Copy a verified original export to a new restore-import file without loading
// the trace array into memory. The authenticated current tombstones union is
// placed before traces; native import applies witnesses before any trace.
async function writeForgetMergedRestore(ctx,source,dest,signal){
  const subject=await resolveMemosSubject(ctx.memos,3000);
  if(!subject.ok)throw new BackupError(503,'memory-forget-unavailable','无法确认当前记忆主人，拒绝恢复。',true);
  const current=await currentForgetWitnesses(ctx,subject);
  const marker=Buffer.from(',"traces":[');
  let prefix=Buffer.alloc(0),opened=false,total=0;
  const writer=createWriteStream(dest,{mode:0o600,flags:'wx'});
  const write=async chunk=>{if(chunk.length&&!writer.write(chunk))await once(writer,'drain');};
  try{
    for await(const chunk of createReadStream(source)){
      throwIfAborted(signal);
      if(opened){await write(chunk);continue;}
      prefix=Buffer.concat([prefix,chunk]);
      const at=prefix.indexOf(marker);
      if(at<0){if(prefix.length>32*1024*1024)throw new BackupError(409,'memory-header-invalid','备份记忆头过大或格式无效。',true);continue;}
      const header=JSON.parse(prefix.subarray(0,at).toString('utf8')+'}');
      if(header.scope?.agentKind!==subject.agentKind||header.scope?.profileId!==subject.profileId)
        throw new BackupError(409,'memory-forget-invalid','备份与当前记忆主人不同，拒绝恢复。',true);
      const merged=mergeForgetWitnesses(validatedForgetWitnesses(header.ownerForgetTombstones??[],subject),current);
      total=merged.length;
      header.ownerForgetTombstones=merged;
      await write(Buffer.from(JSON.stringify(header).slice(0,-1)));
      await write(marker);
      await write(prefix.subarray(at+marker.length));
      opened=true;prefix=Buffer.alloc(0);
    }
    if(!opened)throw new BackupError(409,'memory-header-invalid','备份记忆导出不完整。',true);
    const finished=once(writer,'finish');writer.end();await finished;
    const latest=await currentForgetWitnesses(ctx,subject);
    if(JSON.stringify(latest)!==JSON.stringify(current))throw new BackupError(409,'memory-forget-changed','遗忘记录恢复期间变化，请重新恢复。',true);
    return {count:total,...await hashFile(dest,signal)};
  }catch(e){writer.destroy();await rm(dest,{force:true}).catch(()=>{});throw e;}
}

async function writeScopedMemoryExport(ctx, subject, rawPath, signal) {
  await mkdir(dirname(rawPath), { recursive: true, mode: 0o700 });
  const writer = createWriteStream(rawPath, { mode: 0o600 });
  const write = async (text) => {
    if (!text) return;
    if (!writer.write(Buffer.from(text, 'utf8'))) await once(writer, 'drain');
  };
  try {
    const forgotten=await currentForgetWitnesses(ctx,subject);
    await write(`{"version":1,"kind":"zy-subject-memory-export","exportedAt":${Date.now()},"scope":${JSON.stringify({ agentKind: subject.agentKind, profileId: subject.profileId })},"ownerForgetTombstones":${JSON.stringify(forgotten)},"traces":[`);
    let offset = 0;
    let total = 0;
    let first = true;
    for (;;) {
      throwIfAborted(signal);
      const query = subjectQuery(subject, { limit: String(TRACE_PAGE), offset: String(offset), includeTotal: 'false' });
      const page = await ctx.memos.get(`/api/v1/traces?${query}`, { timeoutMs: 10000 });
      if (page.status === 401 || page.status === 403) throw new BackupError(503, 'memory-auth-required', 'MemOS 需要认证，无法导出宿主侧记忆', true);
      if (!page.ok || !Array.isArray(page.data?.traces)) throw new BackupError(503, 'memory-unavailable', `MemOS 导出失败：${page.error ?? page.code ?? 'unreachable'}`, true);
      const own = page.data.traces.filter((trace) => traceOwned(trace, subject));
      for (const trace of own) {
        if (!first) await write(',\n');
        first = false;
        await write(JSON.stringify(trace));
        total += 1;
        if (writer.writableLength > 1024 * 1024) await once(writer, 'drain');
      }
      await yieldToEventLoop();
      const next = Number.isInteger(page.data.nextOffset) ? page.data.nextOffset : (own.length === TRACE_PAGE ? offset + TRACE_PAGE : null);
      if (next === null || next === undefined) break;
      if (next <= offset) throw new BackupError(502, 'memory-export-loop', 'MemOS 分页游标未前进', true);
      offset = next;
    }
    if(JSON.stringify(forgotten)!==JSON.stringify(await currentForgetWitnesses(ctx,subject)))
      throw new BackupError(409,'memory-forget-changed','遗忘记录备份期间变化，请重新备份。',true);
    await write(`\n],"count":${total}}\n`);
    writer.end();
    await once(writer, 'finish');
    return { traces: total };
  } catch (error) {
    writer.destroy();
    await rm(rawPath, { force: true }).catch(() => {});
    throw error;
  }
}

export function backupSummary(ctx) {
  return (async () => {
    const subject = await resolveMemosSubject(ctx.memos, 2500);
    let dbInfo = null;
    if (subject.ok) {
      const dbPath = subject.health?.paths?.db;
      if (typeof dbPath === 'string' && existsSync(dbPath)) {
        try { dbInfo = { bytes: (await stat(dbPath)).size, file: dbPath }; } catch { dbInfo = null; }
      }
    }
    const configFiles = await configSources(ctx.dshHome);
    const configBytes = configFiles.reduce((sum, item) => sum + item.size, 0);
    let memosState;
    if (subject.ok) {
      const probe = await ctx.memos.get('/api/v1/overview', { timeoutMs: 2500 });
      if (probe.ok) memosState = { available: true, version: subject.health?.version ?? null, reason: null };
      else memosState = {
        available: false, version: subject.health?.version ?? null,
        reason: probe.status === 401 || probe.status === 403 ? 'MemOS 已启用认证，宿主侧无会话' : (probe.error ?? probe.code ?? 'MemOS 概览不可用'),
      };
    } else {
      memosState = {
        available: false, version: null,
        reason: subject.kind === 'auth-required' ? 'MemOS 已启用认证，宿主侧无会话' : (subject.error ?? 'MemOS 不可达'),
      };
    }
    const categories = [
      { id: 'config', title: '宿主配置（脱敏白名单）', kind: 'host', exists: configFiles.length > 0, files: configFiles.length, bytes: configBytes, note: 'profiles配置与首页配置、主人主Chat指针、人格当前/明确归档版本与主人规则；身份档案精确校验，若发现需脱敏敏感值则拒绝不一致备份。排除凭据；恢复聊天历史须同时选择会话。' },
      { id: 'sessions', title: '宿主任务/会话（尽力脱敏）', kind: 'host', ...(await directorySummary(join(ctx.dshHome, 'sessions'))), note: '文本会话内容按密钥模式尽力脱敏后写入；二进制文件原样保留并标记 opaque-binary（未扫描，不保证脱敏）。' },
      { id: 'zy-life', title: '成长数据（脱敏）', kind: 'host', ...(await directorySummary(join(ctx.dshHome, 'zy-life'))), note: '仅当前宿主数据，不含其他主体记忆。' },
      { id: 'memory', title: 'MemOS 当前主体记忆（原生分页导出）', kind: 'memos', available: memosState.available, files: null, bytes: dbInfo?.bytes ?? null, scope: subject.ok ? { agentKind: subject.agentKind, profileId: subject.profileId } : null, note: memosState.available ? '按当前可信主体分页导出轨迹（不导出全宿主其他主体）；写入备份前按文本模式尽力脱敏。' : `不可用：${memosState.reason}` },
      { id: 'attachments', title: '宿主附件', kind: 'not-supported', available: false, note: '第一版备份未包含宿主附件目录。' },
      { id: 'phone-local', title: '手机本地宠物/加密会话备份', kind: 'phone-only', available: false, note: '手机私有文件，宿主不可读；AES 密钥在手机安全存储，复制 .enc 不等于可恢复。' },
    ];
    let recent = [];
    const root = backupRoot(ctx.dshHome);
    try {
      for (const name of await readdir(root, { withFileTypes: true })) {
        if (!name.isDirectory() || !BACKUP_ID.test(name.name)) continue;
        try {
          const manifest = JSON.parse(await readFile(join(root, name.name, 'manifest.json'), 'utf8'));
          recent.push({ id: manifest.id ?? name.name, createdAt: manifest.createdAt ?? null, kinds: manifest.kinds ?? [], scope: manifest.scope ?? null, totals: manifest.totals ?? { files: 0, bytes: 0 }, status: 'present' });
        } catch {
          recent.push({ id: name.name, createdAt: null, kinds: [], scope: null, totals: { files: 0, bytes: 0 }, status: 'corrupt-manifest' });
        }
      }
    } catch { /* no backups yet */ }
    recent.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
    return {
      v: 1, section: 'backup', generatedAt: iso(), status: memosState.available ? 'ok' : 'degraded',
      source: '宿主目录流式统计 + MemOS 主体导出（宿主侧） + zy-host-admin 备份清单',
      data: {
        categories,
        supportedKinds: BACKUP_KINDS,
        recentBackups: recent.slice(0, 20),
        memos: memosState,
        notes: [
          '备份仅在主人显式操作时在宿主侧流式生成，不整包载入内存；浏览器下载也需主人点击。',
          '文本文件（配置/会话/成长/记忆导出）按已知密钥模式尽力脱敏；二进制文件原样复制并标记 opaque-binary（未扫描，不构成无秘密证明）；不支持完整敏感凭据备份。',
          '恢复隔离目录实测只写入 zy-host-admin/restore 下的隔离目录，不回写正式宿主数据；记忆恢复需用原生导入在隔离实例执行。',
          '不含 .credentials.yaml、launch.env、MemOS config.yaml/.auth.json 等凭据文件；不包含 attachments、手机 AES 备份。',
        ],
      },
      errors: memosState.available ? [] : [{ source: 'memos', message: memosState.reason }],
    };
  })();
}

export async function createBackup(ctx, input = {}) {
  const kinds = [...new Set(Array.isArray(input.kinds) && input.kinds.length > 0 ? input.kinds : ['config', 'sessions', 'zy-life', 'memory'])];
  for (const kind of kinds) if (!BACKUP_KINDS.includes(kind)) throw new BackupError(400, 'invalid-backup-kind', `不支持的备份类别：${String(kind)}`);
  const signal = input.signal;
  throwIfAborted(signal);

  let id = input.id;
  if (id !== undefined) checkId(id);
  else {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    id = `bk-${stamp.slice(0, 8)}-${stamp.slice(8, 14)}-${randomBytes(3).toString('hex')}`;
  }

  // 1. Resolve subject before planning if memory export is requested (auth/scope is a precondition).
  let subject = null;
  if (kinds.includes('memory')) {
    subject = await resolveMemosSubject(ctx.memos);
    if (!subject.ok) {
      const code = subject.kind === 'auth-required' ? 'memory-auth-required' : subject.kind === 'subject-unknown' ? 'memory-subject-unknown' : 'memory-unavailable';
      throw new BackupError(subject.kind === 'subject-unknown' ? 409 : 503, code, `无法导出记忆：${subject.error}`, true);
    }
  }

  // 2. Snapshot host file metadata and enforce limits BEFORE writing anything.
  const hostFiles = [];
  if (kinds.includes('config')) {
    for (const source of await configSources(ctx.dshHome)) hostFiles.push({ kind: 'config', rel: source.rel, full: source.full, size: source.size, identity:source.identity===true, mtimeMs:source.mtimeMs });
  }
  for (const kind of ['sessions', 'zy-life']) {
    if (!kinds.includes(kind)) continue;
    for (const file of await walkFiles(join(ctx.dshHome, kind))) hostFiles.push({ kind, rel: file.rel, full: file.full, size: file.size });
  }
  const hostBytes = hostFiles.reduce((sum, file) => sum + file.size, 0);
  if (hostFiles.length > MAX_FILES) throw new BackupError(413, 'backup-too-large', `备份文件数超过上限 ${MAX_FILES}`, true);
  if (hostBytes > MAX_BYTES) throw new BackupError(413, 'backup-too-large', `备份体积超过上限 ${MAX_BYTES} 字节`, true);

  // 3. Availability gates: free memory (not total) and disk space.
  const minMemory = ctx.config?.backupMinFreeMemoryBytes ?? DEFAULT_MIN_FREE_MEMORY;
  const availableMemory = input.availableMemoryBytes ?? os.freemem();
  if (!(availableMemory >= minMemory)) {
    throw new BackupError(503, 'insufficient-memory', `可用内存低于 ${Math.round(minMemory / 1024 / 1024)}MiB，已暂缓备份`, true);
  }
  let freeDisk = input.freeDiskBytes;
  if (freeDisk === undefined) {
    try {
      const st = await statfs(ctx.dshHome, { bigint: true });
      freeDisk = Number(st.bavail) * Number(st.bsize);
    } catch { freeDisk = null; }
  }
  const minDisk = ctx.config?.backupMinFreeDiskBytes ?? DEFAULT_MIN_FREE_DISK;
  const needDisk = hostBytes + (kinds.includes('memory') ? 16 * 1024 * 1024 : 0) + minDisk;
  if (freeDisk !== null && Number.isFinite(freeDisk) && freeDisk < needDisk) {
    throw new BackupError(507, 'insufficient-disk', '剩余磁盘空间不足，已拒绝备份', true);
  }

  const root = backupRoot(ctx.dshHome);
  const staging = safeJoin(root, `.tmp-${id}`);
  const finalDir = safeJoin(root, id);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (existsSync(finalDir)) throw new BackupError(409, 'backup-exists', '备份已存在', true);
  await rm(staging, { recursive: true, force: true });

  const files = [];
  const total = { files: 0, bytes: 0 };
  const track = (entry) => {
    total.files += 1;
    total.bytes += entry.bytes;
    if (total.files > MAX_FILES) throw new BackupError(413, 'backup-too-large', `备份文件数超过上限 ${MAX_FILES}`, true);
    if (total.bytes > MAX_BYTES) throw new BackupError(413, 'backup-too-large', `备份体积超过上限 ${MAX_BYTES} 字节`, true);
    files.push(entry);
  };

  try {
    await mkdir(staging, { recursive: true, mode: 0o700 });

    for (const file of hostFiles) {
      throwIfAborted(signal);
      const destRel = `files/${file.kind}/${file.rel}`;
      const dest = safeJoin(staging, destRel);
      const result = await copyRedacted(file.full, dest, { mode: 0o600, signal, maxBytes: MAX_BYTES - total.bytes });
      if(file.identity){
        const original=await hashFile(file.full,signal);
        // Identity snapshots must be both private and restorable. Never
        // silently alter a persona/archive or export a detected raw secret.
        if(original.sha256!==result.sha256||original.size!==result.bytes)throw new BackupError(409,'identity-redaction-conflict','人格或主聊天配置含需脱敏值，不能生成不可恢复的身份备份；请主人检查。',true);
        const archive=/^zy-persona-profile\/versions\/\d+-([a-f0-9]{64})\.json$/.exec(file.rel);if(archive&&archive[1]!==original.sha256)throw new BackupError(409,'identity-archive-mismatch','人格历史版本校验失败，未生成备份。',true);
      }
      track({ path: destRel, kind: file.kind, bytes: result.bytes, sha256: result.sha256, sourceBytes: result.sourceBytes, scan: result.scan, redacted: file.identity?false:result.redacted,...(file.identity?{ownerIdentity:true}: {}) });
    }

    if(kinds.includes('config')){
      const before=hostFiles.filter(f=>f.identity).map(f=>`${f.rel}:${f.size}:${f.mtimeMs}`).sort();
      const after=(await configSources(ctx.dshHome)).filter(f=>f.identity).map(f=>`${f.rel}:${f.size}:${f.mtimeMs}`).sort();
      if(JSON.stringify(before)!==JSON.stringify(after))throw new BackupError(409,'identity-snapshot-changed','主人资料或主聊天绑定在备份期间改变，请重新备份。',true);
    }
    if (kinds.includes('memory')) {
      throwIfAborted(signal);
      const rawPath = safeJoin(staging, '.raw-memory-export.json');
      const exported = await writeScopedMemoryExport(ctx, subject, rawPath, signal);
      const destRel = 'files/memory/memos-export.json';
      const result = await copyRedacted(rawPath, safeJoin(staging, destRel), { mode: 0o600, signal, maxBytes: MAX_BYTES - total.bytes });
      await rm(rawPath, { force: true });
      track({ path: destRel, kind: 'memory', bytes: result.bytes, sha256: result.sha256, sourceBytes: result.sourceBytes, scan: result.scan, redacted: result.redacted, traces: exported.traces });
    }

    const dshVersion = (() => {
      try {
        const entry = process.argv[1] ?? '';
        const pkg = JSON.parse(readFileSync(resolve(entry, '../../package.json'), 'utf8'));
        return pkg?.name === '@deepseek-ai/dsh' ? pkg.version : null;
      } catch { return null; }
    })();
    const now = Date.now();
    const manifest = {
      version: 1, id, createdAt: iso(now), kinds,
      scope: subject ? { agentKind: subject.agentKind, profileId: subject.profileId } : null,
      host: { platform: process.platform, arch: process.arch, dshVersion, node: process.version },
      excluded: ['.credentials.yaml', 'launch.env', 'memos config.yaml / .auth.json', 'attachments', 'phone-local private data', 'other MemOS owner namespaces', 'runtime .lock files and .dsh-go-lifecycle bookkeeping'],
      redaction: {
        mode: 'best-effort-text',
        bestEffort: true,
        textScanned: files.filter((file) => file.scan === 'text').length,
        opaqueBinaryUnscanned: files.filter((file) => file.scan === 'opaque-binary').length,
        rules: REDACTION_RULES,
        note: '仅标记 scan=text 的文件按已知模式尽力脱敏；scan=opaque-binary 的文件原样复制、未扫描，不构成无秘密证明；完整敏感凭据备份不支持。',
      },
      totals: { files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) },
      files,
    };
    await writeFile(safeJoin(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    const sums = files.map((file) => `${file.sha256}  ${file.path}`).join('\n') + '\n';
    await writeFile(safeJoin(staging, 'SHA256SUMS'), sums, { mode: 0o600 });
    throwIfAborted(signal);
    await rename(staging, finalDir);
    return {
      id, createdAt: manifest.createdAt, kinds, totals: manifest.totals, excluded: manifest.excluded,
      scope: manifest.scope, redaction: manifest.redaction, files: files.length,
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    if (error instanceof BackupError) throw error;
    if (signal?.aborted) throw abortError();
    throw new BackupError(500, 'backup-failed', `备份失败：${error?.message ?? 'unknown'}`, false);
  }
}

async function loadBackup(dshHome, id) {
  checkId(id);
  const dir = safeJoin(backupRoot(dshHome), id);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new BackupError(404, 'backup-not-found', '备份不存在或 manifest 损坏');
  }
  if (manifest?.version !== 1 || !Array.isArray(manifest.files)) throw new BackupError(409, 'backup-invalid', '备份 manifest 格式不受支持');
  return { dir, manifest };
}

/** Safe manifest summary for idempotency results; null when missing or corrupt. */
export async function readBackupSummary(dshHome, id) {
  if (typeof id !== 'string' || !BACKUP_ID.test(id)) return null;
  try {
    const manifest = JSON.parse(await readFile(safeJoin(backupRoot(dshHome), id) + '/manifest.json', 'utf8'));
    if (manifest?.version !== 1 || !Array.isArray(manifest.files)) return null;
    return {
      id: manifest.id ?? id, createdAt: manifest.createdAt ?? null, kinds: manifest.kinds ?? [],
      totals: manifest.totals ?? { files: 0, bytes: 0 }, excluded: manifest.excluded ?? [],
      scope: manifest.scope ?? null, redaction: manifest.redaction ?? null, files: manifest.files.length,
    };
  } catch { return null; }
}

export async function verifyBackup(ctx, id, { signal } = {}) {
  const { dir, manifest } = await loadBackup(ctx.dshHome, id);
  const failures = [];
  let checked = 0;
  for (const file of manifest.files) {
    throwIfAborted(signal);
    if (typeof file.path !== 'string' || file.path.includes('..') || file.path.startsWith('/')) {
      failures.push({ path: String(file.path), reason: 'unsafe-path' });
      continue;
    }
    const full = safeJoin(dir, file.path);
    try {
      const info = await stat(full);
      if (!info.isFile() || info.size !== file.bytes) { failures.push({ path: file.path, reason: info.isFile() ? 'checksum-mismatch' : 'missing' }); continue; }
      const digest = await hashFile(full, signal);
      checked += 1;
      if (digest.size !== file.bytes || digest.sha256 !== file.sha256) failures.push({ path: file.path, reason: 'checksum-mismatch' });
    } catch {
      failures.push({ path: file.path, reason: 'missing' });
    }
  }
  let sumsConsistent = false;
  try {
    const lines = (await readFile(join(dir, 'SHA256SUMS'), 'utf8')).split('\n').filter(Boolean);
    const expected = manifest.files.map((file) => `${file.sha256}  ${file.path}`);
    sumsConsistent = lines.length === expected.length && lines.every((line, index) => line === expected[index]);
  } catch { sumsConsistent = false; }
  if (!sumsConsistent) failures.push({ path: 'SHA256SUMS', reason: 'sums-mismatch' });
  return { ok: failures.length === 0, id, checked, declaredFiles: manifest.files.length, failures, sha256sumsConsistent: sumsConsistent };
}

async function memoryDiff(ctx, manifest, dir) {
  const file = manifest.files.find((entry) => entry.kind === 'memory');
  if (!file) return null;
  let backupBundle = null;
  try { backupBundle = JSON.parse(await readFile(safeJoin(dir, file.path), 'utf8')); } catch { return { error: '备份内 MemOS 导出无法解析' }; }
  const backupCounts = { traces: Array.isArray(backupBundle?.traces) ? backupBundle.traces.length : 0, scope: backupBundle?.scope ?? null };
  const subject = await resolveMemosSubject(ctx.memos, 3000);
  let liveCounts = null;
  let liveAvailable = false;
  let reason = null;
  if (subject.ok) {
    const query = subjectQuery(subject, { limit: '1', offset: '0', includeTotal: 'true' });
    const page = await ctx.memos.get(`/api/v1/traces?${query}`, { timeoutMs: 4000 });
    if (page.ok) { liveAvailable = true; liveCounts = { traces: page.data?.total ?? null, scope: { agentKind: subject.agentKind, profileId: subject.profileId } }; }
    else reason = page.error ?? page.code ?? 'MemOS 读取失败';
  } else reason = subject.error;
  return { backupCounts, liveCounts, liveAvailable, reason, note: '仅比较当前主体计数；记忆恢复走 MemOS 原生导入流程，不在本后台直接写入正式实例。' };
}

export async function preflightRestore(ctx, id) {
  const verification = await verifyBackup(ctx, id);
  if (!verification.ok) return { ok: false, id, stage: 'verify', verification, differences: null, safeToRestore: false };
  const { dir, manifest } = await loadBackup(ctx.dshHome, id);
  const differences = { added: 0, changed: 0, unchanged: 0, samples: [] };
  for (const file of manifest.files) {
    if (file.kind === 'memory') continue;
    const inner = file.path.replace(`files/${file.kind}/`, '');
    let target;
    if (file.kind === 'config') target = safeJoin(ctx.dshHome, inner);
    else target = safeJoin(join(ctx.dshHome, file.kind), inner);
    let status = 'added';
    if (existsSync(target)) {
      try {
        const live = await hashFile(target);
        status = live.sha256 === file.sha256 ? 'unchanged' : 'changed';
      } catch { status = 'changed'; }
    }
    differences[status] += 1;
    if (status !== 'unchanged' && differences.samples.length < 12) differences.samples.push({ file: inner, kind: file.kind, status });
  }
  const memory = await memoryDiff(ctx, manifest, dir);
  return {
    ok: true, id, stage: 'preflight', verification, safeToRestore: true,
    target: { mode: 'compare-live-only', liveWrite: false, note: '预检只读比较当前宿主数据；实际隔离恢复会写入 zy-host-admin/restore 下的新目录，不写正式宿主。' },
    redactionNote: manifest.redaction?.bestEffort ? `备份文本已按密钥模式尽力脱敏（scan=text ${manifest.redaction.textScanned ?? 0} 个）；opaque-binary ${manifest.redaction.opaqueBinaryUnscanned ?? 0} 个原样未扫描；与原始宿主文件的 changed 差异可能来自脱敏，不得把脱敏备份直接覆盖正式宿主配置。` : null,
    differences, memory,
  };
}

export async function readRestoreCompletion(dshHome, restoreDir) {
  const base = resolve(restoreRoot(dshHome));
  const target = resolve(String(restoreDir ?? ''));
  if (target === base || !target.startsWith(base + sep)) return null;
  try {
    const data = JSON.parse(await readFile(join(target, '.complete.json'), 'utf8'));
    return data?.v === 1 ? data : null;
  } catch { return null; }
}

export async function restoreIsolated(ctx, id, { signal, restoreDir } = {}) {
  const verification = await verifyBackup(ctx, id, { signal });
  if (!verification.ok) return { ok: false, id, stage: 'verify', verification };
  const { dir, manifest } = await loadBackup(ctx.dshHome, id);
  let targetRoot = restoreDir;
  if (targetRoot !== undefined) {
    const base = resolve(restoreRoot(ctx.dshHome));
    const resolved = resolve(String(targetRoot));
    if (resolved === base || !resolved.startsWith(base + sep)) throw new BackupError(400, 'unsafe-path', '恢复目录越界');
    targetRoot = resolved;
    await rm(targetRoot, { recursive: true, force: true });
  } else {
    targetRoot = safeJoin(restoreRoot(ctx.dshHome), `${id}-${randomBytes(4).toString('hex')}`);
  }
  await mkdir(targetRoot, { recursive: true, mode: 0o700 });
  let restored = 0;
  const mismatches = [];
  const destinations = [];
  try {
    for (const file of manifest.files) {
      throwIfAborted(signal);
      const inner = file.path.replace(`files/${file.kind}/`, '');
      const source = safeJoin(dir, file.path);
      let dest;
      if (file.kind === 'config') dest = safeJoin(join(targetRoot, 'dsh-home'), inner);
      else if (file.kind === 'sessions' || file.kind === 'zy-life') dest = safeJoin(join(targetRoot, 'dsh-home', file.kind), inner);
      else if (file.kind === 'memory') dest = safeJoin(join(targetRoot, 'memory'), inner);
      else continue;
      try {
        await copyVerified(source, dest, file.bytes, file.sha256, signal);
        restored += 1;
        destinations.push({ kind: file.kind, path: relative(targetRoot, dest).split(sep).join('/') });
      } catch (error) {
        if (signal?.aborted) throw abortError();
        mismatches.push(file.path);
      }
    }
    await writeFile(join(targetRoot, 'manifest.json'), await readFile(join(dir, 'manifest.json')), { mode: 0o600 });
    await writeFile(join(targetRoot, 'SHA256SUMS'), await readFile(join(dir, 'SHA256SUMS')), { mode: 0o600 });
    const profileDirs = [...new Set(destinations.filter((item) => item.kind === 'config' && item.path.startsWith('dsh-home/profiles/')).map((item) => item.path.split('/').slice(0, 3).join('/')))];
    let memoryExport=null,memoryForgetMerge=null;
    if(manifest.files.some(file=>file.kind==='memory')&&!mismatches.length){
      memoryExport='memory/memos-restore-export.json';
      memoryForgetMerge=await writeForgetMergedRestore(ctx,join(targetRoot,'memory/memos-export.json'),join(targetRoot,memoryExport),signal);
    }
    const plan = {
      v: 1, backupId: id, createdAt: iso(), dshHome: 'dsh-home', profileDirs,
      memoryExport,memoryForgetMerge,
      steps: [
        '将 dsh-home 作为隔离 DSH_HOME（补充目标运行的 node_modules/运行环境）；按需调整隔离实例配置（端口/MemOS home/port）。',
        '用原生启动方式启动隔离宿主，读取恢复后的 sessions 与 zy-life 数据。',
        '若包含 memory/memos-restore-export.json：务必在隔离 MemOS 原生导入这个合并当前遗忘记录后的文件；旧 memos-export.json 仅为校验原件，不直接导入。',
      ],
      warning: '配置/会话/成长/记忆导出等文本已按密钥模式尽力脱敏；opaque-binary 原样未扫描；此恢复不含凭据文件，不伪称完整敏感恢复。',
    };
    await writeFile(join(targetRoot, 'restore-plan.json'), JSON.stringify(plan, null, 2), { mode: 0o600 });
    const complete = {
      v: 1, id, restoredFiles: restored, verifiedFiles: restored - mismatches.length, mismatches,
      completedAt: iso(), dshHome: 'dsh-home', memoryExport: plan.memoryExport, memoryForgetMerge, profileDirs,
      redaction: manifest.redaction ?? null,
    };
    if (mismatches.length > 0) {
      await writeFile(join(targetRoot, '.incomplete.json'), JSON.stringify(complete, null, 2), { mode: 0o600 });
    } else {
      await writeFile(join(targetRoot, '.complete.json'), JSON.stringify(complete, null, 2), { mode: 0o600 });
    }
    return {
      ok: mismatches.length === 0, id, stage: 'restore-isolated', restoreDir: targetRoot,
      dshHome: join(targetRoot, 'dsh-home'),
      memoryExport: plan.memoryExport ? join(targetRoot, plan.memoryExport) : null,
      memoryForgetMerge,
      restoredFiles: restored, verifiedFiles: restored - mismatches.length, mismatches,
      profileDirs,
      note: '已写入 zy-host-admin/restore 下的隔离目录并逐文件校验；未改动任何正式宿主数据。MemOS 导出文件需在隔离实例用原生导入导入，未自动导入正式实例。',
    };
  } catch (error) {
    await rm(targetRoot, { recursive: true, force: true }).catch(() => {});
    if (error instanceof BackupError) throw error;
    if (signal?.aborted) throw abortError();
    throw new BackupError(500, 'restore-failed', `隔离恢复失败：${error?.message ?? 'unknown'}`, false);
  }
}

/** Streaming tar.gz of one verified backup (verification pass is streamed; download is streamed). */
export async function backupArchiveStream(ctx, id) {
  const verdict = await verifyBackup(ctx, id);
  if (!verdict.ok) throw new BackupError(409, 'backup-invalid', '备份校验失败，拒绝下载', true);
  const { dir, manifest } = await loadBackup(ctx.dshHome, id);
  async function* entries() {
    const top = `zy-backup-${id}`;
    const add = async function* (name, size, full) {
      yield tarHeader(`${top}/${name}`, size, 0o600);
      let sent = 0;
      for await (const chunk of createReadStream(full)) { sent += chunk.length; yield chunk; }
      if (sent !== size) throw new BackupError(409, 'download-mismatch', '下载期间文件长度变化', false);
      const pad = tarPadding(size);
      if (pad) yield pad;
    };
    const manifestInfo = await stat(join(dir, 'manifest.json'));
    yield* add('manifest.json', manifestInfo.size, join(dir, 'manifest.json'));
    const sumsInfo = await stat(join(dir, 'SHA256SUMS'));
    yield* add('SHA256SUMS', sumsInfo.size, join(dir, 'SHA256SUMS'));
    for (const file of manifest.files) yield* add(file.path, file.bytes, safeJoin(dir, file.path));
    yield Buffer.alloc(1024, 0);
  }
  const stream = Readable.from(entries()).pipe(createGzip({ level: 6 }));
  return { filename: `zy-backup-${id}.tar.gz`, manifest, stream };
}

/** Test/helper: synced refs for small deterministic sum checks. */
export function manifestSums(manifest) {
  const hash = createHash('sha256');
  for (const file of manifest?.files ?? []) hash.update(`${file.path}:${file.sha256}:${file.bytes}\n`);
  return hash.digest('hex');
}
