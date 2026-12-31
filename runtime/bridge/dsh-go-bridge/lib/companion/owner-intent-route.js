import {projectOwnerIntents} from './owner-intent.js';
const max=4096,CHAT='dsh-go-companion';
const unknown=(sessionId=null,extra={})=>({ok:true,v:1,sessionId,coverage:'unknown',items:[],...extra});
/** Owner-only canonical Chat, bounded native live/cold history read. No agent
 * creation, no migrations and no private native arguments in the projection. */
export async function readOwnerIntentSnapshot({ctx,mainChat,policy,signal,admissionProjection}={}){
 let handle;
 try{
  const pointer=await mainChat.get({signal});
  if(pointer?.status!=='bound'||!mainChat.isCurrent(pointer))return unknown(null,{resetReason:'main-chat-unbound'});
  const id=pointer.sessionId,live=ctx.get('sessions')?.get?.(id);
  let end,read;
  if(live&&typeof live.readEvents==='function'&&Number.isSafeInteger(live.seq)){
   if(ctx.get('agentPresets')?.presetForSession?.(live)!==CHAT)return unknown(id,{resetReason:'main-chat-unverified'});
   end=live.seq;read=async (a,b)=>live.readEvents(a,b);
  }else{
   const persistence=ctx.get('sessionPersistence');if(typeof persistence?.stat!=='function'||typeof persistence?.open!=='function')return unknown(id);
   const stat=await persistence.stat(id,{signal}),p=await ctx.get('sessionController')?.projections?.({sessionId:id},signal);
   if(!stat||stat.header?.id!==id||stat.formatStatus==='migration-required'||p?.kind!=='sequenced'||p.values?.agentPreset!==CHAT||!Number.isSafeInteger(p.asOfSeq))return unknown(id);
   end=p.asOfSeq+1;if(Number.isSafeInteger(stat.eventCount)&&stat.eventCount!==end)return unknown(id,{resetReason:'history-cut-unconfirmed'});
   handle=await persistence.open(id,'read',{signal});
   if(handle.header?.id!==id)return unknown(id);
   read=async(a,b)=>(await handle.read(a,b-a,{signal})).events;
  }
  if(!Number.isSafeInteger(end)||end<0||signal?.aborted)return unknown(id);
  const first=Math.max(0,end-max),events=[];
  for(let a=first;a<end;a+=256){
   if(signal?.aborted)return unknown(id);
   const b=Math.min(end,a+256),part=await read(a,b);
   if(!Array.isArray(part)||part.length!==b-a||part.some((e,i)=>e?.seq!==a+i))return unknown(id,{resetReason:'history-cut-unconfirmed'});
   events.push(...part);
  }
  if(!mainChat.isCurrent(pointer)||signal?.aborted)return unknown(id,{resetReason:'main-chat-changed'});
  const projected=projectOwnerIntents(events,id,{coverage:first===0?'complete':'bounded',policyRevision:policy?.snapshot?.()?.revision,active:ctx.get('agents')?.get?.(id)?.status==='running'});
  if(typeof admissionProjection==='function'){
    const work=projected.items.filter(r=>r.action.startsWith('work.'));
    const states=await admissionProjection(id,work.map(r=>r.requestId));
    if(!mainChat.isCurrent(pointer)||signal?.aborted)return unknown(id,{resetReason:'main-chat-changed'});
    for(const r of work){
      const actual=states?.[r.requestId];if(!actual)continue;
      r.nativeTaskState=actual.nativeTaskState;r.reservationState=actual.reservationState;
      // A pre-prompt terminal budget fence or exact durable native prompt
      // can settle a crash between side effect and original intent finalize.
      if(['submitting','unknown'].includes(r.phase)){
        if(actual.nativeTaskState==='accepted'){r.phase='accepted';r.resultId=actual.taskId;r.code='native_admission_readback';r.projected=true;}
        else if(actual.nativeTaskState==='not-submitted'){r.phase='rejected';r.code=actual.code;r.projected=true;}
      }
    }
  }
  return {...projected,throughSeq:end-1,scopeId:pointer.scopeId,mainRevision:pointer.revision};
 }catch{return unknown(null,{resetReason:'native-intents-unavailable'});}
 finally{try{await handle?.close?.();}catch{}}
}
