import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calculationHint,formulaPrefix,checkedStream,failed,renderReport,transformFor,receiptPrefix} from '../bridge/dsh-go-bridge/lib/companion/control-check.js';
import {notice,createReview} from '../bridge/dsh-go-bridge/lib/companion/control-review.js';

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

test('calculation hint uses allowed example operands and rejects evidence-derived numbers',()=>{
  const hint=calculationHint(undefined,'18天步行加4天公交，比较总时间');
  assert.match(hint,/禁止照抄数值或结果/);
  assert.match(hint,/证据或回执里已经算好的/);
  assert.match(hint,/不要用数字编号列表/);
  for (const [,expr] of hint.matchAll(/\[\[(?:n|min):([^\]]+)\]\]/g))
    for (const n of expr.match(/\d+(?:\.\d+)?/g)??[]) assert.ok(['18','4','0','1','2','60','100'].includes(n),n);
});

test('numeric review notice ends with marker and no-evidence-number reminder',async()=>{
  const task={key:'t1',research:{mode:'analysis'},work:{sessionId:'work'},chat:{sessionId:'chat'},taskId:'task',
    goal:'18天步行加4天公交，比较总时间'};
  const selection={provider:'p',model:'m'};
  let followed;
  const agent={session:'s',model:{current:()=>selection},followup:message=>{followed=message;}};
  const doc={tasks:[task]};
  const ctx={get:name=>({
    agents:new Map([['chat',agent]]),
    agentPresets:{presetForSession:()=> 'dsh-go-companion'},
    zyResearchBudget:{review:async()=>true},
  })[name]};
  const index={list:async()=>doc.tasks,mutate:async fn=>fn(doc)};
  const onEnd=createReview(ctx,index,async()=>({status:'completed',outcome:'ok',receipt:{summary:'合计1420分钟，16元'}}));
  await onEnd('work');
  const text=followed.content[0].text;
  assert.ok(text.indexOf('{"brief"')<text.indexOf('输出前核对：'));
  assert.match(text,/输出前核对：[\s\S]*\[\[n:\.\.\.\]\] 或 \[\[min:\.\.\.\]\][\s\S]*不得照抄证据中已经算好的数值/);
});

test('explicit formula requests retain the checked arithmetic',()=>{
  const transform=transformFor([notice(calculationHint(undefined,'列出18天步行加4天公交总时间算式，每天70分钟或40分钟'))]);
  assert.equal(transform('[[min:18*70+4*40]]'),'18×70+4×40 = 1420分钟（23小时40分）');
});

test('actual verified native file delivery is not erased by a later verbal arithmetic render failure',async()=>{
 const raw=calculationHint(undefined,'计算20和30的合计，与18和33比较',{verifiedArtifact:true});
 const transform=transformFor([notice(raw)]);
 const report=transform('原文件已生成并核对。');
 assert.match(report,/成果文件已有实际交付和计划验收记录/);
 assert.match(report,/口头数值未通过独立复核/);
 assert(!report.includes('合计是51'));
 assert.equal(transform('合计[[n:20+30]]，实际[[n:18+33]]'),'合计50，实际51');
 assert.equal(transformFor([notice(calculationHint(undefined,'计算20和30的合计'))])('未经验证的51'),failed);
 const rawStream=[{type:'block-end',index:0,block:{type:'text',text:'未给正确公式'}},{type:'finish',reason:{kind:'max-tokens'}}];
 const stream=await Array.fromAsync(checkedStream(rawStream,transform));
 assert.match(stream.find(x=>x.type==='text-delta')?.text,/成果文件已有实际交付和计划验收记录/);
 assert.equal(stream.at(-1).reason.kind,'max-tokens');
});
test('valid numeric formulas with stable ordinal labels do not fail amount validation',()=>{
 const input=['20','18','30','33'];
 assert.equal(renderReport('示例1差额[[n:18-20]]，示例2差额[[n:33-30]]，合计目标[[n:20+30]]页，实际[[n:18+33]]页。',input),'示例1差额-2，示例2差额3，合计目标50页，实际51页。');
 assert.equal(renderReport('示例1元，合计[[n:20+30]]',input),failed);
 assert.equal(renderReport('方案2.5，合计[[n:20+30]]',input),failed);
});
