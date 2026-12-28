import test from 'node:test';
import assert from 'node:assert/strict';
import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';
import {dispatchModel,workModelDirectory} from '../bridge/dsh-go-bridge/lib/companion/control-dispatch-model.js';

const opt=(provider,model,reasoningEffort)=>({provider,model,...(reasoningEffort===undefined?{}:{reasoningEffort})});
const route=(provider,model,efforts,grantId)=>({provider,model,efforts,meteredGrant:true,...(grantId?{grantId}:{})});
const routes=[route('legacy','flash',['off','medium']),route('native','pro',['low'],'low-grant'),
  route('native','pro',['high'],'high-grant'),route('native','pro',['default'],'default-grant'),
  route('native','pro',['unsupported'],'bad-effort'),route('native','missing',['high'],'missing-model'),
  route('native','revoked',['high'],'revoked'),route('native','over-quota',['high'],'exhausted')];
const selectionKey=s=>[s.provider,s.model,s.reasoningEffort??'default'].join(':');
function state() {
  const queried=[], resolved=[];
  const llm={
    resolveModelInfo:async(p,m)=> {
      if(m==='missing')throw Error('unavailable');
      return {reasoning:{efforts:[{id:'low'},{id:'medium'},{id:'high'}]},auth:'not-for-catalog'};
    },
    resolveCallConfig:async(s)=>{resolved.push(s);return {endpoint:'private-config-not-for-catalog'};},
  };
  const budget={
    routes:(id,opts)=>{queried.push([id,opts]);return routes;},
    isAuthorized:s=> !['revoked','over-quota'].includes(s.model),
    snapshot:()=>({available:true,stopped:false,legacy:{costClass:'legacy-metered'},grants:[
      {id:'high-grant',maxCallsPerDay:10,callsToday:2}]})
  };
  const calls=[];
  const native={standardWork:async input=>{calls.push(input);return JSON.stringify({taskId:'t-x',status:'accepted'});},
    research:async input=>{calls.push(input);return JSON.stringify({taskId:'research-x',status:'accepted'});}};
  const control=createControl(()=>native);
  const agent={id:'native-chat',session:{},model:{current:()=>opt('legacy','flash')},ctx:{get:n=>n==='llm'?llm:undefined}};
  const exec={agent,signal:new AbortController().signal};
  let claim=0;
  function begin(text='请读取工作区里的合成文件 sample.txt 并报告内容。',principal={kind:'owner'}) {
    control.end(agent.session);
    control.claim(agent,{id:'native-message-'+(++claim),source:{kind:'user',rpcId:'owner-rpc-'+claim,principal},content:[{type:'text',text}]},claim);
  }
  function run(args) {return control.run(args,exec,()=>true,null,budget,null);}
  return {llm,budget,native,calls,queried,resolved,control,agent,exec,begin,run};
}
const work={action:'standard-work',operation:'workspace',objective:'读取工作区里的合成文件 sample.txt 并报告内容',criteria:'回读并给出内容'};

test('live work directory is an exact approved native effort intersection with safe cost and cap metadata',async()=>{
  const s=state();s.begin();
  const out=JSON.parse(await s.run({action:'capabilities',query:'work-models'})).catalog;
  const directory=out.workModels;
  assert.equal(directory.available,true);
  assert.deepEqual(out.detail,{found:true,workModels:directory});
  assert.deepEqual(directory.models.map(selectionKey).sort(),[
    'legacy:flash:default','legacy:flash:medium','native:pro:default','native:pro:high','native:pro:low']);
  assert.equal(directory.models.find(x=>x.reasoningEffort==='high').remainingCallsToday,8);
  assert.equal(directory.models.find(x=>x.model==='flash').costClass,'legacy-metered');
  assert.equal(directory.models.find(x=>x.model==='pro').costClass,'owner-approved-metered');
  assert.deepEqual(s.queried[0][1],{purpose:'work'});
  assert.doesNotMatch(JSON.stringify(out),/private-config-not-for-catalog|not-for-catalog|high-grant/);
  assert.equal(s.calls.length,0,'catalog never dispatches');
});

test('current disabled/stopped/unavailable budget reports gap without any native selection',async()=>{
  const s=state(), opts={budget:s.budget,llm:s.llm,routes:s.native,enabled:()=>true,reserve:()=>true,requestId:'r'};
  assert.deepEqual(await workModelDirectory({...opts,enabled:()=>false}),{available:false,reason:'owner-disabled-or-work-unavailable',models:[]});
  s.budget.snapshot=()=>({available:true,stopped:true});
  assert.deepEqual(await workModelDirectory(opts),{available:false,reason:'budget-stopped',models:[]});
  s.budget.snapshot=()=>({available:false});
  assert.deepEqual(await workModelDirectory(opts),{available:false,reason:'ledger-unavailable',models:[]});
  assert.equal(s.queried.length,0);
  assert.equal(s.resolved.length,0);
});

test('selection configuration uses same owner subtask key, conflicting hash for changes and no goal expansion',async()=>{
  const s=state();s.begin();
  const hi=opt('native','pro','high'), low=opt('native','pro','low');
  for(const args of [work,{...work,...hi},{...work,...hi},{...work,...low},{...work,...opt('native','pro')}]) await s.run(args);
  assert.equal(s.calls.length,5);
  assert.equal(new Set(s.calls.map(x=>x.requestId)).size,1);
  assert.equal(new Set(s.calls.map(x=>x.goal)).size,1);
  assert.notEqual(s.calls[0].requestHash,s.calls[1].requestHash);
  assert.equal(s.calls[1].requestHash,s.calls[2].requestHash);
  assert.notEqual(s.calls[1].requestHash,s.calls[3].requestHash);
  assert.notEqual(s.calls[3].requestHash,s.calls[4].requestHash);
  assert.equal(s.calls[0].dispatchSelection,undefined);
  assert.deepEqual(s.calls[1].dispatchSelection,hi);
  assert.deepEqual(s.calls[4].dispatchSelection,opt('native','pro'));
  assert.deepEqual(s.agent.model.current(),opt('legacy','flash'));
});

test('initial research carries exact model separately; unrelated queries do not enumerate models',async()=>{
  const s=state();s.begin('研究合成网页资料并给出比较。');
  const base={action:'research',objective:'研究合成网页资料',criteria:'给出比较'};
  await s.run({...base,...opt('native','pro','high')});await s.run(base);
  assert.equal(s.calls.length,2);
  assert.equal(s.calls[0].requestId,s.calls[1].requestId);
  assert.notEqual(s.calls[0].requestHash,s.calls[1].requestHash);
  assert.deepEqual(s.calls[0].dispatchSelection,opt('native','pro','high'));
  await s.run({action:'capabilities',query:'search'});
  assert.equal(s.queried.length,0);
});

test('malformed/partial selection, unrelated or unauthorized owner tool input cannot route new Work',async()=>{
  const s=state();s.begin();
  for(const args of [{...work,model:'pro'},{...work,provider:'bad id',model:'pro'},{...work,provider:'native',model:'x',reasoningEffort:'bad effort'}]){
    assert.equal(JSON.parse(await s.run(args)).kind,'invalid_model_selection');
  }
  s.begin('读取文件。',{kind:'guest'});
  assert.equal(JSON.parse(await s.run({...work,...opt('native','pro','high')})).kind,'unauthorized');
  assert.equal(s.calls.length,0);
  assert.equal(dispatchModel({action:'research',reasoningEffort:'high'}).error.length>0,true);
});

test('presence of an approved route is not an instruction to delegate a quick direct answer',async()=>{
  const s=state();s.begin('快答，不委派，读取工作区里的合成文件 sample.txt 并报告内容。');
  assert.match(await s.run({...work,...opt('native','pro','high')}),/不交办后台任务/);
  assert.equal(s.calls.length,0);
});
