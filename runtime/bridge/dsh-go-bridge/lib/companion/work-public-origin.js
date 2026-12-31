// Native public intent originates with a real owner message or one exact
// already-admitted native Work task. A model's worker brief is NOT authority.
import {createHash} from 'node:crypto';
import {authorize,purpose,record,repairPublicSearch} from './control-scope.js';
import {retainPrivateEvidence} from './public-web-policy.js';
const owner=source=>source?.kind==='user'&&typeof source.rpcId==='string'&&(!source.principal||source.principal.kind==='owner');
const bridge=source=>source?.kind==='plugin:dsh-go-bridge'&&source.plugin==='dsh-go-bridge'&&source.form==='notice';
const messageText=m=>(m?.content??[]).filter(x=>x?.type==='text').map(x=>x.text).join('\n');
const denied=(kind,message)=>JSON.stringify({ok:false,kind,message});
export function trackWorkPublicOrigin(ctx,acceptAgent,{allowManual=true}={}){
 const turns=new WeakMap();
 ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
  if(!acceptAgent(agent)||!owner(message.source)&&!bridge(message.source))return;
  const text=messageText(message);if(!text)return;
  const ids=[message.id,message.source?.rpcId].filter(x=>typeof x==='string'&&x);
  const current=turns.get(agent.session);
  if(current?.turn===turn){current.promptIds.push(...ids);if(owner(message.source))current.manualText+='\n'+text;current.bridge ||=bridge(message.source);return;}
  turns.set(agent.session,{turn,promptIds:ids,manualText:owner(message.source)?text:'',bridge:bridge(message.source),
   id:createHash('sha256').update(agent.id+'\0'+turn+'\0'+(message.id??message.source.rpcId)).digest('hex'),ledger:[],urls:new Set(),calls:0,searchCount:0,privateCalls:new Set()});
 });
 ctx.on('session/event',(session,event)=>{
  const s=turns.get(session);if(!s)return;
  if(event.type==='turn/end'){turns.delete(session);return;}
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
  let bound;
  try{bound=await ctx.get('zyPublicWorkScope')?.(exec.agent.id,s.promptIds);}catch{return null;}
  if(turns.get(exec.agent.session)!==s||exec.signal.aborted)return null;
  if(bound?.kind==='managed'){
   if(!bound.text)return null;
   s.text=bound.text;s.authText=bound.text;s.targetUrls=bound.targetUrls??[];s.manualWork=false;
  }else{
   // Explicit bridge notices, ambiguous exact work matches or failed
   // provenance are never treated as a manual owner's public scope.
   if(!allowManual||s.bridge||!s.manualText||bound?.kind!=='manual')return null;
   s.text=s.manualText;s.authText=s.manualText;s.manualWork=true;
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
 return {run};
}
