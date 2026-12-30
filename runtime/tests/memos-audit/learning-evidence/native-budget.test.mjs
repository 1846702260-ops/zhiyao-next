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
  const controller=()=>createLearningController({config,repos:makeRepos(db),live:async()=>live,now:()=>now});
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
});
test('typed evidence and redacted procedure projection do not retain owner text or tool inputs',()=>{
  const proof={v:1,kind:'positive',id:'a'.repeat(64),scope:'b'.repeat(64),turn:1,endSeq:99,reason:'native-present-file-readback',skillCalls:['call-1']};
  assert.equal(learningEvidence(proof).id,proof.id);
  for(const bad of [{...proof,kind:'unknown'},{...proof,reason:'model-said-ok'},{...proof,id:'forged'},{...proof,skillCalls:[null]}])assert.equal(learningEvidence(bad),null);
  const marker='SYNTHETIC-PRIVATE-NEVER-DERIVE';
  const result=learningTraceForGeneration({id:'native-trace',userText:marker,agentText:marker,reflection:marker,summary:marker,tags:[marker],toolCalls:[{name:'read',input:marker,output:marker}],errorSignatures:[marker]});
  assert.equal(result.id,'native-trace');assert.ok(!JSON.stringify(result).includes(marker));assert.deepEqual(result.toolCalls.map(x=>x.name),['write','read','present']);
});
