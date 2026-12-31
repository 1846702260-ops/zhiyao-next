// Native public intent originates with a real owner message or one exact
// already-admitted native Work task. A model's worker brief is NOT authority.
import {createHash} from 'node:crypto';
import {authorize,purpose,record,repairPublicSearch} from './control-scope.js';
import {retainPrivateEvidence} from './public-web-policy.js';
const owner=source=>source?.kind==='user'&&typeof source.rpcId==='string'&&!!source.rpcId.trim()&&(!source.principal||source.principal.kind==='owner');
const bridge=source=>source?.kind==='plugin:dsh-go-bridge'&&source.plugin==='dsh-go-bridge'&&source.form==='notice';
const messageText=m=>(m?.content??[]).filter(x=>x?.type==='text').map(x=>x.text).join('\n');
const denied=(kind,message)=>JSON.stringify({ok:false,kind,message});
export function trackWorkPublicOrigin(ctx,acceptAgent,{allowManual=true}={}){
 const turns=new WeakMap();
 // Older derived tasks used a reserved native request id before bridge
 // notices existed. Never upgrade that historical id to a manual owner turn.
 const derivedId=id=>typeof id==='string'&&/^muse-[A-Za-z0-9_-]{22}-p$/.test(id);
 function provenance(s){
  if(!s||s.untrusted)return 'unknown';
  if(s.bridge||s.historicalDerived)return 'derived';
  return allowManual&&s.manualText?'manual':'unknown';
 }
 function turnKind(agent){return agent?.session?provenance(turns.get(agent.session)):'unknown';}
 ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
  if(!acceptAgent(agent))return;
  const own=owner(message.source),notice=bridge(message.source),text=messageText(message);
  let s=turns.get(agent.session);
  if(!s||s.turn!==turn){
   s={turn,promptIds:[],manualText:'',bridge:false,untrusted:false,historicalDerived:false,
    id:createHash('sha256').update(agent.id+'\0'+turn+'\0'+(message.id??message.source?.rpcId??'')).digest('hex'),
    ledger:[],urls:new Set(),calls:0,searchCount:0,privateCalls:new Set()};
   turns.set(agent.session,s);
  }
  if(!own&&!notice){s.untrusted=true;return;}
  const ids=[message.id,message.source?.rpcId].filter(x=>typeof x==='string'&&x);
  s.promptIds.push(...ids);s.bridge ||=notice;s.historicalDerived ||=ids.some(derivedId);
  if(own&&text)s.manualText+=(s.manualText?'\n':'')+text;
 });
 ctx.on('session/event',(session,event)=>{
  const s=turns.get(session);if(!s)return;
  if(event.type==='turn/end'){if(event.data?.turn===undefined||event.data.turn===s.turn)turns.delete(session);return;}
  const d=event.data;
  if(event.type==='tool/call'&&d?.turn===s.turn&&['read','bash','pwsh','grep','glob','terminal_read','terminal_send','memos_search','memos_get','memos_list','web_fetch','web_search'].includes(d.name))s.privateCalls.add(d.callId);
  if(event.type==='tool/result'&&d?.turn===s.turn&&s.privateCalls.delete(d.message?.toolCallId)){
   s.privateWebRead=true;
   retainPrivateEvidence(s,messageText(d.message));
  }
 });
 ctx.on('agent/disposed',({agent})=>turns.delete(agent.session));
 async function source(exec){
  const s=turns.get(exec.agent.session);if(!s||exec.signal.aborted)return null;
  const kind=provenance(s);
  if(kind==='unknown')return null;
  if(kind==='manual'){
   // The current native inbox claim is synchronous authority for this
   // manually initiated turn. A historical managed row or an unavailable
   // Chat transaction index cannot replace a real, independent owner RPC.
   s.text=s.manualText;s.authText=s.manualText;s.targetUrls=[];s.manualWork=true;
  }else{
   // Managed, mixed owner+bridge, and legacy derived claims have no
   // independent authority. The exact current native prompt must resolve.
   let bound;
   try{bound=await ctx.get('zyPublicWorkScope')?.(exec.agent.id,s.promptIds);}catch{return null;}
   if(turns.get(exec.agent.session)!==s||exec.signal.aborted||!bound?.text||bound.kind!=='managed')return null;
   s.text=bound.text;s.authText=bound.text;s.targetUrls=bound.targetUrls??[];s.manualWork=false;
  }
  s.owner=true;return s;
 }
 async function run(action,value,exec,hint,execute){
  const origin=await source(exec);
  if(!origin)return denied('owner_origin_missing','未核实当前实际主人/已受理任务的公开目标，本次未联网。');
  const policy=ctx.get('zyOwnerPolicy');
  // A manual Work session has its own owner scope, not Chat's auto-dispatch
  // switch. The explicit shared search/read revocation still binds all
  // native public adapters, including in-flight calls and reused results.
  const allowed=name=>typeof policy?.blocked==='function'&&policy.blocked(name)===false;
  const current=()=>turns.get(exec.agent.session)===origin&&!exec.signal.aborted;
  const live=()=>current()&&allowed(action);
  origin.publicGrant=name=>current()&&allowed(name);
  if(!live())return denied('owner_disabled','主人权限已撤回或本轮结束，未继续联网。');
  let args={action,[action==='search'?'query':'url']:value,...(typeof hint==='string'?{purpose:hint}:{})};
  let refusal=authorize(origin,args);
  if(refusal&&action==='search'){
   const repaired=repairPublicSearch(origin,args);
   if(repaired){const check=authorize(origin,repaired);if(!check){args=repaired;refusal=null;}}
  }
  if(refusal)return refusal;
  // An original native Web name may be safely normalized by the around-
  // dispatch adapter. Its result then comes from the shared public path,
  // not the potentially private/metered native provider.
  if(['web_search','web_fetch'].includes(exec.name))origin.privateCalls.delete(exec.callId);
  return record(origin,args,async()=>{
   const result=await execute(origin,args,policy,live,purpose(origin,args));
   return live()?result:denied('owner_disabled','主人权限已撤回或本轮结束，未交付此次联网结果。');
  });
 }
 return {run,turnKind};
}
