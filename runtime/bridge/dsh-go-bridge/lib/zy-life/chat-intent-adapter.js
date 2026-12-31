// Adapt owner-local five-page services to the shared native intent authority.
// No separate persistence, model, approval route, or source-content copy.
// Existing transactional services remain authoritative for actual mutations.
export const failedIntent=(kind,message,extra={})=>({ok:false,code:kind,kind,message,...extra});

export async function resumeToolIntent(proof,args,namespace,toolName){
  if(typeof proof.resume!=='function'){
    return args.intentId?failedIntent('owner_intent_unavailable','当前无法核实该待确认意图。未执行。'):{ok:true,args};
  }
  const result=await proof.resume(namespace+'.'+args.action,{intentId:args.intentId,ownerIntent:args.ownerIntent,toolName});
  if(result?.ok&&result.args?.action===args.action){
    // Use original frozen actual native tool-call arguments. Never recompose
    // generated source/records from a short confirmation or copy model's new
    // mutation fields. Confirmation fields are new; business fields are old.
    const {ownerIntent:_oldOwnerIntent,intentId:_oldIntentId,...frozen}=result.args;
    return {ok:true,args:{...frozen,ownerIntent:args.ownerIntent,intentId:result.intentId},resumed:true};
  }
  if(!args.intentId&&result?.kind==='no_pending_intent')return {ok:true,args};
  return failedIntent(result?.kind??'owner_intent_unavailable',result?.message??'不能核实为同一实际待确认操作，未执行；请核对主人当前意图。');
}

export async function startToolIntent(proof,action,options,legacyRequestId){
  if(typeof proof.authorize!=='function'){
    // This compatibility branch exists for internal deterministic service
    // contract fixtures (native Chat always supplies a live authority).
    // It does not create a pending grant, infer cross-turn authorization,
    // or accept an unverified intent ID.
    return options.direct&&!options.intentId
      ?{ok:true,legacy:true,confirmation:'direct',requestId:legacyRequestId}
      :failedIntent('owner-confirmation-required','未核实主人对应操作的授权；未执行。');
  }
  const r=await proof.authorize(action,options);
  if(!r?.ok)return failedIntent(r?.kind??'owner_intent_unavailable',r?.message??'尚未核实同一主人授权，未执行。',
    r?.proposal?{proposal:r.proposal}:{});
  if(!r.requestId||typeof r.requestId!=='string')return failedIntent('owner_intent_unavailable','未核实稳定的原生请求编号；未执行。');
  return r;
}

export function intentStillValid(proof,verified,policy,valid=proof.valid){
  const revision=policy?.snapshot?.()?.revision;
  return ()=>Boolean(valid?.()&&(!verified.valid||verified.valid())&&
    (revision===undefined||policy?.snapshot?.()?.revision===revision));
}

export async function finishToolIntent(proof,verified,result){
  if(verified.legacy||verified.replay)return true;
  if(typeof proof.finish!=='function')return false;
  try{
    const r=await proof.finish(verified,result);
    return r!==false&&r?.ok!==false;
  }catch{return false;}
}

export async function invokeToolIntent(proof,verified,fn){
  try{return await fn();}
  catch(e){
    // Only guards/validation with proven pre-commit semantics count as
    // rejection; other I/O and dispatch errors stay unknown. No blind retry.
    const raw=typeof e?.code==='string'?e.code:'operation_unconfirmed';
    const precommit=/^zy\/space-(?:invalid|forbidden|stale|capacity|not-found|archived|grant-conflict|request-conflict)$/u.test(raw)||
      ['zy/owner-intent-revoked','zy/owner-intent-target-stale','zy/owner-scope','zy/growth-stopped'].includes(raw);
    await finishToolIntent(proof,verified,{state:precommit?'rejected':'unknown',code:raw.replaceAll('/','-'),
      ...(precommit&&raw==='zy/space-invalid'?{repairable:true}:{})});
    throw e;
  }
}
export function replayIntentFailure(verified){
  const state=typeof verified.outcome==='string'?verified.outcome:verified.outcome?.state;
  if(state==='completed'||state==='accepted')return null;
  return failedIntent(state==='rejected'?'intent-rejected':'intent-admission-unconfirmed',
    state==='rejected'?'原操作已明确拒绝；未再次执行。':'原请求可能已受理或结果尚未核实；未重复执行，请先查看原生状态。',{intentId:verified.intentId});
}
