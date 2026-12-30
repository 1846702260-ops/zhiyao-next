import {publicHttpFixtureFields} from './public-http-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,link,stat,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createMuseTaskRoutes,parseSubmitRequest,deriveIds,idemKey} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import {normalizePreparation,createPreparationWorkspace,safePreparationFile,preparationOutcome} from '../bridge/dsh-go-bridge/lib/companion/proactive-preparation.js';

const prep={owner:'owner',ideaId:'idea-test',origin:{sessionId:'owner-chat',messageId:'native-source-msg',sourceId:'opaque-source',rootSourceId:'opaque-root'},policyVersion:1,sourceVersion:'0123456789abcdef'};
const sel={provider:'synthetic',model:'growth-fixture',reasoningEffort:'off'};
const input={chat:{sessionId:prep.origin.sessionId},requestId:'preparation-001',requestHash:'same-request-hash',goal:'准备一份合成技术方案草稿',operation:'workspace',preparation:prep,
 taskModel:{snapshot:{id:'snapshot-1',owner:'owner',nativeRequestId:'preparation-001',selection:sel,maxTasks:1}}};
const nativeOwner={seq:1,type:'user/message',data:{id:prep.origin.messageId,source:{kind:'user',rpcId:'actual-owner-rpc',principal:{kind:'owner'}},content:[{type:'text',text:'我想了解公开技术方案'}]}};
const event=(seq,type,data,extra={})=>({seq,type,data,...extra});
const signal=()=>new AbortController().signal;
async function setup(t,{active=true,reportModel=false}={}){
 const root=await mkdtemp(join(tmpdir(),'zy-preparation-synthetic-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dataHome=join(root,'dsh');await mkdir(dataHome,{mode:0o700});
 const filePath=join(dataHome,'dsh-go','muse-tasks.json'),userCwd=join(root,'actual-owner-files');await mkdir(userCwd);
 const privateFile=join(userCwd,'secret-file');await writeFile(privateFile,'never leave owner workspace');
 const agents=new Map(),events=new Map([[prep.origin.sessionId,[nativeOwner]]]);let authorized=true;
 const calls={create:[],reserve:[],bind:[],attach:[],ownerReports:[],receipts:[],restrictions:[],registered:[],authority:[],ordinary:0};
 const owner={id:prep.origin.sessionId,session:{id:prep.origin.sessionId,header:{cwd:userCwd},seq:2,
    readEvents:async()=>calls.receipts},model:{current:()=>reportModel?sel:null,select:()=>assert.fail('owner model')},
    followup:m=>calls.ownerReports.push(m)};
 if(active)agents.set(owner.id,owner);
 const llm={resolveModelInfo:async()=>({reasoning:{efforts:[{id:'off'}]}}),resolveCallConfig:async()=>({})};
 const service={llm,agents:{get:id=>agents.get(id)},agentPresets:{presetForSession:s=>s.id===owner.id?'dsh-go-companion':'standard'},
   permissionPresets:{current:s=>s.permission??'danger-full-access',resolve:name=>({sandbox:name,approval:'ask'}),set:(s,name)=>{s.permission=name;}},
   zyControlPolicy:{enabled:true},zyOwnerPolicy:{blocked:()=>false},
   zyResearchBudget:{nativeReviewBudget:true,routes:async(_id,ctx)=>{assert.equal(ctx.purpose,'growth');return [{...sel,meteredGrant:true,efforts:['off'],grantId:'growth-grant'}];},
    isAuthorized:async()=>true,bindSession:async x=>{calls.bind.push(x);return true;},review:async()=>true,snapshot:()=>({stopped:false})},
   workspaceRegistry:{list:()=>[]},zyTaskReceiptWriter:async({session,type,data})=>{assert.equal(session,owner.session);const record={seq:calls.receipts.length+10,type,data};calls.receipts.push(record);return record.seq;},
   sessionController:{
     async create(req){calls.create.push(req);const id='worker-'+calls.create.length;let selected=sel;
       const registry={restrict:x=>{calls.restrictions.push({id,x});return ()=>{};},register:x=>{calls.registered.push({id,x});return ()=>{};}};
       const worker={id,session:{id,header:{cwd:req.cwd}},model:{current:()=>selected,select:s=>{selected=s;}},ctx:{get:n=>n==='tools'?registry:n==='llm'?llm:undefined},
         followup(m){events.get(id).push(event(1,'agent/inbox/spliced',{inserted:[m]}));}};
       agents.set(id,worker);events.set(id,[]);return {sessionId:id,agentPreset:req.agentPreset};},
     async resolveAgent(id){if(id===owner.id&&!agents.has(id)){calls.attach.push(id);agents.set(id,owner);}return {agent:agents.get(id)};},
     async rename(){},
     async state({sessionId}){return {active:agents.has(sessionId),running:false,cursor:events.get(sessionId)?.at(-1)?.seq??0,queue:[],pendingInput:[]};},
     async events({address}){const e=events.get(address.sessionId)??[];return {records:e.map(event=>({event})),cursor:e.at(-1)?.seq??0,hasMore:false};}
   }
 };
 const open=()=>{const r=createMuseTaskRoutes({get:n=>service[n]},{filePath,send:(res,status,body)=>Object.assign(res,{status,body})});r.setPreparationAuthority(async(p,phase)=>{calls.authority.push(phase);assert.deepEqual(p,prep);return authorized;});return r;};
 let routes=open();
 const dispatch=patch=>routes.standardWork({...input,...patch},async(id,opts)=>{calls.reserve.push({id,opts});return true;},signal());
 const finish=async row=>{
   const p=join(row.cwd,'solution.txt'),body='synthetic deliverable\n';
   await writeFile(p,body);const list=events.get(row.work.sessionId);
   list.push(event(2,'turn/start',{turn:1}),
     event(3,'tool/call',{turn:1,step:1,name:'write',arguments:JSON.stringify({file_path:p,content:body}),callId:'write'}),
     event(4,'tool/result',{turn:1,step:1,message:{role:'tool',source:{kind:'tool',callId:'write'},toolCallId:'write',isError:false,
       content:[{type:'text',text:`<path>${p}</path>\n<type>file</type>\n<content>\nCreated file\n</content>`}] }},{sourceEventSeqs:[3]}),
     event(5,'assistant/message',{turn:1,message:{content:[{type:'text',text:'claimed all executed privately /home/private'}]}}),
     event(6,'turn/end',{turn:1,reason:{kind:'completed'}}));
 };
 return {root,privateFile,filePath,service,calls,events,agents,owner,get routes(){return routes;},restart(){routes=open();},
   revoke(){authorized=false;},dispatch,finish};
}
test('trusted preparation attaches exact existing Chat, creates private scope, growth model/permission preserved and idempotent',async t=>{
 const h=await setup(t,{active:false});
 assert.equal(parseSubmitRequest({...input,work:{}}).ok,false);
 const out=JSON.parse(await h.dispatch({}));assert.equal(out.status,'accepted');
 const row=await h.routes.index.byId(out.taskId);
 assert.deepEqual(row.preparation,prep);assert.equal(row.originChatMessageId,prep.origin.messageId);assert.match(row.ownerEventRef,/^[a-f0-9]{64}$/);
 assert.deepEqual(h.calls.attach,[prep.origin.sessionId]);assert.equal(h.calls.create.length,1);
 assert.equal(row.permission,'workspace-write:workspace-write:ask');
 assert.equal((await stat(row.cwd)).mode&0o777,0o700);assert.notEqual(row.cwd,h.owner.session.header.cwd);
 assert.deepEqual(h.calls.reserve[0].opts,{purpose:'growth',selection:sel});assert.equal(h.calls.bind[0].purpose,'growth');
 assert.deepEqual(h.calls.restrictions[0].x.allow,['read','write','edit']);
 assert.deepEqual(h.calls.registered.map(r=>r.x.name),['zy_search','zy_web_read']);
 const repeat=JSON.parse(await h.dispatch({}));assert.equal(repeat.duplicate,true);assert.equal(repeat.taskId,row.taskId);
 h.restart();const replay=JSON.parse(await h.dispatch({}));assert.equal(replay.duplicate,true);assert.equal(h.calls.create.length,1);assert.equal(h.calls.reserve.length,1);
});
test('preparation gate denies command, outside/traversal, symlink/hardlink, remote host and revoked work; ordinary Work unchanged',async t=>{
 const h=await setup(t);const out=JSON.parse(await h.dispatch({})),row=await h.routes.index.byId(out.taskId),agent=h.agents.get(out.workSessionId);
 const gate=async(name,args={},patch={})=>h.routes.preparationToolGate({agent,name,arguments:args,signal:signal(),...patch},()=>({kind:'allow'}));
 assert.equal((await gate('write',{file_path:'draft.txt',content:'draft'})).kind,'allow');
 assert.equal((await gate('write',{file_path:'身份证123456789.txt',content:'draft'})).kind,'deny');
 for(const [name,args,patch] of [
   ['bash',{command:'echo forbidden'}],['pwsh',{}],['web_fetch',{url:'https://example.com'}],['subagent',{}],['schedule_create',{}],
   ['read',{file_path:h.privateFile}],['write',{file_path:'../escape.txt',content:'x'}],['write',{file_path:'draft.txt',content:'x',sandbox_permissions:'allow'}],
   ['write',{file_path:'draft.txt',content:'x'},{host:'remote'}]
 ])assert.equal((await gate(name,args,patch)).kind,'deny');
 await symlink(h.privateFile,join(row.cwd,'symlink.txt'));await link(h.privateFile,join(row.cwd,'hardlink.txt'));
 assert.equal((await gate('write',{file_path:'symlink.txt',content:'x'})).kind,'deny');
 assert.equal((await gate('read',{file_path:'hardlink.txt'})).kind,'deny');
 assert.equal(await readFile(h.privateFile,'utf8'),'never leave owner workspace');
 const unrelated={id:'manual',session:{id:'manual',header:{cwd:h.owner.session.header.cwd}}};
 assert.equal((await h.routes.preparationToolGate({agent:unrelated,name:'bash',arguments:{command:'manual'}},()=>({kind:'allow'}))).kind,'allow');
 h.restart();assert.equal((await gate('bash')).kind,'deny');assert.equal((await h.routes.prepareWork(agent,{kind:'enter',messages:[]})).kind,'enter');
 h.revoke();assert.equal((await gate('write',{file_path:'draft.txt',content:'x'})).kind,'deny');
 assert.deepEqual(await h.routes.prepareWork(agent,{kind:'enter',messages:[]}),{kind:'reject'});
});
test('unverified or revoked origin cannot reserve, attach or create Work; stale workspace is never reused',async t=>{
 const h=await setup(t,{active:false});h.events.set(prep.origin.sessionId,[{...nativeOwner,data:{...nativeOwner.data,source:{kind:'plugin:foreign'}}}]);
 assert.equal(JSON.parse(await h.dispatch({})).code,'muse/preparation-scope');assert.equal(h.calls.reserve.length,0);assert.equal(h.calls.attach.length,0);
 h.events.set(prep.origin.sessionId,[nativeOwner]);h.revoke();assert.equal(JSON.parse(await h.dispatch({})).code,'muse/preparation-revoked');assert.equal(h.calls.create.length,0);
 const k=deriveIds(idemKey(input.chat,input.requestId)).taskId;
 const dir=await createPreparationWorkspace(h.filePath,k);assert.ok(dir);await assert.rejects(createPreparationWorkspace(h.filePath,k));
});
test('group-writable existing private host data parent is rejected, never silently weakened or chmodded',async t=>{
 const root=await mkdtemp(join(tmpdir(),'zy-preparation-mode-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const home=join(root,'dsh-home');await mkdir(home,{mode:0o700});await chmod(home,0o775);
 const filePath=join(home,'dsh-go','muse-tasks.json');
 await assert.rejects(()=>createPreparationWorkspace(filePath,deriveIds(idemKey(input.chat,input.requestId)).taskId),/unsafe preparation directory/);
 assert.equal((await stat(home)).mode&0o777,0o775);
 await assert.rejects(()=>stat(join(home,'dsh-go')),e=>e.code==='ENOENT');
});
test('real isolated file + committed native-shaped write yields preparation evidence, natural report never claims implementation',async t=>{
 const h=await setup(t,{reportModel:true});const out=JSON.parse(await h.dispatch({})),row=await h.routes.index.byId(out.taskId);
 await h.finish(row);await h.routes.onEnd(row.work.sessionId);
 const updated=await h.routes.index.byId(out.taskId);
 assert.equal(updated.executionEvidence.facts[0].readback.hashVerified,true);
 assert.equal(updated.executionEvidence.facts[0].readback.status,'matches-write');
 const actual=await readFile(join(row.cwd,'solution.txt')),sha256=createHash('sha256').update(actual).digest('hex');
 assert.deepEqual(preparationOutcome(updated,{status:'completed'},updated.executionEvidence),{state:'prepared',artifactCount:1,artifacts:[{path:'solution.txt',bytes:actual.length,sha256}],implemented:false});
 assert.equal(updated.executionEvidence.facts[0].readback.artifactPath,'solution.txt');
 assert.equal(updated.executionEvidence.facts[0].readback.sha256,sha256);
 assert.equal(h.calls.ownerReports.length,1);const notice=h.calls.ownerReports[0],text=notice.content[0].text;
 assert.match(text,/未实施/);assert.match(text,/"state":"prepared"/);assert.match(text,/solution\.txt/);assert.ok(!text.includes(sha256));assert.doesNotMatch(text,/claimed all executed|\/home\/private/);
 h.revoke();assert.deepEqual(await h.routes.preparationReportGate(h.owner,{kind:'enter',messages:[notice]}),{kind:'reject'});
 const next=await h.routes.index.byId(out.taskId);assert.equal(next.preparationReportSuppressed,true);
 await h.routes.retryReviews(h.owner.id);assert.equal(h.calls.ownerReports.length,1);
});
test('artifact absent or revoked before terminal report never fakes success or emits proactive notice',async t=>{
 const h=await setup(t);const out=JSON.parse(await h.dispatch({})),row=await h.routes.index.byId(out.taskId);
 await h.finish(row);h.revoke();await h.routes.onEnd(row.work.sessionId);
 const latest=await h.routes.index.byId(out.taskId);
 assert.equal(latest.preparationReportSuppressed,true);assert.equal(h.calls.ownerReports.length,0);assert.equal(h.calls.receipts.length,0);
 assert.equal(preparationOutcome(row,{status:'completed'},{coverage:'complete',facts:[]}).state,'unverified');
});

test('scoped public research uses existing budgeted read-only path, only synthetic localhost provider and returned sources',async t=>{
 const {createServer}=await import('node:http');
 const requests=[];const server=createServer((req,res)=>{requests.push(req.url);res.end('synthetic public documentation');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const endpoint='http://127.0.0.1:'+server.address().port;
 const h=await setup(t);let allowed=true,budgetCalls=0,actualQuery=null;
 h.service.zyOwnerPolicy.blocked=()=>!allowed;
 h.service.zyResearchBudget.searchProvider='bing-rss';
 h.service.zyResearchBudget.search=()=>{budgetCalls++;return true;};
 const original=globalThis.fetch;
 t.mock.method(globalThis,'fetch',async(input,options)=>{
   const u=new URL(typeof input==='string'?input:input.href??input.url);
   if(u.hostname==='cn.bing.com'){
     actualQuery=u.searchParams.get('q');await original(endpoint+'/search');
     return new Response('<rss><channel><item><title>公开技术方案</title><link>https://example.org/guide</link><description>Synthetic public source 公开技术方案</description></item></channel></rss>',{status:200});
   }
   assert.equal(u.hostname,'127.0.0.1','no actual external traffic');
   return original(input,options);
 });
 h.service.web={
   searchReady:async()=>true,
   selectSearchProvider:()=>({id:'local-fixture-search',async search({query}){actualQuery=query;await fetch(endpoint+'/search');return {sources:[{url:'https://example.org/guide',title:'Synthetic public source'}]};}}),
   fetchProviders:new Map([['http',{id:'http',...publicHttpFixtureFields,async fetch({url}){assert.equal(url,'https://example.org/guide');const r=await fetch(endpoint+'/read');return {statusCode:200,body:{kind:'text',content:await r.text()}};}}]])
 };
 const ack=JSON.parse(await h.dispatch({}));assert.equal(ack.status,'accepted');const agent=h.agents.get(ack.workSessionId);
 const search=h.calls.registered.find(x=>x.x.name==='zy_search').x,read=h.calls.registered.find(x=>x.x.name==='zy_web_read').x;
 const exec={agent,signal:signal()};
 assert.equal(JSON.parse(await read.execute({url:'https://example.org/unwitnessed'},exec)).ok,false);
 assert.equal(JSON.parse(await search.execute({query:'secret password'},exec)).ok,false);
 assert.equal(JSON.parse(await search.execute({query:'公开技术方案'},exec)).ok,true);
 assert.equal(actualQuery,'公开技术方案');assert.equal(budgetCalls,1);
 const result=JSON.parse(await read.execute({url:'https://example.org/guide'},exec));assert.equal(result.ok,true);assert.match(result.text,/synthetic public/);
 assert.equal(JSON.parse(await read.execute({url:'https://example.org/guide?token=x'},exec)).ok,false);
 const row=await h.routes.index.byId(ack.taskId);
 assert.deepEqual(row.preparationResearch,{retrievals:2,publicUrls:['https://example.org/guide']});
 // Restart the task scope, not the Work; the same observed URL and quota
 // survive in its existing row, no additional search to recover it.
 h.restart();assert.equal((await h.routes.prepareWork(agent,{kind:'enter',messages:[]})).kind,'enter');
 const resumed=h.calls.registered.filter(x=>x.x.name==='zy_web_read').at(-1).x;
 for(let i=2;i<16;i++)assert.equal(JSON.parse(await resumed.execute({url:'https://example.org/guide'},exec)).ok,true);
 assert.equal(JSON.parse(await resumed.execute({url:'https://example.org/guide'},exec)).ok,false);
 assert.equal((await h.routes.index.byId(ack.taskId)).preparationResearch.retrievals,16);assert.equal(budgetCalls,1);
 allowed=false;assert.equal(JSON.parse(await search.execute({query:'技术方案'},exec)).ok,false);
 assert.deepEqual(requests,['/search',...Array.from({length:15},()=>'/read')]);
});

test('internal owner source stays local: actual localhost provider is never reached even for short codename',async t=>{
 const {createServer}=await import('node:http');let requests=0;
 const server=createServer((_req,res)=>{requests++;res.end('synthetic');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const endpoint='http://127.0.0.1:'+server.address().port;
 const h=await setup(t);h.events.set(prep.origin.sessionId,[{...nativeOwner,data:{...nativeOwner.data,content:[{type:'text',text:'我们公司内部项目代号星河琉璃，目前需要整理方案。'}]}}]);
 h.service.zyResearchBudget.nativeSearchProvider='local-fixture-search';h.service.zyResearchBudget.search=()=>true;
 h.service.web={searchReady:async()=>true,selectSearchProvider:()=>({id:'local-fixture-search',async search(){await fetch(endpoint);return {sources:[]};}})};
 const ack=JSON.parse(await h.dispatch({}));assert.equal(ack.status,'accepted');const agent=h.agents.get(ack.workSessionId);
 assert.equal(h.calls.registered.length,0);
 const gate=(name,args)=>h.routes.preparationToolGate({agent,name,arguments:args,signal:signal()},async()=>{
   if(name==='zy_search')return h.service.web.selectSearchProvider().search(args);
   return {kind:'allow'};
 });
 assert.equal((await gate('zy_search',{query:'星河琉璃'})).kind,'deny');
 assert.equal((await gate('write',{file_path:'draft.txt',content:'local only'})).kind,'allow');
 h.restart();assert.equal((await h.routes.prepareWork(agent,{kind:'enter',messages:[]})).kind,'enter');
 assert.equal(h.calls.registered.length,0);assert.equal((await gate('zy_search',{query:'Linux 内存优化'})).kind,'deny');assert.equal(requests,0);
});

for(const change of ['deleted','modified'])test('queued prepared notice is revalidated before Chat model: '+change,async t=>{
 const h=await setup(t,{reportModel:true});const ack=JSON.parse(await h.dispatch({})),row=await h.routes.index.byId(ack.taskId);
 await h.finish(row);await h.routes.onEnd(row.work.sessionId);
 const notice=h.calls.ownerReports[0],ownerMessage={id:'fresh-owner',role:'user',source:{kind:'user',rpcId:'fresh-rpc'},content:[{type:'text',text:'继续聊原来的问题'}]};
 const enter={kind:'enter',messages:[ownerMessage,notice]};
 assert.match(notice.content[0].text,/"state":"prepared"/);
 // The still unchanged artifact can legitimately be reported before modification.
 assert.deepEqual(await h.routes.preparationReportGate(h.owner,enter),enter);
 const path=join(row.cwd,'solution.txt');
 if(change==='deleted')await rm(path);else await writeFile(path,'synthetic changed file!\n');
 const decision=await h.routes.preparationReportGate(h.owner,enter);
 assert.equal(decision.kind,'enter');assert.deepEqual(decision.messages[0],ownerMessage);
 assert.equal(decision.messages[1].id,notice.id);
 assert.match(decision.messages[1].content[0].text,/unverified/);
 assert.doesNotMatch(decision.messages[1].content[0].text,/"state":"prepared"|solution\.txt/);
 const latest=await h.routes.index.byId(ack.taskId);
 assert.equal(latest.preparationArtifactsStale,true);
 assert.equal(latest.executionEvidence.facts[0].readback.status,'matches-write');
 h.restart();const resumed=await h.routes.preparationReportGate(h.owner,enter);
 assert.match(resumed.messages[1].content[0].text,/unverified/);assert.equal(h.calls.create.length,1);
});

test('prepared result GET is live owner/source/Work-bound, distinct from native present and fail-closed when bytes change',async t=>{
 const h=await setup(t,{reportModel:true});const out=JSON.parse(await h.dispatch({})),row=await h.routes.index.byId(out.taskId),p=join(row.cwd,'solution.txt');
 await h.finish(row);await h.routes.onEnd(row.work.sessionId);
 const original=await readFile(p),sha256=createHash('sha256').update(original).digest('hex');
 // Preserve original natural report anchor without manufacturing a native
 // present event. This unit isolates projection; real native scheduler test
 // separately proves the actual anchor and model report.
 await h.routes.index.mutate(doc=>{const r=doc.tasks.find(x=>x.taskId===row.taskId);r.review='delivered';r.reviewMode='model';r.deliveredMessageId='actual-report';r.reportSeq=88;});
 const get=async({principal={kind:'owner',id:'owner'},list=false,filter=row.chat.sessionId}={})=>{
   const path='/dsh-go/v1/muse/tasks'+(list?'':'/'+row.taskId),req={method:'GET',headers:{}},res={setHeader:(n,v)=>{res[n]=v;}};
   await h.routes.handle(req,res,path,new URL('http://example.invalid'+path+'?chatSessionId='+filter),{principal,signal:signal()});
   return res;
 };
 const exact=await get();assert.equal(exact.status,200);assert.equal(exact['Cache-Control'],'no-store');
 const item=exact.body.task;assert.equal(item.preparationDeliveryState,'verified');
 assert.deepEqual(item.preparedDeliverables,[{path:'solution.txt',bytes:original.length,sha256,source:'preparation-verified'}]);
 assert.deepEqual(item.deliverables,[]);assert.equal(item.reportMessageId,'actual-report');assert.equal(item.reportSeq,88);assert.equal(item.workSessionId,row.work.sessionId);
 assert.ok(!item.executionEvidence.facts[0].readback.artifactPath);
 assert.deepEqual((await get({list:true})).body.tasks[0].preparedDeliverables,item.preparedDeliverables);
 for(const principal of [{kind:'guest',id:'owner'},{kind:'owner',id:'other'}]){
   assert.equal((await get({principal})).status,404);assert.equal((await get({principal,list:true})).body.tasks.length,0);
 }
 assert.equal((await get({list:true,filter:'wrong-chat'})).body.tasks.length,0);
 assert.equal((await get({filter:'wrong-chat'})).status,404);
 // Same-size replacement is still not the actual prepared artifact.
 await writeFile(p,Buffer.alloc(original.length,88));let changed=(await get()).body.task;
 assert.equal(changed.preparationDeliveryState,'unverified');assert.deepEqual(changed.preparedDeliverables,[]);
 await writeFile(p,original);assert.equal((await get()).body.task.preparationDeliveryState,'verified');
 h.restart();assert.equal((await get()).body.task.preparationDeliveryState,'verified');
 h.revoke();const revoked=(await get()).body.task;assert.equal(revoked.preparationDeliveryState,'revoked');assert.deepEqual(revoked.preparedDeliverables,[]);
 assert.equal(revoked.reportMessageId,'actual-report');assert.equal(revoked.reportSeq,88);
});
