import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ownerPolicy} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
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
