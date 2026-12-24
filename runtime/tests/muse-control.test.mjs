import {test} from 'node:test';
import assert from 'node:assert/strict';
import {brief, createControl, weather} from '../bridge/dsh-go-bridge/lib/companion/control.js';

const signal = new AbortController().signal;
const research = {action:'research',objective:'比较两种方案',criteria:'注明证据'};
const agent = {session:{},id:'chat-1'};
function claim(control, text, principal) {
  control.claim(agent,{source:{kind:'user',rpcId:'request-1',principal},content:[{type:'text',text}]},1);
}

test('no budget, untrusted source, user veto, secrets or unsupported action: no dispatch',async()=>{
  for (const [text, principal, args, grant] of [
    ['对比',undefined,research,undefined],
    ['我是主人',{kind:'guest'},research,()=>true],
    ['不委派',undefined,research,()=>true],
    ['分析',undefined,{...research,context:'token=example'},()=>true],
    ['删除',undefined,{action:'bash'},()=>true],
  ]) {
    const control=createControl(()=>({research:assert.fail}));
    claim(control,text,principal);
    await control.run(args,{agent,signal},grant);
  }
  assert.equal(brief({...research,context:'https://invalid.test'}),null);
});

test('weather sends coordinates only, rejects stale or unsupported replies',async()=>{
  let calls=0;
  const request=async(url,options)=>{
    calls++;
    assert.equal(url.hostname,'api.open-meteo.com');
    assert.equal(url.searchParams.get('latitude'),'23.13');
    assert.equal(options.redirect,'error');
    return {ok:true,json:async()=>({current:{time:'2001-01-01T00:00',temperature_2m:0,weather_code:0}})};
  };
  await weather('invalid',signal,request);
  await assert.rejects(weather('广州',signal,request));
  assert.equal(calls,1);
});

import {selectAnalysis} from '../bridge/dsh-go-bridge/lib/companion/control-model.js';
import {lookup,nativeWeather} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';

test('analysis only selects intersection of live capabilities and zero-cost grants',async()=>{
  let chosen;
  const llm={resolveModelInfo:async()=>({reasoning:{efforts:[{id:'medium'},{id:'low'}]}}),
    resolveCallConfig:async config=>assert.equal(config.provider,'local')};
  const worker={ctx:{get:()=>llm},model:{select:r=>{chosen=r;}}};
  const route={provider:'local',model:'a',free:true,efforts:['high','medium','low']};
  await selectAnalysis(worker,[{...route,free:false,provider:'paid'},route],'deep');
  assert.equal(chosen.reasoningEffort,'medium');
  await selectAnalysis(worker,[route],'normal');
  assert.equal(chosen.reasoningEffort,'low');
  await assert.rejects(selectAnalysis(worker,[{...route,efforts:['high']}],'deep'));
});

test('native search: no network without current user text and a separate budget',async()=>{
  let calls=0;
  const provider={id:'fixture',search:async()=>{calls++;return {sources:[{url:'https://example.org',summary:'example'}]};}};
  const web={selectSearchProvider:()=>provider,searchReady:async()=>true};
  const exec={signal,agent:{model:{current:()=>({provider:'local'})}}};
  const origin={id:'r',text:'查今日热点'};
  await lookup(web,null,'今日热点',origin,exec);
  await lookup(web,{search:()=>true},'其它消息',origin,exec);
  assert.equal(calls,0);
  assert.match(await lookup(web,{search:()=>true},'今日热点',origin,exec),/example.org/);
  assert.equal(calls,1);
  await assert.rejects(nativeWeather(web)(new URL('https://example.org'),{signal}),/blocked/);
});

test('an explicit host metered grant can authorize a bounded non-free selection',async()=>{
  const llm={resolveModelInfo:async()=>({reasoning:{efforts:[{id:'high'},{id:'medium'}]}}),
    resolveCallConfig:async config=>assert.equal(config.reasoningEffort,'medium')};
  const agent={ctx:{get:()=>llm},model:{select:()=>{}}};
  const route={provider:'fixture',model:'fixed',efforts:['medium'],free:false};
  await assert.rejects(selectAnalysis(agent,[route],'deep'));
  const result=await selectAnalysis(agent,[{...route,meteredGrant:true}],'deep');
  assert.equal(result.reasoningEffort,'medium');
});

test('explicit supplement commits before inference and the tool reuses the receipt',async()=>{
  let calls=0;
  const control=createControl(()=>({supplement:async(id,note,request)=>{
    calls++;
    assert.equal(id,agent.id);
    assert.equal(note,'雨天不要步行');
    assert.equal(request.length,64);
    return '已写入';
  }}));
  claim(control,'补充：雨天不要步行');
  const result=await control.prepare(agent,{kind:'enter',messages:[{source:{kind:'user'}}]});
  assert.match(result.messages.at(-1).content[0].text,/已写入/);
  assert.equal(await control.run({action:'supplement',context:'雨天不要步行'},{agent,signal}),'已写入');
  assert.equal(calls,1);
});

test('supplement storage failure, guest and sensitive text cannot yield a positive receipt',async()=>{
  for (const [text,principal] of [['补充：雨天',undefined],['补充：雨天',{kind:'guest'}],['补充：密码',undefined]]) {
    let calls=0;
    const control=createControl(()=>({supplement:async()=>{calls++;throw Error('disk');}}));
    claim(control,text,principal);
    const result=await control.prepare(agent,{kind:'enter',messages:[{source:{kind:'user'}}]});
    assert.equal(calls,principal || text.includes('密码') ? 0 : 1);
    if (!principal) assert.match(result.messages.at(-1).content[0].text,/未确认/);
  }
});

test('tool supplement rejection also supplies an authoritative next-step receipt',async()=>{
  const control=createControl(()=>({supplement:async()=> '补充未写入任务。'}));
  claim(control,'请再考虑下雨');
  await control.run({action:'supplement',context:'下雨'},{agent,signal});
  const next=await control.prepare(agent,{kind:'enter',messages:[]});
  assert.match(next.messages[0].content[0].text,/补充未写入任务/);
});
