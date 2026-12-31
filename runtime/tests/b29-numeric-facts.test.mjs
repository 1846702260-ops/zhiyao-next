import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inspectComparisonCsv,verifyComparisonCsv,numericFactText,numericFailureText} from '../bridge/dsh-go-bridge/lib/companion/control-numeric-facts.js';
import {collectWorkEvidence} from '../bridge/dsh-go-bridge/lib/companion/control-work-evidence.js';
const table=(unit='页',rows='A,20,18,-2\nB,30,33,3\n',total='50,51,1')=>'项目,目标('+unit+'),实际('+unit+'),差额('+unit+')\n'+rows+'合计,'+total+'\n';
const source='20页读18页、30页读33页，计算目标、实际、差额及合计。';
test('explicit comparison independent arithmetic, a new schema arrangement, decimals and negative difference',()=>{
 const a=verifyComparisonCsv(table(),source);
 assert.deepEqual([a.target,a.actual,a.difference],['50','51','1']);
 assert.match(numericFactText(a),/50页.*51页.*多1页/);
 const b=verifyComparisonCsv('item,delta(hours),actual(hours),planned(hours)\nAlpha,-0.1,0.2,0.3\nBeta,-0.5,0.5,1\ntotal,-0.6,0.7,1.3\n','0.3 hours versus 0.2 hours, 1 hours versus 0.5 hours');
 assert.deepEqual([b.target,b.actual,b.difference],['1.3','0.7','-0.6']);
 assert.match(numericFactText(b),/少0.6 hours/);
 const c=verifyComparisonCsv(table('元','A,0.1,0.2,0.1\nB,0.2,0.1,-0.1\n','0.3,0.3,0'),'0.1元与0.2元、0.2元与0.1元');
 assert.equal(c.target,'0.3');assert.match(numericFactText(c),/与目标一致/);
});
test('reject wrong units, wrong totals, reverse difference, ambiguous source and unsupported tables',()=>{
 for(const [csv,owner,reason] of [
  [table().replace('实际(页)','实际(元)'),source,'unit-mismatch'],
  [table('页',undefined,'50,52,2'),source,'arithmetic-mismatch'],
  [table().replace('A,20,18,-2','A,20,18,2'),source,'arithmetic-mismatch'],
  [table(),source+'再读6页','source-mismatch'],
  [table(),source.replace('30页','31页'),'source-mismatch'],
  [table(),null,'source-mismatch']]){
  const v=inspectComparisonCsv(csv,owner);assert.equal(v.state,'unverified');assert.equal(v.reason,reason);assert.equal(verifyComparisonCsv(csv,owner),null);assert.match(numericFailureText(v),/暂不确认合计/);
 }
 assert.equal(inspectComparisonCsv('foo,bar\nabc,1\n',source),null);
 assert.equal(numericFactText({v:1,method:'explicit-comparison-csv',state:'verified',unit:'页',formula:'actual-minus-target',rowCount:2,target:'50',actual:'51',difference:'-1'}),null);
});
const cwd='/synthetic/wd',content=table(),p=cwd+'/result.csv',hash=createHash('sha256').update(content).digest('hex');
const owner={sessionId:'chat',messageId:'owner',seq:10,text:source};
const row={taskId:'task',standardWork:true,cwd,originChatMessageId:'owner',chat:{sessionId:'chat'},
 work:{sessionId:'work',promptRequestId:'request'},plan:{stopReason:'verified',steps:[{proof:'artifact',status:'verified',refs:[6]}]}};
const ev=(seq,type,data,extra={})=>({seq,type,data,...extra});
const call=(seq,name,args)=>ev(seq,'tool/call',{turn:1,step:seq,name,arguments:JSON.stringify(args),callId:'c'+seq});
const result=(seq,c,text)=>ev(seq,'tool/result',{turn:1,step:c.seq,message:{role:'tool',source:{kind:'tool',callId:c.data.callId},toolCallId:c.data.callId,isError:false,content:[{type:'text',text}]}},{sourceEventSeqs:[c.seq]});
const w=call(3,'write',{file_path:p,content}),r=call(5,'read',{file_path:p}),present=call(7,'present',{files:[{path:p}]}),verify=call(10,'zy_verify',{decision:'accept'});
const events=[ev(1,'agent/inbox/spliced',{inserted:[{role:'user',source:{kind:'user',rpcId:'request'}}]}),ev(2,'turn/start',{turn:1}),
 w,result(4,w,'<path>'+p+'</path>\n<type>file</type>\n<content>\nCreated file\n</content>'),
 r,result(6,r,'<path>'+p+'</path>\n<type>file</type>\n<content>\n1: '+content+'\n</content>'),
 present,ev(8,'deliverables/presented',{turn:1,callId:present.data.callId,files:[{path:p}]}),result(9,present,'Presented'),
 verify,result(11,verify,'{"ok":true,"stop":true}'),ev(12,'turn/end',{turn:1,reason:{kind:'completed'}})];
const fold=opts=>collectWorkEvidence({row,events,location:{anchorSeq:1,turn:1,endSeq:12},coverage:true,
 verifyFile:()=>({exists:true,sha256:hash,bytes:Buffer.byteLength(content)}),readOwnerSource:()=>owner,...opts});
test('numeric result requires exact owner source, same native proof, current SHA and accepted checks',async()=>{
 const valid=await fold({});assert.equal(valid.resultCalibration.assertions[0].value.actual,'51');
 for(const origin of [{...owner,sessionId:'other'},{...owner,messageId:'other'},null]){
  const wrong=await fold({readOwnerSource:()=>origin});assert.equal(wrong.resultCalibration.assertions[0].value,undefined);assert.equal(wrong.resultCalibration.assertions[0].reason,'source-mismatch');
 }
 const replaced=await fold({verifyFile:()=>({exists:true,sha256:'a'.repeat(64),bytes:Buffer.byteLength(content)})});
 assert.equal(replaced.resultCalibration.assertions[0].value,undefined);assert.equal(replaced.resultCalibration.assertions[0].reason,'artifact-version-unavailable');assert.equal(replaced.deliverables,undefined);
 for(const invalid of [
  {row:{...row,plan:{...row.plan,steps:[{proof:'artifact',status:'verified',refs:[99]}]}}},
  {row:{...row,plan:{...row.plan,steps:[...row.plan.steps,{proof:'source',status:'verified',refs:[6]}]}}},
  {events:events.filter(e=>e.seq!==8)},{coverage:false},
  {events:events.map(e=>e.seq===11?result(11,verify,'{"ok":false}'):e)}]){
   const proof=await fold(invalid);assert.equal(proof.resultCalibration,undefined);
 }
});
