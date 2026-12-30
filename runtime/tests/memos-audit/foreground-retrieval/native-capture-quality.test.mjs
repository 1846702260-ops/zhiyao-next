// Actual native capture pipeline + SQLite and the actual host LLM transport
// adapter with deterministic synthetic output. No inserted trace fixtures.
import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
import {readOwnerNeeds} from '../../../bridge/dsh-go-bridge/lib/zy-life/owner-memory.js';
const baseline=process.env.ZY_CAPTURE_BASELINE_PACKAGE,candidate=process.env.ZY_CAPTURE_TEST_PACKAGE;
const owner={agentKind:'deepseek-harness',profileId:'fixture-capture-owner'},foreign={...owner,profileId:'fixture-other-owner'};
const session={id:'session-11111111-2222-4333-8444-555555555555',header:{agentPreset:'dsh-go-companion',delegationDepth:0}};
const declared=(text,quote,state='none',kind='commitment',relatedSourceId='')=>({text,response:{summary:quote,owner_scope:'durable-owner',owner_evidence:quote,owner_memory_kind:kind,owner_need:{state,evidence:state==='none'?'':quote,relatedSourceId}}});
const originalNeed='我每周整理读书笔记总忘记做，积压了好几周。';
const cases=[
 declared(originalNeed+'不要建目标。',originalNeed,'open'),
 declared('这个困扰我怕以后说过就忘。先只把你打算记的那一条告诉我，等我确认了再保存。不要建目标。','这个困扰我怕以后说过就忘','open'),
 declared('好，就记这条吧。不用再帮我生成目标。','不用再帮我生成目标。','declined','commitment','original'),
 declared('我不喜欢咖啡，更喜欢无糖茶。','我不喜欢咖啡，更喜欢无糖茶。','none','preference'),
 declared('以后每次保存记忆都先让我确认。','以后每次保存记忆都先让我确认。','none','preference'),
 declared('以后都不要帮我自动创建目标。','以后都不要帮我自动创建目标。','declined','preference','original'),
 declared('这个困扰已经解决了。','这个困扰已经解决了。','resolved','commitment','original'),
 declared('这件事已经解决了。','这件事已经解决了。','resolved','commitment','invented'),
 declared('我每周报销票据都堆积。先告诉我你打算记什么，等我确认后再保存。','我每周报销票据都堆积。','open'),
 declared('我每次复查合同都忘记检查日期。','我每次复查合同都忘记检查日期。','open'),
 declared('好，就记这条吧。','就记这条吧。','open'),
 declared('等我确认了再保存。','等我确认了再保存。','open'),
 declared('我长期想学习西语，但这条等我确认后再保存。','我长期想学习西语','open'),
 declared('不用再帮我生成目标。','生成目标','declined','commitment','original'),
 declared('这个困扰。','这个困扰','open'),
 declared('以后每次记住这条吧。','以后每次记住这条吧。','open'),
 declared('以后每次保存记忆前都等我确认后再保存。','以后每次保存记忆前都等我确认后再保存。','open','preference'),
 declared('以后不用再帮我生成目标。','以后不用再帮我生成目标。','declined','preference','original'),
];
const normalizeContent=v=>typeof v==='string'?v:'';
async function exercise(pkg,isBaseline,t){
 const homeDir=await mkdtemp(join(tmpdir(),'native-capture-quality-'));const originalFetch=globalThis.fetch;let external=0;globalThis.fetch=()=>{external++;throw Error('external fetch forbidden')};
 const imp=p=>import(pathToFileURL(join(pkg,'dist',p)).href);
 const {bootstrapMemoryCoreFull}=await imp('core/pipeline/memory-core.js');const {resolveHome,loadConfig}=await imp('core/config/index.js');const {registerHostLlmBridge}=await imp('core/llm/host-bridge.js');const {classifyNativeTurn,nativeNeedSource,recentNativeOwnerNeeds}=await imp('adapters/deepseek-harness/provenance.js');
 const home=resolveHome(owner.agentKind,homeDir);const cfg=(await loadConfig(home,owner.agentKind)).config;
 let activeCase=null,originalId='',summaryCalls=0,physical=0;
 registerHostLlmBridge({id:'fixture-native-capture-quality',foregroundRouteKey:()=> 'synthetic-local',async complete({messages}){
  physical++;const system=messages.filter(m=>m.role==='system').map(m=>normalizeContent(m.content)).join('\n');const user=messages.filter(m=>m.role==='user').map(m=>normalizeContent(m.content)).join('\n');
  let value={summary:'Synthetic background capture'};
  if(system.includes('You condense a single agent/user exchange')){
   summaryCalls++;
   const direct=user.split('USER:\n')[1]?.split('\n\nPRIOR OWNER NEED SOURCES')[0]?.split('\n\nASSISTANT:')[0]?.split('\n\nTOOLS:')[0]?.trim()??'';
   const fixture=cases.find(c=>c.text===direct)??activeCase;
   assert.ok(fixture,'synthetic capture case');value=structuredClone(fixture.response);
   if(value.owner_need.relatedSourceId==='original')value.owner_need.relatedSourceId=originalId;
  }else if(system.includes('fast intent classifier'))value={kind:'task',confidence:0.9,reason:'synthetic'};
  else if(user.includes('PREVIOUS_USER_MESSAGE:')&&user.includes('NEW_USER_MESSAGE:'))value={relation:'new_task',confidence:0.9,reason:'synthetic'};
  else if(system.includes('relevance check'))value={ranked:[1],sufficient:true};
  else if(system.includes('strict grader of AI-agent'))value={goal_achievement:0.8,process_quality:0.8,user_satisfaction:0.8,label:'success',reason:'synthetic'};
  return {text:JSON.stringify(value),model:'synthetic-local',durationMs:1};
 }});
 const start=async()=>{const result=await bootstrapMemoryCoreFull({agent:owner.agentKind,namespace:owner,home,config:{...cfg,algorithm:{...cfg.algorithm,lightweightMemory:{...cfg.algorithm.lightweightMemory,enabled:true}},embedding:{...cfg.embedding,provider:'not-configured'},llm:{...cfg.llm,provider:'host',model:'synthetic-local',maxRetries:0}},autoRecovery:false,initLogging:false});await result.core.init();return result.core;};
 let core=await start();t.after(async()=>{await core.shutdown();registerHostLlmBridge(null);globalThis.fetch=originalFetch;await rm(homeDir,{recursive:true,force:true})});
 const output=[];
 for(const [i,fixture] of cases.entries()){
  if(isBaseline&&i>2)break;
  activeCase=fixture;const native=await classifyNativeTurn(session,[{id:'fixture-message-'+i,role:'user',source:{kind:'user',rpcId:'fixture-rpc-'+i},content:[{type:'text',text:fixture.text}]}]);
  const recent=await recentNativeOwnerNeeds(core,owner);
  const hints={__memosBackgroundLifecycle:true,zyProvenance:native.provenance,zyRecentOwnerNeeds:recent,dshTurn:i+1};const ts=Date.now();
  const prepared=await core.prepareTurn({agent:owner.agentKind,namespace:owner,sessionId:session.id,turnKey:session.id+':'+(i+1),userText:native.userText,contextHints:hints,ts});
  const captured=await core.onTurnEnd({agent:owner.agentKind,namespace:owner,sessionId:prepared.sessionId,episodeId:prepared.episodeId,agentText:'Synthetic acknowledgment only',toolCalls:[],contextHints:hints,ts:ts+1});
  assert.ok(captured.traceId,'actual native persisted trace');const row=await core.getTrace(captured.traceId,owner);assert.equal(row.userText,fixture.text,'original raw owner trace retained');
  const durable=row.tags.includes('zy:scope:durable'),need=nativeNeedSource(row);if(i===0){originalId=row.id;assert.equal(durable,true);assert.equal(need?.state,'open');}
  output.push({id:row.id,durable,state:need?.state??null,related:need?.relatedSourceId??null});
  if(i===2){const growth=await readOwnerNeeds({growthMemory:(args,signal)=>core.ownerGrowthRead(owner,args,signal)});if(!isBaseline)assert(growth.open.some(x=>x.sourceId===originalId),'declining a goal action must not close the actual concern');}
 }
 if(isBaseline){assert.equal(output[1].durable,true);assert.equal(output[1].state,'open');assert.equal(output[2].durable,true);assert.equal(output[2].state,'declined');assert.equal(output[2].related,originalId);}
 else{
  for(const i of [1,2,7,8,10,11,12,13,14,15])assert.deepEqual([output[i].durable,output[i].state],[false,null],`meta/hold/reference case ${i}`);
  for(const i of [3,4,5,16,17])assert.deepEqual([output[i].durable,output[i].state],[true,null],`real negative preference or standing rule ${i}`);
  assert.deepEqual([output[6].durable,output[6].state,output[6].related],[false,'resolved',originalId]);
  assert.deepEqual([output[9].durable,output[9].state],[true,'open']);
  const growth=await readOwnerNeeds({growthMemory:(args,signal)=>core.ownerGrowthRead(owner,args,signal)});
  assert(!growth.open.some(x=>x.sourceId===originalId),'actual linked closure ends original need');assert(growth.open.some(x=>x.sourceId===output[9].id));
  const foreignRows=await core.listOwnerDurable(foreign,{});assert.equal(foreignRows.entries.length,0);
  const list=await core.listOwnerDurable(owner,{});assert(list.entries.some(x=>x.id===output[3].id));assert(list.entries.every(x=>![1,2,7,8,10,11,12,13,14,15].some(i=>output[i].id===x.id)));
  await core.shutdown();core=await start();
  for(const [i,expected] of output.entries()){const row=await core.getTrace(expected.id,owner);assert.equal(row.userText,cases[i].text);assert.equal(row.tags.includes('zy:scope:durable'),expected.durable);assert.equal(nativeNeedSource(row)?.state??null,expected.state);}
 }
 assert.equal(external,0);assert.equal(summaryCalls,isBaseline?3:cases.length,'no additional classifier model call');
 console.log(JSON.stringify({syntheticFixture:true,baseline:isBaseline,traceRows:output.length,summaryCalls,physicalNativeAdapterCalls:physical,externalRequests:external,ownerRawPreserved:true,states:output.map(x=>[x.durable,x.state]),restartChecked:!isBaseline}));
}
test('old native capture really persists meta actions as durable/need, candidate retains only self-contained owner assertions and exact closure', {skip:!baseline||!candidate},async t=>{await t.test('old native capture counterexample',x=>exercise(baseline,true,x));await t.test('candidate native capture quality and restart',x=>exercise(candidate,false,x));});

// Also prove the quality exclusion follows the actual owner message span,
// not the entire spliced turn or a new model-supplied source reference.
test('same native mixed owner turn keeps a separately stated preference but refuses ambiguous or non-owner span', {skip:!candidate},async()=>{
 const imp=p=>import(pathToFileURL(join(candidate,'dist',p)).href);
 const {classifyNativeTurn}=await imp('adapters/deepseek-harness/provenance.js');const {createSummarizer}=await imp('core/capture/summarizer.js');
 const first='我总忘记收拾书桌，这条等我确认后再保存。',second='我平时不喜欢无关推送。';
 const messages=[first,second].map((text,i)=>({id:'mixed-owner-'+i,role:'user',source:{kind:'user',rpcId:'mixed-rpc-'+i},content:[{type:'text',text}]}));
 const native=await classifyNativeTurn(session,messages);
 async function tags(quote,provenance=native.provenance,userText=native.userText){let calls=0;const step={userText,agentText:'synthetic',toolCalls:[],meta:{contextHints:{zyProvenance:provenance}}};const summarizer=createSummarizer({llm:{completeJson:async()=>{calls++;return {value:{summary:quote,owner_scope:'durable-owner',owner_evidence:quote,owner_memory_kind:'preference'}}}}});const result=summarizer.provenanceTags(step,await summarizer.summarize(step));assert.equal(calls,1);return result;}
 assert((await tags(second)).includes('zy:scope:durable'));
 assert((await tags('我总忘记收拾书桌')).includes('zy:scope:task'));
 assert((await tags(second,{...native.provenance,textDigest:'forged'})).includes('zy:scope:task'));
 assert((await tags(second,native.provenance,native.userText+' altered')).includes('zy:scope:task'));
 const twice=await classifyNativeTurn(session,[messages[1],{...messages[1],id:'duplicate-owner',source:{kind:'user',rpcId:'other-rpc'}}]);
 assert((await tags(second,twice.provenance,twice.userText)).includes('zy:scope:task'));
});
