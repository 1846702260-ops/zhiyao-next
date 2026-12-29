// Host model adapter for zy-life independent background model selection (round 6).
// Validates a saved growthModelSelection against the host LLM registry and classifies
// its cost using ONLY trusted host sources (zyResearchBudget route/authorization).
// No price guesswork: without a trusted basis the class is "unknown".
import { createHash } from 'node:crypto';
const ALLOWED_KEYS = new Set(['provider', 'model', 'reasoningEffort']);
const ID_RE = /^[A-Za-z0-9._:\/-]{1,120}$/;

export function normalizeGrowthSelection(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    const error = new Error('growthModelSelection 必须是 null 或 {provider, model[, reasoningEffort]}');
    error.code = 'invalid-selection';
    throw error;
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) {
      const error = new Error(`growthModelSelection 不支持字段 ${key}`);
      error.code = 'invalid-selection';
      throw error;
    }
  }
  const provider = typeof input.provider === 'string' ? input.provider.trim() : '';
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!ID_RE.test(provider) || !ID_RE.test(model)) {
    const error = new Error('growthModelSelection.provider/model 必须是 1..120 位标识');
    error.code = 'invalid-selection';
    throw error;
  }
  const out = { provider, model };
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null) {
    const effort = typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(effort)) {
      const error = new Error('growthModelSelection.reasoningEffort 非法');
      error.code = 'invalid-selection';
      throw error;
    }
    out.reasoningEffort = effort;
  }
  return out;
}

/**
 * Classify cost from trusted host sources only:
 *   - budget.costClass(selection) if the host budget exposes it
 *   - else budget.route (provider/model + meteredGrant / free flags + effort authorization)
 *   - otherwise "unknown" (never guess free/paid)
 */
export function classifySelectionCost(budget, selection) {
  if (!selection) return { costClass: 'unknown', costSource: 'no-selection' };
  if (budget && typeof budget.costClass === 'function') {
    try {
      const cls = budget.costClass(selection,{purpose:'growth'});
      if (['free', 'paid', 'unknown'].includes(cls)) return { costClass: cls, costSource: 'budget.costClass' };
    } catch { /* fall through to route */ }
  }
  if (!budget || typeof budget !== 'object') return { costClass: 'unknown', costSource: 'no-trusted-cost-basis' };
  // Trusted routes may be exposed as budget.route or budget.chatRoutes[] (existing host budgets).
  const routes = [];
  if (budget.route && typeof budget.route === 'object') routes.push(budget.route);
  if (Array.isArray(budget.chatRoutes)) {
    for (const r of budget.chatRoutes) if (r && typeof r === 'object') routes.push(r);
  }
  if (routes.length === 0) return { costClass: 'unknown', costSource: 'no-trusted-cost-basis' };
  const route = routes.find((r) => {
    const routeModels = Array.isArray(r.models) ? r.models : null;
    return r.provider === selection.provider &&
      (r.model === selection.model || (routeModels !== null && routeModels.includes(selection.model)));
  });
  if (!route) return { costClass: 'unknown', costSource: 'not-in-granted-route' };
  // Effort / exact selection must be explicitly authorized by the host budget route.
  if (typeof budget.isAuthorized === 'function') {
    let authorized = false;
    try { authorized = budget.isAuthorized(selection,{purpose:'growth'}) === true; } catch { authorized = false; }
    if (!authorized) return { costClass: 'unknown', costSource: 'selection-not-authorized-by-route' };
  } else if (Array.isArray(route.efforts) && selection.reasoningEffort !== undefined && !route.efforts.includes(selection.reasoningEffort)) {
    return { costClass: 'unknown', costSource: 'effort-not-authorized-by-route' };
  }
  if (route.free === true || route.meteredGrant === false) return { costClass: 'free', costSource: 'trusted-route-free' };
  if (route.free === false || route.meteredGrant === true) return { costClass: 'paid', costSource: 'trusted-route-metered-grant' };
  return { costClass: 'unknown', costSource: 'route-without-cost-basis' };
}

// Descriptive owner-only metadata, not a new admission gate. The existing
// isAuthorized check always remains authoritative, including legacy routes.
function describeGrowthAuthorization(budget, selection, authorized, available) {
  if (!available) return { authorizationReason: 'model-unavailable' };
  if (authorized === null) return {};
  try {
    const snapshot = budget?.snapshot?.();
    if (snapshot?.available === false) return { authorizationReason: 'ledger-unavailable' };
    if (snapshot?.stopped === true) return { authorizationReason: 'budget-stopped' };
    const same = (g) => g?.selection?.provider === selection.provider && g.selection.model === selection.model;
    const related = (Array.isArray(snapshot?.grants) ? snapshot.grants : []).filter(g => g.purpose === 'growth' && same(g));
    const exact = related.find(g => g.selection.reasoningEffort === selection.reasoningEffort);
    const grant = exact && ['approved','revoked','expired'].includes(exact.status) &&
      Number.isSafeInteger(exact.maxCallsPerDay) && Number.isSafeInteger(exact.callsToday) &&
      Number.isSafeInteger(exact.expiresAt)
      ? { status: exact.status, maxCallsPerDay: exact.maxCallsPerDay, callsToday: exact.callsToday, expiresAt: exact.expiresAt }
      : null;
    const otherEfforts = related.filter(g => g !== exact && g.status === 'approved' &&
      g.callsToday < g.maxCallsPerDay).map(g => g.selection.reasoningEffort ?? null);
    let reason = authorized ? 'authorized' : 'not-authorized';
    if (!authorized) {
      if (grant?.status === 'revoked') reason = 'revoked';
      else if (grant?.status === 'expired') reason = 'expired';
      else if (grant?.status === 'approved' && grant.callsToday >= grant.maxCallsPerDay) reason = 'daily-grant-exhausted';
      else if (!grant && otherEfforts.length) reason = 'effort-mismatch';
    }
    return { authorizationReason: reason, ...(grant ? { authorizationGrant: grant } : {}),
      ...(otherEfforts.length ? { authorizedOtherEfforts: otherEfforts } : {}) };
  } catch {
    return { authorizationReason: authorized ? 'authorized' : 'not-authorized' };
  }
}

/**
 * @param {{webCtx: object, now?: () => number}} deps
 */
export function createHostModelInspector({ webCtx, now = Date.now } = {}) {
  const checkedAt = () => new Date(now()).toISOString();

  async function inspect(rawSelection) {
    let selection;
    try {
      selection = normalizeGrowthSelection(rawSelection);
    } catch (error) {
      return {
        configured: true, selection: null, available: false, costClass: 'unknown', costSource: 'invalid-selection',
        reason: String(error?.message ?? error), checkedAt: checkedAt(),
      };
    }
    if (selection === null) {
      return { configured: false, selection: null, available: false, costClass: 'unknown', costSource: 'no-selection', reason: 'growth-model-not-configured', checkedAt: checkedAt() };
    }
    const budget = webCtx?.get?.('zyResearchBudget');
    const cost = classifySelectionCost(budget, selection);
    const llm = webCtx?.get?.('llm');
    let available = false;
    let reason = null;
    if (!llm || typeof llm.listProviders !== 'function') {
      reason = 'llm-registry-unavailable';
    } else {
      try {
        const providers = llm.listProviders() ?? [];
        const provider = providers.find((p) => p && p.id === selection.provider);
        if (!provider) {
          reason = `provider-not-registered: ${selection.provider}`;
        } else {
          let models = null;
          if (typeof llm.listModels === 'function') {
            try { models = await llm.listModels(selection.provider); }
            catch (error) { reason = `list-models-failed: ${String(error?.message ?? error).slice(0, 120)}`; }
          }
          const listed = !models || (Array.isArray(models) && models.some((m) => m && m.id === selection.model));
          if (models && !listed) {
            reason = `model-not-in-provider-catalog: ${selection.provider}/${selection.model}`;
          } else if (typeof llm.resolveCallConfig === 'function') {
            try {
              await llm.resolveCallConfig(selection);
              available = true;
            } catch (error) {
              reason = `model-unavailable: ${String(error?.message ?? error).slice(0, 160)}`;
            }
          } else {
            available = true;
          }
        }
      } catch (error) {
        reason = `registry-error: ${String(error?.message ?? error).slice(0, 160)}`;
      }
    }
    let automationAuthorized=null;
    if(typeof budget?.authorizeCall==='function'&&typeof budget?.isAuthorized==='function'){
      automationAuthorized=false;
      try{automationAuthorized=available&&await budget.isAuthorized(selection,{purpose:'growth'})===true;}catch{/* owner route unavailable */}
    }
    return {
      configured: true,
      selection,
      available,
      automationAuthorized,
      ...describeGrowthAuthorization(budget, selection, automationAuthorized, available),
      ...(automationAuthorized===null?{}:{authorizationSource:'owner-model-budget'}),
      costClass: cost.costClass,
      costSource: cost.costSource,
      reason: available ? null : reason,
      checkedAt: checkedAt(),
    };
  }

  return { inspect, normalizeSelection: normalizeGrowthSelection, classifyCost: (sel) => classifySelectionCost(webCtx?.get?.('zyResearchBudget'), sel) };
}

/**
 * Build an immutable growth model/budget snapshot bound to owner + source run + the
 * link's stable native request key. maxTasks=1: one approved delegation per snapshot,
 * so replaying/reusing the snapshot for another task is rejected. It is persisted with
 * the workLink and re-validated before dispatch and inside the native task route.
 */
export function buildGrowthWorkSnapshot({ owner, runId, nativeRequestId, selection, costClass, issuedAt }) {
  if (typeof nativeRequestId !== 'string' || nativeRequestId.length < 8) return null;
  let sel;
  try { sel = normalizeGrowthSelection(selection); } catch { return null; }
  if (!sel) return null;
  const digest = [owner ?? 'owner', runId ?? '', nativeRequestId, sel.provider, sel.model, sel.reasoningEffort ?? ''].join('|');
  const id = `gws-${createHash('sha256').update(digest).digest('hex').slice(0, 16)}`;
  return {
    id,
    owner: owner ?? 'owner',
    runId: runId ?? null,
    nativeRequestId,
    selection: sel,
    costClass: ['free', 'paid', 'unknown'].includes(costClass) ? costClass : 'unknown',
    maxTasks: 1,
    issuedAt: issuedAt ?? new Date().toISOString(),
  };
}

/**
 * Re-validate a persisted growth snapshot against the CURRENT schedule: if the growth model
 * selection changed/cleared, or paid/unknown approval was revoked, the snapshot is no longer
 * usable (fail clearly, no model request). Returns {ok:true} or {ok:false, reason}.
 */
export function growthSnapshotPolicy(snapshot, schedule) {
  if (!snapshot || typeof snapshot !== 'object') return { ok: true };
  const current = schedule?.growthModelSelection ?? null;
  const same = current && current.provider === snapshot.selection?.provider && current.model === snapshot.selection?.model &&
    (current.reasoningEffort ?? null) === (snapshot.selection?.reasoningEffort ?? null);
  if (!same) return { ok: false, reason: 'growth-model-changed-or-revoked' };
  if (snapshot.costClass === 'paid' && schedule?.approvals?.paidModel !== true) return { ok: false, reason: 'paid-approval-revoked' };
  if (snapshot.costClass === 'unknown' && (schedule?.approvals?.paidModel !== true || schedule?.approvals?.unattendedRun !== true || schedule?.approvals?.unknownCost !== true)) {
    return { ok: false, reason: 'unknown-cost-approval-revoked' };
  }
  return { ok: true };
}

/** Reuse the host's single purpose-specific budget immediately before each
 * actual native background model call. Older hosts retain their existing
 * growth owner-approval path, while an installed owner directory cannot be
 * bypassed by a model selection, cached grant, or later background step. */
export async function admitGrowthModelCall(webCtx,selection,callId){
  const budget=webCtx?.get?.('zyResearchBudget');
  if(typeof budget?.authorizeCall!=='function')return;
  if(await budget.authorizeCall({selection,purpose:'growth',callId})!==true){
    const error=new Error('该后台模型没有当前用途授权、授权已撤回或额度已达上限；请在主人模型授权中核对。');
    error.code='growth-model-not-authorized';throw error;
  }
}
