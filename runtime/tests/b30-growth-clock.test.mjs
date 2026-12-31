import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLife} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import {nextBudgetWindow,ownerInWindow,windowStartAfter,budgetDate,normalizeGrowthZone} from '../bridge/dsh-go-bridge/lib/zy-life/growth-clock.js';
const iso=ms=>new Date(ms).toISOString();
test('owner civil windows: next day, overnight, DST gaps and repeated clock, fractional offsets',()=>{
 const cases=[
  ['Asia/Shanghai','2026-12-30T14:00:00+08:00',8,23,'2026-12-31T00:00:00.000Z'],
  ['Asia/Shanghai','2026-12-30T23:00:00+08:00',22,6,'2026-12-30T16:00:00.000Z'],
  ['America/New_York','2026-03-07T12:00:00-05:00',2,8,'2026-03-08T07:00:00.000Z'],
  ['America/New_York','2026-10-31T12:00:00-04:00',1,8,'2026-11-01T05:00:00.000Z'],
  ['Asia/Kathmandu','2026-12-30T12:00:00+05:45',8,23,'2026-12-31T02:15:00.000Z'],
  ['Australia/Lord_Howe','2026-10-03T11:00:00+10:30',2,8,'2026-10-03T15:30:00.000Z'],
 ];
 for(const [timezone,from,startHour,endHour,expected] of cases){const s={timezone,timeWindow:{startHour,endHour}};const next=nextBudgetWindow(s,Date.parse(from));assert.equal(iso(next),expected,timezone);assert.equal(ownerInWindow(s,next),true);}
 assert.throws(()=>normalizeGrowthZone('not-a-real-zone'));
 assert.equal(iso(windowStartAfter(Date.parse('2026-11-01T05:30:00Z'),{startHour:1,endHour:8},'America/New_York')),'2026-11-02T06:00:00.000Z');
});
test('owner timezone change cannot manufacture a second daily allowance; restart and next civil window resume',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'zy-b30-clock-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const filePath=join(dir,'state.json'),store=createZyStore({filePath});let now=Date.parse('2026-12-30T22:00:00+08:00');
 const life=createZyLife({store,now:()=>now,generator:async()=>({candidates:[],usage:{calls:0}})});
 await life.updateSchedule({mode:'custom',custom:{intervalMinutes:60,maxRunsPerDay:1,maxItemsPerRun:1},budget:{maxRunsPerDay:1,maxModelUnitsPerDay:3},timeWindow:{startHour:8,endHour:23},timezone:'Asia/Shanghai'});
 await store.mutate(d=>{d.schedule.runsToday={date:'2026-12-30',count:1,modelUnits:3,reservedUnits:0,additions:[]};});
 const updated=await life.updateSchedule({timezone:'America/New_York'});
 assert.equal(updated.runsToday.count,1);assert.equal(updated.runsToday.modelUnits,3);
 await store.mutate(d=>{d.schedule.nextRunAt=iso(now-1000);});
 const cap=await life.tick({nowMs:now});assert.equal(cap.reason,'daily-budget');
 assert.equal(cap.schedule.nextRunAt,'2026-12-31T13:00:00.000Z');assert.equal(cap.schedule.nextRunLocal,'2026-12-31 08:00');
 now=Date.parse('2026-12-31T13:01:00.000Z');
 const recreated=createZyLife({store:createZyStore({filePath}),now:()=>now,generator:async()=>({candidates:[],usage:{calls:0}})});
 const view=await recreated.getSchedule();assert.equal(view.timezone,'America/New_York');assert.equal(view.runsToday.count,0);assert.equal(view.runsToday.modelUnits,0);
 assert.equal(budgetDate({timezone:'America/New_York'},now),'2026-12-31');
});
test('exhausted model units schedule next real civil window even if daily run count remains',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'zy-b30-model-clock-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=createZyStore({filePath:join(dir,'state.json')});const now=Date.parse('2026-12-30T14:00:00+08:00');
 let calls=0;const life=createZyLife({store,now:()=>now,generator:async()=>{calls++;return {candidates:[],usage:{calls:0}};}});
 await life.updateSchedule({mode:'custom',custom:{intervalMinutes:60,maxRunsPerDay:5,maxItemsPerRun:1},budget:{maxRunsPerDay:5,maxModelUnitsPerDay:3},timeWindow:{startHour:8,endHour:23}});
 await store.mutate(d=>{d.schedule.runsToday={date:'2026-12-30',count:1,modelUnits:3,reservedUnits:0,additions:[]};d.schedule.nextRunAt=iso(now-1000);});
 const tick=await life.tick({nowMs:now});
 assert.equal(tick.run.reason,'model-budget-exhausted');assert.equal(tick.schedule.nextRunAt,'2026-12-31T00:00:00.000Z');assert.equal(calls,0);
});
