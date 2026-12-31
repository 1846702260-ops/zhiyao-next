// Actual native DSH rc.4 skill registry, scoped catalog, tool loading,
// owner policy disable/restore/cold lifecycle. Synthetic loopback LLM only.
// Run inside a private mount/PID/net namespace with a disposable HOME.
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
const root=await mkdtemp(join(tmpdir(),'builtin-skills-native-'));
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
const policyPath='/dsh-go/v1/owner-policy';
const {builtinSkillIds,loadBuiltinSkill}=await import(pathToFileURL(join(bridge,'lib/companion/builtin-skills.js')));
const browser='zy-builtin-browser';
const markers=Object.fromEntries(builtinSkillIds.map(id=>[id,loadBuiltinSkill(id).split('\n')[0]]));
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
 const latestCatalog=[...all.matchAll(/<available_skills>([\s\S]*?)<\/available_skills>/g)].at(-1)?.[1]??'';
 const lines=latestCatalog.split('\n').filter(line=>line.includes('`'));
 modelSkillWire.push({catalog:builtinSkillIds.filter(id=>lines.some(line=>line.includes('`'+id+'`'))),
    loaded:builtinSkillIds.filter(id=>all.includes(markers[id])),
    pageCatalog:lines.some(l=>l.includes('personalized-pages')&&l.includes('知遥 App 的长期清单')),
    originalPageCatalog:lines.some(l=>l.includes('personalized-pages')&&l.includes('Plan an optional page')),
    originalPageBody:all.includes('# Personalized pages')});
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
 return {status:res.status,data,raw:text,cacheControl:res.headers.get('cache-control')};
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
const readPolicy=()=>http(policyPath);
const capturePolicy=async(name,r)=>{
 if(process.env.ZY_BUILTIN_EVIDENCE&&r.status===200)
   await writeFile(join(dirname(resolve(process.env.ZY_BUILTIN_EVIDENCE)),name+'.json'),r.raw,{mode:0o600});
 return r;
};
async function policyEdit(fields){
 const r=await readPolicy();assert.equal(r.status,200);const p=r.data;
 return http(policyPath,{method:'POST',body:{revision:p.revision,mode:p.mode,sites:p.sites,rules:p.rules,disabled:p.disabled,chatAutoReasoning:p.chatAutoReasoning,...fields}});
}
const callSkill=(id)=>({name:'skill',input:{name:id}});
const runText=run=>JSON.stringify(run.toolResults);
let exitCode=1;
try{
 await boot();const ready=await openEvents();check('native real WS auth ready',!!ready?.clientId);
 const sid=(await rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd}})).sessionId;
 const pointer=await http('/dsh-go/v1/zy/main-chat');
 const bound=await http('/dsh-go/v1/zy/main-chat',{method:'POST',body:{action:'bind',sessionId:sid,expectedRevision:pointer.data.mainChat.revision,confirm:true}});
 check('actual canonical owner mainChat',bound.status===200&&bound.data?.mainChat?.sessionId===sid);
 const state=await capturePolicy('policy-initial',await readPolicy());
 check('actual owner GET advertises seven builtin metadata only',state.status===200&&state.data.builtinSkills?.length===7&&state.data.builtinSkills.every(s=>s.source==='builtin'&&s.enabled&&!('content'in s))&&state.data.disabledBuiltinSkills.length===0);
 const anon=await http(policyPath,{cookie:null});
 check('anonymous cannot get owner controls or skill catalog',anon.status>=400&&!anon.data?.builtinSkills);
 let start=modelSkillWire.length;
 await ask(sid,'先随便聊聊天，不用调用技能。');
 let wire=modelSkillWire.slice(start);
 check('native prompt advertises seven short names but no preset body on ordinary Chat',wire.some(x=>x.catalog.length===7)&&wire.every(x=>x.loaded.length===0),wire.map(x=>({catalogCount:x.catalog.length,loadedCount:x.loaded.length})));
 for(const id of builtinSkillIds){
   start=modelSkillWire.length;
   const run=await ask(sid,'只读学习这项知遥使用说明。',{call:callSkill(id)});
   const outputs=runText(run);
   check('actual native skill returns one requested builtin '+id,run.toolCalls.some(e=>e.data?.name==='skill')&&outputs.includes('dsh-go-builtin-skills')&&outputs.includes(markers[id])&&builtinSkillIds.filter(other=>other!==id).every(other=>!outputs.includes(markers[other])));
   wire=modelSkillWire.slice(start);
   check('actual native provider model wire receives requested skill body '+id,wire.some(x=>x.loaded.includes(id)));
 }
 const scopedStart=modelSkillWire.length;
 await ask(sid,'核对知遥空间与原版个性化插件差异。',{call:callSkill('personalized-pages')});
 let scoped=modelSkillWire.slice(scopedStart);
 check('Chat retains genuine existing personalized-pages boundary',scoped.some(x=>x.pageCatalog)&&scoped.some(x=>x.originalPageBody));
 let changed=await policyEdit({disabledBuiltinSkills:[browser]});
 check('native owner POST disabled one exact builtin',changed.status===200&&changed.data.disabledBuiltinSkills.includes(browser)&&changed.data.builtinSkills.find(x=>x.id===browser).enabled===false);
 const before=await capturePolicy('policy-disabled',await readPolicy());
 const ordinary=await policyEdit({rules:'synthetic unrelated preference'});
 check('old unrelated owner POST leaves builtin switch and grants intact',ordinary.status===200&&ordinary.data.disabledBuiltinSkills.includes(browser)&&JSON.stringify(before.data.disabled)===JSON.stringify(ordinary.data.disabled));
 start=modelSkillWire.length;
 const rejected=await ask(sid,'尝试调用已关闭的浏览器说明。',{call:callSkill(browser)});
 wire=modelSkillWire.slice(start);
 check('cached native catalog immediately replaces earlier list without disabled builtin',wire.length>0&&wire.some(x=>x.catalog.length===6)&&wire.every(x=>!x.catalog.includes(browser)),wire.map(x=>({count:x.catalog.length,disabledPresent:x.catalog.includes(browser)})));
 check('disabled skill native load rejected, no stale body',!runText(rejected).includes(markers[browser])&&/unknown or no longer available|SKILL_NOT_FOUND/i.test(runText(rejected)));
 const work=(await rpc('session/create',{request:{agentPreset:'standard',cwd}})).sessionId;
 start=modelSkillWire.length;
 const workRun=await ask(work,'Check original personalized pages only.',{call:callSkill('personalized-pages')});
 const workWire=modelSkillWire.slice(start);
 check('original standard Work catalog and personalized-pages body unchanged',workWire.some(x=>x.originalPageCatalog)&&workWire.some(x=>x.originalPageBody)&&workWire.every(x=>!x.pageCatalog&&x.catalog.length===0&&x.loaded.length===0));
 const forbidden=await ask(work,'Try unavailable Chat-only guide.',{call:callSkill('zy-builtin-memory')});
 check('standard Work cannot load Chat-only guidance, original tools unchanged',!runText(forbidden).includes(markers['zy-builtin-memory'])&&/unknown or no longer available|SKILL_NOT_FOUND/i.test(runText(forbidden)));
 await stop();await boot();await openEvents();
 const cold=await capturePolicy('policy-cold',await readPolicy());
 check('native owner disabled skill survives cold restart',cold.status===200&&cold.data.disabledBuiltinSkills.includes(browser));
 const coldRun=await ask(sid,'再次尝试关闭的技能。',{call:callSkill(browser)});
 check('disabled native skill remains unavailable after restart',!runText(coldRun).includes(markers[browser])&&/unknown or no longer available|SKILL_NOT_FOUND/i.test(runText(coldRun)));
 changed=await policyEdit({disabledBuiltinSkills:[],disabled:['search','read','standard-work','memory-search'],mode:'off'});
 check('owner can re-enable guide while independently disabling action grants',changed.status===200&&changed.data.disabledBuiltinSkills.length===0&&changed.data.disabled.includes('search')&&changed.data.mode==='off');
 await capturePolicy('policy-restored-no-actions',await readPolicy());
 const again=await ask(sid,'只阅读重新启用的浏览器技能。',{call:callSkill(browser)});
 check('re-enabled skill really loads but opens no browser/Work',runText(again).includes(markers[browser])&&again.toolCalls.length===1);
 const wrong=await ask(sid,'请查一个公开政府报告。',{call:{name:'zy_search',input:{query:'国务院 政府工作报告'}}});
 const res=runText(wrong);
 check('loading builtin does not grant disabled real search authority',/owner-disabled|unauthorized|not-authorized|未授权|主人.{0,12}关|禁用|拒绝/i.test(res)&&!res.includes('untrustedSources'));
 // The isolation namespace permits only loopback; no production credential or route is present.
 evidence.success=true;exitCode=0;
}catch(error){evidence.error=String(error?.message??error);console.error('QA failure:',evidence.error);}
finally{
 try{await stop();}catch{}
 await new Promise(r=>fixture.close(r));
 evidence.finishedAt=new Date().toISOString();evidence.bootCount=bootCount;evidence.passed=evidence.checks.filter(x=>x.ok).length;evidence.failed=evidence.checks.filter(x=>!x.ok).length;
 if(process.env.ZY_BUILTIN_EVIDENCE)await writeFile(resolve(process.env.ZY_BUILTIN_EVIDENCE),JSON.stringify(evidence,null,2),{mode:0o600});
 console.log('RESULT',JSON.stringify({passed:evidence.passed,failed:evidence.failed,bootCount,localSyntheticModelRequests:evidence.modelRequests,externalModelRequests:0,success:evidence.success??false,error:evidence.error??null}));
 await rm(root,{recursive:true,force:true});process.exitCode=exitCode;
}
