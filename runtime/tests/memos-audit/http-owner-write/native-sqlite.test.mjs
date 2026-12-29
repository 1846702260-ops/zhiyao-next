import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHandler} from '../../../plugins/zy-host-admin/lib/index.js';
import {readAudit} from '../../../plugins/zy-host-admin/lib/backup.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createMemos} from '../../../plugins/zy-host-admin/lib/transport.js';
import {traceVersion} from '../../../plugins/zy-host-admin/lib/sections.js';

const pkg=process.env.ZY_OWNER_HTTP_TEST_PACKAGE;
test('isolated native SQLite writer, HTTP authorization, owner-forget tombstone and protected backup read', {skip:!pkg},async t=>{
 const root=await mkdtemp(join(tmpdir(),'owner-writes-native-'));
 const oldEnv=process.env.MEMOS_HOME;process.env.MEMOS_HOME=root;
 const realFetch=globalThis.fetch;globalThis.fetch=(input,options)=>{
   const dest=new URL(typeof input==='string'||input instanceof URL?input:input.url);
   if(dest.hostname!=='127.0.0.1')throw Error('No external network permitted in this test');
   return realFetch(input,options);
 };
 t.after(async()=>{globalThis.fetch=realFetch;if(oldEnv===undefined)delete process.env.MEMOS_HOME;else process.env.MEMOS_HOME=oldEnv;await rm(root,{recursive:true,force:true});});
 const native=rel=>import(pathToFileURL(join(pkg,rel)));
 const {bootstrapMemoryCoreFull}=await native('dist/core/pipeline/memory-core.js');
 const {resolveHome,loadConfig}=await native('dist/core/config/index.js');
 const {startHttpServer}=await native('dist/server/http.js');
 const owner={agentKind:'deepseek-harness',profileId:'synthetic-owner'},home=resolveHome('deepseek-harness',root);
 assert.equal(home.root,root);
 const defaults=(await loadConfig(home,'deepseek-harness')).config;
 const config={...defaults,embedding:{...defaults.embedding,provider:'not-configured'},llm:{...defaults.llm,provider:''}};
 const {core}=await bootstrapMemoryCoreFull({agent:'deepseek-harness',namespace:owner,home,config,initLogging:false,autoRecovery:false});
 try {
  await core.init();
  const quote='Synthetic consent fixture preference',sessionId='isolated-owner-test';
  const saved=await core.mutateOwnerMemory(owner,{action:'remember',quote,category:'preference',source:{
      userText:quote,messageId:'u-synthetic-1',sessionId,turn:1,at:Date.now(),origin:'chat'}});
  assert.equal(saved.ok,true,JSON.stringify({kind:saved.kind}));assert.equal(saved.verified,true);
  const before=await core.exportBundle();assert.equal(before.traces.some(x=>x.id===saved.id),true);
  const host=await startHttpServer({core,home,logTail:()=>[]},{agent:'deepseek-harness',port:0,host:'127.0.0.1'});
  try{
    const api='/api/v1/traces/'+encodeURIComponent(saved.id),admin=createMemos(host.url,{ownerVerified:true});
    const item=(await admin.get(api)).data;assert.equal(item.summary,quote);
    assert.equal((await fetch(host.url+api,{method:'DELETE'})).status,403);
    assert.equal((await admin.get(api)).data.id,saved.id);
    assert.equal((await fetch(host.url+'/api/v1/owner-memory/forgotten')).status,403);
    // Exercise the actual admin handler, idempotency store, subject and native
    // CAS gate rather than allowing the test to call the in-process grant.
    let handler;const server=createServer((req,res)=>handler(req,res,
       {principal:{kind:req.headers['x-fixture-owner']==='owner'?'owner':'guest',id:'synthetic'}}));
    await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
    const origin='http://127.0.0.1:'+server.address().port;
    handler=createHandler({webServer:{getOrigin:()=>origin}},{dshHome:root,memosUrl:host.url,bridgePrefix:'/dsh-go'});
    async function submit(owner,confirm,requestId){
       const response=await fetch(origin+'/zy-admin/api/actions',{method:'POST',
          headers:{origin,'content-type':'application/json','x-fixture-owner':owner?'owner':'guest'},
          body:JSON.stringify({action:'memory.delete',id:saved.id,expectedVersion:traceVersion(item),confirm,requestId})});
       return {status:response.status,data:await response.json()};
    }
    try{
       assert.equal((await submit(false,true,'native-forget-no-auth')).status,403);
       assert.equal((await submit(true,false,'native-forget-no-approval')).status,400);
       const result=await submit(true,true,'native-forget-granted');
       assert.equal(result.status,200,JSON.stringify({status:result.status,code:result.data?.error?.code}));
       assert.equal(result.data.readback.verified,true);assert.equal(result.data.readback.deleted,true);
       assert.equal((await submit(true,true,'native-forget-granted')).data.idempotent,true);
       const audit=JSON.stringify(await readAudit(root));
       assert.ok(audit.includes('memory.delete'));assert.equal(audit.includes(quote),false);
    }finally{await new Promise(ok=>server.close(ok));}
    assert.equal((await admin.get(api)).status,404);
    assert.equal((await fetch(host.url+'/api/v1/export')).status,403);
    const backup=await admin.get('/api/v1/owner-memory/forgotten');
    assert.equal(backup.status,200);assert.equal(backup.data.tombstones.some(x=>x.target_id===saved.id),true);
    assert.equal(backup.data.tombstones.some(x=>Object.values(x).includes(quote)),false);
    // Simulate a legitimate internal restore without installing a test-only
    // route or giving the viewer an import credential. A pre-forget backup
    // must not revive the exact old record.
    const restored=await core.importBundle(before);
    assert.equal(restored.imported,0);
    assert.equal(await core.getTrace(saved.id),null);
    const exported=await core.exportBundle();
    assert.equal(exported.traces.some(x=>x.id===saved.id),false);
    assert.equal(exported.ownerForgetTombstones.some(x=>x.target_id===saved.id),true);
  }finally{await host.close();}
 }finally{await core.shutdown();}
});
