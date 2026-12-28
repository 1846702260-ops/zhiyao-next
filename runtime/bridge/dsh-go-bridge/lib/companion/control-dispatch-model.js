// Projection of the same live native work-purpose authority. Directory data is
// information for model judgment, not a lease, fee claim or a model request.
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,120}$/;
const EFFORT = /^[A-Za-z0-9_-]{1,32}$/;
export function dispatchModel(args) {
  if (args.provider === undefined && args.model === undefined && args.reasoningEffort === undefined)
    return { selection: null };
  if (!['standard-work', 'research'].includes(args.action) ||
      typeof args.provider !== 'string' || !MODEL_ID.test(args.provider) ||
      typeof args.model !== 'string' || !MODEL_ID.test(args.model) ||
      (args.reasoningEffort !== undefined && (typeof args.reasoningEffort !== 'string' || !EFFORT.test(args.reasoningEffort) || args.reasoningEffort === 'default')))
    return { error: '请选择完整、真实的 provider/model；可选推理档位须属于当前已批准模型，不支持时省略。' };
  return { selection: { provider: args.provider, model: args.model,
    ...(args.reasoningEffort === undefined ? {} : { reasoningEffort: args.reasoningEffort }) } };
}

const empty = reason => ({ available: false, reason, models: [] });
export async function workModelDirectory({ budget, llm, enabled, routes, reserve, requestId }) {
  if ((!enabled('standard-work') || !routes.standardWork) && (!enabled('research') || !routes.research))
    return empty('owner-disabled-or-work-unavailable');
  if (typeof reserve !== 'function' || typeof budget?.routes !== 'function' ||
      typeof llm?.resolveModelInfo !== 'function' || typeof llm.resolveCallConfig !== 'function')
    return empty('native-model-or-budget-unavailable');
  try {
    const snapshot = typeof budget.snapshot === 'function' ? await budget.snapshot() : null;
    if (snapshot?.available === false) return empty('ledger-unavailable');
    if (snapshot?.stopped === true) return empty('budget-stopped');
    const approved = await budget.routes(requestId, { purpose: 'work' });
    if (!Array.isArray(approved)) return empty('budget-routes-unavailable');
    const models = [], seen = new Set(), infos = new Map();
    for (const route of approved) {
      if (!(route?.free === true || route?.meteredGrant === true) ||
          typeof route.provider !== 'string' || !MODEL_ID.test(route.provider) ||
          typeof route.model !== 'string' || !MODEL_ID.test(route.model) || !Array.isArray(route.efforts)) continue;
      // Native implicit defaults of the original legacy route were always
      // authorized. New grants only carry their exact effort or "default".
      const modelKey = JSON.stringify([route.provider, route.model]);
      if (!infos.has(modelKey)) {
        try { infos.set(modelKey, await llm.resolveModelInfo(route.provider, route.model)); }
        catch { infos.set(modelKey, null); }
      }
      const info = infos.get(modelKey);
      if (!info) continue;
      const nativeEfforts = new Set((info.reasoning?.efforts ?? []).map(e => e.id));
      const efforts = new Set(route.efforts);
      if (!route.grantId) efforts.add('default');
      for (const id of efforts) {
        if (id !== 'default' && (!EFFORT.test(id) || !nativeEfforts.has(id))) continue;
        const selection = {provider: route.provider, model: route.model, ...(id === 'default' ? {} : { reasoningEffort: id })};
        const key = JSON.stringify(selection);
        if (seen.has(key)) continue;
        try {
          if (typeof budget.isAuthorized === 'function' &&
              await budget.isAuthorized(selection, { purpose: 'work' }) !== true) continue;
          await llm.resolveCallConfig(selection);
        } catch { continue; }
        const grant = route.grantId ? snapshot?.grants?.find(g => g.id === route.grantId) : null;
        const metadata={};
        for(const key of ['contextWindow','maxTokens'])if(Number.isSafeInteger(info[key])&&info[key]>0)metadata[key]=info[key];
        if(Array.isArray(info.inputModalities))metadata.inputModalities=info.inputModalities.filter(x=>['text','image','audio','video','document'].includes(x));
        models.push({...selection,...metadata, costClass: route.free === true ? 'free' :
          route.grantId ? 'owner-approved-metered' : snapshot?.legacy?.costClass ?? 'host-approved-metered',
          grantState: route.grantId ? 'owner-work-grant' : 'existing-host-route',
          ...(grant && Number.isInteger(grant.maxCallsPerDay) && Number.isInteger(grant.callsToday)
            ? {remainingCallsToday:Math.max(0, grant.maxCallsPerDay-grant.callsToday)} : {})});
        seen.add(key);
      }
    }
    return { available: true, reason: models.length ? null : 'no-currently-approved-native-model', models };
  } catch { return empty('budget-routes-unavailable'); }
}
