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
