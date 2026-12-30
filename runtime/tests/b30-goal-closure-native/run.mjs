// Actual native rc.4 + actual bridge routes against a strict loopback
// OpenAI-completions fixture. Never reads live DSH_HOME, credentials or history.
import {spawn} from 'node:child_process';import {createServer} from 'node:http';import {randomUUID,createHash} from 'node:crypto';import {mkdtemp,mkdir,readFile,writeFile,stat} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,dirname,resolve} from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url)),repo=resolve(here,'../../..'),bridge=process.env.ZY_B30_TEST_BRIDGE??join(repo,'runtime/bridge/dsh-go-bridge'),prefix=process.env.DSH_PREFIX;assert(prefix,'DSH_PREFIX required');assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-b30-goal-closure-')),home=join(root,'home'),dshHome=join(home,'.dsh'),cwd=join(root,'workspace'),key='synthetic-no-credential';await mkdir(dshHome,{recursive:true});await mkdir(cwd);await writeFile(join(cwd,'sample.txt'),'SYNTHETIC FIXTURE\n');
const evidence={checks:[],wire:[],synthetic:true,actualEngine:'0.3.0-rc.4',actualModelRequestsExternal:0,baseline:process.env.ZY_B30_TEST_BASELINE==='1',clock:'isolated process Date.now offset, not system time'},check=(n,ok,extra)=>{evidence.checks.push({name:n,ok:!!ok,...(extra?{extra}:{})});console.log(ok?'PASS':'FAIL',n,extra??'');assert(ok,n);};
const sleep=n=>new Promise(r=>setTimeout(r,n));async function waitFor(fn,label,limit=60000){const end=Date.now()+limit;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(100);}throw Error('timeout '+label);}
const tx=v=>typeof v==='string'?v:Array.isArray(v)?v.map(tx).join('\n'):v&&typeof v==='object'?tx(v.text??v.content):'';
let phase='start',simNow=Date.parse('2026-12-30T10:00:00+08:00'),planCall=0,acceptCall=0;
const baseline=process.env.ZY_B30_TEST_BASELINE==='1';
const step=(letter)=>({action:'step',objective:'Produce '+letter+'-ONLY file',criteria:'Verify '+letter+' file contains '+letter+'-proof',requiredCapabilities:['work','files'],checks:[{type:'file-contains',path:letter.toLowerCase()+'.txt',values:[letter+'-proof']}],reason:'isolated goal step',acceptance:'Both A and B files with checked contents'});
const server=createServer(async(req,res)=>{
 let raw='';for await(const b of req)raw+=b;let body;try{body=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
 const messages=body.messages??[],system=messages.filter(m=>['system','developer'].includes(m.role)).map(m=>tx(m.content)).join('\n'),user=tx([...messages].reverse().find(m=>m.role==='user')?.content);
 const all=messages.map(m=>tx(m.content)).join('\n'),last=messages.at(-1);
 const type=system.includes('独立整体目标验收员')?'goal.acceptance':system.includes('目标推进器')?'goal.plan':system.includes('交付验收员')?'goal.verify':system.includes('检索计划')||system.includes('检索规划')?'feed.plan':system.includes('动态编辑')?'feed.compose':system.includes('个人机会发现器')?'ideas':'native';
 const sid=String(req.headers['x-opencode-session']??'');
 evidence.wire.push({phase,type,stream:body.stream===true,transport:sid.startsWith('growth-helper-')?'growth-helper':sid?'native':'missing',model:body.model});
 let out='Synthetic auxiliary acknowledgement',tool=null;
 if(type==='goal.plan'){
  planCall++;
  const payload=JSON.parse(user);
  out=JSON.stringify(payload.goal?.title==='Legacy capped budget'?step('B'):planCall===1?step('A'):planCall===3?step('B'):{action:'done',reason:'fixture proposes complete; must not itself be decisive'});
 }else if(type==='goal.acceptance'){
  acceptCall++;const p=JSON.parse(user);
  check('whole acceptance receives full original requirement fields, actual task sources',p.requirements.some(r=>r.field==='title'&&r.text.includes('A and B'))&&p.requirements.some(r=>r.field==='description'&&r.text.includes('B-proof'))&&p.sources.every(s=>s.taskId&&s.nativeRevision!==null),{sourceCount:p.sources.length,acceptCall});
  const references=p.sources.map(s=>({stepId:s.stepId,taskId:s.taskId,nativeRevision:s.nativeRevision,evidenceId:s.evidenceId,evidenceQuote:s.evidence.slice(0,Math.min(100,s.evidence.length))}));
  const rows=p.requirements.map(r=>({field:r.field,sourceQuote:r.text,verdict:'pass',references}));
  // Deliberately incomplete, grounded but omits the entire second owner field.
  out=JSON.stringify({verdict:'pass',reason:'fixture deliberate omission on first acceptance',items:acceptCall===1?rows.filter(r=>r.field==='title'):rows});
 }else if(type==='feed.plan')out=JSON.stringify({goal:'fixture',queries:[],checks:[],controls:[]});
 else if(type==='feed.compose')out='[]';
 else if(type==='ideas')out='{"proposals":[]}';
 else if(type==='native'){
  const letter=all.includes('本步骤目标】Produce B-ONLY file')||all.includes('本次唯一执行目标：Produce B-ONLY file')?'B':
    all.includes('本步骤目标】Produce A-ONLY file')||all.includes('本次唯一执行目标：Produce A-ONLY file')?'A':null;
  const toolNames=(body.tools??[]).map(t=>t.function?.name??t.name);
  const nativeWorker=letter&&toolNames.includes('bash')&&!system.includes('这是有原生工具能力的知遥主对话。');
  if(nativeWorker){
   const hadTool=messages.some(m=>m.role==='tool'&&tx(m.content).includes(letter+'-proof'));
   if(hadTool)out='Actual file '+letter+' contains '+letter+'-proof; native bash verified it.';
   else tool={name:'bash',args:{description:'Create and independently read isolated fixture file '+letter,command:"printf '%s\\n' '"+letter+"-proof' > "+letter.toLowerCase()+".txt && cat "+letter.toLowerCase()+".txt"}};
  }
 }
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});const id='chatcmpl-'+randomUUID();
 const send=(delta,finish_reason=null,usage)=>res.write('data: '+JSON.stringify({id,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:body.model,choices:[{index:0,delta,finish_reason}],...(usage?{usage}:{})})+'\n\n');
 if(tool){send({role:'assistant',tool_calls:[{index:0,id:'call-'+randomUUID(),type:'function',function:{name:tool.name,arguments:JSON.stringify(tool.args)}}]});send({},'tool_calls',{prompt_tokens:12,completion_tokens:5,total_tokens:17});}
 else{send({role:'assistant',content:out});send({},'stop',{prompt_tokens:12,completion_tokens:5,total_tokens:17});}
 res.end('data: [DONE]\n\n');
});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const endpoint=`http://127.0.0.1:${server.address().port}/v1`,budgetDir=join(root,'budget'),plugin=join(repo,'runtime/plugins/zy-research-budget/index.mjs');let child,base,cookie;
async function boot(source,label){phase=label;const offset=simNow-Date.now();const patchText=await readFile(join(source,'cordis.patch.yml'),'utf8');let shared=patchText.split('    # --- shared rows ---\n')[1];shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(source,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(source,'lib/companion/live-persona.js'));const {controlOverlay}=await import(pathToFileURL(join(source,'lib/companion/control-overlay.js')));shared=controlOverlay(shared,source)+`\n    - id: fixture-budget\n      name: ${plugin}\n    - id: fixture-go\n      name: ${join(here,'../b26-owner-growth-native/fixture.mjs')}\n`;
 const overlay=join(root,label+'.yml');await writeFile(overlay,`- insert:\n    - id: dsh-go-bridge\n      name: ${join(source,'lib/index.js')}\n      config:\n        appExecHosts: true\n${shared}\n- id: agent-default-model\n  config:\n    provider: custom-go\n    model: synthetic-default\n    reasoningEffort: low\n- id: llm-pi-ai\n  config:\n    providers:\n      custom-go:\n        apiKeyEnv: FIXTURE_KEY\n        api: openai-completions\n        baseURL: ${endpoint}\n        models:\n          - id: synthetic-growth\n            input: [text]\n            contextWindow: 1000000\n            maxTokens: 384000\n            reasoningEfforts: {low: low, medium: medium, high: high}\n          - id: synthetic-default\n            input: [text]\n            contextWindow: 1000000\n            maxTokens: 384000\n            reasoningEfforts: {low: low, medium: medium, high: high}\n`);
 let launchUrl=null,log='';child=spawn(process.execPath,['--import',join(here,'clock.mjs'),join(prefix,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',overlay,'--host','127.0.0.1','--port','0','--no-open'],{cwd:root,env:{HOME:home,DSH_HOME:dshHome,PATH:process.env.PATH,LANG:'C.UTF-8',TZ:'Asia/Shanghai',DSH_TELEMETRY_DISABLED:'1',ZY_B30_FIXTURE_ONLY:'1',ZY_B30_FIXTURE_CLOCK_OFFSET:String(offset),FIXTURE_KEY:key,ZY_B26_LOCAL_GO_ENDPOINT:endpoint,ZY_LIFE_OFFICIAL_PATHS:'https://example.com/news/',ZY_BUDGET_DIR:budgetDir,ZY_BUDGET_PROVIDER:'custom-go',ZY_BUDGET_MODEL:'synthetic-default'},stdio:['ignore','pipe','pipe']});const capture=b=>{log+=String(b);launchUrl=log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1]??launchUrl;};child.stdout.on('data',capture);child.stderr.on('data',capture);
 await waitFor(()=>{if(child.exitCode!==null)throw Error('isolated host exited; '+log.replace(/token=[A-Za-z0-9_-]+/g,'token=[redacted]').slice(-1200));return launchUrl;},'local startup',90000);base=new URL(launchUrl).origin;const response=await fetch(launchUrl,{redirect:'manual'});cookie=response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');assert(cookie);}
async function stop(){if(child&&child.exitCode===null){child.kill('SIGTERM');await waitFor(()=>child.exitCode!==null||child.signalCode!==null,'stop',10000).catch(()=>child.kill('SIGKILL'));}}
async function web(path,body,method=body===undefined?'GET':'POST',auth=true){const response=await fetch(base+'/dsh-go/v1/'+path,{method,headers:{...(auth?{cookie,origin:base}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});let data;try{data=await response.json();}catch{data=null;}return {status:response.status,body:data};}
async function rpc(method,args={}){const response=await fetch(base+'/api/'+method,{method:'POST',headers:{cookie,origin:base,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{args}})});const data=await response.json();assert.equal(data.result.ok,true,JSON.stringify(data.result.error));return data.result.value;}

const scheduleFixture=join(dshHome,'zy-life','owner','state.json');
const selection={provider:'custom-go',model:'synthetic-growth',reasoningEffort:'low'};
const readGoal=async id=>(await web('zy/goals/'+id)).body.goal;
const readSchedule=async()=>(await web('zy/schedule')).body.schedule;
const tick=async()=>(await web('zy/schedule/tick',{})).body;
async function jump(ms,label,{due=false,preferGoals=false}={}){
 await stop();
 if(due||preferGoals){const d=JSON.parse(await readFile(scheduleFixture,'utf8'));if(due)d.schedule.nextRunAt=new Date(ms-1000).toISOString();if(preferGoals)d.schedule.lastRunKind='feed';await writeFile(scheduleFixture,JSON.stringify(d));}
 simNow=ms;await boot(bridge,label);
}
async function finish(id,letter){
 const g=await waitFor(async()=>{const x=await readGoal(id),st=x.autonomy.steps.at(-1);if(st&&!st.taskId&&['failed','blocked','cancelled'].includes(st.status))throw Error('native admission unavailable: '+st.failureReason+' '+st.lastError);if(st?.taskId){await web('zy/goals/'+id+'/work-sync',{taskId:st.taskId});const current=await readGoal(id);if(current.autonomy.steps.at(-1)?.verification?.verified)return current;if(['failed','cancelled','blocked'].includes(current.autonomy.steps.at(-1)?.status))throw Error('native Work failed: '+JSON.stringify({failure:current.autonomy.steps.at(-1)?.failureReason,summary:current.autonomy.steps.at(-1)?.resultRef?.summary}));}return null;},'actual native file task '+letter,70000);
 const content=await readFile(join(cwd,letter.toLowerCase()+'.txt'),'utf8');
 check('native Work actual '+letter+' file bytes and native verified revision',content.trim()===letter+'-proof'&&g.autonomy.steps.at(-1).resultRef.source==='native-adapter'&&g.autonomy.steps.at(-1).verification.deliverableStatus==='passed',{bytes:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex'),nativeRevision:g.autonomy.steps.at(-1).resultRef.nativeRevision});
 return g;
}
let failure;
try{
 await boot(bridge,'day1-init');
 check('fresh isolated native owner state, no real inference',(await web('zy/goals')).body.items.length===0&&evidence.wire.length===0);
 const chat=(await rpc('session/create',{request:{cwd,agentPreset:'dsh-go-companion'}})).sessionId;
 const main=(await web('zy/main-chat')).body.mainChat;
 const bind=await web('zy/main-chat',{action:'bind',sessionId:chat,expectedRevision:main.revision,confirm:true});check('real owner canonical Chat binds',bind.status===200);
 const cfg=await web('zy/schedule',{mode:'custom',timeWindow:{startHour:8,endHour:23},custom:{intervalMinutes:5,maxRunsPerDay:1},budget:{maxRunsPerDay:1,maxModelUnitsPerDay:1},growthModelSelection:selection,approvals:{paidModel:true,unattendedRun:true},goals:{enabled:true},ideas:{enabled:false}},'PUT');
 check('owner explicit isolated daily budget one call, one run',cfg.status===200);
 const budget=(await web('owner-budget')).body;
 const grant=await web('owner-budget',{revision:budget.revision,action:'grant',selection,purpose:'growth',maxCallsPerDay:30,expiresInDays:20,confirmProviderCap:true});
 check('actual loopback model grant',grant.status===200,{status:grant.status});
 const create=await web('zy/goals',{title:'Produce verified files A and B',description:'A must contain A-proof; B must contain B-proof.',category:'other',chatSessionId:chat,requestId:'b30-goal-closure-1'});
 check('actual owner goal creation',create.status===201);
 const id=create.body.goal.id;
 check('actual owner goal autonomy', (await web('zy/goals/'+id+'/autonomy',{action:'enable',expectedPolicyVersion:0,autoComplete:true,limits:{maxSteps:2,maxReplans:1}})).status===200);
 await jump(Date.parse('2026-12-30T10:06:00+08:00'),'day1-A',{due:true,preferGoals:true});
 if(baseline){await rpc('session/prompt',{request:{sessionId:chat,requestId:randomUUID(),content:[{type:'text',text:'Fixture wake original Chat'}],mode:'queue'}});await waitFor(async()=>{const e=await rpc('session/events',{request:{address:{kind:'session',sessionId:chat},maxMessages:20}});return e.records.some(r=>r.event?.type==='turn/end');},'baseline original Chat active');}
 const first=await tick();
 check('real scheduler admits first Work only',first.runKind==='goals'&&first.goalAction==='step',{reason:first.reason,dispatch:first.dispatch?.reason,run:first.run?.reason});
 const g1=await finish(id,'A');
 check('A verified; owner B remains unwritten',g1.phase==='active'&&g1.autonomy.steps.length===1&&!(await stat(join(cwd,'b.txt')).catch(()=>null)));
 await jump(Date.parse('2026-12-30T11:00:00+08:00'),'day1-cap',{due:true});
 const cap=await tick(); const next=cap.schedule.nextRunAt;
 check(baseline?'baseline reproduces skipped calendar day':'next budget window is next civil day, not day+2',cap.reason==='daily-budget'&&next===new Date(baseline?'2027-01-01T08:00:00+08:00':'2026-12-31T08:00:00+08:00').toISOString(),{next});
 await jump(Date.parse(next)+1000,'day2-done',{preferGoals:true});
 const done=await tick(),g2=await readGoal(id);
 if(baseline){
  check('baseline reproduces auto-completion despite missing B',g2.phase==='completed'&&g2.autonomy.steps.length===1&&acceptCall===0);
 }else{
  check('planner done persists acceptance pending, not completion',g2.phase==='active'&&!!g2.autonomy.completionPending&&planCall===2&&acceptCall===0,{reason:done.run?.reason});
  const nextVerify=Date.parse(g2.autonomy.nextEvaluateAt);
  check('one-unit budget defers independent verification until next owner window',nextVerify===Date.parse('2027-01-01T08:00:00+08:00'));
  // Owner stop/restore is a real HTTP policy change, before any verifier.
  await web('zy/schedule/stop',{reason:'fixture owner stop'});
  const stopped=await tick();check('Owner emergency stop prevents pending acceptance model call',stopped.reason==='emergency-stopped'&&acceptCall===0);
  await web('zy/schedule/resume',{});
  await jump(nextVerify+1000,'day3-omission',{due:true,preferGoals:true});
  const omitted=await tick(),g3=await readGoal(id);
  check('grounded yet incomplete whole-goal verdict is rejected after real restart',g3.phase==='active'&&g3.autonomy.blockedReason==='overall-requirements-not-covered'&&acceptCall===1&&planCall===2,{reason:omitted.reason});
  check('one acceptance call is charged exactly one shared unit',(await readSchedule()).runsToday.modelUnits===1);
  await jump(Date.parse('2027-01-02T08:00:02+08:00'),'day4-B',{due:true,preferGoals:true});
  const second=await tick();check('actual planner repairs missing B without repeating A',second.goalAction==='step'&&planCall===3);
  const g4=await finish(id,'B');
  check('two owner-authorized steps; distinct native tasks and stable first ID',g4.autonomy.steps.length===2&&g4.autonomy.stepsConsumed===2&&g4.autonomy.steps[0].taskId===g1.autonomy.steps[0].taskId&&g4.autonomy.steps[0].taskId!==g4.autonomy.steps[1].taskId);
  await jump(Date.parse('2027-01-03T08:00:02+08:00'),'day5-done',{due:true,preferGoals:true});await tick();
  check('at maxSteps, final verification can still be requested without new Work',(await readGoal(id)).autonomy.completionPending!=null);
  await jump(Date.parse('2027-01-04T08:00:02+08:00'),'day6-verified',{due:true,preferGoals:true});await tick();
  const final=await readGoal(id);
  check('complete original A+B coverage with real native and file evidence after six simulated days',final.phase==='completed'&&final.completedBy==='auto'&&final.autonomy.wholeGoalAcceptance?.items.length===2&&final.autonomy.steps.length===2&&acceptCall===2&&planCall===4);
  check('same goal, native files and step counter persist after restart; no extra planning',await (async()=>{await jump(Date.parse('2027-01-05T08:00:02+08:00'),'day7-restart',{due:true});const g=await readGoal(id);return g.phase==='completed'&&g.autonomy.stepsConsumed===2&&g.autonomy.steps.map(s=>s.taskId).join(',')===final.autonomy.steps.map(s=>s.taskId).join(',')&&planCall===4&&acceptCall===2;})());
 }
 // Exercise the historical 24-row projection at exact owner max50 with a real
 // persistent JSON fixture (not 50 actual provider calls). Baseline admitted #51.
 const legacy=await web('zy/goals',{title:'Legacy capped budget',description:'Synthetic legacy retained history',category:'other',chatSessionId:chat,requestId:'b30-legacy-50'});
 check('legacy test owner goal creates',legacy.status===201);const legacyId=legacy.body.goal.id;
 await web('zy/goals/'+legacyId+'/autonomy',{action:'enable',expectedPolicyVersion:0,autoComplete:false,limits:{maxSteps:50,maxReplans:10}});
 await stop();const fixture=JSON.parse(await readFile(scheduleFixture,'utf8')),lg=fixture.goals.find(g=>g.id===legacyId);
 lg.autonomy.steps=Array.from({length:24},(_,i)=>({id:'step-'+String(i+27).padStart(4,'0'),status:'superseded'}));
 lg.autonomy.stepSeq=50;delete lg.autonomy.stepsConsumed;lg.autonomy.state='idle';lg.autonomy.nextEvaluateAt='2027-01-06T00:00:00.000Z';
 fixture.schedule.nextRunAt='2027-01-06T00:00:00.000Z';fixture.schedule.lastRunKind='feed';await writeFile(scheduleFixture,JSON.stringify(fixture));
 simNow=Date.parse('2027-01-06T08:00:01+08:00');await boot(bridge,'legacy-owner-cap');
 if(baseline){await rpc('session/prompt',{request:{sessionId:chat,requestId:randomUUID(),content:[{type:'text',text:'Fixture wake original Chat for legacy budget proof'}],mode:'queue'}});await waitFor(async()=>{const e=await rpc('session/events',{request:{address:{kind:'session',sessionId:chat},maxMessages:20}});return e.records.some(r=>r.event?.type==='turn/end');},'baseline original Chat active');}
 const legacyTick=await tick(),legacyNow=await readGoal(legacyId);
 check(baseline?'baseline reproduces 51st admission from retained history':'legacy 24-row projection preserves owner max50, no #51',baseline?legacyNow.autonomy.stepSeq===51&&legacyNow.autonomy.steps.some(s=>s.id==='step-0051'):legacyNow.autonomy.stepSeq===50&&legacyNow.autonomy.stepsConsumed===50&&legacyNow.autonomy.blockedReason==='step-budget-reached'&&legacyNow.autonomy.steps.length===24,{run:legacyTick.run?.reason,used:legacyNow.autonomy.stepSeq,retained:legacyNow.autonomy.steps.length});
}catch(e){failure=e;console.error('FAIL',String(e?.message??e));}
finally{await stop();server.closeAllConnections();await new Promise(r=>server.close(r));const out=process.env.ZY_B30_EVIDENCE??join(root,'evidence.json');await writeFile(out,JSON.stringify(evidence,null,2));console.log('evidence',out);process.exitCode=failure?1:0;}
