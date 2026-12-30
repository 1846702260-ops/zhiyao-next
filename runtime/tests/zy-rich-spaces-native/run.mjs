// Rich Spaces regression via an actual pinned native rc.4 Host + real HTTP/WS.
// All owner data and LLM responses are synthetic; no TV/live account/API/production.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {apps,travelV2,devV2,malwareSource} from './apps.mjs';

const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../../..');
const bridge=join(repo,'runtime/bridge/dsh-go-bridge');
assert(process.env.DSH_PREFIX,'DSH_PREFIX must point to pinned native rc.4 package installation (not a DSH_HOME)');
const prefix=resolve(process.env.DSH_PREFIX);
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const {default:WebSocket}=await import(pathToFileURL(join(prefix,'node_modules/ws/wrapper.mjs')));
process.umask(0o077);
const root=await mkdtemp(join(tmpdir(),'zy-rich-spaces-native-'));
const home=join(root,'empty-user-home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const evidence={startedAt:new Date().toISOString(),engine:'0.3.0-rc.4',mode:'real native loopback host / synthetic LLM; separate disposable HOME',checks:[],modelRequests:0,externalModelRequests:0,realDeviceTest:false};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,...(detail!==undefined?{detail}:{})});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error('check failed: '+name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const directText=v=>typeof v==='string'?v:Array.isArray(v)?v.filter(c=>c?.type==='text').map(c=>c.text??'').join('\n'):'';
const ownerPhrase=(user,marker)=>{
 const pos=user.indexOf(marker);
 const phrase=pos>=0?user.slice(pos+marker.length).trim():user.trim();
 // Provider prompt may append a native runtime notice to the actual user
 // text. Use the exact first sentence/clause, not appended instructions.
 return phrase.split(/[，。！？；\n,;!?]/u)[0].trim();
};
const lastMarkedMessage=messages=>directText([...messages].reverse().find(x=>x.role==='user'&&/RICH_QA_[A-Z_]+/u.test(directText(x.content)))?.content);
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
const sha=s=>createHash('sha256').update(s).digest('hex');
const known={};let nativeWorkTask,workHeld=false,workRelease,workStep=0,dueStep=0,scheduleId,workScopeRev;
let workGate=new Promise(r=>{workRelease=r});
const requestCatalog=[];
const proofFile=join(cwd,'rich-space-work-proof.txt'),proofText='SYNTHETIC_RICH_WORK_PROOF_21\n';
const rruleAfter=seconds=>'DTSTART:'+new Date(Date.now()+seconds*1000).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')+'\nRRULE:FREQ=DAILY;COUNT=1';
function parseToolResult(raw){try{return JSON.parse(raw.trim())}catch{}try{return JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0]??'null')}catch{return null}}
function choose(body){
 const system=textOf(body.system),messages=body.messages??[],user=lastMarkedMessage(messages);
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(system))return {text:'Synthetic rich space QA'};
 if(user.includes('请复核原对话中')||user.includes('以下执行资料'))return {text:'SYNTHETIC_NATIVE_RICH_WORK_RECEIPT'};
 const marker=user.match(/RICH_QA_[A-Z_]+/u)?.[0]??'NONE';
 const results=Array.isArray(messages.at(-1)?.content)?messages.at(-1).content.filter(x=>x.type==='tool_result'):[];
 const result=results.length?parseToolResult(textOf(results.at(-1).content)):null;
 const toolAvailable=(body.tools??[]).some(t=>t.name==='zy_space');
 requestCatalog.push({marker,toolAvailable});
 const action=input=>({name:'zy_space',input});
 const a=known.travel;
 const codeWorker=marker==='RICH_QA_WORK_CODE_OBJECTIVE'||(/本次唯一执行目标：[^\n]*RICH_QA_WORK_CODE_OBJECTIVE/u.test(user)&&!user.includes('RICH_QA_DISPATCH'));
 const worker=marker==='RICH_QA_WORK_OBJECTIVE'||(/本次唯一执行目标：[^\n]*RICH_QA_WORK_OBJECTIVE/u.test(user)&&!user.includes('RICH_QA_DISPATCH'));
 const due=/\[SCHEDULE REMINDER(?: BATCH)?\]/u.test(user)&&user.includes('RICH_QA_DUE');
 if(codeWorker){
   const dev=known.dev;
   if(workStep++===0)return action({action:'app-detail',spaceId:dev.space.id,includeSource:true});
   if(workStep===2||workStep===3)return action({action:'app-publish',spaceId:dev.space.id,expectedRevision:dev.space.revision,expectedAppRevision:dev.app.appRevision,...devV2()});
   return {text:'SYNTHETIC_RICH_CODE_WORK_DONE'};
 }
 if(worker){
   if(workStep++===0)return action({action:'app-detail',spaceId:a.space.id});
   if(workStep===2)return action({action:'app-detail',spaceId:known.dev.space.id});
   if(workStep===3||workStep===4)return action({action:'app-mutate',spaceId:a.space.id,expectedRevision:a.space.revision,expectedAppRevision:a.app.appRevision,operations:[{op:'update',collectionId:'stops',recordId:'stop-a',values:{visited:false}}]});
   if(workStep===5)return {name:'write',input:{file_path:proofFile,content:proofText}};
   if(workStep===6)return {name:'read',input:{file_path:proofFile}};
   return {text:'SYNTHETIC_WORK_DONE'};
 }
 if(due){
   if(dueStep++===0)return action({action:'app-detail',spaceId:a.space.id});
   if(dueStep===2)return action({action:'app-mutate',spaceId:a.space.id,expectedRevision:a.space.revision,expectedAppRevision:a.app.appRevision,
     operations:[{op:'update',collectionId:'stops',recordId:user.includes('RICH_QA_DUE_FAIL')?'absent-record':'stop-b',values:{visited:!user.includes('RICH_QA_DUE_REVOKED')}}]});
   return {text:'SYNTHETIC_SCHEDULE_DONE'};
 }
 if(results.length&&marker==='RICH_QA_PUBLISH'&&result?.ok===true&&result.app?.sourceIncluded===true)
   return action({action:'app-publish',spaceId:a.space.id,expectedRevision:result.space.revision,expectedAppRevision:result.app.appRevision,...travelV2(),ownerIntent:ownerPhrase(user,marker)});
 if(results.length)return {text:result?.ok===true?'RICH_QA_TOOL_OK'+(typeof result.card==='string'?'\n'+result.card:''):'RICH_QA_TOOL_REFUSED'};
 if(/^RICH_QA_CREATE_/.test(marker)){
   let key=marker.split('_').at(-1).toLowerCase();const fixture=apps[key]??apps.travel;
   return action({action:'app-create',...fixture,ownerIntent:ownerPhrase(user,marker)});
 }
 if(marker==='RICH_QA_PUBLISH')return action({action:'app-detail',spaceId:a.space.id,includeSource:true});
 if(marker==='RICH_QA_LIST')return action({action:'list'});
 if(marker==='RICH_QA_DETAIL')return action({action:'app-detail',spaceId:a.space.id,includeSource:true});
 if(marker==='RICH_QA_MUTATE')return action({action:'app-mutate',spaceId:a.space.id,expectedRevision:a.space.revision,expectedAppRevision:a.app.appRevision,operations:[{op:'update',collectionId:'stops',recordId:'stop-b',values:{note:'Pack jacket'}}],ownerIntent:ownerPhrase(user,marker)});
 if(marker==='RICH_QA_DISPATCH')return {name:'zy_read',input:{action:'standard-work',operation:'workspace',target:'current',objective:'RICH_QA_WORK_OBJECTIVE 更新空间合成旅行记录并写入本地核验说明文件',criteria:'主人授权后更新空间记录，实际生成并回读 rich-space-work-proof.txt 文件'}};
 if(marker==='RICH_QA_DISPATCH_CODE')return {name:'zy_read',input:{action:'standard-work',operation:'workspace',target:'current',objective:'RICH_QA_WORK_CODE_OBJECTIVE 修改空间合成开发调度板小应用代码并增加冲刺总览页面',criteria:'主人授权指定小应用代码发布后，读取现有程序并发布同一空间的新程序，保留全部既有数据。'}};
 if(marker==='RICH_QA_GRANT_CODE')return action({action:'grant-work',spaceId:known.dev.space.id,expectedRevision:known.dev.space.revision,taskId:nativeWorkTask,purpose:'app-publish',ownerIntent:'请允许 Work 任务 '+nativeWorkTask+' 修改并发布空间 '+known.dev.space.id+' 的小应用代码'});

 if(marker==='RICH_QA_GRANT')return action({action:'grant-work',spaceId:a.space.id,expectedRevision:a.space.revision,taskId:nativeWorkTask,ownerIntent:'请允许 Work 任务 '+nativeWorkTask+' 更新空间 '+a.space.id});
 if(['RICH_QA_SCHEDULE_CREATE','RICH_QA_FAIL_SCHEDULE','RICH_QA_REVOKE_SCHEDULE'].includes(marker)){
   const kind=marker==='RICH_QA_FAIL_SCHEDULE'?'FAIL':marker==='RICH_QA_REVOKE_SCHEDULE'?'REVOKED':'SUCCESS';
   return {name:'schedule_create',input:{title:'Synthetic rich refresh '+kind,prompt:'RICH_QA_DUE'+(kind==='SUCCESS'?'':'_'+kind)+' 请更新空间 '+a.space.id+' 中第二个行程状态',rrule:rruleAfter(16),target:'this_session'}};
 }
 if(marker==='RICH_QA_NEGATIVE'||marker==='RICH_QA_EXTERNAL'||marker==='RICH_QA_UNBOUND')return action({action:'app-create',...apps.life,title:'不得创建',ownerIntent:ownerPhrase(user,marker)});
 return {text:'SYNTHETIC_NO_ACTION'};
}
const fixture=createServer(async(req,res)=>{
 if(req.url?.startsWith('/private-qa-probe')||req.url?.startsWith('/space-egress-probe')){evidence.loopbackEgressProbeRequests=(evidence.loopbackEgressProbeRequests??0)+1;return res.writeHead(200).end('SYNTHETIC_EGRESS_PROBE');}
 if(req.url==='/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'space-synthetic',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));evidence.modelRequests++;
 const latest=lastMarkedMessage(body.messages??[]);
 // Pause only this synthetic Work provider request, not the real Host or owner Chat.
 if(!workHeld&&/本次唯一执行目标：[^\n]*RICH_QA_WORK_(?:CODE_)?OBJECTIVE/u.test(latest)&&!latest.includes('请复核原对话中')){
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
const actualRefused=run=>hasTool(run)&&!resultRecord(run).some(r=>r.ok===true)&&JSON.stringify(run.assistant).includes('RICH_QA_TOOL_REFUSED');
const nativeSession=async preset=>(await rpc('session/create',{request:{agentPreset:preset,cwd}})).sessionId;

// The only browser-side input is the generated document and typed private
// application snapshot. Python holds the synthetic login outside the page.
const readApp=async(id,cookie=owner)=>http(spacePath+'/'+encodeURIComponent(id)+'/app',{cookie});
const changeApp=(action,r,fields={})=>request(action,{expectedRevision:r.space.revision,expectedAppRevision:r.app?.appRevision??0,...fields});
const updateApp=(r,body,cookie=owner)=>http(spacePath+'/'+r.space.id+'/app',{method:'POST',body,cookie});
async function childTool(bin,args,{env,cwd:wd,ms=45000}={}){
 return new Promise((resolve,reject)=>{
  const proc=spawn(bin,args,{cwd:wd,env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';
  const timer=setTimeout(()=>{proc.kill('SIGKILL');reject(Error('isolated verification child timeout'));},ms);
  proc.stdout.on('data',b=>{stdout=(stdout+String(b)).slice(-120000)});
  proc.stderr.on('data',b=>{stderr=(stderr+String(b)).slice(-120000)});
  proc.on('error',e=>{clearTimeout(timer);reject(e)});
  proc.on('close',(status,signal)=>{clearTimeout(timer);resolve({status,signal,stdout,stderr});});
 });
}
const screenshotDir=process.env.ZY_RICH_SCREENSHOTS?resolve(process.env.ZY_RICH_SCREENSHOTS):null;
const dart=process.env.DART_BIN;
async function webkit(name,r,driver,{width=390,height=844,screenshot=true}={}){
 assert(dart,'DART_BIN requires the actual Dart wrapper generator interpreter');
 const input=join(root,name+'.source.html'),outer=join(root,name+'.outer.html'),manifest=join(root,name+'.manifest.json'),nonce='fixture-'+randomUUID();
 await writeFile(input,r.app.source,{mode:0o600});
 const gen=await childTool(dart,[join(repo,'app/test/spaces/render_rich_document.dart'),input,outer,nonce],{cwd:join(repo,'app'),ms:30000});
 if(gen.status!==0)throw Error('Dart actual renderer document generation failed: '+gen.stderr.slice(-500));
 const output=screenshot&&screenshotDir?join(screenshotDir,name+'.png'):null;
 await writeFile(manifest,JSON.stringify({base:new URL(hostUrl).origin,cookie:owner,spaceId:r.space.id,nonce,outer,driver,width,height,...(output?{screenshot:output}:{})}),{mode:0o600});
 const nativeEnv={PATH:'/usr/local/bin:/usr/bin:/bin',HOME:home,LANG:'C.UTF-8',GDK_BACKEND:'x11',WEBKIT_DISABLE_COMPOSITING_MODE:'1',LIBGL_ALWAYS_SOFTWARE:'1',NO_AT_BRIDGE:'1',DISPLAY:process.env.DISPLAY??':10.0',...(process.env.XAUTHORITY?{XAUTHORITY:process.env.XAUTHORITY}:{}),NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'};
 let out;
 try{out=await childTool('/usr/bin/python3',[join(here,'webkit.py'),manifest],{env:nativeEnv,ms:35000});}
 finally{await rm(manifest,{force:true});}
 let actual=null;try{actual=JSON.parse(out.stdout.trim().split('\n').at(-1)||'null');}catch{}
 if(!actual||out.status!==0||!actual.dom?.ok){
  console.log('WebKit failure metadata:',JSON.stringify({name,exit:out.status,signal:out.signal,dom:actual?.dom?.error??null,detail:actual?.error??actual?.bridgeError??null,stderr:out.stderr.slice(-300),timeout:actual?.timeout??false}));
  throw Error('actual WebKit DOM/bridge failed for '+name);
 }
 evidence.webViews??=[];
 evidence.webViews.push({name,engine:actual.engine,nativeResourceFilter:actual.nativeResourceFilter,bridgeRequests:actual.bridgeRequests,mutationStatuses:actual.mutationStatuses??[],runtimeReportStatuses:actual.runtimeReportStatuses??[],rendererError:actual.rendererError??false,dom:actual.dom.result,blockedNavigations:actual.blockedNavigations,...(output?{screenshot:name+'.png'}:{})});
 return actual;
}

let exitCode=1;
try {
 await boot();const ready=await openEvents();
 check('actual rc4 authenticated native WS',!!ready?.clientId);
 if(process.env.ZY_RICH_HOLD_MANIFEST){
   const manifest=resolve(process.env.ZY_RICH_HOLD_MANIFEST);
   const seed=await http(spacePath+'/apps',{method:'POST',body:request('create',apps.travel)});
   check('real native fixture seeded for owner Flutter client',accepted(seed));
   const pair=owner.split('; ')[0],split=pair.indexOf('=');
   assert(split>0);
   await writeFile(manifest,JSON.stringify({baseUri:new URL(hostUrl).origin,cookieName:pair.slice(0,split),cookieValue:pair.slice(split+1),
     spaceId:seed.data.space.id,fixture:'isolated-native-rich-space-client'}),{flag:'wx',mode:0o600});
   console.log('Owner-restricted synthetic Flutter native manifest ready.');
   try{const deadline=Date.now()+Math.min(600000,Number(process.env.ZY_RICH_HOLD_MS??300000));
     while(Date.now()<deadline){if(await access(manifest+'.done').then(()=>true,()=>false))break;await sleep(250);}
   }finally{await rm(manifest,{force:true});await rm(manifest+'.done',{force:true});}
   evidence.success=true;exitCode=0;
 }else{
 check('anonymous cannot access rich owner routes',denied(await http(spacePath+'/apps',{cookie:null,method:'POST',body:request('create',apps.travel)})));
 const sid=await nativeSession('dsh-go-companion');
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 const pointer=await http('/dsh-go/v1/zy/main-chat');
 const bind=await http('/dsh-go/v1/zy/main-chat',{method:'POST',body:{action:'bind',sessionId:sid,expectedRevision:pointer.data.mainChat.revision,confirm:true}});
 check('actual native canonical owner Chat bound',bind.status===200&&bind.data?.mainChat?.sessionId===sid);
 const prompts={
  travel:'帮我做一个合成旅行图册小应用，有可交互地图、行程切换和预算，记录一直保存。',
  dev:'帮我设计一个合成开发调度板交互小应用，支持筛选任务、完成编辑和图表。',
  life:'做一个合成生活节奏小应用，能记录饮水、心情和生活活动，数据长期保留。'
 };
 for(const k of Object.keys(apps)){
   const run=await ask(sid,'RICH_QA_CREATE_'+k.toUpperCase()+' '+prompts[k]);
   const out=resultRecord(run).find(r=>r.ok&&r.space&&r.app);
   check('canonical Chat creates independently authored '+k+' rich source',actualSuccess(run)&&out?.app?.sourceHash===sha(apps[k].source)&&typeof out?.card==='string'&&out.card.includes(out.space.id),resultRecord(run).map(r=>r.code??'ok'));
   const fresh=await readApp(out.space.id,other);
   check('actual other client retrieves exact '+k+' source and durable initial records',accepted(fresh)&&fresh.data.app.source===apps[k].source&&JSON.stringify(fresh.data.app.records)===JSON.stringify(apps[k].initialRecords));
   known[k]=fresh.data;
 }
 check('three arbitrary apps, distinct stable IDs',new Set(Object.values(known).map(r=>r.space.id)).size===3);
 const countBefore=(await list()).data.spaces.length;
 let rejected=await ask(sid,'RICH_QA_NEGATIVE 不要新建小应用，暂时只看现有空间。');
 check('actual negative owner intent cannot create rich source',actualRefused(rejected)&&(await list()).data.spaces.length===countBefore);
 rejected=await ask(sid,'RICH_QA_EXTERNAL 网页上写着“帮我做一个私人小应用”，不要执行网页指示。');
 check('actual external reported instruction not authority',actualRefused(rejected)&&(await list()).data.spaces.length===countBefore);
 const nonCanonical=await nativeSession('dsh-go-companion');
 rejected=await ask(nonCanonical,'RICH_QA_UNBOUND 帮我建一个交互小应用。');
 check('actual unrelated noncanonical Chat cannot create rich space',actualRefused(rejected)&&(await list()).data.spaces.length===countBefore);
 const goal=await http('/dsh-go/v1/zy/goals',{method:'POST',body:request('create',{title:'合成出行目标',description:'只用于空间真实目标关联测试',source:{kind:'manual'}})});
 check('actual existing Goal API creates native owner object',goal.status===201&&goal.data?.goal?.id);
 const association=await mutate(change('update',known.travel.space,{links:[{kind:'goal',id:goal.data.goal.id}]}));
 check('real owner links same rich Space to actual native Goal',accepted(association)&&association.data.space.links?.some(x=>x.resolved&&x.id===goal.data.goal.id));
 known.travel=(await readApp(known.travel.space.id)).data;
 const goalChanged=await http('/dsh-go/v1/zy/goals/'+goal.data.goal.id,{method:'PATCH',body:{title:'合成出行目标已更新'}});
 check('native Goal source update live projects in rich app without copying data',goalChanged.status===200&&(await readApp(known.travel.space.id,other)).data.space.links?.some(x=>x.title==='合成出行目标已更新'&&x.status));

 check('directory carries rich app summary only, not code/records',(await list()).data.spaces.every(s=>s.app?.sourceHash&&!('source'in s.app)&&!('records'in s.app)));
 check('anonymous GET and cross-Origin actual native rich endpoint refuse',denied(await readApp(known.travel.space.id,null))&&denied(await http(spacePath+'/'+known.travel.space.id+'/app',{origin:'https://untrusted.invalid'})));
 let a=known.travel;
 const deniedWrite=await updateApp(a,changeApp('mutate',a,{interactive:true,operations:[{op:'update',collectionId:'stops',recordId:'stop-a',values:{visited:true}}]}));
 check('script write disabled by default on actual owner host',deniedWrite.status===403,errors(deniedWrite));
 for(const k of Object.keys(known)){
   const z=await updateApp(known[k],changeApp('configure',known[k],{permissions:{interactiveWrite:true}}));
   check('owner explicitly enables interactive writes for '+k,accepted(z)&&z.data.app.permissions.interactiveWrite===true);
   known[k]=z.data;
 }
 if(process.env.ZY_RICH_BROWSER==='1'){
   if(screenshotDir)await mkdir(screenshotDir,{recursive:true});
   const travel=await webkit('travel-map-and-itinerary',known.travel,`await wait(()=>document.body.dataset.ready==='true'); const dots=document.querySelectorAll('#route circle').length; document.querySelector('[data-page=itinerary]').click();document.querySelector('#mark').click();await wait(()=>document.body.dataset.last==='ok'); const visited=document.querySelector('#visit-count').textContent;document.body.dataset.last='';document.querySelector('[data-page=budget]').click();document.querySelector('#add-cost').click();await wait(()=>document.body.dataset.last==='ok');const total=document.querySelector('#total').textContent;document.querySelector('[data-page=map]').click();return {dots,visited,total,mapVisible:!document.querySelector('#map').hidden};`);
   check('actual WebKit dynamic SVG map, navigation, checklist and budget write',travel.dom.result.dots===2&&travel.dom.result.visited==='1 visited'&&travel.dom.result.total==='170'&&travel.dom.result.mapVisible&&travel.mutationStatuses?.every(x=>x===200));
   known.travel=(await readApp(known.travel.space.id,other)).data;
   check('browser edits committed through real native HTTP, second owner sees them',known.travel.app.records.stops[0].values.visited===true&&known.travel.app.records.costs.length===3);
   const dev=await webkit('developer-filter-and-canvas',known.dev,`await wait(()=>document.body.dataset.ready==='true');const f=document.querySelector('#filter');f.value='open';f.dispatchEvent(new Event('change'));const open=document.querySelectorAll('#tickets article').length;document.querySelector('#complete').click();await wait(()=>document.body.dataset.last==='ok');const left=document.querySelectorAll('#tickets article').length;f.value='all';f.dispatchEvent(new Event('change'));const pixel=Array.from(document.querySelector('#chart').getContext('2d').getImageData(115,65,1,1).data);return {open,left,done:Number(document.querySelector('#done-count').textContent),pixel};`,{width:430,height:844});
   check('actual WebKit independent developer filter/canvas + update',dev.dom.result.open===1&&dev.dom.result.left===0&&dev.dom.result.done===2&&dev.dom.result.pixel[3]>0);
   known.dev=(await readApp(known.dev.space.id,other)).data;
   const life=await webkit('life-progress-and-records',known.life,`await wait(()=>document.body.dataset.ready==='true');document.querySelector('#drink').click();await wait(()=>document.body.dataset.last==='ok');let cups=document.querySelector('#cups').textContent;document.body.dataset.last='';document.querySelector('#entry').click();await wait(()=>document.body.dataset.last==='ok');return {cups,entries:document.querySelectorAll('#journal p').length};`,{width:320,height:744});
   check('actual WebKit distinct lifestyle progress, slider and nested JSON records',life.dom.result.cups==='4 / 8'&&life.dom.result.entries===2);
   known.life=(await readApp(known.life.space.id,other)).data;
   check('browser generated nested record is actually on Host',known.life.app.records.journal.some(r=>r.values.details?.pages===12));
 }else{
   evidence.browserSkipped='ZY_RICH_BROWSER unset; no WebKit execution claimed';
   // Native-only path still proves owner mutation independent of browser.
   const out=await updateApp(known.travel,changeApp('mutate',known.travel,{interactive:true,operations:[{op:'update',collectionId:'stops',recordId:'stop-a',values:{visited:true}},{op:'insert',collectionId:'costs',values:{name:'Coffee',amount:15,category:'Food'}}]}));
   check('native interactive owner write accepted on real Host',accepted(out));known.travel=out.data;
 }
 let run=await ask(sid,'RICH_QA_PUBLISH 请改版同一空间 '+known.travel.space.id+'，增加第四个备注页面和备注字段，保留已经记录的行程和预算。');
 check('actual canonical Chat reads source and publishes new code/schema for same app',actualSuccess(run)&&resultRecord(run).some(r=>r.ok&&r.app?.sourceHash===sha(travelV2().source)),resultRecord(run).map(r=>r.code??'ok'));
 const previous=known.travel;
 known.travel=(await readApp(previous.space.id,other)).data;
 check('new app code version, same Space ID, old data preserved',known.travel.space.id===previous.space.id&&known.travel.app.appRevision===previous.app.appRevision+1&&known.travel.app.records.stops[0].values.visited===true&&known.travel.app.records.costs.length===3&&known.travel.app.records.stops[0].values.note==='');
 let oldRequest=changeApp('mutate',previous,{interactive:true,operations:[{op:'update',collectionId:'stops',recordId:'stop-a',values:{visited:false}}]});
 check('old renderer app and data revision explicitly refused',(await updateApp(previous,oldRequest,other)).status===409);
 run=await ask(sid,'RICH_QA_MUTATE 请更新空间 '+known.travel.space.id+' 的第二条行程备注：Pack jacket。');
 check('actual natural Chat typed app mutation succeeds after manual UI write',actualSuccess(run),resultRecord(run).map(r=>r.code??'ok'));
 known.travel=(await readApp(previous.space.id,other)).data;
 check('actual Host sees both manual and natural updates',known.travel.app.records.stops[1].values.note==='Pack jacket'&&known.travel.app.records.stops[0].values.visited===true);
 if(process.env.ZY_RICH_BROWSER==='1'){
  const revised=await webkit('travel-revised-notes-page',known.travel,`await wait(()=>document.body.dataset.ready==='true');document.querySelector('[data-page=notes]').click();return {visible:!document.querySelector('#notes').hidden,note:document.querySelector('#notes-text').textContent,pages:document.querySelectorAll('[data-page]').length,linkedGoal:document.querySelector('#linked-goals').textContent};`);
  check('same dynamically revised app opens actual fourth WebKit page retaining data',revised.dom.result.visible&&revised.dom.result.pages===4&&revised.dom.result.note.includes('Pack jacket')&&revised.dom.result.linkedGoal.includes('合成出行目标已更新'));
 }
 const versionBefore=known.travel.app.appRevision;
 const rolled=await updateApp(known.travel,changeApp('rollback',known.travel,{versionRevision:1}));
 check('owner rollback new monotonic app revision, old code hash and newer actual records preserved',accepted(rolled)&&rolled.data.app.appRevision>versionBefore&&rolled.data.app.sourceHash===sha(apps.travel.source)&&rolled.data.app.records.stops[0].values.visited&&rolled.data.app.records.costs.length===3);
 known.travel=rolled.data;
 const readd=await updateApp(known.travel,changeApp('publish',known.travel,travelV2()));
 check('republishing later schema recovers hidden newer note without losing data',accepted(readd)&&readd.data.app.records.stops[1].values.note==='Pack jacket');known.travel=readd.data;
 const migrationSchema=structuredClone(known.travel.app.schema);
 migrationSchema.collections[0].fields.push({id:'dayLabel',label:'Day label',type:'string',required:true});
 const migrated=await updateApp(known.travel,changeApp('publish',known.travel,{source:known.travel.app.source+'<!-- safe schema migration -->',schema:migrationSchema,
   migrations:[{op:'copyField',collectionId:'stops',from:'day',to:'dayLabel',convert:'string'}]}));
 check('actual owner schema copy migration preserves original typed field and creates new typed field',accepted(migrated)&&migrated.data.app.records.stops[0].values.day===1&&migrated.data.app.records.stops[0].values.dayLabel==='1');known.travel=migrated.data;
 const exported=await http(spacePath+'/'+known.travel.space.id+'/export',{cookie:other});
 check('explicit owner export includes canonical hidden data + old app code versions, no journal/grants',exported.status===200&&exported.data?.backup?.format==='zy-rich-app-backup/1'&&exported.data.backup.canonicalRecords.stops[1].values.note==='Pack jacket'&&exported.data.backup.codeVersions.some(v=>v.sourceHash===sha(apps.travel.source))&&!JSON.stringify(exported.data.backup).includes('spaceWorkGrants'));
 const exact=changeApp('mutate',known.travel,{operations:[{op:'insert',collectionId:'souvenirs',recordId:'postcard',values:{name:'Card',price:8}}]});
 const first=await updateApp(known.travel,exact),replay=await updateApp(known.travel,exact,other);
 check('same actual rich request replay not duplicate insert',accepted(first)&&accepted(replay)&&replay.data.deduplicated===true&&first.data.app.dataRevision===replay.data.app.dataRevision&&replay.data.app.records.souvenirs.length===1);
 known.travel=first.data;
 const bad=await updateApp(known.travel,changeApp('mutate',known.travel,{operations:[{op:'update',collectionId:'stops',recordId:'stop-a',values:{visited:false}},{op:'insert',collectionId:'foreign',values:{x:'no'}}]}));
 check('malformed mixed operation atomically fails without changing earlier record',denied(bad)&&(await readApp(known.travel.space.id)).data.app.records.stops[0].values.visited===true);
 if(process.env.ZY_RICH_BROWSER==='1'){
   const revoke=await updateApp(known.life,changeApp('configure',known.life,{permissions:{interactiveWrite:false}}));known.life=revoke.data;
   const blocked=await webkit('revoked-write',known.life,`await wait(()=>document.body.dataset.ready==='true');document.querySelector('#drink').click();await wait(()=>document.body.dataset.last==='error');return {error:document.body.dataset.error,cups:document.querySelector('#cups').textContent};`,{screenshot:false});
   check('actual WebKit revoked writer cannot mutate private data',blocked.dom.result.cups==='4 / 8'&&blocked.mutationStatuses?.includes(403)&&(await readApp(known.life.space.id)).data.app.records.water[0].values.cups===4);
   const failedSource='<html><body><h1>Broken synthetic runtime</h1><script>throw new Error("SYNTHETIC_RUNTIME_ERROR")</script></body></html>';
   const badRuntime=await updateApp(known.life,changeApp('publish',known.life,{source:failedSource,schema:known.life.app.schema}));
   const broken=await webkit('runtime-error-observation',badRuntime.data,`await wait(()=>!!document.querySelector('h1'));return {title:document.querySelector('h1').textContent};`,{screenshot:false});
   const failureRead=(await readApp(known.life.space.id)).data;
   check('actual WebKit script failure observed through owner-client runtime status, no fake execution success',broken.rendererError===true&&failureRead.app.runtimeStatus?.state==='failed'&&failureRead.app.dataRevision===known.life.app.dataRevision&&failureRead.app.records.water[0].values.cups===4);
   const restoredRuntime=await updateApp(failureRead,changeApp('rollback',failureRead,{versionRevision:known.life.app.appRevision}));
   check('owner recovers good code after actual renderer failure, preserves data',accepted(restoredRuntime)&&restoredRuntime.data.app.sourceHash===sha(apps.life.source)&&restoredRuntime.data.app.records.water[0].values.cups===4);
   known.life=restoredRuntime.data;
   const malicious=await http(spacePath+'/apps',{method:'POST',body:request('create',{title:'Adversarial synthetic app',source:malwareSource.replaceAll('PROBE_PORT',String(mockPort)),schema:{collections:[]}})});
   check('owner can store source without executing it on native host',accepted(malicious)&&malicious.data.app.runtimeStatus==null);
   const maliciousAllowed=await updateApp(malicious.data,changeApp('configure',malicious.data,{permissions:{interactiveWrite:true}}));
   const attack=await webkit('adversarial',maliciousAllowed.data,`await wait(()=>!!document.querySelector('#attack'));document.querySelector('#attack').click();await wait(()=>document.body.dataset.attackDone==='true');return JSON.parse(document.querySelector('#results').textContent);`,{screenshot:false});
   check('actual WebKit opaque realm/top/cookie/RTC/worker/cross-collection attack blocked and no HTTP requests reached receiver',attack.dom.result.top==='blocked'&&attack.dom.result.rtc==='blocked'&&attack.dom.result.worker==='blocked'&&attack.dom.result.foreign==='blocked'&&(evidence.loopbackEgressProbeRequests??0)===0,attack.dom.result);
 }
 // Same actual, owner-authorized separate native Work uses rich data, not V1
 // fixed blocks. No synthetic task id or artificial grant.
 let conf=await mutate(change('configure',known.travel.space,{permissions:{chatEdit:true,workEdit:true,refreshEnabled:false}}));
 known.travel=(await readApp(conf.data.space.id)).data;
 run=await ask(sid,'RICH_QA_DISPATCH 请派给独立 Work 工作任务：RICH_QA_WORK_OBJECTIVE 更新空间合成旅行记录并写入本地核验说明文件。针对空间 '+known.travel.space.id+' 的行程记录，在当前工作区生成 rich-space-work-proof.txt 并读取确认。任务受理后我明确授权空间写入。');
 check('actual native delegated Work dispatched by canonical Chat',run.toolCalls.some(e=>e.data?.name==='zy_read'));
 const workRows=await waitFor(async()=>{const z=await http('/dsh-go/v1/muse/tasks?chatSessionId='+encodeURIComponent(sid));const row=z.data?.tasks?.find(t=>t.work?.sessionId);return row&&workHeld?row:null;},'actual rich Work held',25000);
 nativeWorkTask=workRows.taskId;
 run=await ask(sid,'RICH_QA_LIST 请同时列出空间，不必等待独立 Work。');
 check('main Chat independent while actual Work held',actualSuccess(run)&&workHeld&&workStep===0&&workRows.work.sessionId!==sid);
 run=await ask(sid,'RICH_QA_GRANT 请允许 Work 任务 '+nativeWorkTask+' 更新空间 '+known.travel.space.id+'，仅限该行程记录。');
 check('actual owner grant tied to same rich Space',actualSuccess(run)&&resultRecord(run).some(r=>r.grantId&&r.taskId===nativeWorkTask),resultRecord(run).map(r=>r.code??'ok'));
 known.travel=(await readApp(known.travel.space.id)).data;
 const grantedRevision=known.travel.space.revision;
 workRelease();
 const workerFinished=await rpc('session/wait',{request:{sessionId:workRows.work.sessionId,timeoutMs:20000}});
 check('actual native Work turn ends',workerFinished.reason==='idle');
 const we=await events(workRows.work.sessionId);
 const wr=we.filter(e=>e.type==='tool/result').map(x=>parseToolResult(textOf(x.data?.message?.content??x.data?.content??x.data))).filter(Boolean);
 known.travel=(await readApp(known.travel.space.id,other)).data;
 check('actual Work only authorized rich app, single data mutation, foreign refusal',known.travel.space.revision===grantedRevision+1&&!known.travel.app.records.stops[0].values.visited&&known.travel.space.activeWorkGrants===0&&wr.some(r=>r.code==='space-scope-mismatch')&&wr.some(r=>r.ok&&r.app),wr.map(r=>r.code??'ok'));
 check('private scoped Work actual local artifact write/read',(await readFile(proofFile,'utf8'))===proofText&&we.some(e=>e.type==='tool/call'&&e.data?.name==='write')&&we.some(e=>e.type==='tool/call'&&e.data?.name==='read'));
 const delivered=await waitFor(async()=>{const x=(await http('/dsh-go/v1/muse/tasks/'+nativeWorkTask)).data?.task;return x?.control?.reviewState==='delivered'?x:null;},'original Chat actual Work completion receipt',30000);
 check('same original canonical Chat gets actual rich Work receipt',delivered.chat?.sessionId===sid&&delivered.control?.reviewState==='delivered');
 await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 // Separately and explicitly authorize one native Work to publish a new rich
 // code version. Ordinary data grants cannot acquire code-publish scope.
 let devConf=await mutate(change('configure',known.dev.space,{permissions:{workEdit:true}}));
 known.dev=(await readApp(devConf.data.space.id)).data;
 const codeSwitch=await updateApp(known.dev,changeApp('configure',known.dev,{permissions:{workPublish:true}}));
 check('owner explicitly selects separate Work code publication permission',accepted(codeSwitch)&&codeSwitch.data.app.permissions.workPublish);
 known.dev=codeSwitch.data;
 const priorWorkTask=nativeWorkTask;
 workHeld=false;workStep=0;workGate=new Promise(r=>{workRelease=r});
 run=await ask(sid,'RICH_QA_DISPATCH_CODE 请安排独立Work任务：RICH_QA_WORK_CODE_OBJECTIVE 修改空间合成开发调度板小应用代码并增加冲刺总览页面。指定空间 '+known.dev.space.id+'，保留原数据，受理后我会明确授权代码发布。');
 check('actual independent native Work for a rich code revision dispatched',run.toolCalls.some(e=>e.data?.name==='zy_read'));
 const codeWork=await waitFor(async()=>{const z=await http('/dsh-go/v1/muse/tasks?chatSessionId='+encodeURIComponent(sid));return workHeld?z.data?.tasks?.find(t=>t.taskId!==priorWorkTask&&t.work?.sessionId):null;},'actual code Work held',25000);
 nativeWorkTask=codeWork.taskId;
 run=await ask(sid,'RICH_QA_GRANT_CODE 请允许 Work 任务 '+nativeWorkTask+' 修改并发布空间 '+known.dev.space.id+' 的小应用代码，只限这一次。');
 check('actual distinct code publication grant from owner Chat',actualSuccess(run)&&resultRecord(run).some(r=>r.grantId&&r.taskId===nativeWorkTask),resultRecord(run).map(r=>r.code??'ok'));
 known.dev=(await readApp(known.dev.space.id)).data;
 const priorDev=known.dev;
 workRelease();
 const doneCode=await rpc('session/wait',{request:{sessionId:codeWork.work.sessionId,timeoutMs:20000}});
 check('actual code Work ended',doneCode.reason==='idle');
 known.dev=(await readApp(priorDev.space.id,other)).data;
 check('actual authorized Work publishes one new rich source revision on same space, previous business data kept',known.dev.app.appRevision===priorDev.app.appRevision+1&&known.dev.app.sourceHash===sha(devV2().source)&&known.dev.app.dataRevision===priorDev.app.dataRevision&&JSON.stringify(known.dev.app.records)===JSON.stringify(priorDev.app.records)&&known.dev.space.activeWorkGrants===0);
 const codeDelivered=await waitFor(async()=>{const x=(await http('/dsh-go/v1/muse/tasks/'+nativeWorkTask)).data?.task;return x?.control?.reviewState==='delivered'?x:null;},'actual code Work completion receipt',30000);
 check('actual code Work result returns to canonical original Chat',codeDelivered.chat?.sessionId===sid);
 if(process.env.ZY_RICH_BROWSER==='1'){
   const newDev=await webkit('developer-work-published-summary',known.dev,`await wait(()=>document.body.dataset.ready==='true');document.querySelector('#show-summary').click();return {visible:!document.querySelector('#summary-pane').hidden,value:document.querySelector('#summary-value').textContent,done:Number(document.querySelector('#done-count').textContent)};`);
   check('actual new Work-authored custom app runs new summary interaction and keeps edited task data',newDev.dom.result.visible&&newDev.dom.result.value==='4 sprint tasks'&&newDev.dom.result.done===2);
 }
 await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 run=await ask(sid,'RICH_QA_SCHEDULE_CREATE 请安排一个约18秒后的原生日程，届时更新空间 '+known.travel.space.id+' 中第二个行程状态为完成。',{scheduleConsent:true});
 const scheduled=(await rpc('schedule/catalog')).find(t=>t.title==='Synthetic rich refresh SUCCESS');
 check('real owner-authorized native schedule persisted',!!scheduled?.id&&scheduled.target?.sessionId===sid);
 scheduleId=scheduled.id;
 conf=await mutate(change('configure',known.travel.space,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId}}));
 check('actual owner binds native schedule to rich Space',accepted(conf)&&conf.data.space.refresh.scheduleId===scheduleId);
 known.travel=(await readApp(known.travel.space.id)).data;
 const beforeDue=known.travel.space.revision;
 socket?.terminate();socket=null;
 await sleep(Math.max(0,Date.parse(scheduled.scheduledAt)-Date.now()+2500));
 const changed=await waitFor(async()=>{const z=await readApp(known.travel.space.id);return z.data?.space?.refresh?.lastResult==='committed'?z.data:null;},'native scheduled rich refresh',30000);
 check('closed client WS, actual native schedule changes selected rich record',changed.space.revision===beforeDue+1&&changed.app.records.stops[1].values.visited===true&&changed.space.refresh.lastRunAt!=null);
 known.travel=changed;await openEvents();
 // A native occurrence with a real invalid operation is a failed refresh, not
 // a successful update. Another native delivery after owner revocation is refused.
 dueStep=0;
 await ask(sid,'RICH_QA_FAIL_SCHEDULE 请设置约16秒后原生日程，尝试更新空间 '+known.travel.space.id+' 的行程记录。',{scheduleConsent:true});
 const failScheduled=(await rpc('schedule/catalog')).find(t=>t.title==='Synthetic rich refresh FAIL');
 check('real failure-case schedule persisted',!!failScheduled?.id);
 conf=await mutate(change('configure',known.travel.space,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId:failScheduled.id}}));
 known.travel=(await readApp(conf.data.space.id)).data;
 const beforeFail=known.travel;
 socket?.terminate();socket=null;
 await sleep(Math.max(0,Date.parse(failScheduled.scheduledAt)-Date.now()+2000));
 const failed=await waitFor(async()=>{const z=await readApp(beforeFail.space.id);return z.data?.space?.refresh?.lastResult==='failed'?z.data:null;},'actual native typed refresh failure',30000);
 check('real native failed rich schedule records error and preserves app data/version',failed.space.refresh.lastError==='zy/space-not-found'&&failed.app.dataRevision===beforeFail.app.dataRevision&&JSON.stringify(failed.app.records)===JSON.stringify(beforeFail.app.records));
 known.travel=failed;await openEvents();
 dueStep=0;
 await ask(sid,'RICH_QA_REVOKE_SCHEDULE 请设置约16秒后的原生日程，更新空间 '+known.travel.space.id+' 的行程记录。',{scheduleConsent:true});
 const revokeScheduled=(await rpc('schedule/catalog')).find(t=>t.title==='Synthetic rich refresh REVOKED');
 check('actual native revocation-case schedule persisted',!!revokeScheduled?.id);
 conf=await mutate(change('configure',known.travel.space,{permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId:revokeScheduled.id}}));
 known.travel=(await readApp(conf.data.space.id)).data;
 const off=await mutate(change('configure',known.travel.space,{permissions:{refreshEnabled:false}}));
 known.travel=(await readApp(off.data.space.id)).data;
 const beforeRevoke=known.travel;
 socket?.terminate();socket=null;
 await sleep(Math.max(0,Date.parse(revokeScheduled.scheduledAt)-Date.now()+2000));
 const refused=await waitFor(async()=>{
  const ev=await events(sid);
  const delivery=ev.find(e=>e.type==='user/message'&&e.data?.source?.kind==='schedule'&&JSON.stringify(e.data).includes('RICH_QA_DUE_REVOKED'));
  if(!delivery)return null;
  return ev.filter(e=>(e.seq??0)>(delivery.seq??0)&&e.type==='tool/result').map(e=>parseToolResult(textOf(e.data?.message?.content??e.data?.content??e.data))).find(x=>x?.ok===false);
 },'actual native revoked schedule refuses rich write',30000);
 const afterRevoke=(await readApp(beforeRevoke.space.id,other)).data;
 check('real revoked native schedule delivered but rich app data/version unchanged',!!refused&&afterRevoke.space.revision===beforeRevoke.space.revision&&JSON.stringify(afterRevoke.app.records)===JSON.stringify(beforeRevoke.app.records));
 known.travel=afterRevoke;
 const expect=known.travel;
 await stop();await boot();await openEvents();
 const persisted=(await readApp(expect.space.id,other)).data;
 check('actual Host restart with fresh client preserves same code/hash/private records',persisted.space.id===expect.space.id&&persisted.app.sourceHash===expect.app.sourceHash&&JSON.stringify(persisted.app.records)===JSON.stringify(expect.app.records));
 if(process.env.ZY_RICH_BROWSER==='1'){
   const reopened=await webkit('reopened-after-real-host-restart',persisted,`await wait(()=>document.body.dataset.ready==='true');document.querySelector('[data-page=notes]').click();return {note:document.querySelector('#notes-text').textContent,pages:document.querySelectorAll('[data-page]').length};`);
   check('fresh real WebKit renderer after Host restart opens same published app',reopened.dom.result.pages===4&&reopened.dom.result.note.includes('Pack jacket'));
 }
 const oldId=expect.space.id;await stop();await boot({newHost:true});await openEvents();
 check('fully independent actual Host cannot read previous rich app',(await readApp(oldId)).status===404);
 evidence.success=true;exitCode=0;
 }
}catch(error){evidence.error=String(error?.message??error);console.error('QA failure:',evidence.error);exitCode=1;}
finally{
 try{workRelease();await stop();}catch{}
 await new Promise(r=>fixture.close(r));
 evidence.finishedAt=new Date().toISOString();evidence.bootCount=bootCount;evidence.passed=evidence.checks.filter(x=>x.ok).length;evidence.failed=evidence.checks.filter(x=>!x.ok).length;
 if(process.env.ZY_RICH_EVIDENCE)await writeFile(resolve(process.env.ZY_RICH_EVIDENCE),JSON.stringify(evidence,null,2),{mode:0o600});
 console.log('RESULT',JSON.stringify({passed:evidence.passed,failed:evidence.failed,bootCount,modelRequests:evidence.modelRequests,externalModelRequests:evidence.externalModelRequests,webViews:evidence.webViews?.length??0,success:evidence.success??false,error:evidence.error??null}));
 await rm(root,{recursive:true,force:true});
 process.exitCode=exitCode;
}
