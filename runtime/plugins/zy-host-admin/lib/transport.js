import http from 'node:http';
import https from 'node:https';

/**
 * Loopback client for the host's own named routes. The browser's Host and Cookie headers are
 * forwarded so Connection admits the same owner for the existing bridge routes, including
 * when the page arrived through a trusted tunnel host.
 */
export function createBridge(webCtx, req, { prefix = '/dsh-go' } = {}) {
  const origin = new URL(webCtx.webServer.getOrigin());
  const hostHeader = String(req.headers.host ?? origin.host);
  const cookie = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  const secure = origin.protocol === 'https:';

  function call(method, path, { body, timeoutMs = 8000, probe = false } = {}) {
    const target = path.startsWith(prefix) ? path : `${prefix}${path}`;
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const headers = { accept: 'application/json', host: hostHeader };
    if (cookie) headers.cookie = cookie;
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    const mod = secure ? https : http;
    return new Promise((resolve, reject) => {
      const request = mod.request({
        hostname: origin.hostname,
        port: origin.port || (secure ? 443 : 80),
        path: target,
        method,
        headers,
        ...(secure ? { rejectUnauthorized: false } : {}),
      }, (response) => {
        const status = response.statusCode ?? 0;
        if (probe) {
          response.destroy();
          resolve({ status, data: null });
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) {
            request.destroy(new Error('bridge response too large'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
          resolve({ status, data, raw });
        });
      });
      request.setTimeout(timeoutMs, () => request.destroy(new Error('bridge timeout')));
      request.on('error', reject);
      if (payload !== undefined) request.write(payload);
      request.end();
    });
  }

  return {
    call,
    get: (path, options) => call('GET', path, options),
    post: (path, body, options) => call('POST', path, { ...options, body }),
    put: (path, body, options) => call('PUT', path, { ...options, body }),
    patch: (path, body, options) => call('PATCH', path, { ...options, body }),
    del: (path, options) => call('DELETE', path, options),
  };
}

/** Minimal MemOS viewer REST client; runs on the Host and never exposes a MemOS session to the browser. */
export function createMemos(baseUrl,{ownerVerified=false}={}) {
  let base;
  try { base = new URL(baseUrl); } catch { base = null; }

  async function call(method, path, { body, timeoutMs = 6000, grant } = {}) {
    if (base === null) {
      return { ok: false, status: 0, code: 'not-configured', error: 'MemOS 地址未配置' };
    }
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (grant || path === '/api/v1/owner-memory/forgotten') {
      const target=new URL(path,base);
      if(!ownerVerified || target.origin!==base.origin || target.search || target.hash ||
          target.protocol!=='http:' || !['127.0.0.1','[::1]'].includes(target.hostname)) {
        return {ok:false,status:403,code:'owner-operation-required',error:'Owner operation unavailable'};
      }
      const gate=globalThis[Symbol.for('zhiyao.memos.owner-write.v1')]?.get(base.origin);
      const token=gate?.issue({...grant,method,path,body});
      if(!token)return {ok:false,status:503,code:'owner-operation-unavailable',error:'Protected MemOS adapter unavailable'};
      headers['x-zy-owner-operation']=token;
    }
    try {
      const response = await fetch(new URL(path, base), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const raw = await response.text();
      let data = null;
      try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
      if (response.ok) return { ok: true, status: response.status, data };
      const error = data?.error?.message ?? (typeof data?.error === 'string' ? data.error : null) ?? `http ${response.status}`;
      return { ok: false, status: response.status, code: data?.error?.code ?? `http-${response.status}`, error };
    } catch (error) {
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return { ok: false, status: 0, code: timeout ? 'timeout' : 'unreachable', error: timeout ? 'MemOS 请求超时' : 'MemOS 不可达' };
    }
  }

  return {
    call,
    get: (path, options) => call('GET', path, options),
    post: (path, body, options) => call('POST', path, { ...options, body }),
    patch: (path, body, options) => call('PATCH', path, { ...options, body }),
    del: (path, options) => call('DELETE', path, options),
  };
}
