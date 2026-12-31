// The one owner Chat is a native DSH session. This file stores only its
// selection, not messages, execution state, memory, or a second Agent.
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const PRESET='dsh-go-companion';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ID=/^[A-Za-z0-9._:-]{1,180}$/;
const REQUEST=/^[A-Za-z0-9._:-]{8,180}$/;
class SelectionError extends Error{constructor(code,status){super(code);this.code=code;this.status=status;}}
const fail=(code,status=409)=>{throw new SelectionError(code,status);};
const now=()=>new Date().toISOString();
function safeTitle(s){return typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,240):null;}
function jsonFile(file){const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>32768)fail('main-chat/state-unavailable',503);return JSON.parse(readFileSync(file,'utf8'));}
function validState(s){return s?.v===1&&UUID.test(s.scopeId)&&Number.isSafeInteger(s.revision)&&s.revision>=0&&(s.sessionId===null||ID.test(s.sessionId))&&(s.updatedAt===null||typeof s.updatedAt==='string')&&(s.pending===null||(s.pending&&REQUEST.test(s.pending.requestId)&&ID.test(s.pending.sessionId)&&typeof s.pending.startedAt==='string'))&&(s.lastCreateRequestId===undefined||REQUEST.test(s.lastCreateRequestId));}
function rowsOf(value){if(!Array.isArray(value?.items))fail('main-chat/session-directory-unavailable',503);return value.items;}
const eligible=r=>r&&ID.test(r.sessionId)&&r.origin!=='subagent'&&!r.parentSessionId&&r.projections?.values?.agentPreset===PRESET;
const projectedChat=v=>v?.kind==='sequenced'&&v?.values?.agentPreset===PRESET&&!v?.values?.subagent?.parentSessionId;
function candidates(rows){return rows.filter(eligible).map(r=>({sessionId:r.sessionId,title:safeTitle(r.projections.values.title),updatedAt:Number.isFinite(r.updatedAt)?r.updatedAt:null,blank:r.blank===true})).sort((a,b)=>(b.updatedAt??0)-(a.updatedAt??0)||a.sessionId.localeCompare(b.sessionId));}

export function createOwnerMainChat({home,controller}){
  if(typeof home!=='string'||!home)return null;
  const dir=join(home,'dsh-go'),file=join(dir,'owner-main-chat.json'),lock=file+'.lock';
  let chain=Promise.resolve();
  function read(){try{const s=jsonFile(file);if(!validState(s))fail('main-chat/state-unavailable',503);return s;}catch(e){if(e instanceof SelectionError)throw e;if(e?.code==='ENOENT')return null;fail('main-chat/state-unavailable',503);}}
  function commit(s){const tmp=file+'.tmp-'+randomUUID();let fd;try{fd=openSync(tmp,'wx',0o600);writeFileSync(fd,JSON.stringify(s)+'\n');fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(tmp,file);const d=openSync(dir,'r');try{fsyncSync(d);}finally{closeSync(d);}const observed=read();if(JSON.stringify(observed)!==JSON.stringify(s))fail('main-chat/readback-unconfirmed',503);return observed;}finally{if(fd!==undefined)try{closeSync(fd);}catch{};try{unlinkSync(tmp);}catch{}}}
  async function withLock(fn){const next=chain.then(async()=>{
    mkdirSync(dir,{recursive:true,mode:0o700});let fd;
    for(let attempt=0;attempt<2;attempt++){
      try{fd=openSync(lock,'wx',0o600);writeFileSync(fd,JSON.stringify({pid:process.pid}));break;}catch(e){
        if(e?.code!=='EEXIST')throw e;
        // Only recycle a crashed process lock, never an active holder, unknown or corrupt lock.
        let old;try{old=jsonFile(lock);}catch{fail('main-chat/write-busy',409);}
        if(!Number.isSafeInteger(old?.pid)||old.pid<1)fail('main-chat/write-busy');
        try{process.kill(old.pid,0);fail('main-chat/write-busy');}catch(e){if(e instanceof SelectionError)throw e;if(e?.code!=='ESRCH')fail('main-chat/write-busy');}
        // Verify the same lock owner is still on disk before deleting it;
        // never deliberately unlink a newly acquired active lock.
        try{if(jsonFile(lock)?.pid!==old.pid)fail('main-chat/write-busy');unlinkSync(lock);}catch{fail('main-chat/write-busy');}
      }
    }
    if(fd===undefined)fail('main-chat/write-busy');
    try{return await fn();}finally{try{closeSync(fd);}finally{try{unlinkSync(lock);}catch{}}}
  });chain=next.then(()=>undefined,()=>undefined);return next;}
  async function initial(){let state=read();if(state)return state;return withLock(async()=>read()??commit({v:1,scopeId:randomUUID(),revision:0,sessionId:null,updatedAt:null,pending:null}));}
  const ctl=()=>{const c=controller();if(!c||typeof c.list!=='function'||typeof c.projections!=='function'||typeof c.create!=='function')fail('main-chat/native-unavailable',503);return c;};
  async function directory(signal){try{return rowsOf(await ctl().list({},signal));}catch(e){if(e instanceof SelectionError)throw e;fail('main-chat/session-directory-unavailable',503);}}
  async function list(signal){return candidates(await directory(signal));}
  async function projection(id,signal){try{const p=await ctl().projections({sessionId:id},signal);if(p!==null&&p?.kind!=='sequenced')fail('main-chat/session-unconfirmed',503);return p;}catch(e){if(e instanceof SelectionError)throw e;fail('main-chat/session-unavailable',503);}}
  async function view(state,{signal,includeCandidates=false,cursor=null,limit=100}={}){
    let status='unbound';if(state.sessionId){const p=await projection(state.sessionId,signal);status=projectedChat(p)?'bound':'missing';}
    let available=[];if(status!=='bound'||includeCandidates)available=await list(signal);
    if(cursor!==null&&!ID.test(cursor))fail('main-chat/invalid-cursor',400);
    let offset=0;if(cursor!==null){const i=available.findIndex(c=>c.sessionId===cursor);if(i<0)fail('main-chat/stale-cursor');offset=i+1;}
    const size=Math.min(500,Math.max(1,Number.isSafeInteger(limit)?limit:100));const page=available.slice(offset,offset+size);
    return {scopeId:state.scopeId,revision:state.revision,status,sessionId:state.sessionId,updatedAt:state.updatedAt,candidates:page,candidateCount:available.length,nextCursor:offset+page.length<available.length?page.at(-1)?.sessionId??null:null,pendingCreate:state.pending!==null};
  }
  async function get(options={}){return view(await initial(),options);}
  async function update(input,signal){
    if(!input||input.confirm!==true||!Number.isSafeInteger(input.expectedRevision)||!['bind','create'].includes(input.action))fail('main-chat/invalid-action',400);
    await initial();return withLock(async()=>{
      let state=read();if(!state)fail('main-chat/state-unavailable',503);
      // Idempotent result for a client retry of the same pre-reserved create.
      if(input.action==='create'&&REQUEST.test(input.requestId??'')&&state.lastCreateRequestId===input.requestId&&state.sessionId&&projectedChat(await projection(state.sessionId,signal)))return view(state,{signal});
      if(input.expectedRevision!==state.revision)fail('main-chat/revision-conflict');
      if(input.action==='bind'){
        if(!ID.test(input.sessionId??''))fail('main-chat/invalid-session',400);
        const rows=await list(signal);if(!rows.some(r=>r.sessionId===input.sessionId)||!projectedChat(await projection(input.sessionId,signal)))fail('main-chat/not-chat',409);
        if(state.sessionId===input.sessionId&&state.pending===null)return view(state,{signal});
        // Preserve every old native session and task. A pending earlier create
        // becomes an ordinary historical candidate; its data is never deleted.
        state=commit({...state,revision:state.revision+1,sessionId:input.sessionId,updatedAt:now(),pending:null,lastCreateRequestId:undefined});return view(state,{signal});
      }
      if(!REQUEST.test(input.requestId??''))fail('main-chat/invalid-request-id',400);
      if(state.sessionId!==null&&projectedChat(await projection(state.sessionId,signal)))fail('main-chat/already-bound');
      const directoryRows=await directory(signal);const existing=candidates(directoryRows);
      if(existing.some(r=>r.sessionId!==state.pending?.sessionId))fail('main-chat/selection-required');
      // A cold migration hint cannot prove there are no previous Chat sessions.
      if(directoryRows.some(r=>!r.parentSessionId&&r.origin!=='subagent'&&r.projections?.kind!=='sequenced'&&r.projections?.values?.agentPreset==null))fail('main-chat/directory-unconfirmed',503);
      // After a crash, an explicitly confirmed create resumes the original
      // reserved native ID even from another installation/requestId. No new
      // session is minted just because the initiating phone lost its state.
      if(state.pending===null){state=commit({...state,pending:{requestId:input.requestId,sessionId:'session-'+randomUUID(),startedAt:now()}});}
      const pending=state.pending;const before=await projection(pending.sessionId,signal);
      if(before!==null&&before!==undefined&&!projectedChat(before))fail('main-chat/create-collision');
      if(!projectedChat(before)){
        // Native named blank-session creation is idempotent. Reserve the ID
        // durably before invoking it; crash after native creation cannot mint
        // another ID or lose the session.
        let made;try{made=await ctl().create({sessionId:pending.sessionId,agentPreset:PRESET});}catch{fail('main-chat/create-unconfirmed',503);}
        if(made?.sessionId!==pending.sessionId||made?.agentPreset!==PRESET)fail('main-chat/create-unconfirmed',503);
      }
      if(!projectedChat(await projection(pending.sessionId,signal)))fail('main-chat/create-unconfirmed',503);
      // Rename is display-only, never becomes authority for choosing a Chat.
      try{await ctl().rename?.({sessionId:pending.sessionId,title:'Chat · '+pending.startedAt});}catch{}
      state=commit({...state,revision:state.revision+1,sessionId:pending.sessionId,updatedAt:now(),pending:null,lastCreateRequestId:input.requestId});return view(state,{signal});
    });
  }
  // Read-only durable binding predicate for in-process, owner-scoped
  // operations. No call can make this a new pointer or choose a new Chat.
  const isCurrent=pointer=>{try{const s=read();return !!s&&pointer?.status==='bound'&&
    s.scopeId===pointer.scopeId&&s.revision===pointer.revision&&s.sessionId===pointer.sessionId;}catch{return false;}};
  return {get,update,isCurrent};
}

export async function ownerMainChatRoute({req,res,url,isOwner,service,send,readBody}){
  res.setHeader('Cache-Control','no-store');if(!isOwner)return send(res,403,{v:1,ok:false,error:{code:'denied'}});
  if(!service)return send(res,503,{v:1,ok:false,error:{code:'main-chat/unavailable'}});
  const signal=AbortSignal.timeout(20000);try{
    let mainChat;if(req.method==='GET')mainChat=await service.get({signal,includeCandidates:url.searchParams.get('candidates')==='1',cursor:url.searchParams.get('cursor'),limit:url.searchParams.has('limit')?Number(url.searchParams.get('limit')):100});
    else if(req.method==='POST'){
      if(req.headers['content-type']?.split(';')[0]!=='application/json')fail('main-chat/invalid-content-type',400);
      mainChat=await service.update(JSON.parse((await readBody(req,4096)).toString('utf8')),signal);
    }else fail('main-chat/method-not-allowed',405);
    return send(res,200,{v:1,ok:true,mainChat});
  }catch(e){return send(res,e instanceof SelectionError?e.status:e instanceof SyntaxError?400:503,{v:1,ok:false,error:{code:e instanceof SelectionError?e.code:e instanceof SyntaxError?'main-chat/invalid-json':'main-chat/unavailable'}});}
}
