import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createBudget} from '../plugins/zy-research-budget/index.mjs';
import {createMuseTaskRoutes,idemKey} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import {resolveWorkDefault} from '../bridge/dsh-go-bridge/lib/companion/control-model.js';
const low={provider:'fixture-custom',model:'fixture-model',reasoningEffort:'low'};
const def={provider:low.provider,model:low.model}, high={...def,reasoningEffort:'high'};
const llm={resolveModelInfo:async()=>({reasoning:{efforts:['off','low','medium','high'].map(id=>({id}))}}),resolveCallConfig:async()=>({})};
const route=(s,grantId)=>({...s,efforts:[s.reasoningEffort??'default'],meteredGrant:true,grantId});
const hsh=s=>createHash('sha256').update(s).digest('hex');
const base={chat:{sessionId:'synthetic-chat'},requestId:'synthetic-request-a',requestHash:'stable',goal:'检查合成工作区并向我汇报',operation:'workspace'};
const signal=()=>new AbortController().signal;

async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'b30-admission-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const env={ZY_BUDGET_DIR:join(root,'ledger'),ZY_BUDGET_PROVIDER:'fixture-legacy',ZY_BUDGET_MODEL:'fixture-legacy-model',ZY_MAX_TASKS_PER_WINDOW:'2'};
 const indexFile=join(root,'index.json');let budget=createBudget({env}),defaultSelection=def,failure=null;
 await budget.update({revision:budget.snapshot().revision,action:'grant',purpose:'work',selection:low,maxCallsPerDay:5,expiresInDays:3,confirmProviderCap:true},async()=>true);
 const calls={created:[],prompt:[],select:[]},workers=new Map(),events=new Map();
 const owner={id:base.chat.sessionId,session:{id:base.chat.sessionId,header:{cwd:root}},model:{current:()=>high,select:()=>assert.fail('do not alter Chat')}};
 const services={
  llm,agentDefaultModel:{currentSelection:()=>defaultSelection},zyControlPolicy:{enabled:true},
  agents:{get:id=>id===owner.id?owner:workers.get(id)},
  agentPresets:{list:()=>[{id:'standard'},{id:'zy-analysis'}],presetForSession:s=>s.id===owner.id?'dsh-go-companion':workers.get(s.id)?.preset},
  permissionPresets:{current:s=>s.perm??'workspace-write',resolve:name=>({sandbox:name,approval:'ask'}),set:(s,name)=>{s.perm=name;}},
  workspaceRegistry:{list:()=>[]},
  sessions:{get:id=>workers.get(id)?.session,flush:async()=>true},
  sessionController:{
   async create(req){
    const id='worker-'+(calls.created.length+1);calls.created.push(id);let model=defaultSelection;
    const agent={id,preset:req.agentPreset,session:{id,header:{cwd:req.cwd??root}},ctx:{get:k=>services[k]},
     model:{current:()=>model,select:s=>{if(failure==='select')throw Error('synthetic model select fail');model=s;calls.select.push(s);}},
     followup(msg){calls.prompt.push(msg);events.get(id).push({seq:1,type:'user/message',data:msg});if(failure==='after-prompt')throw Error('synthetic lost acknowledgement');}};
    workers.set(id,agent);events.set(id,[]);
    if(failure==='create')throw Error('synthetic worker created; reply lost before submit');
    return {sessionId:id,agentPreset:req.agentPreset};
   },
   async resolveAgent(id){return {agent:workers.get(id)};},async rename(){},
   async state(){return {running:false,active:true,cursor:2,queue:[],pendingInput:[]};},
   async events({address}){return {cursor:2,records:(events.get(address.sessionId)??[]).map(event=>({event})),hasMore:false};},
  }
 };
 const reopen=()=>{services.zyResearchBudget=budget;return createMuseTaskRoutes({get:k=>services[k]},{filePath:indexFile});};
 let bridge=reopen();
 return {root,env,calls,workers,indexFile,services,get budget(){return budget;},get bridge(){return bridge;},
  restart(){budget=createBudget({env});bridge=reopen();},setDefault:s=>defaultSelection=s,setFailure:v=>failure=v,
  run:(patch={})=>bridge.standardWork({...base,...patch},budget.reserve,signal()).then(JSON.parse),
  readLedger:async()=>JSON.parse(await readFile(join(env.ZY_BUDGET_DIR,'state.json'),'utf8'))};
}
test('native default same model unique low before create; explicit mismatch/ambiguous/high-only cannot silently change',async()=>{
 assert.deepEqual(await resolveWorkDefault(llm,[route(low,'low')],def),{ok:true,selection:low,source:'owner-approved-exact-effort'});
 assert.equal((await resolveWorkDefault(llm,[route(low,'low')],high)).ok,false);
 assert.equal((await resolveWorkDefault(llm,[route(high,'high')],def)).ok,false);
 assert.equal((await resolveWorkDefault(llm,[route(low,'low'),route(high,'high')],def)).ok,false);
 assert.equal((await resolveWorkDefault(llm,[route({...low,provider:'other'},'other')],def)).ok,false);
});
test('preflight selects the exact approved low before reserve/native create, actual prompt fenced, restart replays same ID',async t=>{
 const f=await fixture(t);
 const a=await f.run();
 assert.equal(a.status,'accepted');assert.deepEqual(a.selection,low);assert.equal(a.selectionSource,'owner-approved-exact-effort');
 const rows=await f.bridge.index.list(),j=(await f.bridge.index.admissions())[0];
 assert.equal(j.stage,'accepted');assert.equal(j.workSessionId,a.workSessionId);assert.equal(rows.length,1);
 assert.equal(f.budget.admissionState(base.requestId,j.token),'native-possible');assert.equal(f.budget.closeUnsubmitted(base.requestId,j.token),false);
 assert.deepEqual(f.calls.select,[low]);assert.equal(f.calls.prompt.length,1);
 f.restart();const b=await f.run();assert.equal(b.duplicate,true);assert.equal(b.taskId,a.taskId);assert.equal(f.calls.created.length,1);assert.equal(f.calls.prompt.length,1);
});
test('explicit wrong effort and unauthorized native default leave no work, reservation, or session',async t=>{
 const f=await fixture(t);assert.equal((await f.run({dispatchSelection:high})).ok,false);
 f.setDefault(high);assert.equal((await f.run()).code,'muse/model-selection-required');
 assert.equal(f.calls.created.length,0);assert.equal((await f.bridge.index.admissions()).length,0);
 assert.equal(f.budget.snapshot().totals.tasksTotal,0);
});
for(const stage of ['create','select','bind']){
 test('actual bounded reservation recovery before prompt: '+stage,async t=>{
  const f=await fixture(t);
  if(stage==='bind')f.budget.bindSession=()=>false;else f.setFailure(stage);
  const a=await f.run();assert.equal(a.ok,false);assert.equal(a.admissionPhase,'rejected');assert.equal(f.calls.prompt.length,0);
  const j=(await f.bridge.index.admissions())[0];assert.equal(j.stage,'rejected');
  assert.equal(f.budget.admissionState(base.requestId,j.token),'closed-unsubmitted');
  assert.equal((await f.readLedger()).taskTimes.length,0);assert.equal(f.budget.snapshot().totals.tasksTotal,1);
  const created=f.calls.created.length;f.restart();const b=await f.run();assert.equal(b.admissionPhase,'rejected');assert.equal(f.calls.created.length,created);
 });
}
test('lost native prompt acknowledgement is never treated as safe refund or resend; actual exact event recovers',async t=>{
 const f=await fixture(t);f.setFailure('after-prompt');
 const a=await f.run();const j=(await f.bridge.index.admissions())[0];
 assert.equal(f.budget.admissionState(base.requestId,j.token),'native-possible');assert.equal(f.calls.prompt.length,1);
 f.restart();const b=await f.run();assert.equal(b.taskId,(await f.bridge.index.list())[0].taskId);
 assert.equal(b.duplicate,true);assert.equal(f.calls.prompt.length,1);assert.equal((await f.readLedger()).taskTimes.length,1);
 assert.equal(f.budget.closeUnsubmitted(base.requestId,j.token),false);
});
test('cold restart between journal/reserve/create/row closes only known pre-native reservation; unknown historical never guessed',async t=>{
 const f=await fixture(t);const key=idemKey(base.chat,base.requestId),token=hsh('synthetic-transaction');
 const j={key,token,mode:'standard',requestId:base.requestId,chatSessionId:base.chat.sessionId,payloadHash:hsh('synthetic'),stage:'worker-created',
  workSessionId:'empty-synthetic-session',selection:low,updatedAtMs:1,createdAtMs:1};
 await writeFile(f.indexFile,JSON.stringify({v:1,tasks:[],admissions:[j]}));
 assert.equal(f.budget.reserve(base.requestId,{purpose:'work',selection:low,admissionToken:token}),true);
 f.restart();
 const status=JSON.parse(await f.bridge.progress(base.chat.sessionId,undefined,base.requestId));
 assert.equal(status.admissions[0].admissionPhase,'rejected');
 assert.equal(f.budget.admissionState(base.requestId,token),'closed-unsubmitted');
 assert.equal((await f.readLedger()).taskTimes.length,0);
 assert.equal(f.budget.reserve('legacy-unknown-request',{purpose:'work'}),true);
 const old=JSON.parse(await f.bridge.progress(base.chat.sessionId,undefined,'legacy-unknown-request'));
 assert.equal(old.originalAdmission.nativeTaskState,'not-verified');assert.equal(old.originalAdmission.reservationState,'legacy-unverified');
 assert.equal(f.budget.closeUnsubmitted('legacy-unknown-request',token),false);
 assert.equal(f.calls.created.length,0);
});

import * as fsp from 'node:fs/promises';
import {createTaskIndex} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
test('durable index never exposes a mutated cached document after a failed pre-rename commit',async t=>{
 const root=await mkdtemp(join(tmpdir(),'b30-index-fsync-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const filePath=join(root,'index.json');let fault=false;
 const io={...fsp,rename:async(...args)=>{if(fault)throw Error('synthetic rename unavailable');return fsp.rename(...args);}};
 const idx=createTaskIndex({filePath,io});
 await idx.mutate(doc=>{doc.tasks.push({key:'original',createdAtMs:1});});
 fault=true;
 await assert.rejects(idx.mutate(doc=>{doc.tasks.push({key:'must-not-appear',createdAtMs:2});}));
 assert.deepEqual((await idx.list()).map(x=>x.key),['original']);
 assert.deepEqual(JSON.parse(await readFile(filePath,'utf8')).tasks.map(x=>x.key),['original']);
 fault=false;
 const result=await idx.mutate(doc=>{doc.tasks.push({key:'committed',createdAtMs:3});return doc.tasks.at(-1);});
 result.key='later-caller-mutation';
 assert.deepEqual((await idx.list()).map(x=>x.key),['original','committed']);
});
