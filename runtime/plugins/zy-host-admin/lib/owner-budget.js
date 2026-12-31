// UI adapter only. All model grants/counters remain in the existing owner
// budget service. Never expose provider config, credentials, URLs or balance.
export const OWNER_BUDGET_PATH = '/v1/owner-budget';
export const OWNER_BUDGET_GRANT = 'owner-budget.grant';
export const OWNER_BUDGET_REVOKE = 'owner-budget.revoke';
export const OWNER_BUDGET_ACTIONS = [OWNER_BUDGET_GRANT, OWNER_BUDGET_REVOKE];
export const OWNER_BUDGET_PURPOSES = ['work','work-fallback','growth'];
const DAY = 86400000;
const validRevision = n => Number.isSafeInteger(n) && n>=0;
const safeId = s => typeof s==='string' && /^[A-Za-z0-9_.:/-]{1,200}$/.test(s) &&
  !/^(?:sk-|bearer|token[:/]|key[:/])/i.test(s) && !s.includes('://');
const grantId = s => typeof s==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const effort = s => typeof s==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(s);
function selection(value, strict=false) {
  if(!value||typeof value!=='object'||Array.isArray(value)||!safeId(value.provider)||!safeId(value.model)||
    (value.reasoningEffort!==undefined&&!effort(value.reasoningEffort))||
    (strict&&Object.keys(value).some(k=>!['provider','model','reasoningEffort'].includes(k))))return null;
  return {provider:value.provider,model:value.model,...(value.reasoningEffort===undefined?{}:{reasoningEffort:value.reasoningEffort})};
}
const sameSelection = (a,b)=>a?.provider===b?.provider&&a?.model===b?.model&&a?.reasoningEffort===b?.reasoningEffort;
function parseBudget(data) {
  if(data?.v!==1||data.available!==true||!validRevision(data.revision)||typeof data.stopped!=='boolean'||
    !Array.isArray(data.grants)||data.grants.length>1000)return null;
  const legacy=data.legacy;
  if(!legacy||!safeId(legacy.provider)||!safeId(legacy.model)||legacy.costClass!=='legacy-metered'||
    !Array.isArray(legacy.efforts)||legacy.efforts.length>64||legacy.efforts.some(v=>!effort(v)))return null;
  const ids=new Set(),grants=[];
  for(const g of data.grants){
    const picked=selection(g?.selection);
    if(!grantId(g?.id)||ids.has(g.id)||!picked||!OWNER_BUDGET_PURPOSES.includes(g.purpose)||
      !['approved','revoked','expired'].includes(g.status)||!Number.isSafeInteger(g.expiresAt)||g.expiresAt<=0||
      !Number.isSafeInteger(g.maxCallsPerDay)||g.maxCallsPerDay<1||g.maxCallsPerDay>100||
      !validRevision(g.callsToday)||g.costClass!=='owner-approved-metered'||g.verifiedProviderBalance!==false)return null;
    ids.add(g.id);grants.push({id:g.id,selection:picked,purpose:g.purpose,status:g.status,expiresAt:g.expiresAt,
      maxCallsPerDay:g.maxCallsPerDay,callsToday:g.callsToday,costClass:'owner-approved-metered',verifiedProviderBalance:false});
  }
  return {v:1,revision:data.revision,legacy:{provider:legacy.provider,model:legacy.model,efforts:[...new Set(legacy.efforts)],costClass:'legacy-metered'},
    grants,stopped:data.stopped,available:true,...(data.dayTimeZone==='UTC'?{dayTimeZone:'UTC'}:{})};
}
export async function readOwnerBudget(ctx) {
  try {
    const response=await ctx.bridge.get(OWNER_BUDGET_PATH,{timeoutMs:4000});
    const budget=response.status===200?parseBudget(response.data):null;
    return budget?{ok:true,budget}:{ok:false,status:response.status??0};
  } catch{return {ok:false,status:0};}
}

function registry(ctx){try{return ctx.webCtx.get?.('llm')??null;}catch{return null;}}
async function bounded(work,ms=4000){
  let timer;
  try{return await Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('catalog timeout')),ms);timer.unref?.();})]);}
  finally{clearTimeout(timer);}
}
async function providerCatalog(llm,provider){
  const rows=await bounded(()=>llm.listModels(provider));
  if(!Array.isArray(rows))throw Error('model catalog unavailable');
  return [...new Set(rows.filter(m=>m?.provider===provider&&safeId(m.id)&&
    (!Array.isArray(m.inputModalities)||m.inputModalities.includes('text'))).map(m=>m.id))].slice(0,500);
}
export async function readOwnerBudgetCatalog(ctx){
  const llm=registry(ctx);
  if(typeof llm?.listProviders!=='function'||typeof llm.listModels!=='function')return {available:false,providers:[],partial:false};
  try{
    const actual=await bounded(()=>llm.listProviders());
    if(!Array.isArray(actual))return {available:false,providers:[],partial:false};
    const ids=[...new Set(actual.filter(p=>safeId(p?.id)).map(p=>p.id))];
    const rows=await Promise.allSettled(ids.slice(0,32).map(async provider=>({provider,models:await providerCatalog(llm,provider)})));
    const providers=rows.filter(r=>r.status==='fulfilled'&&r.value.models.length).map(r=>r.value);
    return {available:providers.length>0,providers,partial:ids.length>32||rows.some(r=>r.status==='rejected')};
  }catch{return {available:false,providers:[],partial:false};}
}
export async function listedBudgetSelection(ctx,picked){
  const llm=registry(ctx);
  if(typeof llm?.listProviders!=='function'||typeof llm.listModels!=='function')return {ok:false,unavailable:true};
  try{
    const providers=await bounded(()=>llm.listProviders());
    if(!Array.isArray(providers)||!providers.some(p=>p?.id===picked.provider))return {ok:false};
    const models=await providerCatalog(llm,picked.provider);
    if(!models.includes(picked.model))return {ok:false};
    if(picked.reasoningEffort!==undefined){
      if(typeof llm.resolveModelInfo!=='function')return {ok:false,unavailable:true};
      const info=await bounded(()=>llm.resolveModelInfo(picked.provider,picked.model));
      if(!Array.isArray(info?.reasoning?.efforts)||!info.reasoning.efforts.some(e=>e?.id===picked.reasoningEffort))return {ok:false};
    }
    return {ok:true};
  }catch{return {ok:false,unavailable:true};}
}

// Resolve only the selected catalog row, on demand. A large provider
// catalog need not resolve every model or make a generation request.
export async function readOwnerBudgetModelDetails(ctx,provider,model){
  const picked=selection({provider,model},true);
  if(!picked)return {available:false,provider:null,model:null,efforts:[]};
  const unavailable={available:false,...picked,efforts:[]};
  const listed=await listedBudgetSelection(ctx,picked);
  const llm=registry(ctx);
  if(!listed.ok||typeof llm?.resolveModelInfo!=='function')return unavailable;
  try{
    const info=await bounded(()=>llm.resolveModelInfo(provider,model));
    if(!info||typeof info!=='object')return unavailable;
    const raw=info.reasoning?.efforts??[];
    if(!Array.isArray(raw)||raw.length>64||raw.some(e=>!effort(e?.id)))return unavailable;
    return {available:true,...picked,efforts:[...new Set(raw.map(e=>e.id))]};
  }catch{return unavailable;}
}

export function normalizeOwnerBudgetInput(body){
  const base=['action','requestId','expectedRevision','confirm'];
  if(body.confirm!==true||!validRevision(body.expectedRevision))return null;
  if(body.action===OWNER_BUDGET_GRANT){
    const picked=selection(body.selection,true);
    if(!picked||body.confirmProviderCap!==true||!OWNER_BUDGET_PURPOSES.includes(body.purpose)||
      !Number.isSafeInteger(body.maxCallsPerDay)||body.maxCallsPerDay<1||body.maxCallsPerDay>100||
      !Number.isSafeInteger(body.expiresInDays)||body.expiresInDays<1||body.expiresInDays>30||
      Object.keys(body).some(k=>![...base,'selection','purpose','maxCallsPerDay','expiresInDays','confirmProviderCap'].includes(k)))return null;
    return {revision:body.expectedRevision,action:'grant',selection:picked,purpose:body.purpose,maxCallsPerDay:body.maxCallsPerDay,expiresInDays:body.expiresInDays,confirmProviderCap:true};
  }
  if(body.action===OWNER_BUDGET_REVOKE&&grantId(body.grantId)&&Object.keys(body).every(k=>[...base,'grantId'].includes(k)))
    return {revision:body.expectedRevision,action:'revoke',grantId:body.grantId};
  return null;
}
export function ownerBudgetPlan(payload,budget,at=Date.now()){
  const existing=payload.action==='grant'?budget.grants.find(g=>sameSelection(g.selection,payload.selection)&&g.purpose===payload.purpose):null;
  return {payload,beforeIds:budget.grants.map(g=>g.id),existingGrantId:existing?.id??null,startedAt:at};
}
// Native CAS revision proves a single administrative mutation. The grant ID
// is native-generated and stable for selection+purpose; after response loss
// identify that exact existing/new grant, never by mutable usage counters.
export function reconcileOwnerBudget(plan,budget,at=Date.now()){
  const p=plan?.payload;
  if(!p||!validRevision(p.revision)||!Array.isArray(plan.beforeIds)||!Number.isFinite(plan.startedAt))return {kind:'unknown'};
  if(budget.revision===p.revision)return {kind:'retry'};
  if(budget.revision!==p.revision+1)return {kind:'unknown'};
  let found;
  if(p.action==='grant'){
    const matched=budget.grants.filter(g=>sameSelection(g.selection,p.selection)&&g.purpose===p.purpose);
    if(matched.length!==1)return {kind:'unknown'};
    const g=matched[0];
    const added=budget.grants.filter(g=>!plan.beforeIds.includes(g.id));
    if(plan.existingGrantId ? g.id!==plan.existingGrantId||added.length!==0 : added.length!==1||added[0].id!==g.id)return {kind:'unknown'};
    if(!['approved','expired'].includes(g.status)||!sameSelection(g.selection,p.selection)||g.purpose!==p.purpose||
      g.maxCallsPerDay!==p.maxCallsPerDay||g.expiresAt<plan.startedAt+p.expiresInDays*DAY-1000||
      g.expiresAt>at+p.expiresInDays*DAY+1000)return {kind:'unknown'};
    found=g;
  }else if(p.action==='revoke'){
    const g=budget.grants.find(g=>g.id===p.grantId);
    if(!plan.beforeIds.includes(p.grantId)||g?.status!=='revoked')return {kind:'unknown'};
    found=g;
  }else return {kind:'unknown'};
  return {kind:'done',result:{revision:budget.revision,grantId:found.id,status:found.status,verified:true}};
}
