// Adapter for the single native owner policy. Never put private rules in admin
// responses, browser inputs, logs or the durable action receipt.
export const OWNER_POLICY_PATH = '/v1/owner-policy';
export const OWNER_POLICY_MODES = ['off', 'configured', 'custom', 'public'];
const ACTION_ID = /^[a-z][a-z0-9-]{0,63}$/;
const validRevision = (value) => Number.isSafeInteger(value) && value >= 0;

function parseSnapshot(data) {
  if (data?.source !== 'owner' || !validRevision(data.revision) ||
      !OWNER_POLICY_MODES.includes(data.mode) || !Array.isArray(data.actions) ||
      data.actions.length > 64 || data.actions.some((action) => typeof action !== 'string' || !ACTION_ID.test(action)) ||
      new Set(data.actions).size !== data.actions.length || !Array.isArray(data.disabled) ||
      data.disabled.some((action) => !data.actions.includes(action)) ||
      !Array.isArray(data.sites) || data.sites.length > 32 ||
      data.sites.some((site) => typeof site !== 'string' || site.length > 256) ||
      typeof data.rules !== 'string' || data.rules.length > 8000 ||
      typeof data.browserAvailable !== 'boolean') return null;
  return {
    revision: data.revision, mode: data.mode, sites: [...data.sites],
    disabled: [...data.disabled], rules: data.rules, actions: [...data.actions],
    browserAvailable: data.browserAvailable,
  };
}

export async function readOwnerPolicy(ctx) {
  try {
    const result = await ctx.bridge.get(OWNER_POLICY_PATH, { timeoutMs: 4000 });
    const policy = result.status === 200 ? parseSnapshot(result.data) : null;
    return policy ? { ok: true, policy } : { ok: false, status: result.status ?? 0 };
  } catch { return { ok: false, status: 0 }; }
}

export function publicOwnerPolicy(policy) {
  const { rules: _private, ...safe } = policy;
  return safe;
}

function normalizeOrigin(site) {
  if (typeof site !== 'string' || !site.length || site.length > 256) throw Error('site');
  const url = new URL(site);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
      /\.(local|internal|localhost|lan|home|onion)$/i.test(url.hostname)) throw Error('site');
  return url.origin;
}

export function ownerPolicyValue(policy) {
  return { mode: policy.mode, disabled: [...policy.disabled].sort(), sites: [...policy.sites].sort(), rules: policy.rules };
}

export function normalizeOwnerPolicyInput(body, current) {
  // Admin intentionally edits switches and browser policy only. Owner private
  // rules are preserved from the trusted native snapshot, not client input.
  if (Object.keys(body).some((key) => !['action', 'requestId', 'expectedRevision', 'mode', 'disabled', 'sites', 'confirm'].includes(key)) ||
      body.confirm !== true || !validRevision(body.expectedRevision) ||
      !OWNER_POLICY_MODES.includes(body.mode) || !Array.isArray(body.disabled) ||
      body.disabled.length > current.actions.length || body.disabled.some((action) => !current.actions.includes(action)) ||
      !Array.isArray(body.sites) || body.sites.length > 32) throw Error('invalid');
  return {
    revision: body.expectedRevision, mode: body.mode,
    disabled: [...new Set(body.disabled)], sites: [...new Set(body.sites.map(normalizeOrigin))],
    rules: current.rules,
  };
}
