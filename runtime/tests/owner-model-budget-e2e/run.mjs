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
const growthOnly=process.env.ZY_OWNER_BUDGET_GROWTH_ONLY==='1';
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-owner-budget-native-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const alphaFile=join(cwd,'alpha.txt');await writeFile(alphaFile,'OWNER_BUDGET_ALPHA_42\n');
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
const workRequests={UNAPPROVED:[],APPROVED:[],REVOKE:[],LATEBOUND:[]}, chatModels=[], growthRequests=[];
let held=false,releaseHeld;const holdGate=new Promise(r=>{releaseHeld=r;});
const marker=s=>String(s??'').match(/FIXTURE_BUDGET_(UNAPPROVED|APPROVED|REVOKE|LATEBOUND)/u)?.[1];
function decide(body){
 const system=textOf(body.system), messages=body.messages??[], last=messages.at(-1);
 const user=textOf([...messages].reverse().find(x=>x.role==='user')?.content);
 const previous=messages.map(m=>textOf(m.content)).join('\n');
 const results=Array.isArray(last?.content)?last.content.filter(x=>x.type==='tool_result'):[];
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(system))return {text:'Synthetic owner budget'};
 if(system.includes('个人机会发现器')){
   const input=JSON.parse(user), goal=input.goals?.[0];
   growthRequests.push({model:body.model,goalRef:goal?.ref??null});
   const native=input.capabilities?.some(c=>c.id==='work'&&c.mode==='research+standard-native')&&input.capabilities?.some(c=>c.id==='files'&&c.available);
   return {text:JSON.stringify({proposals:[{
     title:'合成目标文件验收',description:'把隔离验收内容写入任务工作区后回读确认。',proposalType:'work',category:'文件验收',topic:'文件验收',
     deliverable:'隔离验收文件',firstStep:'创建并回读文件',whyNow:'当前合成目标需要交付验收',whyRelevant:'实际合成目标记录要求可核实证据',
     constraints:['仅隔离工作区'],requiredCapabilities:['work','files'],feasibility:native?'ready':'unavailable',
     evidenceRefs:goal?[{kind:'goal',id:goal.ref}]:[],scores:{personalRelevance:1,expectedBenefit:1,timeliness:1,novelty:1,goalAlignment:1,uncertainty:0,attentionCost:0}
   }]})};
 }
 const isWorker=!system.includes('这是有原生工具能力的知遥主对话。')&&previous.includes('本次唯一执行目标：'+objective);
 if(isWorker){
   const stage=marker(previous);if(!stage)throw Error('synthetic worker marker missing');
   workRequests[stage].push(body.model);
   if(body.model==='deepseek-flash')return {httpError:503};
   if(body.model!=='deepseek-v4-pro')return {text:'UNEXPECTED_MODEL'};
   if(results.length){
     const out=textOf(results.at(-1).content);
     return {text:out.includes('OWNER_BUDGET_ALPHA_42')?'OWNER_BUDGET_ALPHA_42':'OWNER_BUDGET_READ_FAILED'};
   }
   return {name:'read',input:{file_path:alphaFile},hold:stage==='REVOKE'};
 }
 if(system.includes('这是有原生工具能力的知遥主对话。'))chatModels.push(body.model);
 if(results.length){
   const out=textOf(results.at(-1).content);
   if(out.includes('OWNER_BUDGET_ALPHA_42'))return {text:'OWNER_BUDGET_ALPHA_42'};
   try{const v=JSON.parse(out);if(v.ok===false)return {text:'OWNER_BUDGET_REJECTED '+String(v.kind??'unknown')};if(v.status==='accepted'||v.duplicate)return {text:'OWNER_BUDGET_ACCEPTED'};}catch{}
   return {text:'OWNER_BUDGET_RESULT_UNKNOWN'};
 }
 if(user.includes('请复核原对话中')||user.includes('以下执行资料')){
   if(user.includes('OWNER_BUDGET_ALPHA_42'))return {text:'OWNER_BUDGET_ALPHA_42'};
   // Child failure after revoke is truthful; don't try to recover its retry.
   if(user.includes('"earlierAttempt"'))return {text:'OWNER_BUDGET_FALLBACK_STOPPED'};
   const id=user.match(/"taskId"\s*:\s*"(muse-[A-Za-z0-9_-]+)"/u)?.[1];
   if(!id)return {text:'OWNER_BUDGET_NO_PARENT'};
   // Deliberately attempt exact same chosen model even before approval, to
   // verify the real host refuses an available-but-unapproved catalog entry.
   return {name:'zy_read',input:{action:'recover-work',taskId:id,...fallbackSelection}};
 }
 if(user.includes('FIXTURE_MANUAL_DEFAULT'))return {text:'OWNER_BUDGET_MANUAL_DEFAULT_'+body.model};
 if(user.includes('FIXTURE_MANUAL_PRO'))return {name:'read',input:{file_path:alphaFile}};
 if(marker(user))return {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective,criteria:'回报文件内容'}};
 return {text:'OWNER_BUDGET_NO_ACTION'};
}
let requestCount=0;
const mock=createServer(async(req,res)=>{
 if(req.url==='/models'||req.url==='/v1/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'deepseek-flash',object:'model'},{id:'deepseek-v4-pro',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));requestCount++;
 const plan=decide(body);
 if(plan.hold){held=true;await holdGate;}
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
async function ask(stage){
 const accepted=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_BUDGET_'+stage+' 请读取工作区 alpha.txt 并向我回报，不要修改文件。'}]}});
 assert.equal(accepted.accepted,true);
}
const parentFor=(rows,stage)=>rows.find(r=>!r.recoveryParentTaskId&&r.goal.includes('FIXTURE_BUDGET_'+stage));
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
 if(growthOnly){
   const life='/dsh-go/v1/zy';
   async function webJson(path,body,method=body===undefined?'GET':'POST'){
     const origin=new URL(hostUrl).origin;
     const response=await fetch(origin+path,{method,headers:{cookie,origin,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
     let value;try{value=await response.json();}catch{value={};}
     return {status:response.status,body:value};
   }
   const initial=await snapshot();
   const fallback=await budgetRequest(grantInput(initial.revision,'work-fallback'));
   check('only fallback approval initially exists',fallback.status===200&&grantFor(fallback.body,'work-fallback')?.status==='approved'&&!grantFor(fallback.body,'growth'));
   let config=await webJson(life+'/schedule',{growthModelSelection:fallbackSelection,budget:{maxModelUnitsPerDay:4}},'PUT');
   check('configured native growth model is available but not automation-authorized by fallback grant',config.status===200&&config.body.schedule?.growthModelStatus?.available===true&&config.body.schedule?.growthModelStatus?.automationAuthorized===false&&config.body.schedule?.growthModelStatus?.authorizationReason==='not-authorized');
   const goal=await webJson(life+'/goals',{title:'合成文件验收目标',nextStep:'生成并回读验收文件',requestId:'owner-budget-growth-goal'});
   check('real native Goals entry created',goal.status===201);
   sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
   await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
   await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:'FIXTURE_GROWTH_CONTEXT 我现在在做隔离文件验收。'}]}});
   await waitFor(async()=>{const e=await events(sid);return e.some(t=>t.type==='turn/end')?e:null;},'synthetic owner Chat context');
   const generate=(id,inspection)=>webJson(life+'/ideas/generate',{requestId:id,maxItems:1,budgetUnits:1,
      authorizePaidModel:true,authorizeUnknownCost:inspection.costClass==='unknown',approvalScope:{...fallbackSelection,costClass:inspection.costClass,budgetUnits:1}});
   const pre=config.body.schedule.growthModelStatus, first=await generate('owner-budget-growth-unapproved',pre);
   check('fallback grant cannot start actual Ideas model call',first.status===409&&first.body.error?.code==='zy/model-purpose-not-authorized'&&growthRequests.length===0,{status:first.status,code:first.body.error?.code});
   const approved=await budgetRequest(grantInput((await snapshot()).revision,'growth'));
   check('explicit growth approval saved separately',approved.status===200&&grantFor(approved.body,'growth')?.status==='approved');
   config=await webJson(life+'/schedule');
   const authorized=config.body.schedule.growthModelStatus;
   check('native growth preflight recognizes owner grant',authorized.automationAuthorized===true&&authorized.available===true&&authorized.authorizationReason==='authorized'&&authorized.authorizationGrant?.maxCallsPerDay===10);
   const generated=await generate('owner-budget-growth-approved',authorized),idea=generated.body.ideas?.[0];
   check('actual native Ideas model generates one proposal with real goal reference',generated.status===201&&generated.body.run?.actualUnits===1&&
     idea?.evidenceRefs?.some(r=>r.kind==='goal')&&growthRequests.length===1&&growthRequests[0].model==='deepseek-v4-pro'&&!!growthRequests[0].goalRef,
     {status:generated.status,actualUnits:generated.body.run?.actualUnits,code:generated.body.error?.code});
   const counted=await snapshot();
   check('exactly one growth physical call counted, fallback untouched',grantFor(counted,'growth')?.callsToday===1&&grantFor(counted,'work-fallback')?.callsToday===0);
   const revoke=await budgetRequest({revision:counted.revision,action:'revoke',grantId:grantFor(counted,'growth').id});
   check('owner revokes only growth grant',revoke.status===200&&grantFor(revoke.body,'growth')?.status==='revoked'&&grantFor(revoke.body,'work-fallback')?.status==='approved');
   config=await webJson(life+'/schedule');const denied=config.body.schedule.growthModelStatus;
   check('native growth preflight recognizes revocation',denied.automationAuthorized===false&&denied.authorizationReason==='revoked'&&denied.authorizationGrant?.callsToday===1);
   const next=await generate('owner-budget-growth-revoked',denied);
   check('revoked growth next actual Ideas request denied before upstream call',next.status===409&&next.body.error?.code==='zy/model-purpose-not-authorized'&&growthRequests.length===1&&grantFor(await snapshot(),'growth')?.callsToday===1,{status:next.status,code:next.body.error?.code});
   evidence.growth={physicalRequests:growthRequests.length,nativeGoalReference:!!growthRequests[0]?.goalRef,independentPurpose:true,revocationDenied:true};
 }else{
 const unauthorized=await budgetRequest(undefined,false);check('unauthenticated HTTP cannot read owner budget',unauthorized.status===401||unauthorized.status===403);
 const initial=await snapshot();
 check('old legacy route preserved without implicit grant',initial.grants.length===0&&initial.legacy.provider==='deepseek-official'&&initial.legacy.model==='deepseek-flash',{grants:initial.grants.length,legacy:initial.legacy.model});
 const initialLedger=await ledger();check('old counter state migrated exactly',Object.entries(oldCounts).every(([k,v])=>initialLedger[k]===v));
 const catalog=await rpc('models/catalog',{});
 check('actual native catalog contains alternative but no owner grant',JSON.stringify(catalog).includes('deepseek-v4-pro')&&initial.grants.length===0);
 for(const [name,input,code] of [
   ['unknown-model',grantInput(initial.revision,'growth',{selection:{...fallbackSelection,model:'not-in-native-catalog'}}),409],
   ['unknown-effort',grantInput(initial.revision,'growth',{selection:{...fallbackSelection,reasoningEffort:'unlisted-effort'}}),409],
   ['unconfirmed-cap',grantInput(initial.revision,'growth',{confirmProviderCap:false}),400]
 ]){
   const x=await budgetRequest(input);check(name+' rejected by authenticated owner API',x.status===code,{status:x.status,error:x.body?.error});
 }
 check('invalid grants do not change revision or create rows',(await snapshot()).revision===initial.revision&&(await snapshot()).grants.length===0);
 // Only growth is granted first; it must NEVER authorize Work fallback.
 let x=await budgetRequest(grantInput(initial.revision,'growth'));check('explicit growth-only grant saved',x.status===200&&grantFor(x.body,'growth')?.status==='approved');
 const growthId=grantFor(x.body,'growth').id;
 const migrated=await ledger();check('first durable owner grant preserves all old counters',migrated.schemaVersion===2&&Object.entries(oldCounts).every(([k,v])=>migrated[k]===v));
 const stale=await budgetRequest(grantInput(initial.revision,'work-fallback'));check('stale compare-and-set rejected',stale.status===409&&stale.body?.error==='stale');
 sid=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 await ask('UNAPPROVED');
 let rows=await waitFor(async()=>{const r=await readIndex(),p=parentFor(r,'UNAPPROVED');return p?.review==='delivered'?r:null;},'unapproved native failure review');
 const unapproved=parentFor(rows,'UNAPPROVED');
 let chat=await events(sid);
 const denied=toolResultFor(chat,'recover-work',unapproved.taskId);
 check('growth-only approval cannot authorize actual Work fallback',unapproved.lastStatus==='failed'&&!childFor(rows,unapproved)&&
   denied.some(r=>r.ok===false&&r.kind==='recovery_not_authorized')&&workRequests.UNAPPROVED.every(m=>m==='deepseek-flash')&&grantFor(await snapshot(),'growth')?.callsToday===0);
 // Explicit owner grant now adds only the chosen purpose, independently.
 const beforeGrant=await snapshot();
 x=await budgetRequest(grantInput(beforeGrant.revision,'work-fallback'));
 check('explicit native owner fallback grant saved',x.status===200&&grantFor(x.body,'work-fallback')?.status==='approved');
 const fallbackId=grantFor(x.body,'work-fallback').id;
 x=await budgetRequest(grantInput(x.body.revision,'work'));
 check('work/growth/fallback approvals independently identified',x.status===200&&
  new Set(x.body.grants.map(g=>g.id)).size===3&&grantFor(x.body,'growth').id===growthId&&grantFor(x.body,'work-fallback').id===fallbackId);
 for(const g of x.body.grants)check(g.purpose+' owner metered confirmation truthful',g.costClass==='owner-approved-metered'&&g.verifiedProviderBalance===false&&g.callsToday===0);
 await ask('APPROVED');
 rows=await waitFor(async()=>{const r=await readIndex(),p=parentFor(r,'APPROVED'),c=childFor(r,p);return c?.review==='delivered'?r:null;},'approved actual fallback and original Chat response');
 const approved=parentFor(rows,'APPROVED'),recovery=childFor(rows,approved);
 chat=await events(sid);
 const worker=await events(recovery.work.sessionId);
 const report=chat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===recovery.deliveredMessageId);
 check('authorized fallback actually runs different model and original Work remains failed',
   approved.lastStatus==='failed'&&recovery.lastStatus==='completed'&&recovery.selection?.model==='deepseek-v4-pro'&&
   workRequests.APPROVED.filter(m=>m==='deepseek-v4-pro').length===2&&worker.filter(e=>e.type==='tool/call'&&e.data?.name==='read').length===1&&
   JSON.stringify(worker.filter(e=>e.type==='tool/result')).includes('OWNER_BUDGET_ALPHA_42')&&JSON.stringify(report??{}).includes('OWNER_BUDGET_ALPHA_42'));
 const afterApproved=await snapshot(),used=grantFor(afterApproved,'work-fallback')?.callsToday;
 check('only actual fallback physical calls count under their own purpose',used===2&&grantFor(afterApproved,'growth')?.callsToday===0&&grantFor(afterApproved,'work')?.callsToday===0,{fallbackCalls:used,physical:workRequests.APPROVED.filter(m=>m==='deepseek-v4-pro').length});
 // Start another recovery and hold its first already-admitted provider reply.
 await ask('REVOKE');await waitFor(()=>held,'first fallback provider response in flight');
 const heldBefore=await snapshot();
 check('already admitted first physical fallback request is counted',grantFor(heldBefore,'work-fallback')?.callsToday===used+1&&workRequests.REVOKE.filter(m=>m==='deepseek-v4-pro').length===1);
 const revoked=await budgetRequest({revision:heldBefore.revision,action:'revoke',grantId:fallbackId});
 check('owner truly revokes fallback grant while first provider response is in flight',revoked.status===200&&grantFor(revoked.body,'work-fallback')?.status==='revoked');
 releaseHeld();
 rows=await waitFor(async()=>{const r=await readIndex(),p=parentFor(r,'REVOKE'),c=childFor(r,p);return c?.review==='delivered'?r:null;},'revoked native worker terminal');
 const revokedParent=parentFor(rows,'REVOKE'),revokedChild=childFor(rows,revokedParent),revokedEvents=await events(revokedChild.work.sessionId);
 const revokedEnd=revokedEvents.find(e=>e.type==='turn/end'&&e.data?.reason?.kind==='error');
 check('next physical provider call blocked after grant revocation; first in-flight call not pretended cancelled',
   revokedParent.lastStatus==='failed'&&revokedChild.lastStatus==='failed'&&!!revokedEnd&&
   workRequests.REVOKE.filter(m=>m==='deepseek-v4-pro').length===1&&
   revokedEvents.some(e=>e.type==='tool/call'&&e.data?.name==='read'),
   {nativeCode:revokedEnd?.data?.reason?.error?.code,physicalPro:workRequests.REVOKE.filter(m=>m==='deepseek-v4-pro').length});
 const nativeViewResponse=await fetch(new URL(hostUrl).origin+'/dsh-go/v1/muse/tasks/'+encodeURIComponent(revokedChild.taskId),{headers:{cookie,origin:new URL(hostUrl).origin}});
 const nativeView=(await nativeViewResponse.json()).task;
 check('native task view correlates revoked budget reason without inventing provider AUTH',
   nativeViewResponse.status===200&&nativeView?.taskId===revokedChild.taskId&&nativeView?.requestId===revokedChild.requestId&&
   nativeView?.work?.sessionId===revokedChild.work.sessionId&&nativeView?.status==='failed'&&nativeView?.outcome==='error'&&
   nativeView?.budgetDenial?.code==='grant-revoked'&&Number.isFinite(nativeView.budgetDenial.at)&&
   nativeView.detail?.includes('该次后续模型请求未发送')&&nativeView.detail?.includes('此前已开始的调用不会被撤回'),
   {status:nativeView?.status,outcome:nativeView?.outcome,budgetDenial:nativeView?.budgetDenial?.code,wireNativeCode:revokedEnd?.data?.reason?.error?.code,truthfulInFlightBoundary:true});
 const afterRevocation=await snapshot();
 check('revoked grant retains prior counts and other purposes remain independent',grantFor(afterRevocation,'work-fallback')?.callsToday===used+1&&grantFor(afterRevocation,'growth')?.status==='approved'&&grantFor(afterRevocation,'growth')?.callsToday===0&&grantFor(afterRevocation,'work')?.status==='approved'&&grantFor(afterRevocation,'work')?.callsToday===0);
 check('main Chat physical route remains legacy default throughout owner changes',chatModels.length>0&&chatModels.every(m=>m==='deepseek-flash'));
 // Real cold restart checks durable owner grant/call state and independent defaults.
 await stop();await boot();
 const cold=await snapshot();
 check('cold restart preserves revoked grant and exact physical-call count',grantFor(cold,'work-fallback')?.status==='revoked'&&
   grantFor(cold,'work-fallback')?.callsToday===used+1&&grantFor(cold,'growth')?.callsToday===0&&grantFor(cold,'work')?.callsToday===0);
 // New manual Work retains its default route before the owner explicitly
 // switches just this manual session; no automatic task binding is acquired.
 const manual=(await rpc('session/create',{request:{cwd,agentPreset:'standard'}})).sessionId;
 await rpc('commands/execute',{agentId:manual,line:'/permission workspace-write',submittedAttachments:[]});
 async function manualAsk(text,needle){
   const r=await rpc('session/prompt',{request:{sessionId:manual,requestId:randomUUID(),mode:'queue',content:[{type:'text',text}]}});
   assert.equal(r.accepted,true);
   return waitFor(async()=>{const e=await events(manual);return e.some(t=>t.type==='assistant/message'&&JSON.stringify(t).includes(needle))?e:null;},'manual owner Work result');
 }
 await manualAsk('FIXTURE_MANUAL_DEFAULT 只汇报当前路由','OWNER_BUDGET_MANUAL_DEFAULT_deepseek-flash');
 check('grant/revoke never changes independent default Work model',true);
 const picked=await rpc('session/selectModel',{request:{sessionId:manual,...fallbackSelection}});
 check('owner explicitly selects manual pro independently of revoked fallback grant',picked.selected?.model==='deepseek-v4-pro');
 const manualEvents=await manualAsk('FIXTURE_MANUAL_PRO 读取 alpha.txt','OWNER_BUDGET_ALPHA_42');
 check('manual Work still reads successfully after automatic fallback revoked',manualEvents.some(e=>e.type==='tool/call'&&e.data?.name==='read')&&JSON.stringify(manualEvents.filter(e=>e.type==='tool/result')).includes('OWNER_BUDGET_ALPHA_42'));
 const beforeLate=await snapshot(),beforeLateLedger=await ledger(),beforeLateRows=await readIndex();
 check('manual call does not spend any automatic grant',grantFor(beforeLate,'work-fallback')?.callsToday===used+1&&grantFor(beforeLate,'growth')?.callsToday===0&&grantFor(beforeLate,'work')?.callsToday===0);
 // The explicit native model selection above saves the next-Work default.
 // It does not change the original Chat session's already chosen model.
 check('native manual model selection saved the new default',picked.defaultSave?.status==='saved',{defaultSave:picked.defaultSave?.status});
 await ask('LATEBOUND');
 rows=await waitFor(async()=>{const r=await readIndex(),p=parentFor(r,'LATEBOUND');return p?.review==='delivered'?r:null;},'actual work-purpose default route late binding');
 const lateParent=parentFor(rows,'LATEBOUND'),lateChild=childFor(rows,lateParent);
 const lateEvents=await events(lateParent.work.sessionId),lateChat=await events(sid);
 const lateReport=lateChat.find(e=>e.type==='assistant/message'&&e.data?.message?.id===lateParent.deliveredMessageId);
 check('new native default pro Work completes directly under work grant and original Chat naturally reports actual read',
   lateParent.selection?.model==='deepseek-v4-pro'&&lateParent.lastStatus==='completed'&&lateParent.budgetGrant?.purpose==='work'&&
   !lateChild&&rows.length===beforeLateRows.length+1&&workRequests.LATEBOUND.length===2&&workRequests.LATEBOUND.every(m=>m==='deepseek-v4-pro')&&
   lateEvents.filter(e=>e.type==='tool/call'&&e.data?.name==='read').length===1&&JSON.stringify(lateEvents.filter(e=>e.type==='tool/result')).includes('OWNER_BUDGET_ALPHA_42')&&
   JSON.stringify(lateReport??{}).includes('OWNER_BUDGET_ALPHA_42')&&chatModels.every(m=>m==='deepseek-flash'));
 const final=await snapshot(),finalLedger=await ledger();
 const requestHash=createHash('sha256').update(lateParent.requestId).digest('hex'),reservation=finalLedger.reservations?.[requestHash];
 check('work-purpose initial reservation late-binds once to exact native Work and grant, without duplicate task or reserve',
   reservation?.lateBound===true&&reservation?.purpose==='work'&&reservation?.grantId===grantFor(final,'work')?.id&&reservation?.selection?.model==='deepseek-v4-pro'&&
   reservation?.boundSessionId===lateParent.work.sessionId&&reservation?.boundPromptRequestId===lateParent.work.promptRequestId&&
   finalLedger.tasksTotal===beforeLateLedger.tasksTotal+1&&Object.keys(finalLedger.reservations).length===Object.keys(beforeLateLedger.reservations).length+1);
 check('only work-purpose physical calls increment by two, fallback stays revoked and growth not consumed',grantFor(final,'work')?.callsToday===2&&
   grantFor(final,'work-fallback')?.status==='revoked'&&grantFor(final,'work-fallback')?.callsToday===used+1&&grantFor(final,'growth')?.callsToday===0);
 check('old ledger counters not reset and real Work counters advance',finalLedger.searchesTotal===oldCounts.searchesTotal&&finalLedger.tasksTotal>oldCounts.tasksTotal&&finalLedger.reviewsTotal>oldCounts.reviewsTotal);
 evidence.final={legacyCountersPreserved:true,physicalAuthorizedPro:workRequests.APPROVED.filter(m=>m==='deepseek-v4-pro').length,physicalRevokedPro:workRequests.REVOKE.filter(m=>m==='deepseek-v4-pro').length,revokedGrantCalls:grantFor(final,'work-fallback')?.callsToday,growthCalls:grantFor(final,'growth')?.callsToday,workCalls:grantFor(final,'work')?.callsToday,manualUnaffected:true,exactBudgetDenial:nativeView.budgetDenial.code,lateBoundWork:true};
 }
 evidence.success=true;
}catch(e){evidence.success=false;evidence.error=String(e.message).slice(0,250);console.error('FAIL',evidence.error);process.exitCode=1;}
finally{evidence.finishedAt=new Date().toISOString();evidence.syntheticModelRequestCount=requestCount;releaseHeld();await stop().catch(()=>{});mock.closeAllConnections();await new Promise(r=>mock.close(r));const out=process.env.ZY_OWNER_BUDGET_EVIDENCE;if(out)await writeFile(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));await rm(root,{recursive:true,force:true});}
