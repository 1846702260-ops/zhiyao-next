import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import { createZyLife, ROOT } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import { createZyLifeRoutes } from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';
import { buildIdeaSignalFingerprint } from '../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';

const start = Date.parse('2026-12-29T02:00:00.000Z');
const day = 86400e3;
const caps = ['chat','work','goals'].map(id=>({id,available:true}));
const scores = n=>({personalRelevance:n,expectedBenefit:n,timeliness:n,novelty:n,goalAlignment:n,uncertainty:0,attentionCost:0});
function idea(goal, label, props={}) {
  return {title:`整理${label}的具体验收方案`, description:`针对${label}逐项核对，给出能直接采用的验收清单。`,
    proposalType:'work',category:label,topic:label,deliverable:`${label}验收清单`,firstStep:`检查${label}的现有事实`,
    whyNow:'当前还有实际待确认工作',whyRelevant:'主人正在跟进这个任务',constraints:['只读核实'],
    requiredCapabilities:['work'],evidenceRefs:[{kind:'goal',id:goal}],feasibility:'ready',scores:scores(.5), ...props};
}
function article(id, date, revision=1, extra={}) {
  const url=`https://example.org/news/${id}/${revision}`;
  return {title:`${id} 研发进展第${revision}次`,summary:`${id}的可核实进展第${revision}次；正文事实。`,whyCreated:'与主人关注的研究主题有关。',
    source:{url,publishedAt:date},eventAt:date,verification:'verified',evidence:[{ref:url,quote:`${id} distinct verified development ${revision}`,
      fingerprint:Buffer.from(id+String(revision)).toString('hex').padEnd(64,'0').slice(0,64),fetchedAt:new Date(start).toISOString(),publishedAt:date,official:true}],
    entity:id,topic:id,newProgress:revision>1,valueScore:.8,...extra};
}
async function fixture(t) {
  const home=await mkdtemp(join(tmpdir(),'zy-discovery-quality-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  let now=start, proposals=[], articles=[], calls=0, feedCalls=0, units=1, feedUnits=2, pending=null, provider='free-test';
  let lastModelInput;
  const makeStore=()=>createZyStore({home,owner:'a1-synthetic',now:()=>now});
  let store=makeStore();
  const makeLife=()=>createZyLife({
    store, now:()=>now,
    ideaCapabilities:caps,
    signalProbe:async()=>({chat:{available:false,items:[]},memory:{available:false,refs:[],memories:[]},chatFingerprint:'unavailable',memoryFingerprint:'unavailable'}),
    modelInspector: {async inspect(selection){return {configured:true,available:true,costClass:'free',selection};}},
    ideaGenerator:async input=>{
      calls++; lastModelInput=input;
      if(pending)await pending;
      return {proposals,usage:{calls:units},budgetUsed:units};
    },
    generator:async()=>{feedCalls++;return {items:articles,budgetUsed:2,usage:{calls:feedUnits},sourceOps:{checks:[{url:'https://example.org/source-a1',kind:'rss',ok:true}]}};},
  });
  let life=makeLife();
  await life.updateSchedule({growthModelSelection:{provider,model:'mock'},budget:{maxModelUnitsPerDay:60},
    mode:'custom',custom:{intervalMinutes:60,maxRunsPerDay:20,maxItemsPerRun:5},timeWindow:{startHour:0,endHour:24},ideas:{enabled:true,refreshMinutes:360}});
  const server=createServer(async(req,res)=>{
    const route=createZyLifeRoutes({get:()=>undefined},{service:life,tickIntervalMs:0,
      send:(res,status,payload)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(payload));},
      readBody:async(req,max)=>{const chunks=[];let n=0;for await(const chunk of req){n+=chunk.length;if(n>max)throw Object.assign(new Error('too large'),{status:413});chunks.push(chunk);}return Buffer.concat(chunks);}});
    const url=new URL(req.url,'http://127.0.0.1');
    if(!await route.handle(req,res,url.pathname,url))res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
  const call=async(method,path,body,expected=200)=>{
    const response=await fetch(`http://127.0.0.1:${server.address().port}${ROOT}${path}`,{method,headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const doc=await response.json();assert.equal(response.status,expected,JSON.stringify(doc));return doc;
  };
  return {call, get life(){return life;}, get store(){return store;},get calls(){return calls;},get feedCalls(){return feedCalls;}, get now(){return now;},
    get modelInput(){return lastModelInput;},
    proposals(v){proposals=v;},articles(v){articles=v;},units(v){units=v;},feedUnits(v){feedUnits=v;},pause(p){pending=p;},
    advance(ms){now+=ms;}, async due(){await store.mutate(d=>{d.schedule.nextRunAt=new Date(now-1000).toISOString();});},
    async restart(){store=makeStore();life=makeLife();},
    async model(p){provider=p;await life.updateSchedule({growthModelSelection:{provider,model:'mock'}});},
  };
}
async function goal(f,label) {
  return (await f.life.createGoal({title:label,nextStep:'核查材料'})).goal.id;
}

test('A1 HTTP: fill visible idea slots after rejected and existing proposals; highest eligible wins and replay is stable',async t=>{
  const f=await fixture(t), g1=await goal(f,'拒绝主题'),g2=await goal(f,'已有主题'),g3=await goal(f,'有效主题'),g4=await goal(f,'备选主题');
  const rejected=idea(g1,'拒绝主题',{scores:scores(1)}),duplicate=idea(g2,'已有主题',{scores:scores(.9)});
  f.proposals([rejected,duplicate]);
  const seed=await f.call('POST','/ideas/generate',{requestId:'seed',maxItems:2},201);
  const rejectId=seed.ideas.find(i=>i.topic==='拒绝主题').id;
  await f.call('POST',`/ideas/${rejectId}/feedback`,{action:'not-interested',scope:'topic'});
  f.proposals([rejected,duplicate,idea(g4,'备选主题',{scores:scores(.5)}),idea(g3,'有效主题',{scores:scores(.8)})]);
  const result=await f.call('POST','/ideas/generate',{requestId:'filtered',maxItems:1},201);
  assert.deepEqual(result.ideas.map(i=>i.topic),['有效主题']);
  assert.equal(result.run.suppressed,1);assert.equal(result.run.duplicates,1);assert.equal(result.run.produced,1);
  assert.equal(result.run.filtered['over-limit'],1);
  const calls=f.calls;await f.restart();
  const replay=await f.call('POST','/ideas/generate',{requestId:'filtered',maxItems:1});
  assert.equal(f.calls,calls);assert.equal(replay.run.id,result.run.id);
  assert.deepEqual(replay.ideas.map(i=>i.id),result.ideas.map(i=>i.id));
});

test('A1 autonomous paraphrase is not a new alert; new evidence refreshes the same card, version and expiry after restart',async t=>{
  const f=await fixture(t), gid=await goal(f,'升级验证');
  const initial=idea(gid,'升级验证');
  f.proposals([initial]);
  const seed=(await f.call('POST','/ideas/generate',{requestId:'seed'},201)).ideas[0];
  await f.call('POST',`/ideas/${seed.id}/feedback`,{action:'read'});
  f.advance(7*3600e3);await f.due();
  f.proposals([{...initial,whyNow:'只是换一种说法，依旧是同一个任务',description:initial.description+'换一种写法。'}]);
  const same=await f.life.generateIdeas({trigger:'schedule',requestId:'paraphrase'});
  assert.equal(same.run.updated,0);assert.equal(same.run.duplicates,1);
  assert.equal((await f.life.getIdea(seed.id)).unreadUpdate,false);
  f.advance(7*3600e3);await f.due();
  f.proposals([{...initial,evidenceRefs:[...initial.evidenceRefs,{kind:'idea',id:seed.id}]}]);
  const self=await f.life.generateIdeas({trigger:'schedule',requestId:'self-ref'});
  assert.equal(self.run.updated,0,'self reference is not a new external signal');
  f.proposals([initial]);
  for(let j=0;j<13;j++){
    f.advance(1000);
    await f.life.updateGoal(gid,{nextStep:`第 ${j+1} 次实质变化`});
    await f.call('POST','/ideas/generate',{requestId:`rev-${j}`},201);
  }
  f.advance(15*day);await f.life.updateGoal(gid,{nextStep:'新的实际验收信息'});
  await f.model('second-free-test');
  f.proposals([initial]);
  const update=await f.call('POST','/ideas/generate',{requestId:'renew'},201);
  assert.equal(update.run.updated,1);assert.equal(update.ideas[0].id,seed.id);
  assert.equal(update.ideas[0].generatedBy.provider,'second-free-test');
  assert.ok(Date.parse(update.ideas[0].expiresAt)>f.now);
  const current=(await f.life.getGoal(gid)).updatedAt;
  assert.deepEqual(update.ideas[0].evidenceRefs.filter(r=>r.id===gid).map(r=>r.version),[current]);
  await f.restart();
  const persisted=(await f.call('GET',`/ideas/${seed.id}`)).idea;
  assert.equal(persisted.proposalVersion,update.ideas[0].proposalVersion);
  assert.equal(persisted.generatedBy.provider,'second-free-test');
});

test('A1 event signal follows actual verified source selection, not unverified clutter',async t=>{
  const f=await fixture(t),gid=await goal(f,'公共研究');
  f.articles([article('verified-old','2026-12-27')]);
  await f.call('POST','/feed/explore',{requestId:'verified'},201);
  const base=await f.store.read();
  assert.equal(base.feedItems[0].verification,'verified');
  const clutter=Array.from({length:13},(_,i)=>article(`clutter-${i}`,'2026-12-27',1,{verification:'unverified'}));
  f.articles(clutter);
  await f.call('POST','/feed/explore',{requestId:'unverified-material',maxItems:20},201);
  const doc=await f.store.read();
  assert.equal(buildIdeaSignalFingerprint(doc),buildIdeaSignalFingerprint(base),'unverified material must not trigger model discovery');
  f.advance(7*3600e3);await f.due();
  f.proposals([idea(gid,'公共研究')]);
  await f.life.generateIdeas({trigger:'schedule',requestId:'first'});
  assert.equal(f.modelInput.feedItems[0].title,base.feedItems[0].title);
  const before=buildIdeaSignalFingerprint(await f.store.read());
  f.advance(60*60e3);
  f.articles([article('verified-old','2026-12-28',2)]);
  await f.call('POST','/feed/explore',{requestId:'new-evidence'},201);
  const after=buildIdeaSignalFingerprint(await f.store.read());
  assert.notEqual(before,after,'a meaningful update to older verified item must wake Ideas even when clutter is newer');
  await f.due();
  const next=await f.life.generateIdeas({trigger:'schedule',requestId:'fresh-signal'});
  assert.equal(next.run.triggerReason,'signal-changed');
});

test('A1 Feed: new and revised cards share one display cap, while rejected budget does not alter subscriptions',async t=>{
  const f=await fixture(t);
  f.articles([article('alpha','2026-12-26'),article('beta','2026-12-26'),article('gamma','2026-12-26')]);
  await f.call('POST','/feed/explore',{requestId:'seed',maxItems:3},201);
  f.articles([article('alpha','2026-12-27',2),article('beta','2026-12-27',2),article('gamma','2026-12-27',2),article('delta','2026-12-27')]);
  const r=await f.call('POST','/feed/explore',{requestId:'limited',maxItems:2},201);
  assert.equal(r.run.produced+r.run.updated,2);assert.equal(r.run.overLimit,2);
  const before=await f.store.read();
  const count=before.sources[0].checks;f.feedUnits(4);
  const over=await f.call('POST','/feed/explore',{requestId:'over-budget',maxItems:3},201);
  assert.equal(over.run.result,'rejected-budget');assert.equal(over.run.produced+over.run.updated,0);
  const after=await f.store.read();assert.equal(after.sources[0].checks,count);
  assert.equal(after.schedule.runsToday.reservedUnits,0);
});

test('A1 Ideas: stale source snapshot suppresses only affected proposal; no false source version claimed',async t=>{
  const f=await fixture(t),g=await goal(f,'变化中的目标'),other=await goal(f,'稳定目标');
  let release, entered=false;
  f.pause(new Promise(r=>{release=r;}));
  f.proposals([idea(g,'变动方案',{scores:scores(.9)}),idea(other,'稳定方案')]);
  const run=f.call('POST','/ideas/generate',{requestId:'racing',maxItems:2},201);
  for(let i=0;i<100;i++){if(f.calls){entered=true;break;}await new Promise(r=>setTimeout(r,5));}
  try{assert.ok(entered);f.advance(1000);await f.life.updateGoal(g,{nextStep:'主人刚改了任务下一步'});}
  finally{release();}
  const result=await run;
  assert.deepEqual(result.ideas.map(i=>i.topic),['稳定方案']);
  assert.equal(result.run.filtered['evidence-changed'],1);
});

test('A1 candidate diversity and strongest duplicate selection use only actually published slots',async t=>{
  const f=await fixture(t);
  const ids=await Promise.all(['one','two','three','four','five'].map(s=>goal(f,s)));
  const [a,b,c,d,e]=ids;
  // Distinct evidence anchors; the first weak duplicate should not win merely by array order.
  f.proposals([
    idea(a,'任务甲',{category:'同类',scores:scores(.1)}),
    idea(a,'任务甲',{category:'同类',scores:scores(.95),whyNow:'真实同一候选的更高价值版本'}),
    idea(b,'任务乙',{category:'同类',scores:scores(.9)}),
    idea(c,'任务丙',{category:'同类',scores:scores(.85)}),
    idea(d,'任务丁',{category:'另一类',scores:scores(.7)}),
    idea(e,'任务戊',{category:'同类',scores:scores(.6)}),
  ]);
  const r=await f.call('POST','/ideas/generate',{requestId:'diverse',maxItems:3},201);
  assert.deepEqual(r.ideas.map(i=>i.topic),['任务甲','任务乙','任务丁']);
  assert.equal(r.ideas[0].whyNow,'真实同一候选的更高价值版本');
  assert.equal(r.run.filtered['duplicate-batch'],1);assert.equal(r.run.overLimit,2);
});

test('A1 Ideas consumes but does not publish an over-budget reply or consume its input signal',async t=>{
  const f=await fixture(t),g=await goal(f,'模型开销校验');
  f.proposals([idea(g,'模型开销校验')]);f.units(2);
  const before=(await f.store.read()).ideaSignal;
  const result=await f.call('POST','/ideas/generate',{requestId:'overrun'},201);
  assert.equal(result.run.result,'rejected-budget');assert.equal(result.run.actualUnits,2);
  assert.equal(result.ideas.length,0);assert.deepEqual((await f.store.read()).ideaSignal,before);
  const state=await f.store.read();assert.equal(state.schedule.runsToday.reservedUnits,0);
  assert.equal(state.schedule.runsToday.modelUnits,2);assert.equal(state.reservations[0].status,'rejected');
  f.units(1);
  const ok=await f.call('POST','/ideas/generate',{requestId:'valid-after-overrun'},201);
  assert.equal(ok.ideas.length,1);assert.equal(ok.run.result,'ok');
});

test('A1 actual idea-engine model request asks bounded alternatives without adding model calls',async()=>{
  const {createIdeaEngine}=await import('../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js');
  let calls=0;
  const engine=createIdeaEngine({callModel:async({system,input,state})=>{
    calls++;state.calls++;
    assert.match(system,/candidateLimit/);assert.equal(input.maxItems,1);assert.equal(input.candidateLimit,3);
    return JSON.stringify({proposals:[idea('goal-a','真实可用方案')]});
  }});
  const result=await engine({modelSelection:{provider:'local-mock',model:'synthetic'},maxItems:1,
    inputProbe:{memory:{available:false,memories:[],refs:[]}}});
  assert.equal(calls,1);assert.equal(result.budgetUsed,1);assert.equal(result.proposals.length,1);
});

test('A1 actual Ideas capability registration follows native Work and owner browser scope, not static research-only',async()=>{
  const {defaultIdeaCapabilities,validateIdeaProposals,createIdeaEngine}=await import('../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js');
  const {createMuseWorkAdapter}=await import('../bridge/dsh-go-bridge/lib/zy-life/work-adapter.js');
  let mode='public', broker=null;
  const webCtx={get(name){if(name==='zyOwnerPolicy')return {snapshot:()=>({mode})};if(name==='memos'||name==='web')return {};}};
  const route={handle:async()=>false,index:{},standardWork:async()=>{},get browser(){return broker;}};
  const adapter=createMuseWorkAdapter({webCtx,museTaskRoutes:route});
  let caps=defaultIdeaCapabilities({webCtx,workAdapter:adapter});
  assert.equal(caps.find(c=>c.id==='work').mode,'research+standard-native');
  assert.equal(caps.find(c=>c.id==='files').available,true);
  assert.equal(caps.find(c=>c.id==='browser').available,false);
  broker={supports:urls=>mode!=='off'&&urls.every(url=>new URL(url).hostname==='example.org')};
  caps=defaultIdeaCapabilities({webCtx,workAdapter:adapter});
  assert.equal(caps.find(c=>c.id==='browser').available,true,'late broker registration is reflected without restart');
  const frozen='https://example.org/research';
  const refs=new Map([['goal-native',{id:'goal-native',kind:'goal',version:1}]]);
  const generated=validateIdeaProposals([
    idea('goal-native','文件交付',{requiredCapabilities:['work','files']}),
    idea('goal-native','网页验证',{requiredCapabilities:['work','browser'],targetUrls:[frozen]}),
    idea('goal-native','未知范围',{requiredCapabilities:['work','browser'],targetUrls:['https://other.example.net/research']}),
    idea('goal-native','记忆委派',{requiredCapabilities:['work','memory']}),
  ],{allowedRefs:refs,capabilities:caps,maxItems:4,workPreflight:input=>adapter.preflightCapabilities(input)});
  const byTopic=Object.fromEntries(generated.accepted.map(x=>[x.topic,x]));
  assert.equal(byTopic['文件交付'].feasibility,'ready');
  assert.equal(byTopic['网页验证'].feasibility,'ready');
  assert.equal(byTopic['未知范围'].feasibility,'needs-permission');
  assert.equal(byTopic['记忆委派'].feasibility,'needs-permission','adapter does not yet support delegated memory');
  mode='off';
  assert.equal(defaultIdeaCapabilities({webCtx,workAdapter:adapter}).find(c=>c.id==='browser').available,false);
  let seen=false;
  const engine=createIdeaEngine({callModel:async({system,input,state})=>{
    seen=true;state.calls++;
    assert.doesNotMatch(system,/当前后台 work 能力为【只读公开研究/);
    assert.match(system,/research\+standard-native/);
    assert.equal(input.verifiedFeedEvents[0].url,frozen);
    assert.equal(input.existingIdeas[0].deliverable,'已知实际交付');
    return '{"proposals":[]}';
  }});
  await engine({modelSelection:{provider:'mock',model:'local'},capabilities:caps,
    feedItems:[{id:'feed-test',title:'正式来源',summary:'内容',url:frozen,verification:'verified'}],
    existingIdeas:[{id:'idea-test',title:'原点子',deliverable:'已知实际交付'}],
    inputProbe:{memory:{available:false,memories:[],refs:[]}}});
  assert.ok(seen);
});

test('A1 feedback: Feed likes/dislikes change the actual Ideas signal, but reading does not; latest owner intent wins',async t=>{
  const f=await fixture(t);
  f.articles([article('owner-rejected','2026-12-27'),article('owner-liked','2026-12-27'),article('owner-neutral','2026-12-27')]);
  const seeded=await f.call('POST','/feed/explore',{requestId:'seed-feedback',maxItems:3},201);
  const ids=Object.fromEntries(seeded.items.map(i=>[i.entity,i.id]));
  const before=buildIdeaSignalFingerprint(await f.store.read());
  await f.call('POST',`/feed/items/${ids['owner-neutral']}/feedback`,{action:'read'});
  assert.equal(buildIdeaSignalFingerprint(await f.store.read()),before);
  const calls=f.calls;
  await f.call('POST',`/feed/items/${ids['owner-rejected']}/feedback`,{action:'dislike'});
  await f.call('POST',`/feed/items/${ids['owner-liked']}/feedback`,{action:'like'});
  assert.equal(f.calls,calls,'feedback does not directly start a model request');
  const after=buildIdeaSignalFingerprint(await f.store.read());
  assert.notEqual(after,before,'owner feedback is a discovery input');
  f.proposals([
    idea('unused','被明确拒绝的旧资讯',{evidenceRefs:[{kind:'feed',id:ids['owner-rejected']}],scores:scores(1)}),
    idea('unused','喜欢资讯的独立工作',{evidenceRefs:[{kind:'feed',id:ids['owner-liked']}],scores:scores(.9)}),
  ]);
  await f.due();
  const result=await f.life.generateIdeas({trigger:'schedule',requestId:'scheduled-after-feedback'});
  assert.deepEqual(result.ideas.map(i=>i.topic),['喜欢资讯的独立工作']);
  assert.ok(f.modelInput.feedback.feedLiked.some(row=>row.id===ids['owner-liked']));
  assert.ok(f.modelInput.feedback.feedDisliked.some(row=>row.id===ids['owner-rejected']));
  assert.ok(!f.modelInput.feedItems.some(i=>i.id===ids['owner-rejected']));
  assert.ok(f.modelInput.feedItems.some(i=>i.id===ids['owner-liked']));
  // A direct new request can revisit an event the owner previously disliked.
  f.proposals([idea('unused','主人重新指定的资讯研究',{evidenceRefs:[{kind:'feed',id:ids['owner-rejected']}],scores:scores(.9)})]);
  const named=await f.call('POST','/ideas/generate',{requestId:'owner-now-wants-it',intent:'这次我主动要求研究之前不感兴趣的那条资讯'},201);
  assert.equal(named.ideas.length,1);
  assert.equal(f.modelInput.feedItems.find(x=>x.id===ids['owner-rejected']).feedback,'dislike');
  await f.restart();
  assert.equal(buildIdeaSignalFingerprint(await f.store.read()),after);
  assert.equal((await f.life.getFeedItem(ids['owner-rejected'])).status.feedback,'dislike','history remains intact');
  await f.call('PUT','/feed/instruction',{text:'现在考虑这类资讯',expectedVersion:0});
  f.proposals([]);
  await f.call('POST','/ideas/generate',{requestId:'new-instr-no-intent'},201);
  assert.ok(f.modelInput.feedItems.some(i=>i.id===ids['owner-rejected']),'a newer owner instruction supersedes old rejection');
  assert.ok(!f.modelInput.feedback.feedDisliked.some(row=>row.id===ids['owner-rejected']));
  assert.equal((await f.life.getFeedItem(ids['owner-rejected'])).status.feedback,'dislike','latest instruction does not rewrite historic reaction');
});

test('A1 in-flight Feed rejection disallows that exact event-only proposal, not independent current goal',async t=>{
  const f=await fixture(t),g=await goal(f,'独立主动目标');
  f.articles([article('late-rejected','2026-12-27'),article('other-event','2026-12-27')]);
  const feed=await f.call('POST','/feed/explore',{requestId:'seed-late'},201);
  const event=feed.items.find(i=>i.entity==='late-rejected');
  let release;f.pause(new Promise(r=>{release=r;}));
  f.proposals([
    idea('unused','旧资讯专门机会',{evidenceRefs:[{kind:'feed',id:event.id}],scores:scores(1)}),
    idea(g,'独立有效目标',{scores:scores(.8)}),
  ]);
  await f.due();
  const pending=f.life.generateIdeas({trigger:'schedule',requestId:'in-flight-dislike'});
  try{
    for(let i=0;i<100&&!f.calls;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(f.calls,1);f.advance(1000);
    await f.call('POST',`/feed/items/${event.id}/feedback`,{action:'dislike'});
  }finally{release();}
  const result=await pending;
  assert.deepEqual(result.ideas.map(i=>i.topic),['独立有效目标']);
  assert.equal(result.run.filtered['rejected-feed-event'],1);
  assert.notEqual((await f.store.read()).ideaSignal.fingerprint,buildIdeaSignalFingerprint(await f.store.read()),'late feedback remains a new signal for the next authorized slot');
  // Owner reverses their reaction. Future discovery is allowed again.
  await f.call('POST',`/feed/items/${event.id}/feedback`,{action:'dislike'});
  f.proposals([idea('unused','重新可用机会',{evidenceRefs:[{kind:'feed',id:event.id}]})]);
  const restored=await f.call('POST','/ideas/generate',{requestId:'feedback-revoked'},201);
  assert.equal(restored.ideas.length,1);
});

test('A1 production idea model receives bounded Feed preference signals separately from evidence',async()=>{
  const {createIdeaEngine}=await import('../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js');
  const liked=Array.from({length:10},(_,i)=>({id:`l${i}`,title:'喜欢的资讯'}));
  const disliked=Array.from({length:10},(_,i)=>({id:`d${i}`,title:'不喜欢的资讯',verification:'unverified'}));
  const engine=createIdeaEngine({callModel:async({system,input,state})=>{
    assert.match(system,/feedDisliked/);
    assert.equal(input.feedback.feedLiked.length,6);assert.equal(input.feedback.feedDisliked.length,6);
    assert.deepEqual(input.verifiedFeedEvents,[],'feedback is not verified factual evidence');
    state.calls++;return '{"proposals":[]}';
  }});
  const result=await engine({modelSelection:{provider:'mock',model:'local'},feedback:{feedLiked:liked,feedDisliked:disliked},
    inputProbe:{memory:{available:false,memories:[],refs:[]}}});
  assert.equal(result.budgetUsed,1);
});
