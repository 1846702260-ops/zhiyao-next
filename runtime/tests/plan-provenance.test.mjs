import assert from 'node:assert/strict';
import test from 'node:test';
import {validatePlan,bindPlan,advance,verdict} from '../bridge/dsh-go-bridge/lib/companion/control-plan.js';
import {applySubjectRepair} from '../bridge/dsh-go-bridge/lib/companion/plan-subject.js';
const initial={steps:[{goal:'生成 output.txt',expect:'指定内容',proof:'artifact'},{goal:'独立读回核验',expect:'内容一致',proof:'source',dependsOn:[1]}]};
const owner={id:'original',text:'在工作区生成 output.txt 并单独读回，然后读取 input.txt',ledger:[]};
const bindings=[{step:1,file:'output.txt'},{step:2,readbackOf:1,proof:'artifact'}];
const draft={args:initial,step:2}, fixed=()=>applySubjectRepair(draft,{id:'ticket',bindings});
const make=args=>{const v=validatePlan(args,owner);assert.ok(v.plan,v.error);return bindPlan(v.plan,'native-task');};
const local=(seq,name,file,turn=2,more={})=>[{seq,type:'tool/call',data:{name,turn,callId:'r'+seq,arguments:JSON.stringify({file_path:file,...more})}},{seq:seq+1,type:'tool/result',data:{turn,message:{toolCallId:'r'+seq,content:[{type:'text',text:'<path>/scope/'+file+'</path>\n<type>file</type>\n<content>\n1: value\n</content>'}]}}}];
const populate=(p,ev)=>{advance(p,ev,{turn:2,anchorSeq:1},'/scope');return p;};
const accept=(p,sets)=>verdict(p,{decision:'accept',checks:sets.map((refs,i)=>({step:i+1,refs,finding:'据实际原生结果核对'}))});
test('ambiguity rejected at admission, not patched into an admitted plan',()=>{
 assert.equal(validatePlan(initial,owner).contractIssue.step,2);
 for(const proof of ['artifact','source']){
  const a=structuredClone(initial);a.steps[1].proof=proof;a.steps[1].file='output.txt';
  assert.ok(validatePlan(a,owner).error);
 }
 assert.equal(initial.steps[1].proof,'source');
 assert.deepEqual(fixed().steps.map(s=>[s.goal,s.expect]),initial.steps.map(s=>[s.goal,s.expect]));
 assert.equal(make(fixed()).steps[1].file,'output.txt');
});
test('malformed subject, scope change, graph swap, or edit of original obligation rejected',()=>{
 for(const b of [[{step:2,goal:'去掉核对'}],[{step:2,proof:'web'}],[{step:1,proof:'source'},{step:2,readbackOf:1}],[...bindings,bindings[1]],[{step:3,file:'input.txt'}]])
  assert.equal(applySubjectRepair(draft,{id:'t',bindings:b}),null);
 for(const file of ['../output.txt','/tmp/output.txt','x/./y','foo\\bar','output','foreign.txt','.zy-work-inputs/x','']){
   const a=fixed();a.steps[0].file=file;assert.ok(validatePlan(a,owner).error,file);
 }
 for(const [k,v] of [['readbackOf',2],['readbackOf',0],['readbackOf','1'],['file','input.txt'],['dependsOn',[]]]){
   const a=fixed();a.steps[1][k]=v;assert.ok(validatePlan(a,owner).error,k);
 }
 const a=fixed();a.steps[1].proof='source';assert.ok(validatePlan(a,owner).error);
});
test('typed source distinct from output and web; no arbitrary shell evidence',()=>{
 const a=fixed();Object.assign(a.steps[1],{proof:'source',file:'input.txt'});delete a.steps[1].readbackOf;
 const p=populate(make(a),[...local(2,'write','output.txt'),...local(4,'read','output.txt'),...local(6,'read','input.txt')]);
 assert.equal(accept(structuredClone(p),[[5],[5]]).ok,false);assert.ok(accept(p,[[5],[7]]).ok);
 for(const proof of ['tool','calculation','shell','anything'])assert.ok(validatePlan({steps:[{...initial.steps[0],proof}]},owner).error);
});
test('independent native read after producer, not the write receipt or another task/file/version',()=>{
 const p=make(fixed());
 p.evidence=[{kind:'artifact',readback:'native-write-readback',file:'output.txt',tool:'write',seq:18,write:18}];
 populate(p,[...local(24,'read','output.txt',3),...local(26,'read','output.txt'),...local(28,'read','input.txt'),...local(30,'read','output.txt',2,{offset:3})]);
 for(const pair of [[[18],[18]],[[18],[25]],[[18],[29]],[[27],[31]],[[18],[27,29]]])assert.equal(accept(structuredClone(p),pair).ok,false);
 assert.ok(accept(structuredClone(p),[[18],[18,27]]).ok);
 assert.ok(accept(JSON.parse(JSON.stringify(p)),[[18],[27]]).ok);
 populate(p,[...local(38,'write','output.txt'),...local(40,'read','output.txt')]);
 assert.equal(accept(structuredClone(p),[[18],[27]]).ok,false);assert.equal(accept(structuredClone(p),[[18],[41]]).ok,false);
 assert.ok(accept(p,[[41],[41]]).ok);
});
test('one repair can bind independent result branches without combining their evidence',()=>{
 const base={steps:[...structuredClone(initial.steps),{goal:'生成 other.txt',expect:'指定内容',proof:'artifact',dependsOn:[]},{...initial.steps[1],dependsOn:[3]}]};
 const v=validatePlan(base,owner);assert.deepEqual(v.contractIssue.steps,[2,4]);
 const changes=[...bindings,{step:3,file:'other.txt'},{step:4,proof:'artifact',readbackOf:3}];
 const a=applySubjectRepair({args:base,...v.contractIssue},{id:'x',bindings:changes});
 const p=populate(make(a),[...local(10,'write','output.txt'),...local(12,'read','output.txt'),...local(20,'write','other.txt'),...local(22,'read','other.txt')]);
 assert.equal(accept(structuredClone(p),[[13],[13],[23],[13]]).ok,false);
 assert.equal(accept(structuredClone(p),[[13],[13],[23],[23]]).ok,true);
});
test('an opaque native operation cannot stand in for provenance of an input or carry an older write through it',()=>{
 const a=fixed(),p=populate(make(a),[...local(2,'write','output.txt'),...local(4,'bash','not-file-evidence'),...local(6,'read','output.txt')]);
 assert.equal(accept(p,[[7],[7]]).ok,false);
 populate(p,[...local(10,'write','output.txt'),...local(12,'read','output.txt')]);assert.ok(accept(p,[[13],[13]]).ok);
 const b=fixed();Object.assign(b.steps[1],{proof:'source',file:'input.txt'});delete b.steps[1].readbackOf;
 const pp=populate(make(b),[...local(2,'bash','not-file-evidence'),...local(4,'write','output.txt'),...local(6,'read','output.txt'),...local(8,'read','input.txt')]);
 assert.equal(accept(pp,[[7],[9]]).ok,false);
});
