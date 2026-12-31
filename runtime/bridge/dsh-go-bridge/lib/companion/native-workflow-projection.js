// Read-only projection of actual native background workflow jobs belonging
// to a directly authenticated top-level companion turn. Uses the existing
// native Session projection cache, not a second task store or dispatcher.
// The rc.4 workflow starter records run-start synchronously inside jobs.start,
// immediately before native job/registered. Require that exact adjacent pair,
// matching top-level call/root IDs and native job owner, or do not link them.
import {createHash} from 'node:crypto';
const KEY='dshGoOwnerNativeWorkflows',CHAT='dsh-go-companion';
const MAX_RUNS=128,MAX_CHILDREN=256;
const ID=/^[A-Za-z0-9_.:@-]{1,180}$/u;
const isId=x=>typeof x==='string'&&ID.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const str=(x,n=120)=>typeof x==='string'?x.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,n):'';
const label=(x,fallback='原生后台子任务')=>{const s=str(x);return !s||/(?:Bearer\s|sk-[a-z0-9_-]+|(?:密码|密钥|令牌|secret|password|api[_ -]?key)\s*[:：=])/iu.test(s)?fallback:s;};
const empty=()=>({rows:[],runs:[],coverage:'unknown'});
const nativeOwner=d=>d?.role==='user'&&d.source?.kind==='user'&&isId(d.id)&&typeof d.source.rpcId==='string'&&!!d.source.rpcId&&(!d.source.principal||d.source.principal.kind==='owner');
const terminalJob=x=>typeof x==='string'&&/^(?:completed|failed|stopped|killed|cancelled|interrupted|error|aborted)$/u.test(x);
const ownerId=d=>typeof d.source?.principal?.id==='string'&&isId(d.source.principal.id)?d.source.principal.id:'owner';
const asMs=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:typeof v==='string'&&Number.isFinite(Date.parse(v))?Date.parse(v):null;
function stateSchema(value){
 if(!value||value.v!==1||!isId(value.sessionId)||typeof value.eligible!=='boolean'||!Array.isArray(value.runs)||
   value.runs.length>MAX_RUNS+64||!Array.isArray(value.calls)||value.calls.length>64||typeof value.truncated!=='boolean')throw Error('invalid native workflow projection');
 // Native cache never stores scripts, raw owner text, outputs or credentials.
 for(const r of value.runs)if(!isId(r.runId)||!isId(r.jobId)||!isId(r.callId)||!isId(r.ownerMessageId)||!isId(r.ownerId)||
   !Array.isArray(r.children)||r.children.length>MAX_CHILDREN||!Number.isSafeInteger(r.registeredSeq)||
   !r.children.every(c=>isId(c.childId)&&Number.isSafeInteger(c.ordinal)&&Number.isSafeInteger(c.startSeq)))throw Error('invalid projected workflow row');
 return value;
}
function viewSchema(value){
 if(!value||value.v!==1||typeof value.truncated!=='boolean'||!isId(value.sessionId)||!Array.isArray(value.runs))throw Error('invalid native workflow view');
 return value;
}
export function initWorkflowProjection(header,inheritedEventCount=0){
 return {v:1,sessionId:header.id,eligible:header.isSeeded!==true&&!header.parentSession&&inheritedEventCount===0,
  preset:header.agentPreset??null,turn:null,owner:null,calls:[],candidate:null,runs:[],truncated:false,
  childProof:header.origin==='subagent'&&header.agentPreset===CHAT&&isId(header.parentSession)&&inheritedEventCount===0?{parentId:header.parentSession,turn:null,startSeq:null,relaySeq:null,endSeq:null,reason:null}:null};
}
export function applyWorkflowProjection(state,event){
 const d=event.data??{},seq=event.seq;
 if(!Number.isSafeInteger(seq))return state;
 // A workflow child uses its original first delegated native turn only.
 // Native projection retains the exact proof across cold history windows and
 // any later manual messages; no last-turn guess can green an earlier job.
 if(state.childProof){
  const p=state.childProof;
  if(p.startSeq===null&&event.type==='turn/start'&&Number.isSafeInteger(d.turn))
   return {...state,childProof:{...p,turn:d.turn,startSeq:seq}};
  if(p.startSeq!==null&&p.endSeq===null&&p.relaySeq===null&&event.type==='user/message'&&d.source?.kind==='agent-message'&&d.source.senderSessionId===p.parentId)
   return {...state,childProof:{...p,relaySeq:seq}};
  if(p.startSeq!==null&&p.endSeq===null&&event.type==='turn/end'&&p.turn===d.turn)
   return {...state,childProof:{...p,endSeq:seq,reason:str(d.reason?.kind,40)||'unknown'}};
  return state;
 }
 if(!state.eligible)return state;
 if(event.type==='agent-preset/selected')return {...state,preset:d.agentPreset??null};
 // Registered workflows continue receiving lifecycle facts after the owner
 // turn ends. A later manual/Chat turn is not additional workflow authority.
 if(event.type==='turn/start')return {...state,turn:d.turn,owner:null,calls:[],candidate:null};
 if(event.type==='turn/end')return {...state,turn:null,owner:null,calls:[],candidate:null};
 if(event.type==='user/message'&&d.source?.kind==='user'){
  return {...state,owner:state.preset===CHAT&&nativeOwner(d)?{id:d.id,ownerId:ownerId(d),rpcHash:hash(d.source.rpcId)}:null};
 }
 if(event.type==='tool/call'&&d.name==='workflow'&&state.preset===CHAT&&state.owner&&d.turn===state.turn&&isId(d.callId)){
  let a;try{a=JSON.parse(d.arguments);}catch{return state;}
  const name=str(a?.meta?.name,180);
  if(a?.run_in_background!==true||!name)return state;
  // Store only a hash of the actual meta name for linkage and a safe label.
  const call={callId:d.callId,turn:d.turn,seq,nameHash:hash(name),ownerMessageId:state.owner.id,ownerId:state.owner.ownerId,ownerEventRef:state.owner.rpcHash};
  return {...state,calls:[...state.calls,call].slice(-64)};
 }
 if(event.type==='tool-workflow/run-start'&&isId(d.runId)&&state.calls.length){
  return {...state,candidate:{runId:d.runId,seq,nameHash:hash(str(d.name,180)),label:label(d.name,'原生后台工作流')}};
 }
 if(event.type==='job/registered'&&d.kind==='workflow'&&d.owner===state.sessionId&&isId(d.jobId)&&isId(d.toolCall?.callId)&&d.toolCall.rootCallId===d.toolCall.callId){
  const call=state.calls.find(c=>c.callId===d.toolCall.callId),v=state.candidate;
  // No text-based extraction, no guessed label-only match, no foreground
  // runs or nested tool calls. Concurrent runs are disambiguated by the
  // native synchronous adjacent registration boundary.
  if(!call||!v||v.seq+1!==seq||call.seq>=v.seq||v.nameHash!==call.nameHash||hash(str(d.label,180))!==call.nameHash||state.runs.some(r=>r.runId===v.runId||r.jobId===d.jobId))return state;
  const r={runId:v.runId,jobId:d.jobId,callId:call.callId,ownerMessageId:call.ownerMessageId,ownerId:call.ownerId,ownerEventRef:call.ownerEventRef,
   turn:call.turn,label:v.label,registeredSeq:seq,updatedSeq:seq,startedAtMs:asMs(d.startedAt),jobState:'registered',children:[]};
  let runs=[...state.runs,r],truncated=state.truncated;
  while(runs.length>MAX_RUNS){const at=runs.findIndex(x=>terminalJob(x.jobState));if(at<0)break;runs.splice(at,1);truncated=true;}
  return {...state,runs,candidate:null,truncated};
 }
 const i=state.runs.findIndex(r=>(event.type.startsWith('tool-workflow/')&&r.runId===d.runId)||
  (event.type==='job/settled'&&r.jobId===d.jobId&&d.kind==='workflow'&&d.owner===state.sessionId&&d.toolCall?.callId===r.callId&&d.toolCall?.rootCallId===r.callId));
 if(i<0)return state;
 const r=state.runs[i];let next=r,truncated=state.truncated;
 if(event.type==='tool-workflow/agent-start'&&isId(d.childId)&&Number.isSafeInteger(d.seq)&&d.seq>=0){
  if(state.runs.some(x=>x.children.some(c=>c.childId===d.childId))||r.children.some(c=>c.ordinal===d.seq))return state;
  if(r.children.length>=MAX_CHILDREN)return {...state,truncated:true};
  next={...r,updatedSeq:seq,children:[...r.children,{childId:d.childId,ordinal:d.seq,label:label(d.label),startSeq:seq}]};
 }else if(event.type==='tool-workflow/agent-end'&&Number.isSafeInteger(d.seq)){
  if(!r.children.some(c=>c.ordinal===d.seq&&c.endSeq===undefined))return state;
  next={...r,updatedSeq:seq,children:r.children.map(c=>c.ordinal===d.seq&&c.endSeq===undefined?{...c,endSeq:seq,outcome:str(d.outcome,40)||'unknown'}:c)};
 }else if(event.type==='tool-workflow/run-end'&&r.runEndSeq===undefined){
  next={...r,updatedSeq:seq,runEndSeq:seq,runStopReason:str(d.stopReason,40)||'unknown'};
 }else if(event.type==='job/settled'&&!r.jobEndSeq){
  next={...r,updatedSeq:seq,jobEndSeq:seq,jobState:str(d.status,40)||'unknown',finishedAtMs:asMs(d.finishedAt),producerReported:d.producerReported===true};
 }
 if(next===r)return state;
 const runs=state.runs.slice();runs[i]=next;return {...state,runs,truncated};
}
export const workflowProjectionDefinition={key:KEY,stateVersion:2,stateSchema:{parse:stateSchema},
 init:initWorkflowProjection,apply:applyWorkflowProjection,wire:{summary:false,viewSchema:{parse:viewSchema},
 view:s=>({v:1,sessionId:s.sessionId,truncated:s.truncated,runs:s.runs,childProof:s.childProof??null})}};
export function mountNativeWorkflowProjection(ctx){
 ctx.inject(['sessionProjections'],scope=>{
  let handle,closed=false;
  scope.effect(()=>()=>{closed=true;return handle?.dispose();},'dsh-go: native background workflow projection');
  Promise.resolve(scope.get('sessionProjections').register(workflowProjectionDefinition)).then(async h=>{if(closed)await h.dispose();else handle=h;}).catch(()=>{});
 });
}
export const nativeWorkflowTaskId=(parent,child)=>'muse-wf-'+hash(parent+'\0'+child).slice(0,48);
function jobStatus(ctx,parent,r){
 if(r.jobEndSeq!==undefined)return r.jobState;
 try{
  const j=ctx.get('jobs')?.get?.(r.jobId,parent);
  // Native caller-fenced live job registry; no read/output/cursor mutation.
  if(j&&j.id===r.jobId&&['running','stopping'].includes(j.status))return j.status;
 }catch{}
 return 'unconfirmed';
}
async function childHeader(ctx,id,signal){
 const live=ctx.get('sessions')?.get?.(id);if(live?.header?.id===id)return live.header;
 const stored=await ctx.get('sessionPersistence')?.stat?.(id,{signal});return stored?.header?.id===id?stored.header:null;
}
const nativeChildCache=new Map();
async function childState(ctx,parent,r,c,workflowState,signal){
 const header=await childHeader(ctx,c.childId,signal);
 if(header?.parentSession!==parent||header.origin!=='subagent'||header.agentPreset!==CHAT||!isId(header.id))return null;
 const controller=ctx.get('sessionController');let state=null,events=[];
 let status='failed',outcome='unavailable',detail='原生子任务状态未核实；不要重复提交。',end=null;
 try{
  state=await controller.state({sessionId:c.childId},signal);
  const key=parent+'\0'+c.childId+'\0'+String(state?.cursor);
  let proof=nativeChildCache.get(key);
  if(!proof&&(c.endSeq!==undefined||state?.running!==true)){
   const p=await controller.projections({sessionId:c.childId},signal);
   proof=p?.kind==='sequenced'?p.values?.[KEY]?.childProof:null;
   if(proof?.parentId===parent&&Number.isSafeInteger(proof.startSeq)&&Number.isSafeInteger(proof.relaySeq)&&
      Number.isSafeInteger(proof.endSeq)&&proof.startSeq<proof.relaySeq&&proof.relaySeq<proof.endSeq&&Number.isSafeInteger(proof.turn)){
    if(nativeChildCache.size>=128)nativeChildCache.delete(nativeChildCache.keys().next().value);
    nativeChildCache.set(key,proof);
   }else proof=null;
  }
  if(proof)end={seq:proof.endSeq,data:{turn:proof.turn,reason:{kind:proof.reason}}};
  if(c.outcome==='completed'&&end?.data?.reason?.kind==='completed'){
   status='completed';outcome='native_workflow_child_completed_unverified';detail='原生子任务已结束；此状态不代表已单独核验成果或父任务最终交付。';
  }else if(c.endSeq!==undefined&&c.outcome!=='completed'){
   status='failed';outcome='native_workflow_child_'+(str(c.outcome,40)||'unknown');detail='原生工作流记录该子任务未正常结束。';
  }else if(c.endSeq===undefined&&state?.running===true&&['running','stopping'].includes(workflowState)){
   status=Array.isArray(state.pendingInput)&&state.pendingInput.length?'waiting_approval':'running';outcome='native_workflow_child_active';detail='原生后台工作流子任务；继续由原任务执行。';
  }else if(c.endSeq===undefined&&['running','stopping'].includes(workflowState)&&state?.running===false&&!end){
   status='pending';outcome='native_workflow_child_pending';detail='已存在真实原生子会话，等待其实际执行。';
  }
 }catch{/* unknown, never claim running or completed */}
 const taskId=nativeWorkflowTaskId(parent,c.childId),createdAtMs=asMs(header.createdAt)??r.startedAtMs??0;
 return {taskId,requestId:'native-workflow-'+hash(parent+'\0'+r.runId+'\0'+c.childId),originType:'native-workflow',
  nativeWorkflowId:r.runId,nativeWorkflowJobId:r.jobId,workflowState,originChatMessageId:r.ownerMessageId,
  originEventRef:r.ownerEventRef,stateSeq:r.updatedSeq,
  chat:{sessionId:parent},work:{sessionId:c.childId,created:true,link:'dsh-work://session/'+c.childId},
  title:c.label,goal:c.label,status,outcome,detail,createdAtMs,createdAt:new Date(createdAtMs).toISOString(),
  updatedAt:new Date(r.finishedAtMs??createdAtMs).toISOString(),pendingInput:status==='waiting_approval'?['native-approval']:[],
  native:{active:state?.active??null,running:c.endSeq!==undefined?false:typeof state?.running==='boolean'?state.running:null,turn:end?.data?.turn??null,endSeq:end?.seq??null},
  ...(outcome.includes('stopped')||outcome.includes('killed')||outcome.includes('cancelled')?{controlState:'stopped'}:{})};
}
export async function readNativeWorkflowTasks(ctx,parent,{limit=20,taskId,signal=AbortSignal.timeout(5000),owner}={}){
 if(!isId(parent))return empty();
 try{
  const header=await childHeader(ctx,parent,signal);if(!header||header.parentSession||header.isSeeded===true)return empty();
  const p=await ctx.get('sessionController')?.projections?.({sessionId:parent},signal);
  const projected=p?.kind==='sequenced'?p.values?.[KEY]:null;
  if(!projected||projected.sessionId!==parent||!Array.isArray(projected.runs))return empty();
  const runs=projected.runs.filter(r=>!owner||r.ownerId==='owner'||r.ownerId===owner);
  // Sort latest children, verify native header and exact live/end state.
  const matching=runs.flatMap(r=>r.children.map(c=>({r,c}))).filter(({c})=>!taskId||nativeWorkflowTaskId(parent,c.childId)===taskId)
   .sort((a,b)=>b.r.registeredSeq-a.r.registeredSeq||b.c.startSeq-a.c.startSeq);
  const selected=matching.slice(0,taskId?1:limit);
  const statuses=new Map(runs.map(r=>[r.runId,jobStatus(ctx,parent,r)]));
  const rows=[];
  for(let i=0;i<selected.length;i+=4){
   const batch=await Promise.all(selected.slice(i,i+4).map(({r,c})=>childState(ctx,parent,r,c,statuses.get(r.runId),signal).catch(()=>null)));
   rows.push(...batch.filter(Boolean));
  }
  return {rows,runs:runs.slice(-50).map(r=>({runId:r.runId,jobId:r.jobId,originChatMessageId:r.ownerMessageId,state:statuses.get(r.runId),nativeChildCount:r.children.length})),
   matchingCount:matching.length,selectedCount:selected.length,hasMore:matching.length>selected.length,
   coverage:projected.truncated||matching.length>selected.length||rows.length!==selected.length?'bounded':'complete'};
 }catch{return empty();}
}
