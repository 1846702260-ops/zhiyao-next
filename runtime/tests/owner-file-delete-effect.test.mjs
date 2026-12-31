// Real DSH/ApprovalService/Gateway + actual on-disk fixture files. Programmatic
// caller executes the native FS provider mutation with the observation version
// returned by the waterfall, exactly as dsh-tool-fs does after preflight.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {readFile,writeFile,access} from 'node:fs/promises';
import {createTaskEngine,waitFor} from './fixtures/companion-task-engine.mjs';
import {ownerPolicy} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
import {installManagedDeleteApproval} from '../bridge/dsh-go-bridge/lib/companion/effect-approval.js';
const only={skip:!process.env.DSH_PREFIX,timeout:25000};
test('native filesystem delete requires exact visible one-off owner click, original version and current scope',only,async t=>{
 const f=await createTaskEngine(t);const client=await f.client();
 await f.mount('dsh-fs-local',{cwd:f.home});await f.mount('dsh-fs-observation-policy');
 const fs=f.ctx.get('fs');assert.ok(fs);let classified=true;
 const livePolicy=ownerPolicy(f.home);
 const authority=installManagedDeleteApproval(f.ctx,{mustConfirm:()=>classified,policyRevision:()=>livePolicy.snapshot().revision});
 const plain=join(f.home,'synthetic-note.txt'),unchanged='synthetic v1',changed='synthetic v2 preserved';
 async function nativeTarget(){
  const target=await fs.resolve(plain,{cwd:f.home});const info=await fs.stat(target);assert.ok(info?.version);
  f.ctx.emit('fs/observed',target,{kind:'present',version:info.version},{agent:f.agent});return target;
 }
 async function run(decision,opts={}){
  const target=await nativeTarget();let status,guard,runError;
  const from=client.frames.length;const job=f.agent.dshGoRunTaskTurn(async signal=>{
   try{const exec={agent:f.agent,signal,callId:'fixture-delete-'+from};guard=await f.ctx.waterfall('fs/delete-intent',target,exec,()=>undefined);
    await fs.deleteFile(target,guard,signal);status='deleted';}
   catch(e){status='retained';runError=e}
  });
  if(classified===true){
   const frame=await waitFor(()=>client.frames.length>from&&client.frames[from],'no native delete card');
   assert.equal(frame.request.toolName,'zy_owner_delete_file');
   assert(frame.request.reason.includes('synthetic-note.txt')&&frame.request.reason.includes('影响')&&!frame.request.reason.includes(unchanged));
   const input={sessionId:f.agent.id,approvalId:frame.eventId,decision:decision??'allow'};
   if(decision){
    assert.equal(authority.confirm({...input,sessionId:'other-session'}).status,404);
    assert.equal(authority.confirm(input).status,200);assert.equal(authority.confirm(input).status,409);
   }
   await opts.interleave?.();assert.equal((await f.answer(client,frame.eventId,decision==='deny'?'rejected':'allowed-once')).ok,true);
   await job;assert.equal(authority.confirm(input).status,404);
  }else await job;
  return {status,guard,runError};
 }
 await writeFile(plain,unchanged);
 assert.equal((await run(null)).status,'retained','legacy automatic native allow without click'); assert.equal(await readFile(plain,'utf8'),unchanged);
 assert.equal((await run('deny')).status,'retained'); assert.equal(await readFile(plain,'utf8'),unchanged);
 assert.equal((await run('allow',{interleave:async()=>{await writeFile(plain,changed)}})).status,'retained','native CAS protects changed content');assert.equal(await readFile(plain,'utf8'),changed);
 assert.equal((await run('allow',{interleave:()=>{classified=null}})).status,'retained','owner scope changed');assert.equal(await readFile(plain,'utf8'),changed);
 classified=null;assert.equal((await run(null)).status,'retained');
 classified=true;assert.equal((await run('allow',{interleave:()=>{const current=livePolicy.snapshot();livePolicy.update({...current,disabled:['read']});}})).status,'retained','owner policy revision changed after click');assert.equal(await readFile(plain,'utf8'),changed);
 classified=true;assert.equal((await run('allow')).status,'deleted');await assert.rejects(access(plain));
 await writeFile(plain,unchanged);classified=false;const n=client.frames.length;
 assert.equal((await run(null)).status,'retained');assert.equal(client.frames.length,n,'an unverified manual/other agent is not a direct owner operation');assert.equal(await readFile(plain,'utf8'),unchanged);
 classified=true;assert.equal((await run('allow')).status,'deleted','ordinary (manual) Work model still requires owner click');await assert.rejects(access(plain));
 assert.equal(f.requests.length,0);
});

test('real model-facing native apply_patch respects same owner-only file deletion gate and preserves ordinary write',only,async t=>{
 const f=await createTaskEngine(t);const client=await f.client();
 await f.mount('dsh-fs-local',{cwd:f.home});await f.mount('dsh-working-directory',{defaultDirectory:f.home});
 await f.mount('dsh-fs-observation-policy');
 await f.mount('dsh-tool-fs',{read:true,readImage:false,write:true,edit:true,applyPatch:true});
  const livePolicy=ownerPolicy(f.home);
 const authority=installManagedDeleteApproval(f.ctx,{mustConfirm:()=>true,policyRevision:()=>livePolicy.snapshot().revision});
 const filename=join(f.home,'native-approved-fixture.txt');
 let call=0;
 async function execute(name,args,signal){
  const batch=await f.ctx.tools.execute({agent:f.agent,signal,calls:[{type:'tool-call',id:'fs-fixture-'+(++call),name,arguments:JSON.stringify(args)}]});
  return batch.results[0]?.result;
 }
 async function runImmediate(name,args){
  let v;await f.agent.dshGoRunTaskTurn(async signal=>{v=await execute(name,args,signal)});return v;
 }
 const patch='*** Begin Patch\n*** Delete File: '+filename+'\n*** End Patch';
 const ordinary='*** Begin Patch\n*** Add File: '+filename+'\n+ordinary synthetic\n*** End Patch';
 assert.equal((await runImmediate('apply_patch',{input:ordinary})).isError,false);
 assert.equal(await readFile(filename,'utf8'),'ordinary synthetic\n');
 async function decide(explicit,interleave){
  const before=client.frames.length;let v;
  const running=f.agent.dshGoRunTaskTurn(async signal=>{v=await execute('apply_patch',{input:patch},signal)});
  const frame=await waitFor(()=>client.frames[before],'real apply_patch did not display owner prompt');
  const accepted=explicit?authority.confirm({sessionId:f.agent.id,approvalId:frame.eventId,decision:'allow'}):null;
  await interleave?.();
  const reply=await f.answer(client,frame.eventId,'allowed-once');
  await running;
  assert.equal(frame.request.toolName,'zy_owner_delete_file');
  if(explicit)assert.equal(accepted.status,200);assert.equal(reply.ok,true);return v;
 }
 assert.equal((await decide(false)).isError,true,'actual native apply_patch cannot rely on legacy auto-answer');
 assert.equal(await readFile(filename,'utf8'),'ordinary synthetic\n');
 const before=client.frames.length;const success=await decide(true);
 assert.equal(client.frames.length,before+1,'native preflight and commit reuse the exact one-off receipt without a second card');
 assert.equal(success.isError,false,JSON.stringify(success));await assert.rejects(access(filename));
 // A fresh native invocation cannot reuse that earlier grant. The prior
 // observed version is still the CAS anchor if bytes change after its card.
 assert.equal((await runImmediate('apply_patch',{input:ordinary})).isError,false);
 const revBefore=client.frames.length;
 const revoked=await decide(true,()=>{const current=livePolicy.snapshot();livePolicy.update({...current,disabled:['read']});});
 assert.equal(revoked.isError,true);assert.equal(client.frames.length,revBefore+1);assert.equal(await readFile(filename,'utf8'),'ordinary synthetic\n');
 const staleFrom=client.frames.length;
 const stale=await decide(true,()=>writeFile(filename,'new synthetic revision'));
 assert.equal(stale.isError,true);
 assert.equal(client.frames.length,staleFrom+1);
 assert.equal(await readFile(filename,'utf8'),'new synthetic revision');
 assert.equal(f.requests.length,0);
});
