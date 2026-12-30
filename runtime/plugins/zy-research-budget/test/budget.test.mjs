import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBudget, apply } from '../index.mjs';
const day = 86_400_000;
const original = {provider:'legacy-test',model:'legacy-model',reasoningEffort:'off'};
const alternative = {provider:'synthetic-independent',model:'flash',reasoningEffort:'low'};
const another = {provider:'synthetic-second',model:'unrelated',reasoningEffort:'medium'};
function fixture(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zy-budget-synthetic-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  let stamp = Date.UTC(2026, 0, 5, 12);
  const env = {ZY_BUDGET_DIR:dir,ZY_BUDGET_PROVIDER:original.provider,ZY_BUDGET_MODEL:original.model,...extra};
  const start = opts => createBudget({env,now:()=>stamp,...opts});
  return {dir,env,start,now:()=>stamp,advance:ms=>stamp+=ms,setNow:v=>stamp=v,
    read:()=>JSON.parse(fs.readFileSync(path.join(dir,'state.json'),'utf8')),
    seed:v=>fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify(v)),stop:()=>fs.writeFileSync(path.join(dir,'STOP'),'')};
}
const grant = (b, purpose='work-fallback', overrides={}, validate=async ()=>true) => b.update({revision:b.snapshot().revision,action:'grant',purpose,selection:alternative,maxCallsPerDay:2,expiresInDays:3,confirmProviderCap:true,...overrides},validate);
const stream = async it => { const out=[]; for await (const item of it) out.push(item); return out; };

test('implicit old search defaults migrate to free-limited route; independent model scopes unchanged', async t=>{
  const f=fixture(t), b=f.start();
  assert.equal(b.autoModel,false); assert.equal(b.searchProvider,'exa-mcp'); assert.deepEqual(b.searchDefaults,['exa-mcp','tavily-keyless','bing-rss']);
  assert.deepEqual(b.routes('request-parent'),[{provider:'legacy-test',model:'legacy-model',meteredGrant:true,efforts:['off','low','medium','high']}]);
  assert.equal(b.costClass(original),'paid'); assert.equal(b.costClass(alternative),'unknown');
  assert.equal(b.allowChat('x',original), true); assert.equal(b.allowChat('x',alternative),false);
  await grant(b); assert.equal(b.routes('x').length,1);
  const routes=b.routes('x',{purpose:'work-fallback'}); assert.equal(routes.length,2); assert.equal(routes[1].grantId,b.snapshot().grants[0].id);
  assert.deepEqual(routes[1].efforts,['low']); assert.equal(routes[1].meteredGrant,true);
  assert.equal(b.costClass(alternative),'unknown'); assert.equal(b.costClass(alternative,{purpose:'work-fallback'}),'paid');
  assert.equal(b.isAuthorized({...alternative,reasoningEffort:'high'},{purpose:'work-fallback'}),false);
  assert.equal(b.snapshot().verifiedProviderBalance,undefined); assert.equal(b.snapshot().grants[0].verifiedProviderBalance,false);
  assert.equal(b.allowChat('x',alternative),false);
});
test('legacy counter migration preserves totals and rate guard; no unknown windows fabricated',t=>{
  const f=fixture(t);f.seed({searchesTotal:35,tasksTotal:12,reviewsTotal:7,updatedAt:new Date(f.now()-700000).toISOString()});
  const b=f.start();assert.equal(b.reserve('new-request'),true);assert.equal(b.review('task',original),true);assert.equal(b.search('search','bing-rss'),true);
  const data=f.read();assert.equal(data.searchesTotal,36);assert.equal(data.tasksTotal,13);assert.equal(data.reviewsTotal,8);assert.equal(data.schemaVersion,2);
  const restored=f.start();assert.equal(restored.reserve('new-request'),true);assert.equal(f.read().tasksTotal,13);assert.equal(restored.search('next','bing-rss'),false);
});
test('recent legacy migration conservatively holds missing original rolling window',t=>{
  const f=fixture(t);f.seed({searchesTotal:4,tasksTotal:2,reviewsTotal:1,updatedAt:new Date(f.now()).toISOString()});
  const b=f.start();assert.equal(b.reserve('new-request').ok,false);assert.equal(b.search('search','bing-rss'),false);
  f.advance(600001);assert.equal(b.reserve('new-request'),true);assert.equal(f.read().tasksTotal,3);
});
test('reserve is durable idempotent, conflict does not increment and bounded rate survives restart',async t=>{
  const f=fixture(t,{ZY_MAX_TASKS_PER_WINDOW:'2'}),b=f.start();await grant(b);
  const options={purpose:'work-fallback',selection:alternative};
  assert.equal(b.reserve('request-test-1',options),true);assert.equal(b.reserve('request-test-1',options),true);
  assert.equal(b.reserve('request-test-1',{selection:original}).code,'request-conflict');
  const restarted=f.start();assert.equal(restarted.reserve('request-test-1',options),true);
  assert.equal(restarted.reserve('request-test-2'),true);assert.equal(restarted.reserve('request-test-3').code,'rate-limit');assert.equal(f.read().tasksTotal,2);
  f.advance(600001);assert.equal(restarted.reserve('request-test-3'),true);assert.equal(f.read().tasksTotal,3);
});
test('STOP blocks reservation, search, review and call with no counters advanced',async t=>{
  const f=fixture(t),b=f.start();await grant(b);f.stop();
  assert.equal(b.reserve('stopped').code,'stopped');assert.equal(b.review('stopped',original),false);assert.equal(b.search('stopped','bing-rss'),false);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'work-fallback',callId:'stop-call'}),false);assert.equal(b.snapshot().stopped,true);
  const d=f.read();assert.deepEqual([d.searchesTotal,d.tasksTotal,d.reviewsTotal],[0,0,0]);
});
test('corrupt ledger fail closed without erasing bytes; invalid persisted shape rejected', t=>{
  const f=fixture(t), file=path.join(f.dir,'state.json');fs.writeFileSync(file,'not valid json');const b=f.start();
  assert.equal(b.snapshot().available,false);assert.equal(b.reserve('deny').ok,false);assert.equal(b.search('deny','bing-rss'),false);assert.deepEqual(b.routes('x'),[]);assert.equal(fs.readFileSync(file,'utf8'),'not valid json');
  f.seed({searchesTotal:4,tasksTotal:-1,reviewsTotal:3});assert.equal(f.start().snapshot().available,false);
});
test('owner CAS, validation and confirmation; late validation cannot clobber revoke',async t=>{
  const f=fixture(t),b=f.start();await assert.rejects(grant(b,'work-fallback',{confirmProviderCap:false}),{code:'invalid'});
  await assert.rejects(grant(b,'work-fallback',{},async()=>false),{code:'model-unavailable'});
  await assert.rejects(grant(b,'work-fallback',{selection:{...alternative,apiKey:'synthetic-only'}}),{code:'invalid'});
  await grant(b);const id=b.snapshot().grants[0].id;
  let proceed;const pending=grant(b,'work',{selection:another},()=>new Promise(resolve=>{proceed=resolve;}));
  await b.update({revision:1,action:'revoke',grantId:id});proceed(true);
  await assert.rejects(pending,{code:'stale'});assert.equal(b.snapshot().revision,2);assert.equal(b.snapshot().grants[0].status,'revoked');
});
test('separate purposes; call admission caps, duplicate call denial, rollover, renew preserves count',async t=>{
  const f=fixture(t),b=f.start();await grant(b,'work-fallback');await grant(b,'growth');
  const opt={selection:alternative,purpose:'work-fallback'};
  assert.equal(b.authorizeCall({...opt,callId:'call-a'}),true);assert.equal(b.authorizeCall({...opt,callId:'call-a'}),false);
  assert.equal(b.authorizeCall({...opt,callId:'call-b'}),true);assert.equal(b.authorizeCall({...opt,callId:'call-c'}),false);
  assert.equal(b.routes('child',{purpose:'work-fallback'}).length,1);assert.equal(b.authorizeCall({selection:alternative,purpose:'work',callId:'not-work'}),false);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',callId:'growth-one'}),true);
  await grant(b,'work-fallback',{maxCallsPerDay:2});assert.equal(b.authorizeCall({...opt,callId:'call-c'}),false);
  f.advance(day);const restarted=f.start();assert.equal(restarted.authorizeCall({...opt,callId:'call-a'}),false);assert.equal(restarted.authorizeCall({...opt,callId:'call-c'}),true);
  assert.equal(restarted.snapshot().grants.find(g=>g.purpose==='work-fallback').callsToday,1);
  f.setNow(f.now()-day);assert.equal(restarted.authorizeCall({...opt,callId:'rollback'}),false);
});
test('revoked and expired grants are not routes, reservations or calls',async t=>{
  const f=fixture(t),b=f.start();await grant(b,'work-fallback',{expiresInDays:1});
  const snap=b.snapshot();await b.update({revision:snap.revision,action:'revoke',grantId:snap.grants[0].id});
  assert.equal(b.authorizeCall({selection:alternative,purpose:'work-fallback'}),false);
  assert.equal(b.reserve('deny',{selection:alternative,purpose:'work-fallback'}).code,'route-revoked');
  await grant(b,'work-fallback',{expiresInDays:1});f.advance(day);assert.equal(b.snapshot().grants[0].status,'expired');assert.equal(b.routes('x',{purpose:'work-fallback'}).length,1);
});
test('bind only accepts an exact persisted reservation+current grant; legacy stays unbound',async t=>{
  const f=fixture(t),b=f.start();await grant(b);
  const x={requestId:'budget-task',sessionId:'session-test',promptRequestId:'native-prompt',selection:alternative,purpose:'work-fallback'};
  assert.equal(b.bindSession(x),false);assert.equal(b.reserve(x.requestId,{selection:x.selection,purpose:x.purpose}),true);assert.equal(b.bindSession(x),true);
  assert.equal(b.bindSession({...x,sessionId:'another-session'}),false);assert.equal(b.bindSession({...x,purpose:'growth'}),false);
  const restarted=f.start();assert.equal(restarted.binding(x.sessionId).promptRequestId,x.promptRequestId);
  assert.equal(restarted.bindSession({...x,sessionId:'legacy-session',selection:original}),true);assert.equal(restarted.binding('legacy-session'),null);
  assert.equal(restarted.claimSession(x.sessionId,10),true);assert.equal(restarted.claimSession(x.sessionId,11),false);assert.equal(restarted.releaseSession(x.sessionId),true);assert.equal(restarted.binding(x.sessionId),null);
});
function hooks() {
  const services=new Map(),events=new Map();return { services, get:k=>services.get(k),provide:(k,v)=>services.set(k,v),on:(k,fn)=>events.set(k,fn),emit:(k,...args)=>events.get(k)(...args), events };
}
const user=(rpcId)=>({source:{kind:'user',principal:{kind:'owner'},rpcId}});
const agent={id:'bound-session',session:{id:'bound-session'}};
const options={sessionId:agent.id,provider:alternative.provider,model:alternative.model,reasoningEffort:alternative.reasoningEffort};
const fakeNext=async function*(){yield 'provider-called';};
test('real hook shape only guards bound automatic session; actual claim, exact model and recheck revoke',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now});await grant(b);
  const x={requestId:'controlled-request',sessionId:agent.id,promptRequestId:'actual-prompt',selection:alternative,purpose:'work-fallback'};
  assert.equal(b.reserve(x.requestId,{selection:x.selection,purpose:x.purpose}),true);assert.equal(b.bindSession(x),true);
  const invoke=(opts=options)=>stream(h.emit('llm/stream',opts,fakeNext));
  await assert.rejects(invoke(),{code:'model-budget-denied'});
  h.emit('agent/inbox/claimed',{agent,message:user(x.promptRequestId),turn:1});
  await assert.rejects(invoke({...options,model:'wrong-model'}),{code:'model-budget-denied'});assert.deepEqual(await invoke(),['provider-called']);
  const waiting=h.emit('llm/stream',options,fakeNext);await b.update({revision:b.snapshot().revision,action:'revoke',grantId:b.snapshot().grants[0].id});
  await assert.rejects(stream(waiting),{code:'model-budget-denied'});assert.equal(b.snapshot().grants[0].callsToday,1);
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:1}});assert.equal(b.binding(agent.id),null);
  assert.deepEqual(await invoke({...options,sessionId:'manual-other-session'}),['provider-called']);
});
test('missing binding lookup denies managed auto, allows terminal real manual owner turn only',async t=>{
  const f=fixture(t),h=hooks();h.provide('zyResearchBudgetSessionLookup',async id=>id===agent.id?{managed:true,promptRequestId:'old-native',terminal:true}:null);apply(h,{env:f.env,now:f.now});
  const invoke=()=>stream(h.emit('llm/stream',options,fakeNext));
  await assert.rejects(invoke(),{code:'budget-binding-unavailable'});
  h.emit('agent/inbox/claimed',{agent,message:user('old-native'),turn:2});await assert.rejects(invoke(),{code:'budget-binding-unavailable'});
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:2}});
  h.emit('agent/inbox/claimed',{agent,message:user('new-owner'),turn:3});assert.deepEqual(await invoke(),['provider-called']);
  h.emit('agent/inbox/claimed',{agent,message:user('old-native'),turn:3});await assert.rejects(invoke(),{code:'budget-binding-unavailable'});
});
test('separate real manual turn is not blocked by stale active binding, original pending is preserved',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now});await grant(b);
  const x={requestId:'controlled-request',sessionId:agent.id,promptRequestId:'actual-prompt',selection:alternative,purpose:'work-fallback'};
  b.reserve(x.requestId,{selection:x.selection,purpose:x.purpose});b.bindSession(x);
  h.emit('agent/inbox/claimed',{agent,message:user('unrelated-owner'),turn:5});
  assert.deepEqual(await stream(h.emit('llm/stream',options,fakeNext)),['provider-called']);assert.equal(b.snapshot().grants[0].callsToday,0);
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:5}});assert.equal(b.binding(agent.id).turn,null);
  h.emit('agent/inbox/claimed',{agent,message:user('actual-prompt'),turn:6});assert.deepEqual(await stream(h.emit('llm/stream',options,fakeNext)),['provider-called']);assert.equal(b.snapshot().grants[0].callsToday,1);
});
test('atomic unknown-write failure disables service, restart reconciles same reserved id',t=>{
  const f=fixture(t),io={...fs,renameSync(from,to){fs.renameSync(from,to);throw Error('synthetic lost acknowledgement');}};
  const b=f.start({io});assert.equal(b.reserve('unknown-reserve').ok,false);assert.equal(b.snapshot().available,false);assert.equal(b.reserve('unknown-reserve').ok,false);
  const restarted=f.start();assert.equal(restarted.reserve('unknown-reserve'),true);assert.equal(f.read().tasksTotal,1);
});
test('native catalog fast path: unrelated and Chat presets do not read the task index',async t=>{
  const f=fixture(t),h=hooks();let lookups=0;
  h.provide('agents',{get:id=>({session:{id}})});h.provide('agentPresets',{presetForSession:()=> 'dsh-go-companion'});
  h.provide('zyResearchBudgetSessionLookup',async()=>{lookups++;return null;});
  const b=apply(h,{env:f.env,now:f.now});assert.deepEqual(b.snapshot().totals,{searchesTotal:0,tasksTotal:0,reviewsTotal:0});
  assert.deepEqual(await stream(h.emit('llm/stream',options,fakeNext)),['provider-called']);assert.equal(lookups,0);
});
test('damaged state and missing lookup refuse a real derived automatic prompt, not a manual RPC',async t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.dir,'state.json'),'broken');const h=hooks();
  const b=apply(h,{env:f.env,now:f.now});assert.equal(b.snapshot().available,false);assert.equal(b.snapshot().totals.tasksTotal,null);
  const invoke=()=>stream(h.emit('llm/stream',options,fakeNext));
  h.emit('agent/inbox/claimed',{agent,message:user('manual-rpc'),turn:1});assert.deepEqual(await invoke(),['provider-called']);
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:1}});
  h.emit('agent/inbox/claimed',{agent,message:user('muse-1234567890123456789012-p'),turn:2});await assert.rejects(invoke(),{code:'budget-binding-unavailable'});
});
test('known metered classification survives revoked/exhausted approval; capacity explicit',async t=>{
  const f=fixture(t),b=f.start();await grant(b,'growth',{maxCallsPerDay:1});
  const id=b.snapshot().grants[0].id;assert.equal(b.costClass(alternative),'paid');assert.equal(b.isAuthorized(alternative,{purpose:'growth'}),true);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',callId:'meter'}),true);
  assert.equal(b.isAuthorized(alternative,{purpose:'growth'}),false);assert.equal(b.costClass(alternative),'paid');
  await b.update({revision:b.snapshot().revision,action:'revoke',grantId:id});assert.equal(b.costClass(alternative),'paid');assert.equal(b.isAuthorized(alternative,{purpose:'growth'}),false);
  assert.equal(b.costClass(alternative,{purpose:'work'}),'unknown');assert.equal(b.snapshot().capacity.grantsUsed,1);assert.equal(b.snapshot().capacity.callAdmissionsUsed,1);
});
test('standalone exported entry and clean portable default data path',async t=>{
  const f=fixture(t);const root=path.join(f.dir,'isolated-home');const b=createBudget({env:{DSH_HOME:root},now:f.now});
  assert.equal(b.reserve('portable-request'),true);assert.equal(fs.existsSync(path.join(root,'budget-live','state.json')),true);
  const metadata=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8'));assert.equal(metadata.private,true);assert.equal(metadata.main,'index.mjs');
  const plugin=await import(new URL('../'+metadata.main,import.meta.url));assert.equal(typeof plugin.apply,'function');assert.equal(typeof plugin.createBudget,'function');
});

test('native default standard Work may bind one current exact grant after selection-less reservation',async t=>{
  const f=fixture(t),b=f.start();await grant(b,'work');await grant(b,'work',{selection:another});
  const x={requestId:'late-request',sessionId:'native-default-session',promptRequestId:'native-default-prompt',selection:alternative,purpose:'work'};
  assert.equal(b.reserve(x.requestId),true);assert.equal(b.bindSession(x),true);assert.equal(b.bindSession(x),true);
  assert.equal(b.reserve(x.requestId),true);assert.equal(b.reserve(x.requestId,{selection:alternative}),true);
  assert.equal(b.reserve(x.requestId,{selection:another}).code,'request-conflict');
  assert.equal(b.reserve(x.requestId,{purpose:'growth'}).code,'request-conflict');
  assert.equal(b.bindSession({...x,sessionId:'different'}),false);assert.equal(b.bindSession({...x,selection:another}),false);
  assert.equal(f.read().tasksTotal,1);
  const restored=f.start();assert.equal(restored.reserve(x.requestId),true);
  assert.equal(restored.binding(x.sessionId).grantId,b.snapshot().grants[0].id);
  assert.equal(restored.releaseSession(x.sessionId),true);
  assert.equal(restored.bindSession({...x,sessionId:'different-after-release'}),false);
  assert.equal(restored.bindSession(x),false);assert.equal(restored.bindSession({...x,selection:original}),false);
  await restored.update({revision:restored.snapshot().revision,action:'revoke',grantId:b.snapshot().grants[0].id});
  assert.equal(restored.reserve(x.requestId).code,'route-revoked');assert.equal(f.read().tasksTotal,1);
});
test('late binding rejects missing reservation, unsupported scope, unauthorized route and legacy reassignment',async t=>{
  const f=fixture(t),b=f.start();await grant(b,'growth');await grant(b,'work-fallback');await grant(b,'work');
  const x={requestId:'missing',sessionId:'native-session',promptRequestId:'native-prompt',selection:alternative,purpose:'work'};
  assert.equal(b.bindSession(x),false);
  for(const purpose of ['growth','work-fallback']){
    const req={...x,requestId:'req-'+purpose,purpose};
    assert.equal(b.reserve(req.requestId,{purpose}),true);assert.equal(b.bindSession(req),false);
  }
  assert.equal(b.reserve(x.requestId),true);
  assert.equal(b.bindSession({...x,sessionId:''}),false);assert.equal(b.bindSession({...x,selection:another}),false);
  assert.equal(b.bindSession({...x,selection:original}),true);assert.equal(b.binding(x.sessionId),null);
  assert.equal(b.bindSession(x),false);assert.equal(f.start().bindSession(x),false);
  assert.equal(b.reserve(x.requestId),true);assert.equal(f.read().tasksTotal,3);
});

test('exact hook denial survives release/restart and later admitted call clears stale evidence',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now});await grant(b,'work');
  const x={requestId:'pro-denial',sessionId:agent.id,promptRequestId:'native-pro-prompt',selection:alternative,purpose:'work'};
  assert.equal(b.reserve(x.requestId),true);assert.equal(b.bindSession(x),true);
  const invoke=(opts=options)=>stream(h.emit('llm/stream',opts,fakeNext));
  await assert.rejects(invoke(),{code:'model-budget-denied'});
  assert.equal(b.denial(x.requestId,x.sessionId).code,'binding-unverified');
  h.emit('agent/inbox/claimed',{agent,message:user(x.promptRequestId),turn:1});
  await assert.rejects(invoke({...options,model:'bad-model'}),{code:'model-budget-denied'});
  assert.equal(b.denial(x.requestId,x.sessionId).code,'selection-mismatch');
  assert.deepEqual(await invoke(),['provider-called']);assert.equal(b.denial(x.requestId,x.sessionId),null);
  const grantId=b.snapshot().grants[0].id;
  await b.update({revision:b.snapshot().revision,action:'revoke',grantId});
  assert.equal(b.denial(x.requestId,x.sessionId),null); // state alone not evidence
  await assert.rejects(invoke(),{code:'model-budget-denied'});
  const d=b.denial(x.requestId,x.sessionId);assert.equal(d.code,'grant-revoked');assert.equal(d.at,f.now());
  assert.equal(b.denial(x.requestId,'other-session'),null);assert.equal(b.denial('other-request',x.sessionId),null);
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:1}});
  assert.deepEqual(f.start().denial(x.requestId,x.sessionId),d);assert.equal(b.snapshot().grants[0].callsToday,1);
});
test('hook records actual daily cap, expired grant and STOP before any upstream send',async t=>{
  for(const code of ['daily-limit','grant-expired','stopped']){
    const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now});await grant(b,'work',{maxCallsPerDay:1,expiresInDays:1});
    const x={requestId:'deny-'+code,sessionId:agent.id,promptRequestId:'native-pro-prompt',selection:alternative,purpose:'work'};
    assert.equal(b.reserve(x.requestId),true);assert.equal(b.bindSession(x),true);
    h.emit('agent/inbox/claimed',{agent,message:user(x.promptRequestId),turn:1});
    let sent=0;
    const invoke=()=>stream(h.emit('llm/stream',options,async function*(){sent++;yield 'provider-called';}));
    if(code==='daily-limit')assert.deepEqual(await invoke(),['provider-called']);
    else if(code==='grant-expired') f.advance(day);
    else f.stop();
    assert.equal(b.denial(x.requestId,x.sessionId),null);
    await assert.rejects(invoke(),{code:'model-budget-denied'});
    assert.equal(b.denial(x.requestId,x.sessionId).code,code);assert.equal(sent,code==='daily-limit'?1:0);
  }
});

const reviewId=n=>'zy-review-00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const reviewRow=(n,purpose='growth',selection=alternative)=>({reviewId:reviewId(n),requestId:'review-request-'+n,taskId:'review-task-'+n,selection,purpose});
const preflight=(b,row,sessionId=agent.id)=>b.review(row.taskId,row.selection,{purpose:row.purpose,requestId:row.requestId,reviewId:row.reviewId,sessionId});
const noticeClaim=(h,row,turn=1,source={kind:'plugin:dsh-go-bridge',plugin:'dsh-go-bridge',form:'notice'})=>h.emit('agent/inbox/claimed',{agent,message:{id:row.reviewId,source},turn});
const reviewLookup=(h,rows)=>h.provide('zyResearchBudgetReviewLookup',(id,ids)=>id===agent.id?rows.filter(row=>ids.includes(row.reviewId)):[]);
const reviewInvoke=(h,opts=options)=>stream(h.emit('llm/stream',opts,fakeNext));

test('native review pre-admission is scoped and idempotent across restart, no physical charge',async t=>{
  const f=fixture(t),b=f.start(),row=reviewRow(1);
  assert.equal(b.nativeReviewBudget,true);
  await grant(b,'work-fallback');assert.equal(preflight(b,row),false);assert.equal(preflight(b,{...row,purpose:'work-fallback'}),false);
  await grant(b,'growth');assert.equal(preflight(b,row),true);assert.equal(preflight(b,row),true);
  assert.equal(preflight(b,{...row,taskId:'other'}),false);assert.equal(preflight(b,row,'wrong-session'),false);
  assert.equal(preflight(f.start(),row),true);assert.equal(f.read().reviewsTotal,1);
  assert.equal(b.snapshot().grants.find(g=>g.purpose==='growth').callsToday,0);
  assert.equal(b.snapshot().capacity.reviewAdmissionsUsed,1);assert.equal(b.review(row.taskId,alternative),false);
  assert.equal(b.review(row.taskId,original),true);assert.equal(f.read().reviewsTotal,2);
});
test('coalesced native growth notices consume one physical call per stream, not per task',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now}),a=reviewRow(1),c=reviewRow(2);
  await grant(b,'growth');assert.equal(preflight(b,a),true);assert.equal(preflight(b,c),true);
  reviewLookup(h,[c,a]);noticeClaim(h,c);noticeClaim(h,a);noticeClaim(h,a);
  assert.equal(b.snapshot().grants[0].callsToday,0);
  assert.deepEqual(await reviewInvoke(h),['provider-called']);
  assert.deepEqual(await reviewInvoke(h),['provider-called']);
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  assert.equal(b.snapshot().grants[0].callsToday,2);assert.equal(b.snapshot().totals.reviewsTotal,2);
  assert.equal(b.binding(agent.id),null);
});
test('coalesced distinct purposes must all be approved; stable first notice consumes one call',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now}),a=reviewRow(1,'growth'),c=reviewRow(2,'work');
  await grant(b,'growth');await grant(b,'work');
  assert.equal(preflight(b,a),true);assert.equal(preflight(b,c),true);
  reviewLookup(h,[c,a]);noticeClaim(h,c);noticeClaim(h,a);
  assert.deepEqual(await reviewInvoke(h),['provider-called']);
  assert.deepEqual(b.snapshot().grants.map(g=>[g.purpose,g.callsToday]),[['growth',1],['work',0]]);
  await b.update({revision:b.snapshot().revision,action:'revoke',grantId:b.snapshot().grants.find(g=>g.purpose==='work').id});
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  assert.equal(b.snapshot().grants[0].callsToday,1);
});
test('missing, partial, forged, changed model or invalid source cannot send an automatic review',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now}),a=reviewRow(1),c=reviewRow(2);
  await grant(b,'growth');assert.equal(preflight(b,a),true);
  noticeClaim(h,a);
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'}); // lookup missing
  reviewLookup(h,[]);await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  reviewLookup(h,[{...a,requestId:'forged'}]);await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  reviewLookup(h,[a]);await assert.rejects(reviewInvoke(h,{...options,reasoningEffort:'high'}),{code:'model-budget-denied'});
  noticeClaim(h,c);reviewLookup(h,[a,c]);await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'}); // c was never admitted
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:1}});
  noticeClaim(h,a,2,{kind:'plugin:dsh-go-bridge',plugin:'dsh-go-bridge',form:'tool'});
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:2}});
  noticeClaim(h,a,3);reviewLookup(h,[a]);await assert.rejects(reviewInvoke(h,{...options,model:'switched'}),{code:'model-budget-denied'});
  assert.equal(b.snapshot().grants[0].callsToday,0);
});
test('review rechecks STOP, expiry and grant revocation at actual stream iteration',async t=>{
  for(const reason of ['STOP','expire','revoke']){
    const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now}),a=reviewRow(1);
    await grant(b,'growth',{expiresInDays:1});assert.equal(preflight(b,a),true);reviewLookup(h,[a]);noticeClaim(h,a);
    const pending=h.emit('llm/stream',options,fakeNext);
    if(reason==='STOP')f.stop();else if(reason==='expire')f.advance(day);
    else await b.update({revision:b.snapshot().revision,action:'revoke',grantId:b.snapshot().grants[0].id});
    await assert.rejects(stream(pending),{code:'model-budget-denied'});assert.equal(b.snapshot().grants[0].callsToday,0);
  }
});
test('ordinary owner Chat and real mixed owner turn do not inherit revoked automatic review budget',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now}),a=reviewRow(1);
  await grant(b,'growth');assert.equal(preflight(b,a),true);noticeClaim(h,a);reviewLookup(h,[a]);
  await b.update({revision:b.snapshot().revision,action:'revoke',grantId:b.snapshot().grants[0].id});
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  h.emit('agent/inbox/claimed',{agent,message:user('muse-1234567890123456789012-p'),turn:1});
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  h.emit('agent/inbox/claimed',{agent,message:user('real-owner-message'),turn:1});
  assert.deepEqual(await reviewInvoke(h),['provider-called']);assert.equal(b.snapshot().grants[0].callsToday,0);
  h.emit('session/event',agent.session,{type:'turn/end',data:{turn:1}});
  h.emit('agent/inbox/claimed',{agent,message:{...user('manual-next'),content:[{text:a.reviewId}]},turn:2});
  assert.deepEqual(await reviewInvoke(h),['provider-called']);assert.equal(b.snapshot().grants[0].callsToday,0);
});
test('legacy formula review may adjust known effort on exact legacy model, not switch model or unapproved effort',async t=>{
  const f=fixture(t),h=hooks(),b=apply(h,{env:f.env,now:f.now}),a=reviewRow(1,'work',original);
  assert.equal(preflight(b,a),true);noticeClaim(h,a);reviewLookup(h,[a]);
  const legacyOptions={sessionId:agent.id,...original,reasoningEffort:'high'};
  assert.deepEqual(await reviewInvoke(h,legacyOptions),['provider-called']);
  await assert.rejects(reviewInvoke(h,{...legacyOptions,reasoningEffort:'unexpected'}),{code:'model-budget-denied'});
  await assert.rejects(reviewInvoke(h,{...legacyOptions,model:'different'}),{code:'model-budget-denied'});
  f.stop();await assert.rejects(reviewInvoke(h,legacyOptions),{code:'model-budget-denied'});
  assert.equal(b.snapshot().totals.reviewsTotal,1);assert.equal(b.snapshot().capacity.callAdmissionsUsed,0);
});
test('old v2 ledger migration leaves no authority for an unadmitted native review after restart',async t=>{
  const f=fixture(t),b=f.start(),a=reviewRow(1);
  await grant(b,'growth');const old=f.read();delete old.reviewAdmissions;f.seed(old);
  const h=hooks(),restored=apply(h,{env:f.env,now:f.now});noticeClaim(h,a);reviewLookup(h,[a]);
  await assert.rejects(reviewInvoke(h),{code:'model-budget-denied'});
  assert.equal(preflight(restored,a),true);assert.deepEqual(await reviewInvoke(h),['provider-called']);
  assert.equal(restored.snapshot().grants[0].callsToday,1);
});


test('multiple independently authorized efforts for one model and purpose have separate counters and revocation',async t=>{
  const f=fixture(t),b=f.start(),high={...alternative,reasoningEffort:'high'};
  await grant(b,'work',{maxCallsPerDay:1});await grant(b,'work',{selection:high,maxCallsPerDay:2});
  const routes=b.routes('task',{purpose:'work'});
  assert.deepEqual(routes.slice(1).map(r=>r.efforts),[['low'],['high']]);
  assert.equal(b.isAuthorized(alternative,{purpose:'work'}),true);assert.equal(b.isAuthorized(high,{purpose:'work'}),true);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'work',callId:'low-one'}),true);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'work',callId:'low-two'}),false);
  assert.equal(b.authorizeCall({selection:high,purpose:'work',callId:'high-one'}),true);
  await b.update({revision:b.snapshot().revision,action:'revoke',grantId:b.snapshot().grants.find(g=>g.selection.reasoningEffort==='low').id});
  assert.equal(b.isAuthorized(alternative,{purpose:'work'}),false);assert.equal(b.isAuthorized(high,{purpose:'work'}),true);
  assert.equal(b.authorizeCall({selection:high,purpose:'work',callId:'high-two'}),true);
  assert.deepEqual(f.start().snapshot().grants.map(g=>[g.selection.reasoningEffort,g.callsToday,g.status]),[['low',1,'revoked'],['high',2,'approved']]);
});

test('complete Feed pipeline refuses a three-call plan with only two authorized calls, without spending', async t=>{
  const f=fixture(t),b=f.start();await grant(b,'growth',{maxCallsPerDay:5});
  for(let i=0;i<3;i++) assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',callId:'old-'+i}),true);
  const p=b.growthPreflight({selection:alternative,requiredCalls:3});
  assert.equal(p.ok,false);assert.equal(p.code,'daily-limit');assert.equal(p.remainingCalls,2);
  assert.equal(p.resetAt,new Date(Date.UTC(2026,0,6)).toISOString());assert.equal(p.resetTimezone,'UTC');
  assert.equal(b.reserveGrowthCalls({selection:alternative,runId:'feed-3',requiredCalls:3}).ok,false);
  assert.equal(b.snapshot().grants[0].callsToday,3);assert.equal(Object.keys(f.read().growthBatches).length,0);
  assert.equal(b.reserveGrowthCalls({selection:alternative,runId:'feed-2',requiredCalls:2}).ok,true);
  assert.equal(b.growthPreflight({selection:alternative,requiredCalls:1}).remainingCalls,0);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',callId:'other-stage'}),false);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',callId:'plan',growthRunId:'feed-2'}),true);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',callId:'plan',growthRunId:'feed-2'}),false);
  assert.deepEqual(b.releaseGrowthCalls({selection:alternative,runId:'feed-2'}),{ok:true,consumedCalls:1,releasedCalls:1});
  assert.equal(b.growthPreflight({selection:alternative,requiredCalls:1}).remainingCalls,1);
  assert.equal(b.snapshot().grants[0].callsToday,4);
  assert.equal(f.start().growthPreflight({selection:alternative,requiredCalls:1}).remainingCalls,1);
});
test('growth reservation is durable across restart, competing calls blocked; consumed run may not replay',async t=>{
  const f=fixture(t);let b=f.start();await grant(b,'growth',{maxCallsPerDay:3});
  const input={selection:alternative,runId:'full-feed',requiredCalls:3};assert(b.reserveGrowthCalls(input).ok);assert(b.reserveGrowthCalls(input).ok);
  assert.equal(b.reserveGrowthCalls({...input,runId:'other'}).ok,false);
  b=f.start();assert.equal(b.growthPreflight({selection:alternative,requiredCalls:1}).remainingCalls,0);
  const call={selection:alternative,purpose:'growth',growthRunId:input.runId};
  assert(b.authorizeCall({...call,callId:'plan'}));assert.equal(b.reserveGrowthCalls(input).ok,false);
  assert(b.authorizeCall({...call,callId:'refine'}));assert(b.authorizeCall({...call,callId:'compose'}));
  assert.equal(b.authorizeCall({...call,callId:'overflow'}),false);
  assert.deepEqual(b.releaseGrowthCalls(input),{ok:true,consumedCalls:3,releasedCalls:0});assert.equal(b.snapshot().grants[0].callsToday,3);
});
test('revoke, regrant, expiry, UTC reset and wrong model cannot reuse a growth reservation',async t=>{
  const f=fixture(t);const b=f.start();await grant(b,'growth',{maxCallsPerDay:5});
  const r={selection:alternative,runId:'old-r',requiredCalls:3};assert(b.reserveGrowthCalls(r).ok);
  const call={selection:alternative,purpose:'growth',growthRunId:r.runId,callId:'plan'};
  assert.equal(b.authorizeCall({...call,selection:another}),false);
  const id=b.snapshot().grants[0].id;await b.update({action:'revoke',revision:b.snapshot().revision,grantId:id});assert.equal(b.authorizeCall(call),false);
  await grant(b,'growth',{maxCallsPerDay:5});assert.equal(b.authorizeCall(call),false);
  const late={...r,runId:'late'};assert(b.reserveGrowthCalls(late).ok);
  f.setNow(Date.UTC(2026,0,6,0,0,1));assert.equal(b.authorizeCall({...call,growthRunId:'late'}),false);
  assert.equal(b.growthPreflight({selection:alternative,requiredCalls:3}).remainingCalls,5);
  assert(b.reserveGrowthCalls({...r,runId:'next-day'}).ok);f.stop();assert.equal(b.authorizeCall({...call,growthRunId:'next-day'}),false);
  assert.equal(b.releaseGrowthCalls({...r,runId:'next-day'}).ok,true);
});
test('legacy route is still metered with unknown provider cap, batch count bounded and STOP honored',t=>{
 const f=fixture(t),b=f.start(),r={selection:original,runId:'legacy-feed',requiredCalls:2};
 assert.equal(b.growthPreflight(r).legacyRoute,true);assert.equal(b.growthPreflight(r).remainingCalls,null);assert.equal(b.growthPreflight(r).costClass,'paid');
 assert(b.reserveGrowthCalls(r).ok);const call={selection:original,purpose:'growth',growthRunId:r.runId};
 assert(b.authorizeCall({...call,callId:'first'}));assert.equal(b.authorizeCall({...call,callId:'first'}),false);
 assert(b.authorizeCall({...call,callId:'second'}));assert.equal(b.authorizeCall({...call,callId:'third'}),false);
 assert.deepEqual(b.releaseGrowthCalls(r),{ok:true,consumedCalls:2,releasedCalls:0});
});

test('lost durable growth reservation acknowledgement stops further sends; restart does not invent a debit',async t=>{
  const f=fixture(t);let b=f.start();await grant(b,'growth',{maxCallsPerDay:3});
  const io={...fs,renameSync(from,to){fs.renameSync(from,to);throw Error('synthetic lost acknowledgement');}};
  b=f.start({io});const r={selection:alternative,runId:'unconfirmed-reservation',requiredCalls:3};
  const rejected=b.reserveGrowthCalls(r);assert.equal(rejected.ok,false);assert.equal(rejected.code,'reservation-unconfirmed');
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',growthRunId:r.runId,callId:'unsent'}),false);
  b=f.start();assert.equal(b.snapshot().grants[0].callsToday,0);assert.equal(b.growthPreflight({selection:alternative,requiredCalls:1}).remainingCalls,0);
  f.advance(15*60_000+1);assert.equal(b.growthPreflight({selection:alternative,requiredCalls:3}).remainingCalls,3);
  assert.equal(b.authorizeCall({selection:alternative,purpose:'growth',growthRunId:r.runId,callId:'late'}),false);
});
