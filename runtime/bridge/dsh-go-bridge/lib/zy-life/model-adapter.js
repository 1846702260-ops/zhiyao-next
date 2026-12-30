// Host model adapter for zy-life independent background model selection (round 6).
// Validates a saved growthModelSelection against the host LLM registry and classifies
// its cost using ONLY trusted host sources (zyResearchBudget route/authorization).
// No price guesswork: without a trusted basis the class is "unknown".
import { createHash, randomUUID } from 'node:crypto';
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
      ...(typeof budget?.growthPreflight==='function'?{budgetPreflight:{
        oneCall: budget.growthPreflight({selection,requiredCalls:1}),
        feedTwoStage: budget.growthPreflight({selection,requiredCalls:2}),
        feedThreeStage: budget.growthPreflight({selection,requiredCalls:3}),
      }}:{}),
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
export async function admitGrowthModelCall(webCtx,selection,callId,growthRunId){
  const budget=webCtx?.get?.('zyResearchBudget');
  if(typeof budget?.authorizeCall!=='function')return;
  if(await budget.authorizeCall({selection,purpose:'growth',callId,...(growthRunId?{growthRunId}:{})})!==true){
    const error=new Error('该后台模型没有当前用途授权、授权已撤回或额度已达上限；请在主人模型授权中核对。');
    error.code='growth-model-not-authorized';
    if(growthRunId&&typeof budget.growthBatchStatus==='function'){
      const status=await budget.growthBatchStatus({selection,runId:growthRunId});
      error.admissionReason=status?.ok?'admission-unconfirmed':status?.code??'admission-unconfirmed';
    } else if(typeof budget.growthPreflight==='function'){
      const status=await budget.growthPreflight({selection,requiredCalls:1});
      error.admissionReason=status?.ok?'admission-unconfirmed':status?.code??'admission-unconfirmed';
    }
    throw error;
  }
}


// Reserve the selected complete pipeline before PLAN. Only the authoritative
// owner budget may allocate these slots; no duplicated growth-side ledger.
export async function beginGrowthBatch(webCtx,selection,state,requiredCalls){
  const budget=webCtx?.get?.('zyResearchBudget');
  if(typeof budget?.reserveGrowthCalls!=='function')return null; // old host compatibility only
  const growthRunId='growth-run-'+randomUUID();
  const proposal=await budget.reserveGrowthCalls({selection,runId:growthRunId,requiredCalls});
  if(proposal?.ok!==true){
    const error=new Error('后台模型当前用途剩余调用不足以完成所选生成流程，未开始模型调用。');
    error.code='growth-budget-preflight-denied';
    error.zyUsage={provider:selection.provider,model:selection.model,calls:0,failed:true,stage:'preflight',
      reason:proposal?.code??'reservation-unconfirmed',
      budgetPreflight:{requiredCalls,remainingCalls:proposal?.remainingCalls??null,reservedCalls:proposal?.reservedCalls??null,
        resetAt:proposal?.resetAt??null,resetTimezone:proposal?.resetTimezone??null}};
    throw error;
  }
  // Runtime-only opaque correlation (not persisted to product payload).
  Object.defineProperty(state,'growthRunId',{value:growthRunId,enumerable:false});
  return proposal;
}
export async function endGrowthBatch(webCtx,selection,state){
  if(!state?.growthRunId)return null;
  try {
    const budget=webCtx?.get?.('zyResearchBudget');
    const result=await budget?.releaseGrowthCalls?.({selection,runId:state.growthRunId});
    return result?.ok===true?result:{ok:false,code:'release-unconfirmed'};
  } catch{return {ok:false,code:'release-unconfirmed'};}
}

// One shared, non-Agent background inference path. OpenCode Go requires a
// transport session header; native Work/Chat already supply one. Growth must
// supply an independently scoped opaque identity, not create a real Session
// or borrow the owner's permanent Chat ID. Reuse only within this generator.
export const GROWTH_AUX_PURPOSE = 'zy-growth-aux';
const TOKEN_KEYS=['inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens'];
function safeGrowthDiagnostic(failure,stage,selection,maxTokens){
  const code=typeof failure?.code==='string'&&/^[A-Z0-9_-]{1,60}$/.test(failure.code)?failure.code:'UNKNOWN';
  const message=typeof failure?.message==='string'?failure.message.slice(0,8192):'';
  const category=/MissingSessionID|missing.{0,40}x-opencode-session|missing.{0,24}session.?id/i.test(message)?'missing-transport-session'
    :/payload too large|request body too large|length limit exceeded/i.test(message)||failure?.status===413?'request-too-large'
    :code==='INVALID_REQUEST'?'invalid-request':code==='AUTH'?'authentication':code==='RATE_LIMIT'?'rate-limit'
    :code==='QUOTA_EXCEEDED'?'quota':/TRANSPORT|TIMEOUT/i.test(code)?'transport':code==='SERVER'?'server':'unknown';
  return {stage,provider:selection.provider,model:selection.model,reasoningEffort:selection.reasoningEffort??null,maxTokens,code,category,
    ...(Number.isInteger(failure?.status)&&failure.status>=100&&failure.status<=599?{httpStatus:failure.status}:{}),
    ...(typeof failure?.requestId==='string'&&failure.requestId?{providerRequestHash:createHash('sha256').update(failure.requestId).digest('hex').slice(0,20)}:{}),
    ...(Number.isFinite(failure?.providerRetryAfterMs)&&failure.providerRetryAfterMs>=0?{providerRetryAfterMs:Math.min(failure.providerRetryAfterMs,86400000)}:{})};
}
function snapshotGrowthUsage(state,selection,extra){
  if(typeof state.snapshot==='function')return state.snapshot(extra);
  return {provider:selection.provider,model:selection.model,calls:state.calls??0,...Object.fromEntries(TOKEN_KEYS.map(k=>[k,state[k]||null])),...extra};
}
function recordGrowthUsage(state,usage){if(!usage)return;if(typeof state.record==='function')state.record(usage);else for(const k of TOKEN_KEYS)if(typeof usage[k]==='number')state[k]=(state[k]??0)+usage[k];}
export async function callGrowthModel({webCtx,selection,system,input,maxTokens,signal=null,state,stage,includeOwnerRules=true}){
  const llm=webCtx?.get?.('llm');let usage=null,finish=null,recorded=false,phase='prepare',chunks=0,textChars=0,physicalAdmission=false;const started=Date.now();
  try{
    if(!llm||typeof llm.prepareCall!=='function'){const e=Error('native LLM unavailable');e.code='LLM_UNAVAILABLE';throw e;}
    signal?.throwIfAborted?.();
    // Only the request's opaque routing metadata is new; keep the chosen
    // provider/model, effort and original bounded completion budget.
    const config={provider:selection.provider,model:selection.model,maxTokens,...(selection.reasoningEffort?{reasoningEffort:selection.reasoningEffort}:{})};
    if(!state.transportSessionId)Object.defineProperty(state,'transportSessionId',{value:'zy-growth-'+randomUUID(),enumerable:false});
    const call=await llm.prepareCall(config,signal);
    const callId=randomUUID();phase='admission';await admitGrowthModelCall(webCtx,selection,callId,state.growthRunId);state.calls=(state.calls??0)+1;physicalAdmission=true;
    phase='stream';const message={id:callId,role:'user',content:[{type:'text',text:typeof input==='string'?input:JSON.stringify(input)}]};
    let text='';
    for await(const chunk of call.stream({...call.config,sessionId:state.transportSessionId,purpose:GROWTH_AUX_PURPOSE,...(signal?{signal}:{}),system:system+(includeOwnerRules?(webCtx?.get?.('zyOwnerPolicy')?.context?.()??''):''),messages:[message]})){
      signal?.throwIfAborted?.();chunks++;if(chunk.type==='text-delta'&&typeof chunk.text==='string'){text+=chunk.text;textChars+=chunk.text.length;}
      else if(chunk.type==='usage'&&chunk.usage)usage=chunk.usage;
      else if(chunk.type==='finish')finish=chunk.reason;
    }
    recordGrowthUsage(state,usage);recorded=true;
    if(!finish?.kind){
      const e=Error('growth-stream-truncated');e.nativeFailure={code:'TRANSPORT',message:'missing terminal stream event'};e.truncated=true;throw e;
    }
    if(finish.kind!=='stop'&&finish.kind!=='max-tokens'){
      const e=Error('growth-model-finish');e.nativeFailure=finish.failure??{code:String(finish.kind).toUpperCase()};throw e;
    }
    return {text,usage,finishKind:finish?.kind??null};
  }catch(caught){
    if(!recorded)recordGrowthUsage(state,usage);
    const aborted=Boolean(signal?.aborted||caught?.name==='AbortError');
    const source=caught?.nativeFailure??caught;const diagnostic={...safeGrowthDiagnostic(source,`${stage??'growth'}.${phase}`,selection,maxTokens),
      chunks,textChars,usagePresent:!!usage,elapsedMs:Math.max(0,Date.now()-started),physicalAdmission,
      ...(caught?.truncated?{category:'stream-truncated'}:{}),
      ...(phase==='admission'&&caught?.code==='growth-model-not-authorized'?{category:'budget-admission-rejected',admissionReason:caught.admissionReason??'not-authorized'}:{}),
      recovery:physicalAdmission?'no-automatic-retry-possible-charge':'not-admitted'};
    // Transport may terminate even after syntactically complete JSON.
    // Until native reports a terminal completion, do not publish it.
    // Do not persist the provider body, prompt, headers, key, endpoint or raw
    // upstream identifier. INVALID_REQUEST is terminal for this run: there is
    // no implicit retry, altered reasoning, or provider fallback.
    const label=diagnostic.category==='missing-transport-session'?'供应商缺少会话路由标识':diagnostic.category==='request-too-large'?'供应商拒绝过大的请求':'模型调用未正常结束';
    const error=new Error(phase==='admission'&&caught?.code==='growth-model-not-authorized'?'该后台模型没有当前用途授权、授权已撤回或额度已达上限；请在主人模型授权中核对。':`${label}（${diagnostic.code}）`);
    if(aborted)error.name='AbortError';error.code=phase==='admission'&&caught?.code==='growth-model-not-authorized'?caught.code:diagnostic.code;
    error.zyUsage=snapshotGrowthUsage(state,selection,{failed:true,finishKind:finish?.kind??null,diagnostic,...(aborted?{aborted:true}:{})});throw error;
  }
}
