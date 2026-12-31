// Shared native public search routing. Caller authority validates the actual
// public purpose before entering this boundary; this module never derives
// permission from model-supplied provider names or search-result content.
import {searchProviderOnce} from './public-search-providers.js';
import {relevant} from './search-relevance.js';
import {safePublicValue,containsPrivateReference} from './public-web-policy.js';
const IDS=['exa-mcp','tavily-keyless','bing-rss','searxng'];
const OUTCOMES=new Set(['returned','empty','rate_limited','unavailable','unauthorized','invalid_response','timeout','cancelled']);
const known=values=>Array.isArray(values)?[...new Set(values.filter(id=>IDS.includes(id)))]:[];
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{
 if(signal?.aborted)return reject(signal.reason);
 const finish=()=>{signal?.removeEventListener('abort',abort);resolve();};
 const t=setTimeout(finish,ms),abort=()=>{clearTimeout(t);signal?.removeEventListener('abort',abort);reject(signal.reason);};
 signal?.addEventListener('abort',abort,{once:true});
});
export function selectedSearchRoutes(budget,policy){
 let status;try{status=budget?.searchStatus?.();}catch{}
 const allowed=known(status?.allowedProviders??budget?.searchProviders??(budget?.searchProvider?[budget.searchProvider]:[]));
 const defaults=known(status?.defaultProviders??budget?.searchDefaults??(budget?.searchProvider?[budget.searchProvider]:allowed));
 let owner;try{owner=policy?.snapshot?.()?.searchProviders;}catch{}
 const selected=known(Array.isArray(owner)?owner:defaults).filter(id=>allowed.includes(id));
 return {allowedProviders:allowed,defaultProviders:defaults.filter(id=>allowed.includes(id)),selectedProviders:selected,
   states:Array.isArray(status?.states)?status.states.filter(s=>allowed.includes(s.provider)):allowed.map(provider=>({provider,state:'unknown',lastOutcome:null,observedAt:null,retryAt:null})),
   remainingInWindow:status?.remainingInWindow??null,nextAllowedAt:status?.nextAllowedAt??null,
   stopped:status?.stopped===true,available:budget?.available!==false&&status?.available!==false&&typeof budget?.search==='function'};
}
export function searchReadiness(budget,policy){
 const routes=selectedSearchRoutes(budget,policy);
 if(policy?.blocked?.('search'))return {...routes,state:'not-authorized',reason:'owner-disabled'};
 if(!routes.selectedProviders.length)return {...routes,state:'not-authorized',reason:'no-approved-provider'};
 if(!routes.available)return {...routes,state:'unavailable',reason:'ledger-unavailable'};
 if(routes.stopped)return {...routes,state:'not-authorized',reason:'budget-stopped'};
 if(routes.remainingInWindow===0)return {...routes,state:'unavailable',reason:'local-search-window-exhausted'};
 const active=routes.states.filter(s=>routes.selectedProviders.includes(s.provider));
 if(active.length&&active.every(s=>s.state==='rate-limited'))return {...routes,state:'unavailable',reason:'provider-rate-limited'};
 if(active.some(s=>s.state==='candidates-returned'))return {...routes,state:'available',reason:null,verification:'candidates-only'};
 if(active.length&&active.every(s=>s.state==='unauthorized'))return {...routes,state:'unavailable',reason:'provider-access-restricted'};
 if(active.length&&active.every(s=>['unauthorized','rate-limited','timeout','unavailable','invalid_response'].includes(s.state)))return {...routes,state:'unavailable',reason:'no-responsive-approved-provider'};
 if(active.some(s=>s.state==='unknown'))return {...routes,state:'unknown',reason:'provider-not-yet-verified'};
 return {...routes,state:'unknown',reason:'no-recent-relevant-candidates'};
}
// Only return bounded, canonical public destinations. Adapter already
// validates; this is also the common contract boundary for all consumers.
function candidates(input){
 const seen=new Set(),out=[];
 for(const s of (Array.isArray(input)?input:[])){
  let url;try{url=new URL(s?.url);}catch{continue;}
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.href.length>400||
    !url.hostname.includes('.')||/(?:^|\.)(?:localhost|local|internal|lan|home|onion)$/i.test(url.hostname)||
    /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)||url.hostname.startsWith('['))continue;
  // Auth/session-bearing links are not public results, even if the query was.
  if([...url.searchParams.keys()].some(k=>/token|secret|password|auth|session|api.?key|credential/i.test(k)))continue;
  url.hash='';if(seen.has(url.href))continue;seen.add(url.href);
  const title=String(s.title??'').trim().slice(0,160),summary=String(s.summary??s.snippet??'').trim().slice(0,2000);
  if(!title)continue;
  out.push({url:url.href,title,summary,...(typeof s.engine==='string'?{engine:s.engine.slice(0,60)}:{}),
    ...(typeof s.publishedDate==='string'?{publishedDate:s.publishedDate.slice(0,64)}:{}),
    ...(typeof s.feedDate==='string'?{feedDate:s.feedDate.slice(0,64)}:{})});
  if(out.length>=10)break;
 }
 return out;
}
const deadline=(signal,ms)=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);
async function admitAttempt(budget,id,requestId,signal,allow){
 const admit=async()=>typeof budget.searchAdmission==='function'?await budget.searchAdmission(requestId,id):
   await budget.search(requestId,id)===true?{ok:true}:{ok:false,reason:'budget-denied'};
 let result=await admit();
 // Waiting on our own minimum gap is not another physical request. Never
 // wait through an actual exhausted window or upstream rate-limit.
 if(result?.ok!==true&&result?.reason==='min_gap'&&Number.isSafeInteger(result.retryAfterMs)&&result.retryAfterMs<=2200){
   await sleep(result.retryAfterMs+20,signal);signal.throwIfAborted();
   if(!await allow())return {ok:false,reason:'owner-revoked'};
   result=await admit();
 }
 return result??{ok:false,reason:'budget-denied'};
}
export async function routedPublicSearch({budget,policy,query,signal,requestId='public-search',origin,maxAttempts=3,provider,
  allow=()=>true,request=fetch,adapter=searchProviderOnce,timeoutMs=18000}){
 const callSignal=deadline(signal,timeoutMs);const attempts=[];
 const base=selectedSearchRoutes(budget,policy);
 const list=provider&&provider!=='auto'?base.selectedProviders.filter(id=>id===provider):base.selectedProviders;
 const finish=(kind,sources=[],extra={})=>({kind,ok:['ok','weak_results','no_results'].includes(kind),sources,attempts,...extra});
 if(!base.available)return finish('unavailable',[],{reason:'ledger-unavailable'});
 if(base.stopped||!list.length)return finish('unauthorized',[],{reason:base.stopped?'budget-stopped':'provider-not-authorized'});
 if(policy?.blocked?.('search')&&origin?.manualWork!==true)return finish('unauthorized',[],{reason:'owner-disabled'});
 if(typeof query!=='string'||query.trim().length<2||query.length>120||!safePublicValue(query)||containsPrivateReference(query)||/https?:\/\//i.test(query))return finish('invalid_query');
 if(origin?.searchRateLimited)return finish('rate_limited',[],{reason:'turn-budget-denied'});
 let weak=[],bestProvider=null,observedEmpty=false,observedUnmatched=false,providerLimited=false,transport=null;
 for(const id of list){
  if(callSignal.aborted)break;
  if(attempts.length>=Math.min(3,maxAttempts))break;
  if(origin&&origin.searchCount>=maxAttempts)return weak.length?finish('weak_results',candidates(weak),{reason:'turn-limit',provider:bestProvider}):finish('rate_limited',[],{reason:'turn-limit'});
  // Recheck owner route selection/authority before each new query, including
  // after waiting on local pacing. Revocation never authorizes fallback.
  if(!await allow()||!selectedSearchRoutes(budget,policy).selectedProviders.includes(id))return finish('unauthorized',[],{reason:'owner-revoked'});
  if(callSignal.aborted)break;
  // Concurrent native tool calls share this turn. Reserve the local turn
  // slot before the async ledger/authorization boundary, then charge only
  // actual ledger admission. This prevents racing fallbacks from each
  // observing the same remaining turn allowance.
  if(origin&&(Number(origin.searchCount||0)+Number(origin.searchPending||0)>=maxAttempts))
    return weak.length?finish('weak_results',candidates(weak),{reason:'turn-limit',provider:bestProvider}):finish('rate_limited',[],{reason:'turn-limit'});
  if(origin)origin.searchPending=Number(origin.searchPending||0)+1;
  let admission;
  try{
    admission=await admitAttempt(budget,id,requestId,callSignal,async()=>await allow()&&selectedSearchRoutes(budget,policy).selectedProviders.includes(id)).catch(()=>({ok:false,reason:'cancelled'}));
    if(origin&&admission.ok===true)origin.searchCount=Number(origin.searchCount||0)+1;
  }finally{if(origin)origin.searchPending=Math.max(0,Number(origin.searchPending||0)-1);}
  if(admission.ok!==true){
   attempts.push({provider:id,kind:'not_sent',reason:admission.reason});
   if(admission.reason==='provider_cooldown'){providerLimited=true;continue;}
   const denial=['owner-revoked','emergency_stop','provider_mismatch'].includes(admission.reason)?'unauthorized':admission.reason==='ledger_unavailable'?'unavailable':admission.reason==='cancelled'?'cancelled':'rate_limited';
   if(origin&&denial==='rate_limited')origin.searchRateLimited=true;
   return weak.length&&denial==='rate_limited'?finish('weak_results',weak,{provider:bestProvider,reason:'fallback-not-admitted'}):finish(denial,[],{reason:admission.reason});
  }
  if(callSignal.aborted)return finish(signal?.aborted?'cancelled':'timeout');
  if(!await allow()||!selectedSearchRoutes(budget,policy).selectedProviders.includes(id))return finish('unauthorized',[],{reason:'owner-revoked'});
  let response;
  try{response=await adapter(id,query,callSignal,request,{timeoutMs:Math.min(timeoutMs,9000)});}
  catch(error){response={kind:callSignal.aborted||error?.name==='TimeoutError'?'timeout':'unavailable',sources:[]};}
  const kind=OUTCOMES.has(response?.kind)?response.kind:'invalid_response';
  let sources=kind==='returned'?candidates(response.sources).map(s=>({...s,engine:s.engine??id})):[];
  const ranked=relevant(query,sources);
  let outcome=kind;
  if(kind==='returned'){
   if(!sources.length)outcome='invalid_response';
   else if(!ranked.sources.length)outcome='irrelevant';
   else if(ranked.weak)outcome='weak_results';
  }
  try{budget.observeSearch?.(id,outcome,kind==='rate_limited'?response?.retryAfterMs:undefined);}catch{}
  attempts.push({provider:id,kind:outcome,returned:sources.length,matched:ranked.sources.length,...(Number.isInteger(response?.status)?{status:response.status}:{}),...(Number.isInteger(response?.physicalRequests)?{physicalRequests:response.physicalRequests}:{}),...(Number.isInteger(response?.searchRequests)?{searchRequests:response.searchRequests}:{})});
  if(!await allow()||!selectedSearchRoutes(budget,policy).selectedProviders.includes(id))return finish('unauthorized',[],{reason:'owner-revoked'});
  if(outcome==='returned'&&!ranked.weak&&ranked.sources.length)return finish('ok',ranked.sources,{provider:id,quality:'related-candidates'});
  if(ranked.sources.length){weak=[...weak,...ranked.sources];if(!bestProvider)bestProvider=id;observedUnmatched=true;}
  else if(kind==='returned'&&sources.length){
   observedUnmatched=true;
   // Semantic indexes can return a source in another language. Preserve at
   // most two clearly labelled leads for a subsequent actual owner-authorized
   // read, never claim relevance from HTTP or provider rank alone.
   const cjk=/\p{Script=Han}/u.test(query),other=sources.filter(s=>cjk!==/\p{Script=Han}/u.test(s.title+' '+s.summary));
   if(id!=='bing-rss'&&other.length){weak=[...weak,...other.slice(0,2)];bestProvider??=id;}
  }
  if(kind==='empty')observedEmpty=true;
  if(kind==='rate_limited')providerLimited=true;
  if(['unavailable','timeout','unauthorized','invalid_response'].includes(kind))transport=kind;
 }
 if(callSignal.aborted)return finish(signal?.aborted?'cancelled':'timeout');
 if(weak.length)return finish('weak_results',candidates(weak).slice(0,4),{provider:bestProvider,quality:'unverified-leads'});
 if(observedUnmatched)return finish('irrelevant_results',[],{reason:'no-relevant-candidate'});
 if(observedEmpty)return finish('no_results',[],{reason:'provider-empty'});
 if(providerLimited)return finish('provider_rate_limited',[],{reason:'upstream-rate-limited'});
 if(transport==='unauthorized')return finish('provider_access_restricted',[],{reason:'upstream-access-restricted'});
 return finish(transport??'unavailable');
}
