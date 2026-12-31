import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildMemory } from '../lib/sections.js';
import { runAction } from '../lib/actions.js';
import { createIdempotencyStore } from '../lib/idempotency.js';
import { readMemoryLearning } from '../lib/memory-learning.js';

const PACKAGE='@memtensor/memos-local-plugin';
const PRIVATE='SYNTHETIC_SECRET_MUST_NOT_LEAK';
function setup(t,opts={}){
  const home=mkdtempSync(join(tmpdir(),'zy-learning-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  let hostLlm=opts.hostLlm??false;
  let cfg={llm:{provider:'openai_compatible',endpoint:'https://approved.example.org/v1',model:'memory-flash',
    apiKey:'__memos_secret__',fallbackToHost:false,headers:{'X-Private':PRIVATE}},algorithm:{lightweightMemory:{enabled:true}},
    l3Llm:{provider:'',model:'',endpoint:'',apiKey:''},skillEvolver:{provider:'',model:'',endpoint:'',apiKey:''},...opts.config};
  let patchCalls=0, restartCalls=0, broken=false;const requests=[];
  const namespace={agentKind:'deepseek-harness',profileId:'lab'};
  const row={entryId:'memos-local-memory',package:PACKAGE,bundle:PACKAGE,state:'active',configurable:true,source:'installed-bundle'};
  const bridge={async get(p){
    if(p==='/v1/plugin-config')return {status:200,data:{entries:[row]}};
    if(p==='/v1/plugin-config/memos-local-memory')return {status:200,data:{entryId:row.entryId,bundle:PACKAGE,source:row.source,writable:true,value:{profileId:opts.otherProfile?'foreign':'lab',hostLlmEnabled:hostLlm,home:'/private/internal/path'}}};
    return {status:404,data:null};
  }};
  const memos={async get(p){
    if(p==='/api/v1/health')return {ok:true,status:200,data:{namespace,version:'2.0.16-beta.1',uptimeMs:200,paths:{config:'/secret/local/config'}}};
    if(p==='/api/v1/config')return opts.auth?{ok:false,status:401}:{ok:true,status:200,data:structuredClone(cfg)};
    if(p==='/api/v1/overview')return {ok:true,status:200,data:{traces:1}};
    return {ok:false,status:404};
  },async patch(p,body){assert.equal(p,'/api/v1/config');patchCalls++;requests.push(structuredClone(body));
    if(opts.reject)return {ok:false,status:400,error:PRIVATE};
    cfg={...cfg,...body,llm:{...cfg.llm,...body.llm},algorithm:{...cfg.algorithm,...body.algorithm}};
    if(broken)throw Error('response interrupted; raw='+PRIVATE);
    return {ok:true,status:200,data:structuredClone(cfg)};
  },async post(){restartCalls++;throw Error('must not auto restart');}};
  const file=join(home,'zy-host-admin','idempotency.json');const inflight=new Map();
  const context=()=>({req:{headers:{}},ownerId:'owner',dshHome:home,webCtx:{get:()=>null},config:{memosUrl:'http://127.0.0.1:18816'},bridge,memos,idempotency:createIdempotencyStore({file}),inflight});
  return {context,setHostFlag:x=>{hostLlm=x;},config:()=>cfg,patchCalls:()=>patchCalls,restartCalls:()=>restartCalls,requests,breakResponse:()=>{broken=true;},ledger:()=>existsSync(file)?readFileSync(file,'utf8'):'',audit:()=>existsSync(join(home,'zy-host-admin','audit.jsonl'))?readFileSync(join(home,'zy-host-admin','audit.jsonl'),'utf8'):''};
}
const req=(id,version,extra={})=>({action:'memory.learning.update',requestId:id,expectedVersion:version,mode:'full',confirm:true,quotaConfirmed:true,...extra});

test('safe memory overview exposes saved learning state, actual bridge flag and explicit unverified quota, never native private config',async t=>{
  const f=setup(t);const got=await buildMemory(f.context(),new URL('http://local/zy-admin/api/memory'));
  const v=got.data.learning;assert.equal(v.available,true);assert.equal(v.mode,'lightweight');assert.equal(v.hostLlmEnabled,false);
  assert.equal(v.learningLayers.skills,'disabled-in-saved-lightweight-mode');assert.equal(v.learningLayers.evidence,'saved-settings-not-execution');
  assert.equal(v.credential,'configured-or-referenced');assert.equal(v.independentConfigured,true);assert.equal(v.hardQuota,'not-verified-by-host');
  assert.equal(v.runtimeApplied,'not-proven-by-config-or-health');assert.equal(v.endpointOrigin,'https://approved.example.org');
  for(const privateValue of [PRIVATE,'__memos_secret__','/secret/local/config','/private/internal/path','/v1'])assert.ok(!JSON.stringify(v).includes(privateValue));
});

test('owner confirmed independent learning mode/model writes only narrow native config; no restart; exact readback and idempotency',async t=>{
  const f=setup(t);const version=(await readMemoryLearning(f.context())).public.version;
  const body=req('memos-config-test-01',version,{model:'memory-flash-v2'});
  const first=await runAction(f.context(),body);assert.equal(first.status,200);assert.equal(first.body.readback.verified,true);assert.equal(first.body.readback.restartRequired,true);
  assert.deepEqual(f.requests,[{algorithm:{lightweightMemory:{enabled:false}},llm:{model:'memory-flash-v2'}}]);
  assert.equal((await readMemoryLearning(f.context())).public.learningLayers.worldModel,'configured-awaiting-eligible-experience');
  assert.equal(f.config().llm.endpoint,'https://approved.example.org/v1');assert.equal(f.restartCalls(),0);
  assert.ok(!JSON.stringify(first).includes(PRIVATE));assert.ok(!f.ledger().includes(PRIVATE));assert.ok(!f.audit().includes(PRIVATE));
  const repeated=await runAction(f.context(),body);assert.equal(repeated.status,200);assert.equal(repeated.body.idempotent,true);assert.equal(f.patchCalls(),1);
  assert.equal((await runAction(f.context(),req('memos-config-test-02',version))).status,409);assert.equal(f.patchCalls(),1);
});

test('full mode and model changes require hard-quota confirmation and actual matched independent owner plugin configuration',async t=>{
  for(const opts of [{hostLlm:true},{otherProfile:true},{auth:true},{config:{llm:{provider:'host',model:'',endpoint:'',apiKey:'',fallbackToHost:true}}},{config:{llm:{provider:'openai_compatible',model:'m',endpoint:'https://example.org/v1',apiKey:'',fallbackToHost:false}}},{config:{skillEvolver:{provider:'openai_compatible',model:'different'}}}]){
    const f=setup(t,opts);const view=await readMemoryLearning(f.context());const version=view.ok?view.public.version:'0'.repeat(64);
    const out=await runAction(f.context(),req('memos-full-blocked-01',version));assert.notEqual(out.status,200,JSON.stringify(opts));assert.equal(f.patchCalls(),0);
  }
  const f=setup(t);const version=(await readMemoryLearning(f.context())).public.version;
  assert.equal((await runAction(f.context(),req('memos-full-quota-001',version,{quotaConfirmed:false}))).status,400);assert.equal(f.patchCalls(),0);
});

test('owner can save lightweight mode without fee confirmation and without changing provider, model or credentials',async t=>{
  const f=setup(t,{hostLlm:true,config:{algorithm:{lightweightMemory:{enabled:false}}}});const v=(await readMemoryLearning(f.context())).public.version;
  const r=await runAction(f.context(),req('memos-pause-0001',v,{mode:'lightweight',quotaConfirmed:false}));assert.equal(r.status,200);assert.equal(r.body.readback.restartRequired,true);
  assert.deepEqual(f.requests,[{algorithm:{lightweightMemory:{enabled:true}}}]);assert.equal(f.restartCalls(),0);
});

test('first independent route setup may save non-secret HTTPS params in lightweight mode only when old key/header absent and bridge off',async t=>{
  const f=setup(t,{config:{llm:{provider:'host',model:'',endpoint:'',apiKey:'',fallbackToHost:true,headers:{}}}});const v=(await readMemoryLearning(f.context())).public.version;
  const r=await runAction(f.context(),req('memos-prepare-001',v,{mode:'lightweight',newEndpoint:'https://api.example.org/v1',model:'independent-flash'}));assert.equal(r.status,200);
  assert.deepEqual(f.requests,[{algorithm:{lightweightMemory:{enabled:true}},llm:{provider:'openai_compatible',endpoint:'https://api.example.org/v1',model:'independent-flash',fallbackToHost:false}}]);
  assert.equal(r.body.readback.value.independentConfigured,false,'no credential may be confused with an active ready route');
  assert.equal(f.restartCalls(),0);
  const blocked=setup(t);const vb=(await readMemoryLearning(blocked.context())).public.version;
  assert.equal((await runAction(blocked.context(),req('memos-prepare-002',vb,{mode:'lightweight',newEndpoint:'https://new.example.org/v1',model:'x'}))).status,400);
  assert.equal(blocked.patchCalls(),0,'never forward old key to different endpoint');
});

test('reject arbitrary auth, headers, credentials, private or URL secret fields before durable action and hide native errors',async t=>{
  const f=setup(t);const v=(await readMemoryLearning(f.context())).public.version;
  const bad=[{apiKey:PRIVATE},{headers:{Authorization:PRIVATE}},{endpoint:'https://wrong.example.org'},{model:'sk-'+PRIVATE},{newEndpoint:'https://example.org/?token='+PRIVATE,mode:'lightweight',model:'m'},{newEndpoint:'https://localhost/v1',mode:'lightweight',model:'m'},{newEndpoint:'https://example.org/v1',mode:'full',model:'m'}];
  for(const [i,b] of bad.entries()){const r=await runAction(f.context(),req('memos-malicious-'+i,v,b));assert.equal(r.status,400);assert.ok(!JSON.stringify(r).includes(PRIVATE));}
  assert.equal(f.patchCalls(),0);assert.equal(f.ledger(),'');
  const rejected=setup(t,{reject:true});const vv=(await readMemoryLearning(rejected.context())).public.version;
  const r=await runAction(rejected.context(),req('memos-native-err-01',vv));assert.equal(r.status,400);assert.ok(!JSON.stringify(r).includes(PRIVATE));
});

test('simultaneous different request IDs share one lock and stale before-write checks prevent double mutation',async t=>{
  const f=setup(t);const v=(await readMemoryLearning(f.context())).public.version;const ctx=f.context();
  const rs=await Promise.all([runAction(ctx,req('memos-concurrent-01',v,{model:'model-a'})),runAction(ctx,req('memos-concurrent-02',v,{model:'model-b'}))]);
  assert.deepEqual(rs.map(r=>r.status).sort(),[200,409]);assert.equal(f.patchCalls(),1);
});

test('uncertain native response reconciles identical real target without repeating patch',async t=>{
  const f=setup(t);const v=(await readMemoryLearning(f.context())).public.version;f.breakResponse();const body=req('memos-reconcile-001',v);
  const first=await runAction(f.context(),body);assert.equal(first.status,502);assert.equal(f.patchCalls(),1);assert.ok(!JSON.stringify(first).includes(PRIVATE));
  const replay=await runAction(f.context(),body);assert.equal(replay.status,200);assert.equal(replay.body.idempotent,true);assert.equal(f.patchCalls(),1);
});

test('native opt-in evolution quota CAS and explicit stop preserve base mode and independent route',async t=>{
  const evolution={enabled:false,maxCallsPerDay:24,maxTokensPerDay:300000};
  const f=setup(t,{config:{algorithm:{lightweightMemory:{enabled:false},zyLearning:evolution}}});
  let before=await readMemoryLearning(f.context());
  assert.deepEqual(before.public.evolution,evolution);
  const enabled={enabled:true,maxCallsPerDay:8,maxTokensPerDay:80000};
  const denied=await runAction(f.context(),req('evolution-deny-001',before.public.version,{evolution:enabled,quotaConfirmed:false}));
  assert.equal(denied.status,400);assert.equal(f.patchCalls(),0);
  const set=await runAction(f.context(),req('evolution-grant-001',before.public.version,{evolution:enabled}));
  assert.equal(set.status,200);assert.deepEqual(set.body.readback.value.evolution,enabled);
  before=await readMemoryLearning(f.context());
  const stop=await runAction(f.context(),req('evolution-stop-001',before.public.version,{evolution:{...enabled,enabled:false},quotaConfirmed:false}));
  assert.equal(stop.status,200);assert.equal(stop.body.readback.value.mode,'full');
  assert.equal(stop.body.readback.value.evolution.enabled,false);
  assert.equal(stop.body.readback.value.model,'memory-flash');
  assert.equal(f.restartCalls(),0);
});
