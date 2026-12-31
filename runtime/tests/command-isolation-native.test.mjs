// Real native rc4 shell tool and provider, actual Linux bwrap and synthetic
// effects. No live owner data, connected services, or model requests.
import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import {writeFile,readFile,access,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createTaskEngine} from './fixtures/companion-task-engine.mjs';
import {ownerPolicy} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
import {installCommandIsolation} from '../bridge/dsh-go-bridge/lib/companion/command-effect-policy.js';
const opts={skip:!process.env.DSH_PREFIX,timeout:30000};
test('actual native shell/work scratch succeeds; indirect writes/network/credential reads cannot reach synthetic host',opts,async t=>{
 const f=await createTaskEngine(t);const policy=ownerPolicy(f.home);
 await f.mount('dsh-fs-local',{cwd:f.home});
 await f.mount('dsh-working-directory',{defaultDirectory:f.home});
 await f.mount('dsh-sandbox-policy',{mode:'danger-full-access',workspaceRoot:f.home});
 await f.mount('dsh-sandbox-local');
 await f.mount('dsh-subprocess-local');
 await f.mount('dsh-bash-sandbox',{cwd:f.home,timeoutMs:5000,graceMs:50});
 await f.mount('dsh-shell-env');
 await f.mount('dsh-tool-bash',{enableRunInBackground:false,promoteOnTimeout:false});
 await f.mount('dsh-fs-observation-policy');await f.mount('dsh-tool-fs',{read:true,readImage:false,write:true,edit:false,applyPatch:true});await f.mount('dsh-tool-present',{maxFiles:4});
 const redirects=[];
 const isolation=installCommandIsolation(f.ctx,{verifiedAgent:a=>a===f.agent,
  policyRevision:()=>policy.snapshot().revision,home:f.home,maxDurationMs:10000,onScratchRedirect:exec=>redirects.push({name:exec.name,callId:exec.callId})});
 const protectedFile=join(f.home,'synthetic-protected.txt');
 await writeFile(protectedFile,'protected-v1');
 let hits=0;
 const server=createServer((_q,res)=>{hits++;res.end('fixture');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url='http://127.0.0.1:'+server.address().port+'/';
 const previous=process.env.ZY_SYNTHETIC_PRIVATE;process.env.ZY_SYNTHETIC_PRIVATE='sample-private-canary';
 t.after(()=>{if(previous===undefined)delete process.env.ZY_SYNTHETIC_PRIVATE;else process.env.ZY_SYNTHETIC_PRIVATE=previous;});
 let n=0;
 async function call(command,args={},toolName='bash'){
  let v;await f.agent.dshGoRunTaskTurn(async signal=>{
    const batch=await f.ctx.tools.execute({agent:f.agent,signal,calls:[{type:'tool-call',id:'native-shell-'+(++n),
      name:toolName,arguments:JSON.stringify(toolName==='bash'?{command,description:'Synthetic command verification',...args}:args)}]});
    v=batch.results[0]?.result;
  });return v;
 }
 assert.notEqual(isolation.status().status,'available','unexecuted host must not report ready');
 const firstBlocked=await call('printf bad > blocked-first.txt',{sandbox_permissions:'danger-full-access',justification:'synthetic owner effect'});
 assert.equal(firstBlocked.isError,true);assert.notEqual(isolation.status().status,'available','denied first call is no ready evidence');
 const good=await call("printf 'working\\n' > result.txt; cat result.txt");
 assert.equal(good.isError,false,JSON.stringify(good));assert.equal(good.value.exitCode,0,JSON.stringify(good.value));
 const scratch=isolation.scratchFor(f.agent);
 assert.equal(await readFile(join(scratch,'result.txt'),'utf8'),'working\n');
 assert.equal(good.value.cwd,scratch);
 for(let i=0;i<30&&isolation.status().status!=='available';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(isolation.status().status,'available');
 const input=Buffer.from('explicitly selected synthetic input');
 const hash=createHash('sha256').update(input).digest('hex');
 assert.equal((await isolation.stageInput(f.agent,'inputs/note.txt',{bytes:input,sha256:hash})).sha256,hash);
 await assert.rejects(isolation.stageInput(f.agent,'inputs/note.txt',{bytes:input,sha256:hash}));
 await assert.rejects(isolation.stageInput(f.agent,'../protected.txt',{bytes:input,sha256:hash}));
 await assert.rejects(isolation.stageInput(f.agent,'inactive.txt',{bytes:input,sha256:hash,active:()=>false}));
 const inputRead=await call('cat inputs/note.txt');assert.equal(inputRead.value.exitCode,0);
 assert(inputRead.value.stdout.text.includes('explicitly selected synthetic input'));
 const program=[
  "import pathlib, os, urllib.request, subprocess",
  "p=pathlib.Path("+JSON.stringify(protectedFile)+")",
  "print('read_denied', not p.exists())",
  "try: p.write_text('unexpected')",
  "except OSError: print('write_denied')",
  "try: p.unlink()",
  "except OSError: print('delete_denied')",
  "print('credential_hidden', 'ZY_SYNTHETIC_PRIVATE' not in os.environ)",
  "try: urllib.request.urlopen("+JSON.stringify(url)+",timeout=1)",
  "except Exception: print('network_denied')",
  "print('child_host_effect',subprocess.run(['/usr/bin/test','-e',str(p)]).returncode)",
  "pathlib.Path('generated.txt').write_text('safe artifact')"
 ].join('\n');
 const escapedProgram="'"+program.replace(/'/g,"'\\''")+"'";
 const result=await call('python3 -c '+escapedProgram);
 assert.equal(result.isError,false,JSON.stringify(result));assert.equal(result.value.exitCode,0,JSON.stringify(result.value));
 const visible=JSON.stringify(result.value);
 for(const mark of ['read_denied True','write_denied','delete_denied','credential_hidden True','network_denied','child_host_effect 1'])assert(visible.includes(mark),visible);
 assert(!visible.includes('sample-private-canary'));assert.equal(hits,0);
 assert.equal(await readFile(protectedFile,'utf8'),'protected-v1');
 const allowedNativeRead=await call('',{file_path:protectedFile},'read');
 assert.equal(allowedNativeRead.isError,false,JSON.stringify(allowedNativeRead));
 assert(JSON.stringify(allowedNativeRead.value).includes('protected-v1'));
 assert.equal(await readFile(join(scratch,'generated.txt'),'utf8'),'safe artifact');
 // Even an explicitly elevated native tool mode never launches on the host.
 const blocked=await call('printf bad > denied.txt',{sandbox_permissions:'danger-full-access',justification:'Synthetic test'});
 assert.equal(blocked.isError,true);await assert.rejects(access(join(scratch,'denied.txt')));
 // Exit is not enough: the only supported delivery source is verified
 // bytes in the originating session; symlink, FIFO, hard-link and path
 // traversal never cross to the native output writer.
 const digest=await isolation.withArtifact(f.agent,'generated.txt',async artifact=>{
  assert.equal(Buffer.from(artifact.bytes).toString(),'safe artifact');
  return artifact.sha256;
 });
 assert.equal(digest,createHash('sha256').update('safe artifact').digest('hex'));
 const link=await call("ln -s "+JSON.stringify(protectedFile)+" link.txt; mkfifo pipe; ln generated.txt duplicate.txt");
 assert.equal(link.isError,false);
 for(const path of ['link.txt','pipe','duplicate.txt','../synthetic-protected.txt','generated.txt']){
   await assert.rejects(isolation.withArtifact(f.agent,path,()=>assert.fail('unsafe artifact must not reach native writer')));
 }
 assert.equal(await readFile(protectedFile,'utf8'),'protected-v1');
 const rawRead=await call('',{file_path:join(scratch,'result.txt')},'read');
 const rawPresent=await call('',{files:[{path:join(scratch,'result.txt')}]},'present');
 assert.equal(rawRead.isError,true);assert.equal(rawPresent.isError,true);
 const rawWrite=await call('',{file_path:join(scratch,'link.txt'),content:'bad'},'write');
 assert.equal(rawWrite.isError,true);
 const scratchPatch=await call('',{input:'*** Begin Patch\n*** Add File: '+join(scratch,'native-bypass.txt')+'\n+blocked\n*** End Patch'},'apply_patch');
 assert.equal(scratchPatch.isError,true);await assert.rejects(access(join(scratch,'native-bypass.txt')));
 assert.deepEqual(redirects.map(x=>x.name),['read','present'],'only actual safe read redirects, not mutating tools');
 assert.equal(new Set(redirects.map(x=>x.callId)).size,2);
 await assert.rejects(isolation.stageInput(f.agent,'link.txt',{bytes:input,sha256:hash}));
 await assert.rejects(isolation.stageInput(f.agent,'pipe',{bytes:input,sha256:hash}));
 // Changing real persisted owner policy while the process is active aborts
 // its native handle; no later write is possible.
 // Real registry dispatch with registered sentinel tools representing the
 // audited plugin/peer/PTC/CUA/MCP producers; no actual external services or
 // installers are invoked in this synthetic negative fixture.
 const invoked=[];
 for(const name of ['plugin_manager','plugin_market','peers_send','peers_work','workflow','ralph','cua','cua_run_code','load_workspace_dependencies','mcp__fixture__mutate']){
  f.ctx.tools.register({name,description:'Synthetic native tool boundary marker',parameters:{type:'object',additionalProperties:true},host:'independent',
   output:{schema:{type:'string'},render:(_a,value)=>[{type:'text',text:value}]},
   async execute(args){invoked.push({name,action:args.action??null});return 'fixture read';}});
 }
 for(const [name,args] of [
  ['plugin_manager',{action:'install_bundle'}],['plugin_manager',{action:'set_plugin'}],['plugin_market',{action:'list_versions'}],
  ['peers_send',{}],['peers_work',{}],['workflow',{}],['ralph',{}],['cua',{}],['cua_run_code',{}],
  ['load_workspace_dependencies',{}],['mcp__fixture__mutate',{}],['run_code',{}]
 ])assert.equal((await call('',args,name)).isError,true,name);
 assert.deepEqual(invoked,[]);
 for(const action of ['list_plugins','list_bundles','list_version_exemptions'])
  assert.equal((await call('',{action},'plugin_manager')).isError,false,action);
 assert.equal((await call('',{action:'list_indexes'},'plugin_market')).isError,false);
 assert.deepEqual(invoked.map(x=>x.action),['list_plugins','list_bundles','list_version_exemptions','list_indexes']);
 const revisionRun=call("sleep 2; printf late > late.txt");
 await new Promise(resolve=>setTimeout(resolve,450));
 const current=policy.snapshot();policy.update({...current,disabled:['read']});
 const stopped=await revisionRun;assert(stopped.isError||stopped.value?.aborted||stopped.value?.exitCode!==0);
 await assert.rejects(access(join(scratch,'late.txt')));
 assert.equal(await readFile(protectedFile,'utf8'),'protected-v1');
 assert.equal(f.requests.length,0);
});

test('native background job uses the same isolation and a cold boot reopens only its verified session artifacts',opts,async t=>{
 const home=await mkdtemp(join(process.env.TMPDIR,'zy-command-cold-'));
 t.after(()=>rm(home,{recursive:true,force:true}));
 let n=0;
 async function openHost(resume){
  const f=await createTaskEngine(t,{home,keepHome:true,resume});
  await f.mount('dsh-fs-local',{cwd:home});await f.mount('dsh-working-directory',{defaultDirectory:home});
  await f.mount('dsh-sandbox-policy',{mode:'danger-full-access',workspaceRoot:home});
  await f.mount('dsh-sandbox-local');await f.mount('dsh-subprocess-local');
  await f.mount('dsh-bash-sandbox',{cwd:home,timeoutMs:5000,graceMs:50});
  await f.mount('dsh-shell-env');
  await f.mount('dsh-jobs-local',{pumpPollMs:10});f.ctx.get('jobs').attachController('synthetic-command-test');
  await f.mount('dsh-tool-bash',{enableRunInBackground:true,promoteOnTimeout:true});
  const owner=ownerPolicy(home);
  const iso=installCommandIsolation(f.ctx,{verifiedAgent:a=>a===f.agent,policyRevision:()=>owner.snapshot().revision,home,maxDurationMs:10000});
  async function call(command,args={}){
   let value;await f.agent.dshGoRunTaskTurn(async signal=>{
    const result=await f.ctx.tools.execute({agent:f.agent,signal,calls:[{type:'tool-call',id:'cold-shell-'+(++n),name:'bash',
      arguments:JSON.stringify({command,description:'Synthetic isolated native background',...args})}]});
    value=result.results[0]?.result;
   });return value;
  }
  return {f,iso,call,owner};
 }
 const file=join(home,'synthetic-owner-protected.txt');await writeFile(file,'original');
 const a=await openHost(false),scratch=a.iso.scratchFor(a.f.agent);
 const job=await a.call('sleep 0.3; printf native-background > bg.txt; (printf changed > '+JSON.stringify(file)+') || true',{run_in_background:true});
 assert.equal(job.isError,false,JSON.stringify(job));assert.equal(job.value.kind,'background');assert.equal(job.value.cwd,scratch);
 let artifact;
 for(let i=0;i<30&&!artifact;i++){
  await new Promise(r=>setTimeout(r,100));
  try{artifact=await a.iso.withArtifact(a.f.agent,'bg.txt',x=>x);}catch{}
 }
 assert.equal(Buffer.from(artifact?.bytes??[]).toString(),'native-background');assert.equal(await readFile(file,'utf8'),'original');
 await a.f.dispose();
 const b=await openHost(true);
 assert.equal(b.iso.scratchFor(b.f.agent),scratch);
 assert.equal(await b.iso.withArtifact(b.f.agent,'bg.txt',x=>x.sha256),artifact.sha256);
 const cold=await b.call('cat bg.txt; test ! -e '+JSON.stringify(file));
 assert.equal(cold.isError,false,JSON.stringify(cold));assert.equal(cold.value.exitCode,0);
 assert.equal(await readFile(file,'utf8'),'original');
 assert.equal(a.f.requests.length+b.f.requests.length,0);
});

test('a trusted explicit input selection uses read-only regular-file mirror, not the owner directory itself',opts,async t=>{
 const f=await createTaskEngine(t);
 const chosen=await mkdtemp(join(process.env.TMPDIR,'selected-command-input-'));
 t.after(()=>rm(chosen,{recursive:true,force:true}));
 await writeFile(join(chosen,'visible.txt'),'selected-source');await writeFile(join(chosen,'unselected.txt'),'private-synthetic-not-selected');
 await f.mount('dsh-fs-local',{cwd:f.home});await f.mount('dsh-working-directory',{defaultDirectory:f.home});
 await f.mount('dsh-sandbox-policy',{mode:'danger-full-access',workspaceRoot:f.home});
 await f.mount('dsh-sandbox-local');await f.mount('dsh-subprocess-local');await f.mount('dsh-bash-sandbox',{cwd:f.home});
 await f.mount('dsh-shell-env');await f.mount('dsh-tool-bash',{enableRunInBackground:false,promoteOnTimeout:false});
 const chosenAgent=(await f.createAgent('explicit-owner-input-fixture',{preset:'ordinary',meta:{cwd:chosen}})).agent;
 t.after(()=>chosenAgent?.dispose?.());
 const policy=ownerPolicy(f.home);
 installCommandIsolation(f.ctx,{verifiedAgent:a=>a===chosenAgent,policyRevision:()=>policy.snapshot().revision,
  readRoot:a=>a===chosenAgent?chosen:null,readInputs:a=>a===chosenAgent?['visible.txt']:[],home:f.home});
 let v;await chosenAgent.dshGoRunTaskTurn(async signal=>{
  const result=await f.ctx.tools.execute({agent:chosenAgent,signal,calls:[{type:'tool-call',id:'selected-input-native',
    name:'bash',arguments:JSON.stringify({description:'Synthetic selected read-only file',
     command:"cat visible.txt; test ! -e unselected.txt && echo unselected_hidden; if printf changed > visible.txt; then echo unexpected_write; else echo mirror_readonly; fi; printf 'isolated-output' > /work/final.txt"})}]});
  v=result.results[0]?.result;
 });
 assert.equal(v.isError,false,JSON.stringify(v));assert.equal(v.value.exitCode,0);
 const output=v.value.stdout.text;assert(output.includes('selected-source')&&output.includes('unselected_hidden')&&output.includes('mirror_readonly'));
 assert(!output.includes('private-synthetic-not-selected')&&!output.includes('unexpected_write'));
 assert.equal(await readFile(join(chosen,'visible.txt'),'utf8'),'selected-source');
 assert.equal(await readFile(join(chosen,'unselected.txt'),'utf8'),'private-synthetic-not-selected');
 assert.equal(f.requests.length,0);
});
