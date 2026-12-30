import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createSpaceService,validateSpaceBlocks} from '../bridge/dsh-go-bridge/lib/zy-life/spaces.js';

const owner={actor:'owner'};
const chat={actor:'chat',valid:()=>true};
const denied={actor:'chat',valid:()=>false};
const clone=x=>structuredClone(x);
const blocks=[
  {id:'notes',type:'text',title:'说明',text:'合成资料；不是真实主人记录。'},
  {id:'todo',type:'checklist',title:'清单',items:[{id:'a',text:'购买',checked:false}]},
  {id:'table',type:'table',title:'表格',columns:[{id:'n',label:'项目'}],rows:[{id:'r',values:{n:'纸鸢'}}]},
  {id:'metric',type:'metric',title:'花费',value:12,unit:'元'},
  {id:'series',type:'chart',title:'曲线',points:[{label:'周一',value:2},{label:'周二',value:3}]}
];
const create=(req='request-create-1')=>({action:'create',requestId:req,title:'合成测试空间',description:'模拟',blocks:clone(blocks)});
const mutate=(s,p,req='request-update-1')=>({action:'update',requestId:req,spaceId:s.id,expectedRevision:s.revision,...p});
const toggle=(s,checked,req='request-toggle-1')=>({action:'toggle',requestId:req,spaceId:s.id,expectedRevision:s.revision,blockId:'todo',itemId:'a',checked});
const config=(s,permissions,req='request-config-1',refresh)=>({action:'configure',requestId:req,spaceId:s.id,expectedRevision:s.revision,permissions,...(refresh?{refresh}:{})});
const code=expected=>error=>error.code===`zy/space-${expected}`;
const scheduleId='schedule-11111111-1111-4111-8111-111111111111',promptHash='c'.repeat(64),chatSessionId='session-synthetic-chat';
async function fixture(t){
  const home=await mkdtemp(join(tmpdir(),'zy-spaces-unit-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  let time=Date.parse('2026-12-30T00:00:00Z');
  const now=()=>time;
  const store=createZyStore({home,owner:'owner',now});
  let target=null,active=true;
  const validateSchedule=(id,spaceId)=>active&&id===scheduleId&&spaceId===target?{scheduleId,chatSessionId,promptHash,status:'active',nextRunAt:'2026-12-30T01:00:00Z'}:null;
  const make=(owner='owner')=>createSpaceService({store:createZyStore({home,owner,now}),now,validateSchedule});
  return {home,store,svc:make(),make,now,advance:ms=>time+=ms,bindSchedule:s=>target=s.id,disableSchedule:()=>active=false};
}

test('space storage reuses owner zy-life file, restart, CAS, idempotency and independent revisions',async t=>{
  const {svc,make,store}=await fixture(t);
  assert.deepEqual((await svc.list()).spaces,[]);
  assert.equal(await store.load(),null);
  const a=(await svc.execute(create(),chat)).space;
  assert.equal(a.revision,1);assert.equal(a.dataRevision,1);assert.equal(a.viewVersion,1);
  assert.equal(a.permissions.chatEdit,true);assert.equal(a.permissions.workEdit,false);
  const disk=await store.load();assert.equal(disk.spaces.length,1);
  const replay=await svc.execute(create(),chat);assert.equal(replay.deduplicated,true);assert.deepEqual(replay.space,a);
  assert.equal((await store.load()).revision,disk.revision,'replay does not write/increment other zy-life revision');
  await assert.rejects(()=>svc.execute({...create(),title:'其他'},chat),code('request-conflict'));
  const s2=make();
  assert.deepEqual(await s2.get(a.id),a);
  const next=(await s2.execute(toggle(a,true),owner)).space;
  assert.equal(next.revision,2);assert.equal(next.viewVersion,1);assert.equal(next.dataRevision,2);
  await assert.rejects(()=>svc.execute(mutate(a,{title:'过期'}),owner),code('stale'));
  const panel=(await svc.execute(mutate(next,{title:'新名称'}),chat)).space;
  assert.equal(panel.revision,3);assert.equal(panel.viewVersion,2);assert.equal(panel.dataRevision,2);
  assert.ok((await make().get(a.id)).blocks[1].items[0].checked);
  const lateReplay=await svc.execute(create(),chat);
  assert.equal(lateReplay.operationRevision,1);assert.deepEqual(lateReplay.space,panel,'replayed receipt includes authoritative current state');
});

test('two independent clients with same revision conflict safely, no silent overwrite',async t=>{
  const {svc,make}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  const both=await Promise.allSettled([svc.execute(toggle(a,true,'request-race-1'),owner),make().execute(mutate(a,{description:'race'},'request-race-2'),owner)]);
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(both.filter(x=>x.status==='rejected'&&x.reason.code==='zy/space-stale').length,1);
  assert.equal((await svc.get(a.id)).revision,2);
});

test('spaces scope isolation, archive/restore, sorting and owner-controlled Chat edits',async t=>{
  const {svc,make}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  const b=(await svc.execute({...create('request-create-2'),title:'其他',pinned:true},owner)).space;
  assert.deepEqual((await svc.list()).spaces.map(s=>s.id),[b.id,a.id]);
  const foreign=make('other-owner');
  assert.deepEqual((await foreign.list()).spaces,[]);
  await assert.rejects(()=>foreign.get(a.id),code('not-found'));
  const c=(await svc.execute(config(a,{chatEdit:false}),owner)).space;
  await assert.rejects(()=>svc.execute(toggle(c,true),chat),code('forbidden'));
  await assert.rejects(()=>svc.execute(config(c,{chatEdit:true},'request-config-2'),chat),code('forbidden'));
  await assert.rejects(()=>svc.execute(mutate(c,{title:'失效'},'request-bad-1'),denied),code('forbidden'));
  const archived=(await svc.execute({action:'archive',requestId:'request-archive',spaceId:c.id,expectedRevision:c.revision},owner)).space;
  assert.equal(archived.status,'archived');assert.deepEqual(archived.blocks,c.blocks);
  await assert.rejects(()=>svc.execute(toggle(archived,true,'request-on-archived'),owner),code('archived'));
  const restored=(await svc.execute({action:'restore',requestId:'request-restore',spaceId:c.id,expectedRevision:archived.revision},owner)).space;
  assert.equal(restored.status,'active');assert.equal(restored.dataRevision,c.dataRevision);
  assert.equal((await svc.get(b.id)).title,'其他');
});

test('typed components reject injected executable metadata, duplicate identifiers, nonfinite & oversized data; text stays literal',async t=>{
  const {svc,store}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  for(const bad of [
    [{id:'html',type:'html',title:'fake',html:'<script>...'}],
    [{...blocks[0],onClick:'javascript:alert(1)'}],
    [{...blocks[0]}, {...blocks[0]}],
    [{...blocks[3],value:Infinity}],
    [{...blocks[2],rows:[{id:'r',values:{n:'x',unexpected:'x'}}]}],
    [{...blocks[1],items:[{id:'a',text:'x',checked:'true'}]}],
    [{...blocks[0],text:'x'.repeat(8001)}],
    JSON.parse('[{"id":"notes","type":"text","title":"x","text":"x","__proto__":{}}]')
  ]){
    const raw=await store.load();
    await assert.rejects(()=>svc.execute(mutate(a,{blocks:bad},'request-inject'),owner),code('invalid'));
    assert.deepEqual(await store.load(),raw);
  }
  assert.equal(validateSpaceBlocks([{...blocks[0],text:'<script>仅文字</script>'}])[0].text,'<script>仅文字</script>');
  await assert.rejects(()=>svc.execute({...mutate(a,{title:'x'}),owner:'other-owner'},owner),code('invalid'));
});

test('verified single-use Work scope only, stale/revoked grants cannot mutate or leak changed space',async t=>{
  const {svc}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  const ids={taskId:'task-synthetic',workSessionId:'session-synthetic-work',chatSessionId,promptRequestId:'prompt-synthetic'};
  const link=s=>({spaceId:s.id,expectedRevision:s.revision,requestId:'request-work-grant',...ids});
  await assert.rejects(()=>svc.linkWork(link(a),chat),code('forbidden'));
  const b=(await svc.execute(config(a,{workEdit:true}),owner)).space;
  const linked=await svc.linkWork(link(b),chat);
  assert.equal(linked.space.activeWorkGrants,1);
  assert.equal((await svc.linkWork(link(b),chat)).deduplicated,true);
  const g=await svc.resolveWorkGrant(ids);
  assert.equal(g.spaceId,a.id);assert.equal(g.expectedRevision,linked.space.revision);
  assert.equal(await svc.resolveWorkGrant({...ids,promptRequestId:'other-prompt'}),null);
  const scope={actor:'work',valid:()=>true,...g};
  const value=toggle(linked.space,true,'request-work-update');
  await assert.rejects(()=>svc.execute(value,{...scope,taskId:'wrong'}),code('forbidden'));
  const altered=clone(linked.space.blocks);altered.push({id:'other',type:'text',title:'Other',text:'x'});
  await assert.rejects(()=>svc.execute(mutate(linked.space,{blocks:altered},'request-work-layout'),scope),code('forbidden'));
  const out=await svc.execute(value,scope);assert.equal(out.space.blocks[1].items[0].checked,true);
  assert.equal(out.space.activeWorkGrants,0);
  assert.equal((await svc.execute(value,scope)).deduplicated,true);
  assert.equal((await svc.resolveWorkGrant(ids)).consumed,true);
  await assert.rejects(()=>svc.execute(toggle(out.space,false,'request-more'),{...scope,expectedRevision:out.space.revision}),code('forbidden'));
  const disabled=(await svc.execute(config(out.space,{workEdit:false},'request-work-off'),owner)).space;
  assert.equal(await svc.resolveWorkGrant(ids),null);
  await assert.rejects(()=>svc.execute(value,scope),code('forbidden'));
  assert.deepEqual((await svc.get(a.id)),disabled);
});

test('refresh uses validated native schedule + exact occurrence, respects STOP and permission, no background side effect',async t=>{
  const {svc,bindSchedule,store,disableSchedule}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  const refresh={mode:'scheduled',scheduleId};
  await assert.rejects(()=>svc.execute(config(a,{refreshEnabled:true},'request-no-schedule'),owner),code('schedule-required'));
  await assert.rejects(()=>svc.execute(config(a,{refreshEnabled:true},'request-invalid-schedule',refresh),owner),code('forbidden'));
  bindSchedule(a);
  const b=(await svc.execute(config(a,{refreshEnabled:true},'request-real-schedule',refresh),owner)).space;
  assert.equal(b.refresh.scheduleId,scheduleId);assert.equal(b.refresh.status,'configured');
  assert.ok(!('promptHash' in b.refresh));assert.ok(!('chatSessionId' in b.refresh));
  const scope0={actor:'refresh',valid:()=>true,spaceId:b.id,expectedRevision:b.revision,scheduleId,chatSessionId,promptHash,occurrenceRef:'a'.repeat(64),occurrenceAt:'2026-12-30T00:05:00.000Z'};
  assert.equal(await svc.resolveRefresh({scheduleId,chatSessionId,promptHash:'b'.repeat(64)}),null);
  assert.equal((await svc.resolveRefresh({scheduleId,chatSessionId,promptHash})).spaceId,b.id);
  await assert.rejects(()=>svc.execute(toggle(b,true,'request-refresh-fake'),{...scope0,promptHash:'d'.repeat(64)}),code('forbidden'));
  const first=await svc.execute(toggle(b,true,'request-refresh-1'),scope0);
  assert.equal(first.space.refresh.status,'updated');assert.equal(first.space.blocks[1].items[0].checked,true);
  assert.equal((await svc.execute(toggle(b,true,'request-refresh-1'),scope0)).deduplicated,true);
  const newer={...scope0,expectedRevision:first.space.revision};
  await assert.rejects(()=>svc.execute(toggle(first.space,false,'request-refresh-repeat'),newer),code('occurrence-used'));
  await store.mutate(doc=>{doc.schedule.emergencyStopped=true;});
  assert.equal(await svc.resolveRefresh({scheduleId,chatSessionId,promptHash}),null);
  await assert.rejects(()=>svc.execute(toggle(first.space,false,'request-refresh-stop'),{...newer,occurrenceRef:'f'.repeat(64),occurrenceAt:'2026-12-30T00:06:00.000Z'}),code('forbidden'));
  const off=(await svc.execute(config(first.space,{refreshEnabled:false},'request-refresh-off'),owner)).space;
  assert.equal(off.refresh.status,'paused');
  assert.equal(await svc.resolveRefresh({scheduleId,chatSessionId,promptHash}),null);
  disableSchedule();
});

test('raw wrong-owner state fails closed, legacy document migrates without replacing other records',async t=>{
  const {svc,store}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  const raw=await store.load();raw.owner='forged';await writeFile(store.path,JSON.stringify(raw));
  await assert.rejects(()=>svc.list(),code('forbidden'));
  await assert.rejects(()=>svc.execute(toggle(a,true),owner),code('forbidden'));
  raw.owner='owner';delete raw.spaces;delete raw.spaceRevision;delete raw.spaceOperations;delete raw.spaceWorkGrants;
  raw.feedItems=[{id:'old-record'}];await writeFile(store.path,JSON.stringify(raw));
  const before=await readFile(store.path,'utf8');assert.equal((await svc.list()).spaces.length,0);assert.equal(await readFile(store.path,'utf8'),before);
  await svc.execute(create('request-new-legacy'),owner);
  assert.deepEqual((await store.load()).feedItems,[{id:'old-record'}]);
});

test('schema evolution preserves existing rows, invalid upgrade is atomic, owner rollback is monotonic and permissions never roll back',async t=>{
  const {svc,make,store}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;
  const upgraded=clone(a.blocks);
  upgraded[2].columns.push({id:'cost',label:'价格'});
  // Existing rows retain IDs and other fields; a new absent value becomes blank.
  const b=(await svc.execute(mutate(a,{blocks:upgraded},'request-add-column'),chat)).space;
  assert.equal(b.viewVersion,2);
  assert.equal(b.blocks[2].rows[0].id,'r');assert.deepEqual(b.blocks[2].rows[0].values,{n:'纸鸢',cost:''});
  const invalid=clone(b.blocks);invalid[2].columns.push({id:'n',label:'重复'});
  const disk=await store.load();
  await assert.rejects(()=>svc.execute(mutate(b,{blocks:invalid},'request-bad-upgrade'),owner),code('invalid'));
  assert.deepEqual(await store.load(),disk);
  assert.equal((await make().versions(a.id)).versions[0].revision,a.revision);
  const p=(await svc.execute(config(b,{chatEdit:false}),owner)).space;
  const restore={action:'restore-version',requestId:'request-rollback',spaceId:p.id,expectedRevision:p.revision,versionRevision:a.revision};
  await assert.rejects(()=>svc.execute(restore,chat),code('forbidden'));
  const r=(await svc.execute(restore,owner)).space;
  assert.equal(r.id,a.id);assert.equal(r.revision,p.revision+1);assert.ok(r.viewVersion>b.viewVersion);
  assert.deepEqual(r.blocks,a.blocks);assert.equal(r.permissions.chatEdit,false);
  assert.deepEqual(await make().get(a.id),r);
});
test('links are live same-owner native references, not duplicate feed data',async t=>{
  const {svc,store}=await fixture(t);
  await store.mutate(d=>{d.feedItems.push({id:'feed-abc',title:'原动态',summary:'不复制的正文'});d.ideas.push({id:'idea-abc',title:'原点子'});d.goals.push({id:'goal-abc',title:'原目标'});});
  const a=(await svc.execute({...create(),links:[{kind:'feed',id:'feed-abc'},{kind:'idea',id:'idea-abc'},{kind:'goal',id:'goal-abc'}]},owner)).space;
  assert.deepEqual(a.links.map(l=>l.title),['原动态','原点子','原目标']);
  const raw=await store.load();assert.deepEqual(raw.spaces[0].links,[{kind:'feed',id:'feed-abc'},{kind:'idea',id:'idea-abc'},{kind:'goal',id:'goal-abc'}]);
  await assert.rejects(()=>svc.execute(mutate(a,{links:[{kind:'goal',id:'goal-other'}]},'request-fake-link'),chat),code('link-not-found'));
  await store.mutate(d=>{d.feedItems[0].title='动态已更正';d.ideas=[];});
  const b=await svc.get(a.id);assert.equal(b.revision,a.revision);assert.equal(b.links[0].title,'动态已更正');assert.equal(b.links[1].resolved,false);
});

test('only real scoped refresh failure recorded; preserves data and last success, explicit same-occurrence retry',async t=>{
  const {svc,bindSchedule}=await fixture(t);
  const a=(await svc.execute(create(),owner)).space;bindSchedule(a);
  const b=(await svc.execute(config(a,{refreshEnabled:true},'request-fail-schedule',{mode:'scheduled',scheduleId}),owner)).space;
  const scope={actor:'refresh',valid:()=>true,spaceId:b.id,expectedRevision:b.revision,scheduleId,chatSessionId,promptHash,occurrenceRef:'e'.repeat(64),occurrenceAt:'2026-12-30T00:09:00.000Z'};
  await assert.rejects(()=>svc.execute(toggle(b,true,'request-fail-real'),{...scope,promptHash:'a'.repeat(64)}),code('forbidden'));
  assert.equal((await svc.recordRefreshFailure({...scope,promptHash:'a'.repeat(64)},'zy/space-forbidden')).recorded,false);
  const invalid={...toggle(b,true,'request-fail-real'),itemId:'missing'};
  await assert.rejects(()=>svc.execute(invalid,scope),code('not-found'));
  const failResult=await svc.recordRefreshFailure(scope,'zy/space-not-found');
  assert.equal(failResult.recorded,true);
  const c=failResult.space;
  assert.equal(c.refresh.status,'failed');assert.equal(c.refresh.lastError,'zy/space-not-found');assert.equal(c.dataRevision,b.dataRevision);assert.deepEqual(c.blocks,b.blocks);
  assert.equal((await svc.recordRefreshFailure({...scope,expectedRevision:c.revision},'zy/space-not-found')).recorded,false);
  const d=(await svc.execute(toggle(c,true,'request-retry-real'),{...scope,expectedRevision:c.revision})).space;
  assert.equal(d.refresh.status,'updated');assert.equal(d.refresh.lastError,null);assert.ok(d.refresh.lastSuccessAt);assert.equal(d.dataRevision,c.dataRevision+1);
});
test('same requestId on a second host does not identify the first host space',async t=>{
  const x=await fixture(t),y=await fixture(t);
  const a=(await x.svc.execute(create(),owner)).space,b=(await y.svc.execute(create(),owner)).space;
  assert.notEqual(a.id,b.id);
  assert.notEqual((await x.svc.list()).scopeId,(await y.svc.list()).scopeId);
  await assert.rejects(()=>y.svc.get(a.id),code('not-found'));
  assert.equal((await x.make().execute(create(),owner)).space.id,a.id);
});
