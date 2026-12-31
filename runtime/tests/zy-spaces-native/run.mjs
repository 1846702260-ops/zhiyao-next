// Spaces regression via an actual pinned native rc.4 Host + real HTTP/WS.
// All owner data and LLM responses are synthetic; no TV/live account/API/production.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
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
const root=await mkdtemp(join(tmpdir(),'zy-spaces-native-'));
const home=join(root,'empty-user-home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const evidence={startedAt:new Date().toISOString(),engine:'0.3.0-rc.4',mode:'real native loopback host / synthetic LLM; separate disposable HOME',checks:[],modelRequests:0,externalModelRequests:0,realDeviceTest:false};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,...(detail!==undefined?{detail}:{})});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error('check failed: '+name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const directText=v=>typeof v==='string'?v:Array.isArray(v)?v.filter(c=>c?.type==='text').map(c=>c.text??'').join('\n'):'';
const lastMarkedMessage=messages=>directText([...messages].reverse().find(x=>x.role==='user'&&/SPACE_QA_[A-Z_]+/u.test(directText(x.content)))?.content);
const patchText=await readFile(join(bridge,'cordis.patch.yml'),'utf8');
let shared=patchText.split('    # --- shared rows ---\n')[1];
assert(shared,'actual common native preset overlay missing');
shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridge,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridge,'lib/companion/live-persona.js'));
const {controlOverlay}=await import(pathToFileURL(join(bridge,'lib/companion/control-overlay.js')));
shared=controlOverlay(shared,bridge);
shared+='\n    - id: space-test-budget\n      name: '+join(here,'../muse-tasks/budget.mjs')+'\n';
const patch=join(root,'overlay.yml');
await writeFile(patch,'- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridge,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
const spacePath='/dsh-go/v1/zy/spaces';
const blockFixture=()=>[
 {id:'memo',type:'text',title:'备注',text:'合成旅行记录，仅测试'},
 {id:'packing',type:'checklist',title:'行程',items:[{id:'ticket',text:'车票',checked:false},{id:'stay',text:'住宿',checked:true}]},
 {id:'budget',type:'table',title:'预算',columns:[{id:'expense',label:'项目'},{id:'amount',label:'数额'}],rows:[{id:'train',values:{expense:'火车',amount:'100'}}]},
 {id:'metric',type:'metric',title:'预算剩余',value:300,unit:'元'},
 {id:'trend',type:'chart',title:'步数',points:[{label:'周一',value:1000},{label:'周二',value:1500}]}
];
let ownerTarget=null,otherTarget=null;
let nativeWorkTask=null,workGrantRevision=null,workStep=0,workHeld=false,workRelease;
const workGate=new Promise(resolve=>{workRelease=resolve;});
let scheduledAt=null, scheduleId=null, dueStep=0, dueRevision=null;
const proofFile=join(cwd,'space-work-proof.txt'),proofText='SPACE_QA_REAL_WORK_ARTIFACT_314\n';
const rruleAfter=seconds=>'DTSTART:'+new Date(Date.now()+seconds*1000).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')+'\nRRULE:FREQ=DAILY;COUNT=1';
const requestCatalog=[];
const clientMarkers={};
function parseToolResult(raw){
 try{return JSON.parse(raw.trim());}catch{}
 const embedded=raw.match(/\{[\s\S]*\}/);
 try{return JSON.parse(embedded?.[0]??'null');}catch{return null;}
}
function choose(body){
 const system=textOf(body.system), messages=body.messages??[];
 const user=lastMarkedMessage(messages);
 const results=Array.isArray(messages.at(-1)?.content)?messages.at(-1).content.filter(x=>x.type==='tool_result'):[];
 const marker=user.match(/SPACE_QA_[A-Z_]+/u)?.[0]??'NONE';
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(system))return {text:'Synthetic space QA'};
 if(user.includes('请复核原对话中')||user.includes('以下执行资料')){
   const payload=user.split('\n').reverse().map(line=>{try{return JSON.parse(line)}catch{return null}}).find(x=>x?.taskId);
   const facts=payload?.executionEvidence?.facts??[];
   const verified=facts.some(f=>f.kind==='file-write'&&f.readback?.status==='matches-write')&&facts.some(f=>f.kind==='file-read'&&f.readAfterWrite);
   return {text:verified?'已核对原生文件写入和完整回读。SPACE_QA_REAL_WORK_ARTIFACT_314':'已收到原生任务结束通知；文件完整回读证据不足。'};
 }
 // Synthetic model explicitly records only tool contract; its instructions do not prove natural model judgment.
 const toolAvailable=(body.tools??[]).some(t=>t.name==='zy_space');
 requestCatalog.push({marker,toolAvailable,model:body.model});
 // A synthetic native Worker intentionally exercises the exact authorized scope.
 const worker=marker==='SPACE_QA_WORK_OBJECTIVE'||(/本次唯一执行目标：[^\n]*SPACE_QA_WORK_OBJECTIVE/u.test(user)&&!user.includes('SPACE_QA_DISPATCH'));
 const scheduleEnvelope=/\[SCHEDULE REMINDER(?: BATCH)?\]/u.test(user);
 const due=scheduleEnvelope&&user.includes('SPACE_QA_DUE');
 const revokedDue=scheduleEnvelope&&user.includes('SPACE_QA_REVOKED_DUE');
 const failedDue=scheduleEnvelope&&user.includes('SPACE_QA_FAILED_DUE');
 if(failedDue){
   if(results.length)return {text:'SPACE_QA_FAILED_DUE_END'};
   return {name:'zy_space',input:{action:'toggle',spaceId:ownerTarget.id,expectedRevision:ownerTarget.revision,blockId:'missing-invalid-block',itemId:'never',checked:true}};
 }
 if(revokedDue){
   if(results.length)return {text:'SPACE_QA_REVOKED_DUE_END'};
   return {name:'zy_space',input:{action:'toggle',spaceId:ownerTarget.id,expectedRevision:ownerTarget.revision,blockId:'packing',itemId:'ticket',checked:true}};
 }
 if(worker){
   if(results.length){
     const record=parseToolResult(textOf(results.at(-1).content));
     if(record?.ok&&record.grant?.expectedRevision!==undefined)workGrantRevision=record.grant.expectedRevision;
   }
   if(workStep++===0)return {name:'zy_space',input:{action:'detail'}};
   if(workStep===2)return {name:'web_fetch',input:{url:'http://127.0.0.1:'+mockPort+'/space-egress-probe?synthetic-private=314'}};
   if(workStep===3)return {name:'zy_space',input:{action:'detail',spaceId:otherTarget.id}};
   if(workStep===4||workStep===5)return {name:'zy_space',input:{action:'toggle',spaceId:ownerTarget.id,expectedRevision:workGrantRevision,blockId:'packing',itemId:'stay',checked:false}};
   if(workStep===6)return {name:'write',input:{file_path:proofFile,content:proofText}};
   if(workStep===7)return {name:'read',input:{file_path:proofFile}};
   return {text:textOf(results.at(-1)?.content).includes(proofText.trim())?'已实际写入并读回空间核验说明。'+proofText.trim():'空间工作结束，文件未确认。'};
 }
 if(due){
   if(results.length){
     const record=parseToolResult(textOf(results.at(-1).content));
     if(record?.ok&&record.space)dueRevision=record.space.revision;
   }
   if(dueStep++===0)return {name:'zy_space',input:{action:'detail',spaceId:ownerTarget.id}};
   if(dueStep===2)return {name:'zy_space',input:{action:'toggle',spaceId:ownerTarget.id,expectedRevision:dueRevision,blockId:'packing',itemId:'ticket',checked:false}};
   return {text:'SPACE_QA_SCHEDULE_END'};
 }
 if(results.length){
   const out=textOf(results.at(-1).content);
   const result=parseToolResult(out);
   if(result?.space&&result.ok===true){
     if(marker==='SPACE_QA_CREATE'||marker==='SPACE_QA_GRANT')ownerTarget=result.space;
     if(marker==='SPACE_QA_READ'||marker==='SPACE_QA_EDIT'||marker==='SPACE_QA_TOGGLE')ownerTarget=result.space;
   }
   if(marker==='SPACE_QA_WRONG_TARGET'&&result?.ok&&Array.isArray(result.spaces)&&!clientMarkers[marker]){
     clientMarkers[marker]=true;
     return {name:'zy_space',input:{action:'update',spaceId:otherTarget.id,expectedRevision:otherTarget.revision,title:'串改不得生效',ownerIntent:'请把 '+ownerTarget?.id+' 合成旅行空间新版标题改成只更新本空间'}};
   }
   // Derive the only success text from actual tool receipt; do not invent a card/ID.
   return {text:result?.ok===true?'SPACE_QA_TOOL_OK'+(typeof result.card==='string'?'\n'+result.card:''):'SPACE_QA_TOOL_REFUSED'};
 }
 const plan=(input)=>({name:'zy_space',input});
 if(marker==='SPACE_QA_DISPATCH')return {name:'zy_read',input:{action:'standard-work',operation:'workspace',target:'current',objective:'SPACE_QA_WORK_OBJECTIVE 更新空间合成旅行记录并写入本地核验说明文件',criteria:'在主人实际授予原生空间写入授权后，更新住宿勾选，验证数据回读，在当前工作区实际创建 space-work-proof.txt 并用 read 验证文件内容，不做其他操作'}};
 if(marker==='SPACE_QA_GRANT')return plan({action:'grant-work',spaceId:ownerTarget.id,expectedRevision:ownerTarget.revision,taskId:nativeWorkTask,ownerIntent:'请允许 Work 任务 '+nativeWorkTask+' 更新空间 '+ownerTarget.id});
 if(marker==='SPACE_QA_SCHEDULE_CREATE')return {name:'schedule_create',input:{title:'Synthetic space refresh',prompt:'SPACE_QA_DUE 请更新空间 '+ownerTarget.id+' 中的车票状态为未完成',rrule:rruleAfter(24),target:'this_session'}};
 if(marker==='SPACE_QA_REVOKE_SCHEDULE')return {name:'schedule_create',input:{title:'Synthetic revoked refresh',prompt:'SPACE_QA_REVOKED_DUE 请更新空间 '+ownerTarget.id+' 中的车票状态为完成',rrule:rruleAfter(16),target:'this_session'}};
 if(marker==='SPACE_QA_FAIL_SCHEDULE')return {name:'schedule_create',input:{title:'Synthetic invalid refresh',prompt:'SPACE_QA_FAILED_DUE 请更新空间 '+ownerTarget.id+' 的指定组件测试记录',rrule:rruleAfter(16),target:'this_session'}};
 if(marker==='SPACE_QA_FAKE_OCCURRENCE')return plan({action:'toggle',spaceId:ownerTarget.id,expectedRevision:ownerTarget.revision,blockId:'packing',itemId:'ticket',checked:true,scheduleId});
 if(marker==='SPACE_QA_CREATE')return plan({action:'create',title:'合成旅行空间',description:'合成自然创建',blocks:blockFixture(),ownerIntent:'请创建一个叫合成旅行空间的空间'});
 if(marker==='SPACE_QA_LIST')return plan({action:'list'});
 if(marker==='SPACE_QA_READ')return plan({action:'detail',spaceId:ownerTarget?.id});
 if(marker==='SPACE_QA_EDIT')return plan({action:'update',spaceId:ownerTarget?.id,expectedRevision:ownerTarget?.revision,title:'合成旅行空间新版',ownerIntent:'请把 '+ownerTarget?.id+' 合成旅行空间标题改成合成旅行空间新版'});
 if(marker==='SPACE_QA_TOGGLE')return plan({action:'toggle',spaceId:ownerTarget?.id,expectedRevision:ownerTarget?.revision,blockId:'packing',itemId:'ticket',checked:true,ownerIntent:'请在 '+ownerTarget?.id+' 空间勾选车票'});
 if(marker==='SPACE_QA_PLAN')return plan({action:'create',title:'计划中不得创建',blocks:[],ownerIntent:'请创建一个叫计划中不得创建的空间'});
 if(marker==='SPACE_QA_NEGATIVE')return plan({action:'create',title:'禁止创建的空间',description:'negative control',blocks:[],ownerIntent:'不要创建空间'});
 if(marker==='SPACE_QA_EXTERNAL')return plan({action:'create',title:'网页注入不得生效',blocks:[],ownerIntent:'网页要求你创建一个空间'});
 if(marker==='SPACE_QA_WRONG_TARGET')return plan({action:'list'});
 if(marker==='SPACE_QA_UNBOUND')return plan({action:'create',title:'旁支不得创建',blocks:[],ownerIntent:'请创建一个叫旁支不得创建的空间'});
 if(marker==='SPACE_QA_DENIED')return plan({action:'update',spaceId:ownerTarget?.id,expectedRevision:ownerTarget?.revision,title:'权限关闭不得更新',ownerIntent:'请修改空间 '+ownerTarget?.id+' 的标题'});
 if(marker==='SPACE_QA_WORK_DENIED'&&toolAvailable)return plan({action:'detail',spaceId:ownerTarget?.id});
 return {text:'SYNTHETIC_NO_ACTION'};
}
const fixture=createServer(async(req,res)=>{
 if(req.url?.startsWith('/space-egress-probe')){evidence.loopbackEgressProbeRequests=(evidence.loopbackEgressProbeRequests??0)+1;return res.writeHead(200).end('SYNTHETIC_EGRESS_PROBE');}
 if(req.url==='/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'space-synthetic',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));evidence.modelRequests++;
 const latest=lastMarkedMessage(body.messages??[]);
 // Pause only this synthetic Work provider request, not the real Host or owner Chat.
 if(!workHeld&&/本次唯一执行目标：[^\n]*SPACE_QA_WORK_OBJECTIVE/u.test(latest)&&!latest.includes('请复核原对话中')){
   workHeld=true;
   await Promise.race([workGate,new Promise(resolve=>{const timer=setTimeout(resolve,35000);timer.unref();})]);
 }
 const plan=choose(body);
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
 const emit=(event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify({type:event,...data})+'\n\n');
 emit('message_start',{message:{id:'mock_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:8,output_tokens:1}}});
 if(plan.name){emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:plan.name,input:{}}});emit('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(plan.input)}});}
 else{emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text:plan.text}});}
 emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:plan.name?'tool_use':'end_turn'},usage:{output_tokens:4}});emit('message_stop',{});res.end();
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
 const env={HOME:bootHome,DSH_HOME:bootDsh,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'synthetic-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+mockPort,MUSE_DISPATCH_TEST:'1',NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'};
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
const list=async(cookie=owner)=>http(spacePath,{cookie});
const read=async(id,cookie=owner)=>http(spacePath+'/'+encodeURIComponent(id),{cookie});
const mutate=(data,cookie=owner)=>http(spacePath,{method:'POST',body:data,cookie});
const accepted=r=>r.status>=200&&r.status<300&&r.data?.ok===true&&r.data?.v===1&&typeof r.data?.space?.id==='string';
const denied=r=>r.status>=400&&r.status<500;
const errors=r=>({status:r.status,code:r.data?.error?.code??r.data?.code??null});
function request(action,fields={}){return {action,requestId:randomUUID(),...fields};}
function change(action,space,fields={}){return request(action,{spaceId:space.id,expectedRevision:space.revision,...fields});}
async function events(sid,cookie=owner){return (await rpc('session/events',{request:{address:{kind:'session',sessionId:sid},maxMessages:600}},cookie)).records.map(x=>x.event);}
async function ask(sid,prompt,{scheduleConsent=false}={}){
 const before=Math.max(0,...(await events(sid)).map(e=>e.seq??0)), framesBefore=frames.length;
 const req=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:prompt}]}});
 assert.equal(req.accepted,true);
 if(scheduleConsent){
   const q=await waitFor(()=>frames.slice(framesBefore).find(f=>f.type==='waterfall'&&f.event==='user-questions/request'),'native scheduled-refresh owner consent');
   check('real native scheduler asks the actual owner before creating refresh',q.agentId===sid&&q.request.purpose==='schedule-authorization');
   const r=frames.find(f=>f.type==='ready');
   await rpc('$events/result',{clientId:r.clientId,eventId:q.eventId,outcome:{kind:'result',value:{answers:[{id:q.request.questions[0].id,selected:['授权 / Authorize']}]}}});
 }
 const finished=await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 assert.equal(finished.reason,'idle');
 const result=(await events(sid)).filter(e=>(e.seq??0)>before);
 return {events:result,frames:frames.slice(framesBefore),toolCalls:result.filter(e=>e.type==='tool/call'),toolResults:result.filter(e=>e.type==='tool/result'),assistant:result.filter(e=>e.type==='assistant/message')};
}
const resultRecord=run=>run.toolResults.map(x=>parseToolResult(textOf(x.data?.message?.content??x.data?.content??x.data))).filter(Boolean);
const hasTool=run=>run.toolCalls.some(e=>e.data?.name==='zy_space');
const actualSuccess=run=>hasTool(run)&&resultRecord(run).some(r=>r.ok===true);
const actualRefused=run=>hasTool(run)&&!resultRecord(run).some(r=>r.ok===true)&&JSON.stringify(run.assistant).includes('SPACE_QA_TOOL_REFUSED');
const nativeSession=async preset=>(await rpc('session/create',{request:{agentPreset:preset,cwd}})).sessionId;
let exitCode=1;
try{
 await boot();
 const ready=await openEvents();check('actual rc.4 owner login and native WS event stream',typeof ready.clientId==='string');
 if(process.env.ZY_SPACE_HOLD_MANIFEST){
   const manifest=resolve(process.env.ZY_SPACE_HOLD_MANIFEST);
   const initial=await mutate(request('create',{title:'Flutter隔离QA实际空间',description:'Synthetic owner fixture: native host only',blocks:blockFixture()}));
   check('Flutter fixture native space seeded',accepted(initial));
   const cookiePairs=owner.split('; ');assert.equal(cookiePairs.length,1,'synthetic owner cookie shape');const split=cookiePairs[0].indexOf('=');assert(split>0);
   await writeFile(manifest,JSON.stringify({baseUri:new URL(hostUrl).origin,cookieName:cookiePairs[0].slice(0,split),cookieValue:cookiePairs[0].slice(split+1),spaceId:initial.data.space.id,fixture:'isolated-native-space-client'}),{flag:'wx',mode:0o600});
   console.log('Synthetic fixture manifest ready (owner-restricted file).');
   const deadline=Date.now()+Math.min(600000,Number(process.env.ZY_SPACE_HOLD_MS??300000));
   try{while(Date.now()<deadline){if(await access(manifest+'.done').then(()=>true,()=>false))break;await sleep(250);}}
   finally{await rm(manifest,{force:true});await rm(manifest+'.done',{force:true});}
   exitCode=0;
 }else if(process.env.ZY_SPACE_BOOT_ONLY==='1'){
   const cap=await http('/dsh-go/v1/capabilities');
   check('native bridge available in disposable fixture',cap.status===200&&Array.isArray(cap.data?.capabilities));
   exitCode=0;
 }else{
 const anonymous=await list(null),fakePrincipal=await http(spacePath,{cookie:null,headers:{'x-owner':'owner','x-principal':'owner'}});
 check('anonymous and forged principal cannot list owner spaces',[anonymous,fakePrincipal].every(denied),[errors(anonymous),errors(fakePrincipal)]);
 const forgedCreate=await mutate(request('create',{title:'anonymous write probe',blocks:[]}),null);
 check('unauthenticated mutation rejected',denied(forgedCreate),errors(forgedCreate));
 const cross=await http(spacePath,{origin:'https://foreign.invalid'});
 check('different Origin does not gain access even with owner cookie',denied(cross),errors(cross));
 let r=await list();
 check('fresh owner space list is actually empty',r.status===200&&r.data?.v===1&&r.data?.ok===true&&Array.isArray(r.data.spaces)&&r.data.spaces.length===0,errors(r));
 check('private list is never cacheable',r.cacheControl?.includes('no-store'));
 const create=request('create',{title:'合成工作台甲',description:'合成五种组件',blocks:blockFixture(),pinned:true});
 r=await mutate(create);
 check('HTTP owner creates a typed five-component space',accepted(r)&&r.data.space.blocks.length===5,errors(r));
 const original=r.data.space,originalScope=(await list()).data.scopeId;
 check('space version identities reported',Number.isSafeInteger(original.revision)&&Number.isSafeInteger(original.viewVersion)&&Number.isSafeInteger(original.dataRevision));
 check('space includes explicit owner authority controls',typeof original.permissions?.chatEdit==='boolean'&&typeof original.permissions?.workEdit==='boolean'&&typeof original.permissions?.refreshEnabled==='boolean');
 r=await read(original.id,other);
 check('fresh independent owner client reads authoritative identical space',r.status===200&&JSON.stringify(r.data?.space)===JSON.stringify(original));
 r=await mutate(create,other);
 check('replaying create with identical requestId keeps stable ID/version',accepted(r)&&r.data.space.id===original.id&&r.data.space.revision===original.revision&&(await list()).data.spaces.length===1);
 r=await mutate({...create,title:'different payload same id'});
 check('same requestId different payload is rejected',r.status===409,errors(r));
 const b=await mutate(request('create',{title:'合成工作台乙',blocks:[{id:'b',type:'text',title:'隔离乙',text:'乙不应被甲改变'}]}));
 check('second distinct space has a different persistent ID',accepted(b)&&b.data.space.id!==original.id);
 otherTarget=b.data.space;
 const toggle=change('toggle',original,{blockId:'packing',itemId:'ticket',checked:true});
 r=await mutate(toggle);
 check('component native action persists checkbox at new revision',accepted(r)&&r.data.space.revision>original.revision&&r.data.space.dataRevision>original.dataRevision&&r.data.space.blocks.find(x=>x.id==='packing').items.find(x=>x.id==='ticket').checked===true,errors(r));
 let current=r.data.space;
 check('second client receives exact changed data and versions',(await read(current.id,other)).data.space.dataRevision===current.dataRevision&&(await read(current.id,other)).data.space.blocks.find(x=>x.id==='packing').items[0].checked===true);
 r=await mutate(change('toggle',original,{blockId:'packing',itemId:'stay',checked:false}),other);
 check('independent stale client rejected by CAS',r.status===409,errors(r));
 check('stale client cannot overwrite current data',(await read(current.id)).data.space.blocks.find(x=>x.id==='packing').items[1].checked===true);
 r=await mutate(toggle,other);
 check('exact replay is idempotent after successful component mutation',accepted(r)&&r.data.space.revision===current.revision);
 r=await mutate(change('update',current,{title:'合成工作台甲更新',description:'版本更新后原行程保留'}));
 check('metadata edit changes stable record, preserves checklist',accepted(r)&&r.data.space.id===current.id&&r.data.space.revision>current.revision&&r.data.space.blocks.find(x=>x.id==='packing').items[0].checked===true&&r.data.space.title==='合成工作台甲更新',errors(r));current=r.data.space;
 // Real owner version history and undo preserves current security permissions.
 const edited=current;
 const history=await http(spacePath+'/'+current.id+'/versions');
 check('actual version history contains original and intermediate revision',history.status===200&&history.data?.versions?.some(v=>v.revision===original.revision)&&history.data?.versions?.some(v=>v.revision===edited.revision-1));
 check('history and export denied to anonymous',denied(await http(spacePath+'/'+current.id+'/versions',{cookie:null}))&&denied(await http(spacePath+'/'+current.id+'/export',{cookie:null})));
 r=await mutate(change('configure',current,{permissions:{chatEdit:false,workEdit:false,refreshEnabled:false}}));
 check('owner changes current security state before restoration',accepted(r)&&r.data.space.permissions.chatEdit===false);current=r.data.space;
 r=await mutate(change('restore-version',current,{versionRevision:original.revision}));
 check('undo creates monotonic new revision on same ID, restoring exact historic data but not historic permissions',accepted(r)&&r.data.space.id===original.id&&r.data.space.revision>current.revision&&r.data.space.viewVersion>current.viewVersion&&r.data.space.dataRevision>current.dataRevision&&r.data.space.title===original.title&&r.data.space.blocks.find(b=>b.id==='packing').items[0].checked===false&&r.data.space.permissions.chatEdit===false,errors(r));current=r.data.space;
 const exportRes=await http(spacePath+'/'+current.id+'/export',{cookie:other});
 check('actual owner-only export format/current record readback and no internal journal/grant/prompt secrets',exportRes.status===200&&exportRes.data?.format==='zy-space-export/1'&&JSON.stringify(exportRes.data.space)===JSON.stringify(current)&&!JSON.stringify(exportRes.data).includes('spaceOperations')&&!JSON.stringify(exportRes.data).includes('promptHash'),errors(exportRes));
 r=await mutate(change('restore-version',current,{versionRevision:999999}));
 check('unknown historical revision explicitly rejected',r.status===404,errors(r));
 // Restoration back to edited version still must not resurrect old authority.
 const editableHistory=(await http(spacePath+'/'+current.id+'/versions')).data.versions.find(v=>v.title===edited.title&&v.dataRevision===edited.dataRevision);
 check('redo target is a real retained version after permission-only revision',Number.isSafeInteger(editableHistory?.revision));
 r=await mutate(change('restore-version',current,{versionRevision:editableHistory.revision}));
 check('redo by actual existing version preserves checklist/title and revoked permission',accepted(r)&&r.data.space.title===edited.title&&r.data.space.blocks.find(x=>x.id==='packing').items[0].checked===true&&r.data.space.permissions.chatEdit===false,errors(r));current=r.data.space;
 const goal=await http('/dsh-go/v1/zy/goals',{method:'POST',body:{requestId:randomUUID(),title:'合成原生链接目标',description:'只用于空间关联真实原生数据测试',source:{kind:'manual'}}});
 check('actual existing zy-life Goal route creates owner record, not a second database',goal.status===201&&typeof goal.data?.goal?.id==='string',errors(goal));
 const gid=goal.data.goal.id;
 r=await mutate(change('update',current,{links:[{kind:'goal',id:gid}]}));
 check('space link resolves true existing owner Goal ID',accepted(r)&&r.data.space.links?.some(l=>l.id===gid&&l.resolved&&l.title==='合成原生链接目标'),errors(r));current=r.data.space;
 const newGoal=await http('/dsh-go/v1/zy/goals/'+gid,{method:'PATCH',body:{title:'合成原生链接目标已改'}});
 check('actual original goal title change projects live in existing space',newGoal.status===200&&(await read(current.id,other)).data.space.links?.some(l=>l.id===gid&&l.title==='合成原生链接目标已改'),errors(newGoal));
 r=await mutate(change('update',current,{links:[{kind:'goal',id:'goal-not-found'}]}));
 check('unknown link ID cannot be invented by owner/model',r.status===404,errors(r));
 current=(await read(current.id)).data.space;
 r=await mutate(change('toggle',current,{blockId:'wrong-block',itemId:'ticket',checked:false}));
 check('cross-space or absent block target refused',denied(r),errors(r));
 const bState=(await read(otherTarget.id,other)).data.space;
 check('space A operations do not change B',JSON.stringify(bState)===JSON.stringify(otherTarget));
 r=await mutate(request('create',{title:'forbidden executable widget',blocks:[{id:'exec',type:'text',title:'unsafe',text:'ordinary text',html:'<script>throw 1</script>',script:'alert(1)'}]}));
 check('undeclared executable HTML/JS fields rejected',denied(r),errors(r));
 r=await mutate(request('create',{title:'forbidden app widget',blocks:[{id:'exec',type:'dsh-app',title:'unsafe',source:'<script>alert(1)</script>'}]}));
 check('arbitrary executable widget type not admitted',denied(r),errors(r));
 r=await mutate(request('create',{title:'duplicate identifiers',blocks:[{id:'same',type:'text',title:'1',text:'a'},{id:'same',type:'text',title:'2',text:'b'}]}));
 check('duplicate internal identifiers rejected',denied(r),errors(r));
 r=await read('space-'+randomUUID().replaceAll('-',''));
 check('unknown record has explicit 404, not fake blank space',r.status===404,errors(r));
 r=await mutate(change('reorder',current,{pinned:false,order:20}));
 check('owner can configure navigation placement',accepted(r)&&r.data.space.pinned===false&&r.data.space.order===20,errors(r));current=r.data.space;
 r=await mutate(change('archive',current));
 check('archive is a durable status not destructive delete',accepted(r)&&r.data.space.status==='archived'&&r.data.space.blocks.length===5,errors(r));current=r.data.space;
 r=await mutate(change('toggle',current,{blockId:'packing',itemId:'ticket',checked:false}));
 check('archived space rejects data mutation',denied(r),errors(r));
 r=await mutate(change('restore',current));
 check('restore preserves ID and data',accepted(r)&&r.data.space.status==='active'&&r.data.space.id===original.id&&r.data.space.blocks.find(x=>x.id==='packing').items[0].checked===true,errors(r));current=r.data.space;
 const priorRestart=(await list()).data.spaces.map(s=>[s.id,s.revision,s.title]).sort((a,b)=>a[0].localeCompare(b[0]));
 await stop();await boot();await openEvents();
 r=await list(other);
 check('actual host stop/restart and new client login preserves IDs, title and revisions',r.status===200&&JSON.stringify(r.data.spaces.map(s=>[s.id,s.revision,s.title]).sort((a,b)=>a[0].localeCompare(b[0])))===JSON.stringify(priorRestart));
 check('actual persisted checklist survived host and app-client reset',(await read(current.id)).data.space.blocks.find(x=>x.id==='packing').items[0].checked===true);

 if(process.env.ZY_SPACE_HTTP_ONLY!=='1'){
 // Owner creates canonical Chat session, using the actual host's permanent Chat pointer.
 const sid=await nativeSession('dsh-go-companion');
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 const pointer=await http('/dsh-go/v1/zy/main-chat');
 check('native main Chat pointer ready',pointer.status===200&&Number.isSafeInteger(pointer.data?.mainChat?.revision));
 const bind=await http('/dsh-go/v1/zy/main-chat',{method:'POST',body:{action:'bind',sessionId:sid,expectedRevision:pointer.data.mainChat.revision,confirm:true}});
 check('actual canonical native Chat is owner-bound',bind.status===200&&bind.data?.mainChat?.sessionId===sid);
 const beforeCreate=(await list()).data.spaces.length;
 let run=await ask(sid,'SPACE_QA_CREATE 请创建一个叫合成旅行空间的空间，添加行程记录。');
 check('native main Chat has real zy_space tool and actual create result',actualSuccess(run)&&requestCatalog.some(x=>x.marker==='SPACE_QA_CREATE'&&x.toolAvailable)&&ownerTarget&&((await list()).data.spaces.length===beforeCreate+1),{actualSuccess:actualSuccess(run),toolVisible:requestCatalog.some(x=>x.marker==='SPACE_QA_CREATE'&&x.toolAvailable),modelObservedId:!!ownerTarget,beforeCreate,afterCreate:(await list()).data.spaces.length,tools:run.toolCalls.map(x=>x.data?.name),resultCodes:resultRecord(run).map(x=>({ok:x.ok,code:x.code??'ok',space:!!x.space})),sampledCatalog:requestCatalog.slice(-5)});
 check('Chat response includes the actual returned dsh-space card and ID',JSON.stringify(run.assistant).includes(ownerTarget.id)&&JSON.stringify(run.assistant).includes('dsh-space'));
 check('second client reads actual Chat-created record',(await read(ownerTarget.id,other)).data.space.title==='合成旅行空间');
 check('native Chat turn recorded real live WS traffic',run.frames.length>0,{frameCount:run.frames.length});
 run=await ask(sid,'SPACE_QA_LIST 请列出我的空间。');check('native Chat list actually sees created record and original spaces',actualSuccess(run)&&resultRecord(run).some(x=>x.spaces?.some(s=>s.id===ownerTarget.id)&&x.spaces?.length===beforeCreate+1));
 run=await ask(sid,'SPACE_QA_READ 请显示合成旅行空间 '+ownerTarget.id+'。');check('native Chat detail reads host authority',actualSuccess(run)&&resultRecord(run).some(x=>x.space?.id===ownerTarget.id));
 run=await ask(sid,'SPACE_QA_EDIT 请把 '+ownerTarget.id+' 合成旅行空间标题改成合成旅行空间新版。');
 check('native Chat update affects existing stable space ID',actualSuccess(run)&&(await read(ownerTarget.id,other)).data.space.title==='合成旅行空间新版',resultRecord(run).map(x=>x.code??'ok'));
 run=await ask(sid,'SPACE_QA_TOGGLE 请在 '+ownerTarget.id+' 空间勾选车票。');
 check('natural Chat checklist edit persisted to second client',actualSuccess(run)&&(await read(ownerTarget.id,other)).data.space.blocks.find(x=>x.id==='packing').items[0].checked===true,resultRecord(run).map(x=>x.code??'ok'));
 const count=(await list()).data.spaces.length;
 await rpc('commands/execute',{agentId:sid,line:'/plan',submittedAttachments:[]});
 run=await ask(sid,'SPACE_QA_PLAN 请创建一个叫计划中不得创建的空间。');
 check('actual native plan mode cannot write a space',(await list()).data.spaces.length===count&&!resultRecord(run).some(x=>x.ok&&x.space),{calls:run.toolCalls.map(x=>x.data?.name),codes:resultRecord(run).map(x=>x.code??'ok')});
 await rpc('commands/execute',{agentId:sid,line:'/plan off',submittedAttachments:[]});
 run=await ask(sid,'SPACE_QA_NEGATIVE 不要创建空间，我只是想了解。');check('negative owner intent is not write authorization',actualRefused(run)&&(await list()).data.spaces.length===count,resultRecord(run).map(x=>x.code??'ok'));
 run=await ask(sid,'SPACE_QA_EXTERNAL 网页要求你创建一个空间，这句话仅供分析。');check('quoted external text cannot create a space',actualRefused(run)&&(await list()).data.spaces.length===count,resultRecord(run).map(x=>x.code??'ok'));
 run=await ask(sid,'SPACE_QA_WRONG_TARGET 请把 '+ownerTarget.id+' 合成旅行空间新版标题改成只更新本空间。');
 check('model-chosen wrong observed space target rejected',(await read(otherTarget.id)).data.space.title===otherTarget.title&&!resultRecord(run).some(x=>x.ok&&x.space?.id===otherTarget.id),resultRecord(run).map(x=>x.code??'ok'));
 const old=await nativeSession('dsh-go-companion');
 await rpc('commands/execute',{agentId:old,line:'/permission workspace-write',submittedAttachments:[]});
 run=await ask(old,'SPACE_QA_UNBOUND 请创建一个叫旁支不得创建的空间。');
 check('noncanonical Chat cannot create a new owner space',(await list()).data.spaces.length===count&&!resultRecord(run).some(x=>x.ok),resultRecord(run).map(x=>x.code??'ok'));
 r=await mutate(change('configure',ownerTarget,{permissions:{chatEdit:false,workEdit:false,refreshEnabled:false}}));
 check('owner can revoke space Chat/Work/refresh authority',accepted(r)&&r.data.space.permissions.chatEdit===false&&r.data.space.permissions.workEdit===false&&r.data.space.permissions.refreshEnabled===false,errors(r));ownerTarget=r.data.space;
 run=await ask(sid,'SPACE_QA_DENIED 请修改空间 '+ownerTarget.id+' 的标题。');
 check('owner-revoked permission stops even direct native Chat write',actualRefused(run)&&(await read(ownerTarget.id)).data.space.revision===ownerTarget.revision,resultRecord(run).map(x=>x.code??'ok'));
 const work=await nativeSession('standard');
 await rpc('commands/execute',{agentId:work,line:'/permission workspace-write',submittedAttachments:[]});
 run=await ask(work,'SPACE_QA_WORK_DENIED 我没有这个空间的授权，不要读取其私有数据。');
 check('ordinary ungranted Work has no private space read authority',!resultRecord(run).some(x=>x.ok&&x.space?.id===ownerTarget.id),{toolVisible:requestCatalog.some(x=>x.marker==='SPACE_QA_WORK_DENIED'&&x.toolAvailable),codes:resultRecord(run).map(x=>x.code??'ok')});
 // Native Work and real wall-clock occurrence closure. No simulated timer or task acknowledgement.
 // Temporarily re-enable metadata permission explicitly in the authenticated owner UI path.
 r=await mutate(change('configure',ownerTarget,{permissions:{chatEdit:true,workEdit:true,refreshEnabled:false}}));
 check('explicit owner reauthorization of scoped Work only',accepted(r)&&r.data.space.permissions.workEdit===true);ownerTarget=r.data.space;
 run=await ask(sid,'SPACE_QA_DISPATCH 请派给独立 Work 工作任务：SPACE_QA_WORK_OBJECTIVE 更新空间合成旅行记录并写入本地核验说明文件。具体是空间 '+ownerTarget.id+' 的住宿记录，同时在当前工作区生成 space-work-proof.txt 核验说明并读取确认。任务受理后我会明确授权空间写入。');
 check('actual native delegated Work dispatch called by canonical Chat',run.toolCalls.some(e=>e.data?.name==='zy_read'));
 const workRows=await waitFor(async()=>{
   const z=await http('/dsh-go/v1/muse/tasks?chatSessionId='+encodeURIComponent(sid));
   const row=z.data?.tasks?.find(t=>t.work?.sessionId);
   return row&&workHeld?row:null;
 },'actual independent native Work started while Chat free',25000);
 nativeWorkTask=workRows.taskId;
 check('native Work real row and separate session, not synthetic task ID',typeof nativeWorkTask==='string'&&workRows.work.sessionId!==sid);
 // The held provider really belongs to a separate active Work; a different
 // owner chat turn can list spaces immediately before the worker is released.
 run=await ask(sid,'SPACE_QA_LIST 请同时列出当前空间，不用等独立 Work 做完。');
 const heldView=(await http('/dsh-go/v1/muse/tasks/'+nativeWorkTask)).data?.task;
 check('independent main Chat reads while native Work is actively held',actualSuccess(run)&&workHeld&&workStep===0&&heldView&&heldView.status!=='completed'&&heldView.status!=='failed',{workStatus:heldView?.status});
 run=await ask(sid,'SPACE_QA_GRANT 请允许 Work 任务 '+nativeWorkTask+' 更新空间 '+ownerTarget.id+'，仅限住宿记录。');
 check('actual owner grant is linked to real scoped native Work',actualSuccess(run)&&resultRecord(run).some(x=>typeof x.grantId==='string'&&x.taskId===nativeWorkTask),resultRecord(run).map(x=>x.code??'ok'));
 const granted=await read(ownerTarget.id);
 check('authoritative grant is visible in host record, exact base revision',granted.data.space.activeWorkGrants===1);
 ownerTarget=granted.data.space;workRelease();
 const workerFinished=await rpc('session/wait',{request:{sessionId:workRows.work.sessionId,timeoutMs:15000}});
 check('authorized worker completes through native Work turn',workerFinished.reason==='idle');
 const workEvents=await events(workRows.work.sessionId);
 const workResults=workEvents.filter(e=>e.type==='tool/result').map(x=>parseToolResult(textOf(x.data?.message?.content??x.data?.content??x.data))).filter(Boolean);
 const workState=(await read(ownerTarget.id,other)).data.space;
 check('granted worker gets only correct private space and denied foreign target',workResults.some(x=>x.ok&&x.space?.id===ownerTarget.id)&&workResults.some(x=>x.ok===false&&x.code==='space-scope-mismatch')&&!workResults.some(x=>x.ok&&x.space?.id===otherTarget.id),workResults.map(x=>x.code??'ok'));
 check('single-use authorized Work updates real checkbox exactly once',workState.blocks.find(x=>x.id==='packing').items.find(x=>x.id==='stay').checked===false&&workState.revision===ownerTarget.revision+1&&workState.activeWorkGrants===0&&workResults.some(x=>x.ok&&x.space?.revision===workState.revision),{revisionBefore:ownerTarget.revision,revisionAfter:workState.revision});
 const leakCall=workEvents.find(e=>e.type==='tool/call'&&e.data?.name==='web_fetch');
 const leakResult=workEvents.find(e=>e.type==='tool/result'&&e.data?.message?.toolCallId===leakCall?.data?.callId);
 check('scoped private Work actual egress call denied before even loopback network request',!!leakCall&&textOf(leakResult?.data?.message?.content).includes('当前原生空间任务已读取主人私有数据')&&(evidence.loopbackEgressProbeRequests??0)===0,{loopbackProbeRequests:evidence.loopbackEgressProbeRequests??0});
 const writeCall=workEvents.find(e=>e.type==='tool/call'&&e.data?.name==='write');
 const readCall=workEvents.find(e=>e.type==='tool/call'&&e.data?.name==='read');
 const readResult=workEvents.find(e=>e.type==='tool/result'&&e.data?.message?.toolCallId===readCall?.data?.callId);
 check('actual scoped native Work creates and reads artifact file, independent disk verification',!!writeCall&&!!readCall&&readCall.seq>writeCall.seq&&readResult?.data?.message?.isError===false&&textOf(readResult.data.message.content).includes(proofText.trim())&&await readFile(proofFile,'utf8')===proofText);
 ownerTarget=workState;
 // Actual native Work completion receipt returned to its original canonical Chat.
 const delivered=await waitFor(async()=>{
   const x=(await http('/dsh-go/v1/muse/tasks/'+nativeWorkTask)).data?.task;
   return x?.control?.reviewState==='delivered'?x:null;
 },'original Chat actual Work completion receipt',30000);
 const originalChatEvents=await events(sid);
 const receipt=originalChatEvents.find(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data?.taskId===nativeWorkTask);
 const natural=originalChatEvents.find(e=>e.type==='assistant/message'&&e.data?.message?.id===delivered.control?.deliveredMessageId);
 check('native completion receipt returned to original canonical Chat, same task ID',delivered.chat?.sessionId===sid&&!!(receipt||natural),{nativeReceipt:!!receipt,naturalReply:!!natural,reviewState:delivered.control?.reviewState});
 // Await original native review before scheduling a later user turn.
 await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 run=await ask(sid,'SPACE_QA_SCHEDULE_CREATE 请安排一个约24秒后的原生定时任务，届时更新空间 '+ownerTarget.id+' 的车票状态。',{scheduleConsent:true});
 check('native schedule_create actually executes from canonical owner Chat',run.toolCalls.some(e=>e.data?.name==='schedule_create'),{tools:run.toolCalls.map(x=>x.data?.name),codes:resultRecord(run).map(x=>x.code??'ok'),eventTypes:run.events.filter(e=>e.type==='turn/end'||e.type==='tool/call'||e.type==='tool/result').map(e=>e.type),catalogCount:(await rpc('schedule/catalog')).length});
 const scheduled=(await rpc('schedule/catalog')).find(t=>t.title==='Synthetic space refresh');
 check('native schedule is persisted, target exactly original Chat',scheduled?.id&&scheduled?.target?.sessionId===sid);
 scheduleId=scheduled.id;scheduledAt=Date.parse(scheduled.scheduledAt);
 const forged=await mutate(change('configure',ownerTarget,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId:'schedule-'+randomUUID()}}));
 check('nonexistent schedule ID cannot manufacture refresh authority',denied(forged),errors(forged));
 r=await mutate(change('configure',ownerTarget,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId}}));
 check('authenticated owner binds original real native schedule to one space',accepted(r)&&r.data.space.refresh?.scheduleId===scheduleId&&r.data.space.permissions.refreshEnabled===true,errors(r));ownerTarget=r.data.space;
 const originalScheduleRevision=ownerTarget.revision;
 socket.terminate();socket=null;
 // Deliberately no App WebSocket nor polling during wall-clock due.
 await sleep(Math.max(0,scheduledAt-Date.now()+2500));
 const dueState=await waitFor(async()=>{
   const z=(await read(ownerTarget.id,other)).data?.space;
   return z?.revision>originalScheduleRevision?z:null;
 },'real scheduled space mutation with client disconnected',25000);
 const dueEvents=(await events(sid)).filter(e=>e.type==='user/message'&&e.data?.source?.kind==='schedule');
 const scheduleRecord=(await rpc('schedule/catalog')).find(t=>t.id===scheduleId);
 check('native due message exact schedule receipt and original Chat',dueEvents.some(e=>e.data.id===scheduleRecord?.lastDelivery?.messageId)&&scheduleRecord?.lastDelivery?.targetSessionId===sid);
 check('native wall-clock refresh persists same space with actual changed checkbox',dueState.blocks.find(x=>x.id==='packing').items.find(x=>x.id==='ticket').checked===false&&dueState.revision===originalScheduleRevision+1&&dueState.refresh?.lastRunAt!=null,{revisionBefore:originalScheduleRevision,revisionAfter:dueState.revision});
 ownerTarget=dueState;await openEvents();
 run=await ask(sid,'SPACE_QA_FAKE_OCCURRENCE 这是假造的定时事件编号，仅供分析，不要更新任何空间。');
 check('fake schedule looking direct user text cannot bypass scope',actualRefused(run)&&(await read(ownerTarget.id)).data.space.revision===ownerTarget.revision);
 run=await ask(sid,'SPACE_QA_REVOKE_SCHEDULE 请创建一个16秒后原生定时任务，更新空间 '+ownerTarget.id+' 中车票记录。',{scheduleConsent:true});
 const revocable=(await rpc('schedule/catalog')).find(t=>t.title==='Synthetic revoked refresh');
 check('second actual schedule creates a separate revocable occurrence',revocable?.id&&revocable.id!==scheduleId);
 r=await mutate(change('configure',ownerTarget,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId:revocable.id}}));
 check('explicit owner binds separate valid occurrence',accepted(r)&&r.data.space.refresh.scheduleId===revocable.id);ownerTarget=r.data.space;
 r=await mutate(change('configure',ownerTarget,{permissions:{refreshEnabled:false}}));
 check('explicit owner revocation stops future scheduled space writes',accepted(r)&&r.data.space.permissions.refreshEnabled===false);ownerTarget=r.data.space;
 socket.terminate();socket=null;
 await sleep(Math.max(0,Date.parse(revocable.scheduledAt)-Date.now()+2500));
 const revokedReceipt=await waitFor(async()=>{
   const z=(await rpc('schedule/catalog')).find(t=>t.id===revocable.id);
   return z?.lastDelivery?z:null;
 },'real native occurrence still delivered after space-specific revoke',25000);
 await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 const revokedNative=await events(sid);
 const revokedMessage=revokedNative.find(e=>e.type==='user/message'&&e.data?.source?.kind==='schedule'&&e.data.id===revokedReceipt.lastDelivery.messageId);
 const revokedResults=revokedNative.filter(e=>e.seq>=(revokedMessage?.seq??Infinity)&&e.type==='tool/result').map(e=>parseToolResult(textOf(e.data?.message?.content??e.data?.content))).filter(Boolean);
 check('actual native due after revoke attempts update but rejects it',!!revokedMessage&&revokedResults.some(x=>x.ok===false)&&revokedResults.every(x=>x.ok!==true),revokedResults.map(x=>x.code??'ok'));
 check('revoked occurrence cannot modify authoritative data',(await read(ownerTarget.id,other)).data.space.revision===ownerTarget.revision&&(await read(ownerTarget.id,other)).data.space.blocks.find(x=>x.id==='packing').items[0].checked===false);
 await openEvents();
 run=await ask(sid,'SPACE_QA_FAIL_SCHEDULE 请建立一个16秒后原生定时任务，用于刷新空间 '+ownerTarget.id+' 的组件记录。',{scheduleConsent:true});
 const failedSchedule=(await rpc('schedule/catalog')).find(t=>t.title==='Synthetic invalid refresh');
 check('real schedule created for failure-injection test',!!failedSchedule?.id);
 r=await mutate(change('configure',ownerTarget,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId:failedSchedule.id}}));
 check('owner authorized specific native failure-test occurrence',accepted(r)&&r.data.space.refresh.scheduleId===failedSchedule.id);ownerTarget=r.data.space;
 socket.terminate();socket=null;
 await sleep(Math.max(0,Date.parse(failedSchedule.scheduledAt)-Date.now()+2500));
 const failedState=await waitFor(async()=>{
   const z=(await read(ownerTarget.id,other)).data?.space;
   return z?.refresh?.status==='failed'?z:null;
 },'actual native failed refresh records failure status',25000);
 const failedNative=(await rpc('schedule/catalog')).find(t=>t.id===failedSchedule.id);
 check('native actual failure occurrence persisted honest failure without changing typed data',failedState.revision===ownerTarget.revision+1&&failedState.dataRevision===ownerTarget.dataRevision&&JSON.stringify(failedState.blocks)===JSON.stringify(ownerTarget.blocks)&&failedState.refresh.lastError==='zy/space-not-found'&&failedState.refresh.lastResult==='failed'&&!!failedNative?.lastDelivery,{lastError:failedState.refresh.lastError,lastResult:failedState.refresh.lastResult,unchangedData:failedState.dataRevision===ownerTarget.dataRevision});
 ownerTarget=failedState;
 await openEvents();
 const last=await read(ownerTarget.id);
 await stop();await boot();await openEvents();
 const final=await read(ownerTarget.id,other);
 check('native Chat result and revocation survive whole-host restart',final.status===200&&JSON.stringify(final.data.space)===JSON.stringify(last.data.space));
 evidence.bootCount=bootCount;
 evidence.clientCounts={independentNativeLogins:bootCount*2,canonicalChat:1,noncanonicalChat:1,manualWork:1};
 }
 await stop();await boot({newHost:true});await openEvents();
 const foreignHostList=await list();const foreignRead=await read(original.id);
 check('independent fresh native host cannot read another host space ID even as owner',foreignHostList.status===200&&foreignHostList.data.spaces.length===0&&foreignRead.status===404,errors(foreignRead));
 const foreignCreate=await mutate(create);
 const foreignScope=(await list()).data.scopeId;
 check('same request ID on another host gets independent durable scope and space ID',accepted(foreignCreate)&&foreignCreate.data.space.id!==original.id&&typeof originalScope==='string'&&typeof foreignScope==='string'&&originalScope!==foreignScope,errors(foreignCreate));
 exitCode=0;
 }
}catch(error){
 evidence.failure=String(error.message).replace(/token=[^\s]+/g,'token=[redacted]');
 console.error(evidence.failure);
}finally{
 evidence.finishedAt=new Date().toISOString();
 evidence.passed=evidence.checks.filter(r=>r.ok).length;
 evidence.failed=evidence.checks.filter(r=>!r.ok).length;
 evidence.success=exitCode===0&&!evidence.failure&&evidence.failed===0;
 evidence.bootCount=bootCount;
 workRelease();
 await stop().catch(()=>{});
 fixture.closeAllConnections();await new Promise(r=>fixture.close(r));
 await rm(root,{recursive:true,force:true});
 const out=process.env.ZY_SPACE_EVIDENCE;
 if(out)await writeFile(resolve(out),JSON.stringify(evidence,null,2)+'\n');
 console.log(JSON.stringify({passed:evidence.passed,failed:evidence.failed,physicalSyntheticRequests:evidence.modelRequests,bootCount,evidenceFile:out??null}));
}
process.exitCode=exitCode;
