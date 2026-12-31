// Actual isolated rc.4 Web owner message search route against loopback synthetic model.
// DSH_PREFIX=/path/to/isolated-rc4-prefix node runtime/tests/owner-message-search-native/run.mjs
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
const prefix=resolve(process.env.DSH_PREFIX??'');
assert.equal(JSON.parse(await readFile(join(prefix,'node_modules/@deepseek-ai/dsh/package.json'))).version,'0.3.0-rc.4');
const root=await mkdtemp(join(tmpdir(),'zy-chat-experience-native-')), home=join(root,'home'), dshHome=join(home,'.dsh'), cwd=join(root,'workspace');
await mkdir(dshHome,{recursive:true});await mkdir(cwd,{recursive:true});
const alphaFile=join(cwd,'alpha.txt'),betaFile=join(cwd,'beta.txt'),directFile=join(cwd,'direct.txt');await writeFile(alphaFile,'PERF_ALPHA_CONTENT\n');await writeFile(betaFile,'PERF_BETA_CONTENT\n');await writeFile(directFile,'PERF_DIRECT_CONTENT\n');
const stateDir=join(root,'oldstate'),stateFile=join(stateDir,'state.json');await mkdir(stateDir,{recursive:true});
const oldCounts={searchesTotal:0,tasksTotal:0,reviewsTotal:0};await writeFile(stateFile,JSON.stringify({...oldCounts,updatedAt:new Date(Date.now()-86400000).toISOString()}));
const evidence={checks:[],startedAt:new Date().toISOString(),synthetic:true};
const check=(name,ok,detail)=>{evidence.checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'');if(!ok)throw Error(name);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label,ms=40000){const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('timeout '+label);}
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).join('\n'):v&&typeof v==='object'?(v.type==='text'&&typeof v.text==='string'?v.text:textOf(v.content)):'';
const patch=join(root,'overlay.yml');
async function selectBridge(bridgeDir){
 const patchText=await readFile(join(bridgeDir,'cordis.patch.yml'),'utf8');
 let shared=patchText.split('    # --- shared rows ---\n')[1];
 shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+join(bridgeDir,'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+join(bridgeDir,'lib/companion/live-persona.js'));
 const {controlOverlay}=await import(pathToFileURL(join(bridgeDir,'lib/companion/control-overlay.js')));
 shared=controlOverlay(shared,bridgeDir)+'\n    - id: owner-test-budget\n      name: '+plugin+'\n';
 await writeFile(patch,'- id: llm-deepseek\n  config:\n    retryPolicy:\n      mode: normal\n      maxRetries: 1\n      retryableCodes: [SERVER]\n      backoff: {initialDelayMs: 20, maxDelayMs: 20, jitterRatio: 0}\n- insert:\n    - id: dsh-go-bridge\n      name: '+join(bridgeDir,'lib/index.js')+'\n      config:\n        appExecHosts: true\n'+shared);
}
await selectBridge(bridge);

const {default:WebSocket}=await import(pathToFileURL(join(prefix,'node_modules/ws/index.js')));
const clock=()=>performance.now();
const requests=[];
const mock=createServer(async(req,res)=>{
 if(req.url==='/models'||req.url==='/v1/models')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:'deepseek-flash',object:'model'}]}));
 if(req.method!=='POST'||req.url!=='/v1/messages')return res.writeHead(404).end();
 const bufs=[];for await(const b of req)bufs.push(b);
 const body=JSON.parse(Buffer.concat(bufs));requests.push({sessionId:req.headers['x-deepseek-harness-session-id'],body});
 res.writeHead(200,{'content-type':'text/event-stream'});
 const emit=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
 emit('message_start',{message:{id:'mock_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:8,output_tokens:0}}});
 emit('content_block_start',{index:0,content_block:{type:'text',text:''}});
 emit('content_block_delta',{index:0,delta:{type:'text_delta',text:'合成测试答复'}});
 emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:4}});emit('message_stop',{});res.end();
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));const mockPort=mock.address().port;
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


async function route(path,method='GET',data,authenticated=true){
 const origin=new URL(hostUrl).origin;
 const headers={origin,...authenticated?{cookie}:{},...(data===undefined?{}:{'content-type':'application/json'})};
 const response=await fetch(origin+path,{method,headers, ...(data===undefined?{}:{body:JSON.stringify(data)})});
 return {status:response.status,body:await response.json().catch(()=>null)};
}
const events=async id=>(await rpc('session/events',{request:{address:{kind:'session',sessionId:id},maxMessages:100}})).records.map(r=>r.event);
async function create(preset){const {sessionId}=await rpc('session/create',{request:{cwd,agentPreset:preset}});return sessionId;}
async function prompt(id,text){
 const requestId=randomUUID(),r=await rpc('session/prompt',{request:{sessionId:id,requestId,mode:'queue',content:[{type:'text',text}]}});
 assert(r.accepted);return waitFor(async()=>{const e=await events(id);return e.some(x=>x.type==='turn/end')&&e.find(x=>x.type==='user/message'&&x.data?.source?.rpcId===requestId);},'actual prompt output');
}
try{
 await boot();
 const chat=await create('dsh-go-companion'),work=await create('standard'),old=await create('dsh-go-companion');
 const c=await prompt(chat,'真实回查同词 主聊天'),w=await prompt(work,'真实回查同词 工作'),o=await prompt(old,'真实回查同词 旧聊天');
 const p=await route('/dsh-go/v1/zy/main-chat');
 assert.equal(p.status,200);const bound=await route('/dsh-go/v1/zy/main-chat','POST',{action:'bind',sessionId:chat,expectedRevision:p.body.mainChat.revision,confirm:true});assert.equal(bound.status,200);assert.equal(bound.body.mainChat.sessionId,chat);
 const cap=await route('/dsh-go/v1/capabilities');check('production bridge advertises message search',cap.status===200&&JSON.stringify(cap.body).includes('zy-message-search-v1'));
 const before=requests.length,all=[];let cursor=null,first;
 do{
  const page=await route('/dsh-go/v1/zy/message-search','POST',{query:'真实回查同词',scope:'all',limit:1,cursor});
  assert.equal(page.status,200,JSON.stringify(page.body));assert(page.body.ok);first??=page.body;all.push(...page.body.hits);cursor=page.body.cursor;
  assert.equal(page.body.hasMore,!!cursor);
 }while(cursor);
 check('actual owner Web search exact current Chat and native Work message identities',all.some(x=>x.sessionId===chat&&x.messageId===c.data.id&&x.seq===c.seq)&&all.some(x=>x.sessionId===work&&x.messageId===w.data.id&&x.seq===w.seq)&&!all.some(x=>x.sessionId===old||x.messageId===o.data.id)&&first.mainSessionId===chat);
 check('read-only search makes no model calls',requests.length===before);
 const denied=await route('/dsh-go/v1/zy/message-search','POST',{query:'真实回查同词'},false);check('unauthenticated Web search denied',denied.status===401||denied.status===403);
 const malformed=await route('/dsh-go/v1/zy/message-search','POST',{query:'',scope:'all'});check('invalid query explicit error',malformed.status===400&&malformed.body.ok===false);
 if(process.env.ZY_SEARCH_EXTRA_COMMAND){
  // Authorized extra isolated Flutter location probe; pass launch URL only
  // to the child environment, never print or commit it.
  const cp=spawn('bash',['-lc',process.env.ZY_SEARCH_EXTRA_COMMAND],{env:{...process.env,ZY_SEARCH_TEST_LAUNCH_URL:hostUrl,ZY_SEARCH_TEST_SESSION_ID:chat,ZY_SEARCH_TEST_MESSAGE_ID:c.data.id,ZY_SEARCH_TEST_MESSAGE_SEQ:String(c.seq)},stdio:'inherit'});
  assert.equal(await new Promise(resolve=>cp.once('exit',resolve)),0);
 }
 console.log('PASS real isolated Web owner message search');
}finally{await stop();mock.closeAllConnections();mock.close();await rm(root,{recursive:true,force:true});}
