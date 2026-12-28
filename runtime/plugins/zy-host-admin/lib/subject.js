// Trusted MemOS subject for the current owner request.
// The namespace comes only from the Host-side MemOS adapter health (the profile the
// current authenticated owner host runs under); browser input never chooses it.
export async function resolveMemosSubject(memos, timeoutMs = 3000) {
  const health = await memos.get('/api/v1/health', { timeoutMs });
  if (!health.ok) {
    const auth = health.status === 401 || health.status === 403;
    return { ok: false, kind: auth ? 'auth-required' : 'unavailable', status: health.status, error: health.error ?? health.code ?? 'MemOS 不可达' };
  }
  const namespace = health.data?.namespace;
  const agentKind = typeof namespace?.agentKind === 'string' ? namespace.agentKind.trim() : '';
  const profileId = typeof namespace?.profileId === 'string' ? namespace.profileId.trim() : '';
  if (!agentKind || !profileId) {
    return { ok: false, kind: 'subject-unknown', status: 0, error: 'MemOS 未提供可信主体（namespace.agentKind/profileId），拒绝读取或修改任何记忆' };
  }
  return { ok: true, kind: 'ok', agentKind, profileId, health: health.data };
}

/** A trace belongs to the trusted subject only when both owner fields match exactly. */
export function traceOwned(trace, subject) {
  return Boolean(trace && subject && trace.ownerAgentKind === subject.agentKind && trace.ownerProfileId === subject.profileId);
}

/**
 * Fetch one trace by id, enforcing the same subject scope as list.
 * Returns { ok, trace } or { ok:false, kind:'auth-required'|'unavailable'|'not-found', error }.
 * Foreign/ownerless traces are indistinguishable from missing ones (not-found).
 */
export async function getScopedTrace(memos, subject, id, timeoutMs = 5000) {
  const response = await memos.get(`/api/v1/traces/${encodeURIComponent(id)}`, { timeoutMs });
  if (response.status === 401 || response.status === 403) {
    return { ok: false, kind: 'auth-required', error: response.error ?? 'MemOS 需要认证' };
  }
  if (response.status === 404) return { ok: false, kind: 'not-found', error: '记忆不存在或不属于当前主体' };
  if (!response.ok || !response.data) return { ok: false, kind: 'unavailable', error: response.error ?? nextError(response) };
  if (!traceOwned(response.data, subject)) return { ok: false, kind: 'not-found', error: '记忆不存在或不属于当前主体' };
  return { ok: true, trace: response.data };
}

function nextError(response) {
  return response.code ?? `MemOS http ${response.status}`;
}

/** Build the scoped query string used by list and backup export. */
export function subjectQuery(subject, extra = {}) {
  const params = new URLSearchParams({ ownerAgentKind: subject.agentKind, ownerProfileId: subject.profileId, ...extra });
  return params.toString();
}
