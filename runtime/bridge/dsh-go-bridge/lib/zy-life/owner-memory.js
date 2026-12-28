// A single read-only projection of the already installed local MemOS viewer.
// The owner namespace is discovered from native health, never from model input.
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
export async function probeOwnerMemory({memosUrl,signal,fetchImpl=fetch}={}){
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

/** Real native semantic recall only for admitted generation; never for scheduler probing. */
export async function recallOwnerMemory({memosUrl,query,signal,limit=4,expectedProbe,fetchImpl=fetch}={}){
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
