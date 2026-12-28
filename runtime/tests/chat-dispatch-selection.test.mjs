import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMuseTaskRoutes,parseSubmitRequest,MUSE_TASKS_PATH} from '../bridge/dsh-go-bridge/lib/muse-tasks.js';
import {applyApprovedSelection,resolveDispatchSelection} from '../bridge/dsh-go-bridge/lib/companion/control-model.js';

const legacy={provider:'native',model:'legacy'};
const low={provider:'native',model:'worker',reasoningEffort:'low'};
const high={...low,reasoningEffort:'high'};
const def={provider:'native',model:'worker'};
const route=(s,id)=>({...s,efforts:[s.reasoningEffort??'default'],meteredGrant:true,grantId:id});
const originalRoutes=[{...legacy,meteredGrant:true,efforts:['off','low','high']},route(low,'g-low'),route(high,'g-high'),route(def,'g-default')];
const ownerId='owner-fixture',cwd='/owner-fixture';
const input={chat:{sessionId:ownerId},requestId:'native-dispatch-01',requestHash:'stable-payload',goal:'检查当前工作区合成数据',operation:'workspace'};
const signal=()=>new AbortController().signal;

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'zy-dispatch-selection-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const calls={create:[],prompt:[],reserve:[],select:[],bind:[],resolve:[]};
  const workers=new Map(),events=new Map();let routes=[...originalRoutes],unavailable=false,binding=true;
  const llm={async resolveModelInfo(){if(unavailable)throw Error('private synthetic secret error');return {reasoning:{efforts:[{id:'off'},{id:'low'},{id:'high'}]}};},
    async resolveCallConfig(s){calls.resolve.push(s);if(unavailable)throw Error('synthetic secret');return {synthetic:true};}};
  const owner={id:ownerId,session:{id:ownerId,header:{cwd}},model:{current:()=>legacy,select:()=>assert.fail('must not change Chat model')}};
  const reserve=async(id,opts)=>{calls.reserve.push({id,opts});return true;};
  const services={
    llm,zyControlPolicy:{enabled:true},agents:{get:id=>id===ownerId?owner:workers.get(id)},
    agentPresets:{presetForSession:s=>s.id===ownerId?'dsh-go-companion':workers.get(s.id)?.preset},
    permissionPresets:{current:()=> 'workspace-write',resolve:name=>({sandbox:name,approval:'ask'}),set:()=>{}},
    zyResearchBudget:{routes:async(_id,ctx)=>{assert.equal(ctx.purpose,'work');return routes;},
      bindSession:async data=>{calls.bind.push(data);return binding;}},
    workspaceRegistry:{list:()=>[]},sessions:{get:id=>workers.get(id)?.session},
    sessionController:{
      async create(req){calls.create.push(req);const id='worker-'+calls.create.length;let selection=legacy;
        const agent={id,preset:req.agentPreset,session:{id,header:{cwd:req.cwd??cwd}},ctx:{get:key=>key==='llm'?llm:undefined},
          model:{current:()=>selection,select:s=>{selection=s;calls.select.push({id,s});}},followup(msg){calls.prompt.push(msg);events.get(id).push({seq:1,type:'user/message',data:msg});}};
        workers.set(id,agent);events.set(id,[]);return {sessionId:id,agentPreset:req.agentPreset};},
      async resolveAgent(id){return {agent:workers.get(id)};},async rename(){},
      async prompt(req){calls.prompt.push(req);events.get(req.sessionId).push({seq:1,type:'user/message',data:{source:{kind:'user',rpcId:req.requestId},content:req.content}});return {accepted:true};},
      async state(){return {running:false,active:true,cursor:1,queue:[],pendingInput:[]};},
      async events({address}){return {cursor:1,records:(events.get(address.sessionId)??[]).map(event=>({event})),hasMore:false};}
    }
  };
  const open=()=>createMuseTaskRoutes({get:n=>services[n]},{filePath:join(root,'index.json'),readBody:async req=>Buffer.from(JSON.stringify(req.body)),send:(res,status,body)=>Object.assign(res,{status,body})});
  let bridge=open();
  return {calls,services,workers,owner,get bridge(){return bridge;},setRoutes:r=>{routes=r;},setUnavailable:v=>{unavailable=v;},setBinding:v=>{binding=v;},
    restart:()=>{bridge=open();},standard:(patch={})=>bridge.standardWork({...input,...patch},reserve,signal()).then(JSON.parse),
    research:(patch={})=>bridge.research({...input,...patch},reserve).then(JSON.parse),
    async http(body){const res={};await bridge.handle({method:'POST',headers:{'content-type':'application/json'},body},res,MUSE_TASKS_PATH,new URL('http://fixture'+MUSE_TASKS_PATH));return res;}};
}

test('one exact high grant despite lower first same model; creates only native Work and preserves host/Chat',async t=>{
  const h=await setup(t);
  const a=await h.standard({dispatchSelection:high});
  assert.equal(a.status,'accepted');
  assert.deepEqual(h.calls.reserve,[{id:input.requestId,opts:{purpose:'work',selection:high}}]);
  assert.equal(h.calls.create[0].agentPreset,'standard');assert.deepEqual(h.calls.select,[{id:a.workSessionId,s:high}]);
  assert.deepEqual(h.owner.model.current(),legacy);
  const row=await h.bridge.index.byId(a.taskId);
  assert.deepEqual(row.dispatchSelection,high);assert.deepEqual(row.selection,high);assert.equal(row.budgetGrant.id,'g-high');
  assert.deepEqual(h.calls.bind[0].selection,high);assert.equal(h.calls.prompt.length,1);
  h.setRoutes([]);h.restart();
  const b=await h.standard({dispatchSelection:high});
  assert.equal(b.duplicate,true);assert.equal(b.taskId,a.taskId);
  const conflict=await h.standard({dispatchSelection:low});
  assert.equal(conflict.code,'muse/request-conflict');
  assert.equal((await h.standard({})).code,'muse/request-conflict');
  assert.equal(h.calls.create.length,1);assert.equal(h.calls.reserve.length,1);assert.equal(h.calls.prompt.length,1);
  h.services.zyControlPolicy.enabled=false;const http=await h.http(input);assert.equal(http.status,409);assert.equal(h.calls.prompt.length,1);
});
test('exact default stays native default for both explicit grant and old legacy route',async t=>{
  const h=await setup(t);
  const a=await h.standard({dispatchSelection:def});
  assert.equal(a.status,'accepted');assert.deepEqual(h.calls.select[0].s,def);
  assert.equal((await h.bridge.index.byId(a.taskId)).budgetGrant.id,'g-default');
  const b=await h.standard({requestId:'native-dispatch-02',dispatchSelection:legacy});
  assert.equal(b.status,'accepted');assert.deepEqual(h.calls.select[1].s,legacy);assert.deepEqual(h.calls.reserve[1].opts.selection,legacy);
});
test('forbidden effort, default missing, unavailable resolver, external fields never reserve or create',async t=>{
  const h=await setup(t);
  h.setRoutes([route(low,'g-low')]);
  for(const selection of [high,def,{...low,reasoningEffort:'default'},{...low,credential:'synthetic'}]){
    const r=await h.standard({dispatchSelection:selection});assert.equal(r.ok,false);assert.match(r.code,/model-/);
  }
  h.setRoutes([route({...low,reasoningEffort:'unsupported'},'g-wrong')]);
  assert.equal((await h.standard({dispatchSelection:{...low,reasoningEffort:'unsupported'}})).code,'muse/model-not-authorized');
  h.setRoutes([route(low,'g-low')]);h.setUnavailable(true);
  const r=await h.standard({dispatchSelection:low});assert.equal(r.code,'muse/model-not-authorized');assert.doesNotMatch(JSON.stringify(r),/secret/);
  assert.equal((await h.standard({dispatchSelection:low,taskModel:{snapshot:{}}})).code,'muse/model-selection-conflict');
  assert.equal(parseSubmitRequest({...input,dispatchSelection:low}).ok,false);
  h.services.zyControlPolicy.enabled=false;assert.equal((await h.http({...input,dispatchSelection:low})).status,400);
  assert.deepEqual([h.calls.create.length,h.calls.reserve.length,h.calls.prompt.length],[0,0,0]);
});
test('research explicit selection has native read-only agent, exact reserve, durable replay and conflict after revoke',async t=>{
  const h=await setup(t);
  const a=await h.research({dispatchSelection:high});
  assert.equal(a.status,'accepted');assert.equal(h.calls.create[0].agentPreset,'zy-analysis');
  assert.deepEqual(h.calls.select[0].s,high);
  assert.deepEqual(h.calls.reserve[0].opts,{purpose:'work',selection:high});
  const row=await h.bridge.index.byId(a.taskId);assert.equal(row.budgetGrant.id,'g-high');assert.deepEqual(row.selection,high);
  h.setRoutes([]);h.restart();
  const b=await h.research({dispatchSelection:high});assert.equal(b.duplicate,true);assert.equal(b.taskId,a.taskId);
  assert.equal((await h.research({dispatchSelection:low})).code,'muse/request-conflict');
  assert.equal((await h.standard({dispatchSelection:high})).code,'muse/request-conflict');
  assert.equal(h.calls.prompt.length,1);assert.equal(h.calls.reserve.length,1);
});
test('generic approved selector matches all same-model grants but exact selector never auto-picks another effort',async()=>{
  const llm={resolveModelInfo:async()=>({reasoning:{efforts:[{id:'low'},{id:'high'}]}}),resolveCallConfig:async()=>({})};
  let selected;const agent={ctx:{get:()=>llm},model:{select:v=>{selected=v;},current:()=>selected}};
  assert.deepEqual(await applyApprovedSelection(agent,[route(low,'g-low'),route(high,'g-high')],high),high);
  await assert.rejects(resolveDispatchSelection(llm,[route(low,'g-low')],def));
  assert.deepEqual(await applyApprovedSelection(agent,[route(low,'g-low'),route(def,'g-default')],def,{exact:true}),def);
});

import {alternativeSelections} from '../bridge/dsh-go-bridge/lib/companion/control-recovery.js';
test('recovery shared grants preserve each exact effort and do not mint default from a different tier',()=>{
  const parent={selection:legacy};
  const a=[route(low,'low-original'),route(high,'high-original'),route(def,'default-original')];
  const b=[route(high,'high-current'),route(low,'low-current')];
  assert.deepEqual(alternativeSelections(parent,a,b),[{provider:low.provider,model:low.model,efforts:['high','low'],free:false}]);
  assert.deepEqual(alternativeSelections(parent,[route(low,'low-original')],[route(def,'default-current')]),[]);
  assert.deepEqual(alternativeSelections(parent,[{provider:low.provider,model:low.model,efforts:['high'],meteredGrant:true}],[route(def,'default-current')]),[{provider:low.provider,model:low.model,efforts:['default'],free:false}]);
});
