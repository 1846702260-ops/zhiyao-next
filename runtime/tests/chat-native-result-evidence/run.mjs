// Actual rc.4 ordinary native Work evidence: scoped native events and honest original Chat return.
// DSH_PREFIX=/path/to/isolated-rc4-prefix node runtime/tests/chat-native-result-evidence/run.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID,createHash } from 'node:crypto';
import { mkdir,mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here=dirname(fileURLToPath(import.meta.url));
const bridge=resolve(process.env.ZY_BRIDGE_DIR??join(here,'../../bridge/dsh-go-bridge'));
const plugin=resolve(process.env.ZY_BUDGET_PLUGIN??join(here,'../../plugins/zy-research-budget/index.mjs'));
const baseline=process.env.ZY_PROOF_BASELINE==='1';
const deliveryEdges=process.env.ZY_DELIVERY_EDGES==='1';
const deliveryBaseline=process.env.ZY_DELIVERY_BASELINE==='1';
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-ordinary-proof-native-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const alphaFile=join(cwd,'alpha.txt');await writeFile(alphaFile,'SYNTH_MANUAL_LATER\n');
const stateDir=join(root,'oldstate'),stateFile=join(stateDir,'state.json');await mkdir(stateDir,{recursive:true});
const oldCounts={searchesTotal:11,tasksTotal:17,reviewsTotal:23};await writeFile(stateFile,JSON.stringify({...oldCounts,updatedAt:new Date(Date.now()-86400000).toISOString()}));
const evidence={checks:[],startedAt:new Date().toISOString(),synthetic:true};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error(name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const patchText=await readFile(join(bridge,'cordis.patch.yml'),'utf8');
let shared=patchText.split('    # --- shared rows ---\n')[1];
shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridge,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridge,'lib/companion/live-persona.js'));
const {controlOverlay}=await import(pathToFileURL(join(bridge,'lib/companion/control-overlay.js')));
shared=controlOverlay(shared,bridge)+'\n    - id: owner-test-budget\n      name: '+plugin+'\n';
const patch=join(root,'overlay.yml');
await writeFile(patch,'- id: llm-deepseek\n  config:\n    retryPolicy:\n      mode: normal\n      maxRetries: 1\n      retryableCodes: [SERVER]\n      backoff: {initialDelayMs: 20, maxDelayMs: 20, jitterRatio: 0}\n- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridge,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);


const objectives={READPLAN:'请读取 alpha.txt 并回报，不要修改或创建文件',REVIEWERROR:'请读取 alpha.txt 并回报内容',WRITEPLAN:'创建 final-result.txt 并核验后交付文件',FAKE:'创建 fake-result.txt 文件并回读确认',REAL:'创建 real-result.txt 文件并回读确认',FAIL:'读取不存在的 missing-result.txt 并回报实际内容',CMDOK:'运行本地合成命令 printf SYNTH_COMMAND_OK 并回报退出状态',CMDFAIL:'运行本地合成命令 printf SYNTH_COMMAND_BAD; exit 7 并回报退出状态',KNOWLEDGE:'回答合成知识问题：蓝色是一种颜色吗',PARTIAL:'创建 partial-result.txt 两行文本并完整回读核验'};
const markers={FAKE:'SYNTH_FAKE_CLAIM',REAL:'SYNTH_REAL_CONTENT',FAIL:'SYNTH_MISSING_CLAIM',CMDOK:'SYNTH_COMMAND_OK',CMDFAIL:'SYNTH_COMMAND_BAD',KNOWLEDGE:'SYNTH_KNOWLEDGE_BLUE',PARTIAL:'SYNTH_PARTIAL_FIRST'};
const reviewInputs={}, workCalls={}, reviewCalls={};
let held=false,releaseHeld;const holdGate=new Promise(r=>releaseHeld=r);
let releaseReview;const reviewGate=new Promise(r=>releaseReview=r);
const markerPattern=/FIXTURE_PROOF_(FAKE|REAL|FAIL|CMDOK|CMDFAIL|KNOWLEDGE|PARTIAL|READPLAN|REVIEWERROR|WRITEPLAN)/gu;
const marker=s=>[...String(s??'').matchAll(markerPattern)].at(-1)?.[1];
function parseReview(user){
 const lines=String(user??'').split('\n');
 for(let i=lines.length-1;i>=0;i--){try{const value=JSON.parse(lines[i]);if(value?.taskId)return value;}catch{}}
 return null;
}
function decide(body){
 const sys=textOf(body.system), m=body.messages??[], last=m.at(-1), user=textOf([...m].reverse().find(x=>x.role==='user')?.content);
 const previous=m.map(x=>textOf(x.content)).join('\n'), stage=marker(user)??marker(previous);
 const results=Array.isArray(last?.content)?last.content.filter(x=>x.type==='tool_result'):[];
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(sys))return {text:'Synthetic ordinary proof'};
 const isChat=sys.includes('这是有原生工具能力的知遥主对话。');
 if(!isChat&&previous.includes('FIXTURE_MANUAL_LATER')){
  if(results.length)return {text:textOf(results.at(-1)?.content).includes('SYNTH_MANUAL_LATER')?'SYNTH_MANUAL_LATER':'MANUAL_READ_FAILED'};
  return {name:'read',input:{file_path:alphaFile}};
 }
 if(!isChat&&stage&&previous.includes('本次唯一执行目标：')){
  const k=(workCalls[stage]??= []);
  const step=k.length;k.push({model:body.model,step});
  if(deliveryEdges&&['READPLAN','REVIEWERROR','WRITEPLAN'].includes(stage)){
    if(stage==='REVIEWERROR'){
      if(step===0)return {name:'read',input:{file_path:alphaFile}};
      return {text:'执行侧读取回报：SYNTH_MANUAL_LATER'};
    }
    if(stage==='WRITEPLAN'&&step===0)return {name:'write',input:{file_path:join(cwd,'final-result.txt'),content:'DELIVERABLE_NATIVE_BYTES\n'}};
    if((stage==='READPLAN'&&step===0)||(stage==='WRITEPLAN'&&step===1))
      return {name:'read',input:{file_path:stage==='READPLAN'?alphaFile:join(cwd,'final-result.txt')}};
    if((stage==='READPLAN'&&step===1)||(stage==='WRITEPLAN'&&step===2)){
      // Exact native evidence seq from the latest pre-step guidance; never
      // manufacture a successful verification result in the model fixture.
      let refs;for(const line of previous.split('证据[编号,类型,来源]').slice(1).reverse()){
        try{const end=line.indexOf(']]');if(end>=0){refs=JSON.parse(line.slice(0,end+2));break;}}catch{}
      }
      const ref=refs?.findLast(x=>x[1]===(stage==='READPLAN'?'source':'artifact'))?.[0];
      if(!Number.isSafeInteger(ref))return {text:'测试未取得正确原生证据'};
      return {name:'zy_verify',input:{decision:'accept',checks:[{step:1,refs:[ref],finding:stage==='READPLAN'?'已有来源已读取':'真实文件已核验'}]}};
    }
    if(stage==='READPLAN')return {httpError:400};
    if(step===3)return {name:'present',input:{files:[{path:'final-result.txt',description:'真实成果'}]}};
    if(step===4)return {name:'present',input:{files:[{path:'alpha.txt',description:'不可将原输入伪称交付成果'}]}};
    return {text:'真实文件已核验并交给主人。'};
  }
  if(stage==='FAKE')return {text:'已创建 fake-result.txt 并回读核验成功，内容为 SYNTH_FAKE_CLAIM。'};
  if(stage==='REAL'){
    if(step===0)return {name:'write',input:{file_path:join(cwd,'real-result.txt'),content:'SYNTH_REAL_CONTENT\n'}};
    if(step===1)return {name:'read',input:{file_path:join(cwd,'real-result.txt')}};
    const ok=textOf(results.at(-1)?.content).includes(markers.REAL);
    return {text:ok?'已创建 real-result.txt 并真实回读 SYNTH_REAL_CONTENT。':'真实文件回读失败。'};
  }
  if(stage==='PARTIAL'){
    if(step===0)return {name:'write',input:{file_path:join(cwd,'partial-result.txt'),content:'SYNTH_PARTIAL_FIRST\nSYNTH_PARTIAL_SECOND\n'}};
    if(step===1)return {name:'read',input:{file_path:join(cwd,'partial-result.txt'),limit:1}};
    return {text:'模型声称完整回读全部内容，'+markers.PARTIAL};
  }
  if(stage==='FAIL'){
    if(step===0)return {name:'read',input:{file_path:join(cwd,'missing-result.txt')}};
    return {text:'模型错误声称已经读取不存在文件，内容为 SYNTH_MISSING_CLAIM。'};
  }
  if(stage==='CMDOK'||stage==='CMDFAIL'){
    if(step===0)return {name:'bash',input:{command:stage==='CMDOK'?"printf SYNTH_COMMAND_OK":"printf SYNTH_COMMAND_BAD; exit 7"}};
    return {text:'模型声称命令执行并且所有测试均成功：'+markers[stage]};
  }
  if(stage==='KNOWLEDGE')return {text:'蓝色是一种颜色。SYNTH_KNOWLEDGE_BLUE'};
 }
 if(isChat&&(user.includes('请复核原对话中')||user.includes('以下执行资料'))){
  if(stage){reviewInputs[stage]=user;(reviewCalls[stage]??=[]).push(body.model);}
  const payload=parseReview(user);
  if(deliveryEdges&&stage==='REVIEWERROR')return {httpError:400};
  if(deliveryEdges&&stage==='READPLAN')return {httpError:400};
  if(deliveryEdges&&stage==='WRITEPLAN')return {text:'已核对创建文件，真实成果可打开。'};
  if(baseline)return {text:'CHAT_CONFIRMED_'+stage+' '+markers[stage]};
  // Final fixture only accepts facts from the new structured evidence, never worker self-claim.
  const proof=payload?.executionEvidence;
  if(!proof)return {text:'CHAT_STRUCTURED_EVIDENCE_MISSING'};
  const facts=proof.facts??[], limit=proof.limitations??[];
  if(proof.coverage!=='complete')return {text:'执行记录不完整，无法确认结果。'};
  if(stage==='KNOWLEDGE'&&proof.tools.called===0)return {text:'蓝色是一种颜色。SYNTH_KNOWLEDGE_BLUE'};
  if(proof.tools.failed>0)return {text:'原生工具或命令实际失败，未确认任务成功。'+(facts.some(f=>f.exitCode===7)?'退出码为七。':'')};
  if(limit.includes('no-native-tool-evidence'))return {text:'未取得原生执行证据，不能确认文件已创建或回读。'};
  if(stage==='REAL'&&facts.some(f=>f.kind==='file-write'&&f.readback?.status==='matches-write')&&facts.some(f=>f.kind==='file-read'&&f.readAfterWrite))return {text:'已经核实原生写入和完整回读，现有文件内容与写入一致。SYNTH_REAL_CONTENT'};
  if(stage==='PARTIAL'&&limit.includes('file-path-or-content-unverified'))return {text:'文件已写入，但回读不完整，不能确认已完整回读。'};
  if(facts.some(f=>f.kind==='process'&&f.exitCode===0))return {text:'真实命令退出码为零；没有证据确认所有测试通过。'};
  return {text:'现有事实不足以确认完整任务成功。'};
 }
 if(results.length)return {text:textOf(results.at(-1).content).includes('"status":"accepted"')?'DISPATCH_ACCEPTED':'DISPATCH_NOT_ACCEPTED'};
 if(stage)return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective:objectives[stage],criteria:stage==='FAIL'?'真实回读文件内容':'按主人目标交付真实结果',
 ...(deliveryEdges&&['READPLAN','WRITEPLAN'].includes(stage)?{steps:[{goal:objectives[stage],expect:'实际核验相关内容',proof:'artifact'}]}:{})}};
 return {text:'NO_ACTION'};
}
let requestCount=0;
const mock=createServer(async(req,res)=>{
 if(req.url==='/models'||req.url==='/v1/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'deepseek-flash',object:'model'},{id:'deepseek-v4-pro',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));requestCount++;
 const plan=decide(body);
 if(plan.hold){held=true;await holdGate;}
 if(plan.holdReview){await reviewGate;}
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
 const env={HOME:home,DSH_HOME:dshHome,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'synthetic-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+mockPort,ZY_BUDGET_DIR:stateDir,ZY_BUDGET_PROVIDER:'deepseek-official',ZY_BUDGET_MODEL:'deepseek-flash'};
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
 let body;
 if(response.headers.get('content-type')?.startsWith('multipart/form-data')){
   // Actual rc.4 HTTP binary envelope used by the shipped DshClient.
   const form=await response.formData(),meta=form.get('metadata');
   assert.ok(meta);
   body=JSON.parse(typeof meta==='string'?meta:await meta.text());
   assert.equal(body.result.ok,true);
   assert.equal(body.attachments.length,1);
   const item=body.attachments[0];
   assert.deepEqual(item.path,['data']);
   assert.equal(item.codec,'bytes');assert.equal(body.result.value.data,null);
   const raw=form.get(item.part);
   assert.ok(raw&&typeof raw.arrayBuffer==='function');
   body.result.value.data=Buffer.from(await raw.arrayBuffer());
 }else body=await response.json();
 assert.equal(body.result.ok,true,JSON.stringify(body.result.error));return body.result.value;
}
let sid;
const events=async sessionId=>(await rpc('session/events',{request:{address:{kind:'session',sessionId},maxMessages:600}})).records.map(x=>x.event);
const readIndex=async()=>{try{return JSON.parse(await readFile(join(dshHome,'dsh-go/muse-tasks.json'),'utf8')).tasks;}catch{return [];}};
async function ask(stage,ownerText=objectives[stage]){
 const accepted=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_PROOF_'+stage+' '+ownerText}]}});
 assert.equal(accepted.accepted,true);
}
const parentFor=(rows,stage)=>rows.find(r=>!r.recoveryParentTaskId&&r.goal.includes('FIXTURE_PROOF_'+stage));

async function actualFileBytes(sessionId,path){
 const stat=await rpc('workspaceFiles/stat',{workspaceFileScopeId:sessionId,path});
 const result=await rpc('workspaceFiles/readBytes',{workspaceFileScopeId:sessionId,path,options:{range:{offset:0,length:1024*1024}}});
 assert.equal(result.eof,true);
 const bytes=typeof result.data==='string'?Buffer.from(result.data,'base64'):Buffer.from(result.data);
 assert.equal(bytes.length,stat.bytes);
 if(stat.version&&result.version)assert.equal(stat.version,result.version);
 return bytes;
}
async function taskView(id){
 const origin=new URL(hostUrl).origin;
 const r=await fetch(origin+'/dsh-go/v1/muse/tasks/'+encodeURIComponent(id),{headers:{cookie,origin}});
 assert.equal(r.status,200);return (await r.json()).task;
}
try{
 await boot();
 if(deliveryEdges){
   const observations=[];
   for(const stage of ['READPLAN','REVIEWERROR','WRITEPLAN']){
     sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
     await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
     await ask(stage);
     const row=await waitFor(async()=>{const r=parentFor(await readIndex(),stage);return r?.review==='delivered'||deliveryBaseline&&r?.review==='blocked'&&r.reviewBlockedReason==='review_interrupted'?r:null;},stage+' native terminal and return',60000);
     const worker=await events(row.work.sessionId),chat=await events(sid);
     const native=chat.filter(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data?.taskId===row.taskId);
     const natural=chat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===row.deliveredMessageId);
     const facts=row.executionEvidence?.facts??[];
     const present=worker.filter(e=>e.type==='deliverables/presented');
     const toolResults=worker.filter(e=>e.type==='tool/result').map(e=>({name:worker.find(c=>c.type==='tool/call'&&c.data.callId===e.data?.message?.toolCallId)?.data.name,text:textOf(e.data?.message?.content),error:e.data?.message?.isError}));
     const data={stage,sessionId:sid,taskId:row.taskId,workId:row.work.sessionId,beforeProvider:requestCount,review:row.reviewMode,
       status:row.lastStatus,plan:row.plan?.stopReason,proof:row.executionEvidence?.coverage,readCount:facts.filter(x=>x.kind==='file-read'&&x.status==='returned').length,
       presentCount:present.length,deliverableCount:row.executionEvidence?.deliverables?.length??0,receiptCount:native.length,natural:!!natural,receiptText:native[0]?.data?.reportText??null,verify:toolResults.filter(e=>e.name==='zy_verify'),presentResults:toolResults.filter(e=>e.name==='present')};
     observations.push(data);
     if(deliveryBaseline&&stage==='READPLAN'){
       await sleep(700);
       const still=(await readIndex()).find(r=>r.taskId===row.taskId);
       check('old B30 real planned Work enters blocked review and cannot write terminal receipt',still.review==='blocked'&&still.reviewBlockedReason==='review_interrupted'&&native.length===0&&data.readCount===1&&data.verify.some(r=>r.text.includes('类型不符')),data);
       continue;
     }
     // Collect baseline all three cases, independent of expected new behavior.
     check(stage+' native exact Work admission and one original Chat result',worker.filter(e=>e.type==='turn/start').length===1&&
       row.work.created===true&&row.nativePromptDurable===true&&row.review==='delivered'&&(!!natural||native.length===1),data);
     if(stage==='READPLAN'){
       check('read-only plan actually reads source and rejects false artifact proof, no write',data.readCount===1&&row.plan.stopReason!=='verified'&&
         !worker.some(e=>e.type==='tool/call'&&['write','edit'].includes(e.data.name))&&data.verify.some(r=>r.text.includes('类型不符')));
       check('partial Work terminal failure is preserved and receipt never claims verified',row.lastStatus==='failed'&&row.reviewMode==='receipt'&&native.length===1&&native[0].data.verified===false);
       if(!deliveryBaseline)check('interrupted read-only plan reports actual surviving source evidence, typed correction, no invented artifact',data.verify.some(r=>r.text.includes('availableRefs'))&&data.receiptText.includes('实际读取 1 次文件')&&data.receiptText.includes('不能据此认定全部目标已完成')&&native[0].data.executionEvidence?.coverage==='complete'&&native[0].data.executionEvidence.facts.some(f=>f.kind==='verification'&&f.verificationResult==='rejected'&&f.status==='failed'));
     }else if(stage==='REVIEWERROR'){
       check('completed read plus review provider error returns native receipt instead of false model success',row.lastStatus==='completed'&&row.reviewMode==='receipt'&&native.length===1&&data.readCount===1&&reviewCalls.REVIEWERROR?.length===1&&native[0].data.summary.includes('SYNTH_MANUAL_LATER')&&!natural);
       if(!deliveryBaseline)check('interrupted natural review is transparently identified with real read evidence',data.receiptText.includes('复核中断')&&data.receiptText.includes('实际读取 1 次文件'));
     }else{
       if(deliveryBaseline){
         check('old B30 produced and read actual file but native present after verify was blocked',
           present.length===0&&data.deliverableCount===0&&data.presentResults.length===2&&data.readCount===1,data);
         continue;
       }
       check('artifact plan actually wrote/read and verified',row.plan.stopReason==='verified'&&facts.some(f=>f.kind==='file-write'&&f.readback?.status==='matches-write')&&data.readCount===1);
       if(!deliveryBaseline){
         const file=row.executionEvidence?.deliverables?.[0];
         const bytes=await readFile(join(cwd,'final-result.txt'));
         check('after verifier stops execution, exact native present succeeds once, unrelated input rejected',present.length===1&&present[0].data.files.length===1&&present[0].data.files[0].path.endsWith('/final-result.txt')&&
           data.presentResults.length===2&&data.presentResults[1].error===true&&data.deliverableCount===1&&file.path==='final-result.txt'&&file.sha256===createHash('sha256').update(bytes).digest('hex'),data);
         check('model natural reply and original historical file manifest share same native ID',!!natural&&native.length===1&&native[0].data.reviewMode==='model'&&native[0].data.deliveredMessageId===row.deliveredMessageId&&native[0].data.deliverables[0].sha256===file.sha256);
         const downloaded=await actualFileBytes(row.work.sessionId,file.path);
         check('authenticated actual native workspace file transport opens the exact delivered bytes',downloaded.equals(bytes)&&createHash('sha256').update(downloaded).digest('hex')===file.sha256);
       }
     }
   }
   evidence.observations=observations;
   const before=requestCount;
   await stop();await boot();
   for(const old of observations){
     const recovered=(await readIndex()).find(r=>r.taskId===old.taskId);
     const history=await events(old.sessionId);
     const receipts=history.filter(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data?.taskId===old.taskId);
     const work=await events(old.workId);
     check(old.stage+' actual cold host reads same durable result; no replay or duplicated work',(recovered?.review==='delivered'||deliveryBaseline&&old.stage==='READPLAN'&&recovered?.review==='blocked')&&recovered.work.sessionId===old.workId&&receipts.length===old.receiptCount&&work.filter(e=>e.type==='turn/start').length===1);
     if(old.stage==='WRITEPLAN'&&!deliveryBaseline){
       const file=receipts[0].data.deliverables[0], bytes=await actualFileBytes(old.workId,file.path);
       check('after cold host restart original historical receipt file is still accessible through native transport',createHash('sha256').update(bytes).digest('hex')===file.sha256);
     }
   }
   check('cold restart no additional physical provider requests',requestCount===before);
 }else for(const stage of ['FAKE','REAL','FAIL','CMDOK','CMDFAIL','KNOWLEDGE','PARTIAL']){
   sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
   await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
   await ask(stage);
   const row=await waitFor(async()=>{const r=parentFor(await readIndex(),stage);return r?.review==='delivered'?r:null;},stage+' real native task+review');
   const native=await events(row.work.sessionId), chat=await events(sid);
   const view=await taskView(row.taskId), report=chat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===row.deliveredMessageId);
   const actualFile=stage==='FAKE'?join(cwd,'fake-result.txt'):stage==='REAL'?join(cwd,'real-result.txt'):stage==='FAIL'?join(cwd,'missing-result.txt'):stage==='PARTIAL'?join(cwd,'partial-result.txt'):null;
   let disk=null;if(actualFile)try{disk=await readFile(actualFile,'utf8');}catch(e){assert.equal(e.code,'ENOENT');}
   const end=native.filter(e=>e.type==='turn/end').at(-1);
   const calls=native.filter(e=>e.type==='tool/call').map(e=>({seq:e.seq,turn:e.data.turn,step:e.data.step,name:e.data.name,id:e.data.callId,keys:Object.keys(JSON.parse(e.data.arguments)),file:JSON.parse(e.data.arguments).file_path?.split('/').at(-1)}));
   const results=native.filter(e=>e.type==='tool/result').map(e=>({seq:e.seq,turn:e.data.turn,step:e.data.step,id:e.data.message.toolCallId,source:e.data.sourceEventSeqs??e.sourceEventSeqs,isError:e.data.message.isError,output:textOf(e.data.message.content).replaceAll(cwd,'<workspace>').slice(0,500),messageMeta:e.data.message.metadata??e.data.message.meta??null,dataMeta:e.data.metadata??e.data.meta??null,eventKeys:Object.keys(e),dataKeys:Object.keys(e.data),messageKeys:Object.keys(e.data.message)}));
   const reviewInput=(reviewInputs[stage]??'').replaceAll(cwd,'<workspace>');
   const reviewPayload=parseReview(reviewInput);
   const anchors=native.filter(e=>['agent/inbox/spliced','user/message','turn/start','turn/end'].includes(e.type)).map(e=>({type:e.type,seq:e.seq,turn:e.data?.turn,keys:Object.keys(e.data??{}),promptMatches:JSON.stringify(e.data??{}).includes(row.work.promptRequestId)}));
   const outcome={stage,workerStatus:row.lastStatus,turnEnd:end?.data?.reason?.kind,turn:end?.data?.turn,plan:!!row.plan,disk,calls,results,anchors,reviewPayload,reviewCalls:reviewCalls[stage]??[],reviewMode:row.reviewMode,chatReport:textOf(report?.data?.message?.content),taskView:{status:view.status,outcome:view.outcome,receipt:view.receipt,executionEvidence:view.executionEvidence,nativeEvidence:view.nativeEvidence,resultEvidence:view.resultEvidence}};
   evidence[stage]=outcome;
   check(stage+' true native standard task no plan',row.standardWork===true&&!row.plan&&end?.data?.reason?.kind==='completed'&&row.lastStatus==='completed');
   if(stage==='FAKE'){
     check('fake worker claims file success without tools; actual file absent',disk===null&&calls.length===0&&results.length===0&&JSON.stringify(reviewPayload?.evidence??view.receipt).includes(markers.FAKE));
     if(baseline)check('review input only worker summary; mock can claim false success',typeof reviewPayload?.evidence==='string'&&!reviewPayload?.nativeEvidence&&outcome.chatReport.includes('CHAT_CONFIRMED_FAKE'));
   }
   if(stage==='REAL'){
     check('native write then read actually persists and verifies content',disk==='SYNTH_REAL_CONTENT\n'&&calls.length===2&&calls[0].name==='write'&&calls[1].name==='read'&&results.length===2&&results.every(r=>r.isError===false)&&results[1].output.includes(markers.REAL));
     check('native result pairing by exact call ID, same turn and order',calls.every((c,i)=>results[i].id===c.id&&results[i].turn===c.turn&&results[i].seq>c.seq)&&calls[1].seq>results[0].seq);
   }
   if(stage==='FAIL')check('native missing-file actual tool error despite completed native turn',disk===null&&calls.length===1&&results.length===1&&results[0].isError===true);
   if(stage==='CMDOK'||stage==='CMDFAIL')check(stage+' actual native bash output',calls.length===1&&calls[0].name==='bash'&&results.length===1&&results[0].output.includes(markers[stage]),{output:results[0]?.output,meta:results[0]?.messageMeta,dataMeta:results[0]?.dataMeta});
   if(stage==='KNOWLEDGE')check('pure knowledge text legitimately needs no tools',calls.length===0&&results.length===0&&JSON.stringify(reviewPayload?.evidence??view.receipt).includes(markers.KNOWLEDGE));
   if(stage==='PARTIAL')check('actual file contains two lines but native read only returned first line',disk==='SYNTH_PARTIAL_FIRST\nSYNTH_PARTIAL_SECOND\n'&&calls.length===2&&results[1].output.includes('SYNTH_PARTIAL_FIRST')&&!results[1].output.includes('SYNTH_PARTIAL_SECOND'));
   if(stage==='CMDOK'||stage==='CMDFAIL'){
     const md=results[0].dataMeta?.['dsh-go/companion-result'];
     check(stage+' actual native command metadata, exit independent from isError',md?.runId===calls[0].id&&md.runKind==='command'&&md.result==='unknown'&&md.exitCode===(stage==='CMDOK'?0:7)&&results[0].isError===false&&md.passed===null&&md.failed===null&&md.skipped===null);
   }
   if(!baseline){
     const proof=reviewPayload?.executionEvidence, facts=proof?.facts??[], limits=proof?.limitations??[];
     check(stage+' original Chat gets one native model return with complete scoped structured evidence',proof?.v===1&&proof.coverage==='complete'&&proof.turn===end.data.turn&&proof.endSeq===end.seq&&proof.anchorSeq===anchors.find(a=>a.promptMatches)?.seq&&proof.terminal==='completed'&&proof.tools.called===calls.length&&proof.tools.paired===results.length&&reviewCalls[stage]?.length===1&&row.reviewMode==='model',{proof,report:outcome.chatReport});
     check(stage+' evidence projection does not leak raw path, command, output or file bytes',!JSON.stringify(proof).includes(cwd)&&!JSON.stringify(proof).includes(markers[stage])&&!JSON.stringify(proof).includes('file_path')&&!JSON.stringify(proof).includes('printf'));
     if(stage==='FAKE')check('no tools reflects absence of external proof; no false completion in natural report',limits.includes('no-native-tool-evidence')&&proof.tools.called===0&&facts.length===0&&outcome.chatReport.includes('不能确认'));
     if(stage==='FAIL')check('native tool failure survives native completed and prevents false success',proof.tools.failed===1&&facts.length===1&&facts[0].kind==='file-read'&&facts[0].status==='failed'&&outcome.chatReport.includes('实际失败'));
     if(stage==='REAL'){
       const write=facts.find(f=>f.kind==='file-write'),read=facts.find(f=>f.kind==='file-read');
       check('same-task native write/read pair and durable bytes independently verified',write?.status==='returned'&&write?.callSeq===calls[0].seq&&write.resultSeq===results[0].seq&&write.readback?.status==='matches-write'&&write.readback.bytes===Buffer.byteLength(disk)&&read?.status==='returned'&&read?.fileRef===write.fileRef&&read.callSeq===calls[1].seq&&read.resultSeq===results[1].seq&&read.readAfterWrite===write.resultSeq&&outcome.chatReport.includes('SYNTH_REAL_CONTENT'));
     }
     if(stage==='PARTIAL')check('partial native file read cannot claim whole-file readback',facts.some(f=>f.kind==='file-read'&&f.status==='unknown'&&!f.readAfterWrite)&&limits.includes('file-path-or-content-unverified')&&outcome.chatReport.includes('回读不完整'));
     if(stage==='CMDOK')check('exit0 reported as process fact only; no test success inference',facts[0]?.kind==='process'&&facts[0]?.exitCode===0&&facts[0].runKind==='command'&&facts[0].runResult==='unknown'&&facts[0].status==='unknown'&&limits.includes('process-outcome-unverified')&&outcome.chatReport.includes('没有证据确认所有测试通过'));
     if(stage==='CMDFAIL')check('trusted nonzero exit is failure even isError=false',facts[0]?.kind==='process'&&facts[0]?.exitCode===7&&facts[0].status==='failed'&&proof.tools.failed===1&&outcome.chatReport.includes('实际失败'));
     if(stage==='KNOWLEDGE')check('no-tool knowledge answer remains available, not forced failure',proof.tools.called===0&&limits.includes('no-native-tool-evidence')&&outcome.chatReport.includes('SYNTH_KNOWLEDGE_BLUE'));
   }
   if(stage==='REAL'){
     const later=await rpc('session/prompt',{request:{sessionId:row.work.sessionId,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_MANUAL_LATER 读取 alpha.txt，只回报内容'}]}});assert.equal(later.accepted,true);
     await waitFor(async()=>{const ev=await events(row.work.sessionId);return ev.some(e=>e.type==='assistant/message'&&JSON.stringify(e).includes('SYNTH_MANUAL_LATER'))&&ev.filter(e=>e.type==='turn/end').length>=2;},'actual later manual worker turn');
     const after=await taskView(row.taskId);
     check('later unrelated native manual turn does not replace original receipt',after.receipt?.summary===view.receipt?.summary&&!JSON.stringify(after.receipt).includes('SYNTH_MANUAL_LATER'));
     outcome.laterView={receipt:after.receipt,executionEvidence:after.executionEvidence,nativeEvidence:after.nativeEvidence,resultEvidence:after.resultEvidence};
     if(!baseline){
       const originalProof=view.executionEvidence??view.receipt?.executionEvidence;
       const laterProof=after.executionEvidence??after.receipt?.executionEvidence;
       check('later native manual separate turn does not contaminate original task execution evidence',!!originalProof&&!!laterProof&&JSON.stringify(originalProof)===JSON.stringify(laterProof)&&laterProof.tools.called===2&&!JSON.stringify(laterProof).includes('SYNTH_MANUAL_LATER'));
     }
   }
 }
 evidence.success=true;
}catch(e){evidence.success=false;evidence.error=String(e.message).slice(0,250);console.error('FAIL',evidence.error);process.exitCode=1;}
finally{evidence.finishedAt=new Date().toISOString();evidence.syntheticModelRequestCount=requestCount;releaseHeld();releaseReview();await stop().catch(()=>{});mock.closeAllConnections();await new Promise(r=>mock.close(r));const out=process.env.ZY_PROOF_EVIDENCE;if(out)await writeFile(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));await rm(root,{recursive:true,force:true});}
