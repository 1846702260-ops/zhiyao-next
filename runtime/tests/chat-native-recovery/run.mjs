// Actual rc.4 native Work HTTP failure, model-selected recovery, original Chat result.
// DSH_PREFIX=/path/to/isolated-rc4-prefix node runtime/tests/chat-native-recovery/run.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here=dirname(fileURLToPath(import.meta.url));
const bridge=resolve(process.env.ZY_BRIDGE_DIR??join(here,'../../bridge/dsh-go-bridge'));
const scenario=process.env.ZY_RECOVERY_CASE??'success';
assert.ok(['success','baseline','budget','effect','auth','same-route','unknown-route','revoked'].includes(scenario));
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-native-recovery-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const alphaFile=join(cwd,'alpha.txt');await writeFile(alphaFile,'RECOVERY_ALPHA_READ_42\n');
const evidence={checks:[],startedAt:new Date().toISOString(),synthetic:true,scenario};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error(name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const patchText=await readFile(join(bridge,'cordis.patch.yml'),'utf8');
let shared=patchText.split('    # --- shared rows ---\n')[1];
shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridge,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridge,'lib/companion/live-persona.js'));
const {controlOverlay}=await import(pathToFileURL(join(bridge,'lib/companion/control-overlay.js')));
shared=controlOverlay(shared,bridge)+'\n    - id: recovery-budget\n      name: '+join(here,'budget.mjs')+'\n';
const patch=join(root,'overlay.yml');
await writeFile(patch,'- id: llm-deepseek\n  config:\n    retryPolicy:\n      mode: normal\n      maxRetries: 1\n      retryableCodes: [SERVER]\n      backoff: {initialDelayMs: 20, maxDelayMs: 20, jitterRatio: 0}\n- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridge,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
const objective='读取工作区 alpha.txt 并向我回报';
let failedCalls=0,reviewPrompts=0,reviewAttempted=false,recoveryCalls=0,parentTaskId=null,wireModels=[];
let releaseFirstFailure;const firstFailureGate=new Promise(r=>{releaseFirstFailure=r;});
const recoveryInput=()=>({action:'recover-work',taskId:parentTaskId,provider:'deepseek-official',
  model:scenario==='same-route'?'deepseek-flash':scenario==='unknown-route'?'unlisted-model':'deepseek-v4-pro',reasoningEffort:'off'});
function recover(){recoveryCalls++;return {name:'zy_read',input:recoveryInput()};}
function decide(body){
 const system=textOf(body.system), messages=body.messages??[], last=messages.at(-1);
 const user=textOf([...messages].reverse().find(x=>x.role==='user')?.content);
 const previous=messages.map(m=>textOf(m.content)).join('\n');
 const results=Array.isArray(last?.content)?last.content.filter(x=>x.type==='tool_result'):[];
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(system))return {text:'Synthetic recovery'};
 const isWorker=!system.includes('这是有原生工具能力的知遥主对话。')&&previous.includes('本次唯一执行目标：'+objective);
 if(isWorker){
   wireModels.push({kind:'work',model:body.model});
   if(body.model==='deepseek-flash'){
     if(scenario==='effect'&&!results.length)return {name:'read',input:{file_path:alphaFile}};
     failedCalls++;return {httpError:scenario==='auth'?403:503};
   }
   if(results.length){
     const out=textOf(results.at(-1).content);
     return {text:out.includes('RECOVERY_ALPHA_READ_42')?'RECOVERY_ALPHA_READ_42':'RECOVERY_RESULT_UNKNOWN'};
   }
   return {name:'read',input:{file_path:alphaFile}};
 }
 wireModels.push({kind:'chat',model:body.model});
 // Native foreground yield can leave the committed previous turn's tool
 // result and the fresh review notice in the same provider user envelope.
 // Only the current review tool result controls its replay, not the
 // previous durable Work acceptance embedded in that envelope.
 const reviewing=user.includes('请复核原对话中')||user.includes('以下执行资料');
 const priorAcceptance=results.some(r=>textOf(r.content).includes('"admissionDurable":true'));
 if(results.length&&!(reviewing&&priorAcceptance)){
   const out=textOf(results.at(-1).content);
   // This later owner request is read-only status. Report only the returned
   // linked pair and states, never mistake the two rows as independent tasks.
   try{
     const value=JSON.parse(out);
     if(Array.isArray(value.tasks)){
       const parent=value.tasks.find(x=>x.recoveryTaskId),child=value.tasks.find(x=>x.recoveryParentTaskId);
       const linked=!!parent&&!!child&&parent.recoveryTaskId===child.taskId&&child.recoveryParentTaskId===parent.taskId;
       return {text:'RECOVERY_STATUS parent='+String(parent?.status??'unknown')+' child='+String(child?.status??'unknown')+' linked='+linked};
     }
   }catch{}
   if(out.includes('RECOVERY_ALPHA_READ_42'))return {text:'RECOVERY_ALPHA_READ_42'};
   if(out.includes('unauthorized')&&scenario==='baseline')return {text:'RECOVERY_BASELINE_REFUSED'};
   if(recoveryCalls>0){
     if(scenario==='success'&&recoveryCalls===1)return recover(); // exact same action replay
     return {text:/accepted|duplicate|taskId/.test(out)&&!/"ok"\s*:\s*false/.test(out)?'RECOVERY_REQUEST_ACKNOWLEDGED':'RECOVERY_REQUEST_DENIED'};
   }
   if(out.includes('accepted'))return {text:'RECOVERY_ACCEPTED'};
   return {text:'RECOVERY_RESULT_UNKNOWN'};
 }
 if(user.includes('请复核原对话中')||user.includes('以下执行资料')){
   reviewPrompts++;
   if(user.includes('RECOVERY_ALPHA_READ_42'))return {text:'RECOVERY_ALPHA_READ_42'};
   reviewAttempted=true;
   if(scenario==='baseline')return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective,criteria:'回报文件内容'}};
   // Model receives the actual original failed task ID, never generates it.
   const id=user.match(/"taskId"\s*:\s*"(muse-[A-Za-z0-9_-]+)"/u)?.[1];
   if(!id)return {text:'RECOVERY_NO_NATIVE_PARENT_ID'};
   parentTaskId=id;
   if(recoveryCalls>=2&&scenario==='success')return {text:'RECOVERY_REQUEST_ALREADY_ATTEMPTED'};
   return recover();
 }
 if(user.includes('FIXTURE_STATUS'))return {name:'zy_read',input:{action:'status'}};
 if(user.includes('FIXTURE_OWNER_REVOKE'))return {text:'RECOVERY_OWNER_REVOCATION_ACKNOWLEDGED'};
 if(user.includes('FIXTURE_RECOVERY'))return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective,criteria:'回报文件内容'}};
 return {text:'RECOVERY_NO_ACTION'};
}
let requestCount=0;
const mock=createServer(async(req,res)=>{
 if(req.url==='/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'schedule-synthetic',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));requestCount++;
 const plan=decide(body);
 if(plan.httpError&&scenario==='revoked'&&failedCalls===1)await firstFailureGate;
 if(plan.httpError)return res.writeHead(plan.httpError,{'content-type':'application/json'}).end(JSON.stringify({error:{type:plan.httpError===403?'permission_error':'overloaded_error',message:plan.httpError===403?'Synthetic route denied':'Synthetic server unavailable'}}));
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
 const emit=(event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify({type:event,...data})+'\n\n');
 emit('message_start',{message:{id:'mock_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:8,output_tokens:1}}});
 if(plan.name){emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:plan.name,input:{}}});emit('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(plan.input)}});}
 else{emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text:plan.text}});}
 emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:plan.name?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:4}});emit('message_stop',{});res.end();
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
const mockPort=mock.address().port;
let child,hostUrl,cookie;
async function boot(){
 const env={HOME:home,DSH_HOME:dshHome,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'synthetic-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+mockPort,ZY_RECOVERY_CASE:scenario};
 child=spawn(process.execPath,[join(prefix,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],{env,cwd:root,stdio:['ignore','pipe','pipe']});
 let log='';
 const capture=c=>{log+=String(c);hostUrl=log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1];};
 hostUrl=null;child.stdout.on('data',capture);child.stderr.on('data',capture);
 await waitFor(()=>{if(child.exitCode!==null)throw Error('isolated host exited '+child.exitCode);return hostUrl;},'host',90000);
 const response=await fetch(hostUrl,{redirect:'manual'});cookie=response.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');assert.ok(cookie);
}
async function stop(){
 if(child&&child.exitCode===null){child.kill('SIGTERM');await waitFor(()=>child.exitCode!==null||child.signalCode!==null,'stop',10000).catch(()=>child.kill('SIGKILL'));}
}
async function rpc(method,args={}){
 const origin=new URL(hostUrl).origin;
 const response=await fetch(origin+'/api/'+method,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{args}})});
 assert.equal(response.status,200);
 const body=await response.json();assert.equal(body.result.ok,true,JSON.stringify(body.result.error));return body.result.value;
}
let sid;
const events=async sessionId=>(await rpc('session/events',{request:{address:{kind:'session',sessionId},maxMessages:600}})).records.map(x=>x.event);
const readIndex=async()=>{try{return JSON.parse(await readFile(join(dshHome,'dsh-go/muse-tasks.json'),'utf8')).tasks;}catch{return [];}};
try{
 await boot();
 sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 const accepted=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_RECOVERY 请读取工作区 alpha.txt 并向我回报，不要修改文件。'}]}});
 check('single owner command accepted',accepted.accepted===true);
 if(scenario==='revoked'){
   // The actual first provider request is held until an actual later owner
   // message revokes the original authority; then release its HTTP error.
   await waitFor(()=>failedCalls===1,'first worker provider request held');
   const revoked=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_OWNER_REVOKE 请撤销刚才的任务，不要重试。'}]}});
   assert.equal(revoked.accepted,true);
   await waitFor(async()=>JSON.stringify(await events(sid)).includes('RECOVERY_OWNER_REVOCATION_ACKNOWLEDGED'),'owner revocation committed');
   releaseFirstFailure();
 }
 const rows=await waitFor(async()=>{
   const r=await readIndex();
   const parent=r.find(x=>!x.recoveryParentTaskId);
   return parent?.review==='delivered'&&(scenario==='success'?r.length===2&&r.some(x=>x.recoveryParentTaskId&&x.review==='delivered'):r.length===1)?r:null;
 },'native Work failure and original Chat recovery',40000);
 const row=rows.find(x=>!x.recoveryParentTaskId), work=await events(row.work.sessionId), chat=await events(sid);
 const end=work.find(e=>e.type==='turn/end'&&e.data?.reason?.kind==='error');
 const calls=work.filter(e=>e.type==='tool/call');
 const expectedCode=scenario==='auth'?'AUTH':'SERVER';
 check('actual first Work terminal error and expected side-effect boundary',end?.data?.reason?.error?.code===expectedCode&&
   calls.length===(scenario==='effect'?1:0),{reason:end?.data?.reason?.kind,code:end?.data?.reason?.error?.code,seq:end?.seq,toolCalls:calls.length,providerRequests:failedCalls});
 check('original Work remains failed',row.lastStatus==='failed'&&row.selection?.model==='deepseek-flash');
 if(scenario==='baseline'){
   const refusal=chat.find(e=>e.type==='tool/result'&&JSON.stringify(e).includes('unauthorized'));
   const report=chat.find(e=>e.type==='assistant/message'&&JSON.stringify(e).includes('RECOVERY_BASELINE_REFUSED'));
   check('native Chat received real failure review but old re-delegation rejected',reviewPrompts>=1&&reviewAttempted&&!!refusal&&!!report,{reviewPrompts,refusalSeq:refusal?.seq,reportSeq:report?.seq,reviewMode:row.reviewMode});
   check('no duplicate worker created',(await readIndex()).length===1);
 } else if(scenario==='success'){
   const childRow=rows.find(x=>x.recoveryParentTaskId===row.taskId);
   check('only one linked recovery child with a different explicitly selected model',!!childRow&&rows.length===2&&
      childRow.chat.sessionId===sid&&childRow.work.sessionId!==row.work.sessionId&&childRow.selection?.provider==='deepseek-official'&&
      childRow.selection?.model==='deepseek-v4-pro'&&childRow.lastStatus==='completed');
   const childEvents=await events(childRow.work.sessionId);
   const childRead=childEvents.filter(e=>e.type==='tool/call'&&e.data?.name==='read');
   const ownResult=JSON.stringify(childEvents.filter(e=>e.type==='tool/result'));
   const ownReply=JSON.stringify(childEvents.filter(e=>e.type==='assistant/message'));
   check('alternate native worker actually reads original fixture and completes',childRead.length===1&&ownResult.includes('RECOVERY_ALPHA_READ_42')&&ownReply.includes('RECOVERY_ALPHA_READ_42')&&childEvents.some(e=>e.type==='turn/end'&&e.data?.reason?.kind==='completed'));
   check('only recovery child uses alternate model; original Chat route unchanged',
      wireModels.some(r=>r.kind==='work'&&r.model==='deepseek-v4-pro')&&wireModels.filter(r=>r.kind==='chat').every(r=>r.model==='deepseek-flash'));
   const report=chat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===childRow.deliveredMessageId);
   check('original Chat native natural report contains real recovered data',!!report&&JSON.stringify(report).includes('RECOVERY_ALPHA_READ_42'));
   const recoveryTools=chat.filter(e=>e.type==='tool/call'&&e.data?.name==='zy_read'&&JSON.stringify(e).includes('recover-work'));
   check('actual model-selected repeated recovery call never creates second child',recoveryCalls===2&&recoveryTools.length===2&&(await readIndex()).length===2);
   check('source file is unchanged',await readFile(alphaFile,'utf8')==='RECOVERY_ALPHA_READ_42\n');
   const childId=childRow.taskId, childWorkId=childRow.work.sessionId;
   await stop();await boot();await sleep(6500);
   const after=await readIndex(), coldChild=after.find(x=>x.recoveryParentTaskId===row.taskId);
   check('cold restart preserves one original and one linked child with no replay',after.length===2&&coldChild?.taskId===childId&&coldChild?.work.sessionId===childWorkId&&coldChild?.review==='delivered'&&after.find(x=>x.taskId===row.taskId)?.lastStatus==='failed');
   const priorChat=await events(sid), lastSeq=priorChat.at(-1)?.seq??-1;
   const statusReq=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_STATUS 请查询刚才任务和续办的当前状态，只汇报，不再执行。'}]}});
   assert.equal(statusReq.accepted,true);
   const statusEvents=await waitFor(async()=>{
     const list=(await events(sid)).filter(e=>e.seq>lastSeq);
     return list.some(e=>e.type==='turn/end')?list:null;
   },'owner read-only recovery status',15000);
   const statusCall=statusEvents.find(e=>{if(e.type!=='tool/call'||e.data?.name!=='zy_read')return false;try{return JSON.parse(e.data.arguments)?.action==='status';}catch{return false;}});
   const statusResult=statusEvents.find(e=>e.type==='tool/result'&&e.data?.message?.toolCallId===statusCall?.data?.callId);
   let status;
   try{status=JSON.parse(textOf(statusResult?.data?.message?.content));}catch{}
   const parentView=status?.tasks?.find(t=>t.taskId===row.taskId),childView=status?.tasks?.find(t=>t.taskId===childId);
   check('actual owner status tool returns exact original failed/linked completed recovery relationship',
     !!statusCall&&status?.ok===true&&status.tasks?.length===2&&parentView?.status==='failed'&&parentView?.recoveryTaskId===childId&&
     childView?.status==='completed'&&childView?.recoveryParentTaskId===row.taskId,
     {parentStatus:parentView?.status,childStatus:childView?.status,linked:parentView?.recoveryTaskId===childId&&childView?.recoveryParentTaskId===row.taskId});
   const statusReport=statusEvents.some(e=>e.type==='assistant/message'&&JSON.stringify(e).includes('RECOVERY_STATUS parent=failed child=completed linked=true'));
   check('later owner status query reports both linked outcomes, not another execution',
     statusReport&&statusEvents.filter(e=>e.type==='tool/call').length===1&&(await readIndex()).length===2&&recoveryCalls===2);
   evidence.recovered={nativeCode:end.data.reason.error.code,firstWorkToolCalls:calls.length,linkedChild:true,recoveryCalls,actualNativeRead:true,originalChatReport:true,originalChatModelUnchanged:true,restartIdempotent:true,readOnlyStatusRelationship:true};
 } else {
   const attempted=chat.filter(e=>e.type==='tool/call'&&e.data?.name==='zy_read'&&JSON.stringify(e).includes('recover-work'));
   const ids=new Set(attempted.map(e=>e.data.callId));
   const result=chat.filter(e=>e.type==='tool/result'&&ids.has(e.data?.message?.toolCallId));
   check('unsafe or unavailable recovery does not create new Work',attempted.length>=1&&recoveryCalls>=1&&(await readIndex()).length===1);
   const refusal=result.find(e=>{
     const text=textOf(e.data?.message?.content);
     try{const v=JSON.parse(text);return v.ok===false||v.status==='rejected'||(typeof v.kind==='string'&&v.kind!=='accepted'&&!v.taskId);}catch{}
     return /拒绝|未提交|不允许|无法|不可用|无授权|denied|budget|unavailable|unauthorized|invalid|forbidden|blocked|effect|ineligible/i.test(text);
   });
   let refusalKind=null;
   try{const value=JSON.parse(textOf(refusal?.data?.message?.content));if(value.ok===false&&/^recovery_[a-z_]+$/.test(value.kind))refusalKind=value.kind;}catch{}
   const expectedRefusal=scenario==='budget'?'recovery_budget_denied':
     ['same-route','unknown-route'].includes(scenario)?'recovery_route_not_authorized':'recovery_not_authorized';
   check('negative recovery has exact native call-correlated typed refusal',!!refusal&&refusalKind===expectedRefusal,{scenario,attempted:attempted.length,refusalKind});
   evidence.rejected={scenario,nativeCode:end.data.reason.error.code,firstWorkToolCalls:calls.length,noChild:true,attempted:attempted.length,refusalKind};
 }
 evidence.success=true;
}catch(e){evidence.success=false;evidence.error=String(e.message).slice(0,250);console.error('FAIL',evidence.error);process.exitCode=1;}
finally{evidence.finishedAt=new Date().toISOString();evidence.syntheticModelRequestCount=requestCount;releaseFirstFailure();await stop().catch(()=>{});mock.closeAllConnections();await new Promise(r=>mock.close(r));const out=process.env.ZY_RECOVERY_EVIDENCE;if(out)await writeFile(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));await rm(root,{recursive:true,force:true});}
