import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {createFixture, textResponse, sseResponse} from './fixtures/companion-recall-engine.mjs';
import {CHAT_READ_RECORD} from '../bridge/dsh-go-bridge/lib/companion/chat-read.js';
import {receiptStream} from '../bridge/dsh-go-bridge/lib/companion/control-check.js';
const enabled=Boolean(process.env.DSH_PREFIX);
const it=(name,fn)=>test(name,{skip:!enabled,concurrency:false,timeout:18000},fn);
const preset='dsh-go-companion';
const records=agent=>[...Array(agent.session.seq).keys()].map(i=>agent.session.eventAt(i)).filter(e=>e.type===CHAT_READ_RECORD);
const data=agent=>records(agent).map(e=>e.data);
const ids=agent=>data(agent).flatMap(d=>d.messageIds);
const wait=async(fn,desc)=>{for(let i=0;i<300;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('timeout '+desc);};
async function fixture(t,opts={}){
 const f=await createFixture({withChatRead:true,withRecall:false,...opts});t.after(()=>f.dispose());return f;
}
const newAgent=async(f,p=preset)=> (await f.createAgent(randomUUID(),{preset:p})).agent;
const write=(c,type,body)=>c.enqueue(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify({type,...body})+'\n\n'));
function gatedText(gate,marker){
 return new Response(new ReadableStream({async start(c){
  write(c,'message_start',{message:{id:'synthetic',type:'message',role:'assistant',model:'c750-fixture-model',content:[],stop_reason:null,usage:{input_tokens:5,output_tokens:0}}});
  write(c,'content_block_start',{index:0,content_block:{type:'text',text:''}});
  await gate;
  try{
    write(c,'content_block_delta',{index:0,delta:{type:'text_delta',text:marker}});
    write(c,'content_block_stop',{index:0});write(c,'message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:3}});write(c,'message_stop',{});c.close();
  }catch{/* cancellation */}
 }}),{headers:{'content-type':'text/event-stream'}});
}
it('admitted first actual provider output writes precise message ID; queued next turn is unread until its own output',async t=>{
 const one=Promise.withResolvers(),two=Promise.withResolvers();t.after(()=>{one.resolve();two.resolve();});
 const f=await fixture(t,{transport:(_r,n)=>gatedText(n===1?one.promise:two.promise,'fixture answer '+n)});
 const a=await newAgent(f),first=f.input('READ_FIRST_EXACT'),second=f.input('READ_SECOND_EXACT');
 a.followup(first);
 await wait(()=>f.requests.length===1,'first physical fetch');
 assert(JSON.stringify(f.requests[0].body.messages).includes('READ_FIRST_EXACT'));
 assert(a.session.deriveMessages().some(m=>m.id===first.id));
 assert.deepEqual(ids(a),[],'echo, fetch and SSE message_start/empty block not proof');
 a.followup(second);
 assert.deepEqual(ids(a),[],'queued followup is not read');
 one.resolve();
 await wait(()=>f.requests.length===2,'second physical fetch');
 assert.deepEqual(ids(a),[first.id]);
 assert(JSON.stringify(f.requests[1].body.messages).includes('READ_SECOND_EXACT'));
 assert(a.session.deriveMessages().some(m=>m.id===second.id));
 two.resolve();await a.whenIdle();
 assert.deepEqual(ids(a),[first.id,second.id]);
 assert.deepEqual(data(a).map(d=>[d.v,d.sessionId,d.turn,d.step]),[[1,a.id,1,1],[1,a.id,2,1]]);
 assert(records(a).every(e=>e.ignorable===true&&Number.isSafeInteger(e.seq)));
});
it('final native pre-step reject, failed actual fetch and local receiptStream are not read',async t=>{
 const f=await fixture(t,{transport:()=>new Response('synthetic failed',{status:500})}),a=await newAgent(f);
 const off=f.ctx.on('agent/pre-step',()=>({kind:'reject'}));
 a.followup(f.input('REJECTED_EXACT'));await a.whenIdle();assert.equal(f.requests.length,0);assert.deepEqual(ids(a),[]);
 off();
 a.followup(f.input('FAILED_EXACT'));await a.whenIdle();assert.equal(f.requests.length,1);assert.deepEqual(ids(a),[]);
 const local=f.ctx.on('llm/stream',()=>receiptStream('local synthesized receipt'),{prepend:true});
 a.followup(f.input('LOCAL_ONLY_EXACT'));await a.whenIdle();assert.equal(f.requests.length,1);assert.deepEqual(ids(a),[]);
 local();
});
it('actual tool-only adapter response proves consumption once; later steps never duplicate',async t=>{
 const f=await fixture(t,{transport:(_r,n)=>n===1?sseResponse([
  {type:'message_start',message:{id:'tool-message',type:'message',role:'assistant',model:'c750-fixture-model',content:[],stop_reason:null,usage:{input_tokens:5,output_tokens:0}}},
  {type:'content_block_start',index:0,content_block:{type:'tool_use',id:'read-call',name:'read_fixture',input:{}}},
  {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{}'}},
  {type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:3}},{type:'message_stop'},
 ]):textResponse('done')});
 let calls=0;
 f.ctx.tools.register({name:'read_fixture',description:'Synthetic safe tool',parameters:{type:'object',properties:{},additionalProperties:false},
   output:{schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]},execute:async()=>{calls++;return 'Synthetic result';}});
 const a=await newAgent(f),first=f.input('TOOL_EXACT');
 a.followup(first);await a.whenIdle();
 assert.equal(calls,1);assert.equal(f.requests.length,2);assert.deepEqual(ids(a),[first.id]);
});
it('steering input is not credited by the previous physical request; owner-only Chat scope',async t=>{
 const gate=Promise.withResolvers();t.after(()=>gate.resolve());
 const f=await fixture(t,{transport:(_r,n)=>n===1?gatedText(gate.promise,'first'):textResponse('next')});
 const a=await newAgent(f),first=f.input('BEFORE_STEER'),steered=f.input('STEER_EXACT');
 a.followup(first);await wait(()=>f.requests.length===1,'first fetch');
 a.steer(steered);assert.deepEqual(ids(a),[]);
 gate.resolve();await a.whenIdle();
 assert.deepEqual(ids(a),[first.id,steered.id]);
 const ordinary=await newAgent(f,'standard');ordinary.followup(f.input('WORK_ONLY'));await ordinary.whenIdle();assert.deepEqual(ids(ordinary),[]);
 const guest=f.engine.llm.createUserMessage({source:{kind:'user',principal:{kind:'guest',id:'guest-fixture'}},content:[{type:'text',text:'GUEST_ONLY'}]});
 a.followup(guest);await a.whenIdle();assert.deepEqual(ids(a),[first.id,steered.id]);
});
it('cold same-session resume keeps native read records and new input receives only its own receipt',async t=>{
 const f=await fixture(t),id=randomUUID();
 await (await f.engine.load('dsh-session-persistence-jsonl')).apply(f.ctx,{root:join(f.home,'jsonl'),compression:'none',listConcurrency:1});
 const h=await f.createAgent(id,{preset}),first=f.input('PERSIST_EXACT');
 h.agent.followup(first);await h.agent.whenIdle();assert.deepEqual(ids(h.agent),[first.id]);
 const seq=records(h.agent)[0].seq;
 await f.ctx.sessions.flush(h.agent.session);await h.dispose();
 const h2=await f.ctx.agents.resume({resumeSessionId:id,agentOptions:f.route,setup:async ctx=>{await f.ctx.agentPresets.mount(ctx,preset);}});
 assert.deepEqual(ids(h2.agent),[first.id]);assert.equal(records(h2.agent)[0].seq,seq);
 const next=f.input('PERSIST_NEXT');h2.agent.followup(next);await h2.agent.whenIdle();
 assert.deepEqual(ids(h2.agent),[first.id,next.id]);
 // Even a direct in-process replay of the exact original identity is not
 // credited twice; native inbox may itself reject the duplicate.
 try{h2.agent.followup(first);await h2.agent.whenIdle();}catch{}
 assert.deepEqual(ids(h2.agent),[first.id,next.id]);
});

it('cancel before any nonempty physical output never marks read; read survives cancel after first real token',async t=>{
 const firstGate=Promise.withResolvers(),secondGate=Promise.withResolvers();
 t.after(()=>{firstGate.resolve();secondGate.resolve();});
 const f=await fixture(t,{transport:(_r,n)=>{
   if(n===1)return gatedText(firstGate.promise,'late cancelled text');
   return new Response(new ReadableStream({async start(c){
     write(c,'message_start',{message:{id:'synthetic-cancel',type:'message',role:'assistant',model:'c750-fixture-model',content:[],stop_reason:null,usage:{input_tokens:5,output_tokens:0}}});
     write(c,'content_block_start',{index:0,content_block:{type:'text',text:''}});
     write(c,'content_block_delta',{index:0,delta:{type:'text_delta',text:'actual first token'}});
     await secondGate.promise;try{write(c,'content_block_stop',{index:0});write(c,'message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:3}});write(c,'message_stop',{});c.close();}catch{}
   }}),{headers:{'content-type':'text/event-stream'}});
 }});
 const a=await newAgent(f),before=f.input('CANCEL_BEFORE'),after=f.input('CANCEL_AFTER');
 a.followup(before);await wait(()=>f.requests.length===1,'cancel fetch');a.cancel({kind:'user'});firstGate.resolve();await a.whenIdle();
 assert.deepEqual(ids(a),[]);
 a.followup(after);await wait(()=>ids(a).includes(after.id),'actual first token receipt');
 a.cancel({kind:'user'});secondGate.resolve();await a.whenIdle();
 assert.deepEqual(ids(a),[after.id]);
});

it('production native append loader and actual loopback HTTP provider share read proof boundary; unmarked aux not read',async t=>{
 const nativeFetch=globalThis.fetch, gate=Promise.withResolvers();
 t.after(()=>gate.resolve());
 const calls=[];
 const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  calls.push(JSON.parse(Buffer.concat(chunks).toString()));
  res.writeHead(200,{'content-type':'text/event-stream'});
  const emit=(type,body)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...body})+'\n\n');
  emit('message_start',{message:{id:'loopback',type:'message',role:'assistant',model:'c750-fixture-model',content:[],stop_reason:null,usage:{input_tokens:5,output_tokens:0}}});
  emit('content_block_start',{index:0,content_block:{type:'text',text:''}});
  await gate.promise;emit('content_block_delta',{index:0,delta:{type:'text_delta',text:'actual loopback output'}});
  emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:3}});emit('message_stop',{});res.end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();server.close();});
 const f=await fixture(t,{withChatRead:'production',transport:r=>nativeFetch('http://127.0.0.1:'+server.address().port+'/v1/messages',r.init)});
 const a=await newAgent(f),msg=f.input('TCP_EXACT_OWNER');
 a.followup(msg);
 await wait(()=>calls.length===1,'actual localhost HTTP body');
 assert(JSON.stringify(calls[0].messages).includes('TCP_EXACT_OWNER'));
 assert.deepEqual(ids(a),[]);gate.resolve();await a.whenIdle();
 assert.deepEqual(ids(a),[msg.id]);
 // Same sessionId by itself is insufficient: auxiliary/non-marked native
 // adapter call has no AgentLoop origin or pre-step/claim admission.
 const aux=f.input('TCP_AUX_UNMARKED');
 for await(const _ of f.ctx.llm.stream({...f.route,sessionId:a.id,messages:[aux]})){}
 assert.equal(calls.length,2);assert.deepEqual(ids(a),[msg.id]);
});
