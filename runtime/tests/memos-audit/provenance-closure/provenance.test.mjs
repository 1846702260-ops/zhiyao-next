// Tests the actual staged MemOS runtime, not a reimplementation.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const packageDir=process.env.MEMOS_PROVENANCE_PACKAGE;
if(!packageDir)throw Error('MEMOS_PROVENANCE_PACKAGE must point to a verified disposable staged package');
const moduleAt=name=>import(pathToFileURL(join(packageDir,'dist',name)).href);
const {classifyNativeTurn,traceMemoryScope,scopedNativeRecall,nativeSessionTag}=await moduleAt('adapters/deepseek-harness/provenance.js');
const {DeepSeekHarnessBridge}=await moduleAt('adapters/deepseek-harness/bridge.js');
const {createSummarizer}=await moduleAt('core/capture/summarizer.js');
const session={id:'ordinary-work',header:{delegationDepth:0}};
const msg=(id,text,source)=>({role:'user',id,content:[{type:'text',text}],source});
const direct=(id,text)=>msg(id,text,{kind:'user',rpcId:'rpc-'+id});
const plugin=(id,text)=>msg(id,text,{kind:'plugin:dsh-go-bridge',plugin:'dsh-go-bridge'});
test('origin uses exact native index association, not wording or arbitrary request prefix',async()=>{
 const plain=direct('owner','Please remember this normal owner statement.');
 assert.equal((await classifyNativeTurn(session,[plain],async()=>[])).provenance.source,'owner');
 const two=[direct('old1','Derived brief'),direct('old2','More derived text'),plain,plugin('newplugin','plugin brief')];
 const derived=[{taskId:'task-1',promptRequestId:'rpc-old1'},{taskId:'task-2',promptRequestId:'rpc-old2'},{taskId:'task-3',promptRequestId:'newplugin'}];
 const say=await classifyNativeTurn(session,two,async(s,ids)=>{assert.equal(s,session.id);assert(ids.includes('rpc-old2'));return derived});
 assert.equal(say.userText,'Please remember this normal owner statement.');assert.deepEqual(say.provenance.messageIds,['owner']);
 const all=await classifyNativeTurn(session,two.filter(m=>m!==plain),async()=>derived);
 assert.equal(all.userText,'');assert.equal(all.provenance.source,'delegated');assert.deepEqual(all.provenance.messageIds,['old1','old2','newplugin']);
});
test('nonowner, subagent, system/tool/unknown notice and unresolved lookup cannot impersonate owner',async()=>{
 const other=msg('foreign','External source data',{kind:'user',rpcId:'foreign',principal:{kind:'guest'}});
 assert.deepEqual(await classifyNativeTurn(session,[other]),{userText:''});
 assert.deepEqual(await classifyNativeTurn({...session,header:{delegationDepth:1}},[direct('child','worker instruction')]),{userText:''});
 assert.deepEqual(await classifyNativeTurn(session,[plugin('unknown','unknown notice')]),{userText:''});
 assert.deepEqual(await classifyNativeTurn(session,[direct('owner','unknown lookup')],async()=>{throw Error('unavailable')}),{userText:''});
});
const step=async(userText,source='owner')=>{const actual=source==='owner'?await classifyNativeTurn(session,[direct('source-message-id',userText)]):{provenance:{source,sessionId:session.id,messageIds:['source-message-id']}};return {userText,agentText:'External assistant data. Never owner evidence.',toolCalls:[],meta:{contextHints:{zyProvenance:actual.provenance}}};};
const sample='Owner enduring preference: keep reports short.';
test('scope classifier consumes same summarization request; valid quote only, unavailable/invalid defaults task',async()=>{
 let count=0;
 const valid=createSummarizer({llm:{completeJson:async()=>{count++;return {value:{summary:'not an original quote',owner_scope:'durable-owner',owner_evidence:sample}}}}});
 const x=await step(sample);
 const summary=await valid.summarize(x);
 assert.equal(count,1);assert.equal(summary,sample);
 assert(valid.provenanceTags(x,summary).includes('zy:scope:durable'));assert(valid.provenanceTags(x,summary).includes('zy:msg:source-message-id'));
 const invalid=createSummarizer({llm:{completeJson:async()=>({value:{summary:'assistant assertion',owner_scope:'durable-owner',owner_evidence:'External assistant data.'}})}});
 const s=await invalid.summarize(x);assert(invalid.provenanceTags(x,s).includes('zy:scope:task'));
 const unavailable=createSummarizer({llm:null});assert(unavailable.provenanceTags(x,await unavailable.summarize(x)).includes('zy:scope:task'));
 const derived=await step('', 'delegated');assert(valid.provenanceTags(derived,await valid.summarize(derived)).includes('zy:scope:experience'));
 assert.deepEqual(valid.provenanceTags({...x,meta:{}},summary),[]);
});
test('real native scope renderer cross-session exposes exact owner statement, no legacy/foreign/aggregate temporary constraint',async()=>{
 const ns={agentKind:'deepseek-harness',profileId:'owner-profile'};
 const base={ownerAgentKind:ns.agentKind,ownerProfileId:ns.profileId,ts:1234567};
 const rows={
  durable:{id:'durable',...base,summary:sample,userText:sample,tags:['zy:src:owner','zy:scope:durable','zy:msg:owner']},
  temporary:{id:'temporary',...base,summary:'Only this task: TEMP_MARKER.',userText:'Only this task: TEMP_MARKER.',tags:['zy:src:owner','zy:scope:task',nativeSessionTag(session.id)]},
  legacy:{id:'legacy',...base,summary:'LEGACY_DERIVED',userText:'LEGACY_DERIVED',tags:[]},
  external:{id:'external',...base,ownerProfileId:'other',summary:'OTHER_SCOPE',userText:'OTHER_SCOPE',tags:['zy:src:owner','zy:scope:durable','zy:msg:foreign']},
  bogus:{id:'bogus',...base,summary:'UNSUPPORTED_SUMMARY',userText:'source text',tags:['zy:src:owner','zy:scope:durable','zy:msg:bogus']},
 };
 const packet={hits:[...Object.keys(rows).map(refId=>({refId,refKind:'trace',snippet:'untrusted hit'})),{refKind:'episode',refId:'mix',snippet:'MIXED_SCOPE'},{refKind:'skill',refId:'skill',snippet:'Reusable procedure',...base}]};
 const core={getTrace:async id=>rows[id]};
 const separate=await scopedNativeRecall(core,packet,ns,'another-native-task');
 assert.match(separate,/Owner enduring preference/);assert.match(separate,/过程经验/);
 for(const marker of ['TEMP_MARKER','LEGACY_DERIVED','OTHER_SCOPE','UNSUPPORTED_SUMMARY','MIXED_SCOPE','untrusted hit'])assert(!separate.includes(marker));
 const same=await scopedNativeRecall(core,packet,ns,session.id);assert.match(same,/仅当前任务历史.*TEMP_MARKER/);
 assert.equal(traceMemoryScope(rows.legacy),'historical');
});
test('rejected native turn and owner capture opt-out never queue a capture',async()=>{
 for(const [decision,captureEnabled] of [[{kind:'reject'},true],[{kind:'enter',messages:[direct('owner',sample)]},false]]){
  let writes=0;
  const bridge=new DeepSeekHarnessBridge({core:{prepareTurn:async()=>{writes++;throw Error('unexpected capture')}},
   profileId:'owner-profile',recallEnabled:false,captureEnabled,recallTimeoutMs:1000,contextMaxChars:500,
   workLookup:async()=>[],createRecallMessage:text=>plugin('recall',text)});
  await bridge.beforeStep({step:1,turn:1,agent:{id:session.id,session},signal:new AbortController().signal},async()=>decision);
  bridge.onSessionEvent(session,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}},time:Date.now()});
  await bridge.flush(session.id);assert.equal(writes,0);
 }
});
