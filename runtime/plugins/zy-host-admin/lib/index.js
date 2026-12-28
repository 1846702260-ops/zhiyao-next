import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupArchive, backupSummary, readAudit } from './backup.js';
import { runAction } from './actions.js';
import { buildGrowth, buildMemory, buildModels, buildOverview, buildPermissions, buildTasks } from './sections.js';
import { createBridge, createMemos } from './transport.js';
import { isOwner, iso, json, postOriginProblem, readJson, text } from './util.js';

export const name = 'zy-host-admin';

const PREFIX = '/zy-admin';
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};
const STATIC = {
  '/zy-admin/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/zy-admin/admin.css': { file: 'admin.css', type: 'text/css; charset=utf-8' },
  '/zy-admin/admin.js': { file: 'admin.js', type: 'text/javascript; charset=utf-8' },
};

export function resolveConfig(raw = {}) {
  const settingsNamespaces = Array.isArray(raw.settingsNamespaces) && raw.settingsNamespaces.length > 0
    ? raw.settingsNamespaces.filter((ns) => typeof ns === 'string' && ns.length > 0)
    : ['permission', 'agent-default-model', 'ui-settings-general'];
  return {
    memosUrl: typeof raw.memosUrl === 'string' && raw.memosUrl.trim() ? raw.memosUrl.trim() : (process.env.ZY_LIFE_MEMOS_URL?.trim() || 'http://127.0.0.1:18816'),
    tunnelUrl: typeof raw.tunnelUrl === 'string' ? raw.tunnelUrl.trim() : '',
    bridgePrefix: typeof raw.bridgePrefix === 'string' && raw.bridgePrefix.startsWith('/') ? raw.bridgePrefix : '/dsh-go',
    settingsNamespaces,
    dshHome: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
  };
}

function forbidden(res, message = '需要主人身份') {
  json(res, 403, { v: 1, error: { code: 'forbidden', message } });
}

export function createHandler(webCtx, config, actionCache = new Map()) {
  const contextFor = (req, peer) => ({
    webCtx,
    req,
    peer,
    ownerId: typeof peer?.principal?.id === 'string' && peer.principal.id ? peer.principal.id : 'owner',
    config,
    dshHome: config.dshHome,
    bridge: createBridge(webCtx, req, { prefix: config.bridgePrefix }),
    memos: createMemos(config.memosUrl),
    actionCache,
  });

  async function readApi(ctx, section, url) {
    switch (section) {
      case 'overview': return buildOverview(ctx);
      case 'models': return buildModels(ctx);
      case 'tasks': return buildTasks(ctx, url);
      case 'growth': return buildGrowth(ctx);
      case 'memory': return buildMemory(ctx, url);
      case 'permissions': return buildPermissions(ctx);
      case 'backup': {
        const summary = await backupSummary(ctx);
        return { ...summary, data: { ...summary.data, recentAudit: readAudit(ctx.dshHome, 10) } };
      }
      default: return null;
    }
  }

  return async function handle(req, res, peer) {
    if (!isOwner(peer)) return forbidden(res);
    const url = new URL(req.url ?? '/', 'http://zy-admin.invalid');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    if (pathname === PREFIX) {
      res.writeHead(302, { Location: `${PREFIX}/`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (Object.hasOwn(STATIC, pathname)) {
      if (method !== 'GET' && method !== 'HEAD') return json(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'method not allowed' } });
      try {
        const asset = readFileSync(path.join(PUBLIC_DIR, STATIC[pathname].file));
        return text(res, 200, method === 'HEAD' ? Buffer.alloc(0) : asset, STATIC[pathname].type, {
          ...(pathname === '/zy-admin/' ? PAGE_HEADERS : {}),
          ...(pathname === '/zy-admin/' ? { 'Content-Length': String(asset.length) } : {}),
        });
      } catch {
        return json(res, 500, { v: 1, error: { code: 'asset-missing', message: '管理页面资源缺失' } });
      }
    }

    const isRead = method === 'GET' || method === 'HEAD';
    try {
      if (pathname === `${PREFIX}/api/actions`) {
        if (method !== 'POST') return json(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'method not allowed' } }, { Allow: 'POST' });
        const originProblem = postOriginProblem(req);
        if (originProblem) return json(res, 403, { v: 1, error: { code: originProblem, message: '请求来源或媒体类型不被允许' } });
        let body;
        try { body = await readJson(req, 64 * 1024); } catch (error) {
          return json(res, error?.code === 'too-large' ? 413 : 400, { v: 1, error: { code: error?.code ?? 'invalid-json', message: error?.message ?? '请求无效' } });
        }
        const result = await runAction(contextFor(req, peer), body);
        return json(res, result.status, result.body);
      }

      const downloadMatch = /^\/zy-admin\/api\/backups\/([^/]+)\/download$/.exec(pathname);
      if (downloadMatch) {
        if (!isRead) return json(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'method not allowed' } }, { Allow: 'GET, HEAD' });
        let id;
        try { id = decodeURIComponent(downloadMatch[1]); } catch { return json(res, 400, { v: 1, error: { code: 'invalid-backup-id', message: '备份 ID 无效' } }); }
        const archive = backupArchive(contextFor(req, peer), id);
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Disposition': `attachment; filename="${archive.filename}"`,
          'Content-Length': String(archive.data.length),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end(method === 'HEAD' ? undefined : archive.data);
      }

      if (pathname === `${PREFIX}/api/audit`) {
        if (!isRead) return json(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'method not allowed' } }, { Allow: 'GET, HEAD' });
        return json(res, 200, { v: 1, generatedAt: iso(), entries: readAudit(config.dshHome, 30) });
      }

      const sectionMatch = /^\/zy-admin\/api\/(overview|models|tasks|growth|memory|permissions|backup)$/.exec(pathname);
      if (sectionMatch) {
        if (!isRead) return json(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'method not allowed' } }, { Allow: 'GET, HEAD' });
        if (method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end();
        }
        const result = await readApi(contextFor(req, peer), sectionMatch[1], url);
        return json(res, 200, result);
      }

      return json(res, 404, { v: 1, error: { code: 'not-found', message: 'not found' } });
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
      const code = typeof error?.code === 'string' ? error.code : 'internal';
      const message = code === 'internal' ? '内部错误' : String(error?.message ?? '请求失败');
      if (status >= 500) webCtx.logger?.warn?.(error instanceof Error ? error : new Error(String(error)));
      if (!res.headersSent) return json(res, status, { v: 1, error: { code, message } });
      res.end();
    }
  };
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig ?? {});
  const actionCache = new Map();
  ctx.inject(['webServer'], (webCtx) => {
    const handler = createHandler(webCtx, config, actionCache);
    webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'zy-host-admin: /zy-admin routes');
  });
}
