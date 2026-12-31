import {test} from 'node:test';
import assert from 'node:assert/strict';
import {goalFollowupView} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
const now=Date.parse('2026-12-29T13:00:00Z');
const due='2026-12-29T13:15:00Z',scheduler='2026-12-29T13:55:00Z';
const goal={id:'g',phase:'active',stage:'planned',progress:{evidenceCount:0},works:[]};
const autonomous={...goal,autonomy:{protocol:1,enabled:true,state:'idle',nextEvaluateAt:due,steps:[]}};
const model={configured:true,available:true,automationAuthorized:true,costClass:'free'};
const sch={mode:'balanced',enabled:true,emergencyStopped:false,goals:{enabled:true},nextRunAt:scheduler,budget:{maxModelUnitsPerDay:5},runsToday:{date:'2026-12-29',modelUnits:2,reservedUnits:1,additions:[]},growthModelSelection:{provider:'synthetic',model:'safe'}};
const view=(g=autonomous,s=sch,m=model,p=true)=>goalFollowupView(g,s,m,p,now);
test('manual goal creation is not a scheduled background job',()=>{
 const v=view(goal);assert.equal(v.state,'manual');assert.equal(v.reason,'goal-autonomy-not-enabled');assert.equal(v.nextEvaluateAt,null);assert.equal(v.budgetRemaining,2);
});
test('configured goals report exact independent switch and due date',()=>{
 const v=view();assert.equal(v.state,'scheduled');assert.equal(v.reason,'not-due');assert.equal(v.nextEvaluateAt,due);assert.equal(v.nextSchedulerAt,scheduler);
 for(const [s,reason] of [[{...sch,goals:{enabled:false}},'goals-disabled'],[{...sch,enabled:false},'schedule-disabled'],[{...sch,emergencyStopped:true},'emergency-stopped']]){
  const blocked=view(autonomous,s);assert.equal(blocked.reason,reason);assert.notEqual(blocked.state,'scheduled');assert.equal(blocked.nextSchedulerAt,null);
 }
});
test('paid growth and purpose must be authorized separately from exact target',()=>{
 assert.equal(view(autonomous,sch,{...model,costClass:'paid'}).reason,'paid-authorization-required');
 assert.equal(view(autonomous,sch,{...model,costClass:'unknown'}).reason,'unknown-cost-not-authorized');
 assert.equal(view(autonomous,sch,{...model,automationAuthorized:false}).reason,'growth-model-purpose-not-authorized');
 assert.equal(view(autonomous,sch,{...model,available:false}).reason,'model-unavailable');
 assert.equal(view(autonomous,sch,model,false).reason,'goal-planner-unavailable');
 const paidApproved={...sch,approvals:{paidModel:true,unattendedRun:true}};
 assert.equal(view(autonomous,paidApproved,{...model,costClass:'paid'}).state,'scheduled');
 assert.equal(view(autonomous,{...sch,runsToday:{...sch.runsToday,modelUnits:5,reservedUnits:0}}).reason,'model-budget-exhausted');
});
test('pause and native work lifecycle use durable state, not fake completion',()=>{
 assert.equal(view({...autonomous,autonomy:{...autonomous.autonomy,state:'paused',nextEvaluateAt:null}}).state,'paused');
 assert.equal(view({...autonomous,phase:'completed'}).state,'completed');
 assert.equal(view({...autonomous,autonomy:{...autonomous.autonomy,state:'running',steps:[{id:'s',status:'dispatched'}]}}).state,'executing');
});
