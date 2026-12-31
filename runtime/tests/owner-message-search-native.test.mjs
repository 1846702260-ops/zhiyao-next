import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {readFile,writeFile,symlink} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createFixture,textResponse,sseResponse} from './fixtures/companion-recall-engine.mjs';
import {createOwnerMainChat} from '../bridge/dsh-go-bridge/lib/companion/main-chat.js';
import {createOwnerMessageSearch,ownerMessageSearchRoute} from '../bridge/dsh-go-bridge/lib/companion/message-search.js';
const enabled=!!process.env.DSH_PREFIX;
const it=(name,fn)=>test(name,{skip:!enabled,timeout:30000,concurrency:false},fn);
const sig=()=>AbortSignal.timeout(15000);
const find=(s,id)=>s.snapshotEvents().find(e=>e.type==='user/message'&&e.data.id===id);
async function harness(t,options={}){
 const f=await createFixture({withRecall:false,withChatRead:true,transport:options.transport??(()=>textResponse('真实助手 星海片段'))});t.after(()=>f.dispose());
 await (await f.engine.load('dsh-session-persistence-jsonl')).apply(f.ctx,{root:join(f.home,'jsonl'),compression:'none',listConcurrency:1});
 const title=await f.engine.load('dsh-session-title');
 await f.ctx.sessionProjections.register(title.titleProjectionDefinition);
 const query=await f.engine.load('dsh-session-query');
 await f.ctx.plugin(query.default??query,{}).await();
 // Load the actual pinned native passive Controller classes; this exposes
 // existing private exports for testing, not a reimplementation.
 const controllerFile=join(f.home,'actual-controller.mjs');
 await symlink(join(f.engine.prefix,'node_modules'),join(f.home,'node_modules'),'dir');
 await writeFile(controllerFile,await readFile(join(f.engine.base,'dsh-api-session-controller/lib/index.js'),'utf8')+'\nexport {HistoryController,ApiSessionList};\n');
 const {HistoryController,ApiSessionList}=await import(pathToFileURL(controllerFile));
 const history=new HistoryController(f.ctx),list=new ApiSessionList(f.ctx,20);
 const ctl={list:async(_r,s)=>({items:await list.list(s)}),projections:(r,s)=>history.projections(r,s),events:(r,s)=>history.events(r,s),create(){throw Error('search must not create');}};
 const main=createOwnerMainChat({home:f.home,controller:()=>ctl}),tasks=[];
 const ctx={get(name){if(name==='sessionController')return ctl;if(name==='workspaceRegistry')return {archivedSessionIds:options.archived??[]};return f.ctx.get(name);}};
 const service=createOwnerMessageSearch({ctx,mainChat:main,taskIndex:()=>({list:async()=>tasks}),...options.search});
 t.after(()=>service.dispose());
 const make=async(preset='standard')=>f.createAgent(randomUUID(),{preset});
 const send=async(a,body)=>{const m=f.input(body);a.followup(m);await a.whenIdle();return {id:m.id,seq:find(a.session,m.id).seq};};
 const bind=async(s)=>main.update({action:'bind',sessionId:s.id,expectedRevision:(await main.get({signal:sig()})).revision,confirm:true},sig());
 return {f,main,service,make,send,bind,tasks,ctl,ctx};
}
it('actual pinned native live/cold Work and bound Chat original pre-replacement text, precise seq and owner paging',async t=>{
 const archived=[];
 const h=await harness(t,{archived,search:{batchSize:9,scanCap:1200}});
 const chat=await h.make('dsh-go-companion'),work=await h.make('standard'),other=await h.make('dsh-go-companion'),auto=await h.make('standard');
 await h.bind(chat.agent);
 const c=await h.send(chat.agent,'主人星海片段在原文'),w=await h.send(work.agent,'工作星海片段正文');
 work.agent.session.append('session/title',{title:'真实工作标题',messageSeqs:[],source:{kind:'user'}});archived.push(work.agent.id);
 await h.send(other.agent,'旧Chat星海片段不能显示');await h.send(auto.agent,'自动派活星海片段不能显示');
 h.tasks.push({work:{sessionId:auto.agent.id,created:true}});
 // A genuine native replacement (the same surface mechanism compaction uses).
 const e=find(chat.agent.session,c.id);
 const checkpoint=h.f.engine.llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'压缩摘要星海片段不应命中'}]});
 chat.agent.session.append('user/message',checkpoint,{surfaceOp:{op:'replace',startSeq:e.seq,endSeq:e.seq},sourceEventSeqs:[e.seq]});
 assert(!chat.agent.session.deriveMessages().some(m=>m.id===c.id));
 assert(chat.agent.session.deriveMessages().some(m=>m.id===checkpoint.id));
 // Cold Work must read persisted native JSONL, without reactivating Agent.
 const wid=work.agent.id;await h.f.ctx.sessions.flush(work.agent.session);await work.dispose();
 assert.equal(h.f.ctx.agents.get(wid),undefined);
 const hits=[];let cursor=null,first;
 do{const r=await h.service.search({query:'星海片段',limit:1,cursor},sig());first??=r;hits.push(...r.hits);cursor=r.cursor;assert.equal(r.hasMore,!!cursor);}while(cursor);
 assert.equal(first.mainSessionId,chat.agent.id);assert(Number.isSafeInteger(first.mainRevision));
 assert(hits.some(x=>x.sessionId===chat.agent.id&&x.messageId===c.id&&x.seq===c.seq&&x.role==='owner'));
 assert(hits.some(x=>x.sessionId===wid&&x.messageId===w.id&&x.seq===w.seq&&x.scope==='work'&&x.title==='真实工作标题'&&x.archived===true));
 assert(hits.some(x=>x.role==='assistant'&&x.snippet.includes('星海片段')));
 assert(!hits.some(x=>x.sessionId===auto.agent.id||x.sessionId===other.agent.id||x.messageId===checkpoint.id));
 assert.equal(new Set(hits.map(x=>x.sessionId+':'+x.seq)).size,hits.length);
 assert.equal(h.f.ctx.agents.get(wid),undefined,'passive search cannot resume cold Work');
 for(const hit of hits){
  const page=await h.ctl.events({address:{kind:'session',sessionId:hit.sessionId},throughSeq:hit.seq,maxMessages:4},sig());
  assert(page.records.some(r=>r.event?.seq===hit.seq&&(r.event.data?.id??r.event.data?.message?.id)===hit.messageId),'exact native anchor');
 }
 const q=await h.service.search({query:'星海片段',scope:'chat',limit:1},sig());assert(q.cursor);
 await assert.rejects(h.service.search({query:'其他',scope:'chat',cursor:q.cursor},sig()),{code:'message-search/stale-cursor'});
 await assert.rejects(h.service.search({query:'星海片段',scope:'chat',cursor:q.cursor,ownerSessionIds:[wid]},sig()),{code:'message-search/stale-cursor'});
 await h.bind(other.agent);
 await assert.rejects(h.service.search({query:'星海片段',scope:'chat',cursor:q.cursor},sig()),{code:'message-search/stale-cursor'});
});
it('native fixed task marker excluded; existing attached Work not mistaken for auto; secret and reasoning hidden',async t=>{
 const h=await harness(t),fixed=await h.make(),existing=await h.make(),owner=await h.make();
 h.f.engine.session.appendPluginRecord(fixed.agent.session,'plugin:dsh-go/session-owner',{kind:'companion-fixed-task',sessionId:fixed.agent.id});
 await h.send(fixed.agent,'唯一检索点固定任务');
 await h.send(existing.agent,'唯一检索点原有Work');
 await h.send(owner.agent,'唯一检索点主人正文 password: SHH_SECRET_KEY');
 h.tasks.push({work:{sessionId:existing.agent.id,created:false}});
 const r=await h.service.search({scope:'work',query:'唯一检索点'},sig());
 assert(r.hits.some(x=>x.sessionId===existing.agent.id));
 assert(r.hits.some(x=>x.sessionId===owner.agent.id&&!x.snippet.includes('SHH_SECRET_KEY')));
 assert(!r.hits.some(x=>x.sessionId===fixed.agent.id));
 assert.equal(r.mainSessionId,null);
 // Owner-authenticated current-host local evidence can resolve a conflict;
 // it does not admit foreign/Chat IDs into the verified native Work plan.
 h.tasks.push({work:{sessionId:owner.agent.id,created:true}});
 const denied=await h.service.search({scope:'work',query:'唯一检索点'},sig());assert(!denied.hits.some(x=>x.sessionId===owner.agent.id));
 const confirmed=await h.service.search({scope:'work',query:'唯一检索点',ownerSessionIds:[owner.agent.id,'not-a-real-host-session']},sig());
 assert(confirmed.hits.some(x=>x.sessionId===owner.agent.id&&x.source==='owner'));
 assert(!confirmed.hits.some(x=>x.sessionId==='not-a-real-host-session'));
 await assert.rejects(h.service.search({query:'词',ownerSessionIds:Array(513).fill('a')},sig()),{code:'message-search/invalid-owner-sessions'});
});
it('bounded native search reports empty partial continuation, exact completion and refuses cursor mismatch',async t=>{
 const h=await harness(t,{search:{batchSize:2,scanCap:2}}),chat=await h.make('dsh-go-companion');await h.bind(chat.agent);
 const old=await h.send(chat.agent,'旧的宝藏词');await h.send(chat.agent,'最新普通内容');
 let r=await h.service.search({query:'宝藏词',scope:'chat'},sig());
 assert.equal(r.partial,true);assert.equal(r.hasMore,true);assert.equal(r.hits.length,0);assert(r.cursor);
 const all=[];let pages=0;
 while(r.hasMore){r=await h.service.search({query:'宝藏词',scope:'chat',cursor:r.cursor},sig());all.push(...r.hits);assert(++pages<100);}
 assert.deepEqual(all.map(x=>x.messageId),[old.id]);assert.equal(r.partial,false);assert.equal(r.cursor,null);
});
it('actual reasoning never searchable, private credential redacted, ordinary commit SHA remains searchable',async t=>{
 const h=await harness(t,{transport:()=>sseResponse([
  {type:'message_start',message:{id:'synthetic',type:'message',role:'assistant',model:'c750-fixture-model',content:[],stop_reason:null,usage:{input_tokens:5,output_tokens:0}}},
  {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'HIDDEN_REASONING_ONLY'}},
  {type:'content_block_stop',index:0},
  {type:'content_block_start',index:1,content_block:{type:'text',text:'公开答复可检索'}},
  {type:'content_block_stop',index:1},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}},{type:'message_stop'},
 ])});
 const chat=await h.make('dsh-go-companion');await h.bind(chat.agent);
 const sha='1234567890abcdef1234567890abcdef12345678';
 const u=await h.send(chat.agent,'commit '+sha+' password: FIXTURE_SECRET_123');
 const visible=await h.service.search({query:sha,scope:'chat'},sig());
 assert(visible.hits.some(x=>x.messageId===u.id&&x.snippet.includes(sha)&&!x.snippet.includes('FIXTURE_SECRET_123')));
 assert.equal((await h.service.search({query:'HIDDEN_REASONING_ONLY',scope:'chat'},sig())).hits.length,0);
 assert.equal((await h.service.search({query:'FIXTURE_SECRET_123',scope:'chat'},sig())).hits.length,0);
 assert.equal((await h.service.search({query:'公开答复',scope:'chat'},sig())).hits.length,1);
});
test('owner route gate rejects unauthorized before service access; malformed/out-of-scope never pretends empty',async()=>{
 let called=0,out;const service={search(){called++;throw Error('unavailable');}},res={setHeader(){}};
 const invoke=(isOwner,method,body)=>ownerMessageSearchRoute({req:{method,headers:{'content-type':'application/json'}},res,isOwner,service,
   send:(_r,status,data)=>{out={status,data};},readBody:async()=>Buffer.from(body)});
 await invoke(false,'POST','{}');assert.equal(out.status,403);assert.equal(called,0);
 await invoke(true,'GET','{}');assert.equal(out.status,405);assert.equal(called,0);
 await invoke(true,'POST','broken');assert.equal(out.status,400);assert.equal(called,0);
 await invoke(true,'POST','{}');assert.equal(out.status,503);assert.equal(out.data.ok,false);assert.equal(called,1);
});
