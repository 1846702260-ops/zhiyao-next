// One read-only projection of native owner MemOS. Production resolves the in-process
// service at call time; explicit local-viewer injection is only for legacy callers.
// The owner scope is host-selected, never a model-supplied namespace.
// The scheduler signal reads local trace metadata only, not semantic recall (which
// in full MemOS mode may invoke its separately configured learning model).
import { createHash } from 'node:crypto';
import { redactSensitive } from './chat-context.js';

const text = (value, max=200) => redactSensitive(String(value ?? '')
  .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi,' ')
  .replace(/<memos_context>[\s\S]*?<\/memos_context>/gi,' ')
  .replace(/\b(?:bearer\s+)[a-z0-9._~+/-]{12,}/gi,'[脱敏凭据]')
  .replace(/(?:api[_ -]?key|access[_ -]?token|password|密码|密钥|令牌)\s*[:=：]\s*[^\s,;；，]+/gi,'[脱敏凭据]')
  .replace(/\s+/g,' ').trim()).slice(0,max);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idOkay = v => typeof v==='string' && /^[A-Za-z0-9._:-]{1,160}$/.test(v);
const agent = 'deepseek-harness';
const kinds=new Set(['skill','trace','episode','experience','world-model']);
const bytesCap=2*1024*1024;
const fail = (reason) => ({available:false,reason,hits:[],memoryFingerprint:'unavailable'});
const nativeReason=e=>['owner-memory-disabled','native-memos-not-ready','memos-subject-unverified'].includes(e?.message)?e.message:'memos-unavailable';
function viewer(memosUrl) {
  if(!memosUrl)return null;
  try {
    const u=new URL(memosUrl);
    return ['127.0.0.1','[::1]','localhost'].includes(u.hostname)&&['http:','https:'].includes(u.protocol)&&
      !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/' ? u.origin : null;
  }catch{return null;}
}
async function json(base,path,{signal,timeout=2500,fetchImpl=fetch}={}) {
  signal?.throwIfAborted();
  const timer=AbortSignal.timeout(timeout);
  const combined=signal?AbortSignal.any([timer,signal]):timer;
  const res=await fetchImpl(new URL(path,base),{signal:combined,redirect:'error',headers:{accept:'application/json'}});
  if(!res.ok||!res.body)throw Error('memos-http');
  if(Number(res.headers.get('content-length'))>bytesCap) { await res.body.cancel(); throw Error('memos-response-limit'); }
  const reader=res.body.getReader(); const chunks=[]; let n=0;
  try {
    while(true){const {value,done}=await reader.read();if(done)break;n+=value.length;
      if(n>bytesCap){await reader.cancel();throw Error('memos-response-limit');}chunks.push(Buffer.from(value));}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }finally{reader.releaseLock();}
}
async function subject(base,opts) {
  const health=await json(base,'/api/v1/health',opts);
  const owner=health?.namespace;
  if(owner?.agentKind!==agent||typeof owner.profileId!=='string'||!owner.profileId.trim()||owner.profileId.length>160||/[\u0000-\u001f\u007f]/.test(owner.profileId))throw Error('memos-subject-unverified');
  return {agentKind:agent,profileId:owner.profileId};
}
function owned(row,owner){return row?.ownerAgentKind===owner.agentKind&&row?.ownerProfileId===owner.profileId;}
function sameSubject(a,b){return a?.agentKind===b?.agentKind&&a?.profileId===b?.profileId;}

// Pinned beta.1 can omit ownership on search snippets, even for legitimate
// local hits. Read the original native record to establish provenance rather
// than silently treating all such memories as foreign/unavailable.
async function verifyHit(base,row,owner,opts){
  if(!row||!kinds.has(row.refKind)||!idOkay(row.refId)||row.shareScope==='hub')return null;
  if((row.ownerAgentKind!=null&&row.ownerAgentKind!==owner.agentKind)||
     (row.ownerProfileId!=null&&row.ownerProfileId!==owner.profileId))return null;
  // Always read actual trace scope, even if the search hit carries the
  // expected profile. A native legacy hit can otherwise carry an old derived
  // brief as userText; never promote it to background personal preference.
  const id=encodeURIComponent(row.refId);
  try{
    if(row.refKind==='episode')return null; // aggregate may mix unrelated task scope
    if(row.refKind!=='trace'&&owned(row,owner))return {...row,scope:'experience'};
    const route={trace:`/api/v1/traces/${id}`,skill:`/api/v1/skills/${id}`,experience:`/api/v1/memory/policy?id=${id}`,'world-model':`/api/v1/memory/world?id=${id}`}[row.refKind];
    if(!route)return null;
    const record=await json(base,route,opts);
    if(!owned(record,owner)||record.id!==row.refId||record.shareScope==='hub')return null;
    if(row.refKind==='trace'){
      const tags=Array.isArray(record.tags)?record.tags:[];
      // Keep old records in MemOS for explicit historical retrieval, not
      // automatic personal proposals. Source-supported owner evidence only.
      if(!tags.includes('zy:src:owner')||!tags.includes('zy:scope:durable')||!tags.some(t=>typeof t==='string'&&t.startsWith('zy:msg:'))||
          typeof record.summary!=='string'||!record.summary||record.summary.length>140||
          typeof record.userText!=='string'||!record.userText.includes(record.summary))return null;
      return {...row,snippet:record.summary,scope:'durable-owner',ts:record.ts??record.updatedAt};
    }
    return {...row,scope:'experience',ts:record.ts??record.updatedAt};
  }catch{return null;}
}

/** Native traces list does not perform semantic retrieval, embedding or model calls. */
export async function probeOwnerMemory({growthMemory,memosUrl,signal,fetchImpl=fetch}={}){
  if(growthMemory){
    try{return await growthMemory({op:'probe'},signal);}
    catch(e){if(signal?.aborted)signal.throwIfAborted();return fail(nativeReason(e));}
  }
  const base=viewer(memosUrl);
  if(!base)return fail(memosUrl?'memos-url-not-local':'memos-not-configured');
  const opts={signal,fetchImpl};let owner=null;
  try{
    owner=await subject(base,opts);
    let result;
    // Long native Work turns can contain large tool records. Use a smaller
    // recent page only when the bounded response is exceeded; do not lock out
    // an otherwise working owner merely because one old task was big.
    for(const limit of [12,4,1]){
      const query=new URLSearchParams({ownerAgentKind:owner.agentKind,ownerProfileId:owner.profileId,limit:String(limit),includeTotal:'true'});
      try{result=await json(base,`/api/v1/traces?${query}`,opts);break;}
      catch(e){if(e.message!=='memos-response-limit'||limit===1)throw e;}
    }
    if(!Array.isArray(result?.traces))return {...fail('memos-invalid-traces'),owner,mode:'signal'};
    const rows=result.traces.filter(r=>owned(r,owner)&&idOkay(r.id)).slice(0,12);
    // Preserve no free-form text in a signal or in a run record. Content hashes
    // change on correction, deletion, or new captured learning; query order is immaterial.
    const revisions=rows.map(row=>[row.id,digest([row.ts??null,row.userText??null,row.summary??null,row.agentText??null,row.tags??null])])
      .sort((a,b)=>a[0].localeCompare(b[0]));
    const memoryFingerprint=digest([owner.agentKind,owner.profileId,Number.isSafeInteger(result.total)?result.total:null,revisions]);
    if(!sameSubject(owner,await subject(base,opts)))return fail('memos-subject-changed');
    return {available:true,reason:null,hits:[],owner,memoryFingerprint,mode:'signal'};
  }catch(e){if(signal?.aborted)signal.throwIfAborted();return {...fail(e.message==='memos-subject-unverified'?e.message:'memos-unavailable'),owner,mode:'signal'};}
}

export async function growthEvidenceCurrent(growthMemory,witnesses,signal){
  if(!growthMemory||!witnesses?.length)return true;
  try{return (await growthMemory({op:'verify',refs:witnesses},signal))?.ok===true;}
  catch{if(signal?.aborted)signal.throwIfAborted();return false;}
}
/** Local native keyword/ranked recall on admitted generation, separate from cheap probes. */
export async function recallOwnerMemory({growthMemory,memosUrl,query,signal,limit=4,expectedProbe,fetchImpl=fetch}={}){
  if(growthMemory){
    try{
      const before=await growthMemory({op:'probe'},signal);
      if(expectedProbe&&(!expectedProbe.available||!sameSubject(expectedProbe.owner,before.owner)||expectedProbe.memoryFingerprint!==before.memoryFingerprint))return fail('memos-signal-changed');
      const result=await growthMemory({op:'recall',query:text(query,160),limit},signal);
      const after=await growthMemory({op:'probe'},signal);
      if(!sameSubject(before.owner,result.owner)||!sameSubject(result.owner,after.owner)||before.memoryFingerprint!==after.memoryFingerprint)return fail('memos-signal-changed');
      const hits=[];
      for(const row of result.rows){
        const snippet=text(row.snippet,140);if(!snippet||!idOkay(row.refId)||row.scope!=='durable-owner')continue;
        hits.push({id:'mem-trace-'+row.refId,refKind:'trace',scope:row.scope,score:Number.isFinite(row.score)?row.score:null,snippet,at:new Date(row.ts).toISOString(),version:digest(['trace',row.refId,row.scope,snippet]).slice(0,16)});
      }
      return {available:true,reason:null,hits,mode:'native-owner-local',memoryFingerprint:after.memoryFingerprint,
        witnesses:result.rows.map(r=>({id:r.refId,version:r.version}))};
    }catch(e){if(signal?.aborted)signal.throwIfAborted();return fail(nativeReason(e));}
  }
  const base=viewer(memosUrl);
  if(!base)return fail(memosUrl?'memos-url-not-local':'memos-not-configured');
  const q=text(query,160);
  if(!q)return {available:true,reason:null,hits:[]};
  const opts={signal,fetchImpl};
  try{
    const owner=await subject(base,opts);
    if(expectedProbe?.owner&&!sameSubject(expectedProbe.owner,owner))return fail('memos-subject-changed');
    if(expectedProbe?.mode==='signal'&&expectedProbe.available===true){
      const check=await probeOwnerMemory({memosUrl,...opts});
      if(!check.available||check.memoryFingerprint!==expectedProbe.memoryFingerprint)return fail('memos-signal-changed');
    }
    const top=Math.max(1,Math.min(5,limit));
    const params=new URLSearchParams({q,top:String(top),agent:owner.agentKind});
    const result=await json(base,`/api/v1/memory/search?${params}`,{...opts,timeout:6500});
    if(!Array.isArray(result?.hits))return fail('memos-invalid-hits');
    if(!sameSubject(owner,await subject(base,opts)))return fail('memos-subject-changed');
    // Legacy beta snippets omit owner metadata. Verify original records in a
    // bounded parallel local read, never accepting foreign/hub/ownerless data.
    const detailDeadline=AbortSignal.timeout(2500);
    const detailSignal=signal?AbortSignal.any([signal,detailDeadline]):detailDeadline;
    const verified=await Promise.all(result.hits.slice(0,12).map(row=>verifyHit(base,row,owner,{...opts,signal:detailSignal})));
    if(!sameSubject(owner,await subject(base,opts)))return fail('memos-subject-changed');
    const hits=[];const seen=new Set();
    for(const row of verified){
      if(!row)continue;
      const snippet=text(String(row.snippet??'').split('→ call `memos_get')[0]);
      if(snippet.length<6)continue;
      const id=`mem-${row.refKind}-${row.refId}`;
      if(seen.has(id))continue;seen.add(id);
      const atMs=typeof row.ts==='number'?row.ts:Date.parse(row.ts??'');
      const at=Number.isFinite(atMs)&&Math.abs(atMs)<=8.64e15?new Date(atMs).toISOString():null;
      hits.push({id,refKind:row.refKind,scope:row.scope,score:Number.isFinite(row.score)?Number(row.score.toFixed(3)):null,snippet,at,version:digest([row.refKind,row.refId,row.scope,snippet]).slice(0,16)});
      if(hits.length===top)break;
    }
    return {available:true,reason:null,hits,memoryFingerprint:expectedProbe?.memoryFingerprint??null};
  }catch(e){if(signal?.aborted)signal.throwIfAborted();return fail(e.message==='memos-subject-unverified'?e.message:'memos-unavailable');}
}

// Need events are independent of durable preferences. The existing MemOS
// trace stores an exact owner quote offset plus native Chat message identity.
// No new store, model invocation or authority. A resolved/declined event
// links to an actual earlier source supplied to the same capture model.
function needProjection(row,owner){
  if(!owned(row,owner)||!idOkay(row.id)||typeof row.userText!=='string')return null;
  const tags=Array.isArray(row.tags)?row.tags.filter(t=>typeof t==='string'):[];
  if(!tags.includes('zy:src:owner')||!tags.includes('zy:surface:chat'))return null;
  const tagValue=prefix=>tags.find(t=>t.startsWith(prefix))?.slice(prefix.length);
  const state=tagValue('zy:need:state:'), compressed=tagValue('zy:cs:'),sessionId=compressed?'session-'+compressed:tagValue('zy:c:'), messageId=tagValue('zy:nm:');
  const quoteTag=tagValue('zy:need:q:')?.match(/^(\d+):(\d+)$/);
  const relatedSourceId=tagValue('zy:need:related:');
  if(!idOkay(sessionId)||!idOkay(messageId)||!tags.includes('zy:msg:'+messageId)||
      !['open','resolved','declined'].includes(state)||!quoteTag)return null;
  const start=Number(quoteTag[1]),len=Number(quoteTag[2]);
  const evidence=row.userText.slice(start,start+len);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(len)||len<3||len>140||evidence.length!==len||
      text(evidence,140)!==evidence||!Number.isFinite(row.ts))return null;
  return {sourceId:row.id,sessionId,messageId,state,evidence,observedAt:new Date(row.ts).toISOString(),
    ...(idOkay(relatedSourceId)?{relatedSourceId}:{}),at:row.ts};
}
function canonicalNeeds(records){
  const map=new Map(records.map(r=>[r.sourceId,r]));
  const rootFor=r=>{
    const seen=new Set();
    while(r.relatedSourceId){
      if(seen.has(r.sourceId))return null;
      seen.add(r.sourceId);
      const parent=map.get(r.relatedSourceId);
      // Unknown/deleted antecedent or impossible forward link is not a
      // fresh automatic opportunity. Do not guess a root based on wording.
      if(!parent||parent.at>r.at)return null;
      r=parent;
    }
    return r.sourceId;
  };
  const latest=new Map();
  const all=[];
  for(const row of records.sort((a,b)=>a.at-b.at||Number(a.state!=='open')-Number(b.state!=='open')||a.sourceId.localeCompare(b.sourceId))){
    const rootSourceId=rootFor(row);
    if(!rootSourceId)continue;
    const origin={sessionId:row.sessionId,messageId:row.messageId,sourceId:row.sourceId,rootSourceId};
    const view={id:`mem-trace-${row.sourceId}`,sourceId:row.sourceId,rootSourceId,state:row.state,
      evidence:row.evidence,origin,observedAt:row.observedAt,version:digest([origin,row.state,row.evidence,row.at]).slice(0,16)};
    all.push(view);latest.set(rootSourceId,view);
  }
  return {latest:[...latest.values()].sort((a,b)=>b.observedAt.localeCompare(a.observedAt)),history:all.reverse().slice(0,12)};
}
/** Bounded local native owner traces, no semantic/embedding/model operation.
 * Called only after the existing growth authorization admits a preparation
 * evaluation; final execution independently verifies the actual native event.
 */
export async function readOwnerNeeds({growthMemory,memosUrl,signal,fetchImpl=fetch}={}){
  if(growthMemory){
    try{
      const result=await growthMemory({op:'needs'},signal);
      const rows=result.records.filter(n=>[n.sourceId,n.sessionId,n.messageId].every(idOkay)&&n.evidence===text(n.evidence,140)&&Number.isFinite(n.at))
        .map(n=>({...n,observedAt:new Date(n.at).toISOString()}));
      const scoped=canonicalNeeds(rows),active=scoped.latest.filter(r=>r.state==='open');
      return {available:true,owner:result.owner,open:active.slice(0,6),active,history:scoped.history};
    }catch(e){if(signal?.aborted)signal.throwIfAborted();return {available:false,reason:nativeReason(e),open:[],history:[]};}
  }
  const base=viewer(memosUrl);if(!base)return {available:false,reason:'memos-not-configured',open:[],history:[]};
  const opts={signal,fetchImpl};
  try{
    const owner=await subject(base,opts);
    let offset=0;const records=new Map();
    // Bounded recent owner context; after a new mention old canonical links
    // can be followed by exact native ID, not inferred from another subject.
    while(offset<96){
      let result=null;
      for(const limit of [24,8,2]){
        const q=new URLSearchParams({ownerAgentKind:owner.agentKind,ownerProfileId:owner.profileId,limit:String(Math.min(limit,96-offset)),offset:String(offset),includeTotal:'false'});
        try{result=await json(base,`/api/v1/traces?${q}`,opts);break;}
        catch(e){if(e.message!=='memos-response-limit'||limit===2)throw e;}
      }
      if(!Array.isArray(result?.traces))throw Error('memos-invalid-traces');
      for(const row of result.traces){const need=needProjection(row,owner);if(need)records.set(need.sourceId,need);}
      if(!Number.isSafeInteger(result.nextOffset)||result.nextOffset<=offset)break;
      offset=result.nextOffset;
    }
    // Exact bounded ancestor lookups for older linked concerns. Historical
    // records never gain a new open state because of this read.
    for(let depth=0;depth<4;depth++){
      const missing=[...new Set([...records.values()].map(r=>r.relatedSourceId).filter(id=>id&&!records.has(id)))].slice(0,10);
      if(!missing.length)break;
      let added=0;
      for(const id of missing){
        try{
          const row=await json(base,`/api/v1/traces/${encodeURIComponent(id)}`,opts);
          const need=needProjection(row,owner);
          if(need&&need.sourceId===id){records.set(id,need);added++;}
        }catch{/* deleted or unverified */}
      }
      if(!added)break;
    }
    if(!sameSubject(owner,await subject(base,opts)))throw Error('memos-subject-changed');
    const scoped=canonicalNeeds([...records.values()]);
    const active=scoped.latest.filter(r=>r.state==='open');
    return {available:true,owner,open:active.slice(0,6),active,history:scoped.history};
  }catch(e){if(signal?.aborted)signal.throwIfAborted();return {available:false,reason:'owner-or-memory-unavailable',open:[],history:[]};}
}
/** Exact current open source guard. Does not imply authority or allocate funds. */
export async function verifyProactivePreparationSource({growthMemory,memosUrl,origin,signal,fetchImpl=fetch}={}){
  if(!origin||!['sessionId','messageId','sourceId','rootSourceId'].every(k=>idOkay(origin[k])))return {ok:false,reason:'source-mismatch'};
  const current=await readOwnerNeeds({growthMemory,memosUrl,signal,fetchImpl});
  if(!current.available)return {ok:false,reason:current.reason??'owner-or-memory-unavailable'};
  const active=current.active.find(r=>r.sourceId===origin.sourceId&&r.rootSourceId===origin.rootSourceId);
  if(!active)return {ok:false,reason:current.history.some(r=>r.rootSourceId===origin.rootSourceId)?'source-no-longer-open':'source-missing'};
  if(active.origin.sessionId!==origin.sessionId||active.origin.messageId!==origin.messageId)return {ok:false,reason:'source-mismatch'};
  return {ok:true,origin:active.origin,owner:current.owner,evidence:active.evidence,observedAt:active.observedAt,version:active.version};
}
