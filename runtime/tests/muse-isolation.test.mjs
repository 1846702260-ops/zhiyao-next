import {test} from 'node:test';
import assert from 'node:assert/strict';
import {notice} from '../bridge/dsh-go-bridge/lib/companion/control-review.js';
import {chatCandidates,selectChatTurn} from '../bridge/dsh-go-bridge/lib/companion/control-model.js';
import {weatherAnswer} from '../bridge/dsh-go-bridge/lib/companion/control.js';
import {lookup} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';
import {receiptPrefix,transformFor} from '../bridge/dsh-go-bridge/lib/companion/control-check.js';

const adapter=process.env.MEMOS_DSH_BRIDGE;
test('installed MemOS adapter recalls Chat once, no recall/capture for plugin work', {skip:!adapter},async()=>{
  const {DeepSeekHarnessBridge}=await import(adapter);
  const calls=[];
  const bridge=new DeepSeekHarnessBridge({
    core:{searchMemory:async ({query})=>{calls.push(query);return {hits:[{}],injectedContext:'CONTEXT_SENTINEL'};}},
    profileId:'test',recallEnabled:true,captureEnabled:true,recallTimeoutMs:500,contextMaxChars:500,
    onInfo:()=>{},onWarn:assert.fail,
    createRecallMessage:text=>({...notice(text),source:{kind:'plugin:memos-local-memory'}}),
  });
  async function enter(id,msg) {
    const session={id,header:{}};
    const result=await bridge.beforeStep({agent:{id,session},modelSelection:{provider:'test',model:'test'},
      signal:new AbortController().signal,step:1,turn:1},async()=>({kind:'enter',messages:[msg]}));
    return {session,result};
  }
  const chat=await enter('chat',{...notice('user request'),source:{kind:'user',rpcId:'1'}});
  assert.match(JSON.stringify(chat.result),/CONTEXT_SENTINEL/);
  const worker=await enter('work',notice('minimal brief'));
  assert.doesNotMatch(JSON.stringify(worker.result),/CONTEXT_SENTINEL/);
  bridge.onSessionEvent(worker.session,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}},time:Date.now()});
  await bridge.flush('work');
  assert.equal(bridge.pendingBySession.size,0);
  assert.deepEqual(calls,['user request']);
  assert.match(transformFor([notice(receiptPrefix+'补充已写入'),chat.result.messages.at(-1)]),/已把/);
});

test('manual effort stays exact; explicit automatic effort stays on chosen model and restores safely',async()=>{
  const llm={resolveModelInfo:async()=>({reasoning:{efforts:['low','medium','off','high'].map(id=>({id}))}}),resolveCallConfig:async s=>s};
  const initial={provider:'host',model:'a',reasoningEffort:'off'};
  let selected=initial;
  const agent={model:{select:s=>{selected=s;},current:()=>selected}};
  const routes=await chatCandidates(llm,[{provider:'host',model:'a',meteredGrant:true,efforts:['off','low','medium','high']},
    {provider:'host',model:'b',free:true,efforts:['low','off']}]);
  const run=(text,policy)=>selectChatTurn(agent,{source:{kind:'user',rpcId:'r'},content:[{type:'text',text}]},routes,policy);
  const policy={allowChat:()=>true};
  assert.equal(run('快答',{}),undefined);
  assert.equal(run('深入分析',policy),undefined);
  assert.deepEqual(selected,initial);
  const restore=run('深入分析',{...policy,autoReasoning:true});
  assert.equal(selected.reasoningEffort,'high');
  assert.equal(selected.model,'a');
  restore();
  assert.deepEqual(selected,initial);
  const reset=run('快答',{...policy,autoReasoning:true});
  assert.deepEqual(selected,{provider:'host',model:'a',reasoningEffort:'low'});
  selected={...initial,model:'manual'};
  reset();
  assert.equal(selected.model,'manual');
});

test('weather renders observed facts only, unknown conditions use synthesis',()=>{
  assert.match(weatherAnswer({city:'广州',celsius:17,wmo:51}),/毛毛雨.*17.*带伞/);
  assert.equal(weatherAnswer({city:'广州',celsius:17,wmo:777}),undefined);
});

test('no search authorization means no provider discovery or charge',async()=>{
  const message=await lookup({selectSearchProvider:assert.fail},null,'今日热点',{text:'今日热点'}, {agent:{model:{current:()=>({})}}});
  assert.match(message,/授权/);
});

import {apply} from '../bridge/dsh-go-bridge/lib/companion/control-policy.js';
test('OpenCode Go uses the current DSH session on authorized endpoints only',()=>{
  const hooks={};
  const relay='http://127.0.0.1:1234/v1';
  apply({on:(k,v)=>{hooks[k]=v;},get:()=>({localGoEndpoint:relay}),inject:()=>{},provide:()=>{}});
  const header=(baseURL,provider='custom-opencode-go')=>{
    const headers=new Headers();
    return hooks['llm-pi-ai/request-headers']({baseURL,provider,sessionId:'session-test'},headers,()=>headers)
      .get('x-opencode-session');
  };
  assert.equal(header('https://opencode.ai/inference/go/openai/v1'),'session-test');
  assert.equal(header(relay),'session-test');
  assert.equal(header(relay,'custom-go'),'session-test');
  assert.equal(header('https://example.org','custom-go'),null);
  assert.equal(header('https://example.org'),null);
  assert.equal(header('http://127.0.0.1:1235/v1'),null);
  assert.equal(header(relay,'other'),null);
});
