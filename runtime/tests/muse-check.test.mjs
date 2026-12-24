import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calculationHint,formulaPrefix,checkedStream,failed,renderReport,transformFor,receiptPrefix} from '../bridge/dsh-go-bridge/lib/companion/control-check.js';
import {notice} from '../bridge/dsh-go-bridge/lib/companion/control-review.js';

const inputs=['18','35','4','20','2','22'];
const expr='[[min:18*35*2+4*20*2]]，[[n:4*2*2]]元';
test('round trip totals are computed from terms with exact unit conversion',()=>{
  assert.equal(renderReport(expr,inputs),'1420分钟（23小时40分），16元');
  assert.equal(renderReport('[[min:(22-4)×35×2+4×20×2]]',inputs),'1420分钟（23小时40分）');
  assert.equal(renderReport('[[n:0.1+0.2]]',['0.1','0.2']),'0.30');
  assert.equal(renderReport('[[n:1/3]]',['3']),'约0.33');
});
test('withhold unsupported totals, invalid terms and overflow attempts',()=>{
  for(const answer of ['1180分钟（19时40分）','[[min:1180]]','[[min:1180+0]]',
    expr+' = 1180分钟',expr+' １１８０','[[n:1/0]]','[[min:1/2]]','[[n:process.exit()]]',
    '[[n:1+1x]]','[[n:'+'1+'.repeat(200)+'1]]'])
    assert.equal(renderReport(answer,inputs),failed);
});
test('no unchecked text in the live stream, replay, or persisted block',async()=>{
  const raw=[{type:'block-start',blockType:'text',index:0},{type:'text-delta',index:0,text:'1180'},
    {type:'block-end',index:0,block:{type:'text',text:'1180分钟'}},
    {type:'finish',reason:{kind:'stop'},replayState:{text:'1180'}}];
  const output=await Array.fromAsync(checkedStream(raw,s=>renderReport(s,inputs)));
  assert.equal(output[1].text,failed);
  assert.equal(output[2].block.text,failed);
  assert.ok(!JSON.stringify(output).includes('1180'));
});
test('only an actual current plugin receipt can confirm a supplement',()=>{
  const accepted=notice(receiptPrefix+'补充已写入');
  const user={...accepted,source:{kind:'user'}};
  assert.match(transformFor([accepted]),/已把这条补充写入/);
  assert.match(transformFor([notice(receiptPrefix+'未写入')]),/未确认/);
  assert.equal(transformFor([user]),undefined);
  assert.equal(transformFor([accepted,user]),undefined);
});

test('multiple blocks are checked together, with no partial or truncated answer',async()=>{
  const blocks=[expr.slice(0,10),expr.slice(10)].map((text,index)=>({type:'block-end',block:{type:'text',text},index}));
  const run=(kind)=>Array.fromAsync(checkedStream([...blocks,{type:'finish',reason:{kind}}],s=>renderReport(s,inputs)));
  assert.equal((await run('stop'))[1].text,'1420分钟（23小时40分），16元');
  assert.equal((await run('max-tokens'))[1].text,failed);
  await assert.rejects(Array.fromAsync(checkedStream(blocks,String)),/Incomplete/);
});

test('rate label and free baseline do not invalidate a checked total',()=>{
  const label='费用0元，每省1小时花费[[n:(4*2*2)/((22*2*35-(18*2*35+4*2*20))/60)]]元';
  assert.equal(renderReport(label,inputs),'费用0元，每省1小时花费8元');
  assert.equal(renderReport('费用1180元，'+label,inputs),failed);
});

test('initial numeric brief enables review even without a numeric supplement',()=>{
  const brief='18天步行加4天公交，比较总时间';
  for (const note of [undefined,'简短一点']) {
    assert.ok(calculationHint(note,brief).startsWith(formulaPrefix+'["18","4"]\n'));
  }
  assert.ok(calculationHint('计算4天总价','每天8元').startsWith(formulaPrefix));
  assert.equal(calculationHint(undefined,'比较2026年两种通勤方案的优缺点'),'');
});

test('explicit formula requests retain the checked arithmetic',()=>{
  const transform=transformFor([notice(calculationHint(undefined,'列出18天步行加4天公交总时间算式，每天70分钟或40分钟'))]);
  assert.equal(transform('[[min:18*70+4*40]]'),'18×70+4×40 = 1420分钟（23小时40分）');
});
