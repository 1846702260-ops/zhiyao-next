#!/usr/bin/env node
// Minimal zy-life/1 integration smoke (read-mostly; never prints tokens, never mutates approvals/schedule).
// Usage:
//   DSH_ZY_URL=http://127.0.0.1:3080 DSH_ZY_TOKEN=<launch token> node deploy/zy-life/smoke.mjs
// Optional: --explore-request <requestId>  (shows manual explore error/skip reason without paid auth)
const base = (process.env.DSH_ZY_URL || 'http://127.0.0.1:3080').replace(/\/+$/, '');
const token = process.env.DSH_ZY_TOKEN || '';
if (!token) { console.error('DSH_ZY_TOKEN is required (never commit it)'); process.exit(2); }
const API = '/dsh-go/v1/zy';
let cookie = '';
async function req(method, path, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  if (path.startsWith('/?')) {
    const set = res.headers.getSetCookie?.() ?? [];
    cookie = set.map((c) => c.split(';')[0]).join('; ');
    return { status: res.status };
  }
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* text */ }
  return { status: res.status, json, text };
}
const out = [];
function ok(name, cond, detail) { out.push({ name, pass: Boolean(cond), ...(detail ? { detail } : {}) }); }
(async () => {
  const login = await req('GET', `/?token=${encodeURIComponent(token)}`);
  ok('login', [200, 302, 303].includes(login.status), { status: login.status });
  const cat = await req('GET', `${API}/catalog`);
  const caps = cat.json?.capabilities ?? [];
  ok('catalog', cat.status === 200 && cat.json?.contract === 'zy-life/1' && Array.isArray(caps), { capabilities: caps.length, media: cat.json?.media?.supported });
  const sch = await req('GET', `${API}/schedule`);
  const s = sch.json?.schedule ?? {};
  ok('schedule', sch.status === 200 && typeof s.timezone === 'string' && typeof s.scheduled === 'boolean', {
    mode: s.mode, scheduled: s.scheduled, nextRunAt: s.nextRunAt, timezone: s.timezone,
    effectiveInstructionVersion: s.effectiveInstructionVersion, planNote: s.planNote,
    growthModelSelection: s.growthModelSelection,
    growthModelStatus: s.growthModelStatus ? { available: s.growthModelStatus.available, costClass: s.growthModelStatus.costClass, costSource: s.growthModelStatus.costSource, reason: s.growthModelStatus.reason } : null,
  });
  for (const [name, path] of [['feed', '/feed/items?limit=1'], ['ideas', '/ideas?limit=1'], ['goals', '/goals?limit=1'], ['sources', '/sources?limit=1'], ['runs', '/schedule/runs?limit=1']]) {
    const r = await req('GET', `${API}${path}`);
    ok(`pagination:${name}`, r.status === 200 && Array.isArray(r.json?.items) && (r.json.nextCursor === null || typeof r.json.nextCursor === 'string'), { count: r.json?.items?.length, nextCursor: r.json?.nextCursor ?? null });
  }
  const ins = await req('GET', `${API}/feed/instruction`);
  ok('instruction', ins.status === 200 && typeof ins.json?.instruction?.version === 'number', { version: ins.json?.instruction?.version, appliesTo: ins.json?.instruction?.appliesTo });
  for (const c of out) console.log(`${c.pass ? '[PASS]' : '[FAIL]'} ${c.name} ${c.detail ? JSON.stringify(c.detail) : ''}`);
  const failed = out.filter((c) => !c.pass).length;
  console.log(failed === 0 ? 'SMOKE OK' : `SMOKE FAILED (${failed})`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('SMOKE ERROR', String(e?.message ?? e)); process.exit(1); });
