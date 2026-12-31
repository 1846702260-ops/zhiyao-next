// Actual isolated rc.4 native Chat schedule tools, consent, wall-clock delivery and restart.
// DSH_PREFIX=/path/to/isolated-rc4-prefix node runtime/tests/chat-native-schedule/run.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../../..');
const bridge=resolve(process.env.ZY_BRIDGE_DIR??join(repo,'runtime/bridge/dsh-go-bridge'));
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const {default:WebSocket}=await import(pathToFileURL(join(prefix,'node_modules/ws/wrapper.mjs')));
const root=await mkdtemp(join(tmpdir(),'zy-native-chat-schedule-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const complexOnly=process.env.ZY_SCHEDULE_COMPLEX_ONLY==='1';
const alphaFile=join(cwd,'alpha.txt');
await writeFile(alphaFile,'SYNTHETIC_SCHEDULE_WORK_ALPHA_42\n');
const evidence={checks:[],startedAt:new Date().toISOString(),synthetic:true,realClock:true};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error(name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const patchText=await readFile(join(bridge,'cordis.patch.yml'),'utf8');
let shared=patchText.split('    # --- shared rows ---\n')[1];
shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridge,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridge,'lib/companion/live-persona.js'));
const {controlOverlay}=await import(pathToFileURL(join(bridge,'lib/companion/control-overlay.js')));
shared=controlOverlay(shared,bridge);
if(complexOnly)shared+='\n    - id: schedule-test-budget\n      name: '+join(here,'../muse-tasks/budget.mjs')+'\n';
const patch=join(root,'overlay.yml');
await writeFile(patch,'- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridge,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
const rruleAfter=seconds=>'DTSTART:'+new Date(Date.now()+seconds*1000).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')+'\nRRULE:FREQ=DAILY;COUNT=1';
let scheduleId=null, taskMode='', dueResults=[];
function decide(body){
 const system=textOf(body.system), messages=body.messages??[], last=messages.at(-1);
 const user=textOf([...messages].reverse().find(x=>x.role==='user')?.content);
 const results=Array.isArray(last?.content)?last.content.filter(x=>x.type==='tool_result'):[];
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(system))return {text:'Synthetic schedule'};
 if(results.length){
   const out=textOf(results.at(-1).content);
   if(out.includes('SYNTHETIC_SCHEDULE_WORK_ALPHA_42'))
     return {text:'SYNTHETIC_SCHEDULE_WORK_ALPHA_42'};
   if(taskMode==='due'){
      dueResults.push(out.includes('unauthorized')?'unauthorized':out.trim()==='5'?'5':'other');
      return {text:out.trim()==='5'?'SYNTHETIC_DUE_RESULT_5':'SYNTHETIC_DUE_NOT_AUTHORIZED'};
   }
   return {text:'SYNTHETIC_MANAGEMENT_RESULT'};
 }
 if(user.includes('请复核原对话中')||user.includes('以下执行资料'))
   return {text:user.includes('SYNTHETIC_SCHEDULE_WORK_ALPHA_42')?'SYNTHETIC_SCHEDULE_WORK_ALPHA_42':'SYNTHETIC_WORK_RESULT_NOT_CONFIRMED'};
 if(user.includes('本次唯一执行目标：读取工作区 alpha.txt'))
   return {name:'read',input:{file_path:alphaFile}};
 if(user.includes('[SCHEDULE REMINDER]')||user.includes('[SCHEDULE REMINDER BATCH]')){
    if(user.includes('FIXTURE_DUE_WORK')){
      taskMode='work';
      return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective:'读取工作区 alpha.txt，回报内容',criteria:'输出文件内容'}};
    }
    taskMode='due';
    return {name:'zy_read',input:{action:'calculate',a:2,b:3,op:'+'}};
 }
 const createMatch=user.match(/FIXTURE_CREATE_(LIVE|RESTART|DELETE|REJECT|WORK)/u);
 if(createMatch){taskMode='management';const mode=createMatch[1];return {name:'schedule_create',input:{title:'Synthetic '+mode,prompt:mode==='WORK'?'FIXTURE_DUE_WORK 请读取工作区 alpha.txt，回报内容。不要修改文件。':'FIXTURE_DUE 计算 2+3 并告诉我结果',rrule:rruleAfter(mode==='LIVE'||mode==='WORK'?16:mode==='RESTART'?20:120),target:'this_session'}};}
 if(user.includes('FIXTURE_LIST')){taskMode='management';return {name:'schedule_list',input:{}};}
 if(user.includes('FIXTURE_VIEW')){taskMode='management';return {name:'schedule_view',input:{id:scheduleId}};}
 if(user.includes('FIXTURE_PAUSE')){taskMode='management';return {name:'schedule_edit',input:{id:scheduleId,action:'update',active:false}};}
 if(user.includes('FIXTURE_RESUME')){taskMode='management';return {name:'schedule_edit',input:{id:scheduleId,action:'update',active:true,rrule:rruleAfter(120)}};}
 if(user.includes('FIXTURE_DELETE')){taskMode='management';return {name:'schedule_edit',input:{id:scheduleId,action:'delete'}};}
 return {text:'SYNTHETIC_NO_ACTION'};
}
let requestCount=0;
const mock=createServer(async(req,res)=>{
 if(req.url==='/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'schedule-synthetic',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));requestCount++;
 const plan=decide(body);
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
 const emit=(event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify({type:event,...data})+'\n\n');
 emit('message_start',{message:{id:'mock_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:8,output_tokens:1}}});
 if(plan.name){emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:plan.name,input:{}}});emit('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(plan.input)}});}
 else{emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text:plan.text}});}
 emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:plan.name?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:4}});emit('message_stop',{});res.end();
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
const mockPort=mock.address().port;
let child,socket,hostUrl,cookie,ready,frames=[];
async function boot(){
 const env={HOME:home,DSH_HOME:dshHome,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'synthetic-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+mockPort,...(complexOnly?{MUSE_DISPATCH_TEST:'1'}:{})};
 child=spawn(process.execPath,[join(prefix,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],{env,cwd:root,stdio:['ignore','pipe','pipe']});
 let log='';
 const capture=c=>{log+=String(c);hostUrl=log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1];};
 hostUrl=null;child.stdout.on('data',capture);child.stderr.on('data',capture);
 await waitFor(()=>{if(child.exitCode!==null)throw Error('isolated host exited '+child.exitCode);return hostUrl;},'host',90000);
 const response=await fetch(hostUrl,{redirect:'manual'});cookie=response.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');assert.ok(cookie);
}
async function stop(){
 socket?.terminate();socket=null;
 if(child&&child.exitCode===null){child.kill('SIGTERM');await waitFor(()=>child.exitCode!==null||child.signalCode!==null,'stop',10000).catch(()=>child.kill('SIGKILL'));}
}
async function rpc(method,args={}){
 const origin=new URL(hostUrl).origin;
 const response=await fetch(origin+'/api/'+method,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{args}})});
 assert.equal(response.status,200);
 const body=await response.json();assert.equal(body.result.ok,true,JSON.stringify(body.result.error));return body.result.value;
}
async function openEvents(){
 socket?.terminate();frames=[];const origin=new URL(hostUrl).origin;
 socket=new WebSocket(origin.replace('http:','ws:')+'/api/remote.mux',{headers:{cookie,origin}});
 socket.on('message',data=>{const f=JSON.parse(String(data));if(f.type==='item'&&f.streamId==='events')frames.push(f.value);});
 await new Promise((res,rej)=>{socket.once('open',res);socket.once('error',rej);});
 socket.send(JSON.stringify({type:'open',streamId:'events',endpoint:'$events',payload:{args:{}}}));
 ready=await waitFor(()=>frames.find(f=>f.type==='ready'),'socket ready');
}
let sid;
const catalog=()=>rpc('schedule/catalog');
const events=async()=>(await rpc('session/events',{request:{address:{kind:'session',sessionId:sid},maxMessages:600}})).records.map(x=>x.event);
async function ask(marker,decision){
 const before=(await events()).length;
 frames=[];
 const req=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:marker}]}});
 assert.equal(req.accepted,true);
 if(decision){
  const q=await waitFor(()=>frames.find(f=>f.type==='waterfall'&&f.event==='user-questions/request'),'native schedule consent');
  check('native schedule consent '+marker,q.agentId===sid&&q.request.purpose==='schedule-authorization');
  await rpc('$events/result',{clientId:ready.clientId,eventId:q.eventId,outcome:{kind:'result',value:{answers:[{id:q.request.questions[0].id,selected:[decision==='allow'?'授权 / Authorize':'拒绝 / Reject']}]}}});
 }
 const finished=await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 assert.equal(finished.reason,'idle');
 return (await events()).slice(before);
}
const hasTool=(ev,name)=>ev.some(e=>e.type==='tool/call'&&e.data?.name===name);
const resultText=ev=>JSON.stringify(ev.filter(e=>e.type==='tool/result'));
function dueEvents(ev){return ev.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='schedule'&&/\[SCHEDULE REMINDER(?: BATCH)?\]/u.test(JSON.stringify(e)));}
async function checkDue(mode,before,expectedDue){
 // No UI socket and no RPC while waiting for wall-clock due.
 const waitMs=Math.max(0,expectedDue-Date.now()+3000);await sleep(waitMs);
 const ev=await waitFor(async()=>{const e=await events();return dueEvents(e).length>before&&e.filter(x=>x.type==='turn/end').length>0?e:null;},'due '+mode,30000);
 const ds=dueEvents(ev);
 await rpc('session/wait',{request:{sessionId:sid,timeoutMs:15000}});
 const after=await events();
 const seq=ds.at(-1).seq;
 const segment=after.filter(e=>e.seq>=seq);
 const nativeResults=segment.filter(e=>e.type==='tool/result').map(e=>textOf(e.data?.message?.content??e.data?.content));
 const report=JSON.stringify(segment.filter(e=>e.type==='assistant/message'));
 const rows=await catalog();
 const item=rows.find(r=>r.id===scheduleId);
 check(mode+' wall-clock due in original native Chat',ds.length===before+1&&!!item?.lastDelivery&&item.lastDelivery.targetSessionId===sid,{status:item?.status,count:ds.length,lateMs:Date.parse(item?.lastDelivery?.deliveredAt??'')-expectedDue});
 check(mode+' actual compatibility tool tried',hasTool(segment,'zy_read'));
 const authorized=nativeResults.some(t=>t.trim()==='5');
 evidence[mode]={nativeScheduleDelivery:true,compatibilityToolAuthorized:authorized,truthfulRefusal:report.includes('SYNTHETIC_DUE_NOT_AUTHORIZED'),dueResult:dueResults.at(-1),naturalReport:report.includes('SYNTHETIC_DUE_RESULT_5'),nativeReceipt:!!item?.lastDelivery,nativeMessageBound:item?.lastDelivery?.messageId===ds.at(-1).data?.id};
 check(mode+' receipt matches exact native scheduled message',evidence[mode].nativeMessageBound);
}
try{
 await boot();await openEvents();
 sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 if(complexOnly){
   await ask('FIXTURE_CREATE_WORK 请十几秒后读取工作区 alpha.txt，把内容发回本对话，不要修改文件','allow');
   const schedule=(await catalog()).find(r=>r.title==='Synthetic WORK');
   check('complex schedule persisted to original Chat',schedule?.target?.sessionId===sid);
   socket.terminate();socket=null;
   await sleep(Math.max(0,Date.parse(schedule.scheduledAt)-Date.now()+2000));
   const readIndex=async()=>{try{return JSON.parse(await readFile(join(dshHome,'dsh-go/muse-tasks.json'),'utf8')).tasks;}catch{return [];}};
   const rows=await waitFor(async()=>{const r=await readIndex();return r.length===1&&r[0].review==='delivered'?r:null;},'complex native Work and original Chat delivery',30000);
   const row=rows[0], original=await events(), reminder=dueEvents(original)[0], current=(await catalog()).find(r=>r.id===schedule.id);
   check('complex Work is bound to exact native schedule occurrence and original Chat',row.chat.sessionId===sid&&row.standardWork===true&&
     row.scheduleDelivery?.scheduleId===schedule.id&&row.scheduleDelivery?.occurrenceAt===schedule.scheduledAt&&
     row.scheduleDelivery?.messageId===reminder?.data?.id&&current?.lastDelivery?.messageId===reminder?.data?.id);
   check('complex Work goal contains scoped scheduled prompt and no extra action',row.goal.includes('本次唯一执行目标：读取工作区 alpha.txt，回报内容')&&row.goal.includes('不要修改文件'));
   const nativeWork=(await rpc('session/events',{request:{address:{kind:'session',sessionId:row.work.sessionId},maxMessages:600}})).records.map(r=>r.event);
   check('actual independent native Work reads synthetic file exactly once',row.work.sessionId!==sid&&
     nativeWork.filter(e=>e.type==='tool/call'&&e.data?.name==='read').length===1&&resultText(nativeWork).includes('SYNTHETIC_SCHEDULE_WORK_ALPHA_42')&&
     JSON.stringify(nativeWork.filter(e=>e.type==='assistant/message')).includes('SYNTHETIC_SCHEDULE_WORK_ALPHA_42')&&
     nativeWork.some(e=>e.type==='turn/end'&&e.data?.reason?.kind==='completed'));
   const natural=original.find(e=>e.type==='assistant/message'&&e.data?.message?.id===row.deliveredMessageId);
   const fallback=original.find(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data?.taskId===row.taskId);
   check('complex original Chat natural or durable native result contains actual work data',
      JSON.stringify(natural??fallback??{}).includes('SYNTHETIC_SCHEDULE_WORK_ALPHA_42'));
   check('schedule remains one occurrence and one Work after state readback',dueEvents(await events()).length===1&&(await readIndex()).length===1);
   evidence.complex={mode:row.reviewMode,originalChatResult:true,workNativeResult:true,scheduleOccurrenceBound:true};
 } else {
 const rej=await ask('FIXTURE_CREATE_REJECT 请建立一个定时任务','reject');check('rejected creation never saved',hasTool(rej,'schedule_create')&&(await catalog()).length===0);
 const del=await ask('FIXTURE_CREATE_DELETE 请建立一个两分钟后的定时任务','allow');check('native Chat creates schedule with same-session target',hasTool(del,'schedule_create')&&(await catalog()).length===1&&(await catalog())[0].target.sessionId===sid);
 scheduleId=(await catalog())[0].id;
 const listed=await ask('FIXTURE_LIST 请查看全部定时任务');check('native Chat lists exact task',hasTool(listed,'schedule_list')&&resultText(listed).includes(scheduleId));
 const viewed=await ask('FIXTURE_VIEW 请查看指定定时任务');check('native Chat views exact task',hasTool(viewed,'schedule_view')&&resultText(viewed).includes(scheduleId));
 await ask('FIXTURE_PAUSE 暂停指定定时任务','allow');check('native Chat pauses task',(await catalog()).find(r=>r.id===scheduleId)?.status==='paused');
 await ask('FIXTURE_RESUME 恢复指定定时任务','allow');check('native Chat resumes task',(await catalog()).find(r=>r.id===scheduleId)?.status==='active');
 await ask('FIXTURE_DELETE 删除指定定时任务');check('native Chat deletes task',(await catalog()).length===0);
 await ask('FIXTURE_CREATE_LIVE 请十几秒后计算2+3并告诉我','allow');
 let current=(await catalog()).find(r=>r.title==='Synthetic LIVE');scheduleId=current.id;let expected=Date.parse(current.scheduledAt);
 socket.terminate();socket=null;
 await checkDue('appClosed',0,expected);
 await openEvents();
 await ask('FIXTURE_CREATE_RESTART 请二十秒后计算2+3并告诉我','allow');
 current=(await catalog()).find(r=>r.title==='Synthetic RESTART');scheduleId=current.id;expected=Date.parse(current.scheduledAt);
 await stop();await sleep(Math.max(0,expected-Date.now()+1500));
 await boot(); // no mobile UI/socket attached during actual restart + overdue delivery
 await checkDue('hostRestart',1,expected);
 check('no duplicate due messages after cold readback',dueEvents(await events()).length===2);
 for(const mode of ['appClosed','hostRestart']){
   const r=evidence[mode];
   check(mode+' native result and natural reply agree',r.compatibilityToolAuthorized?r.naturalReport:r.truthfulRefusal);
   if(process.env.ZY_EXPECT_SCHEDULE_AUTHORIZED==='1')check(mode+' scheduled work authorization preserved',r.compatibilityToolAuthorized&&r.naturalReport);
 }
 }
 evidence.success=true;
}catch(e){evidence.success=false;evidence.error=String(e.message).slice(0,250);console.error('FAIL',evidence.error);process.exitCode=1;}
finally{evidence.finishedAt=new Date().toISOString();evidence.syntheticModelRequestCount=requestCount;await stop().catch(()=>{});mock.closeAllConnections();await new Promise(r=>mock.close(r));const out=process.env.ZY_SCHEDULE_EVIDENCE;if(out)await writeFile(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));await rm(root,{recursive:true,force:true});}
