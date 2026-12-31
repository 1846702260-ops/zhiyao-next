// Owner-only surface over the single existing zyResearchBudget authority.
// Native catalogue entries are potential models, not model/fee authorization.
// No credentials, provider accounts, raw ledger or call config leave this route.

export async function validateNativeBudgetSelection(llm,selection){
 if(!selection||typeof llm?.listProviders!=='function'||typeof llm.listModels!=='function'||typeof llm.resolveCallConfig!=='function')return false;
 try{
  const providers=await llm.listProviders();
  if(!Array.isArray(providers)||!providers.some(p=>p?.id===selection.provider))return false;
  const models=await llm.listModels(selection.provider);
  if(!Array.isArray(models)||!models.some(m=>m?.id===selection.model))return false;
  if(selection.reasoningEffort!==undefined){
    if(typeof llm.resolveModelInfo!=='function')return false;
    const info=await llm.resolveModelInfo(selection.provider,selection.model);
    if(!info?.reasoning?.efforts?.some(e=>e?.id===selection.reasoningEffort))return false;
  }
  await llm.resolveCallConfig(selection); // never return the resolved credentials/config
  return true;
 }catch{return false;}
}

export async function ownerBudgetRoute({webCtx,req,res,isOwner,send,readBody}){
 if(!isOwner)return send(res,403,{error:'denied'});
 const budget=webCtx?.get?.('zyResearchBudget');
 if(typeof budget?.snapshot!=='function'||typeof budget?.update!=='function')
   return send(res,503,{v:1,available:false,error:'owner_budget_unavailable'});
 try{
  if(req.method==='GET'){const view=budget.snapshot();return view?.available===false?send(res,503,{v:1,available:false,error:'budget_state_unavailable'}):send(res,200,view);}
  if(req.method!=='POST')return send(res,405);
  if(req.headers?.['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json')return send(res,415,{error:'json-required'});
  const input=JSON.parse((await readBody(req,16384)).toString('utf8'));
  const next=await budget.update(input,selection=>validateNativeBudgetSelection(webCtx.get('llm'),selection));
  return send(res,200,next);
 }catch(error){
  // Error text from native model adapters may contain endpoint/auth details.
  // Only a stable, harmless service code is sent to the user interface.
  const code=String(error?.code??'');
  if(code==='stale')return send(res,409,{error:'stale'});
  if(code==='model-unavailable')return send(res,409,{error:'model-unavailable'});
  if(code==='capacity')return send(res,409,{error:'capacity'});
  if(code==='invalid'||error instanceof SyntaxError)return send(res,400,{error:'invalid'});
  if(error?.status===413)return send(res,413,{error:'body-too-large'});
  return send(res,503,{v:1,available:false,error:'budget_state_unavailable'});
 }
}
