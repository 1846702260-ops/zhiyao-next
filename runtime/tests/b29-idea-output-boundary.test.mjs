import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdeaEngine} from '../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';

const selection={provider:'custom-go',model:'fixture-model',reasoningEffort:'low'};
const input={modelSelection:selection,maxItems:2,inputProbe:{memory:{available:false,memories:[],refs:[]}}};
function nativeFixture(text,kind,outputTokens=60){
  const admitted=[],physical=[];
  const webCtx={get(name){
    if(name==='zyResearchBudget')return {authorizeCall:async args=>(admitted.push(args),true)};
    if(name==='zyOwnerPolicy')return {context:()=>''};
    if(name==='llm')return {prepareCall:async config=>({config,stream:async function* (options){
      physical.push(options);
      yield {type:'text-delta',text};
      yield {type:'usage',usage:{inputTokens:50,outputTokens,totalTokens:50+outputTokens}};
      if(kind)yield {type:'finish',reason:{kind}};
    }})};
  }};
  return {engine:createIdeaEngine({webCtx}),admitted,physical};
}

test('max-tokens is a real output-limit error, neither invalid JSON nor unapproved second call',async()=>{
  for(const text of ['{"proposals":[{"title":"not finished', '{"proposals":[]}']){
    const f=nativeFixture(text,'max-tokens',4448);
    await assert.rejects(f.engine(input),e=>{
      assert.match(e.message,/输出达到上限/);
      assert.equal(e.zyUsage.reason,'model-output-limit');
      assert.equal(e.zyUsage.finishKind,'max-tokens');
      assert.equal(e.zyUsage.calls,1);
      assert.equal(e.zyUsage.outputTokens,4448);
      assert.equal(e.zyUsage.totalTokens,4498);
      return true;
    });
    assert.equal(f.physical.length,1);
    assert.equal(f.admitted.length,1);
    assert.equal(f.physical[0].maxTokens,4448);
  }
});

test('malformed normal stop remains invalid JSON and no retry, not output cap',async()=>{
  const f=nativeFixture('not JSON','stop',61);
  await assert.rejects(f.engine(input),e=>e.zyUsage.reason==='invalid-json'&&e.zyUsage.finishKind==='stop'&&e.zyUsage.calls===1);
  assert.equal(f.physical.length,1);
  assert.equal(f.admitted.length,1);
});

test('normal complete compact response preserves existing budget/selection/candidate limit',async()=>{
  const proposal={title:'真实的小点子',description:'保存可用记录',proposalType:'work',requiredCapabilities:['work'],evidenceRefs:['ctx-1'],feasibility:'ready'};
  const f=nativeFixture(JSON.stringify({proposals:[proposal]}),'stop');
  const out=await f.engine(input);
  assert.deepEqual(out.proposals,[proposal]);
  assert.equal(out.finishKind,'stop');
  assert.equal(out.usage.finishKind,'stop');
  assert.equal(out.budgetUsed,1);
  assert.equal(f.physical.length,1);
  const call=f.physical[0];
  assert.equal(call.maxTokens,4448);
  assert.equal(call.reasoningEffort,'low');
  assert.match(call.system,/宁少勿截断/);
  assert.match(call.system,/通常最多给 maxItems 项/);
  const payload=JSON.parse(call.messages[0].content[0].text);
  assert.equal(payload.maxItems,2);
  assert.equal(payload.candidateLimit,4);
});

test('manual off still uses the original 2400-token cap',async()=>{
  const f=nativeFixture('{"proposals":[]}','stop');
  await f.engine({...input,modelSelection:{...selection,reasoningEffort:'off'}});
  assert.equal(f.physical[0].maxTokens,2400);
  assert.equal(f.physical[0].reasoningEffort,'off');
  assert.equal(f.admitted.length,1);
});

test('no terminal stream remains transport failure even if compact JSON complete',async()=>{
  const f=nativeFixture('{"proposals":[]}',null);
  await assert.rejects(f.engine(input),e=>e.code==='TRANSPORT'&&e.zyUsage.diagnostic.category==='stream-truncated'&&e.zyUsage.calls===1);
  assert.equal(f.physical.length,1);
});
