// Isolate the scheduler/standing permission; the separate native test uses
// real owner turns, actual MemOS source records and real native Work tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLife} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';

const selection={provider:'fixture',model:'growth'};
const version='1234567890abcdef';
const rootOrigin=n=>({sessionId:'chat-native-'+n,messageId:'owner-msg-'+n,sourceId:'need-source-'+n,rootSourceId:'need-root-'+n});
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'zy-prep-schedule-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let clock=Date.parse('2026-12-29T01:00:00Z'),open=true,busy=false,policy=true,authorized=true;
  let calls=[],inputs=[],heldInspector=null;
  const store=createZyStore({filePath:join(dir,'state.json'),now:()=>clock});
  const opts={store,now:()=>clock,contextLoader:async()=>({available:false,items:[],evidenceIds:[]}),
    signalProbe:async()=>({chatFingerprint:'synthetic-chat',memoryFingerprint:'synthetic-owner'}),
    ideaGenerator:async input=>{inputs.push(input);return {proposals:[],budgetUsed:0,calls:0,usage:{calls:0}}},
    ideaCapabilities:[{id:'work',available:true},{id:'files',available:true}],
    chatValidator:id=>({ok:id.startsWith('chat-native-'),sessionId:id}),
    modelInspector:{inspect:async actual=>{const hold=heldInspector;if(hold){heldInspector=null;hold.started();await hold.wait;}return {selection:actual,available:!!actual,configured:!!actual,costClass:'free',automationAuthorized:authorized,costSource:'test-grant'};}},
    preparationPolicy:()=>policy,isPreparationBusy:()=>busy,preparationSourceVerifier:async origin=>({ok:open,origin,version}),
    workAdapter:{available:true,standardCapable:true,supportedCapabilities:['work','files'],unsupportedCapabilities:[],
      preflightCapabilities:()=>({ok:true}),createWork:async args=>{calls.push(args);return {taskId:'task-ready-'+calls.length,workSessionId:'native-work-'+calls.length,status:'submitted'}},
      findWorkByRequest:async({nativeRequestId})=>calls.some(c=>c.nativeRequestId===nativeRequestId)?{taskId:'task-ready-1',workSessionId:'native-work-1',status:'submitted'}:null,
    }};
  let life=createZyLife(opts);
  await life.updateSchedule({mode:'custom',timeWindow:{startHour:0,endHour:24},growthModelSelection:selection,budget:{maxModelUnitsPerDay:12},custom:{intervalMinutes:5,maxRunsPerDay:12,maxItemsPerRun:3}});
  const due=async()=>{const s=await life.getSchedule();clock=Date.parse(s.nextRunAt)+1;return life.tick({nowMs:clock})};
  const enable=()=>life.updateSchedule({proactivePreparation:{enabled:true,expectedVersion:0}});
  async function seed(n){
    const {idea}=await life.createIdea({title:'prepare synthetic artifact '+n,description:'draft an isolated file',chatSessionId:'chat-native-'+n});
    await store.mutate(d=>{
      const i=d.ideas.find(x=>x.id===idea.id);
      Object.assign(i,{source:{kind:'assistant'},generationRunId:'run-fixture-'+n,requiredCapabilities:['work','files'],
        evidenceRefs:[],targetUrls:[],score:.8,deliverable:'one real file',firstStep:'prepare and inspect',
        proactivePreparation:{origin:rootOrigin(n),state:'suggested',sourceVersion:version,policyVersion:d.schedule.proactivePreparation.version}});
      d.runs.unshift({id:i.generationRunId,kind:'ideas',trigger:'schedule',status:'done',result:'ok',growthModel:{configured:true,legacyInspector:false,selection,costClass:'free'},itemIds:[i.id],finishedAt:new Date(clock).toISOString()});
    });
    return idea.id;
  }
  function holdGrantInspection(){let start,release;const started=new Promise(r=>start=r),wait=new Promise(r=>release=r);heldInspector={started:start,wait};return {started,release};}
  return {store,life:()=>life,due,enable,seed,calls,inputs,holdGrantInspection,setOpen:x=>open=x,setBusy:x=>busy=x,setPolicy:x=>policy=x,setAuthorized:x=>authorized=x,restart:()=>life=createZyLife(opts)};
}
test('owner toggle defaults off and CAS is separate from schedule/model/approval and due slot',async t=>{
  const f=await fixture(t),old=await f.life().getSchedule();
  assert.deepEqual(old.proactivePreparation,{enabled:false,version:0});
  await f.enable();const enabled=await f.life().getSchedule();
  for(const key of ['mode','enabled','growthModelSelection','nextRunAt','approvals','ideas','goals'])assert.deepEqual(enabled[key],old[key],key);
  assert.deepEqual(enabled.proactivePreparation,{enabled:true,version:1});
  await assert.rejects(()=>f.life().updateSchedule({proactivePreparation:{enabled:false,expectedVersion:0}}));
  const off=await f.life().updateSchedule({proactivePreparation:{enabled:false,expectedVersion:1}});
  assert.deepEqual(off.proactivePreparation,{enabled:false,version:2});assert.equal(off.nextRunAt,old.nextRunAt);
});
test('one same-owner source uses same growth Work, exact scope and native stable id; replay/restart/different root today do not repeat',async t=>{
  const f=await fixture(t);await f.enable();const id=await f.seed(1);await f.seed(2);
  const out=await f.due();assert.equal(out.preparation?.ran,true,JSON.stringify(out.preparation));
  assert.equal(f.calls.length,1);let a=f.calls[0];assert.ok(a.preparation);
  assert.equal(a.preparation.owner,'owner');assert.equal(a.preparation.policyVersion,1);assert.equal(a.preparation.sourceVersion,version);
  assert.equal(a.chatSessionId,a.preparation.origin.sessionId);assert.deepEqual(a.growthSnapshot.selection,selection);
  assert.equal(a.acceptedScope,'owner-standing-proactive-preparation');assert.ok(a.requiredCapabilities.includes('files'));assert.deepEqual(a.targetUrls,[]);
  assert.equal(await f.life().preparationAuthority(a.preparation,'step'),true);
  assert.equal(await f.life().preparationAuthority({...a.preparation,owner:'other'},'step'),false);
  assert.equal(await f.life().preparationAuthority({...a.preparation,sourceVersion:'aaaaaaaaaaaaaaaa'},'step'),false);
  f.restart();await f.due();assert.equal(f.calls.length,1);
  const doc=await f.store.read();assert.equal(doc.workLinks.filter(l=>l.preparation).length,1);
  const link=doc.workLinks.find(l=>l.preparation);assert.equal(link.nativeRequestId,a.nativeRequestId);
  await f.life().updateSchedule({proactivePreparation:{enabled:false,expectedVersion:1}});
  assert.equal(await f.life().preparationAuthority(a.preparation,'step'),false);
  assert.equal(await f.life().preparationAuthority(a.preparation,'report'),false);
  await f.life().updateSchedule({proactivePreparation:{enabled:true,expectedVersion:2}});
  assert.equal(await f.life().preparationAuthority(a.preparation,'report'),false,'old authorization cannot be revived by re-enable');
});
test('closed/missing source, inactive policy, owner no longer authorizes growth, foreground busy all fail before dispatch',async t=>{
  for(const gate of ['closed','policy','budget','busy']){
    const f=await fixture(t);await f.enable();await f.seed(1);
    if(gate==='closed')f.setOpen(false);if(gate==='policy')f.setPolicy(false);if(gate==='budget')f.setAuthorized(false);if(gate==='busy')f.setBusy(true);
    await f.due();assert.equal(f.calls.length,0,gate);
    assert.equal((await f.store.read()).workLinks.filter(l=>l.preparation).length,0,gate);
  }
});
test('owner source withdrawal/STOP and origin mutation invalidate preparation; ordinary Idea and Work remain unchanged',async t=>{
  const f=await fixture(t);await f.enable();await f.seed(1);await f.due();
  const scope=f.calls[0].preparation;assert.equal(await f.life().preparationAuthority(scope,'report'),true);
  f.setOpen(false);assert.equal(await f.life().preparationAuthority(scope,'tool'),false);assert.equal(await f.life().preparationAuthority(scope,'report'),false);
  f.setOpen(true);assert.equal(await f.life().preparationAuthority({...scope,origin:{...scope.origin,messageId:'fake'}},'tool'),false);
  // Normal manual Idea→Work is still explicitly owner-driven and no prep scope.
  const {idea}=await f.life().createIdea({title:'regular owner idea',description:'manual explicit request'});
  const r=await f.life().ideaToWork(idea.id,{chatSessionId:'chat-native-9',requestId:'ordinary-owner-request'});
  assert.ok(r.work.taskId);assert.equal(f.calls.at(-1).preparation,undefined);
  await f.life().emergencyStop('owner cancelled');assert.equal(await f.life().preparationAuthority(scope,'report'),false);
});
test('ordinary Ideas background setting stays off, but existing scheduled generation receives proactiveOnly and full prior root IDs',async t=>{
  const f=await fixture(t);await f.enable();await f.seed(7);
  await f.due();assert.ok(f.inputs.length);const input=f.inputs[0];
  assert.equal(input.proactivePreparationEnabled,true);assert.equal(input.proactiveOnly,true);
  assert.ok(input.proactiveExistingRoots.includes('need-root-7'));assert.equal((await f.life().getSchedule()).ideas.enabled,false);
});

test('source revoked while async growth grant inspection is suspended cannot authorize the next step',async t=>{
  const f=await fixture(t);await f.enable();await f.seed(1);await f.due();
  const scope=f.calls[0].preparation,hold=f.holdGrantInspection();
  const checking=f.life().preparationAuthority(scope,'tool');
  await hold.started;f.setOpen(false);hold.release();
  assert.equal(await checking,false);
});
