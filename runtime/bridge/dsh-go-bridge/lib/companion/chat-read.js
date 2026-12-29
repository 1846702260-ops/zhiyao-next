// Native, message-id-scoped read proof. A successful request's actual adapter
// output is the boundary, not an inbox claim, echo, or assistant attempt start.
import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';

export const CHAT_READ_RECORD = 'plugin:dsh-go-bridge/chat-read';
const direct = m => m?.role==='user' && m.source?.kind==='user' &&
  (m.source.principal==null || m.source.principal.kind==='owner') &&
  typeof m.id==='string' && m.id.length>0;
const integer = n=>Number.isSafeInteger(n)&&n>=0;
const nonempty=x=>typeof x==='string'&&x.trim().length>0;
const validRecord=(session,event)=>event?.type===CHAT_READ_RECORD&&event.ignorable===true&&
  event.data?.v===1&&event.data.sessionId===session.id&&Array.isArray(event.data.messageIds);
function visibleAdapterOutput(chunk){
  if((chunk?.type==='text-delta'||chunk?.type==='reasoning-delta')&&nonempty(chunk.text))return true;
  if(chunk?.type==='block-end'){
    const b=chunk.block;
    if((b?.type==='text'||b?.type==='reasoning')&&nonempty(b.text))return true;
    if(b?.type==='tool-call'&&nonempty(b.id)&&nonempty(b.name)){
      try{const args=JSON.parse(b.arguments);return !!args&&typeof args==='object'&&!Array.isArray(args);}catch{}
    }
  }
  return false;
}

/** Register only once in actual bridge scope. Test injection is the real
 * engine's exported append function, not a substitute data store. */
export function mountChatReadReceipts(ctx,{appendPluginRecord}={}){
  let append=appendPluginRecord;
  const turns=new WeakMap(), seen=new WeakMap();
  const current=agent=>agent?.session&&agent.id===agent.session.id&&
    agent.session.header?.origin!=='subagent'&&
    ctx.get('agents')?.get?.(agent.id)===agent&&
    ctx.get('agentPresets')?.presetForSession?.(agent.session)==='dsh-go-companion';
  if(typeof append!=='function')ctx.inject(['sessionProjections'],async scope=>{
    try{
      const anchor=scope.get('profileContext')?.installAnchor;
      if(typeof anchor!=='string'||!isAbsolute(anchor))return;
      const require=createRequire(anchor);
      const store=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-store')).href);
      if(typeof store.appendPluginRecord==='function')append=store.appendPluginRecord;
    }catch{/* Unsupported host: no false receipts. */}
  });
  const history=session=>{
    let found=seen.get(session);
    if(found)return found;
    found=new Set();
    // Restore exact durable dedup once per actual attached Session. No model
    // output/chunk or subsequent turn rescans the transcript.
    for(let seq=0;seq<session.seq;seq++){
      const event=session.eventAt(seq);
      if(validRecord(session,event))for(const id of event.data.messageIds)
        if(typeof id==='string')found.add(id);
    }
    seen.set(session,found);
    return found;
  };
  ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
    if(!current(agent)||!integer(turn)||!direct(message))return;
    let state=turns.get(agent.session);
    if(!state||state.turn!==turn){state={turn,step:null,claims:new Set(),admitted:new Set(),committed:new Set()};turns.set(agent.session,state);}
    state.claims.add(message.id);
  });
  ctx.on('agent/inbox/discarded',({agent,message})=>{
    const state=agent?.session&&turns.get(agent.session);
    if(state&&!state.committed.has(message?.id)){state.claims.delete(message?.id);state.admitted.delete(message?.id);}
  });
  // Outermost pre-step sees the final native enter/reject decision, including
  // owner/control transforms. Even a later replacement cannot pass the actual
  // durable user/message + exact marked adapter request intersection.
  ctx.on('agent/pre-step',async({agent,turn,step,signal},next)=>{
    const out=await next();
    if(!current(agent)||signal?.aborted||!integer(step))return out;
    const state=turns.get(agent.session);
    if(!state||state.turn!==turn||out?.kind!=='enter')return out;
    state.step=step;
    for(const item of out.messages??[])if(direct(item)&&state.claims.has(item.id))state.admitted.add(item.id);
    return out;
  },{prepend:true});
  ctx.on('session/event',(session,event)=>{
    const state=turns.get(session);
    if(event?.type==='turn/end'){turns.delete(session);return;}
    if(event?.type==='user/message'&&state&&direct(event.data)&&state.admitted.has(event.data.id))state.committed.add(event.data.id);
    if(validRecord(session,event)&&seen.has(session))for(const id of event.data.messageIds)
      if(typeof id==='string')seen.get(session).add(id);
  });
  ctx.on('agent/disposed',({agent})=>{if(agent?.session)turns.delete(agent.session);});
  return {
    // Called only by existing isAgentLoopRequest adapter boundary in
    // prompt-context.observeUsageRequest, after all native request projections.
    observe(agent,request,physicalInstrumented){
      if(typeof append!=='function'||!current(agent)||request?.sessionId!==agent.id||
         request.signal?.aborted||request.purpose!=null)return;
      const session=agent.session,state=turns.get(session);
      if(!state||state.step==null||!state.committed.size)return;
      const already=history(session),remaining=new Set([...state.committed].filter(id=>!already.has(id)));
      if(!remaining.size)return;
      // Newly admitted messages live at the request tail. Stop as soon as the
      // pending exact IDs have been found; a projected-away ID stays unread.
      const messages=request.messages??[],pending=[];
      for(let i=messages.length-1;i>=0&&remaining.size;i--){
        const m=messages[i];if(direct(m)&&remaining.delete(m.id))pending.push(m.id);
      }
      pending.reverse();
      if(!pending.length)return;
      const step=state.step;
      let consumed=false,closed=false,physicalOk=!physicalInstrumented;
      const valid=()=>!closed&&!consumed&&!request.signal?.aborted&&current(agent)&&
        turns.get(session)===state&&state.step===step;
      return {
        beginPhysical(){
          if(closed)return;
          physicalOk=false;
          return {observe(event){if(event?.type==='http')physicalOk=integer(event.status)&&event.status>=200&&event.status<300;},close(){}};
        },
        chunk(chunk){
          if(!valid()||!physicalOk||!visibleAdapterOutput(chunk))return;
          const messageIds=pending.filter(id=>!already.has(id));
          if(!messageIds.length){consumed=true;return;}
          try{
            append(session,CHAT_READ_RECORD,{v:1,sessionId:session.id,messageIds,turn:state.turn,step});
            for(const id of messageIds)already.add(id);
            consumed=true;
          }catch{/* Do not interrupt the model or invent a successful receipt. */}
        },
        close(){closed=true;},
      };
    },
  };
}

// Preserve the existing usage observer and its physical nested receipts.
// Either side may be absent; accounting failure cannot suppress a read proof,
// and read proof failure cannot change the provider stream/accounting.
export function joinChatObservers(usage,read){
  if(!usage)return read;
  if(!read)return usage;
  const call=(o,m,args)=>{try{return o?.[m]?.(...args);}catch{try{o?.failed?.();}catch{}}};
  const join=(a,b)=>({
    observe(...args){call(a,'observe',args);call(b,'observe',args);},
    close(...args){call(a,'close',args);call(b,'close',args);},
    failed(...args){call(a,'failed',args);call(b,'failed',args);},
  });
  return {...join(usage,read),chunk(...args){call(usage,'chunk',args);call(read,'chunk',args);},
    beginPhysical(...args){return join(call(usage,'beginPhysical',args),call(read,'beginPhysical',args));}};
}
