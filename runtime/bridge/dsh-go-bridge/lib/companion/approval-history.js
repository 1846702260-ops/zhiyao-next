// Passive owner-only native approval history, one bounded Session page at a
// time. No approval action, Agent activation, or fabricated decision.
const ID=/^[A-Za-z0-9._:-]{1,180}$/;
const text=(v,n=1000)=>typeof v==='string'?v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,'[redacted]').replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi,'Bearer [redacted]').replace(/\bsk-[\w-]{12,}\b/g,'[redacted]').replace(/\b(api[_-]?key|password|secret|token|authorization)\s*[:=]\s*(["']?)[^\s,"';]+\2/gi,'$1=[redacted]').slice(0,n):null;
function integer(q,name,{min=0,max=Number.MAX_SAFE_INTEGER, fallback=null}={}){const v=q.get(name);if(v==null)return fallback;const n=Number(v);if(!/^\d+$/.test(v)||!Number.isSafeInteger(n)||n<min||n>max)throw new Error('invalid-query');return n;}
// No raw user messages, tools' output or arbitrary args. Only the matching
// tool action is projected into the owner approval detail. Recurse through
// JSON and redact sensitive keys, including nested headers/credentials.
function sanitizeArgs(raw){let count=0;const walk=(v,depth=0)=>{if(++count>100||depth>4)return '[truncated]';if(typeof v==='string')return text(v,700);if(Array.isArray(v))return v.slice(0,12).map(x=>walk(x,depth+1));if(v&&typeof v==='object'){const out={};for(const [k,x] of Object.entries(v).slice(0,20)){if(k==='__proto__'||k==='constructor'||k==='prototype')continue;out[k]=/secret|password|token|credential|api.?key|authorization|cookie|private.?key/i.test(k)?'[redacted]':walk(x,depth+1);}return out;}return ['boolean','number'].includes(typeof v)||v===null?v:null;};try{return JSON.stringify(walk(JSON.parse(raw))).slice(0,4000);}catch{return '';}}
function approvalRecord(r,callIds){const e=r?.event,d=e?.data;if(!d||!Number.isSafeInteger(e.seq)||!Number.isFinite(e.time))return null;let data;
 if(e.type==='approval/asked'&&typeof d.id==='string'){data={id:d.id,toolName:text(d.toolName,180),...(typeof d.callId==='string'?{callId:d.callId}:{}),...(typeof d.reason==='string'?{reason:text(d.reason,1500)}:{})};}
 else if(e.type==='approval/decided'&&typeof d.id==='string'){
  // Outcome is an existing native discriminant or native outcome structure,
  // not guessed from the rule/policy. Preserve the action/decision exactly,
  // omitting any unrelated or sensitive details.
  const outcome=typeof d.outcome==='string'?d.outcome:d.outcome&&typeof d.outcome==='object'?Object.fromEntries(Object.entries(d.outcome).filter(([k,v])=>['kind','action','decision','scope','reason','rule','mode','approved','allowed'].includes(k)&&['string','number','boolean'].includes(typeof v)).map(([k,v])=>[k,typeof v==='string'?text(v,1500):v])):null;
  if(outcome===null)return null;data={id:d.id,outcome};
 }else if(e.type==='tool/call'&&callIds.has(d.callId)){
  data={callId:d.callId,name:text(d.name,180),arguments:sanitizeArgs(typeof d.arguments==='string'?d.arguments:''),turn:Number.isSafeInteger(d.turn)?d.turn:0,step:Number.isSafeInteger(d.step)?d.step:0};
 }else return null;
 return {type:'event',event:{type:e.type,seq:e.seq,time:e.time,data}};
}
export async function ownerApprovalHistoryRoute({req,res,url,isOwner,controller,send}){
 res.setHeader('Cache-Control','no-store');const reply=(status,code)=>send(res,status,{v:1,ok:false,error:{code}});
 if(!isOwner)return reply(403,'denied');if(req.method!=='GET')return reply(405,'approval-history/method-not-allowed');
 const q=url.searchParams,id=q.get('sessionId');if(!id||!ID.test(id))return reply(400,'approval-history/invalid-session');
 if(typeof controller?.events!=='function')return reply(503,'approval-history/native-unavailable');
 let throughSeq,beforeSeq,limit,callIds;
 try{throughSeq=integer(q,'throughSeq');beforeSeq=integer(q,'beforeSeq');limit=integer(q,'limit',{min:1,max:40,fallback:20});if(beforeSeq!==null&&throughSeq!==null&&beforeSeq>throughSeq)throw Error('invalid-query');callIds=new Set((q.get('callIds')??'').split(',').filter(Boolean));if(callIds.size>30||[...callIds].some(x=>!ID.test(x)))throw Error('invalid-query');}catch{return reply(400,'approval-history/invalid-query');}
 try{
  const page=await controller.events({address:{kind:'session',sessionId:id},...(throughSeq===null?{}:{throughSeq}),...(beforeSeq===null?{}:{beforeSeq}),maxMessages:limit},AbortSignal.timeout(15000));
  if(!Array.isArray(page?.records)||!Number.isSafeInteger(page?.cursor)||typeof page?.hasMore!=='boolean')return reply(503,'approval-history/native-unavailable');
  for(const r of page.records)if(r?.event?.type==='approval/asked'&&typeof r.event.data?.callId==='string')callIds.add(r.event.data.callId);
  const seqs=page.records.map(r=>r?.event?.seq).filter(Number.isSafeInteger),next=page.hasMore&&seqs.length?Math.min(...seqs):null;
  if(page.hasMore&&(next===null||(beforeSeq!==null&&next>=beforeSeq)))return reply(503,'approval-history/page-unconfirmed');
  const records=page.records.map(r=>approvalRecord(r,callIds)).filter(Boolean);
  return send(res,200,{v:1,ok:true,sessionId:id,cursor:page.cursor,hasMore:page.hasMore,nextBeforeSeq:next,records,redacted:true});
 }catch(e){return reply(e?.code==='session/not-found'?404:503,e?.code==='session/not-found'?'approval-history/session-not-found':'approval-history/unavailable');}
}
