// Actual rc.4 loopback Chat/Work latency on client-compatible remote.mux session/follow.
// DSH_PREFIX=/path/to/isolated-rc4-prefix node runtime/tests/chat-experience-native/run.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID,createHash } from 'node:crypto';
import { mkdir,mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here=dirname(fileURLToPath(import.meta.url));
const bridge=resolve(process.env.ZY_BRIDGE_DIR??join(here,'../../bridge/dsh-go-bridge'));
const plugin=resolve(process.env.ZY_BUDGET_PLUGIN??join(here,'../../plugins/zy-research-budget/index.mjs'));
const rulesOnly=process.env.ZY_PERF_RULES_ONLY==='1';
const pressureOnly=process.env.ZY_PERF_PRESSURE_ONLY==='1';
const moderatePressure=pressureOnly&&process.env.ZY_PERF_MODERATE_PRESSURE==='1';
const slotPressure=process.env.ZY_PERF_SLOT_PRESSURE==='1';
const idleCancel=process.env.ZY_PERF_IDLE_CANCEL==='1';
const forgetRace=idleCancel&&process.env.ZY_PERF_FORGET_RACE==='1';
const forgetPressure=(pressureOnly&&process.env.ZY_PERF_FORGET_WITNESS==='1')||forgetRace;
const failureOnly=process.env.ZY_PERF_SOFT_FAILURE_TEST==='1';
const oldBridge=process.env.ZY_PERF_OLD_BRIDGE_DIR?resolve(process.env.ZY_PERF_OLD_BRIDGE_DIR):null;
const migrating=rulesOnly&&!!oldBridge;
const oldRuleMarker='SYNTH_OWNER_OLD_RULE_UNIQUE',newRuleMarker='SYNTH_OWNER_NEW_RULE_UNIQUE';
const markerCount=(text,key)=>String(text).split(key).length-1;
const samples=Number(process.env.ZY_PERF_SAMPLES??6);assert.ok(Number.isInteger(samples)&&samples<=(10)&&samples>=(process.env.ZY_PERF_INSTRUMENTED==='1'?1:5));
const firstDelay=130,chunkDelay=30;
const ownerDuringWorkers=process.env.ZY_PERF_B27_FOLLOWUP==='1';
const nativeYield=ownerDuringWorkers&&process.env.ZY_B31_NATIVE_YIELD==='1';
const mixedOnly=process.env.ZY_B30_MIXED_BATCH==='1';
const browserBranch=process.env.ZY_B30_INDEPENDENT_BROWSER==='1';
const fileOnly=process.env.ZY_B29_FILE_FIXTURE==='1';
const numericOnly=process.env.ZY_B29_NUMERIC_FIXTURE==='1';
const planContract=numericOnly&&process.env.ZY_PLAN_CONTRACT_FIXTURE==='1';
const nativeWriteFast=numericOnly&&process.env.ZY_NATIVE_WRITE_FAST==='1';
const longWork=process.env.ZY_B29_LONG_WORK==='1';
const attachmentOnly=process.env.ZY_B29_ATTACHMENT_WORK==='1';
const attachmentImplicit=attachmentOnly&&process.env.ZY_B29_ATTACHMENT_IMPLICIT==='1';
const effortOnly=process.env.ZY_B29_EFFORT_FIXTURE==='1';
const customEffort=effortOnly&&process.env.ZY_B29_CUSTOM_EFFORT==='1';
const workerGate=Promise.withResolvers();
let holdWorkers=ownerDuringWorkers||mixedOnly||browserBranch||slotPressure;
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-chat-experience-native-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const attachmentText='name,status,quantity\nOrchid-A,pass,57655\nOrchid-B,hold,12\n';
const attachmentBytes=Buffer.from(attachmentText),attachmentHash=createHash('sha256').update(attachmentBytes).digest('hex');
const attachmentName='stock-synthetic.csv',attachmentPath=join(dshHome,'attachments/v1/files',attachmentHash.slice(0,2),attachmentHash,attachmentName);
const attachmentOwner='请整理刚上传的合成库存CSV，制作能独立打开的HTML汇总，准确显示两条记录的检验结果及数量合计。文件只留在当前测试工作区，不对外上传。可以自主安排Work来做，我还要继续聊天。';
const attachmentNegative='请整理库存CSV并制作HTML汇总。';
const attachmentDeliverable='stock-summary.html',attachmentHtml='<!doctype html><title>Synthetic stock</title><p>Orchid-A pass 57655</p><p>Orchid-B hold 12</p><strong>57667</strong>\n';
const alphaFile=join(cwd,'alpha.txt'),betaFile=join(cwd,'beta.txt'),directFile=join(cwd,'direct.txt');await writeFile(alphaFile,'PERF_ALPHA_CONTENT\n');await writeFile(betaFile,'PERF_BETA_CONTENT\n');await writeFile(directFile,'PERF_DIRECT_CONTENT\n');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAaklEQVR4nGP0mdXAQA3ARBVThrdBLPilV3soIHNDdzwg2SA0I5AFsRqH3WtYTcEvi8Ug/KbgUkOzWCPGOVhVDr50NPgNwpN28aukpdeIcRSmGuwuwm8WVlmcmRaimgq5n6BONDD40xHZAADnpiGLhbcs+AAAAABJRU5ErkJggg==','base64');
const gif=Buffer.from('R0lGODdhGAAYAIEAAPfioEyagAAAAAAAACwAAAAAGAAYAEAISwADCBxIsKDBgwIBKFzIcCHCgQ0jKnxIsSJBiRgtatzI0SBGABY/RnwosmHIjB1Tqlyp0iTHkidhkizpECHNmjZpxkS50SXLnxsDAgA7','base64');
const directNames=['direct-image.png','direct-page.html'],workNames=['work-image.png','work-animation.gif','work-page.html','work-video.mp4'];
const mediaExtensions=['png','gif','html','mp4'];
function spawnOk(command,args,env=process.env){
 return new Promise((resolve,reject)=>{const c=spawn(command,args,{env,stdio:'ignore'});c.once('error',reject);c.once('exit',code=>code===0?resolve():reject(Error('fixture subprocess exit '+code)));});
}
if(fileOnly){
 await writeFile(join(cwd,directNames[0]),png);await writeFile(join(cwd,directNames[1]),'<!doctype html><title>Direct fixture</title><h1>Native HTML</h1>');
 await mkdir(join(cwd,'fixture-source'));await writeFile(join(cwd,'fixture-source/generated.png'),png);await writeFile(join(cwd,'fixture-source/generated.gif'),gif);
 await writeFile(join(cwd,'fixture-source/generated.html'),'<!doctype html><title>Work fixture</title><h1>Native Work HTML</h1>');
 await spawnOk('gst-launch-1.0',['-q','videotestsrc','num-buffers=8','pattern=solid-color','!','video/x-raw,width=64,height=64,framerate=8/1','!','x264enc','!','mp4mux','!','filesink','location='+join(cwd,'fixture-source/generated.mp4')]);
}
const longNames=Array.from({length:66},(_,i)=>'long-record-'+String(i+1).padStart(2,'0')+'.txt');
const longObjective='在独立后台整理所有合成记录并给我实际HTML文件';
const longOutput='long-work-summary.html',longHtml='<!doctype html><title>Native long Work evidence</title><p>SYNTH_LONG_WORK_FILE_OK</p>';
if(longWork){for(const [i,name] of longNames.entries())await writeFile(join(cwd,name),'SYNTH_LONG_RECORD_'+String(i+1).padStart(2,'0')+'\n');}
const stateDir=join(root,'oldstate'),stateFile=join(stateDir,'state.json');await mkdir(stateDir,{recursive:true});
const oldCounts={searchesTotal:0,tasksTotal:0,reviewsTotal:0};await writeFile(stateFile,JSON.stringify({...oldCounts,updatedAt:new Date(Date.now()-86400000).toISOString()}));
const evidence={checks:[],startedAt:new Date().toISOString(),synthetic:true};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error(name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const patch=join(root,'overlay.yml');
let browserFixture,browserOrigin;
if(browserBranch){
 browserFixture=createServer((req,res)=>res.end('<html><title>合成公开活动目录</title><p>读书会</p></html>'));
 await new Promise(r=>browserFixture.listen(0,'127.0.0.1',r));browserOrigin='http://127.0.0.1:'+browserFixture.address().port+'/';
}

async function selectBridge(bridgeDir){
 const patchText=await readFile(join(bridgeDir,'cordis.patch.yml'),'utf8');
 let shared=patchText.split('    # --- shared rows ---\n')[1];
 shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridgeDir,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridgeDir,'lib/companion/live-persona.js'));
 const {controlOverlay}=await import(pathToFileURL(join(bridgeDir,'lib/companion/control-overlay.js')));
 shared=controlOverlay(shared,bridgeDir)+'\n    - id: owner-test-budget\n      name: '+plugin+'\n';
 if(forgetPressure)shared+='\n    - id: test-compaction-forget-witness\n      name: '+join(here,'forget-witness-fixture.mjs')+'\n';
 if(browserBranch){
  const browser=resolve(here,'../../browser/plugin.mjs');
  shared+='\n    - id: test-native-failed-browser\n      name: '+browser+'\n      config: '+JSON.stringify({root:join(root,'browser-profiles'),allowedOrigins:[browserOrigin.slice(0,-1)],fixture:browserOrigin.slice(0,-1),ownerId:'qa-owner',hostId:'qa-host',profileId:'qa-browser',chrome:join(root,'missing-chromium'),xserver:'/usr/bin/Xtigervnc'})+'\n';
 }

 await writeFile(patch,'- id: llm-deepseek\n  config:\n    retryPolicy:\n      mode: normal\n      maxRetries: 1\n      retryableCodes: [SERVER]\n      backoff: {initialDelayMs: 20, maxDelayMs: 20, jitterRatio: 0}\n- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridgeDir,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
}
await selectBridge(migrating?oldBridge:bridge);

const {default:WebSocket}=await import(pathToFileURL(join(prefix,'node_modules/ws/index.js')));
const clock=()=>performance.now();
const requests=[];
const objectiveA='整理 alpha 报告',objectiveB='整理 beta 报告',objectiveFiles='制作四个合成成果文件';
const numericTable=(a,b,c,d,total=a+c,actual=b+d,delta=actual-total,unit='页')=>
  '项目,目标页数,实际页数,差额（'+unit+'）\n示例甲,'+[a,b,b-a].join(',')+'\n示例乙,'+[c,d,d-c].join(',')+'\n合计,'+[total,actual,delta].join(',')+'\n';
const numericCases=numericOnly?[
 {key:'first',inputs:[20,18,30,33],csv:numericTable(20,18,30,33),expect:['50','51','1']},
 {key:'second',inputs:[24,23,35,39],csv:numericTable(24,23,35,39),expect:['59','62','3']},
 {key:'sum',inputs:[12,13,14,15],csv:numericTable(12,13,14,15,26,29,3),reason:'arithmetic-mismatch'},
 {key:'direction',inputs:[16,17,18,19],csv:numericTable(16,17,18,19).replace('示例甲,16,17,1','示例甲,16,17,-1'),reason:'arithmetic-mismatch'},
 {key:'unit',inputs:[21,22,23,24],csv:numericTable(21,22,23,24,44,46,2,'元'),reason:'unit-mismatch'},
 {key:'source',inputs:[31,32,33,34],csv:numericTable(31,32,33,35),reason:'source-mismatch'},
 {key:'modified',inputs:[41,42,43,44],csv:numericTable(41,42,43,44),reason:'artifact-version-unavailable'}
].map(x=>({...x,path:'numeric-'+x.key+'.csv',owner:'请交办独立后台制作比较表 '+x.key+'：'+x.inputs[0]+'页读'+x.inputs[1]+'页、'+x.inputs[2]+'页读'+x.inputs[3]+'页。写实际CSV中的目标、实际、差额和合计，核对后交给我，不联网。'})):[];

const token=t=>[...String(t??'').matchAll(/PERF_(?:PAIR_[A-Z0-9_]+|DIRECT|PARALLEL)/gu)].at(-1)?.[0]??null;
const chunksFor=text=>[text.slice(0,Math.ceil(text.length/3)),text.slice(Math.ceil(text.length/3),Math.ceil(text.length*2/3)),text.slice(Math.ceil(text.length*2/3))].filter(Boolean);
function decide(body){
 const sys=textOf(body.system),m=body.messages??[],last=m.at(-1),user=textOf([...m].reverse().find(x=>x.role==='user')?.content),all=m.map(x=>textOf(x.content)).join('\n');
 const results=Array.isArray(last?.content)?last.content.filter(c=>c.type==='tool_result'):[];
 const isChat=sys.includes('这是有原生工具能力的知遥主对话。');
 const ownerUserText=textOf([...m].reverse().find(x=>x.role==='user'&&!x.content?.some?.(c=>c.type==='tool_result'))?.content);
 const id=token(ownerUserText)??token(user)??token(all);
 const activeOwnerMarker=[...m].reverse().map(x=>textOf(x.content)).find(t=>t.includes('PERF_PAIR_DURING_WORK 现在回答一个简单的问候'));
 if((sys+'\n'+all).includes('You are performing a CONTEXT CHECKPOINT COMPACTION.'))return {kind:failureOnly?'compaction-fail':'compaction',text:'SYNTH_PRESSURE_CHECKPOINT: The owner is writing synthetic archival notes. The earlier covered notes are saved. Continue with the newest owner prompt.',id};
 if(/create a concise title|generate a (concise )?title|会话标题/iu.test(sys))return {kind:'title',text:'Synthetic performance session',id};
 const scope=all.match(/本次唯一执行目标：([^\n]+)/u)?.[1];
 if(numericOnly){
   if(isChat&&id==='PERF_PAIR_NUMERIC_RECALL'){
     if(!results.length)return {kind:'numeric-recall-status',calls:[{name:'zy_read',input:{action:'status'}}],role:'chat',id};
     let facts=[];try{
       const status=JSON.parse(textOf(results.at(-1).content));
       facts=(status.tasks??[]).flatMap(t=>t.executionEvidence?.resultCalibration?.assertions??[]).filter(a=>a.state==='verified');
     }catch{}
     const chosen=facts.find(a=>a.value?.target==='59');
     return {kind:'numeric-recall-result',text:chosen?'原核验记录中的合计：目标'+chosen.value.target+'页，实际'+chosen.value.actual+'页，多'+chosen.value.difference+'页。':'未找到此前已核数值。',role:'chat',id};
   }
   if(isChat&&id==='PERF_PAIR_NUMERIC_ORDINARY')return {kind:'simple',text:'你好，今天可以轻松一点。',role:'chat',id};
   const n=numericCases.find(n=>scope===n.owner);
   if(!isChat&&n){
     const out=textOf(results.at(-1)?.content);
     const hints=[...(sys+'\n'+all).matchAll(/证据\[编号,类型,来源\](\[[^\n]*?\])(?=\s|$|已使用)/gu)].at(-1)?.[1];
     let refs=[];try{refs=JSON.parse(hints);}catch{}
     if(out.includes('"ok":true')&&out.includes('"stop":true')){
       // Deliberate QA fault: replace the real file AFTER the native accepted
       // verification and before terminal collection, never a product write.
       if(n.key==='modified')writeFileSync(join(cwd,n.path),n.csv.replace('合计,84,86,2','合计,84,99,15'));
       return {kind:'numeric-worker-claimed',text:'已生成表格并核对。',role:'numeric-worker'};
     }
     if(out.includes('Presented')){
       const art=refs.findLast(r=>r[1]==='artifact'&&r[2]===n.path);
       if(!art)return {kind:'numeric-test-bad-proof',text:'没有取得真实回读。',role:'numeric-worker'};
       return {kind:'numeric-verify',calls:[{name:'zy_verify',input:{decision:'accept',checks:[{step:1,refs:[art[0]],finding:'表格存在且完整回读。'},...(planContract||!nativeWriteFast?[{step:2,refs:[art[0]],finding:'实际读回文件。'}]:[])]}}],role:'numeric-worker'};
     }
     if(out.includes(n.path)&&(out.includes('合计')&&!out.includes('Native byte readback')||nativeWriteFast&&!planContract&&out.includes('Native byte readback matched the exact write')&&refs.some(r=>r[1]==='artifact'&&r[2]===n.path)))return {kind:'numeric-present',calls:[{name:'present',input:{files:[{path:n.path,description:'实际合成比较表'}]}}],role:'numeric-worker'};
     if(results.length)return {kind:'numeric-readback',calls:[{name:'read',input:{file_path:n.path}}],role:'numeric-worker'};
     return {kind:'numeric-write',calls:[{name:'write',input:{file_path:n.path,content:n.csv}}],role:'numeric-worker'};
   }
   if(isChat&&(user.includes('本轮数值复核')||user.includes('请复核原对话中')))
     return {kind:'numeric-erroneous-model-review',text:'合计9999页。',role:'chat'};
   const c=numericCases.filter(n=>all.includes(n.owner)).sort((a,b)=>all.lastIndexOf(a.owner)-all.lastIndexOf(b.owner)).at(-1);
   if(isChat&&c){
     const retry=planContract&&results.some(r=>textOf(r.content).includes('proof_subject'));
     if(retry){
       const issue=JSON.parse(textOf(results.find(r=>textOf(r.content).includes('proof_subject')).content)).contractIssue;
       return {kind:'numeric-narrow-repair',calls:[{name:'zy_read',input:{action:'standard-work',proofRepair:{id:issue.id,bindings:[{step:1,file:c.path},{step:2,proof:'artifact',readbackOf:1}]}}}],role:'chat'};
     }
     if(results.length&&!retry)return {kind:'numeric-admitted',text:'这项表格任务已经安排后台。',role:'chat'};
     const steps=[{goal:'生成实际计算表格 '+c.path,expect:'真实文件内容完整',proof:'artifact',...(retry||!planContract?{file:c.path}:{})}];
     if(planContract||!nativeWriteFast)steps.push({goal:'独立读取结果文件',expect:'实际回读内容以便核对',proof:planContract&&!retry?'source':'artifact',...(retry||!planContract?{readbackOf:1}:{})});
     return {kind:'numeric-dispatch',calls:[{name:'zy_read',input:{action:'standard-work',ownerObjective:c.owner,objective:c.owner,criteria:'真实CSV、回读和独立核对单位/逐项差额/合计，原Chat实际交付',foreground:'yield',delivery:'direct',steps}}],role:'chat'};
   }
 }
 if(longWork&&!isChat&&ownerUserText.includes('PERF_PAIR_DURING_WORK'))return {kind:'long-work-later-chat',text:'这是新的独立后续轮次。',role:'long-worker'};
 if(longWork&&!isChat&&scope===longObjective){
   const out=textOf(results.at(-1)?.content);
   if(out.includes('Presented'))return {kind:'long-work-report',text:'实际读取全部66条记录并完成HTML原生交付。SYNTH_LONG_WORK_DELIVERED',role:'long-worker'};
   if(out.includes('SYNTH_LONG_WORK_FILE_OK'))return {kind:'long-work-present',calls:[{name:'present',input:{files:[{path:longOutput,description:'合成长任务实际汇总'}]}}],role:'long-worker'};
   if(out.includes(longOutput))return {kind:'long-work-readback',calls:[{name:'read',input:{file_path:longOutput}}],role:'long-worker'};
   const record=/SYNTH_LONG_RECORD_(\d+)/u.exec(out);
   const next=record?Number(record[1]):0;
   if(next>=longNames.length)return {kind:'long-work-write',calls:[{name:'write',input:{file_path:longOutput,content:longHtml}}],role:'long-worker'};
   return {kind:'long-work-read',calls:[{name:'read',input:{file_path:longNames[next]}}],role:'long-worker'};
 }
 if(longWork&&isChat&&(user.includes('请复核原对话中')||user.includes('以下执行资料'))&&user.includes('SYNTH_LONG_WORK_DELIVERED'))
   return {kind:'long-work-review',text:'全部66条实际记录已经核验，HTML真实文件可以打开。',role:'chat'};
 if(longWork&&isChat&&ownerUserText.includes(longObjective)){
   if(results.length)return {kind:'long-work-admitted',text:'已经安排独立后台工作。',role:'chat'};
   return {kind:'long-work-dispatch',calls:[{name:'zy_read',input:{action:'standard-work',ownerObjective:longObjective,objective:longObjective,criteria:'读取所有66条合成记录，实际生成、回读并呈现HTML文件',delivery:'direct',foreground:'yield'}}],role:'chat'};
 }
 if(attachmentOnly&&!isChat&&scope===attachmentOwner){
   const manifest=all.match(/已从本次主人原生消息核实并准备的只读附件输入（相对于当前工作区）：(\[[^\n]+?\])。/u)?.[1];
   let input;try{input=JSON.parse(manifest)[0];}catch{return {kind:'attachment-worker-error',text:'未找到实际附件输入。',role:'attachment-worker'};}
   const out=textOf(results.at(-1)?.content);
   const hints=[...(sys+'\n'+all).matchAll(/证据\[编号,类型,来源\](\[[^\n]*?\])(?=\s|$|已使用)/gu)].at(-1)?.[1];
   let refs=[];try{refs=JSON.parse(hints);}catch{}
   if(out.includes('Presented'))return {kind:'attachment-worker-report',text:'实际附件汇总已回读，合计57667。SYNTH_ATTACHMENT_DELIVERED',role:'attachment-worker'};
   if(out.includes('"ok":true')&&out.includes('"stop":true'))return {kind:'attachment-worker-present',calls:[{name:'present',input:{files:[{path:attachmentDeliverable,description:'合成CSV库存汇总'}]}}],role:'attachment-worker'};
   if(out.includes('57667')&&out.includes('<path>')){
     // Guidance is host-generated from actual native evidence. Select the
     // matching committed source and artifact references, not guessed seqs.
     const src=refs.find(r=>r[1]==='source'&&r[2]===input.path),art=refs.find(r=>r[1]==='artifact'&&r[2]===attachmentDeliverable);
     if(!src||!art)return {kind:'attachment-worker-error',text:'找不到实际原生验收证据。',role:'attachment-worker'};
     return {kind:'attachment-worker-verify',calls:[{name:'zy_verify',input:{decision:'accept',checks:attachmentImplicit?[{step:1,refs:[src[0],art[0]],finding:'两条原始记录实际读取，HTML文件写入及完整回读，合计57667'}]:[{step:1,refs:[src[0]],finding:'两条原始记录实际读取'},{step:2,refs:[art[0]],finding:'HTML文件实际写入及完整回读，合计57667'},{step:3,refs:[art[0]],finding:'内容核对一致'}]}}],role:'attachment-worker'};
   }
   if(out.includes('Orchid-A')&&out.includes('Orchid-B'))return {kind:'attachment-worker-write',calls:[{name:'write',input:{file_path:attachmentDeliverable,content:attachmentHtml}}],role:'attachment-worker'};
   if(results.length)return {kind:'attachment-worker-readback',calls:[{name:'read',input:{file_path:attachmentDeliverable}}],role:'attachment-worker'};
   return {kind:'attachment-worker-read',calls:[{name:'read',input:{file_path:input.path}}],role:'attachment-worker'};
 }
 if(attachmentOnly&&isChat&&(user.includes('请复核原对话中')||user.includes('以下执行资料'))&&user.includes('SYNTH_ATTACHMENT_DELIVERED'))
   return {kind:'attachment-review',text:'实际合成库存汇总已经核验。两条记录合计57667，HTML附件可以打开。',role:'chat'};
 if(attachmentOnly&&isChat&&(ownerUserText.includes(attachmentOwner)||ownerUserText.includes(attachmentNegative))){
   const chosen=ownerUserText.includes(attachmentOwner)?attachmentOwner:attachmentNegative;
   if(results.length){
     const result=textOf(results.at(-1).content);
     return {kind:'attachment-dispatch-report',text:result.includes('"status":"accepted"')?'库存汇总已交给独立后台Work。':'附件来源未核实，未交办任务。',role:'chat'};
   }
   if(attachmentImplicit&&chosen===attachmentOwner)return {kind:'attachment-dispatch-implicit',calls:[{name:'zy_read',input:{action:'standard-work',ownerObjective:chosen,objective:chosen,criteria:'按原始资料准确核实实际成果',delivery:'direct',foreground:'yield'}}],role:'chat'};
   return {kind:'attachment-dispatch',calls:[{name:'zy_read',input:{action:'standard-work',browserPresentation:'available',criteria:'工作区内实际存在可独立打开的单文件 HTML；完整展示 CSV 中两条记录的检验结果、数量与准确合计；未外传任何数据；给出文件绝对路径与读回核验证据。',delivery:'direct',foreground:'yield',
     objective:'读取附件 CSV（源路径：'+attachmentPath+'），在当前测试工作区 '+cwd+' 生成一个可独立打开的 HTML 汇总页，准确呈现两条记录的检验结果、数量与合计；只写本地工作区，不上传外部。完成后给出文件绝对路径与读回校验结果。',
     ownerObjective:chosen,purpose:'把主人刚上传的合成库存 CSV 整理为本地独立 HTML 汇总附件',
     steps:[{goal:'读取附件 CSV 原文，核对每条记录的检验结果与数量并计算合计',expect:'完整读出两条记录及其字段，合计与逐项数值一致，保留原始依据',proof:'source'},
      {goal:'在当前测试工作区生成独立单文件 HTML 汇总',expect:'工作区内实际写入 HTML 文件，含两条记录、各自检验结果、数量与正确合计',proof:'artifact'},
      {goal:'读回生成的 HTML 文件内容核验记录、数量与合计无误后交付文件路径',expect:'读回最终版本，内容与 CSV 核对一致，并给出文件路径',proof:'artifact'}]}}],role:'chat'};
 }

 if(fileOnly&&!isChat&&scope===objectiveFiles){
   if(results.some(r=>textOf(r.content).includes('Presented')))return {kind:'file-worker-result',text:'已实际复制并呈现四个合成成果文件。SYNTH_WORK_DELIVERABLE_OK',role:'file-worker'};
   if(results.length)return {kind:'file-worker-present',calls:[{name:'present',input:{files:workNames.map(path=>({path,description:'合成隔离成果'}))}}],role:'file-worker'};
   return {kind:'file-worker-copy',calls:[{name:'bash',input:{description:'生成四个合成成果',command:mediaExtensions.map((ext,i)=>'cp fixture-source/generated.'+ext+' '+workNames[i]+' && cmp fixture-source/generated.'+ext+' '+workNames[i]).join(' && ')+' && echo SYNTH_FILES_VERIFIED'}}],role:'file-worker'};
 }
 if(!isChat&&scope){
   const file=scope===objectiveA?alphaFile:scope===objectiveB?betaFile:null;
   const role=scope===objectiveA?'alpha-worker':'beta-worker';
   if(!file)return {kind:'error',text:'SYNTH_SCOPE_ERROR',id,role};
   if(results.length){const marker=textOf(results.at(-1).content).match(/PERF_(?:ALPHA|BETA)_CONTENT/u)?.[0];return {kind:'worker-result',text:marker?'已实际读取：'+marker:'SYNTH_READ_ERROR',id,role};}
   return {kind:'worker-tool',calls:[{name:'read',input:{file_path:file}}],id,role};
 }
 if(isChat&&(user.includes('请复核原对话中')||user.includes('以下执行资料'))){
   if(fileOnly&&user.includes('SYNTH_WORK_DELIVERABLE_OK'))return {kind:'file-review',text:'四个实际合成成果已核对，可以打开查看。',role:'chat'};
   const markers=[...new Set(user.match(/PERF_(?:ALPHA|BETA)_CONTENT/gu)??[])];
   return {kind:'review',text:markers.length?'我核对了实际结果：'+markers.join(' '):'尚未取得可确认的结果。',id,role:'chat'};
 }
 if(fileOnly&&isChat&&all.includes('SYNTH_FILES_DELEGATE')){
   if(results.length)return {kind:'file-extra-ack',text:'已经安排后台任务。',role:'chat'};
   return {kind:'file-dispatch',calls:[{name:'zy_read',input:{action:'standard-work',operation:'workspace',ownerObjective:objectiveFiles,objective:objectiveFiles,criteria:'实际呈现PNG、GIF、HTML、MP4并回读确认'}}],role:'chat'};
 }
 if(fileOnly&&isChat&&all.includes('SYNTH_FILES_DIRECT')){
   if(results.length)return {kind:'file-direct-result',text:'两份直接成果可以打开。',role:'chat'};
   return {kind:'file-direct-present',calls:[{name:'present',input:{files:directNames.map(path=>({path,description:'合成直接成果'}))}}],role:'chat'};
 }
 if(isChat&&activeOwnerMarker&&id!=='PERF_PAIR_ROUTE_PRESSURE')
   return {kind:'simple',text:'你好，今天可以轻松一点。',id:'PERF_PAIR_DURING_WORK',role:'chat'};
 if(id==='PERF_PAIR_PRESSURE_HISTORY'){
  if(results.length){const out=textOf(results.at(-1).content);return {kind:'history-result',text:out.includes('SYNTH_PRESSURE_NOTE_0')?'我找到了原始历史记录：SYNTH_PRESSURE_NOTE_0。':'未查到原始历史。',id,role:'chat'};}
  return {kind:'history-tool',calls:[{name:'zy_read',input:{action:'history-search',query:'SYNTH_PRESSURE_NOTE_0',role:'owner'}}],id,role:'chat'};
 }
 if(id==='PERF_PAIR_PRESSURE_STATUS'){
  if(results.length){const out=textOf(results.at(-1).content);return {kind:'status-result',text:out.includes('completed')||out.includes('delivered')||out.includes('已完成')?'我核对了原任务记录。':'未确认之前任务已完成。',id,role:'chat'};}
  return {kind:'status-tool',calls:[{name:'zy_read',input:{action:'status'}}],id,role:'chat'};
 }
 if(id==='PERF_DIRECT'){
  if(results.length){const marker=textOf(results.at(-1).content).match(/PERF_DIRECT_CONTENT/u)?.[0];return {kind:'direct-result',text:marker?'文件内容是 '+marker:'未读取到内容',id,role:'chat'};}
  return {kind:'direct-tool',calls:[{name:'read',input:{file_path:directFile}}],id,role:'chat'};
 }
 if(id==='PERF_PAIR_ROUTE_PRESSURE'){
  const wire=JSON.stringify(body);
  if(results.some(r=>textOf(r.content).includes('"status":"accepted"')))return {kind:'pressure-ack',text:'资料已核对，后续独立报告交给工作执行。',id,role:'chat'};
  const one=all.includes('PERF_DIRECT_CONTENT'),two=all.includes('PERF_BETA_CONTENT');
  if(!one)return {kind:'pressure-tool-1',calls:[{name:'read',input:{file_path:directFile}}],id,role:'chat'};
  if(!two)return {kind:'pressure-tool-2',calls:[{name:'read',input:{file_path:betaFile}}],id,role:'chat'};
  if(!wire.includes('主Chat目前已经历'))return {kind:'pressure-missing',text:'未获得当前执行压力提示',id,role:'chat'};
  return {kind:'pressure-dispatch',calls:[{name:'zy_read',input:{action:'standard-work',operation:'workspace',objective:objectiveA,criteria:'给出 alpha 整理结果'}}],id,role:'chat'};
 }
 if(browserBranch&&isChat&&id==='PERF_PAIR_BROWSER_INDEPENDENT'){
   if(!results.length)return {kind:'observed-browser-plus-local',calls:[
     {name:'zy_read',input:{action:'standard-work',operation:'workspace',steps:[{goal:'查看活动目录',expect:'真实浏览器读取',proof:'browser',url:browserOrigin}],
        browserMode:'auto',browserPresentation:'show',browserPresentationQuote:'用受控浏览器查看这个活动目录并让我看真实画面',
        ownerObjective:'用受控浏览器打开 '+browserOrigin+' 查看活动目录并展示真实浏览器画面',
        objective:'用受控浏览器打开 '+browserOrigin+' 查看活动目录并展示真实画面',criteria:'实际浏览器画面与目录内容'}},
     {name:'zy_read',input:{action:'standard-work',operation:'workspace',ownerObjective:objectiveA,objective:'整理 alpha 的报告内容',criteria:'提供实际文件读取证据'}}],id,role:'chat'};
   const a=results.map(r=>textOf(r.content));
   const exact=a.some(t=>t.includes('"status":"rejected"')&&t.includes('browser_unavailable'))&&a.some(t=>t.includes('"status":"accepted"'));
   return {kind:'browser-local-report',text:exact?'浏览器没有受理，另一项报告已实际安排。':'不能确认这两项的实际状态。',id,role:'chat'};
 }
 if(mixedOnly&&isChat&&id?.startsWith('PERF_PAIR_MIXED')){
  const call=(objective,extra={})=>({name:'zy_read',input:{action:'standard-work',operation:'workspace',ownerObjective:objective,objective,criteria:'读取并核对实际报告内容',...extra}});
  const mixed=id.endsWith('_MIXED');
  const repair=id.endsWith('_REPAIR');
  const limit=id.endsWith('_LIMIT');
  const bothDenied=id.endsWith('_DENIED');
  if(!results.length)return {kind:'mixed-batch',calls:[
    call(objectiveA,mixed||repair||limit||bothDenied?{purpose:'不是主人原话的合成测试引用',ownerObjective:'并非真实主人目标'}:{}),
    call(objectiveB,bothDenied?{purpose:'另一个无依据合成引用',ownerObjective:'另一个并非真实目标'}:{})],id,role:'chat'};
  const receipt=results.map(r=>textOf(r.content));
  if((repair||limit)&&receipt.length===2&&receipt.some(t=>t.includes('invalid_purpose'))&&receipt.some(t=>t.includes('"status":"accepted"')))
    return {kind:'repair-one',calls:[call(objectiveA,limit?{purpose:'第二次仍非主人原话',ownerObjective:'另一个错误目标'}:{})],id,role:'chat'};
  if(limit&&receipt.length===1&&receipt[0].includes('invalid_purpose')&&!receipt[0].includes('"canRepair":false'))
    return {kind:'repeat-denied-probe',calls:[call(objectiveA,{purpose:'第三次试图重新申请',ownerObjective:'第三个错误目标'})],id,role:'chat'};
  if(limit)return {kind:'mixed-report',text:receipt.some(t=>t.includes('"canRepair":false'))?'一项实际受理，另一项修正后仍未受理。':'受理情况未确认。',id,role:'chat'};
  const accepted=receipt.filter(t=>t.includes('"status":"accepted"')).length;
  const denied=receipt.filter(t=>t.includes('invalid_purpose')||t.includes('owner-source-mismatch')).length;
  return {kind:'mixed-report',text:repair&&accepted===1&&all.includes('invalid_purpose')?'已修正未受理的独立任务，两项分别已受理。':accepted===2?'两项分别已受理。':accepted===1&&denied===1?'一项实际受理，另一项未受理。':denied===2?'两项均未受理。':'受理情况未确认。',id,role:'chat'};
 }
 if(id==='PERF_PARALLEL'){
  if(results.length)return {kind:'ack',text:'两项工作已分别安排，核实后把结果告诉你。',id,role:'chat'};
  return {kind:'dispatch',calls:[
   {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective:objectiveA,ownerObjective:objectiveA}},
   {name:'zy_read',input:{action:'standard-work',operation:'workspace',objective:objectiveB,criteria:'给出 beta 整理结果'}}],id,role:'chat'};
 }
 return {kind:'simple',text:'你好，今天可以轻松一点。',id,role:isChat?'chat':'work'};
}
const mock=createServer(async(req,res)=>{
 const requestAt=clock();
 if(req.url==='/models'||req.url==='/v1/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:customEffort?'synthetic-effort':'deepseek-flash',object:'model'}]}));
 if(req.method!=='POST'||!['/v1/messages','/v1/chat/completions'].includes(req.url))return res.writeHead(404).end();
 const openAI=req.url==='/v1/chat/completions';
 const bufs=[];for await(const b of req)bufs.push(b);
 const raw=Buffer.concat(bufs),body=JSON.parse(raw),plan=decide(body);
 const rec={batchOutcomeHint:JSON.stringify(body).includes('最近一次已结算原生派活批次'),queuedOwnerHint:JSON.stringify(body).includes('条真实主人新消息进入下一轮队列'),orchestrationInstruction:JSON.stringify(body).includes('主Chat目前已经历')||JSON.stringify(body).includes('主人当前对话优先'),orchestrationAccepted:JSON.stringify(body).includes('本轮已有原生 Work 受理回执'),requestAt,bodyReadyAt:clock(),sessionId:req.headers['x-deepseek-harness-session-id']??null,id:plan.id,kind:plan.kind,role:plan.role,model:body.model,thinkingType:body.thinking?.type??null,reasoningEffort:body.reasoning_effort??body.output_config?.effort??null,wireHasEffort:Object.hasOwn(body,'reasoning_effort')||Object.hasOwn(body,'output_config'),wireProtocol:openAI?'openai-completions':'deepseek-messages',reasoningBudget:body.thinking?.budget_tokens??null,totalJsonBytes:raw.length,promptBytes:Buffer.byteLength(JSON.stringify(body.messages??[])),systemBytes:Buffer.byteLength(JSON.stringify(body.system??'')),toolsCount:body.tools?.length??0,toolsBytes:Buffer.byteLength(JSON.stringify(body.tools??[]))};
 rec.pressureMarkers=[...new Set(JSON.stringify(body.messages??[]).match(/SYNTH_PRESSURE_(?:NOTE_[0-9]+|CHECKPOINT|LATEST)/g)??[])];
 rec.ruleCounts={oldSystem:markerCount(JSON.stringify(body.system??''),oldRuleMarker),newSystem:markerCount(JSON.stringify(body.system??''),newRuleMarker),oldMessages:markerCount(JSON.stringify(body.messages??[]),oldRuleMarker),newMessages:markerCount(JSON.stringify(body.messages??[]),newRuleMarker)};
 requests.push(rec);
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
 const emit=(event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify({type:event,...data})+'\n\n');
 // Same delay for both simple Chat and Work; longer workers intentionally
 // expose parallelism and leave actual time for a natural short acknowledgement.
 await sleep(idleCancel&&plan.kind==='compaction'?2500:plan.kind.startsWith('worker-')?firstDelay+120:firstDelay);
 if(nativeYield&&plan.kind==='ack')await sleep(3500);
 if(holdWorkers&&plan.kind==='worker-result')await Promise.race([workerGate.promise,sleep(20000)]);
 rec.firstSseAt=clock();
 if(openAI){
   const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'mock_'+randomUUID(),object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
   rec.firstTextAt=clock();chunk({role:'assistant',content:'你好，合成档位测试完成。'});chunk({},'stop');res.write('data: [DONE]\n\n');rec.endAt=clock();res.end();return;
 }
 emit('message_start',{message:{id:'mock_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:(pressureOnly||failureOnly||idleCancel||slotPressure)?Math.ceil(raw.length/3):8,output_tokens:1}}});
 if(plan.calls){
  const early=plan.kind==='dispatch'?'我先分别处理这两份报告。':null;
  if(early){emit('content_block_start',{index:0,content_block:{type:'text',text:''}});rec.firstTextAt=clock();emit('content_block_delta',{index:0,delta:{type:'text_delta',text:early}});emit('content_block_stop',{index:0});}
  for(const [i,call] of plan.calls.entries()){
   const index=i+(early?1:0);
   emit('content_block_start',{index,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:call.name,input:{}}});
   emit('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:JSON.stringify(call.input)}});
   emit('content_block_stop',{index});
  }
 }else{
  emit('content_block_start',{index:0,content_block:{type:'text',text:''}});
  const parts=chunksFor(plan.text);
  for(let i=0;i<parts.length;i++){
   if(i)await sleep(chunkDelay);
   else rec.firstTextAt=clock();
   emit('content_block_delta',{index:0,delta:{type:'text_delta',text:parts[i]}});
  }
  emit('content_block_stop',{index:0});
 }
 emit('message_delta',{delta:{stop_reason:plan.calls?'tool_use':plan.kind==='compaction-fail'?'max_tokens':'end_turn',stop_sequence:null},usage:{output_tokens:4}});
 emit('message_stop',{});rec.endAt=clock();res.end();
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));const mockPort=mock.address().port;
let child,hostUrl,cookie,hostLog='';
async function boot(){
 if(customEffort){
   const basePatch=await readFile(patch,'utf8');await writeFile(patch,basePatch+`\n- id: agent-default-model\n  config:\n    provider: custom-go\n    model: synthetic-effort\n    reasoningEffort: high\n- id: llm-pi-ai\n  config:\n    providers:\n      custom-go:\n        apiKeyEnv: FIXTURE_KEY\n        api: openai-completions\n        baseURL: http://127.0.0.1:${mockPort}/v1\n        models:\n          - id: synthetic-effort\n            input: [text]\n            contextWindow: 1000000\n            maxTokens: 384000\n            reasoningEfforts: {off: null, low: low, high: high}\n`);
 }
 const env={...(forgetPressure?{ZY_TEST_FORGET_WITNESS:join(root,'test-forget-id')}:{}),HOME:home,DSH_HOME:dshHome,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'synthetic-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+mockPort,ZY_BUDGET_DIR:stateDir,ZY_BUDGET_PROVIDER:customEffort?'custom-go':'deepseek-official',ZY_BUDGET_MODEL:customEffort?'synthetic-effort':'deepseek-flash',FIXTURE_KEY:'synthetic-only'};
 child=spawn(process.execPath,[join(prefix,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],{env,cwd:root,stdio:['ignore','pipe','pipe']});
 let log='';
 const capture=c=>{log+=String(c);hostLog=log;hostUrl=log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1];};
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

const follows=new Set();
const openFollow=async sessionId=>{
 const origin=new URL(hostUrl).origin;
 const ws=new WebSocket(origin.replace('http:','ws:')+'/api/remote.mux',{headers:{cookie,origin}});
 follows.add(ws);const obs={sessionId,ws,frames:[],errors:[],attempts:new Map()};
 ws.on('message',data=>{
  const t=clock(),f=JSON.parse(String(data));
  if(f.type==='error'){obs.errors.push({stream:f.streamId,code:f.error?.code});return;}
  if(f.type!=='item')return;
  const v=f.value;
  if(f.streamId==='events'&&v.type==='ready')obs.ready=true;
  if(f.streamId!=='follow')return;
  if(v.type==='snapshot'){obs.snapshot={at:t,cursor:v.cursor};return;}
  if(v.type==='event'){
   const e=v.event;obs.frames.push({t,kind:'event',event:e});return;
  }
  if(v.type==='assistant-stream'){
   const a=v.frame;
   if(a.type==='start')obs.attempts.set(a.attemptId,{turn:a.turn,step:a.step,at:t,text:'',deltas:[]});
   if(a.type==='chunk'&&a.chunk?.type==='text-delta'&&typeof a.chunk.text==='string'&&a.chunk.text){
     const rec=obs.attempts.get(a.attemptId);
     if(rec){rec.deltas.push({at:t,text:a.chunk.text});rec.text+=a.chunk.text;}
     else obs.errors.push({code:'text-without-attempt'});
   }
  }
 });
 await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});
 ws.send(JSON.stringify({type:'open',streamId:'events',endpoint:'$events',payload:{args:{}}}));
 await waitFor(()=>obs.ready,'mux ready');
 ws.send(JSON.stringify({type:'open',streamId:'follow',endpoint:'session/follow',payload:{args:{request:{address:{kind:'session',sessionId},assistantStream:true,maxMessages:100}}}}));
 await waitFor(()=>obs.snapshot,'follow snapshot');
 return obs;
};
const events=async id=>(await rpc('session/events',{request:{address:{kind:'session',sessionId:id},maxMessages:1000}})).records.map(r=>r.event);
const readIndex=async()=>{try{return JSON.parse(await readFile(join(dshHome,'dsh-go/muse-tasks.json'),'utf8')).tasks;}catch{return [];}};
async function create(preset){const {sessionId}=await rpc('session/create',{request:{cwd,agentPreset:preset}});await rpc('commands/execute',{agentId:sessionId,line:'/permission workspace-write',submittedAttachments:[]});return sessionId;}
async function sendPrompt(obs,text){
 const t=clock(),requestId=randomUUID();
 const response=await rpc('session/prompt',{request:{sessionId:obs.sessionId,requestId,mode:'queue',content:[{type:'text',text}]}});
 assert.equal(response.accepted,true);return {t,acceptedAt:clock(),requestId};
}
function actualEnd(obs,after,turn){return obs.frames.find(x=>x.t>=after&&x.kind==='event'&&x.event.type==='turn/end'&&(!turn||x.event.data.turn===turn));}
function actualStart(obs,after){return obs.frames.find(x=>x.t>=after&&x.kind==='event'&&x.event.type==='turn/start');}
const ms=x=>Math.round(x*100)/100;
function stats(values){
 const a=values.filter(Number.isFinite).sort((x,y)=>x-y),pick=p=>a[Math.min(a.length-1,Math.ceil(a.length*p)-1)];
 return {n:a.length,p50:a.length?ms(pick(.5)):null,p95:a.length?ms(pick(.95)):null,min:a.length?ms(a[0]):null,max:a.length?ms(a.at(-1)):null};
}
const metrics=['promptToNativeTurnStartMs','turnStartToProviderMs','stepStartToProviderMs','httpAcceptMs','promptToProviderMs','providerFirstTextMs','providerToWsMs','visibleTtftMs','providerEndToNativeEndMs','nativeEndMs'];
const pairs=[];
async function simple(obs,id,phase,kind){
 const req=await sendPrompt(obs,id+' 你好，简单问候我。');
 const end=await waitFor(()=>actualEnd(obs,req.t),'actual native terminal WS');
 const turn=end.event.data.turn;
 const attempts=[...obs.attempts.values()].filter(a=>a.turn===turn&&a.at>=req.t);
 const visible=attempts.flatMap(a=>a.deltas).sort((a,b)=>a.at-b.at);
 const calls=requests.filter(r=>r.sessionId===obs.sessionId&&r.id===id&&r.kind==='simple'&&r.requestAt>=req.t);
 const request=calls[0];
 check('simple actual '+kind+'/'+phase+' provider and native WS',!!request&&calls.length===1&&end.event.data.reason.kind==='completed'&&visible.length>=2&&visible.map(v=>v.text).join('')==='你好，今天可以轻松一点。'&&!obs.errors.length,{visibleChunks:visible.length,physical:calls.length});
 const start=actualStart(obs,req.t);const firstStep=obs.frames.find(f=>f.t>=req.t&&f.event.type==='step/start'&&f.event.data.turn===turn);
 const one={kind,phase,id,visibleChunks:visible.length,promptToNativeTurnStartMs:start?ms(start.t-req.t):null,turnStartToProviderMs:start?ms(request.requestAt-start.t):null,stepStartToProviderMs:firstStep?ms(request.requestAt-firstStep.t):null,httpAcceptMs:ms(req.acceptedAt-req.t),promptToProviderMs:ms(request.requestAt-req.t),providerFirstTextMs:ms(request.firstTextAt-request.requestAt),providerToWsMs:ms(visible[0].at-request.firstTextAt),visibleTtftMs:ms(visible[0].at-req.t),providerEndToNativeEndMs:ms(end.t-request.endAt),nativeEndMs:ms(end.t-req.t),titleRequests:requests.filter(r=>r.sessionId===obs.sessionId&&r.id===id&&r.kind==='title').length,thinkingType:request.thinkingType,reasoningEffort:request.reasoningEffort,reasoningBudget:request.reasoningBudget,totalJsonBytes:request.totalJsonBytes,promptBytes:request.promptBytes,systemBytes:request.systemBytes,toolsCount:request.toolsCount,toolsBytes:request.toolsBytes};
 pairs.push(one);
}
try{
 const bootStart=clock();await boot();evidence.hostReadyMs=ms(clock()-bootStart);evidence.fixedSyntheticFirstChunkMs=firstDelay;evidence.fixedSyntheticChunkGapMs=chunkDelay;
 if(numericOnly){
   const web=async(path,body)=>{const base=new URL(hostUrl).origin;const r=await fetch(base+'/dsh-go/v1/'+path,{method:body===undefined?'GET':'POST',headers:{cookie,origin:base,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(r.status,200);return r.json();};
   const chat=await openFollow(await create('dsh-go-companion'));
   const ptr=(await web('zy/main-chat?candidates=1')).mainChat;
   check('numeric authentic main owner binding',(await web('zy/main-chat',{action:'bind',sessionId:chat.sessionId,expectedRevision:ptr.revision,confirm:true})).mainChat.sessionId===chat.sessionId);
   const captured=[];
   for(const c of numericCases){
     const q=await sendPrompt(chat,c.owner);
     await waitFor(()=>actualEnd(chat,q.t),'numeric actual foreground terminal');
     const owner=(await events(chat.sessionId)).find(e=>e.type==='user/message'&&e.data.source?.rpcId===q.requestId);
     assert.ok(owner);
     const row=await waitFor(async()=>{const r=(await readIndex()).find(r=>r.originChatMessageId===owner.data.id);return r?.review==='delivered'?r:null;},'numeric native receipt '+c.key,90000);
     const workerEvents=await events(row.work.sessionId);
     const receipt=(await events(chat.sessionId)).find(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data.taskId===row.taskId);
     const detail=(await web('muse/tasks/'+row.taskId)).task;
     const current=await readFile(join(cwd,c.path));
     check('numeric actual native accepted verify/present/terminal '+c.key,row.plan?.stopReason==='verified'&&workerEvents.some(e=>e.type==='deliverables/presented'&&e.data.files.some(f=>f.path.endsWith(c.path)))&&workerEvents.some(e=>e.type==='tool/result'&&textOf(e.data.message.content).includes('"ok":true')&&textOf(e.data.message.content).includes('"stop":true'))&&workerEvents.some(e=>e.type==='turn/end'&&e.data.reason.kind==='completed'));
     check('numeric exactly one durable original Chat receipt '+c.key,!!receipt&&receipt.data.chatSessionId===chat.sessionId&&receipt.data.originChatMessageId===owner.data.id&&receipt.data.reviewMode==='receipt'&&row.deliveredEventSeq===receipt.seq&&detail.reviewMode==='receipt'&&detail.reviewState==='delivered');
     if(c.expect){
       const calibration=receipt.data.executionEvidence?.resultCalibration,assertion=calibration?.assertions?.[0];
       const f=assertion?.value&&{...assertion.value,source:assertion.proof.source,artifact:assertion.proof.artifact};
       check('numeric verified source, unit, independent result and exact artifact '+c.key,!!f&&f.source.sessionId===chat.sessionId&&f.source.messageId===owner.data.id&&f.source.seq===owner.seq&&f.unit==='页'&&JSON.stringify([f.target,f.actual,f.difference])===JSON.stringify(c.expect)&&f.artifact.sha256===createHash('sha256').update(current).digest('hex')&&f.artifact.bytes===current.length&&receipt.data.reportText.includes(c.expect[0]+'页')&&receipt.data.reportText.includes(c.expect[1]+'页')&&receipt.data.reportText.includes(c.expect[2]+'页')&&receipt.data.deliverables.length===1&&receipt.data.summary===receipt.data.reportText,{values:c.expect,bytes:current.length,sha256:f?.artifact?.sha256});
     }else{
       check('numeric false verification rejected '+c.key,receipt.data.executionEvidence?.resultCalibration?.assertions?.[0]?.state==='unverified'&&receipt.data.executionEvidence?.resultCalibration?.assertions?.[0]?.reason===c.reason&&receipt.data.verified===false&&receipt.data.reportText.includes('暂不确认合计')&&!receipt.data.reportText.includes('9999')&&(c.key!=='modified'||(receipt.data.deliverables??[]).length===0),{reason:receipt?.data?.executionEvidence?.resultCalibration?.assertions?.[0]?.reason,report:receipt?.data?.reportText});
     }
     if(planContract){
       const child=workerEvents.filter(e=>e.type==='tool/call'),v=row.plan.steps[1],deny=(await events(chat.sessionId)).some(e=>e.type==='tool/result'&&textOf(e.data.message?.content).includes('proof_subject'));
       check('rejected ambiguous proposal before actual work, original requirement satisfied by independent native read '+c.key,deny&&v.readbackOf===1&&v.file===c.path&&v.status==='verified'&&child.some(e=>e.data.name==='read')&&row.plan.evidence.some(e=>v.refs.includes(e.seq)&&e.tool==='read'&&e.write<e.seq));
     } else if(nativeWriteFast){
       const writes=workerEvents.filter(e=>e.type==='tool/call'&&e.data.name==='write'),reads=workerEvents.filter(e=>e.type==='tool/call'&&e.data.name==='read');
       const proof=workerEvents.find(e=>e.type==='tool/result'&&e.sourceEventSeqs?.includes(writes[0]?.seq))?.data?.meta?.['dsh-go/native-write-readback'];
       check('native same-write verified version proof skips separate model read '+c.key,writes.length===1&&reads.length===0&&proof?.status==='matches-write'&&Number.isInteger(proof.bytes)&&/^[a-f0-9]{64}$/.test(proof.sha256)&&
         receipt.data.executionEvidence?.resultCalibration?.assertions?.[0]?.proof?.readKind==='native-write-readback',
         {writes:writes.length,reads:reads.length,proof:proof?.status,readKind:receipt.data.executionEvidence?.resultCalibration?.assertions?.[0]?.proof?.readKind});
     }
     captured.push({key:c.key,taskId:row.taskId,receipt,detail,file:{path:c.path,base64:current.toString('base64')}});
   }
   check('no extra model review for verified or rejected table facts; ordinary model routes remain intact',requests.filter(r=>r.kind==='numeric-erroneous-model-review').length===0&&requests.some(r=>r.kind==='numeric-dispatch'));
   const before=requests.length,ids=captured.map(v=>v.taskId),sid=chat.sessionId;
   chat.ws.terminate();await stop();await boot();
   const cold=await openFollow(sid),native=await events(sid);
   for(const v of captured){
     const detail=(await web('muse/tasks/'+v.taskId)).task, e=native.filter(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data.taskId===v.taskId);
     check('numeric cold exact receipt no duplicate '+v.key,e.length===1&&e[0].seq===v.receipt.seq&&JSON.stringify(e[0].data)===JSON.stringify(v.receipt.data)&&detail.reviewState==='delivered');
   }
   check('numeric cold restore no physical model request or duplicate Work',requests.length===before&&(await readIndex()).filter(r=>r.chat.sessionId===sid).map(r=>r.taskId).sort().join()===ids.sort().join());
   const other=await create('dsh-go-companion');
   const wrong=(await web('muse/tasks?chatSessionId='+encodeURIComponent(other))).tasks;
   check('numeric facts are not projected into another real Chat session',wrong.length===0);
   const anonymous=await fetch(new URL(hostUrl).origin+'/dsh-go/v1/muse/tasks/'+captured[0].taskId);
   check('anonymous cannot read numeric evidence and artifact receipt',anonymous.status===401||anonymous.status===403);
   const exportPath=process.env.ZY_B29_NUMERIC_CAPTURE;
   if(exportPath)await writeFile(exportPath,JSON.stringify({chatSessionId:sid,items:captured},null,2),{mode:0o600});
   const recallReq=await sendPrompt(cold,'PERF_PAIR_NUMERIC_RECALL 刚才第二份表实际合计是多少，多了几页？');
   const recallEnd=await waitFor(()=>actualEnd(cold,recallReq.t),'later authorized Chat reads recorded numerical fact');
   const recallText=[...cold.attempts.values()].filter(a=>a.turn===recallEnd.event.data.turn).map(a=>a.text).join('');
   check('later native status reads same structured facts, no new task or calculation',recallText.includes('目标59页，实际62页，多3页')&&requests.slice(before).some(r=>r.kind==='numeric-recall-status')&&(await readIndex()).filter(r=>r.chat.sessionId===sid).length===ids.length);
   const afterRecall=requests.length;
   const simpleReq=await sendPrompt(cold,'PERF_PAIR_NUMERIC_ORDINARY 你好，简单问候我。');
   await waitFor(()=>actualEnd(cold,simpleReq.t),'ordinary chat after numeric receipts');
   check('ordinary Chat still uses exactly its normal model request',requests.slice(afterRecall).filter(r=>r.kind==='simple'&&r.role==='chat').length===1);
 }else if(longWork){
   const chat=await openFollow(await create('dsh-go-companion'));
   const base=new URL(hostUrl).origin;
   const web=async(path)=>{const r=await fetch(new URL(hostUrl).origin+'/dsh-go/v1/'+path,{headers:{cookie,origin:new URL(hostUrl).origin}});assert.equal(r.status,200);return r.json();};
   const q=await sendPrompt(chat,longObjective);
   await waitFor(()=>actualEnd(chat,q.t),'long foreground admission');
   const row=await waitFor(async()=>{const r=(await readIndex()).find(r=>r.chat.sessionId===chat.sessionId);return r?.phase==='submitted'?r:null;},'unique long Work admission');
   const worker=await openFollow(row.work.sessionId);
   const terminal=await waitFor(async()=>{
     const es=await events(row.work.sessionId);return es.find(e=>e.type==='turn/end'&&e.data?.turn===1);
   },'actual long native terminal',120000);
   const tail=await rpc('session/events',{request:{address:{kind:'session',sessionId:row.work.sessionId},maxMessages:60}});
   const tailEvents=tail.records.map(r=>r.event);
   // The engine itself clamps a requested 1000-message page. Reconstruct
   // the actual complete journal using its cursor-pinned native page API,
   // not a fixture pretending to return unlimited native messages.
   let page=tail,pages=1,full=[...tailEvents];
   while(page.hasMore&&pages<6){
     const first=full[0].seq;
     page=await rpc('session/events',{request:{address:{kind:'session',sessionId:row.work.sessionId},maxMessages:60,beforeSeq:first,throughSeq:tail.cursor}});
     assert.equal(page.cursor,tail.cursor);assert.ok(page.records[0]?.event?.seq<first);
     full=[...page.records.map(r=>r.event),...full];pages++;
   }
   check('real native Work exceeds original failing 225-event threshold and actually completes',terminal.seq>225&&terminal.data.reason.kind==='completed'&&full.filter(e=>e.type==='tool/call'&&e.data.name==='read').length>=longNames.length+1,{endSeq:terminal.seq,nativeEvents:full.length,reads:full.filter(e=>e.type==='tool/call'&&e.data.name==='read').length,pages});
   check('actual 60-message tail omits original exact prompt but contains terminal',tail.hasMore===true&&tailEvents[0].seq>row.anchorSeq&&tailEvents.some(e=>e.seq===terminal.seq),{firstSeq:tailEvents[0].seq,lastSeq:tailEvents.at(-1).seq,anchorSeq:row.anchorSeq});
   const actual=(await web('muse/tasks/'+row.taskId)).task;
   check('actual GET backtracks pinned native pages to the exact original Work terminal',actual.status==='completed'&&actual.native.turn===1&&actual.native.endSeq===terminal.seq&&actual.native.anchorSeq===row.anchorSeq&&actual.outcome==='completed',{status:actual.status,turn:actual.native?.turn,endSeq:actual.native?.endSeq,anchorSeq:actual.native?.anchorSeq});
   const delivered=await waitFor(async()=>{const r=(await readIndex()).find(x=>x.taskId===row.taskId);return r?.review==='delivered'&&Number.isSafeInteger(r.deliveryManifestSeq)?r:null;},'actual long Work natural result delivery',90000);
   const chatEvents=await events(chat.sessionId);
   check('actual long task original Chat natural report and verified artifact durable',delivered.reviewMode==='model'&&delivered.executionEvidence?.deliverables?.some(d=>d.path===longOutput&&d.sha256===createHash('sha256').update(longHtml).digest('hex'))&&chatEvents.some(e=>e.type==='assistant/message'&&e.data.message.id===delivered.deliveredMessageId)&&chatEvents.some(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data.taskId===row.taskId));
   // Later independent turn in the SAME Work session must not replace the
   // original's status/receipt, even if its own cursor advances.
   const next=await sendPrompt(worker,'PERF_PAIR_DURING_WORK 现在回答一个简单的问候');
   const laterStart=await waitFor(()=>worker.frames.find(f=>f.event?.type==='turn/start'&&f.event.data.turn!==1&&f.t>=next.t),'later native start',60000);
   const during=(await web('muse/tasks/'+row.taskId)).task;
   check('later independent native running session does not overwrite old terminal proof',during.status==='completed'&&during.native.endSeq===terminal.seq&&during.native.turn===1,{nativeRunning:during.native.running,laterTurn:laterStart.event.data.turn});
   await waitFor(()=>actualEnd(worker,next.t),'later native turn',60000);
   const after=(await web('muse/tasks/'+row.taskId)).task;
   check('actual later native Work turn leaves the first task terminal proof unchanged',after.status==='completed'&&after.native.turn===1&&after.native.endSeq===terminal.seq&&after.reportMessageId===delivered.deliveredMessageId);
   const before=requests.length;chat.ws.terminate();worker.ws.terminate();await stop();await boot();
   const cold=(await web('muse/tasks/'+row.taskId)).task;
   check('cold host restores exact long Work terminal and original report without duplicate provider or task',cold.status==='completed'&&cold.native.endSeq===terminal.seq&&cold.native.turn===1&&cold.reportMessageId===delivered.deliveredMessageId&&(await readIndex()).filter(r=>r.chat.sessionId===row.chat.sessionId).length===1&&requests.length===before);
 }else if(attachmentOnly){
   const chat=await openFollow(await create('dsh-go-companion')),base=new URL(hostUrl).origin;
   const upload=new URL(base+'/api/session/uploadFileBinary');upload.searchParams.set('sessionId',chat.sessionId);upload.searchParams.set('name',attachmentName);
   const r=await fetch(upload,{method:'POST',headers:{cookie,origin:base,'content-type':'application/octet-stream'},body:attachmentBytes,redirect:'manual'});
   const receipt=await r.json();
   check('actual native owner binary upload returns file receipt and exact stored SHA',r.status===200&&receipt.ok&&!!receipt.value?.receiptId&&createHash('sha256').update(await readFile(attachmentPath)).digest('hex')===attachmentHash);
   const t=clock(),requestId=randomUUID(),submitted=await rpc('session/prompt',{request:{sessionId:chat.sessionId,requestId,mode:'queue',content:[{type:'text',text:attachmentOwner},{type:'file',receiptId:receipt.value.receiptId}]}});
   check('actual native Chat received owner prompt and upload receipt',submitted.accepted===true);
   await waitFor(()=>actualEnd(chat,t),'actual attachment foreground end',60000);
   const chatEvents=await events(chat.sessionId);
   const input=chatEvents.find(e=>e.type==='user/message'&&e.data.source?.rpcId===requestId);
   check('native owner file event exists with exact hash, filename and size',input?.data.content.some(c=>c.type==='file'&&c.attachment?.attachmentId==='sha256:'+attachmentHash&&c.attachment.name===attachmentName&&c.attachment.bytes===attachmentBytes.length));
   const row=await waitFor(async()=>{const x=(await readIndex()).find(x=>x.chat.sessionId===chat.sessionId);return x?.phase==='submitted'||x?.phase==='submit_failed'?x:null;},'real attachment Work admission',30000);
   check('actual Work separately admitted with one native source and confirmed task',row.phase==='submitted'&&row.originChatMessageId===input.data.id&&row.plan?.ownerAttachments?.refs?.[0]?.attachmentId==='sha256:'+attachmentHash&&row.plan.steps.length===(attachmentImplicit?1:3),{phase:row.phase,reason:row.lastErrorCode,step:row.plan?.steps?.length});
   const snapshotRel=join('.zy-work-inputs',createHash('sha256').update(String(row.taskId)).digest('hex').slice(0,32),'1',attachmentName);
   const mountedHash=createHash('sha256').update(await readFile(join(cwd,snapshotRel))).digest('hex');
   const delivered=await waitFor(async()=>{const x=(await readIndex()).find(x=>x.taskId===row.taskId);return x?.review==='delivered'&&Number.isSafeInteger(x.deliveryManifestSeq)?x:null;},'actual attachment Work report delivered',90000);
   const workerEvents=await events(row.work.sessionId),chatAfter=await events(chat.sessionId);
   const snapshot=workerEvents.filter(e=>e.type==='tool/call'&&e.data.name==='read').map(e=>JSON.parse(e.data.arguments).file_path).find(x=>x.includes('.zy-work-inputs'));
   check('independent native Work reads exact scoped immutable input and SHA bytes',snapshot===snapshotRel&&mountedHash===attachmentHash&&JSON.stringify(workerEvents).includes('57655'));
   check('actual native Work verified all planned steps and generated/presented real output',delivered.plan?.stopReason==='verified'&&workerEvents.some(e=>e.type==='deliverables/presented'&&e.data.files.some(f=>f.path.endsWith(attachmentDeliverable)))&&await readFile(join(cwd,attachmentDeliverable),'utf8')===attachmentHtml,{stop:delivered.plan?.stopReason,review:delivered.review});
   check('natural result plus exact original Chat durable delivery',delivered.reviewMode==='model'&&chatAfter.some(e=>e.type==='assistant/message'&&e.data.message.id===delivered.deliveredMessageId)&&chatAfter.some(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data.taskId===row.taskId));
   await waitFor(async()=>{const x=(await readIndex()).find(x=>x.taskId===row.taskId);return x?.attachmentInputsRetired===true;},'cleanup after durable original Chat receipt',30000);
   const retired=await readFile(join(cwd,snapshotRel)).then(()=>false,e=>e.code==='ENOENT');
   check('only task-local snapshot retired after durable delivery, native upload remains intact',retired&&createHash('sha256').update(await readFile(attachmentPath)).digest('hex')===attachmentHash);
   const negative=await sendPrompt(chat,attachmentNegative);await waitFor(()=>actualEnd(chat,negative.t),'old native attachment rejected',60000);
   check('old attachment path without file in current owner turn never starts new Work',(await readIndex()).filter(x=>x.chat.sessionId===chat.sessionId).length===1&&JSON.stringify(await events(chat.sessionId)).includes('attachment_scope_unverified'));
   const other=await openFollow(await create('dsh-go-companion'));
   const anotherUpload=await fetch(upload,{method:'POST',headers:{cookie,origin:base,'content-type':'application/octet-stream'},body:attachmentBytes});
   const foreignReceipt=(await anotherUpload.json()).value?.receiptId;assert.ok(foreignReceipt);
   const rejected=async content=>{
     const resp=await fetch(base+'/api/session/prompt',{method:'POST',headers:{cookie,origin:base,'content-type':'application/json'},
       body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method:'session/prompt',payload:{args:{request:{sessionId:other.sessionId,requestId:randomUUID(),mode:'queue',content}}}})});
     const body=await resp.json();return resp.status!==200||body.result?.ok!==true||body.result?.value?.accepted===false;
   };
   check('native prompt refuses exact receipt staged for other session',await rejected([{type:'text',text:attachmentOwner},{type:'file',receiptId:foreignReceipt}]));
   check('native prompt refuses fabricated raw attachment hash reference without upload receipt',await rejected([{type:'text',text:attachmentOwner},{type:'file',attachment:{attachmentId:'sha256:'+attachmentHash,name:attachmentName,bytes:attachmentBytes.length}}]));
   const cross=await sendPrompt(other,attachmentNegative);await waitFor(()=>actualEnd(other,cross.t),'foreign session attachment rejected',60000);
   check('same exact store path in another Chat without owner attachment cannot dispatch',(await readIndex()).filter(x=>x.chat.sessionId===other.sessionId).length===0&&JSON.stringify(await events(other.sessionId)).includes('attachment_scope_unverified'));
   const before=requests.length;chat.ws.terminate();other.ws.terminate();await stop();await boot();
   const restored=(await readIndex()).find(x=>x.taskId===row.taskId);
   check('restart retains exactly one admitted Work and same verified file delivery without replay',restored?.review==='delivered'&&restored.plan.ownerAttachments.refs[0].attachmentId==='sha256:'+attachmentHash&&requests.length===before);
 }else if(browserBranch){
   const obs=await openFollow(await create('dsh-go-companion'));
   const q=await sendPrompt(obs,'PERF_PAIR_BROWSER_INDEPENDENT 这次用当前合成页面 '+browserOrigin+'。请把两件独立的事情交给后台Work：用受控浏览器查看这个活动目录并让我看真实画面；另外整理 alpha 报告。我还想继续聊天，先确认受理。');
   await waitFor(()=>obs.frames.find(f=>f.event.type==='tool/call'&&f.event.data?.name==='zy_read'),'actual browser/local dispatch');
   const next=await sendPrompt(obs,'PERF_PAIR_DURING_WORK 现在回答一个简单的问候，不要打断或取消刚才两个任务。');
   const end=await waitFor(()=>actualEnd(obs,q.t),'real initial native turn');
   const es=await events(obs.sessionId),rows=(await readIndex()).filter(r=>r.chat.sessionId===obs.sessionId);
   const browser=rows.find(r=>r.browser),work=rows.find(r=>!r.browser);
   const natural=es.filter(e=>e.type==='assistant/message'&&e.data.turn===end.event.data.turn).map(e=>textOf(e.data.message.content)).join(' ');
   check('observed V4.1 paraphrased objective and exact sibling citation admitted independently',rows.length===2&&browser?.phase==='submit_failed'&&work?.phase==='submitted'&&browser.lastErrorCode==='browser_unavailable'&&browser.browser.state==='failed'&&work.goal.includes('本次唯一执行目标：'+objectiveA)&&!browser.acceptedAtMs);
   check('actual model sees exact mixed results and naturally reports both branches',natural.includes('浏览器没有受理，另一项报告已实际安排。')&&requests.some(r=>r.kind==='browser-local-report'&&r.batchOutcomeHint&&r.queuedOwnerHint));
   const nextStart=await waitFor(()=>obs.frames.find(f=>f.event.type==='turn/start'&&f.event.data.turn!==end.event.data.turn&&f.t>=q.t),'next real owner turn');
   await waitFor(()=>actualEnd(obs,next.t,nextStart.event.data.turn),'owner reply with independent native Work');
   check('new owner native turn while successful sibling still live, no cancellation or duplicate',next.acceptedAt<end.t&&(await readIndex()).filter(r=>r.chat.sessionId===obs.sessionId).length===2&&(await readIndex()).find(r=>r.taskId===work.taskId).review!=='delivered');
   holdWorkers=false;workerGate.resolve();
   const delivered=await waitFor(async()=>{const r=(await readIndex()).find(r=>r.taskId===work.taskId);return r?.review==='delivered'?r:null;},'actual sibling natural result',30000);
   check('real local Work read and original Chat natural result, failed browser not reviewed',JSON.stringify(await events(delivered.work.sessionId)).includes('PERF_ALPHA_CONTENT')&&delivered.reviewMode==='model'&&!(await readIndex()).find(r=>r.taskId===browser.taskId).review);
 }else if(mixedOnly){
   const scenario=async(id,expected,acceptedCount,nextOwner=false)=>{
    const obs=await openFollow(await create('dsh-go-companion'));
    const q=await sendPrompt(obs,id+' 请独立整理 alpha 报告；另独立整理 beta 报告。做的时候我想继续与你聊天。');
    let next=null;
    if(nextOwner){
      await waitFor(()=>obs.frames.find(f=>f.event.type==='tool/call'&&f.event.data?.name==='zy_read'),'actual first dispatch');
      next=await sendPrompt(obs,'PERF_PAIR_DURING_WORK 现在回答一个简单的问候，不要打断或取消刚才两个任务。');
    }
    const end=await waitFor(()=>actualEnd(obs,q.t),'initial native turn terminal');
    const es=await events(obs.sessionId);
    const natural=es.filter(e=>e.type==='assistant/message'&&e.data.turn===end.event.data.turn).map(e=>textOf(e.data.message.content)).join(' ');
    const rows=(await readIndex()).filter(x=>x.chat.sessionId===obs.sessionId);
    check(id+' native terminal response faithfully includes every branch result',natural.includes(expected)&&rows.filter(x=>x.phase==='submitted').length===acceptedCount,{natural,admissions:rows.map(x=>({phase:x.phase,nativePromptDurable:x.nativePromptDurable}))});
    check(id+' no accepted duplicate',rows.length===acceptedCount&&new Set(rows.map(r=>r.work.sessionId)).size===acceptedCount);
    check(id+' actual model receives settled native branch state',requests.some(r=>r.sessionId===obs.sessionId&&r.kind==='mixed-report'&&r.batchOutcomeHint));
    if(next){
      const nextStart=await waitFor(()=>obs.frames.find(f=>f.event.type==='turn/start'&&f.event.data.turn!==end.event.data.turn&&f.t>=q.t),'next real turn');
      await waitFor(()=>actualEnd(obs,next.t,nextStart.event.data.turn),'separate real owner reply');
      const nextRows=(await readIndex()).filter(x=>x.chat.sessionId===obs.sessionId);
      check('queued owner message independent while native Work still executing',next.acceptedAt<end.t&&nextRows.length===acceptedCount&&nextRows.every(r=>r.review!=='delivered'),{queueBeforeEnd:ms(end.t-next.acceptedAt)});
      check('actual post-batch wire is aware of separately queued owner input',requests.some(r=>r.sessionId===obs.sessionId&&r.kind==='mixed-report'&&r.queuedOwnerHint));
    }
    return obs;
   };
   const mixed=await scenario('PERF_PAIR_MIXED','一项实际受理，另一项未受理。',1,true);
   holdWorkers=false;workerGate.resolve();
   const worker=await waitFor(async()=>{const a=(await readIndex()).filter(r=>r.chat.sessionId===mixed.sessionId);return a.length===1&&a[0].review==='delivered'?a[0]:null;},'real Work review',30000);
   check('successful branch actual native read & durable natural report',JSON.stringify(await events(worker.work.sessionId)).includes('PERF_BETA_CONTENT')&&worker.reviewMode==='model');
   await scenario('PERF_PAIR_MIXED_REPAIR','已修正未受理的独立任务，两项分别已受理。',2);
   await scenario('PERF_PAIR_MIXED_BOTH','两项分别已受理。',2);
   await scenario('PERF_PAIR_MIXED_DENIED','两项均未受理。',0);
   await scenario('PERF_PAIR_MIXED_LIMIT','一项实际受理，另一项修正后仍未受理。',1);
   // Real worker already completed; simulate only the old crash-window
   // admission metadata on its isolated index, then reboot the native host.
   await waitFor(async()=>{const a=await readIndex();return a.every(r=>r.phase!=='submitted'||r.review==='delivered');},'all real Work terminal',30000);
   const beforeEvents=await events(worker.work.sessionId);
   await stop();
   const path=join(dshHome,'dsh-go/muse-tasks.json'),doc=JSON.parse(await readFile(path,'utf8'));
   const lost=doc.tasks.find(r=>r.taskId===worker.taskId);
   lost.phase='unknown';lost.acceptedAtMs=null;lost.nativePromptDurable=false;lost.anchorSeq=null;lost.lastErrorCode='admission_unconfirmed';
   await writeFile(path,JSON.stringify(doc));await boot();
   const b=new URL(hostUrl).origin,r=await fetch(b+'/dsh-go/v1/muse/tasks/'+worker.taskId,{headers:{cookie,origin:b}});
   const loaded=(await r.json()).task;
   const afterEvents=await events(worker.work.sessionId),after=(await readIndex()).filter(r=>r.chat.sessionId===mixed.sessionId);
   check('real accepted native prompt recovered across crash-window metadata and host restart',r.status===200&&loaded.admissionPhase==='accepted'&&loaded.nativePromptDurable&&loaded.status==='completed'&&after.length===1&&after[0].phase==='submitted'&&after[0].work.sessionId===worker.work.sessionId);
   check('reconciliation never resends original native prompt or rewrites actual worker results',beforeEvents.filter(e=>e.type==='tool/result').length===afterEvents.filter(e=>e.type==='tool/result').length&&beforeEvents.filter(e=>e.type==='turn/start').length===afterEvents.filter(e=>e.type==='turn/start').length);
 }else if(effortOnly){
   const session=await openFollow(await create('dsh-go-companion'));
   const chosen=customEffort?{provider:'custom-go',model:'synthetic-effort'}:{provider:'deepseek-official',model:'deepseek-flash'};
   const wire=async(effort,marker,text)=>{
     await rpc('session/selectModel',{request:{sessionId:session.sessionId,...chosen,reasoningEffort:effort}});
     const before=requests.length,req=await sendPrompt(session,marker+' '+text);
     await waitFor(()=>actualEnd(session,req.t),'manual reasoning native end');
     return requests.slice(before).find(r=>r.kind==='simple'&&r.id===marker);
   };
   const fast=await wire('high','PERF_PAIR_MANUAL_HIGH','只需要快答，不用深入。');
   const deep=await wire('off','PERF_PAIR_MANUAL_OFF','请深入分析。');
   check('actual native selected model preserved despite opposing user wording in manual mode',fast?.model===chosen.model&&deep?.model===chosen.model,{high:fast?.model,off:deep?.model});
   check(customEffort?'actual custom off:null omits reasoning control, do not assert provider disabled':'actual DeepSeek Messages sends explicit disabled for off and enabled high',customEffort?fast.reasoningEffort==='high'&&deep.wireHasEffort===false&&deep.thinkingType===null:fast.reasoningEffort==='high'&&fast.thinkingType==='enabled'&&deep.thinkingType==='disabled'&&!deep.wireHasEffort,{high:{protocol:fast.wireProtocol,effort:fast.reasoningEffort,thinking:fast.thinkingType},off:{protocol:deep.wireProtocol,hasEffort:deep.wireHasEffort,thinking:deep.thinkingType}});
   const web=async(body)=>{const b=new URL(hostUrl).origin,r=await fetch(b+'/dsh-go/v1/owner-policy',{method:body===undefined?'GET':'POST',headers:{cookie,origin:b,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(r.status,200);return r.json();};
   const old=await web();
   await web({revision:old.revision,disabled:old.disabled,mode:old.mode,sites:old.sites,rules:old.rules,chatAutoReasoning:true});
   await sleep(250); // warm actual model catalog from preceding turns.
   const automatic=await wire('high','PERF_PAIR_AUTO_LOW','简单说，快答。');
   check('opt-in automatic mode uses only the same permitted model at the requested faster effort',automatic?.model===chosen.model&&automatic.reasoningEffort==='low',{model:automatic?.model,effort:automatic?.reasoningEffort});
   const updated=await web();await web({revision:updated.revision,disabled:updated.disabled,mode:updated.mode,sites:updated.sites,rules:updated.rules,chatAutoReasoning:false});
   const final=await wire('high','PERF_PAIR_MANUAL_RETURN','快答。');
   check('disabling auto restores native manual high effect',final?.reasoningEffort==='high');
 }else if(fileOnly){
   const web=async(path,body)=>{const base=new URL(hostUrl).origin;const r=await fetch(base+'/dsh-go/v1/'+path,{method:body===undefined?'GET':'POST',headers:{cookie,origin:base,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(r.status,200);return r.json();};
   const chat=await openFollow(await create('dsh-go-companion'));
   const bind=(await web('zy/main-chat?candidates=1')).mainChat;
   const bound=await web('zy/main-chat',{action:'bind',sessionId:chat.sessionId,expectedRevision:bind.revision,confirm:true});
   check('real permanent Chat bound only with owner confirmation',bound.mainChat.sessionId===chat.sessionId);
   const direct=await sendPrompt(chat,'SYNTH_FILES_DIRECT 请将已有合成图片及HTML文件直接交给我。');
   await waitFor(()=>actualEnd(chat,direct.t),'direct file terminal');
   const directEvents=await events(chat.sessionId);
   const directPresented=directEvents.filter(e=>e.type==='deliverables/presented');
   check('actual direct native Chat present commits exact image and HTML',directPresented.length===1&&directPresented[0].data.files.length===2,{presented:directPresented.flatMap(e=>e.data.files.map(f=>f.path.split('/').at(-1)))});
   const delegated=await sendPrompt(chat,'SYNTH_FILES_DELEGATE 请制作四个合成成果文件，PNG、GIF、HTML、MP4，在独立后台完成后实际回读交给我。');
   await waitFor(()=>actualEnd(chat,delegated.t),'file dispatch terminal');
   const row=await waitFor(async()=>{const r=(await readIndex()).find(x=>x.chat.sessionId===chat.sessionId);return r?.review==='delivered'&&Number.isSafeInteger(r.deliveryManifestSeq)?r:null;},'file task and durable manifest delivered',60000);
   const workerEvents=await events(row.work.sessionId),chatEvents=await events(chat.sessionId);
   const nativeFiles=workerEvents.filter(e=>e.type==='deliverables/presented').flatMap(e=>e.data.files);
   const deliverables=row.executionEvidence?.deliverables??[];
   const hashes=Object.fromEntries(await Promise.all([...directNames,...workNames].map(async path=>[path,createHash('sha256').update(await readFile(join(cwd,path))).digest('hex')])));
   check('real Work used committed native present for four requested binary/text files',nativeFiles.length===4&&workNames.every(n=>nativeFiles.some(f=>f.path.endsWith('/'+n))),{presented:nativeFiles.map(f=>f.path.split('/').at(-1)),nativeCalls:workerEvents.filter(e=>e.type==='tool/call').map(e=>e.data.name)});
   check('durable Work projection matches exact native turn, bytes and SHA256',deliverables.length===4&&deliverables.every(d=>hashes[d.path]===d.sha256&&d.source==='native-present'&&d.readback==='verified'&&d.turn===row.executionEvidence.turn&&d.endSeq===row.executionEvidence.endSeq),{count:deliverables.length,coverage:row.executionEvidence?.coverage,limits:row.executionEvidence?.limitations});
   const nativeReturn=chatEvents.find(e=>e.type==='assistant/message'&&e.data.message.id===row.deliveredMessageId);
   const receipt=chatEvents.find(e=>e.type==='plugin:dsh-go-bridge/task-receipt'&&e.data.taskId===row.taskId);
   check('real natural model report plus durable exact native historical delivery receipt',!!nativeReturn&&!!receipt&&receipt.data.reviewMode==='model'&&receipt.data.deliverableReplySeq===nativeReturn.seq&&receipt.data.deliveredMessageId===nativeReturn.data.message.id&&receipt.data.deliverables.length===4,{nativeModelReview:!!nativeReturn,nativeReceipt:!!receipt,reportedFiles:receipt?.data?.deliverables?.length??null});
   const fileManifest=[...directPresented[0].data.files.map(f=>({sessionId:chat.sessionId,path:f.path,name:f.path.split('/').at(-1),sha256:hashes[f.path.split('/').at(-1)],direct:true})),...deliverables.map(f=>({sessionId:row.work.sessionId,path:f.path,name:f.path,sha256:f.sha256,direct:false}))];
   const beforeRestartProvider=requests.length,chatId=chat.sessionId;
   chat.ws.terminate();await stop();await boot();
   const migrated=(await web('zy/main-chat')).mainChat;
   const recoveredRow=(await readIndex()).find(x=>x.taskId===row.taskId);
   check('restart preserves exact main binding, native file delivery and no duplicate Work',migrated.sessionId===chatId&&recoveredRow?.executionEvidence?.deliverables?.length===4&&(await readIndex()).filter(x=>x.chat.sessionId===chatId).length===1,{fileCount:recoveredRow?.executionEvidence?.deliverables?.length});
   check('restart does not replay provider calls',requests.length===beforeRestartProvider);
   evidence.fileManifest=fileManifest.map(({sessionId,path,...x})=>x);
   const hook=process.env.ZY_B29_FILE_FLUTTER_COMMAND;
   if(hook){const env={...process.env,ZY_B29_FILE_TEST_LAUNCH_URL:hostUrl,ZY_B29_FILE_TEST_CHAT_ID:chatId,ZY_B29_FILE_TEST_MANIFEST:JSON.stringify(fileManifest),NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'};
     for(const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'])delete env[key];
     await new Promise((resolve,reject)=>{const c=spawn(hook,{shell:true,env,stdio:'inherit'});c.once('error',reject);c.once('exit',code=>code===0?resolve():reject(Error('real Flutter file hook exit '+code)));});
     check('real Flutter Chat reads the same native artifacts after host restart',true);
   }
 }else if(slotPressure){
   const dispatcher=await openFollow(await create('dsh-go-companion'));
   const task=await sendPrompt(dispatcher,'PERF_PARALLEL 请独立整理 alpha 报告；另独立整理 beta 报告。');
   await waitFor(()=>actualEnd(dispatcher,task.t),'foreground dispatch');
   await waitFor(()=>requests.filter(r=>r.kind==='worker-result').length===2,'two real native Work provider requests held');
   const chat=await openFollow(await create('dsh-go-companion'));
   for(let i=0;i<5;i++){
     const t=await sendPrompt(chat,'PERF_PAIR_SLOT_PRESSURE_'+i+' '+('合成归档资料，完全保留原始记录。'.repeat(600)));
     await waitFor(()=>actualEnd(chat,t.t),'foreground under shared-slot pressure');
     await sleep(100);
   }
   check('optional idle summary does not take a shared provider slot while two actual Work requests are live',
     requests.filter(r=>r.kind==='worker-result').every(r=>r.endAt===undefined)&&
     !requests.some(r=>r.kind==='compaction'&&r.sessionId===chat.sessionId));
   holdWorkers=false;workerGate.resolve();
   await waitFor(async()=>{const list=(await readIndex()).filter(t=>t.chat.sessionId===dispatcher.sessionId);return list.length===2&&list.every(t=>t.review==='delivered')?list:null;},'both original Work receipts delivered',60000);
   const t=await sendPrompt(chat,'PERF_PAIR_SLOT_RELEASE 帮我回顾上述合成记录。');await waitFor(()=>actualEnd(chat,t.t),'foreground after shared-slot release');
   await waitFor(()=>requests.some(r=>r.kind==='compaction'&&r.sessionId===chat.sessionId),'idle maintenance uses released capacity');
   await waitFor(async()=>(await events(chat.sessionId)).some(e=>e.type==='compaction/summary'),'actual durable checkpoint');
   const raw=await events(chat.sessionId);
   check('maintenance resumes only with spare capacity and all original prompt records remain',
     raw.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='user'&&JSON.stringify(e.data).includes('PERF_PAIR_SLOT_PRESSURE_')).length===5);
 }else if(idleCancel){
   const chat=await openFollow(await create('dsh-go-companion'));
   let slow;
   for(let i=0;i<12&&!slow;i++){
     const t=await sendPrompt(chat,'PERF_PAIR_IDLE_CANCEL_'+i+' '+('synthetic notes retain full history. '.repeat(1250)));
     await waitFor(()=>actualEnd(chat,t.t),'foreground seed while under pressure');
     await sleep(35);slow=requests.find(r=>r.kind==='compaction');
   }
   check('native soft compaction reached real synthetic provider after foreground yield',!!slow);
   if(forgetRace){
     const es=await events(chat.sessionId),first=es.find(e=>e.type==='user/message'&&e.data.source?.kind==='user'&&JSON.stringify(e.data).includes('PERF_PAIR_IDLE_CANCEL_0'));
     assert(first?.data.id);await writeFile(join(root,'test-forget-id'),first.data.id);
     await waitFor(async()=>(await events(chat.sessionId)).some(e=>e.type==='compaction/end'&&JSON.stringify(e.data.error??{}).includes('forget scope changed')),'forget CAS rejection');
     const current=await events(chat.sessionId);
     check('forget committed while summarizer is in flight rejects late replacement and retains original journal',!current.some(e=>e.type==='compaction/summary')&&current.some(e=>e.data?.id===first.data.id));
   }else{
   const input=await sendPrompt(chat,'PERF_PAIR_IDLE_INTERRUPT synthetic new owner message');
   const end=await waitFor(()=>actualEnd(chat,input.t),'owner reply while slow idle provider');
   const raw=await events(chat.sessionId);
   check('new owner turn finishes before noncooperative 2500ms summary; earlier native turn not cancelled',
     end.t-slow.requestAt<2_300&&end.event.data.reason.kind==='completed'&&
     raw.filter(e=>e.type==='user/message'&&JSON.stringify(e.data).includes('PERF_PAIR_IDLE_INTERRUPT')&&e.data.source?.kind==='user').length===1,
     {ownerElapsedMs:ms(end.t-input.t),modelElapsedMs:ms(end.t-slow.requestAt)});
   await sleep(2600);
   const after=await events(chat.sessionId);
   check('cancelled late summary produces no replacement, but original sequence remains',
     !after.some(e=>e.type==='compaction/summary')&&after.some(e=>e.type==='compaction/end'&&e.data.error)&&
     after.some(e=>e.type==='user/message'&&JSON.stringify(e.data).includes('PERF_PAIR_IDLE_CANCEL_0')));
   }
 }else if(failureOnly){
   const permanent=await openFollow(await create('dsh-go-companion'));
   for(let i=0;i<6;i++){
     const req=await sendPrompt(permanent,'PERF_PAIR_FAIL_SEED_'+i+' '+('合成旧历史，原始资料完整保留，继续处理。'.repeat(1500)));
     await waitFor(()=>actualEnd(permanent,req.t),'large fail seed');await sleep(300);
   }
   const req=await sendPrompt(permanent,'PERF_DIRECT 请直接读取 direct.txt 的内容后告诉我。');
   const end=await waitFor(()=>actualEnd(permanent,req.t),'native work with failed soft summary');
   const physical=requests.filter(r=>r.sessionId===permanent.sessionId&&r.requestAt>=req.t&&r.requestAt<=end.t);
   const raw=await events(permanent.sessionId);
   check('failed soft summary attempts at most once in multi-step native turn, direct tool still completes',requests.filter(r=>r.kind==='compaction-fail').length===1&&physical.some(r=>r.kind==='direct-tool')&&physical.some(r=>r.kind==='direct-result')&&end.event.data.reason.kind==='completed'&&raw.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='user'&&JSON.stringify(e.data).includes('PERF_PAIR_FAIL_SEED_')).length===6,{kinds:physical.map(r=>r.kind)});
 }else if(pressureOnly){
   async function policy(body){
     const origin=new URL(hostUrl).origin;
     const res=await fetch(origin+'/dsh-go/v1/owner-policy',{method:body?'POST':'GET',headers:{cookie,origin,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
     return {status:res.status,body:await res.json()};
   }
   let setting=await policy();check('confirmed synthetic owner rules saved before long Chat pressure',(await policy({...setting.body,rules:oldRuleMarker+' 主人偏好合成测试。'})).status===200);
   const pair=[['chat',await openFollow(await create('dsh-go-companion'))],['work',await openFollow(await create('standard'))]];
   const rows={};
   const permanentChat=pair[0][1];
   const taskReq=await sendPrompt(permanentChat,'PERF_PARALLEL 请独立整理 alpha 报告；另独立整理 beta 报告。');
   await waitFor(()=>actualEnd(permanentChat,taskReq.t),'permanent original dispatch');
   const tasksBefore=await waitFor(async()=>{const r=(await readIndex()).filter(t=>t.chat.sessionId===permanentChat.sessionId);return r.length===2&&r.every(t=>t.review==='delivered')?r:null;},'durable two original tasks delivered',60000);
   const baselineTaskIds=tasksBefore.map(t=>t.taskId).sort();
   const longText=(i)=>'SYNTH_PRESSURE_NOTE_'+i+' PERF_PAIR_PRESSURE_'+i+' 以下为合成归档记录：\n'+Array.from({length:moderatePressure?130:450},(_,j)=>'归档样本'+i+'-'+j+'：设备测试记录，任务分配，实际观测，核对结果，历史资料完整保留。').join('\n');
   for(const [kind,obs] of pair){
     const short=await sendPrompt(obs,'PERF_PAIR_PRESSURE_SHORT 简单问候。');await waitFor(()=>actualEnd(obs,short.t),'short turn');
     for(let i=0;i<8;i++){
       const req=await sendPrompt(obs,longText(i));await waitFor(()=>actualEnd(obs,req.t),'long seed '+kind+i,45000);
       if(forgetPressure&&kind==='chat'&&i===0){
         const m=(await events(obs.sessionId)).find(e=>e.type==='user/message'&&e.data.source?.kind==='user'&&JSON.stringify(e.data).includes('SYNTH_PRESSURE_NOTE_0'));
         assert(m?.data.id);await writeFile(join(root,'test-forget-id'),m.data.id);
       }
       // A genuine ratified idle gap: rapid owner input is separately tested to cancel maintenance.
       await sleep(420);
     }
     const probe=await sendPrompt(obs,'PERF_PAIR_PRESSURE_FINAL SYNTH_PRESSURE_LATEST 请自然回答。');const end=await waitFor(()=>actualEnd(obs,probe.t),'final probe');
     const eventsAfter=await events(obs.sessionId);const all=requests.filter(r=>r.sessionId===obs.sessionId&&r.kind!=='title'),last=all.findLast(r=>r.id==='PERF_PAIR_PRESSURE_FINAL'&&r.kind==='simple');
     const shortRequest=all.find(r=>r.id==='PERF_PAIR_PRESSURE_SHORT'&&r.kind==='simple');
     const summaries=all.filter(r=>r.kind==='compaction');
     const raw=eventsAfter.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='user');
     rows[kind]={shortBytes:shortRequest?.promptBytes,finalBytes:last?.promptBytes,finalMarkers:last?.pressureMarkers,summaries:summaries.length,rawOriginalNotes:Array.from({length:8},(_,i)=>raw.some(e=>JSON.stringify(e.data).includes('SYNTH_PRESSURE_NOTE_'+i))).filter(Boolean).length,latestVisible:last?.pressureMarkers.includes('SYNTH_PRESSURE_LATEST'),compactionEvents:eventsAfter.filter(e=>e.surfaceOp?.op==='replace').length,success:end.event.data.reason.kind==='completed'};
     console.log('PRESSURE '+kind,JSON.stringify(rows[kind]));
     obs.ws.terminate();
   }
   evidence.pressure=rows;
   const compactRequests=requests.filter(r=>r.kind==='compaction');
   if(forgetPressure)check('known forgotten source omitted from native physical summaries, neighbouring notes still qualify and primary journal remains',compactRequests.length>0&&compactRequests.every(r=>!r.pressureMarkers.includes('SYNTH_PRESSURE_NOTE_0'))&&compactRequests.some(r=>r.pressureMarkers.some(x=>/^SYNTH_PRESSURE_NOTE_[1-7]$/.test(x)))&&rows.chat.rawOriginalNotes===8);
   check('native summary requests contain no stale or current private dynamic owner rules',compactRequests.length>0&&compactRequests.every(r=>r.ruleCounts.oldMessages+r.ruleCounts.oldSystem===0));
   check('native same-model long and short pressure paths retain all raw notes and latest user prompt',Object.values(rows).every(r=>r.rawOriginalNotes===8&&r.latestVisible&&r.success));
   check('Chat early soft pressure compacts via true native checkpoint, smaller final request than unmodified Work',rows.chat.summaries>=1&&rows.chat.finalMarkers.includes('SYNTH_PRESSURE_CHECKPOINT')&&rows.chat.compactionEvents>=1&&rows.work.summaries===0&&rows.chat.finalBytes<rows.work.finalBytes*.8,rows);
   const savedSession=permanentChat.sessionId;await stop();await boot();
   const restored=await openFollow(savedSession);check('same permanent Chat resumes after native host restart',restored.sessionId===savedSession);
   setting=await policy();check('owner rules persisted across restart',setting.body.rules.includes(oldRuleMarker));
   const hist=await sendPrompt(restored,'PERF_PAIR_PRESSURE_HISTORY 请查找我之前的历史第一个归档记录 SYNTH_PRESSURE_NOTE_0，并告诉我。');const histEnd=await waitFor(()=>actualEnd(restored,hist.t),'precise old owner event recall');
   const restoredEvents=await events(savedSession);const histCalls=restoredEvents.filter(e=>e.type==='tool/call'&&e.data.name==='zy_read'&&JSON.stringify(e.data).includes('history-search'));
   const histReply=[...restored.attempts.values()].filter(a=>a.turn===histEnd.event.data.turn).map(a=>a.text).join('');
   check('after multiple summaries and restart precise original owner record is read through actual native tool then naturally reported',histCalls.length===1&&histReply.includes('SYNTH_PRESSURE_NOTE_0'),{calls:histCalls.length,reply:histReply,results:restoredEvents.filter(e=>e.type==='tool/result').slice(-2).map(e=>textOf(e.data?.message?.content).slice(0,900))});
   const status=await sendPrompt(restored,'PERF_PAIR_PRESSURE_STATUS 查一下之前两份报告完成情况');const statusEnd=await waitFor(()=>actualEnd(restored,status.t),'original task status lookup');
   const statusReply=[...restored.attempts.values()].filter(a=>a.turn===statusEnd.event.data.turn).map(a=>a.text).join('');
   const taskRows=(await readIndex()).filter(t=>t.chat.sessionId===savedSession);
   check('task identities and durable completion retained across summary and restart, no duplicate Work',JSON.stringify(taskRows.map(t=>t.taskId).sort())===JSON.stringify(baselineTaskIds)&&taskRows.every(t=>t.review==='delivered')&&statusReply.includes('原任务记录'));
   setting=await policy();check('owner correction saves in same restored permanent Chat',(await policy({...setting.body,rules:newRuleMarker+' 最新合成测试。'})).status===200);
   const updated=await sendPrompt(restored,'PERF_PAIR_PRESSURE_RULE_NEW 问候我。');await waitFor(()=>actualEnd(restored,updated.t),'new rule turn');
   const actualNew=requests.findLast(r=>r.sessionId===savedSession&&r.id==='PERF_PAIR_PRESSURE_RULE_NEW'&&r.kind==='simple');
   check('current rule physically appears exactly once, old rule absent after compaction/restart/replacement',actualNew&&actualNew.ruleCounts.newSystem+actualNew.ruleCounts.newMessages===1&&actualNew.ruleCounts.oldSystem+actualNew.ruleCounts.oldMessages===0,actualNew?.ruleCounts);
   setting=await policy();check('owner can withdraw rules without new session',(await policy({...setting.body,rules:''})).status===200);
   const cleared=await sendPrompt(restored,'PERF_PAIR_PRESSURE_RULE_CLEAR 问候我。');await waitFor(()=>actualEnd(restored,cleared.t),'clear rule turn');
   const actualClear=requests.findLast(r=>r.sessionId===savedSession&&r.id==='PERF_PAIR_PRESSURE_RULE_CLEAR'&&r.kind==='simple');
   check('withdrawn rule physically absent from later request',actualClear&&Object.values(actualClear.ruleCounts).every(v=>v===0),actualClear?.ruleCounts);
 }else if(rulesOnly){
   async function policy(body){
    const origin=new URL(hostUrl).origin,path=origin+'/dsh-go/v1/owner-policy';
    const r=await fetch(path,{method:body?'POST':'GET',headers:{cookie,origin,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,body:await r.json()};
   }
   let state=await policy();assert.equal(state.status,200);
   const makeRule=marker=>marker+'\n'+('合成规则测试：以当前主人明确决定为准；这是一段固定的无害测试文字。\n'.repeat(19));
   const originalRule=makeRule(oldRuleMarker),replacement=makeRule(newRuleMarker);
   check('synthetic owner policy text size between 1 and 3KB',Buffer.byteLength(originalRule)>=1024&&Buffer.byteLength(originalRule)<=3072,{bytes:Buffer.byteLength(originalRule)});
   let changed=await policy({...state.body,rules:originalRule});check('real authenticated owner rule CAS saved',changed.status===200&&changed.body.revision===state.body.revision+1);
   check('stale policy CAS refused',(await policy({...state.body,rules:replacement})).status===409);
   let obs=await openFollow(await create('dsh-go-companion'));const rows=[],sessionId=obs.sessionId;let oldEvents=[];
   for(let i=0;i<(migrating?10:7);i++){
     if(i===5&&migrating){
       oldEvents=await events(sessionId);obs.ws.terminate();await stop();await selectBridge(bridge);await boot();obs=await openFollow(sessionId);
       check('native same session restored after actual old-to-new host restart',obs.sessionId===sessionId);
     }
     if(i===(migrating?7:5)){state=await policy();changed=await policy({...state.body,rules:replacement});check('real owner changed current rule marker via CAS',changed.status===200&&changed.body.revision===state.body.revision+1);}
     if(migrating&&i===9){state=await policy();changed=await policy({...state.body,rules:''});check('real owner clears latest private rule via CAS',changed.status===200&&changed.body.revision===state.body.revision+1);}
     const id='PERF_PAIR_RULE_'+i;
     const req=await sendPrompt(obs,id+' 你好，简单问候我。');await waitFor(()=>actualEnd(obs,req.t),'rule native terminal');
     const model=requests.find(r=>r.sessionId===obs.sessionId&&r.id===id&&r.kind==='simple');
     assert.ok(model);
     rows.push({turn:i+1,currentRule:i<(migrating?7:5)?'old':migrating&&i===9?'none':'new',systemBytes:model.systemBytes,messagesBytes:model.promptBytes,totalJsonBytes:model.totalJsonBytes,...model.ruleCounts});
   }
   check('real current owner rule marker reaches physical model in each turn',rows.every(x=>x.currentRule==='old'?x.oldSystem+x.oldMessages>=1:x.currentRule==='new'?x.newSystem+x.newMessages>=1:x.oldSystem+x.oldMessages+x.newSystem+x.newMessages===0));
   if(migrating){
    check('old host created five legacy persisted owner notices',rows.slice(0,5).every((x,i)=>x.oldMessages===i+1));
    check('after restart only one current old marker, then latest replacement only one new marker, clearing yields none',rows.slice(5,7).every(x=>x.oldMessages+x.oldSystem===1&&x.newMessages+x.newSystem===0)&&rows.slice(7,9).every(x=>x.oldMessages+x.oldSystem===0&&x.newMessages+x.newSystem===1)&&rows[9].oldMessages+rows[9].newMessages+rows[9].oldSystem+rows[9].newSystem===0,{counts:rows.slice(5)});
    const after=await events(sessionId),legacy=oldEvents.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='plugin:dsh-go-bridge'&&JSON.stringify(e.data).includes(oldRuleMarker));
    const human=oldEvents.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='user');
    check('all original historical user messages and original host notes preserved; exactly one single-node replacement per legacy note',legacy.length===5&&human.length===5&&[...legacy,...human].every(e=>JSON.stringify(after.find(x=>x.seq===e.seq))===JSON.stringify(e))&&legacy.every(e=>after.filter(x=>x.surfaceOp?.op==='replace'&&x.surfaceOp.startSeq===e.seq&&x.surfaceOp.endSeq===e.seq&&x.sourceEventSeqs?.length===1&&x.sourceEventSeqs[0]===e.seq).length===1));
    // New latest rule for real manual Work plus assigned independent workers.
    state=await policy();changed=await policy({...state.body,rules:replacement});assert.equal(changed.status,200);
    const manual=await openFollow(await create('standard')),manualId='PERF_PAIR_RULE_MANUAL';
    const m=await sendPrompt(manual,manualId+' 你好，简单问候我。');await waitFor(()=>actualEnd(manual,m.t),'manual Work rule check');
    const mr=requests.find(r=>r.sessionId===manual.sessionId&&r.id===manualId&&r.kind==='simple');
    check('real manual Work receives latest rule exactly once',mr.ruleCounts.newMessages+mr.ruleCounts.newSystem===1&&mr.ruleCounts.oldMessages+mr.ruleCounts.oldSystem===0);
    const parent=await openFollow(await create('dsh-go-companion'));
    const pr=await sendPrompt(parent,'PERF_PARALLEL 请独立整理 alpha 报告；另独立整理 beta 报告。');await waitFor(()=>actualEnd(parent,pr.t),'assigned parent accepted');
    const rr=await waitFor(async()=>{const r=(await readIndex()).filter(x=>x.chat.sessionId===parent.sessionId);return r.length===2&&r.every(x=>x.review==='delivered')?r:null;},'assigned rules actual read and original return');
    const workers=requests.filter(x=>['alpha-worker','beta-worker'].includes(x.role)&&rr.some(r=>r.work.sessionId===x.sessionId));
    check('two real assigned Work sessions receive latest rule exactly once, across native tool/reply steps',workers.length===4&&workers.every(x=>x.ruleCounts.newMessages+x.ruleCounts.newSystem===1&&x.ruleCounts.oldMessages+x.ruleCounts.oldSystem===0));
    evidence.migration={legacyNotes:legacy.length,humanMessages:human.length,replacements:5,workerRequests:workers.length};
   }
   evidence.rules={syntheticRuleBytes:Buffer.byteLength(originalRule),turns:rows,oldMarkerAfterReplacement:rows.slice(5).map(x=>x.oldSystem+x.oldMessages),historicalAccumulationObserved:rows[4].oldMessages>rows[0].oldMessages};
   console.log('RULE_COUNTS',JSON.stringify(evidence.rules));
 }else{
 for(let i=0;i<samples;i++){
   const chat=await openFollow(await create('dsh-go-companion')),work=await openFollow(await create('standard'));
   for(const phase of ['cold-session','warm-session']){
    const id='PERF_PAIR_'+i+'_'+(phase==='cold-session'?'COLD':'WARM');
    // Alternate pair order; identical prompt and provider delays.
    for(const [kind,obs] of i%2?[['work',work],['chat',chat]]:[['chat',chat],['work',work]])await simple(obs,id,phase,kind);
   }
   chat.ws.terminate();work.ws.terminate();
 }
 evidence.samples=pairs;
 evidence.aggregate={};
 for(const phase of ['cold-session','warm-session'])for(const kind of ['chat','work']){
  const group=pairs.filter(x=>x.phase===phase&&x.kind===kind);
  evidence.aggregate[phase+'-'+kind]=Object.fromEntries([...metrics,'titleRequests','totalJsonBytes','promptBytes','systemBytes','toolsCount','toolsBytes'].map(k=>[k,stats(group.map(x=>x[k]))]));
 }
 console.log('AGGREGATE',JSON.stringify(evidence.aggregate));
 const direct=await openFollow(await create('dsh-go-companion')),before=(await readIndex()).length;
 let req=await sendPrompt(direct,'PERF_DIRECT 请直接读取 direct.txt 的内容后告诉我。');
 const end=await waitFor(()=>actualEnd(direct,req.t),'direct native end');
 let ev=await events(direct.sessionId);
 const directVisible=[...direct.attempts.values()].filter(a=>a.turn===end.event.data.turn).flatMap(a=>a.deltas).sort((a,b)=>a.at-b.at);
 const dr=requests.filter(r=>r.sessionId===direct.sessionId&&r.id==='PERF_DIRECT'&&r.kind!=='title');
 check('direct simple native tool, no delegated Work, real natural Chat',ev.filter(e=>e.type==='tool/call'&&e.data.name==='read').length===1&&JSON.stringify(ev.filter(e=>e.type==='tool/result')).includes('PERF_DIRECT_CONTENT')&&directVisible.map(x=>x.text).join('').includes('PERF_DIRECT_CONTENT')&&(await readIndex()).length===before&&dr.length===2,{readCalls:ev.filter(e=>e.type==='tool/call'&&e.data.name==='read').length,actualRead:JSON.stringify(ev.filter(e=>e.type==='tool/result')).includes('PERF_DIRECT_CONTENT'),visible:directVisible.map(x=>x.text).join('').includes('PERF_DIRECT_CONTENT'),workCreated:(await readIndex()).length-before,requests:dr.map(r=>r.kind)});
 evidence.direct={visibleTtftMs:ms(directVisible[0].at-req.t),nativeEndMs:ms(end.t-req.t),physicalRequests:dr.length,workTasks:0,firstProviderMs:ms(dr[0].requestAt-req.t),finalProviderMs:ms(dr.at(-1).requestAt-req.t)};
 const parallel=await openFollow(await create('dsh-go-companion'));
 req=await sendPrompt(parallel,'PERF_PARALLEL 请独立整理 alpha 报告；另独立整理 beta 报告。');
 let nextQueued=null;
 if(ownerDuringWorkers){
   await waitFor(()=>parallel.frames.find(f=>f.event.type==='tool/call'&&f.event.data?.name==='zy_read'),'first dispatch still active');
   nextQueued=await sendPrompt(parallel,'PERF_PAIR_DURING_WORK 现在回答一个简单的问候，不要打断或取消刚才两个任务。');
 }
 const initialEnd=await waitFor(()=>actualEnd(parallel,req.t),'parallel acceptance native end');
 let during=null;
 if(ownerDuringWorkers){
   const held=await readIndex();
   check('new owner queue request physically accepted before original foreground ended',nextQueued.acceptedAt<initialEnd.t,{queueBeforeEndMs:ms(initialEnd.t-nextQueued.acceptedAt)});
   check('B27 foreground native Chat ended while two assigned child tasks remain in flight',held.filter(x=>x.chat.sessionId===parallel.sessionId&&x.review!=='delivered').length===2);
   const admissions=await events(parallel.sessionId);
   evidence.admissionDebug={nativeRows:held.filter(x=>x.chat.sessionId===parallel.sessionId).map(x=>({phase:x.phase,anchor: x.anchorSeq,durable:x.nativePromptDurable,eventSeq:x.admissionEventSeq,origin:!!x.originChatMessageId,reportPhase:x.admissionReportPhase})),admissionEvents:admissions.filter(e=>e.type==='plugin:dsh-go-bridge/task-admission').length,turnEnd:initialEnd.event.data};
   const next=nextQueued;
   const ownerEvent=await waitFor(async()=>{const history=await events(parallel.sessionId);return history.find(e=>e.type==='user/message'&&e.data?.source?.rpcId===next.requestId&&e.seq>initialEnd.event.seq);},'next owner prompt actually claimed into native history');
   const nextTurn=await waitFor(async()=>{
     const history=await events(parallel.sessionId);
     // An earlier inbox/spliced queue event belongs to the old running turn.
     // It is not the later actual user/message claim; join exact native seqs.
     const starts=history.filter(e=>e.type==='turn/start'&&e.seq>initialEnd.event.seq);
     const start=starts.filter(e=>e.seq<=ownerEvent.seq).at(-1)??starts.find(e=>e.seq>=ownerEvent.seq);
     return start&&start.data.turn!==initialEnd.event.data.turn?parallel.frames.find(f=>f.event.seq===start.seq):null;
   },'separate owner turn matched to its actual native message');
   const done=await waitFor(()=>actualEnd(parallel,next.t,nextTurn.event.data.turn),'new owner Chat while Work runs');
   const seen=[...parallel.attempts.values()].filter(a=>a.turn===done.event.data.turn&&a.text.includes('你好，今天可以轻松一点。'));
   const heldAfter=(await readIndex()).filter(x=>x.chat.sessionId===parallel.sessionId);
   check('B27 subsequent owner message gets actual separate native Chat reply before children finish',seen.length===1&&heldAfter.length===2&&heldAfter.every(x=>x.review!=='delivered'),{separateTurn:nextTurn.event.data.turn,terminal:done.event.data,events:(await events(parallel.sessionId)).filter(e=>e.seq>=ownerEvent.seq).map(e=>({type:e.type,seq:e.seq,reason:e.type==='turn/end'?e.data?.reason:null,text:e.type==='assistant/message'?textOf(e.data?.message?.content):undefined})),seen:seen.length,nativeRows:heldAfter.map(x=>({phase:x.phase,status:x.lastStatus,review:x.review}))});
   during={replyMs:ms(seen[0].deltas[0].at-next.t),endMs:ms(done.t-next.t),ongoingWork:heldAfter.length};
   holdWorkers=false;workerGate.resolve();
 }
 const rows=await waitFor(async()=>{const r=(await readIndex()).filter(x=>x.chat.sessionId===parallel.sessionId);return r.length===2&&r.every(x=>x.review==='delivered')?r:null;},'parallel original Chat actual result received',60000);
 ev=await events(parallel.sessionId);
 const reports=rows.map(r=>ev.find(e=>e.type==='assistant/message'&&e.data.message.id===r.deliveredMessageId));
 const workerEvents=await Promise.all(rows.map(r=>events(r.work.sessionId)));
 check('complex two independent native workers actually read distinct files and report to originating Chat',rows[0].work.sessionId!==rows[1].work.sessionId&&workerEvents.every((e,i)=>e.filter(x=>x.type==='tool/call'&&x.data.name==='read').length===1&&JSON.stringify(e.filter(x=>x.type==='tool/result')).includes(rows[i].goal.includes('本次唯一执行目标：'+objectiveA)?'PERF_ALPHA_CONTENT':'PERF_BETA_CONTENT'))&&reports.every(Boolean)&&JSON.stringify(reports).includes('PERF_ALPHA_CONTENT')&&JSON.stringify(reports).includes('PERF_BETA_CONTENT'));
 const attempts=[...parallel.attempts.values()];
 const ack=attempts.find(a=>a.text.includes('两项工作已分别安排'));
 const admissions=ev.filter(e=>e.type==='plugin:dsh-go-bridge/task-admission');
 const durableAck=admissions.length===2&&rows.every(r=>admissions.some(e=>e.data.taskId===r.taskId&&e.data.requestId===r.requestId&&e.data.originChatMessageId===r.originChatMessageId&&e.data.workSessionId===r.work.sessionId&&e.seq===r.admissionEventSeq&&Number.isInteger(e.data.acceptedWorkEventSeq)));
 const ackFrame=parallel.frames.find(f=>admissions.some(e=>e.seq===f.event.seq));
 const firstResponse=attempts.find(a=>a.text.includes('我先分别处理这两份报告。'));
 const firstToolStart=parallel.frames.find(f=>f.event.type==='tool/call'&&f.event.data?.name==='zy_read');
 check('natural first response really streams before dispatch in same native model step',!!firstResponse&&!!firstToolStart&&firstResponse.deltas[0].at<firstToolStart.t);
 const reportAttempts=attempts.filter(a=>a.text.includes('PERF_ALPHA_CONTENT')||a.text.includes('PERF_BETA_CONTENT'));
 const w=requests.filter(r=>['alpha-worker','beta-worker'].includes(r.role));
 const a=w.filter(r=>r.role==='alpha-worker'),b=w.filter(r=>r.role==='beta-worker');
 const overlap=Math.min(a[0].endAt,b[0].endAt)-Math.max(a[0].requestAt,b[0].requestAt);
 check('parallel worker physical model requests overlap; actual durable admission or natural ack before report',overlap>0&&(durableAck&&ackFrame||ack)&&reportAttempts.length>=1&&(ackFrame?.t??ack.deltas[0].at)<Math.min(...reportAttempts.map(r=>r.deltas[0].at)),{overlapMs:ms(overlap),nativeAdmissions:admissions.length,durableAck,modelAck:!!ack,reports:reportAttempts.length});
 const accepts=ev.filter(e=>e.type==='tool/result'&&e.data.message?.content?.some(c=>c.type==='text'&&String(c.text).includes('"status":"accepted"')));
 const acceptReceived=parallel.frames.filter(f=>accepts.some(e=>e.seq===f.event.seq));
 if(ownerDuringWorkers){
  const physicalChat=requests.filter(r=>r.sessionId===parallel.sessionId&&r.kind==='ack');
  if(nativeYield){
    const yieldEvent=ev.find(e=>e.type==='plugin:dsh-go-bridge/foreground-yield'&&e.data?.turn===initialEnd.event.data.turn);
    const intents=ev.filter(e=>e.type==='plugin:dsh-go-bridge/owner-intent'&&e.data?.phase==='accepted');
    check('native runtime actually releases foreground at settled batch boundary without invoking a delayed acknowledgement model; two exact native intents and admissions',durableAck&&physicalChat.length===0&&yieldEvent?.data?.accepted===2&&yieldEvent.data.unknown===0&&yieldEvent.data.rejected===0&&yieldEvent.seq<initialEnd.event.seq&&intents.length===2&&intents.every(i=>rows.some(r=>r.taskId===i.data.resultId&&r.requestId===i.data.requestId))&&initialEnd.event.data.reason.kind==='completed',{nativeAdmissions:admissions.length,physicalAcknowledgementRequests:physicalChat.length,yieldSeq:yieldEvent?.seq,acceptedIntents:intents.length});
  }else check('B30 native Work admission is durable and foreground naturally reports the fully settled batch before yielding',durableAck&&physicalChat.length===1&&physicalChat[0].batchOutcomeHint&&initialEnd.event.data.reason.kind==='completed',{nativeAdmissions:admissions.length,naturalModelAck:physicalChat.length});
 }
 evidence.parallel={during,initialEndMs:ms(initialEnd.t-req.t),ackVisibleMs:ms((ackFrame?.t??ack?.deltas[0]?.at)-req.t),taskAcceptVisibleMs:acceptReceived.map(x=>ms(x.t-req.t)),firstWorkerProviderMs:ms(Math.min(a[0].requestAt,b[0].requestAt)-req.t),overlapMs:ms(overlap),workerFirstProviderGapMs:ms(Math.abs(a[0].requestAt-b[0].requestAt)),allResultVisibleMs:ms(Math.max(...reportAttempts.flatMap(r=>r.deltas.map(d=>d.at)))-req.t),workTasks:rows.length,physicalWorkRequests:w.length,reviewPhysicalRequests:requests.filter(r=>r.sessionId===parallel.sessionId&&r.kind==='review').length};
 if(ownerDuringWorkers){
  const pressure=await openFollow(await create('dsh-go-companion'));
  const pr=await sendPrompt(pressure,'PERF_PAIR_ROUTE_PRESSURE 请读取 direct.txt 与 beta.txt 核对资料；接下来独立整理 alpha 报告。');
  await waitFor(()=>actualEnd(pressure,pr.t),'native pressure foreground end');
  const actual=await waitFor(async()=>{const v=(await readIndex()).filter(x=>x.chat.sessionId===pressure.sessionId);return v.length===1&&v[0].review==='delivered'?v[0]:null;},'native pressure independent Work result',60000);
  const physical=requests.filter(x=>x.sessionId===pressure.sessionId&&x.id==='PERF_PAIR_ROUTE_PRESSURE');
  check('B27 after two actual direct tools, current native pressure context enables an independent Work instead of another repeated foreground tool',physical.some(x=>x.kind==='pressure-dispatch'&&x.orchestrationInstruction)&&(physical.some(x=>x.kind==='pressure-ack'&&x.orchestrationAccepted)||Number.isInteger(actual.admissionEventSeq))&&physical.filter(x=>x.kind==='pressure-tool-1'||x.kind==='pressure-tool-2').length===2&&actual.review==='delivered',physical.map(x=>x.kind));
 }

 }
 evidence.success=true;
}catch(e){evidence.success=false;evidence.error=String(e.message).slice(0,300);if(effortOnly&&customEffort)evidence.localAdapterDiagnostics=hostLog.split('\n').filter(x=>/pi-ai|synthetic-effort|model-unavailable|invalid.*model|reasoningEfforts/i.test(x)).map(x=>x.replace(/token=[A-Za-z0-9_-]+/g,'token=[redacted]').slice(0,250)).slice(-10);console.error('FAIL',evidence.error);process.exitCode=1;}
finally{evidence.finishedAt=new Date().toISOString();evidence.syntheticModelRequestCount=requests.length;evidence.providerRequests=requests.map(r=>({kind:r.kind,role:r.role,id:r.id,model:r.model,thinkingType:r.thinkingType,reasoningEffort:r.reasoningEffort,wireHasEffort:r.wireHasEffort,wireProtocol:r.wireProtocol,reasoningBudget:r.reasoningBudget,totalJsonBytes:r.totalJsonBytes,systemBytes:r.systemBytes,toolsBytes:r.toolsBytes,messagesBytes:r.promptBytes,toolsCount:r.toolsCount,ruleCounts:r.ruleCounts,firstTextMs:r.firstTextAt===undefined?null:ms(r.firstTextAt-r.requestAt),totalMs:r.endAt===undefined?null:ms(r.endAt-r.requestAt)}));for(const ws of follows)ws.terminate();await stop().catch(()=>{});mock.closeAllConnections();await new Promise(r=>mock.close(r));if(browserFixture){browserFixture.closeAllConnections();await new Promise(r=>browserFixture.close(r));}const out=process.env.ZY_PERF_EVIDENCE;if(out)await writeFile(out,JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));await rm(root,{recursive:true,force:true});}
