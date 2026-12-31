import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {builtinProvider,builtinSkillIds,builtinSkillCatalog,loadBuiltinSkill,registerBuiltinSkills} from '../bridge/dsh-go-bridge/lib/companion/builtin-skills.js';
import {ownerPolicy} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';

const browser='zy-builtin-browser', memory='zy-builtin-memory';
function fixture(t){
 const home=mkdtempSync(join(tmpdir(),'builtin-skill-unit-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const policy=ownerPolicy(home),lifecycle=new AbortController();
 let provider,invalidations=0;
 const dispose=registerBuiltinSkills({registerProvider(factory){provider=factory({signal:lifecycle.signal,invalidate(){invalidations++}});return ()=>lifecycle.abort()}},policy);
 return {home,policy,provider,dispose,invalidations:()=>invalidations};
}
test('seven versioned native builtin metadata only, no body or execution',async t=>{
 const {policy,provider}=fixture(t);
 const rows=await provider.list({});
 assert.equal(provider.name,builtinProvider);
 assert.equal(rows.length,7);assert.equal(new Set(rows.map(r=>r.name)).size,7);
 for(const row of rows){
  assert.equal(row.source,'builtin');assert.equal(row.provider,builtinProvider);
  assert.equal(row.metadata.origin,'builtin');assert.equal(row.metadata.version,row.name==='zy-builtin-file-delivery'?'1.1.0':'1.0.0');
  assert.equal(row.metadata.scope,'dsh-go-companion');assert.equal(row.content,undefined);
  assert.equal(row.invocation.modelInvocable,true);assert.equal(row.invocation.userInvocable,true);
  const skill=await provider.get(row,{});
  assert.equal(skill.name,row.name);assert.equal(skill.metadata.version,row.metadata.version);
  assert.ok(skill.content.length>120);assert.ok(Buffer.byteLength(skill.content)<8192);
 }
 assert.equal(policy.snapshot().disabledBuiltinSkills.length,0);
 assert.ok(policy.snapshot().builtinSkills.every(s=>s.enabled&&s.source==='builtin'&&!('content' in s)));
 assert.equal(loadBuiltinSkill('../../owner-policy'),undefined);
});
test('owner toggle invalidates cached catalog, rejects stale candidate, persists through restart and independent unrelated saves',async t=>{
 const {home,policy,provider,invalidations,dispose}=fixture(t);
 const old=(await provider.list({})).find(s=>s.name===browser);
 const first=policy.update({...policy.snapshot(),disabledBuiltinSkills:[browser]});
 assert.equal(invalidations(),1);assert.equal(first.builtinSkills.find(s=>s.id===browser).enabled,false);
 assert.equal((await provider.list({})).some(s=>s.name===browser),false);assert.equal(await provider.get(old,{}),undefined);
 const unrelated={...policy.snapshot(),rules:'only unrelated preference'};
 delete unrelated.disabledBuiltinSkills;
 policy.update(unrelated);assert.equal(invalidations(),1);
 assert.deepEqual(ownerPolicy(home).snapshot().disabledBuiltinSkills,[browser]);
 assert.ok((await provider.list({})).some(s=>s.name===memory));
 const current=policy.snapshot();
 policy.update({...current,disabledBuiltinSkills:[]});assert.equal(invalidations(),2);
 assert.ok((await provider.list({})).some(s=>s.name===browser));
 assert.ok((await provider.get(old,{}))?.content.includes('真实'));
 dispose();policy.update({...policy.snapshot(),disabledBuiltinSkills:[memory]});assert.equal(invalidations(),2);
});
test('invalid or stale settings cannot change real owner state; provider rejects forged locator/provider/name',async t=>{
 const {policy,provider,invalidations}=fixture(t);
 for(const ids of [['arbitrary-skill'],[browser,browser],null,{}]){
  assert.throws(()=>policy.update({...policy.snapshot(),disabledBuiltinSkills:ids}),/builtin skills/);
 }
 assert.throws(()=>policy.update({...policy.snapshot(),revision:-1,disabledBuiltinSkills:[browser]}),/stale/);
 assert.equal(invalidations(),0);
 assert.deepEqual(policy.snapshot().disabledBuiltinSkills,[]);
 const row=(await provider.list({}))[0];
 for(const forged of [{...row,locator:'../../owner-policy'},{...row,provider:'remote-provider'},{...row,name:'unknown',locator:'unknown'}]){
  assert.equal(await provider.get(forged,{}),undefined);
 }
});
test('old config migration default all builtin on, no tool permission changes or external source content in metadata',async t=>{
 const {policy,provider,invalidations}=fixture(t);
 const before=policy.snapshot();
 policy.update({...before,mode:'off',disabled:['search','read','memory-search','standard-work']});
 const after=policy.snapshot();
 assert.deepEqual(after.disabled,['search','read','memory-search','standard-work']);assert.equal(after.mode,'off');
 // These are guidance docs, not authorization: disabled tools remain disabled.
 const rows=await provider.list({});
 assert.equal(rows.length,7);assert.equal(invalidations(),0);
 assert.ok((await provider.get(rows.find(x=>x.name===browser),{})).content.includes('不授予'));
 assert.ok((await provider.get(rows.find(x=>x.name===memory),{})).content.includes('不算已学经验'));
 assert.ok(builtinSkillCatalog(builtinSkillIds).every(x=>!x.enabled));
 const aborted=new AbortController();aborted.abort();
 await assert.rejects(provider.list({signal:aborted.signal}));
});
