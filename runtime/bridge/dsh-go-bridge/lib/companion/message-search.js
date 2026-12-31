// Owner-only search of native durable original message events. No model, no
// duplicate transcript/index, no Agent activation. Native query FTS uses
// unicode61/current-surface grouping; it cannot guarantee literal Chinese
// substring matches or the original pre-compaction events, so use log ranges.
import {createHash,randomBytes} from 'node:crypto';
const ID=/^[A-Za-z0-9._:-]{1,180}$/;
const CHAT=new Set(['dsh-go-companion','dsh-go-companion-full']);
const auto=new Set(['zhiyao','autonomous']);
const int=n=>Number.isSafeInteger(n)&&n>=0;
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const text=value=>String(value??'')
 .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ')
 .replace(/<(system-reminder|memos_context|companion_context|runtime-context|thinking|reasoning)(?:\s[^>]*?)?>[\s\S]*?<\/\1>/gi,' ')
 .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,'[redacted]')
 .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi,'Bearer [redacted]')
 .replace(/(?:api[_ -]?key|access[_ -]?token|password|secret|authorization|密码|密钥|令牌)\s*[:=：]\s*[^\s,;；，]+/gi,'[redacted]')
 .replace(/\b(?:sk|ghp|gho|ghu|ghs|github_pat|xoxb|xoxp)[-_][A-Za-z0-9_-]{12,}\b/g,'[redacted]')
 .replace(/[\[【]\s*(?:表情|动作|emotion|action)\s*[:：][^\]】\n]{1,40}[\]】]/gi,' ');
class SearchError extends Error{constructor(code,status=503){super(code);this.code=code;this.status=status;}}
const fail=(code,status)=>{throw new SearchError('message-search/'+code,status);};
const sourceFields=row=>[row.workSource,row.taskSource,row.projections?.values?.workSource,row.projections?.values?.taskSource];
function classification(row,assigned,ownerIds){
 const fields=sourceFields(row);
 // The same conflict-preserving rule as the owner drawer. A durable task
 // association with created:false attached to existing Work is NOT proof it
 // was automatically created.
 if(fields.includes('owner')||ownerIds.has(row.sessionId))return 'owner';
 if(fields.some(x=>auto.has(x))||assigned.has(row.sessionId))return null;
 return 'unknown';
}
function visible(event,scope){
 if(event?.surfaceOp?.op==='replace'||!int(event?.seq)||!Number.isFinite(event?.time))return null;
 let m,role;
 if(event.type==='user/message'){
  m=event.data;
  if(m?.role!=='user'||m.source?.kind!=='user'||(m.source.principal&&m.source.principal.kind!=='owner'))return null;
  role='owner';
 }else if(event.type==='assistant/message'){
  m=event.data?.message;if(m?.role!=='assistant')return null;role='assistant';
 }else return null;
 if(typeof m.id!=='string'||!m.id||!Array.isArray(m.content))return null;
 // Only actual text blocks, never tool call/result, hidden reasoning, or a
 // model-surface replacement/compaction summary masquerading as an original.
 const body=text(m.content.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n'));
 if(!body.trim())return null;
 return {messageId:m.id,role,body};
}
function match(event,row,needle){
 const m=visible(event,row.scope);if(!m)return null;
 const found=needle.exec(m.body);if(!found)return null;
 const start=Math.max(0,found.index-140),end=Math.min(m.body.length,found.index+found[0].length+220);
 // Do not split a UTF-16 surrogate pair at the snippet edges.
 const left=start>0&&/[\uDC00-\uDFFF]/.test(m.body[start])?start-1:start;
 const right=end<m.body.length&&/[\uD800-\uDBFF]/.test(m.body[end-1])?end+1:end;
 return {scope:row.scope,sessionId:row.sessionId,messageId:m.messageId,seq:event.seq,time:event.time,role:m.role,
  snippet:m.body.slice(left,right),excerpt:left>0||right<m.body.length,source:row.source,
  ...(row.scope==='work'&&row.title!==undefined?{title:row.title}:{}),
  ...(row.scope==='work'&&row.archived!==undefined?{archived:row.archived}:{})};
}
function validate(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['query','scope','limit','cursor','ownerSessionIds'].includes(k)))fail('invalid-query',400);
 const query=typeof input.query==='string'?input.query.trim():'';
 if(!query||query.length>160||/[\u0000-\u001f\u007f]/.test(query))fail('invalid-query',400);
 const scope=input.scope??'all',limit=input.limit??20,cursor=input.cursor??null;
 const supplied=input.ownerSessionIds??[];
 if(!Array.isArray(supplied)||supplied.length>512||supplied.some(id=>typeof id!=='string'||!ID.test(id)))fail('invalid-owner-sessions',400);
 const ownerSessionIds=[...new Set(supplied)].sort();
 if(!['all','chat','work'].includes(scope)||!int(limit)||limit<1||limit>30||
  cursor!==null&&(typeof cursor!=='string'||!/^[a-f0-9]{48}$/.test(cursor)))fail('invalid-query',400);
 return {query,scope,limit,cursor,ownerSessionIds};
}
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

/** Inject only existing host services. Cursor cache contains no message text,
 * query or result bodies, only plan identities and offsets, bounded by slots. */
export function createOwnerMessageSearch({ctx,mainChat,taskIndex,now=Date.now,budgetMs=2200,batchSize=128,scanCap=2048}){
 const cursors=new Map(),ttl=5*60_000,maxCursors=32;
 const controller=()=>ctx.get('sessionController');
 function prune(){for(const [key,row] of cursors)if(row.expires<=now())cursors.delete(key);while(cursors.size>=maxCursors)cursors.delete(cursors.keys().next().value);}
 function checkpoint(state){prune();const token=randomBytes(24).toString('hex');cursors.set(token,{...state,expires:now()+ttl});return token;}
 async function directory(scope,main,ownerIds,signal){
  const map=new Map();
  if(scope!=='work'&&main.status==='bound'&&ID.test(main.sessionId??''))map.set(main.sessionId,{scope:'chat',sessionId:main.sessionId,source:'owner'});
  if(scope==='chat')return map;
  const ctl=controller();if(typeof ctl?.list!=='function')fail('native-unavailable');
  const result=await ctl.list({},signal);
  if(!Array.isArray(result?.items))fail('directory-unavailable');
  // The native task index is existing durable metadata; copy only verified
  // auto-created session IDs, not goal text. If it fails, fail closed instead
  // of returning automatically delegated Work as manual.
  const index=taskIndex?.();if(!index)fail('work-provenance-unavailable');
  let assignedIds;
  if(typeof index.autoCreatedWorkSessionIds==='function')assignedIds=await index.autoCreatedWorkSessionIds();
  else if(typeof index.list==='function'){
   const tasks=await index.list();
   if(Array.isArray(tasks))assignedIds=tasks.filter(t=>t?.work?.created===true).map(t=>t.work.sessionId);
  }
  if(!Array.isArray(assignedIds))fail('work-provenance-unavailable');
  const assigned=new Set(assignedIds.filter(id=>typeof id==='string'&&ID.test(id)));
  const archived=ctx.get('workspaceRegistry')?.archivedSessionIds;
  const archivedSet=Array.isArray(archived)?new Set(archived.map(String)):null;
  for(const r of result.items){
   if(!r||!ID.test(r.sessionId??'')||r.sessionId===main.sessionId||r.origin==='subagent'||r.origin==='side')continue;
   const preset=r.projections?.values?.agentPreset;
   if(CHAT.has(preset)||preset==='zy-analysis')continue;
   const source=classification(r,assigned,ownerIds);if(source===null)continue;
   const title=r.projections?.values?.title??r.title;
   map.set(r.sessionId,{scope:'work',sessionId:r.sessionId,source,
    ...(typeof title==='string'?{title:text(title).slice(0,240)}:{}),
    ...(archivedSet?{archived:archivedSet.has(r.sessionId)}:{}),
    order:Number.isFinite(r.updatedAt)?r.updatedAt:0,preset,exactPreset:r.projections?.kind==='sequenced'});
  }
  return map;
 }
 // Live range reading is cheap. A cold native read handle returns a bounded
 // slice and uses existing JSONL memo/validation; no second file parser/DB.
 // Exact sequenced projection confirms the cold cut when stat lacks a count.
 async function open(row,signal){
  const id=row.sessionId,live=ctx.get('sessions')?.get?.(id);
  if(live&&typeof live.readEvents==='function'&&int(live.seq)){
   const preset=ctx.get('agentPresets')?.presetForSession?.(live);
   return {end:live.seq,preset,read:async(start,count)=>live.readEvents(start,start+count),close:async()=>{}};
  }
  const persistence=ctx.get('sessionPersistence');
  if(typeof persistence?.open!=='function'||typeof persistence?.stat!=='function')fail('native-unavailable');
  const stat=await persistence.stat(id,{signal});
  if(!stat||stat.header?.id!==id)fail('session-unavailable');
  // A read-open of a legacy artifact may trigger migration. Search must be
  // passive; do not perform it. The owner can access via native migration.
  if(stat.formatStatus==='migration-required')fail('migration-required');
  let end=stat.eventCount,preset;
  if(!int(end)||!row.exactPreset||row.preset==null){
   const p=await controller()?.projections?.({sessionId:id},signal);
   if(p?.kind!=='sequenced'||!Number.isSafeInteger(p.asOfSeq)||p.asOfSeq< -1)fail('history-cut-unconfirmed');
   end=p.asOfSeq+1;preset=p.values?.agentPreset;
  }
  const handle=await persistence.open(id,'read',{signal});
  if(handle.header?.id!==id){await handle.close();fail('session-unavailable');}
  return {end,preset,read:async(start,count)=>(await handle.read(start,count,{signal})).events,close:()=>handle.close()};
 }
 function checked(events,start,count){
  if(!Array.isArray(events)||events.length!==count||events.some((e,i)=>e?.seq!==start+i))fail('history-page-unconfirmed');
  return events;
 }
 async function search(input,signal){
  const {query,scope,limit,cursor,ownerSessionIds}=validate(input);
  if(!mainChat)fail('native-unavailable');
  const main=await mainChat.get({signal});
  if(typeof main?.scopeId!=='string'||!int(main.revision))fail('main-chat-unconfirmed');
  const scopeId=main.scopeId,mainSessionId=main.status==='bound'?main.sessionId:null,mainRevision=main.revision;
  const fingerprint=hash([query,scope,scopeId,mainSessionId,mainRevision,ownerSessionIds]);
  const base={v:1,ok:true,scopeId,mainSessionId,mainRevision};
  let state;
  prune();
  if(cursor!==null){
   state=cursors.get(cursor);if(!state||state.fingerprint!==fingerprint)fail('stale-cursor',409);
  }
  const rows=await directory(scope,main,new Set(ownerSessionIds),signal);
  if(!state){
   const plan=[...rows.values()].sort((a,b)=>a.scope===b.scope?((b.order??0)-(a.order??0)||a.sessionId.localeCompare(b.sessionId)):a.scope==='chat'?-1:1).map(r=>r.sessionId);
   state={fingerprint,plan,index:0,before:null};
  }
  let {plan,index,before}=state,scanned=0,budgetHit=false;
  const deadline=performance.now()+budgetMs,hits=[],needle=new RegExp(escape(query),'iu');
  try{
   while(index<plan.length){
    signal?.throwIfAborted();
    if(scanned>=scanCap||performance.now()>deadline){budgetHit=true;break;}
    const row=rows.get(plan[index]);if(!row)fail('scope-changed',409);
    const opened=await open(row,signal);
    try{
     // A cold directory hint can miss a preset. Recheck the actual native
     // live/cold projection before treating it as Work, never guess by title.
     if(row.scope==='work'&&(CHAT.has(opened.preset)||opened.preset==='zy-analysis')){
      index++;before=null;continue;
     }
     if(row.scope==='work'&&row.source!=='owner'&&before===null){
      // Fixed-task sessions have a native owner marker written at creation.
      // It predates the first turn; the existing index covers ordinary
      // automatic dispatch, even where native preset is standard.
      const count=Math.min(opened.end,64);
      if(count&&checked(await opened.read(0,count),0,count).some(e=>e.type==='plugin:dsh-go/session-owner'&&e.ignorable===true&&e.data?.kind==='companion-fixed-task'&&e.data.sessionId===row.sessionId)){
       index++;before=null;continue;
      }
     }
     if(before===null)before=opened.end;
     if(before>opened.end)fail('scope-changed',409);
     while(before>0){
      signal?.throwIfAborted();
      if(scanned>=scanCap||performance.now()>deadline){budgetHit=true;break;}
      const count=Math.min(batchSize,before,scanCap-scanned),start=before-count;
      const events=checked(await opened.read(start,count),start,count);
      for(let i=events.length-1;i>=0;i--){
       const event=events[i];scanned++;before=event.seq;
       const hit=match(event,row,needle);if(hit)hits.push(hit);
       if(hits.length>=limit)break;
      }
      if(hits.length>=limit)break;
      // Yield between batches; never occupy a long-running agent loop.
      await new Promise(resolve=>setImmediate(resolve));
     }
    }finally{await opened.close();}
    if(before===0){index++;before=null;}
    if(hits.length>=limit||budgetHit)break;
   }
  }catch(e){
   if(e instanceof SearchError&&e.status===409)throw e;
   if(!hits.length)throw e instanceof SearchError?e:new SearchError('message-search/unavailable');
   // Results already verified are still useful, but the remaining scope failed.
   // No false completed/empty result, no cursor that silently skips the error.
   return {...base,hits,hasMore:false,partial:true,cursor:null,error:{code:e instanceof SearchError?e.code:'message-search/unavailable'}};
  }
  const hasMore=index<plan.length;
  return {...base,hits,hasMore,partial:budgetHit&&hasMore,cursor:hasMore?checkpoint({fingerprint,plan,index,before}):null};
 }
 return {search,dispose(){cursors.clear();}};
}
export async function ownerMessageSearchRoute({req,res,isOwner,service,send,readBody}){
 res.setHeader('Cache-Control','no-store');
 if(!isOwner)return send(res,403,{v:1,ok:false,error:{code:'denied'}});
 if(req.method!=='POST')return send(res,405,{v:1,ok:false,error:{code:'message-search/method-not-allowed'}});
 if(!service)return send(res,503,{v:1,ok:false,error:{code:'message-search/unavailable'}});
 try{
  if(req.headers['content-type']?.split(';')[0]!=='application/json')fail('invalid-content-type',400);
  const input=JSON.parse((await readBody(req,100_000)).toString('utf8'));
  const disconnect=new AbortController(),cancel=()=>disconnect.abort();
  req.once?.('aborted',cancel);res.once?.('close',cancel);
  try{
   const result=await service.search(input,AbortSignal.any([AbortSignal.timeout(15000),disconnect.signal]));
   return send(res,200,result);
  }finally{req.removeListener?.('aborted',cancel);res.removeListener?.('close',cancel);}
 }catch(e){return send(res,e instanceof SearchError?e.status:e instanceof SyntaxError?400:503,{v:1,ok:false,error:{code:e instanceof SearchError?e.code:e instanceof SyntaxError?'message-search/invalid-json':'message-search/unavailable'}});}
}
