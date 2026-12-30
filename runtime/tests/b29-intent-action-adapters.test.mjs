// Adapter contracts with actual disposable zy-life transactions. Authority is
// injected as a test double here; separate native host tests prove persistence,
// identity and cancellation. No provider, network or real owner data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import * as fsp from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createZyStore} from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import {createZyLife} from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import {createSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/spaces.js';
import {createRichSpaceService} from '../bridge/dsh-go-bridge/lib/zy-life/rich-space-apps.js';
import {runChatSpace} from '../bridge/dsh-go-bridge/lib/zy-life/chat-space-tool.js';
import {runGrowthAction} from '../bridge/dsh-go-bridge/lib/zy-life/chat-growth-tool.js';
import {goalContentHash} from '../bridge/dsh-go-bridge/lib/zy-life/goal-engine.js';
const sessionId='session-b29-owner-adapter';
const source='<!doctype html><main><button id="add">增加</button></main><script>document.querySelector("#add").onclick=()=>{};</script>';
const schema={collections:[{id:'entries',label:'记录',fields:[{id:'label',label:'名称',type:'string',required:true}]}]};
const frozen={action:'app-create',title:'原始计划板',source,schema,initialRecords:{entries:[{id:'sample',values:{label:'synthetic'}}]}};
function lab(t){
 const home=mkdtempSync(join(tmpdir(),'b29-owner-adapter'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const store=createZyStore({home,owner:'owner'});
 const growth=createZyLife({store,chatValidator:id=>({ok:id===sessionId,sessionId:id})});
 const spaces=Object.assign(createSpaceService({store}),{rich:createRichSpaceService({store})});
 const pointer={status:'bound',sessionId,revision:1,scopeId:'test'};
 const mainChat={get:()=>pointer,isCurrent:p=>p===pointer};
 const p=(text,more={})=>({origin:{owner:'owner',sessionId,messageId:'synthetic-owner-event',rpcId:'synthetic-owner-rpc',text},seen:new Map(),valid:()=>true,...more});
 const run=(args,proof,policy)=>runChatSpace({service:spaces,args,proof,mainChat,pointer,policy});
 return {store,growth,spaces,p,run};
}
const noPending=async()=>({ok:false,kind:'no_pending_intent'});
test('missing citation is not a command requirement when actual direct owner command exists',async t=>{
 const l=lab(t);let observed;
 const proof=l.p('帮我做一个交互记账小应用',{resume:noPending,authorize:async(a,opts)=>{observed=opts;return {ok:true,requestId:'b29-ordinary-direct-1',confirmation:'direct',valid:()=>true};},finish:async()=>true});
 const result=await l.run(frozen,proof);
 assert.equal(observed.direct,true);assert.equal(result.ok,true);
 assert.equal((await l.spaces.rich.get(result.space.id)).app.sourceHash,createHash('sha256').update(source).digest('hex'));
});
test('confirmed native frozen rich args override adversarial model recompose, replay only reads actual receipt',async t=>{
 const l=lab(t),finishes=[];let writes=0,prior;
 const orig=l.spaces.rich.execute.bind(l.spaces.rich);
 l.spaces.rich.execute=(...a)=>{writes++;return orig(...a);};
 const proof=l.p('好',{resume:async()=>({ok:true,args:frozen,intentId:'intent-original'}),authorize:async(action,opts)=>{
   assert.equal(action,'space.app-create');assert.equal(opts.intentId,'intent-original');assert.equal(opts.direct,false);
   assert.equal(opts.payload.source,source);assert.equal(opts.payload.title,frozen.title);
   return {ok:true,requestId:'b29-stable-confirmed-1',confirmation:'confirmed',intentId:'intent-original',valid:()=>true,
     ...(prior?{replay:true,outcome:{state:'completed',resultId:prior.space.id}}:{})};
 },finish:async(_v,result)=>{finishes.push(result);return true;}});
 prior=await l.run({action:'app-create',intentId:'intent-original',title:'不得偷换',source:'<h1>changed</h1>',schema},proof);
 assert(prior.ok);assert.equal(prior.space.title,frozen.title);assert.equal(writes,1);
 const replay=await l.run({action:'app-create',intentId:'intent-original'},proof);
 assert(replay.ok&&replay.deduplicated);assert.equal(replay.space.id,prior.space.id);assert.equal(writes,1);
 assert.deepEqual(finishes,[{state:'completed',resultId:prior.space.id}]);assert.equal((await l.spaces.list()).spaces.length,1);
});
test('forged resume ID or unknown result never executes an adapter mutation',async t=>{
 const l=lab(t);
 const revoked=l.p('好',{resume:async()=>({ok:false,kind:'intent_revoked'}),authorize:async()=>{throw Error('must not start again');}});
 assert.equal((await l.run({action:'app-create',intentId:'bad'},revoked)).code,'intent_revoked');
 const unknown=l.p('帮我创建交互小应用',{resume:noPending,authorize:async()=>({ok:true,requestId:'b29-unknown-1',replay:true,outcome:{state:'unknown'}})});
 assert.equal((await l.run(frozen,unknown)).code,'intent-admission-unconfirmed');
 assert.equal((await l.spaces.list()).spaces.length,0);
});
test('real growth transactional admission rejects policy change after authorize and stale exact target',async t=>{
 const l=lab(t);let finish;
 const denied=l.p('建立一个读书目标',{resume:noPending,
   authorize:async()=>({ok:true,requestId:'b29-goal-denied-1',confirmation:'direct',valid:()=>false}),
   finish:async(_a,x)=>{finish=x;return true;}});
 await assert.rejects(runGrowthAction(l.growth,{action:'create-goal',title:'读书'},denied),e=>e.code==='zy/owner-intent-revoked');
 assert.equal((await l.store.read()).goals.length,0);assert.equal(finish.state,'rejected');
 const made=(await l.growth.createGoal({title:'可变目标',description:'原始'})).goal;
 const version={version:made.proposalBinding?.proposalVersion??null,updatedAt:made.updatedAt,phase:made.phase,contentHash:goalContentHash(made),policyVersion:made.autonomy?.policyVersion??0};
 await l.growth.updateGoal(made.id,{title:'已修改目标'});
 await assert.rejects(l.growth.pauseGoal(made.id,{admission:{valid:()=>true,expectedTargetVersion:version}}),e=>e.code==='zy/owner-intent-target-stale');
 assert.equal((await l.growth.getGoal(made.id)).phase,'active');
});
test('ordinary growth short confirmation restores frozen goal fields and only reports actual goal',async t=>{
 const l=lab(t);const input={action:'create-goal',title:'真实长期计划',description:'只规划，不自主开启'};
 const proof=l.p('好',{resume:async()=>({ok:true,args:input,intentId:'original-goal'}),authorize:async(action,opts)=>{
   assert.equal(opts.payload.title,input.title);assert.equal(opts.direct,false);assert.equal(opts.intentId,'original-goal');
   return {ok:true,requestId:'b29-goal-confirmed-1',intentId:'original-goal',confirmation:'confirmed',valid:()=>true};
 },finish:async()=>true});
 const result=await runGrowthAction(l.growth,{action:'create-goal',intentId:'original-goal',title:'替换'},proof);
 assert(result.ok);assert.equal(result.goal.title,input.title);assert.equal(result.goal.stage,'planned');
 assert.equal(result.autonomousExecutionEnabled,false);assert.equal((await l.store.read()).goals.length,1);
});


test('actual durable store rechecks authorization after temp write immediately before rename',async t=>{
 const home=mkdtempSync(join(tmpdir(),'b29-commit-fence-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 let alive=true,trigger=false,wrote=0;
 const io={...fsp,writeFile:async(...args)=>{await fsp.writeFile(...args);wrote++;if(trigger)alive=false;}};
 const store=createZyStore({home,owner:'owner',io});
 const life=createZyLife({store,chatValidator:id=>({ok:true,sessionId:id})});
 await life.createGoal({title:'existing'});
 trigger=true;
 await assert.rejects(life.createGoal({title:'revoked after temp write',admission:{valid:()=>alive}}),e=>e.code==='zy/owner-intent-revoked');
 assert.equal(wrote,2);assert.equal((await store.read()).goals.length,1);
 assert.deepEqual((await fsp.readdir(store.path.slice(0,store.path.lastIndexOf('/')))).filter(n=>n.endsWith('.tmp')),[]);
});
test('actual Space and Rich atomic rename guard rejects late revocation without returning constructed success',async t=>{
 const home=mkdtempSync(join(tmpdir(),'b29-space-commit-fence-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 let alive=true,trigger=false;
 const io={...fsp,writeFile:async(...args)=>{await fsp.writeFile(...args);if(trigger)alive=false;}};
 const store=createZyStore({home,owner:'owner',io});
 const spaces=createSpaceService({store}),rich=createRichSpaceService({store});
 await spaces.execute({action:'create',title:'existing',requestId:'seed-space'},{actor:'owner'});
 trigger=true;
 await assert.rejects(spaces.execute({action:'create',title:'revoked typed',requestId:'revoked-space'},{actor:'chat',valid:()=>alive}),e=>e.code==='zy/space-forbidden');
 assert.equal((await spaces.list()).spaces.length,1);
 alive=true;
 await assert.rejects(rich.execute({...frozen,action:'create',requestId:'revoked-rich'},{actor:'chat',valid:()=>alive}),e=>e.code==='zy/space-forbidden');
 assert.equal((await spaces.list()).spaces.length,1);
 assert.deepEqual((await fsp.readdir(store.path.slice(0,store.path.lastIndexOf('/')))).filter(n=>n.endsWith('.tmp')),[]);
});


test('actual completed commit followed by owner change keeps terminal receipt but not private result body',async t=>{
 const l=lab(t);let active=true,finish;
 const orig=l.growth.createGoal.bind(l.growth);
 l.growth.createGoal=async(...a)=>{const actual=await orig(...a);active=false;return actual;};
 const p=l.p('帮我建立一个长期目标',{valid:()=>active,resume:noPending,authorize:async()=>({ok:true,requestId:'b29-after-commit',valid:()=>active}),finish:async(_a,r)=>{finish=r;return true;}});
 const response=await runGrowthAction(l.growth,{action:'create-goal',title:'已经实际提交'},p);
 assert.equal(response.code,'owner-turn-ended');assert.equal(response.goal,undefined);
 const goals=(await l.store.read()).goals;assert.equal(goals.length,1);
 assert.deepEqual(finish,{state:'completed',resultId:goals[0].id});
});
