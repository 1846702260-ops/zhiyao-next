// Actual rc.4 owner model-budget API, native fallback routing and physical-call revocation.
// DSH_PREFIX=/path/to/isolated-rc4-prefix node runtime/tests/owner-model-budget-e2e/run.mjs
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
const baseline=process.env.ZY_DISPATCH_BASELINE==='1';
const reviewOnly=process.env.ZY_DISPATCH_REVIEW_ONLY==='1';
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-dispatch-model-native-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const alphaFile=join(cwd,'alpha.txt');await writeFile(alphaFile,'DISPATCH_ALPHA_42\n');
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
const objective='读取工作区 alpha.txt 并向我回报';
const fallbackSelection={provider:'deepseek-official',model:'deepseek-v4-pro',reasoningEffort:'off'};
const workRequests={}, chatModels=[], choices={}, admissions={FIRST:0},reviewRequests={},manualWorkToolCatalogs=[];
let reviewHeld=false,releaseReview;const reviewGate=new Promise(r=>{releaseReview=r;});
const researchObjective='FIXTURE_DISPATCH_RESEARCH 对主人提供的合成资料“样本颜色为蓝色”做只读分析，回报结论';
const researchDefaultObjective='对主人提供的合成资料“样本颜色为蓝色”做只读分析，回报结论';
let held=false,releaseHeld;const holdGate=new Promise(r=>{releaseHeld=r;});
const marker=s=>String(s??'').match(/FIXTURE_DISPATCH_([A-Z]+)/u)?.[1];
function decide(body){
 const system=textOf(body.system), messages=body.messages??[], last=messages.at(-1);
 const user=textOf([...messages].reverse().find(x=>x.role==='user')?.content);
 const previous=messages.map(m=>textOf(m.content)).join('\n');
 const results=Array.isArray(last?.content)?last.content.filter(x=>x.type==='tool_result'):[];
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(system))return {text:'Synthetic dispatch model'};
 const isChat=system.includes('这是有原生工具能力的知遥主对话。');
 const stage=marker(user)??[...previous.matchAll(/FIXTURE_DISPATCH_([A-Z]+)/gu)].at(-1)?.[1];
 if(!isChat&&previous.includes(researchDefaultObjective)){
  (workRequests[stage]??=[]).push({model:body.model,thinking:body.thinking?.type??null,effort:body.reasoning_effort??null,tools:(body.tools??[]).map(t=>t.name).sort()});
  return {text:'依据主人提供的合成资料，样本颜色为蓝色。DISPATCH_RESEARCH_BLUE'};
 }
 if(!isChat&&previous.includes('本次唯一执行目标：'+objective)){
  if(!stage)throw Error('worker stage missing');
  (workRequests[stage]??=[]).push({model:body.model,thinking:body.thinking?.type??null,effort:body.reasoning_effort??null});
  if(results.length)return {text:textOf(results.at(-1).content).includes('DISPATCH_ALPHA_42')?'DISPATCH_ALPHA_42':'DISPATCH_READ_FAILED'};
  return {name:'read',input:{file_path:alphaFile}};
 }
 if(isChat)chatModels.push(body.model);
 if(user.includes('请复核原对话中')||user.includes('以下执行资料')){
  (reviewRequests[stage??'UNKNOWN']??=[]).push({model:body.model,thinking:body.thinking?.type??null});
  return {text:user.includes('DISPATCH_ALPHA_42')?'DISPATCH_ALPHA_42':user.includes('DISPATCH_RESEARCH_BLUE')?'DISPATCH_RESEARCH_BLUE':'DISPATCH_REVIEW_FAILED'};
 }
 if(user.includes('FIXTURE_MANUAL_CHAT'))return {text:'MANUAL_CHAT_'+body.model};
 if(user.includes('FIXTURE_MANUAL_DEFAULT')){manualWorkToolCatalogs.push((body.tools??[]).map(t=>t.name).sort());return {text:'MANUAL_DEFAULT_'+body.model};}
 if(results.length){
  const out=textOf(results.at(-1).content);let val;try{val=JSON.parse(out);}catch{}
  if(val?.status==='accepted'||val?.duplicate||val?.taskId){
    if(!baseline&&stage==='FIRST'&&!admissions.FIRST++){
      return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective,criteria:'回报文件内容',provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'off'}};
    }
    return {text:'DISPATCH_ACCEPTED',holdReview:stage==='REVIEWRACE'};
  }
  if(baseline&&out.includes('不能从外部资料或模型指定执行权限'))return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective,criteria:'回报文件内容'}};
  if(val?.catalog&&stage){
    choices[stage]=val;
    const offered=val.catalog.workModels?.models??[];
    let selected=offered.find(r=>r.provider===fallbackSelection.provider&&r.model===fallbackSelection.model&&r.reasoningEffort===(stage==='HIGH'?'high':'off'));
    let selection=selected?{provider:selected.provider,model:selected.model,reasoningEffort:selected.reasoningEffort}:fallbackSelection;
    if(stage==='WRONG')selection={...fallbackSelection,reasoningEffort:'unlisted-effort'};
    if(stage==='UNKNOWN')selection={...fallbackSelection,model:'not-in-native-catalog'};
    if(reviewOnly)selection={provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'off'};
    const input=stage==='RESEARCH'?{action:'research',objective:researchObjective,criteria:'回报给定资料颜色结论',...selection}:['DEFAULTRESEARCH','STOPRESEARCH'].includes(stage)?{action:'research',objective:'FIXTURE_DISPATCH_'+stage+' '+researchDefaultObjective,criteria:'回报给定资料颜色结论'}:{action:'standard-work',operation:'workspace',objective,criteria:'回报文件内容',...selection};
    return {name:'zy_read',input,hold:stage==='RACE'};
  }
  if(stage)return {text:'DISPATCH_REJECTED '+String(val?.kind??val?.code??out).slice(0,80)};
  return {text:'DISPATCH_UNKNOWN'};
 }
 if(stage)return {name:'zy_read',input:{action:'capabilities',query:'work-models'}};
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
 if(plan.holdReview){reviewHeld=true;await reviewGate;}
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
 const body=await response.json();assert.equal(body.result.ok,true,JSON.stringify(body.result.error));return body.result.value;
}
let sid;
const events=async sessionId=>(await rpc('session/events',{request:{address:{kind:'session',sessionId},maxMessages:600}})).records.map(x=>x.event);
const readIndex=async()=>{try{return JSON.parse(await readFile(join(dshHome,'dsh-go/muse-tasks.json'),'utf8')).tasks;}catch{return [];}};
const snapshot=async()=>{const x=await budgetRequest();assert.equal(x.status,200);assert.equal(x.body.available,true);assert.equal(x.body.v,1);return x.body;};
async function budgetRequest(input,authenticated=true){
 const origin=new URL(hostUrl).origin;
 const response=await fetch(origin+'/dsh-go/v1/owner-budget',{method:input===undefined?'GET':'POST',
   headers:{...(authenticated?{cookie,origin}:{}),...(input===undefined?{}:{'content-type':'application/json'})},
   ...(input===undefined?{}:{body:JSON.stringify(input)})});
 let body=null;try{body=await response.json();}catch{}
 return {status:response.status,body};
}
const grantInput=(revision,purpose,extra={})=>({revision,action:'grant',selection:fallbackSelection,purpose,maxCallsPerDay:10,expiresInDays:2,confirmProviderCap:true,...extra});
const ledger=()=>readFile(stateFile,'utf8').then(JSON.parse);
const grantFor=(state,purpose)=>state.grants.find(g=>g.purpose===purpose&&g.selection?.model==='deepseek-v4-pro');
async function ask(stage,ownerText='请读取工作区 alpha.txt 并向我回报，不要修改文件。'){
 const accepted=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_DISPATCH_'+stage+' '+ownerText}]}});
 assert.equal(accepted.accepted,true);
}
const parentFor=(rows,stage)=>rows.find(r=>!r.recoveryParentTaskId&&r.goal.includes('FIXTURE_DISPATCH_'+stage));
const childFor=(rows,parent)=>parent?rows.find(r=>r.recoveryParentTaskId===parent.taskId):undefined;
function toolResultFor(chat,action,taskId){
 const candidates=chat.filter(e=>{if(e.type!=='tool/call'||e.data?.name!=='zy_read')return false;
  try{const args=JSON.parse(e.data.arguments);return args.action===action&&(!taskId||args.taskId===taskId);}catch{return false;}});
 const ids=new Set(candidates.map(e=>e.data.callId));
 const results=chat.filter(e=>e.type==='tool/result'&&ids.has(e.data?.message?.toolCallId));
 return results.map(e=>{try{return JSON.parse(textOf(e.data?.message?.content));}catch{return {text:textOf(e.data?.message?.content)};}});
}
try{
 await boot();
 if(reviewOnly){
 const createProChat=async()=>{
   sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
   await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
   const origin=new URL(hostUrl).origin;
   const res=await fetch(origin+'/dsh-go/v1/chat/model',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({sessionId:sid,model:fallbackSelection})});
   const body=await res.json();assert.equal(res.status,200);assert.equal(body.model.model,'deepseek-v4-pro');assert.equal(body.model.reasoningEffort,'off');
 };
 const result=async(stage)=>waitFor(async()=>{const r=parentFor(await readIndex(),stage);return r?.review==='delivered'?r:null;},stage+' native review terminal',60000);
 const nativeReview=(chat,row)=>chat.some(e=>e.type==='user/message'&&e.data?.id===row.reviewId&&e.data?.source?.kind==='plugin:dsh-go-bridge'&&e.data?.source?.form==='notice');
 const actualWorker=async row=>{const e=await events(row.work.sessionId);return row.lastStatus==='completed'&&row.selection?.model==='deepseek-flash'&&JSON.stringify(e.filter(x=>x.type==='tool/result')).includes('DISPATCH_ALPHA_42');};
 const approve=async(purpose,extra={})=>{const x=await budgetRequest(grantInput((await snapshot()).revision,purpose,extra));assert.equal(x.status,200);return grantFor(x.body,purpose);};
 const revoke=async(g)=>{const x=await budgetRequest({revision:(await snapshot()).revision,action:'revoke',grantId:g.id});assert.equal(x.status,200);};
 await createProChat();let grant=await approve('work',{maxCallsPerDay:1});
 await ask('REVIEWOK');let r=await result('REVIEWOK'),chat=await events(sid);
 let rep=chat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===r.deliveredMessageId);
 check('managed Work natural return has actual native zy-review notice and exactly one physical Pro request',await actualWorker(r)&&r.reviewMode==='model'&&r.reviewBudget?.purpose==='work'&&r.reviewId?.startsWith('zy-review-')&&nativeReview(chat,r)&&reviewRequests.REVIEWOK?.length===1&&reviewRequests.REVIEWOK[0].model==='deepseek-v4-pro'&&JSON.stringify(rep??{}).includes('DISPATCH_ALPHA_42')&&grantFor(await snapshot(),'work')?.callsToday===1,{notice:!!r.reviewId,mode:r.reviewMode,reviewPhysical:reviewRequests.REVIEWOK?.length,grantCalls:grantFor(await snapshot(),'work')?.callsToday});
 const manual=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_MANUAL_CHAT 普通主人手动聊天'}]}});
 assert.equal(manual.accepted,true);
 await waitFor(async()=>{const e=await events(sid);return e.some(t=>t.type==='assistant/message'&&JSON.stringify(t).includes('MANUAL_CHAT_deepseek-v4-pro'));},'ordinary owner pro Chat');
 check('manual owner Pro Chat remains available with exhausted automation grant; no grant debit',grantFor(await snapshot(),'work')?.callsToday===1);
 await createProChat();await ask('REVIEWEXHAUSTED');r=await result('REVIEWEXHAUSTED');chat=await events(sid);
 check('exhausted work review budget truthfully delivers native receipt without Pro automatic physical request',await actualWorker(r)&&r.reviewMode==='receipt'&&r.receiptDelivered===true&&!reviewRequests.REVIEWEXHAUSTED&&grantFor(await snapshot(),'work')?.callsToday===1,{mode:r.reviewMode,receipt:r.receiptDelivered});
 await revoke(grant);
 for(const [purpose,stage] of [['growth','REVIEWGROWTH'],['work-fallback','REVIEWFALLBACK']]){
   const other=await approve(purpose);await createProChat();await ask(stage);r=await result(stage);
   check(purpose+' grant cannot fund ordinary Work natural return; native receipt delivered',await actualWorker(r)&&r.reviewMode==='receipt'&&r.receiptDelivered===true&&!reviewRequests[stage]&&grantFor(await snapshot(),purpose)?.callsToday===0,{mode:r.reviewMode,receipt:r.receiptDelivered});
   await revoke(other);
 }
 grant=await approve('work',{maxCallsPerDay:10});
 await createProChat();await ask('REVIEWRACE');
 await waitFor(()=>reviewHeld,'owner Chat final response held while native Work executes');
 // The automatic review must first be actually admitted/queued in the durable native index.
 const queued=await waitFor(async()=>{const row=parentFor(await readIndex(),'REVIEWRACE');return row?.review==='queued'&&row.reviewId?row:null;},'real native review queued before owner revokes',30000);
 check('review really queued with managed native notice identity before owner revokes',queued.reviewId.startsWith('zy-review-')&&queued.reviewBudget?.purpose==='work'&&grantFor(await snapshot(),'work')?.callsToday===1&&!reviewRequests.REVIEWRACE);
 await revoke(grant);releaseReview();
 r=await result('REVIEWRACE');chat=await events(sid);
 check('queued automatic review canceled by owner revocation before physical provider call; truthful native receipt',await actualWorker(r)&&r.reviewMode==='receipt'&&r.receiptDelivered===true&&!reviewRequests.REVIEWRACE&&grantFor(await snapshot(),'work')?.callsToday===1,{mode:r.reviewMode,receipt:r.receiptDelivered,reviewPhysical:reviewRequests.REVIEWRACE?.length??0});
 const manualWork=(await rpc('session/create',{request:{cwd,agentPreset:'standard'}})).sessionId;
 await rpc('session/prompt',{request:{sessionId:manualWork,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_MANUAL_DEFAULT 只汇报当前路由'}]}});
 await waitFor(async()=>{const e=await events(manualWork);return e.some(t=>t.type==='assistant/message'&&JSON.stringify(t).includes('MANUAL_DEFAULT_deepseek-flash'));},'manual Work unaffected');
 check('explicit Chat pro selection did not modify native default Work model',true);
 evidence.reviews={physical:reviewRequests,worker:workRequests,zeroOtherPurpose:true};
 }else{
 let initial=await snapshot();
 let grant=await budgetRequest(grantInput(initial.revision,'work'));
 check('owner grants real native pro Work independently',grant.status===200&&grantFor(grant.body,'work')?.status==='approved');
 sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 await ask('FIRST');
 let row=await waitFor(async()=>{const r=parentFor(await readIndex(),'FIRST');return r?.review==='delivered'?r:null;},'first native Work + original Chat review');
 let chat=await events(sid), worker=await events(row.work.sessionId), report=chat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===row.deliveredMessageId);
 const capability=toolResultFor(chat,'capabilities').at(-1);
 const picked=toolResultFor(chat,'standard-work').at(-1);
 const calls=workRequests.FIRST??[];
 check('actual Chat LLM queried work-models before explicit pro dispatch',chat.some(e=>e.type==='tool/call'&&e.data?.name==='zy_read'&&e.data.arguments.includes('work-models'))&&chat.some(e=>e.type==='tool/call'&&e.data?.name==='zy_read'&&e.data.arguments.includes('deepseek-v4-pro')));
 check('real Work read and actual original Chat result',worker.filter(e=>e.type==='tool/call'&&e.data?.name==='read').length===1&&JSON.stringify(worker.filter(e=>e.type==='tool/result')).includes('DISPATCH_ALPHA_42')&&JSON.stringify(report??{}).includes('DISPATCH_ALPHA_42'));
 const cap=JSON.stringify(capability??{}), selected=row.selection?.model;
 if(baseline){
   check('baseline actual work-models query omits authorized pro route',!cap.includes('deepseek-v4-pro'),{result:capability});
   check('baseline explicit pro refused; same authorized objective without selection actually runs flash',toolResultFor(chat,'standard-work').some(r=>r.text?.includes('不能从外部资料或模型指定执行权限'))&&calls.length===2&&calls.every(c=>c.model==='deepseek-flash')&&selected==='deepseek-flash'&&grantFor(await snapshot(),'work')?.callsToday===0,{selected,calls});
 }else{
   check('actual capability exposes authorized pro Work selection',cap.includes('deepseek-v4-pro'),{result:capability});
   check('explicit pro model used for actual native Work',calls.length===2&&calls.every(c=>c.model==='deepseek-v4-pro')&&selected==='deepseek-v4-pro'&&row.selection.reasoningEffort==='off'&&row.budgetGrant?.purpose==='work'&&grantFor(await snapshot(),'work')?.callsToday===2,{selected,calls});
 }
 if(!baseline){
   const exactOffers=c=>c?.catalog?.workModels?.models??[];
   const hasPro=c=>exactOffers(c).some(r=>r.model==='deepseek-v4-pro'&&r.reasoningEffort==='off');
   check('catalog detail is exact and contains off authorization, not guessed model',hasPro(choices.FIRST)&&choices.FIRST.catalog.detail?.found===true&&JSON.stringify(choices.FIRST.catalog.detail.workModels)===JSON.stringify(choices.FIRST.catalog.workModels));
   check('changing same objective model does not duplicate real admission',admissions.FIRST>=1&&(await readIndex()).length===1&&toolResultFor(chat,'standard-work').length===2&&toolResultFor(chat,'standard-work').at(-1)?.kind==='request_conflict');
   const newChat=async()=>{sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});};
   async function negative(stage,prepare,expectOffer=false){
     await newChat();const before=await readIndex(),state=await snapshot();
     if(prepare)await prepare();
     await ask(stage);
     if(stage==='RACE'){
       await waitFor(()=>held,'catalog queried before model chooses route');
       const now=await snapshot(),g=now.grants.find(g=>g.purpose==='work'&&g.selection.reasoningEffort==='off');
       check('race catalog observed pro before actual owner revokes',hasPro(choices.RACE)&&g.status==='approved');
       const revoke=await budgetRequest({revision:now.revision,action:'revoke',grantId:g.id});check('race real owner revocation',revoke.status===200);releaseHeld();
     }
     const done=await waitFor(async()=>{const e=await events(sid);return e.some(t=>t.type==='assistant/message'&&JSON.stringify(t).includes('DISPATCH_REJECTED'))&&e.some(t=>t.type==='turn/end')?e:null;},stage+' explicit selection rejection');
     const rejected=toolResultFor(done,'standard-work').at(-1);
     check(stage+' rejected before any worker model request or new task',(!workRequests[stage]||workRequests[stage].length===0)&&(await readIndex()).length===before.length&&!!rejected&&(rejected.ok===false||/未提交|未委派|未获|授权|停止/.test(rejected.text??'')),{code:rejected.code??rejected.kind??'text',catalogPro:hasPro(choices[stage]),providerCalls:workRequests[stage]?.length??0});
     check(stage+' live catalog authorization visibility',hasPro(choices[stage])===expectOffer);
   }
   await negative('WRONG',null,true);
   await negative('UNKNOWN',null,true);
   // Work and research share exact Work grant without changing any defaults.
   await newChat();
   await ask('RESEARCH',researchObjective);
   let rr=await waitFor(async()=>{const r=parentFor(await readIndex(),'RESEARCH');return r?.review==='delivered'?r:null;},'research actual model and review');
   const re=await events(rr.work.sessionId),rc=await events(sid);
   const rep=rc.find(e=>e.type==='assistant/message'&&e.data?.message?.id===rr.deliveredMessageId);
   check('research independently selects same approved exact pro route',rr.research===true&&rr.selection?.model==='deepseek-v4-pro'&&rr.selection.reasoningEffort==='off'&&workRequests.RESEARCH?.length===1&&workRequests.RESEARCH[0].model==='deepseek-v4-pro'&&re.some(e=>e.type==='assistant/message'&&JSON.stringify(e).includes('DISPATCH_RESEARCH_BLUE'))&&JSON.stringify(rep??{}).includes('DISPATCH_RESEARCH_BLUE'),{research:rr.research,selection:rr.selection,status:rr.lastStatus,review:rr.review,requests:workRequests.RESEARCH,workerMarker:re.some(e=>e.type==='assistant/message'&&JSON.stringify(e).includes('DISPATCH_RESEARCH_BLUE')),reportMarker:JSON.stringify(rep??{}).includes('DISPATCH_RESEARCH_BLUE'),reportText:textOf(rep?.data?.message?.content)});
   check('actual research worker wire exposes only the two owner-scoped read-only tools',
     workRequests.RESEARCH?.every(r=>JSON.stringify(r.tools)===JSON.stringify(['zy_search','zy_web_read'])),{tools:workRequests.RESEARCH?.map(r=>r.tools)});
   await newChat();await ask('DEFAULTRESEARCH',researchDefaultObjective);
   const defaultResearch=await waitFor(async()=>{const r=parentFor(await readIndex(),'DEFAULTRESEARCH');return r?.review==='delivered'?r:null;},'default research actual native model and return');
   const defaultOffer=choices.DEFAULTRESEARCH?.catalog?.capabilities?.find(c=>c.id==='research');
   const defaultActual=workRequests.DEFAULTRESEARCH??[];
   check('unselected research uses the same actual route in readiness and work admission, native verified read-only catalog',defaultOffer?.availability?.available===true&&defaultOffer.selection?.provider===defaultResearch.selection?.provider&&defaultOffer.selection?.model===defaultResearch.selection?.model&&defaultActual.length===1&&defaultActual[0].model===defaultResearch.selection?.model&&defaultActual[0].tools.join(',')==='zy_search,zy_web_read');
   // Same model second native effort distinct grant: the exact non-first route must bind.
   const highGrant=await budgetRequest(grantInput((await snapshot()).revision,'work',{selection:{...fallbackSelection,reasoningEffort:'high'}}));
   check('owner actually approves simultaneous exact off and high Work grants',highGrant.status===200&&highGrant.body.grants.some(g=>g.purpose==='work'&&g.selection.reasoningEffort==='off'&&g.status==='approved')&&highGrant.body.grants.some(g=>g.purpose==='work'&&g.selection.reasoningEffort==='high'&&g.status==='approved'),{status:highGrant.status});
   await newChat();await ask('HIGH');const hr=await waitFor(async()=>{const r=parentFor(await readIndex(),'HIGH');return r?.review==='delivered'?r:null;},'high native work');
   const h=await snapshot(),hg=h.grants.find(g=>g.purpose==='work'&&g.selection.reasoningEffort==='high'),og=h.grants.find(g=>g.purpose==='work'&&g.selection.reasoningEffort==='off');
   const proOffers=exactOffers(choices.HIGH).filter(r=>r.model==='deepseek-v4-pro');
   check('native exact high selected as non-first and charged independently from off grant',proOffers[0]?.reasoningEffort==='off'&&proOffers.some(r=>r.reasoningEffort==='high')&&hr.selection?.reasoningEffort==='high'&&workRequests.HIGH?.length===2&&workRequests.HIGH.every(r=>r.model==='deepseek-v4-pro'&&r.thinking==='enabled')&&hg?.callsToday===2&&og?.callsToday===3,{highCalls:hg?.callsToday,offCalls:og?.callsToday,physical:workRequests.HIGH});
   const revokeHigh=await budgetRequest({revision:h.revision,action:'revoke',grantId:hg.id});
   check('revoking high effort leaves off grant active with same calls',revokeHigh.status===200&&revokeHigh.body.grants.find(g=>g.id===og.id)?.status==='approved'&&revokeHigh.body.grants.find(g=>g.id===og.id)?.callsToday===3);
   await negative('RACE',null,true);
   await negative('UNAPPROVED');
   await negative('GROWTH',async()=>{const x=await budgetRequest(grantInput((await snapshot()).revision,'growth'));assert.equal(x.status,200);});
   const gs=await snapshot(),gg=grantFor(gs,'growth');await budgetRequest({revision:gs.revision,action:'revoke',grantId:gg.id});
   await negative('FALLBACK',async()=>{const x=await budgetRequest(grantInput((await snapshot()).revision,'work-fallback'));assert.equal(x.status,200);});
   await negative('STOP',async()=>{const x=await budgetRequest(grantInput((await snapshot()).revision,'work'));assert.equal(x.status,200);await writeFile(join(stateDir,'STOP'),'synthetic emergency stop');});
   await newChat();const beforeStopped=(await readIndex()).length,stoppedLedger=(await snapshot()).totals.tasksTotal;
   await ask('STOPRESEARCH',researchDefaultObjective);
   const stoppedResearch=await waitFor(async()=>{const e=await events(sid);return e.some(t=>t.type==='assistant/message'&&JSON.stringify(t).includes('DISPATCH_REJECTED'))&&e.some(t=>t.type==='turn/end')?e:null;},'stopped research preflight rejected');
   check('research catalog and default admission both honor existing host STOP before new work/budget',choices.STOPRESEARCH?.catalog?.capabilities?.find(c=>c.id==='research')?.availability?.available===false&&toolResultFor(stoppedResearch,'research').at(-1)?.kind==='research_route_unavailable'&&!workRequests.STOPRESEARCH&&(await readIndex()).length===beforeStopped&&(await snapshot()).totals.tasksTotal===stoppedLedger);

   const manual=(await rpc('session/create',{request:{cwd,agentPreset:'standard'}})).sessionId;
   await rpc('session/prompt',{request:{sessionId:manual,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_MANUAL_DEFAULT 只汇报当前路由'}]}});
   await waitFor(async()=>{const e=await events(manual);return e.some(t=>t.type==='assistant/message'&&JSON.stringify(t).includes('MANUAL_DEFAULT_deepseek-flash'));},'manual Work unaffected');
   check('native manual Work default unchanged; no growth/fallback automatic spend',(await snapshot()).grants.filter(g=>g.purpose!=='work').every(g=>g.callsToday===0));
   check('research allowlist did not narrow actual manual Work registry',
     manualWorkToolCatalogs.some(ts=>ts.includes('bash')&&ts.includes('read')&&ts.includes('write')),{tools:manualWorkToolCatalogs});
   evidence.final={workers:workRequests,grantCounts:(await snapshot()).grants.map(g=>({purpose:g.purpose,selection:g.selection,used:g.callsToday,status:g.status}))};
 }
 check('original Chat remains flash',chatModels.every(m=>m==='deepseek-flash'));
 evidence.first={capability,picked,selected,calls};
 }
 evidence.success=true;
}catch(e){evidence.success=false;evidence.error=String(e.message).slice(0,250);console.error('FAIL',evidence.error);process.exitCode=1;}
finally{evidence.finishedAt=new Date().toISOString();evidence.syntheticModelRequestCount=requestCount;releaseHeld();releaseReview();await stop().catch(()=>{});mock.closeAllConnections();await new Promise(r=>mock.close(r));const out=process.env.ZY_DISPATCH_EVIDENCE;if(out)await writeFile(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));await rm(root,{recursive:true,force:true});}
