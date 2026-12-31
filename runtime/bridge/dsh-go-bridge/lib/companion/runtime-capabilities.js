import {searchReadiness} from './search-router.js';
import {resolveAnalysisSelection,resolveDispatchSelection,resolveWorkDefault} from './control-model.js';
import {workModelDirectory} from './control-dispatch-model.js';
const row=(id,state,reason=null,extra={})=>({id,state,available:state==='unknown'?null:state==='available',reason,scope:'current-host',...extra});
const route=(provider,model,reasoningEffort)=>({provider,model,...(typeof reasoningEffort==='string'?{reasoningEffort}:{})});
const cleanSelection=s=>s&&typeof s.provider==='string'&&typeof s.model==='string'?route(s.provider.slice(0,100),s.model.slice(0,160),s.reasoningEffort):null;
const withDeadline=async(fn,ms=1800)=>{let timer;try{return await Promise.race([Promise.resolve().then(fn),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);timer.unref?.();})]);}catch{return null;}finally{clearTimeout(timer);}};
export async function inspectResearchReadiness(ctx,{depth='normal',requestId='capability-readiness',selection}={}){
 try{
  const enabled=ctx.get('zyControlPolicy')?.enabled===true;
  if(!enabled)return {state:'unavailable',reason:'control-disabled'};
  const policy=ctx.get('zyOwnerPolicy');if(policy?.blocked?.('research'))return {state:'not-authorized',reason:'owner-disabled'};
  const budget=ctx.get('zyResearchBudget'),controller=ctx.get('sessionController'),preset=ctx.get('agentPresets'),llm=ctx.get('llm');
  if(!controller?.create||!ctx.get('permissionPresets')||!preset?.list||typeof budget?.routes!=='function'||typeof budget?.reserve!=='function'||!llm?.resolveCallConfig)return {state:'unavailable',reason:'native-research-components-missing'};
  const snap=typeof budget.snapshot==='function'?await budget.snapshot():null;
  if(snap?.stopped===true)return {state:'not-authorized',reason:'budget-stopped'};
  if(snap?.available===false)return {state:'unavailable',reason:'ledger-unavailable'};
  const presets=await withDeadline(()=>preset.list());if(!Array.isArray(presets))return {state:'unknown',reason:'native-preset-unverified'};
  const analysis=presets.find(p=>p.id==='zy-analysis');
  if(!analysis||analysis.broken)return {state:'unavailable',reason:'analysis-preset-unavailable'};
  const routes=await budget.routes(requestId,{purpose:'work'});if(!Array.isArray(routes))return {state:'unknown',reason:'budget-routes-unverified'};
  const actual=await withDeadline(async()=>{
    if(selection!==undefined){
      try{return {ok:true,selection:await resolveDispatchSelection(llm,routes,selection)};}catch{return {ok:false,reason:'no-approved-analysis-route'};}
    }
    return resolveAnalysisSelection(llm,routes,depth);
  });
  if(!actual)return {state:'unknown',reason:'analysis-model-readiness-timeout'};
  if(!actual.ok)return {state:actual.reason==='no-approved-analysis-route'?'not-authorized':'unavailable',reason:actual.reason};
  return {state:snap?'available':'unknown',reason:snap?null:'budget-state-unverified',selection:cleanSelection(actual.selection),routeVerified:true};
 }catch{return {state:'unknown',reason:'native-research-readiness-unverified'};}
}
export async function inspectRuntimeCapabilities(ctx,{routes={},mainChat,ownerPolicy}={}){
 const policy=ownerPolicy??ctx.get('zyOwnerPolicy'),enabled=a=>!policy?.blocked?.(a);
 const items=[];
 const unavailable=(id,reason)=>row(id,'unavailable',reason);
 const scope=(id,truth,reason)=>!enabled(id)?row(id,'not-authorized','owner-disabled'):truth===null?row(id,'unknown',reason):truth?row(id,'available'):unavailable(id,reason);
 let web=ctx.get('web'),http=null;
 try{http=web?.fetchProviders?.get?.('http')?.id??null;}catch{}
 const budget=ctx.get('zyResearchBudget'),budgetSnap=typeof budget?.snapshot==='function'?await withDeadline(()=>budget.snapshot()):null;
 items.push(scope('read',Boolean(http),'http-provider-missing'));
 const sr=searchReadiness(budget,policy);
 items.push(!enabled('search')?row('search','not-authorized','owner-disabled'):!http?unavailable('search','http-provider-missing'):!budgetSnap?row('search','unknown','budget-state-unverified'):row('search',sr.state,sr.reason,{providers:sr.selectedProviders,searchRoutes:sr}));
 const research=await inspectResearchReadiness(ctx);
 items.push(row('research',research.state,research.reason,{configured:research.reason!=='native-research-components-missing',...(research.selection?{selection:research.selection,admission:'per-request'}:{})}));
 let nativeStandard=null;
 try{
  const presets=await withDeadline(()=>ctx.get('agentPresets')?.list?.());
  nativeStandard=Array.isArray(presets)?presets.some(p=>p.id==='standard'&&!p.broken):null;
 }catch{}
 let directory;
 if(enabled('standard-work')&&nativeStandard&&typeof routes.standardWork==='function')directory=await withDeadline(()=>workModelDirectory({budget,llm:ctx.get('llm'),enabled,routes,reserve:budget?.reserve,requestId:'capability-readiness'}));
 const standard=!enabled('standard-work')?row('standard-work','not-authorized','owner-disabled'):nativeStandard===null?row('standard-work','unknown','native-preset-unverified'):!nativeStandard||!ctx.get('permissionPresets')||typeof routes.standardWork!=='function'?unavailable('standard-work','native-work-components-missing'):!directory?row('standard-work','unknown','work-model-readiness-unverified'):directory.available!==true?row('standard-work',directory.reason==='budget-stopped'?'not-authorized':['ledger-unavailable','native-model-or-budget-unavailable'].includes(directory.reason)?'unavailable':'unknown',directory.reason??'work-model-readiness-unverified'):!directory.models?.length?row('standard-work','not-authorized',directory.reason??'no-approved-native-model'):row('standard-work','available',null,{configured:true,selectionRequired:true,admission:'selection-required'});
 if(standard.state==='available'){
  const preflight=await withDeadline(async()=>{
   const approved=await budget.routes('capability-readiness',{purpose:'work'});
   const selection=ctx.get('agentDefaultModel')?.currentSelection?.();
   return resolveWorkDefault(ctx.get('llm'),approved,selection);
  });
  if(preflight?.ok){standard.selectionRequired=false;standard.admission='per-request';standard.selection=cleanSelection(preflight.selection);standard.selectionSource=preflight.source;}
 }
 items.push(standard);
 items.push(!enabled('standard-work')?row('browser-work','not-authorized','owner-disabled'):!routes.browser||routes.browser.enabled===false?unavailable('browser-work','browser-broker-unavailable'):standard.state!=='available'?row('browser-work',standard.state,standard.reason):row('browser-work','available',null,{configured:true,selectionRequired:standard.selectionRequired,admission:standard.admission,...(standard.selection?{selection:standard.selection,selectionSource:standard.selectionSource}:{})}));
 const commands=await withDeadline(()=>routes.commandStatus?.());
 const commandState=['available','unavailable','unknown'].includes(commands?.status)?commands.status:'unavailable';
 const commandReason=commandState==='available'?null:commandState==='unknown'?'isolated-command-not-yet-verified':
   commands?.platform!=='linux'?'isolated-command-platform-unavailable':'isolated-command-runner-unavailable';
 items.push(row('commands',commandState,commandReason,
   {scope:'isolated-scratch',configured:commands?.nativeBinding===true,hostEffects:false,
    ...(Number.isSafeInteger(commands?.verifiedAt)&&commands.verifiedAt>0?{verifiedAt:new Date(commands.verifiedAt).toISOString()}:{}),
    ...(commandState==='available'?{admission:'per-request'}:{})}));
 items.push(row('script-workflows','unavailable','ptc-isolation-unverified',{scope:'model-script',configured:true,hostEffects:false}));
 items.push(scope('memory-search',typeof ctx.get('zyCuratedMemory')?.list==='function','native-memory-unavailable'));
 items.push(scope('space',typeof routes.ownerSpaceServiceFor==='function','native-space-unavailable'));
 items.push(scope('growth',typeof routes.ownerGrowthOperation==='function','native-growth-unavailable'));
 let modelExecution={state:'unknown',source:'unverified'};
 try{
  const p=await mainChat?.get?.({signal:AbortSignal.timeout(1800)});
  const agent=p?.status==='bound'&&mainChat.isCurrent(p)?ctx.get('agents')?.get?.(p.sessionId):null;
  const selection=cleanSelection(agent?.model?.current?.());
  if(selection)modelExecution={state:'selected',source:'native-agent',selection};
 }catch{}
 return {runtimeCapabilities:{v:1,verifiedAt:new Date().toISOString(),items},modelExecution};
}
