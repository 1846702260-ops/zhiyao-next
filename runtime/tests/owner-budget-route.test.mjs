import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerBudgetRoute,validateNativeBudgetSelection} from '../bridge/dsh-go-bridge/lib/companion/owner-budget-route.js';
import {admitGrowthModelCall,createHostModelInspector} from '../bridge/dsh-go-bridge/lib/zy-life/model-adapter.js';

const model={provider:'native-provider',model:'native-model',reasoningEffort:'high'};
function native(){let resolved=0;return {llm:{listProviders:()=>[{id:model.provider}],listModels:async p=>p===model.provider?[{id:model.model}]:[],resolveModelInfo:async()=>({reasoning:{efforts:[{id:'high'}]}}),resolveCallConfig:async s=>{resolved++;if(s.model!==model.model)throw Error('not configured');return {secret:'SYNTHETIC_CREDENTIAL_MUST_NEVER_LEAK'}}},count:()=>resolved};}
test('owner model grant checks actual native provider, model, effort and configured call; no config returned',async()=>{
 const n=native();assert.equal(await validateNativeBudgetSelection(n.llm,model),true);assert.equal(n.count(),1);
 for(const invalid of [{...model,provider:'fake'},{...model,model:'fake'},{...model,reasoningEffort:'max'}])assert.equal(await validateNativeBudgetSelection(n.llm,invalid),false);
 assert.equal(n.count(),1);assert.equal(await validateNativeBudgetSelection({...n.llm,resolveCallConfig:async()=>{throw Error('SYNTHETIC_SECRET')}},model),false);
});
function routeHarness({budget,owner=true,llm=native().llm}={}){
 let calls=0;let latest;const webCtx={get:n=>n==='zyResearchBudget'?budget:n==='llm'?llm:null};
 const req=(method,body,content='application/json')=>ownerBudgetRoute({webCtx,req:{method,headers:{'content-type':content}},res:{},isOwner:owner,send:(_,status,data)=>(latest={status,data}),readBody:async()=>{calls++;return Buffer.from(JSON.stringify(body));}});
 return {req,get latest(){return latest;},get calls(){return calls;}};
}
test('owner grant route owner-only and old/failed service explicitly unavailable; no unauthenticated reads',async()=>{
 let snapshots=0,updates=0;const budget={snapshot:()=>{snapshots++;return {v:1,revision:0};},update:()=>{updates++;}};
 const foreign=routeHarness({budget,owner:false});await foreign.req('GET');assert.equal(foreign.latest.status,403);await foreign.req('POST',{action:'grant'});assert.equal(foreign.latest.status,403);assert.equal(foreign.calls,0);assert.equal(snapshots,0);assert.equal(updates,0);
 const old=routeHarness({budget:{routes(){return[];}}});await old.req('GET');assert.equal(old.latest.status,503);assert.equal(old.latest.data.available,false);
 const corrupt=routeHarness({budget:{snapshot(){throw Error('SYNTHETIC_SECRET');},update(){}}});await corrupt.req('GET');assert.equal(corrupt.latest.status,503);assert.doesNotMatch(JSON.stringify(corrupt.latest),/SYNTHETIC_SECRET/);
});
test('route passes owner CAS to one service and checks actual native catalogue; stable non-sensitive errors',async()=>{
 let revision=0;let read=0;const budget={snapshot:()=>({v:1,revision}),async update(input,validate){read++;if(input.revision!==revision)throw Object.assign(Error('private details'),{code:'stale'});if(!await validate(input.selection))throw Object.assign(Error('secret'),{code:'model-unavailable'});revision++;return this.snapshot();}};
 const h=routeHarness({budget});await h.req('POST',{revision:0,selection:model},'text/plain');assert.equal(h.latest.status,415);assert.equal(read,0);
 await h.req('POST',{revision:0,selection:{...model,model:'fake'}});assert.equal(h.latest.status,409);assert.equal(h.latest.data.error,'model-unavailable');assert.equal(revision,0);
 await h.req('POST',{revision:0,selection:model});assert.deepEqual(h.latest,{status:200,data:{v:1,revision:1}});
 await h.req('POST',{revision:0,selection:model});assert.equal(h.latest.status,409);assert.equal(h.latest.data.error,'stale');assert.doesNotMatch(JSON.stringify(h.latest),/private details|SYNTHETIC_CREDENTIAL/);
});
test('growth model inspector distinguishes configured availability from actual purpose approval; each real call rechecks owner budget',async()=>{
 let authorized=false,calls=[];const budget={costClass:()=>authorized?'paid':'unknown',isAuthorized:(s,c)=>authorized&&c.purpose==='growth',authorizeCall:async x=>{calls.push(x);return authorized;}};
 const n=native();const ctx={get:k=>k==='zyResearchBudget'?budget:k==='llm'?n.llm:null},inspector=createHostModelInspector({webCtx:ctx});
 const denied=await inspector.inspect(model);assert.equal(denied.available,true);assert.equal(denied.automationAuthorized,false);assert.equal(denied.costClass,'unknown');
 await assert.rejects(()=>admitGrowthModelCall(ctx,model,'actual-growth-call1'),e=>e.code==='growth-model-not-authorized');
 authorized=true;const approved=await inspector.inspect(model);assert.equal(approved.automationAuthorized,true);assert.equal(approved.costClass,'paid');
 await admitGrowthModelCall(ctx,model,'actual-growth-call2');authorized=false;
 await assert.rejects(()=>admitGrowthModelCall(ctx,model,'actual-growth-call3'));
 assert.deepEqual(calls.map(c=>[c.purpose,c.callId]),[['growth','actual-growth-call1'],['growth','actual-growth-call2'],['growth','actual-growth-call3']]);
});

test('legacy native implicit default is retained; an owner-granted default or explicit effort never expands to another effort',async()=>{
 const {routeAllowsSelection}=await import('../bridge/dsh-go-bridge/lib/companion/control-model.js');
 const legacy={provider:'p',model:'m',meteredGrant:true,efforts:['off','low','medium','high']};
 assert.equal(routeAllowsSelection(legacy,{provider:'p',model:'m'}),true);
 assert.equal(routeAllowsSelection({...legacy,grantId:'exact',efforts:['high']},{provider:'p',model:'m'}),false);
 assert.equal(routeAllowsSelection({...legacy,grantId:'exact',efforts:['high']},{provider:'p',model:'m',reasoningEffort:'high'}),true);
 assert.equal(routeAllowsSelection({...legacy,grantId:'default-only',efforts:['default']},{provider:'p',model:'m'}),true);
 assert.equal(routeAllowsSelection({...legacy,grantId:'default-only',efforts:['default']},{provider:'p',model:'m',reasoningEffort:'high'}),false);
});

test('growth status explains actual ledger mismatch, approval, exhaustion, expiry and revocation without admitting any extra calls',async t=>{
 const {createBudget}=await import('../plugins/zy-research-budget/index.mjs');
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zy-growth-status-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let stamp=Date.UTC(2026,11,29,6);
 const budget=createBudget({dir,env:{ZY_BUDGET_PROVIDER:'legacy-fixture',ZY_BUDGET_MODEL:'legacy-fixture-model'},now:()=>stamp});
 const ctx={get:k=>k==='zyResearchBudget'?budget:k==='llm'?native().llm:null};
 const inspector=createHostModelInspector({webCtx:ctx,now:()=>stamp});
 const off={...model,reasoningEffort:'off'};
 const grant=(selection,purpose='growth',maxCallsPerDay=2)=>budget.update({
   revision:budget.snapshot().revision,action:'grant',selection,purpose,maxCallsPerDay,expiresInDays:1,confirmProviderCap:true
 },async()=>true);
 await grant(model,'work'); await grant(off);
 const initial=await inspector.inspect(model);
 assert.equal(initial.automationAuthorized,false);assert.equal(initial.authorizationReason,'effort-mismatch');
 assert.deepEqual(initial.authorizedOtherEfforts,['off']);assert.equal(initial.authorizationGrant,undefined);
 assert.equal(budget.snapshot().grants.every(g=>g.callsToday===0),true);
 await grant(model);
 const good=await inspector.inspect(model);
 assert.equal(good.automationAuthorized,true);assert.equal(good.authorizationReason,'authorized');
 assert.equal(good.authorizationGrant.maxCallsPerDay,2);assert.equal(good.authorizationGrant.callsToday,0);
 assert.equal(good.costClass,'paid');
 assert.equal(budget.authorizeCall({selection:model,purpose:'growth',callId:'test-growth-call-1'}),true);
 assert.equal(budget.authorizeCall({selection:model,purpose:'growth',callId:'test-growth-call-2'}),true);
 const exhausted=await inspector.inspect(model);
 assert.equal(exhausted.automationAuthorized,false);assert.equal(exhausted.authorizationReason,'daily-grant-exhausted');
 assert.equal(exhausted.authorizationGrant.callsToday,2);
 const g=budget.snapshot().grants.find(g=>g.purpose==='growth'&&g.selection.reasoningEffort==='high');
 await budget.update({revision:budget.snapshot().revision,action:'revoke',grantId:g.id});
 const revoked=await inspector.inspect(model);
 assert.equal(revoked.automationAuthorized,false);assert.equal(revoked.authorizationReason,'revoked');
 await grant(model);
 stamp+=86_400_000;
 const expired=await inspector.inspect(model);
 assert.equal(expired.automationAuthorized,false);assert.equal(expired.authorizationReason,'expired');
 const work=budget.snapshot().grants.find(g=>g.purpose==='work');assert.equal(work.callsToday,0);
 assert.doesNotMatch(JSON.stringify([initial,good,exhausted,revoked,expired]),/SYNTHETIC_CREDENTIAL|callIds|providerCapConfirmed|grantId/);
 fs.writeFileSync(path.join(dir,'STOP'),'');
 assert.equal((await inspector.inspect(model)).authorizationReason,'budget-stopped');
});
