import { createHash } from 'node:crypto';

export const JSON_TYPE = 'application/json';

export function json(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

export function text(res, status, body, type = 'text/plain; charset=utf-8', headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

export function isOwner(peer) {
  return peer?.principal?.kind === 'owner';
}

export function iso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export async function readJson(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('request body too large');
      error.code = 'too-large';
      throw error;
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('request body is not valid JSON');
    error.code = 'invalid-json';
    throw error;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    const error = new Error('request body must be a JSON object');
    error.code = 'invalid-json';
    throw error;
  }
  return value;
}

/**
 * Same-origin + JSON media-type check for state-changing requests. Connection already
 * rejects cross-site and wrong-Host requests before dispatch; this is the plugin's own gate.
 */
export function postOriginProblem(req) {
  const type = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
  if (type !== JSON_TYPE) return 'unsupported-media-type';
  if (String(req.headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return 'cross-site';
  const host = String(req.headers.host ?? '');
  const origin = req.headers.origin;
  if (!host || typeof origin !== 'string') return 'missing-origin';
  try {
    const url = new URL(origin);
    if (url.host !== host) return 'origin-mismatch';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'origin-mismatch';
  } catch {
    return 'origin-mismatch';
  }
  return null;
}

export function publicError(status, code, message, extra = {}) {
  return { status, body: { v: 1, error: { code, message, ...extra } } };
}

export function truncate(value, max) {
  const s = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function parseLimit(value, fallback, max) {
  return clampInt(value, 1, max, fallback);
}
