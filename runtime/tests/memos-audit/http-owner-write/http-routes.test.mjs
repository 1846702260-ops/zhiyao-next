import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createMemos} from '../../../plugins/zy-host-admin/lib/transport.js';
import {traceVersion} from '../../../plugins/zy-host-admin/lib/sections.js';

const staged=process.env.ZY_OWNER_HTTP_TEST_PACKAGE;
const owner={agentKind:'deepseek-harness',profileId:'synthetic-owner'};
const nativeVersion=r=>createHash('sha256').update(JSON.stringify([r.id,r.summary??null,r.userText??'',r.agentText??'',r.tags??[]])).digest('hex').slice(0,16);
test('actual patched HTTP entry, normal reader and exact trusted transport (no live user data)',{skip:!staged},async t=>{
 const {startHttpServer}=await import(pathToFileURL(join(staged,'dist/server/http.js')));
 const directory=await mkdtemp(join(tmpdir(),'owner-http-data-'));
 const baseRow={ownerAgentKind:owner.agentKind,ownerProfileId:owner.profileId,summary:'Synthetic fixture',userText:'Synthetic fixture',agentText:'',ts:17,tags:[]};
 const rows=new Map(['normal','curated','foreign','edit','changed','vote'].map(k=>[k,{...baseRow,id:k,
   ...(k==='foreign'?{ownerProfileId:'other'}:{}),tags:k==='curated'?['zy:src:owner','zy:scope:durable']:[]}]));
 let exact=0,raw=0;const denied=new Set(['S-1']);
 const core={health:async()=>({ok:true,namespace:owner}),getTrace:async id=>rows.get(id),
   deleteTrace:async id=>{raw++;return {deleted:rows.delete(id)};},
   updateTrace:async(id,patch)=>{const x={...rows.get(id),...patch};rows.set(id,x);return x;},
   forgetOwnerExact:async(ns,input)=>{assert.deepEqual(ns,owner);assert.equal(input.expectedVersion,nativeVersion(rows.get(input.id)));
     assert.equal(input.confirm,true);exact++;rows.delete(input.id);return {ok:true,verified:true};},
   deleteTraces:()=>{throw Error('raw bulk deletion must not run')},ownerForgetTombstones:async ns=>{assert.deepEqual(ns,owner);return [...denied].map(target_id=>({target_id}));}};
 const host=await startHttpServer({core,home:{root:directory},logTail:()=>[]},{agent:'deepseek-harness',port:0,host:'127.0.0.1'});
 const admin=createMemos(host.url,{ownerVerified:true}), unverified=createMemos(host.url);
 t.after(async()=>{await host.close();await rm(directory,{recursive:true,force:true});});
 const api=id=>'/api/v1/traces/'+id;
 const claim=r=>({scope:owner,expectedVersion:traceVersion(r),nativeVersion:nativeVersion(r),confirm:true});
 await t.test('public health and normal trace reads remain functional',async()=>{
   assert.equal((await fetch(host.url+'/api/v1/health')).status,200);
   assert.equal((await admin.get(api('normal'))).data.id,'normal');});
 await t.test('uncredentialed synthetic deletion and bulk mutations stay refused; no datastore change',async()=>{
   assert.equal((await fetch(host.url+api('normal'),{method:'DELETE'})).status,403);
   assert.equal((await fetch(host.url+'/api/v1/traces/delete',{method:'POST',body:JSON.stringify({ids:['normal']})})).status,403);
   assert.equal((await fetch(host.url+api('normal'),{method:'PATCH',body:'{}'})).status,403);
   assert.ok(rows.has('normal'));assert.equal(raw,0);assert.equal(exact,0);});
 await t.test('privileged write cannot originate from non-owner or be sent to a different origin',async()=>{
   assert.equal((await unverified.del(api('normal'),{grant:claim(rows.get('normal'))})).status,403);
   assert.equal((await admin.del('https://invalid.example/unknown',{grant:claim(rows.get('normal'))})).status,403);
   assert.ok(rows.has('normal'));});
 await t.test('wrong subject and stale target version are rejected even with a local grant',async()=>{
   assert.equal((await admin.del(api('foreign'),{grant:claim(rows.get('foreign'))})).status,404);
   const g=claim(rows.get('changed'));rows.get('changed').summary='Revised synthetic target';
   assert.equal((await admin.del(api('changed'),{grant:g})).status,409);
   assert.equal(raw,0);assert.equal(exact,0);});
 await t.test('trusted trace patch and normal trace delete succeed only for the matching target',async()=>{
   const r=await admin.patch(api('edit'),{summary:'Synthetic correction'},{grant:claim(rows.get('edit'))});
   assert.equal(r.status,200);assert.equal(rows.get('edit').summary,'Synthetic correction');
   assert.equal((await admin.del(api('normal'),{grant:claim(rows.get('normal'))})).data.deleted,true);
   assert.equal(raw,1);assert.equal(rows.has('normal'),false);});
 await t.test('curated target uses only native owner exact-forget with version and verified receipt',async()=>{
   assert.equal((await admin.del(api('curated'),{grant:claim(rows.get('curated'))})).data.deleted,true);
   assert.equal(exact,1);assert.equal(raw,1);});
 await t.test('tombstones only through authenticated scoped backup channel',async()=>{
   const p='/api/v1/owner-memory/forgotten';
   assert.equal((await fetch(host.url+p)).status,403);
   assert.equal((await unverified.get(p)).status,403);
   const r=await admin.get(p);assert.equal(r.status,200);assert.deepEqual(r.data,{tombstones:[{target_id:'S-1'}]});});
 await t.test('an internal approval is one-use and body-bound, with no browser-supplied registration',async()=>{
   const p=api('vote'),body={summary:'approved value'},issue=globalThis[Symbol.for('zhiyao.memos.owner-write.v1')].get(new URL(host.url).origin).issue;
   const token=issue({path:p,method:'PATCH',body,...claim(rows.get('vote'))});
   let res=await fetch(host.url+p,{method:'PATCH',headers:{'x-zy-owner-operation':token},body:JSON.stringify({summary:'different'})});
   assert.equal(res.status,403);
   res=await fetch(host.url+p,{method:'PATCH',headers:{'x-zy-owner-operation':token},body:JSON.stringify(body)});assert.equal(res.status,403);
   assert.equal(rows.get('vote').summary,'Synthetic fixture');});
});
