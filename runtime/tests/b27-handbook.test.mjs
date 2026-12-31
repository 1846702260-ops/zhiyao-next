import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handbookInfo,loadHandbook,includeHandbook} from '../bridge/dsh-go-bridge/lib/companion/handbook.js';
const bundled=new URL('../bridge/dsh-go-bridge/persona/runtime-handbook.md',import.meta.url);
test('runtime handbook is versioned, section-scoped and live environment is separate',()=>{
 const raw=readFileSync(bundled,'utf8'), h=loadHandbook(raw);
 assert.equal(h.sections.length,7);assert.match(h.version,/^b27-[a-f0-9]{16}$/);
 const index=handbookInfo();assert.equal(index.sections.length,8);assert.equal(index.text,undefined);
 assert.equal(handbookInfo('orchestration').section,'orchestration');assert.match(handbookInfo('orchestration').text,/standard-work/);
 assert.doesNotMatch(handbookInfo('orchestration').text,/## 3\./);
 assert.equal(handbookInfo('memory').section,'memory');assert.match(handbookInfo('memory').text,/独立模型/);
 assert.equal(handbookInfo('../../private').kind,'section-not-found');
 assert.equal(handbookInfo('index',{source:''}).kind,'handbook-unavailable');
 assert.equal(handbookInfo('environment').host.scope,'current-backend-host');
});
test('native handbook registration only for existing Chat and Work',()=>{
 let provider;const ctx={tools:{include(p){provider=p}},get(name){if(name==='agentPresets')return {presetForSession:s=>s.preset};}};
 includeHandbook(ctx);
 const chat={session:{preset:'dsh-go-companion'}},work={session:{preset:'standard'}},guest={session:{preset:'other'}};
 assert.ok(provider.get('zy_handbook',chat));assert.ok(provider.get('zy_handbook',work));assert.equal(provider.get('zy_handbook',guest),undefined);
 const r=JSON.parse(provider.get('zy_handbook',chat).execute({section:'overview'},{agent:chat}));
 assert.equal(r.ok,true);assert.equal(r.preset,'dsh-go-companion');assert.match(r.text,/五个页面|Goals/);
 assert.equal(JSON.parse(provider.get('zy_handbook',chat).execute({section:'overview'},{agent:guest})).kind,'scope-not-authorized');
});
