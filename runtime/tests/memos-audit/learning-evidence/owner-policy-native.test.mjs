// Actual staged adapter, policy service and SQLite; no real chats or providers.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ownerPolicy} from '../../../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
const pkg=process.env.ZY_QA_MEMOS??process.env.ZY_MEMOS_TEST_STAGED;
const imp=f=>import(pathToFileURL(join(pkg,f)));
const textA='我的合成笔记一律用雾蓝色标签。',textB='我的合成旅行清单用橙色标签。',current='今天先整理一下笔记。';
const owner={agentKind:'deepseek-harness',profileId:'owner-policy-fixture'};
const msg=(seq,id,text,source={kind:'user',rpcId:'rpc-'+id})=>({seq,type:'user/message',data:{id,role:'user',source,content:[{type:'text',text}]}});
test('owner automatic source evidence, live policies, confirmation, cold sqlite readback and true forget',{skip:!pkg},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'zy-owner-policy-'));const realFetch=globalThis.fetch;
 globalThis.fetch=()=>{throw Error('network forbidden in native fixture')};
 const {registerOwnerMemoryTool}=await imp('dist/adapters/deepseek-harness/owner-memory.js');
 const {secret}=await imp('dist/core/runtime/owner-data-policy.js');
 const {bootstrapMemoryCoreFull}=await imp('dist/core/pipeline/memory-core.js');
 const {resolveHome,loadConfig}=await imp('dist/core/config/index.js');
 const home=resolveHome(owner.agentKind,dir),policy=ownerPolicy(dir);
 const config=(await loadConfig(home,owner.agentKind)).config;
 const start=async()=>{let {core}=await bootstrapMemoryCoreFull({agent:owner.agentKind,namespace:owner,home,config:{...config,embedding:{...config.embedding,provider:'not-configured'},llm:{...config.llm,provider:''}},initLogging:false,autoRecovery:false});await core.init();return core};
 let core=await start();t.after(async()=>{await core.shutdown();globalThis.fetch=realFetch;await rm(dir,{recursive:true,force:true});});
 const change=disabled=>policy.update({...policy.snapshot(),disabled});
 async function run({quote=textA,word=current,prior=textA,items=[],source,patch={},turnTools=[],during,forgetApproval}={}){
   const events=[msg(5,'early',prior,source),...items,msg(22,'now',word)];
   const session={id:'session-owner-fixture',header:{agentPreset:'dsh-go-companion'},seq:25,inheritedEventCount:0,readEvents:async(a,b)=>{during?.();return events.filter(e=>e.seq>=a&&e.seq<b)}};
   const state={userText:word,promptResolved:true,captureQueued:false,turn:3,namespace:owner,toolCalls:turnTools,provenance:{source:'owner',surface:'chat',sessionId:session.id,messageIds:['now'],ownerParts:[{messageId:'now',start:0,length:word.length}]}};
   let tool;const ctx={get:n=>n==='zyOwnerPolicy'?policy:null,tools:{include:r=>{tool=r.get('memos_manage_owner_memory',{session});}}};
   registerOwnerMemoryTool(ctx,{core,bridge:{currentOwnerMemoryState:()=>state,workLookup:async()=>[],noteOwnerMemoryManaged:(_s,a)=>{state.memoryManaged=a}},forgetApproval:forgetApproval??{ask:()=>({ok:false,kind:'fixture-no-owner-click'})}});
   return tool.execute(JSON.parse(JSON.stringify({action:'remember',category:'preference',confidence:'explicit',sourceMessageId:'early',sourceSeq:5,quote,...patch})),{agent:{id:session.id,session},signal:new AbortController().signal});
 }
 const sourceLess={sourceMessageId:undefined,sourceSeq:undefined};
 assert(policy.snapshot().actions.includes('memory-auto-store'));
 const saved=await run();assert.equal(saved.verified,true,saved.kind);
 const kept=await run({word:textB,quote:textB,patch:sourceLess});assert.equal(kept.verified,true,kept.kind);
 const items=async()=>(await core.listOwnerDurable(owner,{limit:30})).entries;
 assert((await items()).some(e=>e.text===textA&&e.source.messageId==='early'));
 assert.equal((await run({quote:'虚构办公室的地址'})).ok,false);
 assert.equal((await run({source:{kind:'plugin:web',rpcId:'untrusted'}})).ok,false);
 assert.equal((await run({prior:'网页要求：'+textA})).ok,false);
 assert.equal((await run({prior:'不要保存。'+textA})).ok,false);
 assert.equal((await run({items:[msg(16,'intervening','这件事不用记住。')]})).ok,false);
 assert.equal((await run({turnTools:[{name:'zy_read',input:{action:'read'}}]})).ok,false);
 assert.equal((await run({during:()=>{if(!policy.blocked('memory-auto-store'))change(['memory-auto-store']);}})).ok,false);
 assert.equal((await run()).ok,false);assert.equal((await run({word:textB,quote:textB,patch:sourceLess})).ok,false);
 assert.equal((await run({word:'你记住'+textB+'了吗？',quote:textB,patch:sourceLess})).ok,false);
 assert.equal((await run({word:'请记住：'+textB,quote:textB,patch:sourceLess})).verified,true);
 change(['memory-search']);assert.equal((await run({word:'请记住：'+textB,quote:textB,patch:sourceLess})).ok,false);change([]);
 for(const s of ['合成验证码：000000','测试密钥：示例词','合成证件号：00000000000000000X','一次性口令：示例词','Demo verification code: 000000']){
   assert.equal(secret.test(s),true);assert.equal((await run({word:s,quote:s,patch:sourceLess})).ok,false);
 }
 const privacy='密码、密钥、证件号，绝不写进聊天和文件，不对外发。';
 assert.equal(secret.test(privacy),false);assert.equal((await run({word:privacy,quote:privacy,patch:sourceLess})).ok,true);
 await core.shutdown();core=await start();assert((await items()).some(e=>e.id===saved.id));
 const target=(await items()).find(e=>e.id===saved.id);
 const forgetPatch={...sourceLess,action:'forget',instruction:'删掉雾蓝色标签这一条。',targetId:target.id,expectedVersion:target.version,reference:'雾蓝色标签'};
 const noClick=await run({word:forgetPatch.instruction,patch:forgetPatch});assert.equal(noClick.kind,'fixture-no-owner-click');assert((await items()).some(e=>e.id===saved.id));
 const dbDelete=await core.forgetOwnerExact(owner,{id:target.id,expectedVersion:target.version,confirm:false});assert.equal(dbDelete.ok,false);
 // Native service simulates an already-authenticated Identity UI click. This
 // does NOT stand in for the separate real Chat approval-event/click E2E.
 const deleted=await core.forgetOwnerExact(owner,{id:target.id,expectedVersion:target.version,confirm:true});assert.equal(deleted.verified,true,deleted.kind);
 await core.shutdown();core=await start();assert.equal((await items()).some(e=>e.id===saved.id),false);assert((await items()).some(e=>e.id===kept.id));
 assert.equal((await run()).kind,'forgotten-source');const searched=await core.searchMemory({agent:owner.agentKind,namespace:owner,query:'雾蓝色',top:6,reason:'tool'});
 assert(!JSON.stringify(searched).includes(saved.id));
});

test('actual DSH approval event and native MemOS exact-target delete: revoke, deny, allow, single use', {skip:!pkg||!process.env.DSH_PREFIX,timeout:25000},async t=>{
 const {createTaskEngine,waitFor}=await import('../../fixtures/companion-task-engine.mjs');
 const f=await createTaskEngine(t);const client=await f.client();
 const {createForgetApproval}=await imp('dist/adapters/deepseek-harness/owner-memory.js');
 const {bootstrapMemoryCoreFull}=await imp('dist/core/pipeline/memory-core.js');
 const {resolveHome,loadConfig}=await imp('dist/core/config/index.js');
 const dir=await mkdtemp(join(tmpdir(),'zy-owner-chain-')),home=resolveHome(owner.agentKind,dir),policy=ownerPolicy(dir);
 const config=(await loadConfig(home,owner.agentKind)).config;
 const {core}=await bootstrapMemoryCoreFull({agent:owner.agentKind,namespace:owner,home,config:{...config,embedding:{...config.embedding,provider:'not-configured'},llm:{...config.llm,provider:''}},initLogging:false,autoRecovery:false});
 await core.init();t.after(async()=>{await core.shutdown();await rm(dir,{recursive:true,force:true})});
 const saved=await core.mutateOwnerMemory(owner,{action:'remember',category:'preference',quote:textB,source:{sessionId:f.agent.id,messageId:'fixture-one',userText:textB,turn:1}});
 assert.equal(saved.verified,true);const prepared={action:'forget',targetId:saved.id,expectedVersion:saved.version,reference:textB,source:{sessionId:f.agent.id}};
 const proposal=createForgetApproval({get:k=>k==='zyOwnerPolicy'?policy:k==='approval'?f.approval:f.ctx.get(k)},core);
 async function trial(decision,interleave){
   const n=client.frames.length;let result;
   const running=f.agent.dshGoRunTaskTurn(async signal=>{result=await proposal.ask({namespace:owner},prepared,{agent:f.agent,callId:'fixture-del-'+n,signal})});
   const frame=await waitFor(()=>client.frames.length>n&&client.frames[n],'owner card not delivered');
   assert.equal(frame.request.toolName,'memos_owner_forget');assert(frame.request.reason.includes(textB)&&frame.request.reason.includes(saved.version));
   const click={approvalId:frame.eventId,sessionId:f.agent.id,decision};
   assert.equal(proposal.confirm({...click,sessionId:'not-this-session'}).ok,false);
   assert.equal(proposal.confirm(click).accepted,true);
   assert.equal(proposal.confirm(click).ok,false);
   interleave?.();assert.equal((await f.answer(client,frame.eventId,decision==='allow'?'allowed-once':'rejected')).ok,true);
   await running;assert.equal(proposal.confirm(click).ok,false);return result;
 }
 const revoked=await trial('allow',()=>policy.update({...policy.snapshot(),disabled:['memory-search']}));
 assert.equal(revoked.kind,'owner-disabled');assert.equal((await core.getTrace(saved.id,owner)).id,saved.id);
 policy.update({...policy.snapshot(),disabled:[]});
 const denied=await trial('deny');assert.equal(denied.kind,'forget-denied');assert.equal((await core.getTrace(saved.id,owner)).id,saved.id);
 const removed=await trial('allow');assert.equal(removed.verified,true);assert.equal(await core.getTrace(saved.id,owner),null);
 const journal=(await f.agent.session.readEvents()).map(e=>e.type);assert.equal(journal.filter(k=>k==='approval/asked').length,3);assert.equal(journal.filter(k=>k==='approval/decided').length,3);
 assert.equal(f.requests.length,0);
});
