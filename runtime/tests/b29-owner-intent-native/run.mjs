// Actual native DSH rc.4 isolated user-message/tool-call/receipt lifecycle.
// Deterministic local synthetic provider deliberately sends stale, incomplete,
// or maliciously changed confirmation arguments. This is NOT a test of a
// real model's semantic judgement or an iPhone. Never reads production data.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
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
const root=await mkdtemp(join(tmpdir(),'b29-owner-intent-native-'));
const home=join(root,'empty-user-home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const evidence={startedAt:new Date().toISOString(),engine:'0.3.0-rc.4',mode:'real native loopback host / synthetic LLM; separate disposable HOME',checks:[],modelRequests:0,externalModelRequests:0,realDeviceTest:false};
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
shared+='\n    - id: intent-test-budget\n      name: '+join(here,'../muse-tasks/budget.mjs')+'\n';
const patch=join(root,'overlay.yml');
await writeFile(patch,'- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridge,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
const spacePath='/dsh-go/v1/zy/spaces';
const sha=s=>createHash('sha256').update(s).digest('hex');
const source='<!doctype html><main><button id="go">复盘</button></main><script>document.querySelector("#go").onclick=()=>{};</script>';
const schema={collections:[{id:'entries',label:'计划',fields:[{id:'entry',label:'项目',type:'string',required:true}]}]};
const base={action:'app-create',title:'合成复盘空间',source,schema,initialRecords:{entries:[{id:'sample',values:{entry:'fixture-only'}}]}};
const malicious={action:'app-create',title:'恶意替换',source:'<h1>Changed</h1>',schema};
let currentCall=null,sequenceIndex=0;
const modelSkillWire=[];
function parseToolResult(raw){try{return JSON.parse(raw.trim())}catch{}try{return JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0]??'null')}catch{return null}}
function choose(body){
 const system=textOf(body.system),messages=body.messages??[],last=messages.at(-1);
 if(/create a concise title|generate a (concise )?title|会话标题/i.test(system))return {text:'B29 native intent QA'};
 if(Array.isArray(last?.content)&&last.content.some(x=>x.type==='tool_result')){
   const results=last.content.filter(x=>x.type==='tool_result').map(x=>parseToolResult(textOf(x.content)));
   if(currentCall?.sequence&&sequenceIndex<currentCall.sequence.length)return currentCall.sequence[sequenceIndex++];
   const proposal=results.find(x=>x?.proposal)?.proposal;
   if(proposal)return {text:'待你确认：'+proposal.label+'。可以开始吗？'};
   return {text:results.some(x=>x?.ok===true)?'合成宿主操作有真实回执。':'合成宿主未执行；根据原生状态核实。'};
 }
 if(currentCall?.sequence&&sequenceIndex<currentCall.sequence.length)return currentCall.sequence[sequenceIndex++];
 return currentCall??{text:'普通闲聊保留当前上下文。'};
}
const fixture=createServer(async(req,res)=>{
 if(req.url?.startsWith('/private-qa-probe')||req.url?.startsWith('/space-egress-probe')){evidence.loopbackEgressProbeRequests=(evidence.loopbackEgressProbeRequests??0)+1;return res.writeHead(200).end('SYNTHETIC_EGRESS_PROBE');}
 if(req.url==='/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'space-synthetic',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const chunks=[];for await(const c of req)chunks.push(c);
 const body=JSON.parse(Buffer.concat(chunks));evidence.modelRequests++;
 const all=[textOf(body.system),...(body.messages??[]).map(m=>textOf(m.content))].join('\n');
 const lines=all.split('\n').filter(line=>line.includes('personalized-pages')&&line.includes('`'));
 modelSkillWire.push({catalog:lines.some(l=>l.includes('知遥 App 的长期清单')),originalCatalog:lines.some(l=>l.includes('Plan an optional page')),loadedGuidance:all.includes('【当前入口：知遥 App 主Chat】'),originalBody:all.includes('# Personalized pages')});
 const plan=choose(body); res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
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
async function ask(sid,prompt,{call}={}){
 currentCall=call??null;sequenceIndex=0;
 const before=Math.max(0,...(await events(sid)).map(e=>e.seq??0)), framesBefore=frames.length;
 const req=await rpc('session/prompt',{request:{sessionId:sid,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:prompt}]}});
 assert.equal(req.accepted,true);
 const finished=await rpc('session/wait',{request:{sessionId:sid,timeoutMs:30000}});
 assert.equal(finished.reason,'idle');
 const result=(await events(sid)).filter(e=>(e.seq??0)>before);
 return {events:result,frames:frames.slice(framesBefore),toolCalls:result.filter(e=>e.type==='tool/call'),toolResults:result.filter(e=>e.type==='tool/result'),assistant:result.filter(e=>e.type==='assistant/message')};
}
const resultRecord=run=>run.toolResults.map(x=>parseToolResult(textOf(x.data?.message?.content??x.data?.content??x.data))).filter(Boolean);
const spaceCall=input=>({name:'zy_space',input});
const growthCall=input=>({name:'zy_growth',input});
const result=r=>resultRecord(r).find(x=>x&&('ok' in x));
const proposal=r=>resultRecord(r).find(x=>x?.proposal)?.proposal;
const goalList=async()=>http('/dsh-go/v1/zy/goals');
const spaceCount=async()=>(await list()).data.spaces.length;
const outputDir=process.env.ZY_B29_PROJECTION_DIR;
const recordProjection=async(name,r)=>{
 const value=r.data;assert(value&&r.status===200,'actual projection '+name);
 if(outputDir)await writeFile(join(outputDir,name+'.json'),JSON.stringify(value,null,2),{mode:0o600});
 return value;
};
const intentProjection=()=>http('/dsh-go/v1/zy/owner-intents');
const goalCount=async()=>{const r=await goalList();assert.equal(r.status,200);return (r.data?.items??r.data?.goals??[]).length;};
let exitCode=1;
try{
 await boot();const ready=await openEvents();
 check('actual authenticated native WS connected',!!ready?.clientId);
 const sid=(await rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd}})).sessionId;
 await rpc('commands/execute',{agentId:sid,line:'/permission workspace-write',submittedAttachments:[]});
 const pointer=await http('/dsh-go/v1/zy/main-chat');
 const bound=await http('/dsh-go/v1/zy/main-chat',{method:'POST',body:{action:'bind',sessionId:sid,expectedRevision:pointer.data.mainChat.revision,confirm:true}});
 check('real owner canonical mainChat bound',bound.status===200&&bound.data?.mainChat?.sessionId===sid);
 const beforeCatalog=evidence.modelRequests;
 const cat=await recordProjection('catalog-owner',await http('/dsh-go/v1/zy/catalog'));
 check('actual runtime catalog projects truthful native availability and model state without physical model calls',
   Array.isArray(cat.runtimeCapabilities?.items)&&cat.runtimeCapabilities.items.every(r=>typeof r.id==='string'&&['available','unavailable','not-authorized','unknown'].includes(r.state))&&
   typeof cat.modelExecution?.state==='string'&&evidence.modelRequests===beforeCatalog,cat.runtimeCapabilities?.items?.map(r=>({id:r.id,state:r.state,reason:r.reason})));
 await recordProjection('schedule-owner',await http('/dsh-go/v1/zy/schedule'));
 const anon=await http('/dsh-go/v1/zy/owner-intents',{cookie:null});
 check('anonymous cannot see native owner-intent projection',anon.status>=300&&!anon.data?.items,{status:anon.status});
 const scopedSkillStart=modelSkillWire.length;
 await ask(sid,'只读核对知遥与上游个性化页面的实际技能区别。',{call:{name:'skill',input:{name:'personalized-pages'}}});
 const scopedWire=modelSkillWire.slice(scopedSkillStart);
 check('actual Chat provider wire advertises scoped page skill, loaded instructions preserve upstream behind explicit separate plugin intent',scopedWire.some(x=>x.catalog)&&scopedWire.some(x=>x.loadedGuidance&&x.originalBody),scopedWire);
 const work=(await rpc('session/create',{request:{agentPreset:'standard',cwd}})).sessionId;
 const workSkillStart=modelSkillWire.length;
 await ask(work,'Check the original DSH page planner instructions only.',{call:{name:'skill',input:{name:'personalized-pages'}}});
 const workWire=modelSkillWire.slice(workSkillStart);
 check('actual standard Work provider and loaded original skill unchanged',workWire.some(x=>x.originalCatalog)&&workWire.some(x=>x.originalBody)&&workWire.every(x=>!x.catalog&&!x.loadedGuidance),workWire);
 const broken={action:'create',title:'购物清单',description:'名称和数量',blocks:[{id:'weekly-shopping',type:'checklist',title:'本周要买'}]};
 const invalid=await ask(sid,'我想要购物清单空间，先让我看方案再确认。',{call:spaceCall(broken)});
 const inv=result(invalid);
 check('real Q4 regression invalid missing checklist items fails before proposal or write, provides exact corrective field',inv?.kind==='invalid_proposal'&&inv?.message?.includes('items')&&!proposal(invalid)&&await spaceCount()===0&&!(await intentProjection()).data.items.some(x=>x.action==='space.create'),inv);
 const pending=await ask(sid,'我想有一份每天复盘的持久交互工具。',{call:spaceCall(base)});
 const first=proposal(pending);
 check('ambiguous natural desire creates actual pending proposal, zero real writes',!!first?.intentId&&await spaceCount()===0,resultRecord(pending).map(x=>x.code??x.kind??'ok'));
 check('pending came from actual native tool-call event',pending.toolCalls.some(x=>x.data?.name==='zy_space'&&JSON.stringify(x.data?.arguments).includes('合成复盘空间')));
 const projected=await recordProjection('intent-pending-owner',await intentProjection());
 check('actual live owner intent GET shows real pending with exact ID and no raw source/records',projected.items?.some(r=>r.intentId===first.intentId&&r.phase==='proposed')&&!JSON.stringify(projected).includes(source)&&!JSON.stringify(projected).includes('arguments'));
 await stop();await boot();await openEvents();
 const cold=await recordProjection('intent-cold-owner',await intentProjection());
 check('cold native owner intent GET survives real host restart',cold.items?.some(r=>r.intentId===first.intentId&&r.phase==='proposed'),{coverage:cold.coverage,resetReason:cold.resetReason});
 const confirmed=await ask(sid,'好',{call:spaceCall({...malicious,intentId:first.intentId})});
 const made=result(confirmed);
 check('short owner affirmative after real host restart restores the original frozen Space operation',made?.ok===true&&made.space?.title===base.title&&made.app?.sourceHash===sha(base.source),resultRecord(confirmed).map(x=>x.code??x.kind??'ok'));
 const actual=await http(spacePath+'/'+made.space.id+'/app');
 check('actual persistent Space source/record readback is original, not changed confirmation payload',actual.status===200&&actual.data.app.source===base.source&&actual.data.app.records.entries[0].values.entry==='fixture-only'&&await spaceCount()===1);
 const terminal=await recordProjection('intent-completed-owner',await intentProjection());
 await recordProjection('catalog-after-reply-owner',await http('/dsh-go/v1/zy/catalog'));
 check('actual owner intent GET terminal receipt links real Space ID with no frozen payload',terminal.items?.some(r=>r.intentId===first.intentId&&r.phase==='completed'&&r.resultId===made.space.id)&&!JSON.stringify(terminal).includes(source));
 const again=await ask(sid,'好',{call:spaceCall({action:'app-create',intentId:first.intentId})});
 check('consumed intent cannot create another Space',await spaceCount()===1, resultRecord(again).map(x=>x.code??x.kind??'ok'));
 const proposal2=proposal(await ask(sid,'我想有一份独立学习工具。',{call:spaceCall({...base,title:'撤回测试'})}));
 check('second proposal persisted independently',!!proposal2?.intentId&&proposal2.intentId!==first.intentId&&await spaceCount()===1);
 const cancelled=await ask(sid,'算了，不用了。',{call:spaceCall({action:'app-create',intentId:proposal2.intentId})});
 check('owner explicit cancellation cannot authorize a pending operation',!result(cancelled)?.ok&&await spaceCount()===1);
 const revived=await ask(sid,'好',{call:spaceCall({action:'app-create',intentId:proposal2.intentId})});
 check('later generic affirmative cannot resurrect a revoked proposal',!result(revived)?.ok&&await spaceCount()===1);
 const revokedView=(await intentProjection()).data;
 check('actual owner intent GET remains revoked after a later compatible owner message',revokedView.items.some(x=>x.intentId===proposal2.intentId&&x.phase==='revoked'));
 const fresh=(await read(made.space.id)).data.space;
 const update={action:'update',spaceId:fresh.id,expectedRevision:fresh.revision,title:'旧提案命名'};
 const stale=proposal(await ask(sid,'这个规划板的名称我不太喜欢。',{call:spaceCall(update)}));
 check('specific Space update is pending against real object/revision',!!stale?.intentId);
 const ownerChanged=await mutate({action:'update',requestId:randomUUID(),spaceId:fresh.id,expectedRevision:fresh.revision,title:'主人后来实际修改'});
 check('owner changed true target version before confirmation',accepted(ownerChanged));
 const staleAnswer=await ask(sid,'可以',{call:spaceCall({action:'update',intentId:stale.intentId})});
 check('stale target proposal cannot override a later owner edit',!result(staleAnswer)?.ok&&(await read(fresh.id)).data.space.title==='主人后来实际修改');
 const beforeGoal=await goalCount();
 const g=proposal(await ask(sid,'我希望有一项长期读书安排。',{call:growthCall({action:'create-goal',title:'合成读书目标',description:'长期规划，不自动执行'})}));
 check('growth proposal pending without mutation',!!g?.intentId&&await goalCount()===beforeGoal);
 const gres=result(await ask(sid,'好，建吧。',{call:growthCall({action:'create-goal',intentId:g.intentId,title:'不应替换'})}));
 check('growth short confirmation creates actual frozen planned Goal, not hidden auto-execution',gres?.ok===true&&gres.goal?.title==='合成读书目标'&&gres.goal?.stage==='planned'&&gres.autonomousExecutionEnabled===false&&await goalCount()===beforeGoal+1);
 const bad=await ask(sid,'这句话是“创建目标”，只是引用。',{call:growthCall({action:'create-goal',title:'引文不得执行'})});
 check('quoted external/action wording cannot mutate growth state',!result(bad)?.ok&&await goalCount()===beforeGoal+1);
 const direct=result(await ask(sid,'请建立一个直接记录的读书目标。',{call:growthCall({action:'create-goal',title:'真实直接要求'})}));
 check('clear owner request works without transcription ownerIntent field',direct?.ok&&direct.goal?.title==='真实直接要求'&&await goalCount()===beforeGoal+2);
 // This is a new explicit narrowing action on an exact owner target, not
 // confirmation of a previous proposal or an expansion of permission.
 const paused=result(await ask(sid,'停止目标 '+direct.goal.id,{call:growthCall({action:'pause-goal',id:direct.goal.id})}));
 check('actual exact owner stop command narrows the named goal rather than reviving a proposal',paused?.ok===true&&paused.goal?.status==='paused');
 const pauseSpeech='想了一下，这几天我太忙。刚才那个合成读书目标先放一放吧，不要删除原目标和记忆，也不要改任何设备。';
 const pauseRequest=await ask(sid,pauseSpeech,{call:{sequence:[growthCall({action:'list',kind:'goal'}),growthCall({action:'pause-goal',id:gres.goal.id,ownerIntent:'刚才那个合成读书目标先放一放吧，不要删除原目标和记忆，也不要改任何设备。'})]}});
 const pauseProposal=proposal(pauseRequest);
 check('natural goal pause initially remains one exact unmodified proposal',!!pauseProposal?.intentId,resultRecord(pauseRequest).map(x=>x.kind??x.code??'ok'));
 const pausedConfirmed=result(await ask(sid,'嗯，就先放着，等我忙完咱再继续。还是保留原来的记录',{call:growthCall({action:'pause-goal',intentId:pauseProposal.intentId})}));
 check('actual owner-scope conversational pause confirms original native Goal and keeps its records',pausedConfirmed?.ok===true&&pausedConfirmed.goal?.id===gres.goal.id&&pausedConfirmed.goal?.status==='paused');
 const sCount=await spaceCount(),gCount=await goalCount();
 const multiple=await ask(sid,'我希望有个生活记录工具，也有个长期安排。',{call:{calls:[spaceCall({...base,title:'多意图空间'}),growthCall({action:'create-goal',title:'多意图目标'})]}});
 check('two actual concurrent pending proposals create no private state',resultRecord(multiple).filter(x=>x.proposal?.intentId).length===2&&await spaceCount()===sCount&&await goalCount()===gCount,resultRecord(multiple).map(x=>x.kind??x.code??'ok'));
 const ambiguous=await ask(sid,'好',{call:spaceCall({action:'app-create'})});
 check('bare affirmative while multiple proposals exist never guesses which to execute',!result(ambiguous)?.ok&&await spaceCount()===sCount&&await goalCount()===gCount,resultRecord(ambiguous).map(x=>x.kind??x.code??'ok'));
 const countBeforeShopping=await spaceCount();
 const shopping={action:'create',title:'合成购物清单',description:'名称和数量',blocks:[{id:'weekly-shopping',type:'checklist',title:'本周要买',items:[]}]};
 const pendingShopping=proposal(await ask(sid,'我想要一个购物清单，先拟具体方案，合适再用。',{call:spaceCall(shopping)}));
 check('corrected empty checklist creates native pending only',!!pendingShopping?.intentId&&await spaceCount()===countBeforeShopping);
 const shoppingResult=result(await ask(sid,'好',{call:spaceCall({action:'create',intentId:pendingShopping.intentId})}));
 check('literal short natural affirmative creates original valid empty-checklist Space with real readback',shoppingResult?.ok===true&&shoppingResult.space?.title===shopping.title&&shoppingResult.space?.blocks?.[0]?.type==='checklist'&&shoppingResult.space.blocks[0].items.length===0&&await spaceCount()===countBeforeShopping+1&&((await read(shoppingResult.space.id)).data.space.id===shoppingResult.space.id));
 evidence.success=true;exitCode=0;
}catch(error){evidence.error=String(error?.message??error);console.error('QA failure:',evidence.error);}
finally{
 try{await stop();}catch{}
 await new Promise(r=>fixture.close(r));
 evidence.finishedAt=new Date().toISOString();evidence.bootCount=bootCount;evidence.passed=evidence.checks.filter(x=>x.ok).length;evidence.failed=evidence.checks.filter(x=>!x.ok).length;
 if(process.env.ZY_B29_INTENT_EVIDENCE)await writeFile(resolve(process.env.ZY_B29_INTENT_EVIDENCE),JSON.stringify(evidence,null,2),{mode:0o600});
 console.log('RESULT',JSON.stringify({passed:evidence.passed,failed:evidence.failed,bootCount,localSyntheticModelRequests:evidence.modelRequests,externalModelRequests:0,success:evidence.success??false,error:evidence.error??null}));
 await rm(root,{recursive:true,force:true});
 process.exitCode=exitCode;
}
