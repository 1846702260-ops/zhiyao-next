import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
const packageRoot=process.env.MEMOS_PACKAGE;
if(!packageRoot)throw Error('MEMOS_PACKAGE must point at verified isolated ten-stage runtime');
const load=path=>import(pathToFileURL(join(packageRoot,'dist',path)));
const {openDb,runMigrations,makeRepos}=await load('core/storage/index.js');
const {createLearningController,learningEvidence,learningTraceForGeneration}=await load('core/pipeline/zy-learning.js');
const {httpPostJson}=await load('core/llm/fetcher.js');
const log={debug(){},warn(){},info(){},error(){}};
test('actual loopback physical request retries/cold SQLite/day high-water/STOP/route guard',async t=>{
  const home=await mkdtemp(join(tmpdir(),'zy-learning-budget-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const file=join(home,'test.sqlite');
  let db=openDb({filepath:file,agent:'deepseek-harness'});runMigrations(db);
  t.after(()=>{try{db.close();}catch{}});
  let requests=0,replyMode='retry';
  const server=createServer(async(req,res)=>{
    requests++;
    for await(const _ of req){}
    res.setHeader('content-type','application/json');
    if(replyMode==='retry'&&requests===1){res.statusCode=500;res.end('{}');return;}
    if(replyMode==='unknown'){res.end(JSON.stringify({choices:[]}));return;}
    res.end(JSON.stringify({choices:[],usage:{total_tokens:12}}));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const endpoint='http://127.0.0.1:'+server.address().port;
  const config={llm:{provider:'openai_compatible',model:'synthetic-learning',endpoint,fallbackToHost:false},algorithm:{
    lightweightMemory:{enabled:false},zyLearning:{enabled:true,maxCallsPerDay:3,maxTokensPerDay:100000}}};
  let live=structuredClone(config),now=Date.UTC(2026,11,31,23,59,0);
  const controller=()=>createLearningController({config,repos:makeRepos(db),db,live:async()=>live,now:()=>now});
  let guard=controller();
  const post=()=>guard.run(()=>httpPostJson({provider:'openai_compatible',url:endpoint,body:{model:'synthetic-learning',messages:[{role:'user',content:'synthetic'}],max_tokens:32},headers:{},timeoutMs:2000,maxRetries:1,log}));
  await post();assert.equal(requests,2,'two actual physical attempts');
  let status=await guard.status();assert.equal(status.physicalRequests,2);assert.equal(status.reportedTokens,12);assert.equal(status.unknownUsage,1);assert.ok(status.reservedTokens>status.reportedTokens);
  db.close();db=openDb({filepath:file,agent:'deepseek-harness'});runMigrations(db);guard=controller();
  assert.equal((await guard.status()).physicalRequests,2,'same actual ledger recovered');
  replyMode='unknown';await post();assert.equal(requests,3);
  await assert.rejects(post);assert.equal(requests,3,'budget rejection zero physical');
  now-=86400000;await assert.rejects(post);assert.equal(requests,3,'backward wall clock not reset');
  now+=2*86400000;replyMode='ok';await post();assert.equal(requests,4);
  status=await guard.status();assert.equal(status.physicalRequests,1);assert.equal(status.day,'2027-01-01');
  live.algorithm.zyLearning.enabled=false;await assert.rejects(post);assert.equal(requests,4,'live STOP no restart/no physical');
  live.algorithm.zyLearning.enabled=true;live.llm.model='different';await assert.rejects(post);assert.equal(requests,4,'changed route no physical');
  live.llm.model=config.llm.model;await post();assert.equal(requests,5);
  live.llm.fallbackToHost=true;await assert.rejects(post);assert.equal(requests,5,'fallback not permitted');
  live.llm.fallbackToHost=false;makeRepos(db).kv.set('zy.learning.budget.v1',{day:'invalid',calls:-1});
  await assert.rejects(post);assert.equal(requests,5,'corrupt ledger refuses new physical call');
});
test('typed evidence and redacted procedure projection do not retain owner text or tool inputs',()=>{
  const proof={v:1,kind:'positive',id:'a'.repeat(64),scope:'b'.repeat(64),turn:1,endSeq:99,reason:'native-present-file-readback',skillCalls:['call-1']};
  assert.equal(learningEvidence(proof).id,proof.id);
  for(const bad of [{...proof,kind:'unknown'},{...proof,reason:'model-said-ok'},{...proof,id:'forged'},{...proof,skillCalls:[null]}])assert.equal(learningEvidence(bad),null);
  const marker='SYNTHETIC-PRIVATE-NEVER-DERIVE';
  const result=learningTraceForGeneration({id:'native-trace',userText:marker,agentText:marker,reflection:marker,summary:marker,agentThinking:marker,extraRawPrivate:marker,tags:[marker],toolCalls:[{name:'read',input:marker,output:marker}],errorSignatures:[marker]});
  assert.equal(result.id,'native-trace');assert.ok(!JSON.stringify(result).includes(marker));assert.deepEqual(result.toolCalls.map(x=>x.name),['write','read','present']);
});
test('one actual scoped tier1 candidate gets a bounded semantic filter slot, not fallback injection',async()=>{
  const {rank}=await load('core/retrieval/ranker.js');
  const {llmFilterCandidates}=await load('core/retrieval/llm-filter.js');
  const config={mmrLambda:0.9,rrfConstant:60,relativeThresholdFloor:0.8,smartSeedRatio:0.9,
    skillEtaBlend:0.05,weightPriority:0.4,decayHalfLifeDays:14,llmFilterEnabled:true,llmFilterMinCandidates:1,llmFilterMaxKeep:4};
  const vec=Float32Array.from([1,0,0,0]);
  const tier1=[{refKind:'skill',tier:'tier1',refId:'actual-scope-skill',skillName:'Verified file',invocationGuide:'Read back and present',eta:0.2,cosine:0.4,ts:Date.now(),vec,channels:[{channel:'vec',rank:0,score:0.4}]}];
  const tier2Traces=Array.from({length:12},(_,i)=>({refKind:'trace',tier:'tier2',refId:'tr'+i,episodeId:'ep'+i,userText:'same file work '+i,agentText:'done '+i,summary:'different '+i,value:1,ts:Date.now(),cosine:0.99,vec,channels:[{channel:'vec',rank:i,score:0.99}]}));
  const input={tier1,tier2Traces,tier2Episodes:[],tier3:[],config,limit:4,now:Date.now(),profile:'default',exactIdentifiers:[]};
  const baseline=rank(input).ranked;assert.ok(!baseline.some(x=>x.candidate.refKind==='skill'),'old combined rank omitted the relevant tier1');
  const reserved=rank({...input,reserveVerifiedSkillForFilter:true}).ranked;
  assert.equal(reserved.length,4);const skill=reserved.find(x=>x.candidate.refKind==='skill');assert.equal(skill.learningFilterOnly,true);
  const fallback=await llmFilterCandidates({query:'文件核对交付',ranked:reserved},{config:{...config,llmFilterEnabled:false},llm:null,log});
  assert.ok(!fallback.kept.some(x=>x.candidate.refKind==='skill'),'no semantic filter means no reserved injection');
  const deny=await llmFilterCandidates({query:'另一个主题',ranked:reserved},{config,llm:{completeJson:async()=>({value:{ranked:[1],sufficient:true}})},log,timeoutMs:2000});
  assert.ok(!deny.kept.some(x=>x.candidate.refKind==='skill'),'explicit semantic rejection preserved');
  const idx=reserved.indexOf(skill)+1;
  const allow=await llmFilterCandidates({query:'文件核对交付',ranked:reserved},{config,llm:{completeJson:async()=>({value:{ranked:[idx],sufficient:true}})},log,timeoutMs:2000});
  assert.equal(allow.kept[0].candidate.refId,skill.candidate.refId);
});

test('linked learned skill discovery is optional bounded and never a negative-filter override',async()=>{
 const {linkedLearningCandidates,retainLinkedDiscovery}=await load('core/retrieval/learned-discovery.js');
 const {renderSnippetForDebug,toPacket}=await load('core/retrieval/injector.js');
 const config={tier1TopK:3,minTraceSim:0.25,minSkillEta:0.1,llmFilterMaxKeep:4};
 const guide='Short transferable summary.\n'+('Do not inline hidden procedure details. '.repeat(100));
 let looked;
 const repos={verifiedLearningSkills:true,skills:{linkedLearningSkills(ids,k){
   looked={ids,k};return [
     {id:'native-1',name:'verified-artifact',status:'candidate',eta:.6,sourcePolicyIds:['p1'],invocationGuide:guide},
     {id:'foreign',name:'no',status:'candidate',eta:.9,sourcePolicyIds:['p-other'],invocationGuide:guide},
     {id:'old',name:'old',status:'archived',eta:.9,sourcePolicyIds:['p1'],invocationGuide:guide}
   ];
 }}};
 const world=[{policyIds:['p1'],channels:[{channel:'vec',score:.55}]}];
 const base={repos,config,tier1:[],tier3:world,profile:'default',traceOnly:false};
 const linked=linkedLearningCandidates(base);assert.deepEqual(looked.ids,['p1']);assert.equal(linked.length,1);assert.equal(linked[0].refId,'native-1');
 assert.equal(linked[0].cosine,0);assert.equal(linked[0].channels[0].channel,'linked_policy');
 assert.deepEqual(linked[0].sourcePolicyIds,[]);assert.deepEqual(linked[0].decisionGuidance.preference,[]);
 for(const change of [{profile:'personal_fact'},{traceOnly:true},{tier1:[{}]},{tier3:[{policyIds:['p1'],channels:[{channel:'fts',score:.9}]}]},
   {tier3:[{policyIds:['p1'],channels:[{channel:'vec',score:.18}]}]},{repos:{...repos,verifiedLearningSkills:false}}])assert.deepEqual(linkedLearningCandidates({...base,...change}),[]);
 const r={candidate:linked[0],relevance:.55,score:.55};
 const filtered={kept:[],dropped:[r],outcome:'llm_failed_safe_cutoff',degradationReason:'foreground-timeout'};
 assert.equal(retainLinkedDiscovery(filtered,[r],config).discoveryHintCount,1);
 assert.equal(retainLinkedDiscovery({...filtered,outcome:'llm_filtered_empty'},[r],config).kept.length,0);
 assert.equal(retainLinkedDiscovery({...filtered,degradationReason:'request-cancelled'},[r],config).kept.length,0);
 assert.equal(retainLinkedDiscovery(filtered,[r],{...config,llmFilterMaxKeep:0}).kept.length,0);
 const ac=new AbortController();ac.abort();assert.equal(retainLinkedDiscovery(filtered,[r],config,ac.signal).kept.length,0);
 const {packet}=toPacket({ranked:[r],reason:'turn_start',tierLatencyMs:{},now:Date.now(),sessionId:'s',episodeId:'e',skillInjectionMode:'full'});
 assert.match(packet.rendered,/relevance to this request is unconfirmed/);
 assert.match(packet.rendered,/memos_skill_get/);
 assert.ok(!packet.rendered.includes('Do not inline hidden procedure details. '.repeat(20)));
});
