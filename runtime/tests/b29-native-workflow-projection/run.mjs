// Regression for genuinely native workflow chosen by an actual model in the
// B29 Q4 exploration. Controlled local model only: this fixture proves native
// job/parent/child/receipt/projection mechanics, not model intelligence.
// All generated files, sessions, and cookies are isolated synthetic fixtures.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,rm,access,readdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../../..');
const bridge=join(repo,'runtime/bridge/dsh-go-bridge');
assert(process.env.DSH_PREFIX,'DSH_PREFIX must point to pinned native rc.4 package installation (not a DSH_HOME)');
const prefix=resolve(process.env.DSH_PREFIX);
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const {default:WebSocket}=await import(pathToFileURL(join(prefix,'node_modules/ws/wrapper.mjs')));
process.umask(0o077);
const root=await mkdtemp(join(tmpdir(),'b29-native-workflow-projection-'));
const home=join(root,'empty-user-home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const evidence={startedAt:new Date().toISOString(),engine:'0.3.0-rc.4',mode:'actual native rc.4 workflow / synthetic loopback provider; disposable HOME',checks:[],modelRequests:0,externalModelRequests:0,realDeviceTest:false};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,...(detail!==undefined?{detail}:{})});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error('check failed: '+name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const patchText=await readFile(join(bridge,'cordis.patch.yml'),'utf8');
let shared=patchText.split('    # --- shared rows ---\n')[1];
assert(shared,'actual common native preset overlay missing');
shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridge,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridge,'lib/companion/live-persona.js'));
const {controlOverlay}=await import(pathToFileURL(join(bridge,'lib/companion/control-overlay.js')));
shared=controlOverlay(shared,bridge);
shared+='\n    - id: workflow-real-budget\n      name: '+join(repo,'runtime/plugins/zy-research-budget/index.mjs')+'\n';
const patch=join(root,'overlay.yml');
await writeFile(patch,'- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridge,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
const pathA=join(cwd,'workflow-fixture-a.html'),pathB=join(cwd,'workflow-fixture-b.csv');
const sampleA='<!doctype html><main>synthetic workflow A</main>\n',sampleB='item,amount\nfixture,1\n';
const sha=b=>createHash('sha256').update(b).digest('hex');
const label='native-parallel-fixture';
const script='return await parallel([()=>agent("NATIVE_WF_CHILD_A: write and verify fixture A",{label:"fixture A"}),()=>agent("NATIVE_WF_CHILD_B: write and verify fixture B",{label:"fixture B"})]);';
const childPlan={A:{steps:0,path:pathA,text:sampleA},B:{steps:0,path:pathB,text:sampleB}};
let release;const gate=new Promise(r=>{release=r;});
let childHeld=0,workflowIssued=false,foregroundIssued=false,bashIssued=false,presentIssued=false,expectedJobId=null;
const issued=new Set(),physicalByModel=new Map();let failedChildPhysical=0;
const userTexts=messages=>messages.filter(m=>m.role==='user').flatMap(m=>typeof m.content==='string'?[m.content]:Array.isArray(m.content)?m.content.filter(x=>x?.type==='text').map(x=>x.text):[]).filter(Boolean);
async function choose(body){
 const system=textOf(body.system),messages=body.messages??[],history=userTexts(messages);
 if(/create a concise title|generate a (concise )?title|会话标题/i.test(system))return {text:'Native workflow fixture'};
 const mark=[...history].reverse().find(t=>/NATIVE_WF_CHILD_(?:DENIED|FAIL|[AB])|NATIVE_WF_OWNER_(START|INTERJECT|FOREGROUND|BASH|DENIED|FAIL|DISABLED)/.test(t));
 if(mark?.includes('NATIVE_WF_CHILD_DENIED'))return {text:'Unexpected physical model override escaped budget.'};
 if(mark?.includes('NATIVE_WF_CHILD_FAIL')){failedChildPhysical++;return {httpError:403};}
 const sub=/NATIVE_WF_CHILD_([AB])/.exec(mark??'');
 if(sub){
   const c=childPlan[sub[1]],step=c.steps++;
   if(step===0){childHeld++;await gate;return {name:'write',input:{file_path:c.path,content:c.text}};}
   if(step===1)return {name:'read',input:{file_path:c.path}};
   return {text:'Fixture '+sub[1]+' actual write/read completed.'};
 }
 const extra=/NATIVE_WF_OWNER_(DENIED|FAIL|DISABLED)/.exec(mark??'')?.[1];
 if(extra){
   if(issued.has(extra))return {text:'Native workflow request settled; no guessed success.'};
   issued.add(extra);
   const name=extra.toLowerCase()+'-fixture';
   const extraScript=extra==='DENIED'?'return await agent("NATIVE_WF_CHILD_DENIED attempt",{provider:"deepseek-official",model:"deepseek-v4-pro"});':
     extra==='FAIL'?'return await agent("NATIVE_WF_CHILD_FAIL allowed synthetic failure");':'return await agent("NATIVE_WF_CHILD_FAIL should never run when owner disabled");';
   return {name:'workflow',input:{meta:{name,description:'Actual native budget admission probe'},script:extraScript,run_in_background:true}};
 }
 if(mark?.includes('NATIVE_WF_OWNER_FOREGROUND')){
   if(!foregroundIssued){foregroundIssued=true;return {name:'workflow',input:{meta:{name:'foreground-only-fixture',description:'Actual child in synchronous foreground, not a background job'},script:'return await agent("NATIVE_WF_CHILD_FOREGROUND synchronous fixture");',run_in_background:false}};}
   return {text:'Foreground fixture returned through the synchronous workflow, not a background job.'};
 }
 if(mark?.includes('NATIVE_WF_OWNER_BASH')){
   if(!bashIssued){bashIssued=true;return {name:'bash',input:{command:"printf 'ordinary native bash fixture\n'"}};}
   return {text:'Ordinary bash fixture finished.'};
 }
 // The parent gets the actual native job completion notification, not a
 // model-generated fake result. No result is presented before both children
 // released/settled. Hold the first two child model requests independently.
 if(expectedJobId&&history.some(t=>t.includes(expectedJobId)&&/completed|finished|已完成|结束/i.test(t))&&childPlan.A.steps>=3&&childPlan.B.steps>=3){
   if(!presentIssued){presentIssued=true;return {name:'present',input:{files:[{path:pathA,description:'Fixture A actual file'},{path:pathB,description:'Fixture B actual file'}]}};}
   return {text:'两份合成文件已通过真实原生 present。'};
 }
 if(mark?.includes('NATIVE_WF_OWNER_INTERJECT'))return {text:'独立主聊天自然回应（后台仍继续）。'};
 if(mark?.includes('NATIVE_WF_OWNER_START')){
   if(!workflowIssued){workflowIssued=true;return {name:'workflow',input:{meta:{name:label,description:'Two independent native child tasks'},script,run_in_background:true}};}
   return {text:'已提交原生后台协作，等待实际成果。'};
 }
 return {text:'Synthetic normal response.'};
}
const fixture=createServer(async(req,res)=>{
 if(req.url?.startsWith('/private-qa-probe')||req.url?.startsWith('/space-egress-probe')){evidence.loopbackEgressProbeRequests=(evidence.loopbackEgressProbeRequests??0)+1;return res.writeHead(200).end('SYNTHETIC_EGRESS_PROBE');}
 if(req.url==='/models'||req.url==='/v1/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'deepseek-flash',object:'model'},{id:'deepseek-v4-pro',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));evidence.modelRequests++;
 physicalByModel.set(body.model,(physicalByModel.get(body.model)??0)+1);
 const plan=await choose(body);
 if(plan.httpError)return res.writeHead(plan.httpError,{'content-type':'application/json'}).end(JSON.stringify({error:{type:'permission_error',message:'Synthetic permitted child provider failure'}}));
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
 const emit=(event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify({type:event,...data})+'\n\n');
 emit('message_start',{message:{id:'mock_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:8,output_tokens:1}}});
 const calls=plan.calls??(plan.name?[plan]:[]);
 if(calls.length){for(let index=0;index<calls.length;index++){const call=calls[index];emit('content_block_start',{index,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:call.name,input:{}}});emit('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:JSON.stringify(call.input)}});emit('content_block_stop',{index});}}
 else{emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text:plan.text}});emit('content_block_stop',{index:0});}
 emit('message_delta',{delta:{stop_reason:calls.length?'tool_use':'end_turn'},usage:{output_tokens:4}});emit('message_stop',{});res.end();
});
await new Promise(r=>fixture.listen(0,'127.0.0.1',r));
const mockPort=fixture.address().port;
let child,hostUrl,owner,other,socket,frames=[];
let bootCount=0;
async function authenticate(){
 const response=await fetch(hostUrl,{redirect:'manual',signal:AbortSignal.timeout(10000)});
 const cookie=response.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
 assert(cookie,'native login must return owner cookie');
 return cookie;
}
async function boot({newHost=false}={}){
 const bootHome=newHost?join(root,'independent-empty-home'):home;const bootDsh=newHost?join(bootHome,'.dsh'):dshHome;await mkdir(bootDsh,{recursive:true});
 // Only these env keys may reach the host. No inherited provider token/proxy/config.
 const env={HOME:bootHome,DSH_HOME:bootDsh,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'synthetic-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+mockPort,ZY_BUDGET_DIR:join(root,'budget'),ZY_BUDGET_PROVIDER:'deepseek-official',ZY_BUDGET_MODEL:'deepseek-flash',MUSE_DISPATCH_TEST:'1',NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'};
 child=spawn(process.execPath,[join(prefix,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],{env,cwd:root,stdio:['ignore','pipe','pipe']});
 let log='';
 const capture=c=>{log=(log+String(c)).slice(-100000);hostUrl=log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1]??hostUrl;};
 hostUrl=null;child.stdout.on('data',capture);child.stderr.on('data',capture);
 await waitFor(()=>{if(child.exitCode!==null)throw Error('isolated host exited '+child.exitCode);return hostUrl;},'native host',90000);
 assert.equal(new URL(hostUrl).hostname,'127.0.0.1');
 owner=await authenticate();other=await authenticate();bootCount++;
}
async function stop(){
 socket?.terminate();socket=null;
 if(child&&child.exitCode===null&&child.signalCode===null){
   child.kill('SIGTERM');
   await waitFor(()=>child.exitCode!==null||child.signalCode!==null,'native stop',10000).catch(async()=>{child.kill('SIGKILL');await waitFor(()=>child.exitCode!==null||child.signalCode!==null,'native kill',3000);});
 }
}
async function http(path,{method='GET',body,cookie=owner,origin,headers={}}={}){
 const base=new URL(hostUrl).origin;
 const res=await fetch(base+path,{method,redirect:'manual',signal:AbortSignal.timeout(15000),headers:{accept:'application/json',...(cookie?{cookie}:{}),origin:origin??base,...(body!==undefined?{'content-type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 const text=await res.text();let data;
 try{data=text?JSON.parse(text):null;}catch{data=null;}
 return {status:res.status,data,cacheControl:res.headers.get('cache-control')};
}
async function rpc(method,args={},cookie=owner){
 const response=await http('/api/'+method,{method:'POST',cookie,body:{type:'client-request',rpcId:randomUUID(),method,payload:{args}}});
 assert.equal(response.status,200,'native rpc '+method);assert.equal(response.data?.result?.ok,true,method+' failed');return response.data.result.value;
}
async function openEvents(){
 socket?.terminate();frames=[];const origin=new URL(hostUrl).origin;
 socket=new WebSocket(origin.replace('http:','ws:')+'/api/remote.mux',{headers:{cookie:owner,origin}});
 socket.on('message',data=>{const f=JSON.parse(String(data));if(f.type==='item'&&f.streamId==='events')frames.push(f.value);});
 await new Promise((res,rej)=>{socket.once('open',res);socket.once('error',rej);});
 socket.send(JSON.stringify({type:'open',streamId:'events',endpoint:'$events',payload:{args:{}}}));
 return waitFor(()=>frames.find(f=>f.type==='ready'),'real WS event-ready');
}
async function events(sid,cookie=owner){return (await rpc('session/events',{request:{address:{kind:'session',sessionId:sid},maxMessages:600}},cookie)).records.map(x=>x.event);}
async function ask(sid,prompt){
 const before=Math.max(-1,...(await events(sid)).map(e=>e.seq??-1));
 const request=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:prompt}]}});
 assert.equal(request.accepted,true);
 const finished=await rpc('session/wait',{request:{sessionId:sid,timeoutMs:45000}});
 assert.equal(finished.reason,'idle');
 return (await events(sid)).filter(e=>(e.seq??-1)>before);
}
const taskPath='/dsh-go/v1/muse/tasks';
const data=e=>e?.data??{};
const tasks=async sid=>{const response=await http(taskPath+'?chatSessionId='+encodeURIComponent(sid)+'&limit=50');assert.equal(response.status,200);assert(Array.isArray(response.data?.tasks));return response.data.tasks;};
const workflows=async sid=>(await tasks(sid)).filter(x=>x.originType==='native-workflow');
const exactTask=async id=>{const r=await http(taskPath+'/'+encodeURIComponent(id));assert.equal(r.status,200);return r.data.task;};
async function setWorkDisabled(disabled){
 const current=await http('/dsh-go/v1/owner-policy');assert.equal(current.status,200);
 const p=current.data?.policy??current.data;
 const updated=await http('/dsh-go/v1/owner-policy',{method:'POST',body:{revision:p.revision,
   disabled:disabled?[...new Set([...p.disabled,'standard-work'])]:p.disabled.filter(x=>x!=='standard-work'),
   mode:p.mode,sites:p.sites,rules:p.rules,chatAutoReasoning:p.chatAutoReasoning}});
 const back=await http('/dsh-go/v1/owner-policy');const b=back.data?.policy??back.data;
 return updated.status===200&&back.status===200&&b.disabled.includes('standard-work')===disabled&&b.revision===p.revision+1;
}
const realNativeHeaders=async childId=>{
 const rootSessions=join(dshHome,'sessions');
 for(const ent of await readdir(rootSessions,{withFileTypes:true})){
   if(!ent.isDirectory()||ent.name.startsWith('.'))continue;
   const path=join(rootSessions,ent.name,childId,'session.v4.jsonl.zstd');
   if(await access(path).then(()=>true,()=>false)){
     const real=await realpath(path);assert(real.startsWith(rootSessions+'/'));
     const raw=execFileSync('/usr/bin/zstd',['-qdc',real],{maxBuffer:32*1024*1024});
     return JSON.parse(raw.toString('utf8').split('\n')[0]);
   }
 }
 return null;
};
const baselineMode=process.env.ZY_B29_WORKFLOW_BASELINE==='1';
let exitCode=1;
try{
 await boot();const ready=await openEvents();
 check('actual native authenticated WS',!!ready?.clientId);
 const sid=(await rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd}})).sessionId;
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 const pointer=await http('/dsh-go/v1/zy/main-chat');
 const bound=await http('/dsh-go/v1/zy/main-chat',{method:'POST',body:{action:'bind',sessionId:sid,expectedRevision:pointer.data.mainChat.revision,confirm:true}});
 check('real canonical parent bound',bound.status===200&&bound.data?.mainChat?.sessionId===sid);
 const catalog=await rpc('models/catalog',{});
 const budgetBefore=await http('/dsh-go/v1/owner-budget');
 check('real owner budget available, alternative native model exists but has no approved grant',
   budgetBefore.status===200&&budgetBefore.data?.available===true&&budgetBefore.data?.grants?.length===0&&
   budgetBefore.data?.legacy?.model==='deepseek-flash'&&JSON.stringify(catalog).includes('deepseek-v4-pro'));
 const original=await ask(sid,'NATIVE_WF_OWNER_START 请把两个独立文件安排到后台工作，完成后给我成果，我还能继续聊天。');
 const call=original.find(e=>e.type==='tool/call'&&data(e).name==='workflow'),ownerMessage=original.find(e=>e.type==='user/message'&&data(e).source?.kind==='user');
 const job=original.find(e=>e.type==='job/registered'&&data(e).kind==='workflow'),run=original.find(e=>e.type==='tool-workflow/run-start');
 check('real workflow direct native owner origin and exact job/call binding',!!call&&!!job&&!!run&&!!ownerMessage&&
   data(job).toolCall?.callId===data(call).callId&&data(job).toolCall?.rootCallId===data(call).callId&&data(job).owner===sid&&run.seq<job.seq);
 expectedJobId=data(job).jobId;
 const runId=data(run).runId,ownerMessageId=data(ownerMessage).id;
 await waitFor(()=>childHeld===2,'both actual child model lanes held independently');
 const starts=await waitFor(async()=>{const e=await events(sid),x=e.filter(r=>r.type==='tool-workflow/agent-start'&&data(r).runId===runId);return x.length===2?x:null;},'actual two native child start records');
 const childIds=starts.map(x=>data(x).childId).sort();
 const activeRows=baselineMode?await workflows(sid):await waitFor(async()=>{const r=await workflows(sid);return r.length===2?r:null;},'two read-only actual native workflow task projections');
 if(baselineMode)check('baseline reproduced missing native workflow projections despite actual two children',activeRows.length===0);
 else check('running native workflow produces exactly two distinct actual children, no extra parent pseudo-task',
   new Set(activeRows.map(x=>x.taskId)).size===2&&activeRows.every(x=>x.taskId.startsWith('muse-wf-')&&x.originType==='native-workflow'&&x.nativeWorkflowId===runId&&x.nativeWorkflowJobId===expectedJobId&&
      x.originChatMessageId===ownerMessageId&&x.chat?.sessionId===sid&&['running','queued','pending'].includes(x.status)&&x.workflowState!==undefined)&&
   JSON.stringify(activeRows.map(x=>x.work?.sessionId).sort())===JSON.stringify(childIds)&&
   activeRows.every(x=>x.chat?.scope===sid&&typeof x.ownerScopeId==='string'&&x.ownerScopeId===bound.data.mainChat.scopeId),
   activeRows.map(x=>({status:x.status,workflowState:x.workflowState})));
 const headers=await waitFor(async()=>{try{const h=await Promise.all(childIds.map(realNativeHeaders));return h.every(Boolean)?h:null;}catch{return null;}},'actual durable child headers');
 check('actual native child headers are same exact parent/preset/origin',headers.every(h=>h.parentSession===sid&&h.origin==='subagent'&&h.agentPreset==='dsh-go-companion'));
 const unrelated=await http(taskPath+'?chatSessionId='+encodeURIComponent(childIds[0]));
 check('child-scoped list does not borrow canonical parent projection',unrelated.status===200&&!unrelated.data.tasks.some(x=>x.originType==='native-workflow'));
 if(!baselineMode)check('actual owner switches off NEW Work while already authorized children are running',await setWorkDisabled(true));
 const interjected=await ask(sid,'NATIVE_WF_OWNER_INTERJECT 后台继续工作，另外请先正常和我聊天。');
 check('actual new parent turn completes while both child provider lanes are still held',interjected.some(x=>x.type==='turn/end'&&data(x).reason?.kind==='completed')&&childHeld===2&&childPlan.A.steps===1&&childPlan.B.steps===1&&!(await events(sid)).some(x=>x.type==='job/settled'&&data(x).jobId===expectedJobId));
 release();
 const terminal=await waitFor(async()=>{const e=await events(sid);return e.some(x=>x.type==='job/settled'&&data(x).jobId===expectedJobId&&data(x).status==='completed')&&e.some(x=>x.type==='deliverables/presented'&&data(x).files?.length===2)?e:null;},'native job settlement and parent real present');
 const ended=terminal.filter(x=>x.type==='tool-workflow/agent-end'&&data(x).runId===runId);
 const settled=terminal.find(x=>x.type==='job/settled'&&data(x).jobId===expectedJobId);
 const runEnd=terminal.find(x=>x.type==='tool-workflow/run-end'&&data(x).runId===runId);
 const presented=terminal.find(x=>x.type==='deliverables/presented'&&data(x).files?.length===2);
 const parentPresentCall=terminal.find(x=>x.type==='tool/call'&&data(x).name==='present'&&data(x).callId===data(presented).callId);
 const parentPresentResult=await waitFor(async()=>{const all=await events(sid);return all.find(x=>x.type==='tool/result'&&data(x).message?.toolCallId===data(presented).callId&&data(x).message?.isError===false);},'actual present tool result');
 check('actual child end outcomes, run end, producer settlement and parent present independently evidenced',ended.length===2&&ended.every(x=>data(x).outcome==='completed')&&data(settled).producerReported===true&&data(runEnd).stopReason==='completed'&&!!parentPresentCall&&!!parentPresentResult);
 const files=data(presented).files.map(f=>resolve(cwd,f.path)).sort();
 check('actual presented files are expected same workspace bytes, readback SHA matches fixture',JSON.stringify(files)===JSON.stringify([pathA,pathB].sort())&&sha(await readFile(pathA))===sha(sampleA)&&sha(await readFile(pathB))===sha(sampleB));
 if(baselineMode){
   check('baseline actual completed native children and parent present still have zero task projection',(await workflows(sid)).length===0);
   evidence.baselineGap=true;
   evidence.success=true;exitCode=0;
 }else{
 const complete=await waitFor(async()=>{const r=await workflows(sid);return r.length===2&&r.every(x=>x.status==='completed')?r:null;},'actual completed workflow projections');
 check('terminal task IDs remain stable; child completion never claims independent verification nor copies parent deliverables to both',
   JSON.stringify(complete.map(x=>x.taskId).sort())===JSON.stringify(activeRows.map(x=>x.taskId).sort())&&
   complete.every(x=>x.nativeWorkflowId===runId&&x.nativeWorkflowJobId===expectedJobId&&x.outcome==='native_workflow_child_completed_unverified'&&x.verification!=='verified'&&!x.receipt&&!(x.deliverables?.length)&&!(x.artifacts?.length)),
   complete.map(x=>({status:x.status,outcome:x.outcome,workflowState:x.workflowState})));
 check('owner switch off did not cancel existing authorized children; explicit enable restored via actual policy CAS',await setWorkDisabled(false));
 const ledgerBeforeForeground=JSON.parse(await readFile(join(root,'budget','state.json'),'utf8'));
 check('actual native background children reserve under same owner ledger',ledgerBeforeForeground.tasksTotal===2,{tasksTotal:ledgerBeforeForeground.tasksTotal});
 for(const row of complete){
   const get=await exactTask(row.taskId);
   check('actual exact task GET matches native workflow child',get.taskId===row.taskId&&get.work?.sessionId===row.work?.sessionId&&get.originType==='native-workflow'&&get.status===row.status&&get.chat?.scope===sid&&get.ownerScopeId===bound.data.mainChat.scopeId);
 }
 const modify=await http(taskPath+'/'+encodeURIComponent(complete[0].taskId),{method:'POST',body:{action:'retry'}});
 check('read-only workflow projection does not fabricate retry action',modify.status>=400&&modify.status<500);
 const anon=await http(taskPath+'?chatSessionId='+encodeURIComponent(sid),{cookie:null});
 check('anonymous cannot read native workflow projections',anon.status>=300&&!anon.data?.tasks);
 const fg=await ask(sid,'NATIVE_WF_OWNER_FOREGROUND 请在前台workflow同步调用一个子任务，不放入后台。');
 check('actual foreground workflow child is not fabricated as a background Work task',fg.some(x=>x.type==='tool-workflow/run-end'&&data(x).stopReason==='completed')&&fg.some(x=>x.type==='tool-workflow/agent-start')&&fg.some(x=>x.type==='tool-workflow/agent-end'&&data(x).outcome==='completed')&&fg.every(x=>x.type!=='job/registered')&&(await workflows(sid)).length===2);
 const bash=await ask(sid,'NATIVE_WF_OWNER_BASH 普通本地命令，非工作委派。');
 check('ordinary bash native job is not projected as workflow task',bash.some(x=>x.type==='job/registered'&&data(x).kind==='bash')&&(await workflows(sid)).length===2);
 const manual=(await rpc('session/create',{request:{agentPreset:'standard',cwd}})).sessionId;
 check('separate owner manual Work remains distinct and is not a workflow child',!(await workflows(sid)).some(x=>x.work?.sessionId===manual));
 const ids=complete.map(x=>x.taskId).sort();
 await stop();await boot();await openEvents();
 const cold=await workflows(sid);
 check('real host restart cold reads same exactly two stable native workflow IDs and terminal outcomes',JSON.stringify(cold.map(x=>x.taskId).sort())===JSON.stringify(ids)&&cold.every(x=>x.status==='completed'&&x.nativeWorkflowId===runId&&x.nativeWorkflowJobId===expectedJobId));
 for(const row of cold)check('cold exact read-only task still binds same actual child',(await exactTask(row.taskId)).work?.sessionId===row.work?.sessionId);
 const ledger=JSON.parse(await readFile(join(root,'budget','state.json'),'utf8'));
 check('real ledger retains background and synchronous native child reservations across restart',ledger.tasksTotal===3,{tasksTotal:ledger.tasksTotal});
 async function extraRun(stage){
   const before=Math.max(-1,...(await events(sid)).map(e=>e.seq??-1));
   const attempted=await ask(sid,'NATIVE_WF_OWNER_'+stage+' 原生独立子任务授权边界测试。');
   const calls=attempted.filter(e=>e.type==='tool/call'&&data(e).name==='workflow');
   check(stage+' actual native tool call exists',calls.length===1);
   const run=attempted.find(e=>e.type==='tool-workflow/run-start'),job=attempted.find(e=>e.type==='job/registered'&&data(e).kind==='workflow');
   if(!run||!job)return {runId:null,events:(await events(sid)).filter(e=>(e.seq??-1)>before)};
   const ev=await waitFor(async()=>{const e=(await events(sid)).filter(e=>(e.seq??-1)>before);return e.some(x=>x.type==='job/settled'&&data(x).jobId===data(job).jobId)?e:null;},stage+' exact native job settlement');
   return {runId:data(run).runId,events:ev};
 }
 const deniedRun=await extraRun('DENIED');
 check('actual unapproved native child override never reaches alternative provider model',!physicalByModel.has('deepseek-v4-pro'),{alternativePhysicalRequests:physicalByModel.get('deepseek-v4-pro')??0});
 if(deniedRun.runId){
   const childStarts=deniedRun.events.filter(e=>e.type==='tool-workflow/agent-start'&&data(e).runId===deniedRun.runId);
   const childEnds=deniedRun.events.filter(e=>e.type==='tool-workflow/agent-end'&&data(e).runId===deniedRun.runId);
   const rows=(await workflows(sid)).filter(x=>x.nativeWorkflowId===deniedRun.runId);
   check('denied child with real start cannot be green, absent child does not invent task',
     childEnds.every(x=>data(x).outcome!=='completed')&&rows.length===childStarts.length&&rows.every(x=>x.status!=='completed'&&x.outcome!=='native_workflow_child_completed_unverified'&&!x.receipt&&!(x.deliverables?.length)));
 }
 const failing=await extraRun('FAIL');
 const badStarts=failing.events.filter(e=>e.type==='tool-workflow/agent-start'&&data(e).runId===failing.runId);
 const badEnds=failing.events.filter(e=>e.type==='tool-workflow/agent-end'&&data(e).runId===failing.runId);
 const badRows=(await workflows(sid)).filter(x=>x.nativeWorkflowId===failing.runId);
 check('real allowed-model child physical failure is accurately not completed despite parent workflow termination',
   failedChildPhysical>0&&badStarts.length===1&&badEnds.length===1&&data(badEnds[0]).outcome!=='completed'&&badRows.length===1&&badRows[0].status!=='completed'&&badRows[0].outcome!=='native_workflow_child_completed_unverified'&&!badRows[0].receipt&&!(badRows[0].deliverables?.length),
   {physicalRequests:failedChildPhysical,endOutcome:data(badEnds[0]).outcome,status:badRows[0]?.status});
 check('actual owner turned off new Work capability',await setWorkDisabled(true));
 const beforeDisabled=(await workflows(sid)).length,physicalBeforeDisabled=failedChildPhysical;
 const disabled=await extraRun('DISABLED');
 check('actual owner Work switch blocks new native workflow registration/child without hiding prior tasks',
   !disabled.runId&&disabled.events.every(x=>x.type!=='tool-workflow/agent-start')&&(await workflows(sid)).length===beforeDisabled&&failedChildPhysical===physicalBeforeDisabled);
 evidence.success=true;
 exitCode=0;
 }
}catch(error){evidence.error=String(error?.message??error);console.error('QA failure:',evidence.error);}
finally{
 release();
 try{await stop();}catch{}
 await new Promise(r=>fixture.close(r));
 evidence.finishedAt=new Date().toISOString();evidence.bootCount=bootCount;evidence.physicalModelCounts=Object.fromEntries(physicalByModel);evidence.passed=evidence.checks.filter(x=>x.ok).length;evidence.failed=evidence.checks.filter(x=>!x.ok).length;
 if(process.env.ZY_B29_WORKFLOW_EVIDENCE)await writeFile(resolve(process.env.ZY_B29_WORKFLOW_EVIDENCE),JSON.stringify(evidence,null,2),{mode:0o600});
 console.log('RESULT',JSON.stringify({passed:evidence.passed,failed:evidence.failed,bootCount,localSyntheticModelRequests:evidence.modelRequests,externalModelRequests:0,success:evidence.success??false,error:evidence.error??null}));
 await rm(root,{recursive:true,force:true});
 process.exitCode=exitCode;
}
