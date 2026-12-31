import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ownerPolicy, nativeToolOwnerAction, companionPresetOwnsNativeTools} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
import {withRelationship} from '../bridge/dsh-go-bridge/lib/companion/owner-context.js';
import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';

test('profile rules persist for owner only and revoke on all presets', t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let policy=ownerPolicy(dir);
  const first=policy.snapshot();
  for(const site of ['http://example.org','https://user@example.org','https://localhost','https://127.0.0.1','https://example.org/private']){
    assert.throws(()=>policy.update({...first,sites:[site]}));
  }
  policy.update({...first,rules:'sample-owner-only',sites:['https://example.org/'],mode:'custom'});
  assert.throws(()=>policy.update(first),/stale/);
  assert.equal(statSync(join(dir,'zy-owner-policy.json')).mode&0o777,0o600);
  assert.equal(ownerPolicy(join(dir,'other')).context(),'');
  policy=ownerPolicy(dir);
  assert.deepEqual(policy.snapshot().sites,['https://example.org']);
  const contains=(preset,kind)=>JSON.stringify(withRelationship({kind:'enter',messages:[
    {source:{kind:'user',principal:{kind},rpcId:'a'}}]},preset,policy)).includes('sample-owner-only');
  for(const preset of ['standard','dsh-go-companion','dsh-go-companion-full']){
    assert.ok(contains(preset,'owner'));
    assert.ok(!contains(preset,'guest'));
  }
  policy.update({...policy.snapshot(),rules:''});
  assert.equal(ownerPolicy(dir).context(),'');
});

test('Chat consults live restrictions for both discovery and execution within a turn',async()=>{
  let off=false;
  const ctl=createControl(()=>({}),{getService:name=>name==='zyOwnerPolicy'?{blocked:id=>off&&id==='env'}:undefined});
  const agent={session:{}};
  ctl.claim(agent,{source:{kind:'user',rpcId:'a',principal:{kind:'owner'}},content:[{type:'text',text:'电脑状态'}]},1);
  const run=async action=>JSON.parse(await ctl.run({action},{agent,signal:new AbortController().signal},()=>true,null,{}));
  const first=await run('capabilities');
  off=true;
  const next=await run('capabilities');
  assert.ok(!next.direct.includes('env'));
  assert.notEqual(first.catalog.version,next.catalog.version);
  assert.equal((await run('env')).kind,'owner_disabled');
  off=false;
  assert.ok((await run('capabilities')).direct.includes('env'));
});

test('owner settings govern the same native Chat tools without touching Work',async()=>{
  assert.equal(nativeToolOwnerAction('web_search'),'search');
  assert.equal(nativeToolOwnerAction('web_fetch'),'read');
  assert.equal(nativeToolOwnerAction('memos_search'),'memory-search');
  assert.equal(nativeToolOwnerAction('memos_skill_get'),'memory-search');
  assert.equal(nativeToolOwnerAction('read'),null);
  assert.equal(nativeToolOwnerAction('bash'),null);
  assert.equal(companionPresetOwnsNativeTools('dsh-go-companion','dsh-go-companion','dsh-go-companion-full'),true);
  assert.equal(companionPresetOwnsNativeTools('dsh-go-companion-full','dsh-go-companion','dsh-go-companion-full'),true);
  assert.equal(companionPresetOwnsNativeTools('standard','dsh-go-companion','dsh-go-companion-full'),false);
  assert.equal(companionPresetOwnsNativeTools('zy-analysis','dsh-go-companion','dsh-go-companion-full'),false);

  const disabled=new Set();
  const policy={blocked:id=>disabled.has(id)};
  const tools=[
    {name:'web_search',description:'native search'},{name:'web_fetch',description:'native read'},
    {name:'memos_search',description:'native memory'},{name:'read',description:'file read'},
    {name:'bash',description:'shell'},
  ];
  const registry={getAll:()=>tools,get:name=>tools.find(t=>t.name===name)};
  const ctl=createControl(()=>({}),{getService:name=>name==='zyOwnerPolicy'?policy:name==='tools'?registry:undefined});
  const agent={session:{header:{cwd:'/tmp'}}};
  ctl.claim(agent,{source:{kind:'user',rpcId:'rpc-native-policy',principal:{kind:'owner'}},content:[{type:'text',text:'查资料'}]},1);
  const run=async()=>JSON.parse(await ctl.run({action:'capabilities'},{agent,signal:new AbortController().signal},()=>true,null,{}));
  const states=catalog=>Object.fromEntries(catalog.catalog.tools.items.map(t=>[t.name,t.availability]));
  const before=await run();
  assert.equal(states(before).web_search.available,true);
  assert.equal(states(before).web_fetch.available,true);
  assert.equal(states(before).memos_search.available,true);
  assert.equal(states(before).read.available,true);
  assert.equal(states(before).bash.available,true);
  disabled.add('search');
  disabled.add('memory-search');
  disabled.add('read');
  const after=await run();
  assert.deepEqual(states(after).web_search,{available:false,state:'unavailable',reason:'owner-disabled'});
  assert.deepEqual(states(after).web_fetch,{available:false,state:'unavailable',reason:'owner-disabled'});
  assert.deepEqual(states(after).memos_search,{available:false,state:'unavailable',reason:'owner-disabled'});
  assert.equal(states(after).read.available,true,'native file read is not the web-read switch');
  assert.equal(states(after).bash.available,true,'native shell stays under native permissions, not a global filter');
  assert.notEqual(before.catalog.version,after.catalog.version);
  assert.equal(registry.getAll().length,5,'registry itself is never globally filtered');
});

test('assigned Work turns receive the same live versioned owner rules and withdrawal', t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let policy=ownerPolicy(dir);
  const assigned=()=>withRelationship({kind:'enter',messages:[]},'standard',policy,true).messages.at(0).content[0].text;
  policy.update({...policy.snapshot(),rules:'第一条合成规则：先核实再报告。'});
  assert.match(assigned(),/第一条合成规则/);
  assert.match(assigned(),/版本 1/);
  policy.update({...policy.snapshot(),rules:'第二条合成规则：已纠正先前判断。'});
  const next=assigned();
  assert.match(next,/第二条合成规则/);
  assert.match(next,/版本 2/);
  assert.doesNotMatch(next,/第一条合成规则/);
  policy.update({...policy.snapshot(),rules:''});
  assert.doesNotMatch(assigned(),/合成规则/);
});


test('each configurable direct capability is denied before dispatch and reflected in catalog',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-matrix-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const policy=ownerPolicy(dir);
  let downstream=0;
  const routes={research:async()=>{downstream++;throw Error('must not dispatch');},
    standardWork:async()=>{downstream++;throw Error('must not dispatch');},browser:{enabled:true}};
  const ctl=createControl(()=>routes,{getService:name=>name==='zyOwnerPolicy'?policy:undefined});
  const agent={id:'owner-matrix',session:{}};
  let turn=0;
  const run=async (args)=>JSON.parse(await ctl.run(args,{agent,signal:new AbortController().signal},()=>true,null,{maxChatTools:64}));
  for(const action of policy.snapshot().actions){
    ctl.claim(agent,{source:{kind:'user',rpcId:'owner-matrix-'+(++turn),principal:{kind:'owner'}},
      content:[{type:'text',text:'按当前主人设置查看各项能力'}]},turn);
    policy.update({...policy.snapshot(),disabled:[action]});
    const catalog=(await run({action:'capabilities'})).catalog;
    assert.equal(catalog.capabilities.find(cap=>cap.id===action)?.availability.reason,'owner-disabled',action);
    assert.equal((await run({action})).kind,'owner_disabled',action);
    if(action==='standard-work') assert.equal(catalog.capabilities.find(cap=>cap.id==='browser-work').availability.reason,'owner-disabled');
    if(action==='applications') assert.equal((await run({action:'standard-work',operation:'applications'})).kind,'owner_disabled');
    policy.update({...policy.snapshot(),disabled:[]});
    assert.notEqual((await run({action:'capabilities'})).catalog.capabilities.find(cap=>cap.id===action)?.availability.reason,'owner-disabled',action);
  }
  assert.equal(downstream,0);
});

test('automatic Chat effort is a persisted explicit owner choice; legacy updates retain it',t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-reasoning-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let p=ownerPolicy(dir);assert.equal(p.snapshot().chatAutoReasoning,false);
  p.update({...p.snapshot(),chatAutoReasoning:true});assert.equal(ownerPolicy(dir).snapshot().chatAutoReasoning,true);
  const {chatAutoReasoning:_omit,...legacy}=p.snapshot();
  p.update({...legacy,rules:'owner rule'});assert.equal(ownerPolicy(dir).snapshot().chatAutoReasoning,true);
  assert.throws(()=>p.update({...p.snapshot(),chatAutoReasoning:'yes'}));
  p.update({...p.snapshot(),chatAutoReasoning:false});assert.equal(ownerPolicy(dir).snapshot().chatAutoReasoning,false);
});

test('pre-switch owner policy migrates automatic Chat effort on, explicit off persists',t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-reasoning-legacy-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'zy-owner-policy.json'),JSON.stringify({revision:1,mode:'configured',disabled:[],sites:[],rules:''}));
  let p=ownerPolicy(dir);assert.equal(p.snapshot().chatAutoReasoning,true);
  p.update({...p.snapshot(),chatAutoReasoning:false});assert.equal(ownerPolicy(dir).snapshot().chatAutoReasoning,false);
});
