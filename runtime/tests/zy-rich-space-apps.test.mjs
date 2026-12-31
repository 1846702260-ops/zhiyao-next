import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/spaces.js';
import {createRichSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/rich-space-apps.js';
import {apps,travelV2,malwareSource} from './zy-rich-spaces-native/apps.mjs';

const owner={actor:'owner'},chat={actor:'chat',valid:()=>true};
const code=x=>e=>e.code==='zy/space-'+x;
const clone=x=>structuredClone(x);
let sequence=0;
const req=(action,fields)=>({action,requestId:'rich-test-'+(++sequence),...fields});
const change=(action,r,fields={})=>req(action,{spaceId:r.space.id,expectedRevision:r.space.revision,expectedAppRevision:r.app?.appRevision??0,...fields});
const op=(collectionId,recordId,values)=>({op:'update',collectionId,recordId,values});
async function fixture(t){
  const home=await mkdtemp(join(tmpdir(),'zy-rich-spaces-unit-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  let timestamp=Date.parse('2026-12-30T00:00:00Z');
  const now=()=>timestamp,store=createZyStore({home,owner:'owner',now});
  const scheduleId='schedule-11111111-1111-4111-8111-111111111111',promptHash='a'.repeat(64),chatSessionId='session-owner-chat';
  let boundSpace;
  const spaces=createSpaceService({store,now,validateSchedule:(s,id)=>s===scheduleId&&id===boundSpace?{scheduleId,chatSessionId,promptHash,status:'active'}:null});
  const make=(owner='owner',root=home)=>createRichSpaceService({store:createZyStore({home:root,owner,now}),now});
  return {home,store,spaces,rich:make(),make,now,scheduleId,promptHash,chatSessionId,bind:r=>boundSpace=r.space.id,advance:ms=>timestamp+=ms};
}

test('arbitrary independent HTML/CSS/JS and flexible records persisted without Host executing source; native V1 list only summary',async t=>{
 const {rich,spaces,make,store}=await fixture(t);
 const a=await rich.execute(req('create',apps.travel),chat);
 const b=await rich.execute(req('create',apps.dev),chat);
 const c=await rich.execute(req('create',apps.life),chat);
 for(const [r,k] of [[a,'travel'],[b,'dev'],[c,'life']]){
   assert.equal(r.app.source,apps[k].source);
   assert.equal(r.app.sourceHash,createHash('sha256').update(apps[k].source).digest('hex'));
   assert.equal(r.app.appRevision,1);assert.equal(r.app.schemaRevision,1);assert.equal(r.app.dataRevision,1);
   assert.equal(r.app.permissions.runScripts,true);assert.equal(r.app.permissions.interactiveWrite,false);
   assert.equal(r.app.status,'published');assert.equal(r.app.runtimeStatus,null);
   assert.deepEqual(await make().get(r.space.id),{space:r.space,app:r.app});
 }
 const {spaces:rows}=await spaces.list();
 assert.equal(rows.length,3);assert.ok(rows.every(s=>s.app.appRevision===1&&!('source'in s.app)&&!('records'in s.app)));
 const hostile=await rich.execute(req('create',{...apps.life,title:'Synthetic hostile source',source:malwareSource}),chat);
 assert.equal(hostile.app.source,malwareSource);assert.equal(hostile.app.runtimeStatus,null);
 assert.equal((await store.load()).richSpaceApps[hostile.space.id].source,malwareSource);
 await assert.rejects(()=>make('unrelated').get(a.space.id),code('not-found'));
});

test('atomic create, publish on V1, repeated request returns same real app, stale revisions never overwrite',async t=>{
 const {rich,spaces,make,store}=await fixture(t);
 const request=req('create',apps.travel),a=await rich.execute(request,chat),disk=await store.load();
 const replay=await make().execute(request,chat);
 assert.equal(replay.deduplicated,true);assert.equal(replay.space.id,a.space.id);assert.deepEqual(await store.load(),disk);
 await assert.rejects(()=>rich.execute({...request,title:'changed'},chat),code('request-conflict'));
 await assert.rejects(()=>rich.execute(req('create',{...apps.travel,schema:{collections:[{id:'bad',label:'bad',fields:[]}]},initialRecords:apps.travel.initialRecords}),chat),code('invalid'));
 assert.equal((await spaces.list()).spaces.length,1);
 const old=(await spaces.execute(req('create',{title:'Legacy typed space'}),owner)).space;
 assert.equal((await rich.get(old.id)).app,null);
 const attached=await rich.execute(req('publish',{spaceId:old.id,expectedRevision:old.revision,expectedAppRevision:0,source:apps.life.source,schema:apps.life.schema,initialRecords:apps.life.initialRecords}),chat);
 assert.equal(attached.space.id,old.id);
 assert.equal(attached.app.appRevision,1);
 const first=await rich.execute(change('mutate',attached,{operations:[op('water','water-a',{cups:4})]}),chat);
 await assert.rejects(()=>rich.execute(change('mutate',attached,{operations:[op('water','water-a',{cups:5})]}),owner),code('stale'));
 assert.equal((await rich.get(old.id)).app.records.water[0].values.cups,4);
 const oldCode=change('mutate',first,{operations:[op('water','water-a',{cups:6})]});oldCode.expectedAppRevision=0;
 await assert.rejects(()=>rich.execute(oldCode,owner),code('stale'));
});

test('owner script permission explicit and revocable; independent owner/Chat edit and batch CAS/idempotence',async t=>{
 const {rich,make,spaces}=await fixture(t);
 const a=await rich.execute(req('create',apps.travel),chat);
 const interactive=change('mutate',a,{interactive:true,operations:[op('stops','stop-a',{visited:true})]});
 await assert.rejects(()=>rich.execute(interactive,owner),code('forbidden'));
 const b=await rich.execute(change('configure',a,{permissions:{interactiveWrite:true}}),owner);
 const write=change('mutate',b,{interactive:true,operations:[op('stops','stop-a',{visited:true}),{op:'insert',collectionId:'costs',values:{name:'Coffee',amount:15,category:'Food'}}]});
 const c=await rich.execute(write,owner);
 assert.equal(c.app.appRevision,b.app.appRevision);assert.equal(c.app.dataRevision,b.app.dataRevision+1);
 assert.equal(c.app.records.stops[0].values.visited,true);assert.equal(c.app.records.costs.length,3);
 assert.equal((await make().execute(write,owner)).deduplicated,true);
 assert.equal((await make().get(c.space.id)).app.records.costs.length,3);
 const d=await rich.execute(change('configure',c,{permissions:{interactiveWrite:false}}),owner);
 await assert.rejects(()=>rich.execute(write,owner),code('forbidden'));
 await assert.rejects(()=>rich.execute(change('mutate',d,{interactive:true,operations:[op('stops','stop-a',{visited:false})]}),owner),code('forbidden'));
 const e=await rich.execute(change('mutate',d,{operations:[op('stops','stop-a',{visited:false})]}),chat);
 assert.equal(e.app.records.stops[0].values.visited,false);
 const f=await rich.execute(change('configure',e,{permissions:{runScripts:false,interactiveWrite:true}}),owner);
 assert.deepEqual(f.app.permissions,{runScripts:false,interactiveWrite:false,workPublish:false});
 await assert.rejects(()=>rich.execute(change('configure',f,{permissions:{runScripts:true}}),chat),code('forbidden'));
 const beforeArchive=(await rich.execute(change('configure',f,{permissions:{runScripts:true,interactiveWrite:true}}),owner));
 const archived=(await spaces.execute(req('archive',{spaceId:f.space.id,expectedRevision:beforeArchive.space.revision}),owner)).space;
 const archivedApp=await rich.get(archived.id);assert.equal(archivedApp.app.permissions.interactiveWrite,false);
 await assert.rejects(()=>rich.execute(change('mutate',archivedApp,{operations:[op('stops','stop-a',{visited:true})]}),owner),code('archived'));
});

test('free layout changes, additive schema, copy migration and code rollback retain existing and newer records',async t=>{
 const {rich,make}=await fixture(t);
 const a=await rich.execute(req('create',apps.travel),chat);
 const input=travelV2(),b=await rich.execute(change('publish',a,input),chat);
 assert.equal(b.space.id,a.space.id);assert.equal(b.app.appRevision,2);assert.equal(b.app.schemaRevision,2);
 assert.equal(b.app.records.stops[0].id,'stop-a');assert.equal(b.app.records.stops[0].values.name,'Pine park');assert.equal(b.app.records.stops[0].values.note,'');
 const c=await rich.execute(change('mutate',b,{operations:[op('stops','stop-a',{visited:true,note:'remembered'}),{op:'insert',collectionId:'souvenirs',recordId:'gift',values:{name:'Postcard',price:8}}]}),owner);
 const next=clone(c.app.schema);next.collections[0].fields.push({id:'dayText',label:'Day label',type:'string',required:true});
 const d=await rich.execute(change('publish',c,{source:c.app.source+'<!-- new renderer -->',schema:next,migrations:[{op:'copyField',collectionId:'stops',from:'day',to:'dayText',convert:'string'}]}),chat);
 assert.equal(d.app.records.stops[0].values.dayText,'1');assert.equal(d.app.records.stops[0].values.day,1);
 const invalid=clone(d.app.schema);invalid.collections[0].fields.find(f=>f.id==='day').type='string';
 await assert.rejects(()=>rich.execute(change('publish',d,{source:apps.dev.source,schema:invalid}),chat),code('invalid'));
 assert.deepEqual((await make().get(d.space.id)).app,d.app);
 const rollback=await rich.execute(change('rollback',d,{versionRevision:1}),owner);
 assert.ok(rollback.app.appRevision>d.app.appRevision);assert.equal(rollback.app.source,a.app.source);
 assert.equal(rollback.app.records.stops[0].values.visited,true);
 assert.ok(!('note'in rollback.app.records.stops[0].values));assert.ok(!('souvenirs'in rollback.app.records));
 const restored=await rich.execute(change('publish',rollback,{source:d.app.source,schema:d.app.schema}),chat);
 assert.equal(restored.app.records.stops[0].values.note,'remembered');assert.equal(restored.app.records.souvenirs[0].values.name,'Postcard');
 assert.equal(restored.app.records.stops[0].values.dayText,'1');
 assert.equal((await make().get(a.space.id)).app.appRevision,restored.app.appRevision);
});

test('pure presentation release changes code version, not data; runtime report is not execution authority',async t=>{
 const {rich}=await fixture(t);
 const a=await rich.execute(req('create',apps.dev),owner);
 const b=await rich.execute(change('publish',a,{source:a.app.source+'<!-- layout changed -->',schema:a.app.schema}),chat);
 assert.equal(b.app.appRevision,2);assert.equal(b.app.dataRevision,a.app.dataRevision);assert.equal(b.app.schemaRevision,a.app.schemaRevision);
 const reported=await rich.execute(change('runtime-state',b,{runtimeStatus:'failed',sourceHash:b.app.sourceHash}),owner);
 assert.equal(reported.app.runtimeStatus.state,'failed');assert.equal(reported.app.runtimeStatus.source,'owner-client-report');
 assert.equal(reported.space.revision,b.space.revision);assert.equal(reported.app.dataRevision,b.app.dataRevision);
 await assert.rejects(()=>rich.execute(change('runtime-state',reported,{runtimeStatus:'ready',sourceHash:a.app.sourceHash}),owner),code('forbidden'));
 const c=await rich.execute(change('publish',b,{source:a.app.source,schema:b.app.schema}),chat);
 assert.equal(c.app.runtimeStatus,null);assert.equal(c.app.sourceHash,a.app.sourceHash);
});

test('strict typed app data, hostile source cannot alter native owner/path/permission and invalid batch is atomic',async t=>{
 const {rich,store}=await fixture(t);
 const a=await rich.execute(req('create',apps.life),chat);
 const before=await store.load();
 const badMutations=[
  [{op:'insert',collectionId:'foreign',values:{name:'leak'}}],
  [op('water','water-a',{cups:4}),op('water','missing',{cups:2})],
  [op('water','water-a',{cups:'7'})],
  [op('journal','entry-a',{details:JSON.parse('{"__proto__":{"x":1}}')})],
  [op('journal','entry-a',{date:'2026-02-30'})],
  [op('journal','entry-a',{details:{x:'z'.repeat(8193)}})],
  [{op:'update',collectionId:'water',recordId:'water-a',values:{cups:4},url:'http://example.invalid'}]
 ];
 for(const operations of badMutations){
   await assert.rejects(()=>rich.execute(change('mutate',a,{operations}),chat));assert.deepEqual(await store.load(),before);
 }
 await assert.rejects(()=>rich.execute({...change('mutate',a,{operations:[op('water','water-a',{cups:8})]}),owner:'foreign'},owner),code('invalid'));
 await assert.rejects(()=>rich.execute(change('publish',a,{source:'x'.repeat(131073),schema:a.app.schema}),chat),code('invalid'));
 const d=await rich.execute(change('mutate',a,{operations:[{op:'delete',collectionId:'journal',recordId:'entry-a'}]}),owner);
 assert.equal(d.app.records.journal.length,0);assert.deepEqual(d.app.deletedIds.journal,['entry-a']);
 const r=await rich.execute(change('mutate',d,{operations:[{op:'restore',collectionId:'journal',recordId:'entry-a'}]}),owner);
 assert.deepEqual(r.app.records.journal,a.app.records.journal);
});

test('same native Work grant and scheduled occurrence cannot cross space or publish code, rich data update actual once',async t=>{
 const {rich,spaces,bind,scheduleId,promptHash,chatSessionId,store}=await fixture(t);
 const a=await rich.execute(req('create',apps.life),chat);
 const b0=(await spaces.execute(req('configure',{spaceId:a.space.id,expectedRevision:a.space.revision,permissions:{workEdit:true}}),owner)).space;
 const ids={taskId:'task-rich',workSessionId:'session-work',chatSessionId,promptRequestId:'prompt-rich'};
 const linked=await spaces.linkWork(req('link-work',{spaceId:b0.id,expectedRevision:b0.revision,...ids}),chat).catch(async error=>{
   // linkWork has its own strict internal input, no public action field.
   assert.equal(error.code,'zy/space-invalid');return spaces.linkWork({requestId:'rich-grant-1',spaceId:b0.id,expectedRevision:b0.revision,...ids},chat);
 });
 const b=await rich.get(linked.space.id),grant=await spaces.resolveWorkGrant(ids),scope={actor:'work',valid:()=>true,...grant};
 await assert.rejects(()=>rich.execute(change('publish',b,{source:b.app.source+'x',schema:b.app.schema}),scope),code('forbidden'));
 await assert.rejects(()=>rich.execute(change('mutate',b,{operations:[{op:'delete',collectionId:'journal',recordId:'entry-a'}]}),scope),code('forbidden'));
 const wRequest=change('mutate',b,{operations:[op('water','water-a',{cups:5})]});
 const w=await rich.execute(wRequest,scope);assert.equal(w.app.records.water[0].values.cups,5);
 assert.equal((await rich.execute(wRequest,scope)).deduplicated,true);
 assert.equal((await spaces.resolveWorkGrant(ids)).consumed,true);
 const second=await rich.execute(req('create',apps.dev),owner);
 await assert.rejects(()=>rich.execute(change('mutate',second,{operations:[op('tickets','task-a',{status:'done'})]}),scope),code('forbidden'));
 bind(w);
 const c0=(await spaces.execute(req('configure',{spaceId:w.space.id,expectedRevision:w.space.revision,permissions:{refreshEnabled:true},refresh:{mode:'scheduled',scheduleId}}),owner)).space;
 const c=await rich.get(c0.id),refreshScope={actor:'refresh',valid:()=>true,spaceId:c.space.id,expectedRevision:c.space.revision,scheduleId,chatSessionId,promptHash,occurrenceRef:'e'.repeat(64),occurrenceAt:'2026-12-30T00:15:00.000Z'};
 const refreshRequest=change('mutate',c,{operations:[op('water','water-a',{cups:6})]});
 const updated=await rich.execute(refreshRequest,refreshScope);
 assert.equal(updated.app.records.water[0].values.cups,6);assert.equal(updated.space.refresh.status,'updated');
 assert.equal((await rich.execute(refreshRequest,refreshScope)).deduplicated,true);
 await store.mutate(doc=>{doc.schedule.emergencyStopped=true;});
 await assert.rejects(()=>rich.execute(change('mutate',updated,{operations:[op('water','water-a',{cups:7})]}),{...refreshScope,expectedRevision:updated.space.revision,occurrenceRef:'f'.repeat(64),occurrenceAt:'2026-12-30T00:16:00.000Z'}),code('forbidden'));
});

test('owner-only export keeps dormant fields/collections, deleted records and code history; JS projection never reveals backups',async t=>{
 const {rich,spaces,store}=await fixture(t);
 const a=await rich.execute(req('create',apps.travel),owner);
 const b=await rich.execute(change('publish',a,travelV2()),chat);
 const c=await rich.execute(change('mutate',b,{operations:[op('stops','stop-a',{note:'preserved note'}),{op:'insert',collectionId:'souvenirs',recordId:'gift',values:{name:'Card',price:8}},{op:'delete',collectionId:'souvenirs',recordId:'gift'}]}),owner);
 const rolled=await rich.execute(change('rollback',c,{versionRevision:1}),owner);
 assert.ok(!('souvenirs'in rolled.app.records));assert.ok(!('note'in rolled.app.records.stops[0].values));
 const bkp=await rich.exportApp(rolled.space.id);
 assert.equal(bkp.backup.format,'zy-rich-app-backup/1');
 assert.equal(bkp.backup.canonicalRecords.stops[0].values.note,'preserved note');
 assert.equal(bkp.backup.canonicalRecords.souvenirs[0].deleted,true);
 assert.ok(bkp.backup.codeVersions.some(v=>v.sourceHash===b.app.sourceHash&&v.source===b.app.source));
 assert.ok(!('permissions'in bkp.backup));assert.ok(!('backup'in await rich.get(a.space.id)));
 await store.mutate(d=>{d.goals.push({id:'goal-synthetic',title:'Actual goal',phase:'active',updatedAt:'2026-12-30T01:00:00Z'});});
 const s=(await spaces.execute(req('update',{spaceId:a.space.id,expectedRevision:rolled.space.revision,links:[{kind:'goal',id:'goal-synthetic'}]}),owner)).space;
 assert.deepEqual((await rich.get(s.id)).space.links[0],{kind:'goal',id:'goal-synthetic',resolved:true,title:'Actual goal',status:'active',updatedAt:'2026-12-30T01:00:00Z'});
});

test('explicit distinct owner Work code publication grant, one safe revision, no data/other-space/permission expansion',async t=>{
 const {rich,spaces}=await fixture(t);
 const a=await rich.execute(req('create',apps.travel),chat);
 const b0=(await spaces.execute(req('configure',{spaceId:a.space.id,expectedRevision:a.space.revision,permissions:{workEdit:true}}),owner)).space;
 const b=await rich.get(b0.id);
 const ids={taskId:'task-code',workSessionId:'session-code',chatSessionId:'session-chat',promptRequestId:'prompt-code'};
 const input={requestId:'grant-code-1',spaceId:b.space.id,expectedRevision:b.space.revision,purpose:'app-publish',...ids};
 await assert.rejects(()=>spaces.linkWork(input,chat),code('forbidden'));
 const c=await rich.execute(change('configure',b,{permissions:{workPublish:true}}),owner);
 const l=await spaces.linkWork({...input,expectedRevision:c.space.revision},chat);
 const g=await spaces.resolveWorkGrant(ids);
 assert.equal(g.purpose,'app-publish');assert.equal(g.baseAppRevision,c.app.appRevision);
 const d=await rich.get(l.space.id),scope={actor:'work',valid:()=>true,...g};
 await assert.rejects(()=>rich.execute(change('mutate',d,{operations:[op('stops','stop-a',{visited:true})]}),scope),code('forbidden'));
 await assert.rejects(()=>spaces.execute(req('update',{spaceId:d.space.id,expectedRevision:d.space.revision,title:'Invalid expansion'}),scope),code('forbidden'));
 await assert.rejects(()=>rich.execute(change('configure',d,{permissions:{runScripts:false}}),scope),code('forbidden'));
 const publish=change('publish',d,travelV2());
 const e=await rich.execute(publish,scope);
 assert.equal(e.space.id,a.space.id);assert.equal(e.app.appRevision,d.app.appRevision+1);assert.equal(e.app.records.stops[0].values.name,'Pine park');
 assert.equal(e.space.activeWorkGrants,0);assert.equal((await rich.execute(publish,scope)).deduplicated,true);
 assert.equal((await spaces.resolveWorkGrant(ids)).consumed,true);
 const f=await rich.execute(change('configure',e,{permissions:{workPublish:false}}),owner);
 assert.equal(await spaces.resolveWorkGrant(ids),null);
 await assert.rejects(()=>rich.execute(publish,scope),code('forbidden'));
 assert.equal(f.app.appRevision,e.app.appRevision);
});
