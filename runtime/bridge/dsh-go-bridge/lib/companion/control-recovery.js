// Model-directed recovery of an already authorized, failed native Work.
// This is provenance and a single durable admission, not a second Agent or
// authorization based on a worker's prose. Never replay unknown side effects.
import {createHash} from 'node:crypto';
import {isRevocationText} from './control-scope.js';
import {parseScheduleDelivery,verifyScheduleDelivery} from './control-schedule.js';

export const recoveryDigest=value=>createHash('sha256').update(String(value)).digest('hex');
export const RECOVERABLE_NATIVE_ERRORS=new Set(['SERVER','TIMEOUT','TRANSPORT','STREAM_CLOSED','EMPTY_RESPONSE','MALFORMED_RESPONSE','INVALID_TOOL_ARGUMENTS']);
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(id);
const ownerSource=m=>m?.source?.kind==='user'&&typeof m.source.rpcId==='string'&&m.source.rpcId.length>0&&(!m.source.principal||m.source.principal.kind==='owner');
const ownerText=m=>Array.isArray(m?.content)?m.content.filter(c=>c?.type==='text').map(c=>c.text).join('\n'):'';
export const deniesRecovery=text=>isRevocationText(text)||/(?:不要|别|禁止|不用|不许)(?:再)?(?:重试|重新尝试|再次执行|重复执行|委派|交办)|(?:do not|don't|never)\s+(?:retry|delegate|try again)|\b(?:cancel|stop) (?:this|that|the) (?:task|work)\b/iu.test(String(text??''));
export const recoveryNote=m=>m?.source?.kind==='plugin:dsh-go-bridge'&&m.source.plugin==='dsh-go-bridge'&&m.source.form==='notice'&&validId(m.id);

// Created only at the actual first admitted user/schedule tool call. Do not
// duplicate raw owner text in the index; hash it and preserve the exact
// admitted scope already present in the task goal. Earlier dependent turns
// are not a new authorization for automated retry.
export function recoveryAuthorization(origin){
 if(!origin?.id||!validId(origin.nativeMessageId)||typeof origin.text!=='string'||!origin.text.trim()||origin.discussion||origin.continuation||origin.continuationContextText||origin.revokedReference||deniesRecovery(origin.text))return null;
 return {version:1,kind:origin.intent?.scheduleDelivery?'schedule':'user',messageId:origin.nativeMessageId,textHash:recoveryDigest(origin.text),ownerRef:origin.id};
}
export function bindRecoveryAuthorization(a,intent,goal){
 if(!a||a.version!==1||!['user','schedule'].includes(a.kind)||!validId(a.messageId)||!/^[a-f0-9]{64}$/.test(a.textHash)||a.ownerRef!==intent?.ownerEventRef)return null;
 if(a.kind==='user'&&a.messageId!==intent.currentEventId)return null;
 if(a.kind==='schedule'&&a.messageId!==intent.scheduleDelivery?.messageId)return null;
 return {...a,goalHash:recoveryDigest(goal)};
}

// Actual native terminal event, known failure, complete task window and no
// tool invocation, approval, result or other effects. Prose and a guessed
// failure reason can never open a second execution.
export function nativeFailureProof(row,result,events,complete,locate){
 if(!row?.recoveryAuthorization||row.recoveryParentTaskId||row.growthSnapshotId||row.plan||row.browser||row.supplement||row.phase!=='submitted'||!row.work?.created||result?.status!=='failed'||result.outcome!=='error'||complete!==true)return null;
 if(recoveryDigest(row.goal)!==row.recoveryAuthorization.goalHash)return null;
 // Native active means an agent is attached, not that it is executing.
 if(!Array.isArray(events)||result.native?.running||result.native?.queued||result.pendingInput?.length)return null;
 const found=locate(events,row.work.promptRequestId);
 const end=found.end, code=end?.data?.reason?.error?.code;
 if(!Number.isSafeInteger(found.anchorSeq)||!Number.isSafeInteger(found.turn)||!Number.isSafeInteger(end?.seq)||end.seq!==result.native?.endSeq||found.turn!==result.native?.turn||end?.data?.reason?.kind!=='error'||!RECOVERABLE_NATIVE_ERRORS.has(code))return null;
 const window=events.filter(e=>e.seq>=found.anchorSeq&&e.seq<=end.seq);
 if(window.some(e=>/^(?:tool[/:]|approval[/:]|question[/:]|pending-input[/:]|browser[/:]|schedule[/:]|team[/:]|job[/:]|workspace\/changes|plugin:)/.test(e.type)||e.type==='assistant/message'&&(e.data?.message?.content??[]).some?.(c=>['tool_use','tool-call','toolCall'].includes(c?.type))))return null;
 // A manual additional turn is not part of this failed Work. Do not restart
 // a task that the owner/another actor has already continued.
 if(events.some(e=>e.seq>end.seq&&(['turn/start','user/message','tool/call'].includes(e.type)||e.type==='agent/inbox/spliced'&&e.data?.inserted?.length)))return null;
 return {code,anchorSeq:found.anchorSeq,turn:found.turn,endSeq:end.seq};
}

/** Read exact native owner/scheduler provenance and reject later explicit
 * revocation. The origin must be present in the actual persisted event
 * page; if it cannot be verified, no background side effect is admitted. */
export async function ownerProof(row,events,schedule,signal){
 const a=row?.recoveryAuthorization;
 if(!a||!Array.isArray(events)||recoveryDigest(row.goal)!==a.goalHash||signal?.aborted)return false;
 const e=events.find(x=>x.type==='user/message'&&x.data?.id===a.messageId);if(!e)return false;
 if(events.some(x=>x.seq>e.seq&&x.type==='user/message'&&ownerSource(x.data)&&deniesRecovery(ownerText(x.data))))return false;
 if(a.kind==='user')return ownerSource(e.data)&&recoveryDigest(e.data.source.rpcId)===a.ownerRef&&recoveryDigest(ownerText(e.data))===a.textHash&&row.originChatMessageId===a.messageId;
 if(a.kind==='schedule'){
  const saved=row.scheduleDelivery;
  const entry=parseScheduleDelivery(e.data).find(x=>x.scheduleId===saved?.scheduleId&&x.occurrenceAt===saved?.occurrenceAt&&x.messageId===a.messageId);
  if(!entry||recoveryDigest(entry.prompt)!==a.textHash)return false;
  const proof=await verifyScheduleDelivery(schedule,entry,row.chat.sessionId,{signal});return proof.ok===true&&proof.ref===a.ownerRef;
 }
 return false;
}

// Approved now *and* under the original task. A route identifier or price
// guess from model text does not grant permission. Select only one different
// model, using the existing per-session resolver and budget.
export function alternativeSelections(parent,fromRoutes,toRoutes){
 const allowed=r=>r&&(r.free===true||r.meteredGrant===true)&&typeof r.provider==='string'&&typeof r.model==='string'&&Array.isArray(r.efforts);
 if(!parent?.selection||!Array.isArray(fromRoutes)||!Array.isArray(toRoutes))return [];
 const out=[];
 for(const r of toRoutes.filter(allowed)){
   if(r.provider===parent.selection.provider&&r.model===parent.selection.model)continue;
   const matches=fromRoutes.filter(x=>allowed(x)&&x.provider===r.provider&&x.model===r.model);
   for(const previous of matches){
     const efforts=r.efforts.filter(e=>typeof e==='string'&&previous.efforts.includes(e));
     // The explicit native default on one side is also covered by an old
     // route's implicit default authorization. Never substitute another tier.
     if((r.efforts.includes('default')&&!previous.grantId||previous.efforts.includes('default')&&!r.grantId)&&!efforts.includes('default'))efforts.push('default');
     if(!efforts.length)continue;
     const free=r.free===true&&previous.free===true;
     const existing=out.find(x=>x.provider===r.provider&&x.model===r.model);
     if(existing){existing.efforts=[...new Set([...existing.efforts,...efforts])];existing.free=existing.free&&free;}
     else out.push({provider:r.provider,model:r.model,efforts:[...new Set(efforts)],free});
   }
 }
 return out.sort((a,b)=>Number(b.free)-Number(a.free));
}
export const recoveryRequestId=(row,proof)=>recoveryDigest(`${row.key}\u0000${row.taskId}\u0000${proof.endSeq}\u0000alternative-v1`);
