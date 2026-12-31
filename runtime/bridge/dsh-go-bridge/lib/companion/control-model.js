// Only host-approved free or explicitly metered candidates. Never infer cost
// from a provider name, and never change either existing Chat or Work.
/** Legacy host route without a grant id authorized the native implicit
 * default as well as its explicit effort list. New owner grants are exact:
 * 'default' cannot authorize a different explicitly chosen effort. */
export function routeAllowsSelection(route,selection){
 if(!route||!selection||route.provider!==selection.provider||route.model!==selection.model||
   !(route.free===true||route.meteredGrant===true)||!Array.isArray(route.efforts))return false;
 const effort=selection.reasoningEffort;
 if(effort===undefined||effort===null)return route.efforts.includes('default')||!route.grantId;
 return route.efforts.includes(effort)||(!route.grantId&&route.efforts.includes('default'));
}
/** The same non-invoking readiness resolver used by capability projection
 * and actual research admission. A stale approved route must not prevent
 * another explicitly approved, usable route from being checked. */
export async function resolveAnalysisSelection(llm,routes,depth='normal'){
  if(typeof llm?.resolveModelInfo!=='function'||typeof llm?.resolveCallConfig!=='function'||!Array.isArray(routes))return {ok:false,reason:'native-model-unavailable'};
  let approved=0,unresolved=0;
  for(const route of routes){
    if((route.free!==true&&route.meteredGrant!==true)||!route.provider||!route.model||!Array.isArray(route.efforts))continue;
    approved++;
    const {provider,model}=route;
    try{
      const info=await llm.resolveModelInfo(provider,model);
      const available=info?.reasoning?.efforts?.map(e=>e.id)??[];
      const preferences=depth==='deep'?['high','medium','low']:['low','medium','off'];
      const effort=preferences.find(id=>available.includes(id)&&route.efforts.includes(id));
      if(!effort&&!route.efforts.includes('default')){unresolved++;continue;}
      const selection={provider,model,...(effort?{reasoningEffort:effort}:{})};
      await llm.resolveCallConfig(selection);
      return {ok:true,selection};
    }catch{unresolved++;}
  }
  return {ok:false,reason:approved===0?'no-approved-analysis-route':unresolved?'approved-model-unavailable':'no-resolved-analysis-route'};
}
export async function selectAnalysis(agent,routes,depth){
  const llm=(agent.loopCtx??agent.ctx).get('llm');
  const actual=await resolveAnalysisSelection(llm,routes,depth);
  if(!actual.ok){const e=new Error(actual.reason);e.code='research_route_unavailable';throw e;}
  agent.model.select(actual.selection);return actual.selection;
}

// Resolve outside the turn. DSH fixes its selection synchronously just after
// inbox/claimed; a late lookup must never change a subsequent turn.
export async function chatCandidates(llm, routes) {
  const choices=[];
  for (const route of routes) {
    if (!(route.free===true || route.meteredGrant===true) || !Array.isArray(route.efforts)) continue;
    const {provider,model}=route;
    try {
      const info=await llm.resolveModelInfo(provider,model);
      for (const {id} of info.reasoning?.efforts??[]) {
        if (!route.efforts.includes(id)) continue;
        const selection={provider,model,reasoningEffort:id};
        await llm.resolveCallConfig(selection);
        choices.push({selection,free:route.free===true});
      }
    } catch { /* An unresolved adapter supplies no further choices. */ }
  }
  return choices.sort((a,b)=>Number(b.free)-Number(a.free));
}

function same(a,b) {
  return a && b && a.provider===b.provider && a.model===b.model && a.reasoningEffort===b.reasoningEffort;
}

export function selectChatTurn(agent,message,choices,policy) {
  const source=message.source;
  // A manual selection is the user's effective model/effort, not a hint.
  // In automatic effort mode only an authenticated, fresh owner turn may
  // select within the already selected model and its authorized effort list.
  // A plugin completion/review and explicit steering are not new choices.
  if (policy.autoReasoning!==true || !choices.length ||
      source?.kind!=='user' || !source.rpcId ||
      (source.principal!==undefined && source.principal?.kind!=='owner')) return;
  const current=agent.model.current();
  if (!current) return;
  const text=message.content.filter(c=>c.type==='text').map(c=>c.text).join('\n').trim();
  if (!text || /^补充[：:]/u.test(text)) return;
  const fast=/快答|简答|简单说|不必深入|不要深入/u.test(text);
  const deep=!fast && (/深入|详细分析|逐步推理/u.test(text) ||
    text.length>=400 || message.content.some(c=>c.type!=='text'));
  // In auto mode respect explicit speed/depth preferences; never choose an
  // unverified 'off' as the default, and never silently change models.
  const order=deep?['ultra','xhigh','high','medium','low']:fast?['low','medium']:['low','medium'];
  const permitted=choices.filter(({selection:s})=>s.provider===current.provider && s.model===current.model);
  const tier=permitted.filter(c=>c.free===permitted[0]?.free);
  const choice=order.map(level=>tier.find(c=>c.selection.reasoningEffort===level)).find(Boolean);
  if (!choice || same(choice.selection,current) ||
      policy.allowChat?.(source.rpcId,choice.selection)!==true) return;
  agent.model.select(choice.selection);
  return ()=>{
    if (same(agent.model.current(),choice.selection)) agent.model.select(current);
  };
}

/**
 * Apply an EXPLICIT already-approved selection as the native per-task model config for one
 * restricted Work session. Trusted in-process callers only (never HTTP input). The selection
 * must be covered by the current approved route list (free or meteredGrant), its effort must
 * be available and approved, and resolveCallConfig must pass; otherwise it throws with a
 * clear reason and issues no model request. It only selects on this session's agent (no host
 * default change, no silent switch to another provider/model).
 */
export function canonicalDispatchSelection(value) {
  const modelId = /^[A-Za-z0-9._:/-]{1,120}$/;
  const effortId = /^[A-Za-z0-9_-]{1,40}$/;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !['provider','model','reasoningEffort'].includes(k)) ||
      typeof value.provider !== 'string' || !modelId.test(value.provider) ||
      typeof value.model !== 'string' || !modelId.test(value.model) ||
      (value.reasoningEffort !== undefined && (typeof value.reasoningEffort !== 'string' || !effortId.test(value.reasoningEffort) || value.reasoningEffort === 'default')))
    throw Error('Invalid dispatch selection');
  return {provider:value.provider,model:value.model,...(value.reasoningEffort===undefined?{}:{reasoningEffort:value.reasoningEffort})};
}

/** Initial Chat dispatch keeps exact effort/default, never guesses another
 * effort. All same-model grants are considered independently. */
export function dispatchRoute(routes, selection) {
  return (Array.isArray(routes)?routes:[]).find(r=>r?.provider===selection.provider && r?.model===selection.model &&
    (r.free===true||r.meteredGrant===true) && Array.isArray(r.efforts) &&
    (selection.reasoningEffort===undefined ? (r.efforts.includes('default')||!r.grantId) : r.efforts.includes(selection.reasoningEffort)));
}

export async function resolveDispatchSelection(llm,routes,value) {
  const selection=canonicalDispatchSelection(value);
  if(!dispatchRoute(routes,selection))throw Error('Exact model or reasoning effort not approved');
  if(typeof llm?.resolveModelInfo!=='function'||typeof llm?.resolveCallConfig!=='function')throw Error('Native model resolver unavailable');
  const info=await llm.resolveModelInfo(selection.provider,selection.model);
  if(!info||selection.reasoningEffort!==undefined&&!info.reasoning?.efforts?.some(e=>e.id===selection.reasoningEffort))
    throw Error('Requested reasoning effort unavailable');
  await llm.resolveCallConfig(selection);
  return selection;
}

/** Resolve the native NEW-session default before any reservation, session or
 * model call exists. An absent/default effort may be pinned to the single
 * owner-approved exact effort on that very same model. An explicit native
 * effort, ambiguity, another provider/model, or unresolved route is not
 * silently changed. The returned selection is a per-worker execution choice. */
export async function resolveWorkDefault(llm,routes,value) {
  let current;
  try{current=canonicalDispatchSelection(value);}catch{return {ok:false,reason:'work-default-unverified'};}
  const attempt=async selection=>{
    try{return await resolveDispatchSelection(llm,routes,selection);}catch{return null;}
  };
  const exact=await attempt(current);
  if(exact)return {ok:true,selection:exact,source:'native-default'};
  if(current.reasoningEffort!==undefined)return {ok:false,reason:'work-default-effort-not-approved'};
  const candidates=[...new Set((Array.isArray(routes)?routes:[]).filter(r=>r?.provider===current.provider&&r?.model===current.model&&
    (r.free===true||r.meteredGrant===true)).flatMap(r=>Array.isArray(r.efforts)?r.efforts:[]).filter(e=>e!=='default'))];
  if(candidates.length!==1||!['off','low'].includes(candidates[0]))return {ok:false,reason:'work-selection-required'};
  const selection=await attempt({...current,reasoningEffort:candidates[0]});
  return selection?{ok:true,selection,source:'owner-approved-exact-effort'}:{ok:false,reason:'work-model-unavailable'};
}

export async function applyApprovedSelection(agent, routes, selection, {exact=false}={}) {
  const llm = (agent.loopCtx ?? agent.ctx).get('llm');
  if(exact){
    const resolved=await resolveDispatchSelection(llm,routes,selection);
    agent.model.select(resolved);
    if(!same(agent.model.current(),resolved))throw Error('Native selected model differs from approved selection');
    return resolved;
  }
  if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string')
    throw Error('No approved analysis selection was provided');
  const matching = (Array.isArray(routes) ? routes : []).filter(r => r && r.provider === selection.provider &&
    r.model === selection.model && (r.free === true || r.meteredGrant === true) && Array.isArray(r.efforts));
  if (!matching.length) throw Error('Selected model is not in the approved route list or authorization was revoked');
  const info = await llm.resolveModelInfo(selection.provider, selection.model);
  const available = info?.reasoning?.efforts?.map(e => e.id) ?? [];
  let effort = selection.reasoningEffort;
  if (effort !== undefined) {
    if (!available.includes(effort) || !matching.some(r=>r.efforts.includes(effort)))
      throw Error('Requested reasoning effort is not approved or unavailable');
  } else {
    // Exact new grants may authorize native default. Keep the former
    // preference fallback only for old routes that do not represent grants.
    const old=matching.filter(r=>!r.grantId);
    if(matching.some(r=>r.grantId&&r.efforts.includes('default')))effort=undefined;
    else {
      effort = ['low', 'medium', 'off'].find(id => available.includes(id) && old.some(r=>r.efforts.includes(id)));
      if (!effort && !old.some(r=>r.efforts.includes('default'))) throw Error('No approved reasoning effort is available for the selected model');
    }
  }
  const resolved = { provider:selection.provider, model:selection.model, ...(effort ? { reasoningEffort: effort } : {}) };
  await llm.resolveCallConfig(resolved);
  agent.model.select(resolved);
  return resolved;
}
