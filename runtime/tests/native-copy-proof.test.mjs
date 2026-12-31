import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,symlink,link,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validatePlan,bindPlan,advance,verdict} from '../bridge/dsh-go-bridge/lib/companion/control-plan.js';
import {subjectCandidates} from '../bridge/dsh-go-bridge/lib/companion/plan-subject.js';
import {copyIntent,copyWitness,currentCopyProofs,selectedCopyProofs,publishedNativeCall,currentPublishedProofs} from '../bridge/dsh-go-bridge/lib/companion/native-copy-proof.js';
import {createWorkspaceDeliverableReader} from '../bridge/dsh-go-bridge/lib/zy-life/deliverable-reader.js';
import {collectWorkEvidence} from '../bridge/dsh-go-bridge/lib/companion/control-work-evidence.js';
const owner={id:'literal-owner',text:'先读已有 calibration-a.txt，保留原文件，把它原文复制到 mixed-calibration.txt，并独立读回目标，最后给我。',ledger:[]};
const src='calibration-a.txt',dst='mixed-calibration.txt',cwd='/scope';
const body='合成实际原始资料，结尾换行必须保留。\n';
const make=(explicit=true)=>{
  const steps=[{goal:'读取 '+src,expect:'原资料',proof:'source',file:src,dependsOn:[]},
    {goal:'原样复制为 '+dst,expect:'新产物字节一致',proof:'artifact',file:dst,dependsOn:[1],...(explicit?{copyFrom:1}:{})},
    {goal:'独立读回目标文件',expect:'完整且一致',proof:'artifact',readbackOf:2,dependsOn:[2]}];
  const proposed=validatePlan({steps},owner);assert.ok(proposed.plan,proposed.error);
  return bindPlan(proposed.plan,'task');
};
const hash='a'.repeat(64),sv={exists:true,bytes:41,sha256:hash,version:'1'.repeat(64)},dv={...sv,version:'2'.repeat(64)};
const cmd='cd /scope && cp calibration-a.txt mixed-calibration.txt && wc -c calibration-a.txt mixed-calibration.txt && cmp calibration-a.txt mixed-calibration.txt && echo IDENTICAL';
const guarded='wc -c -- '+src+' && sha256sum -- '+src+' && cp -- '+src+' '+dst+' && cmp -- '+src+' '+dst+' && echo CMP_OK && wc -c -- '+dst+' && sha256sum -- '+dst;
const end=(seq=35)=>({seq,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}});
const ev=(seq,name,file)=>{
  const id='call'+seq;
  return [{seq,type:'tool/call',data:{name,turn:2,step:seq,callId:id,arguments:JSON.stringify({file_path:file,...(name==='write'?{content:'missing newline'}:{})})}},
    {seq:seq+1,type:'tool/result',sourceEventSeqs:[seq],data:{turn:2,step:seq,message:{role:'tool',source:{kind:'tool',callId:id},isError:false,toolCallId:id,content:[{type:'text',text:'<path>/scope/'+file+'</path>\n<type>file</type>\n<content>\n1: synthetic\n</content>'}]}}}];
};
function shell(command=cmd){
 const data={owner:'work',kind:'bash',toolCall:{callId:'copy',rootCallId:'copy'},label:command,jobId:'job'};
 return [{seq:5,type:'tool/call',data:{name:'bash',turn:2,step:5,callId:'copy',arguments:JSON.stringify({command})}},
 {seq:6,type:'job/registered',data:{...data}},
 {seq:7,type:'job/settled',data:{...data,status:'completed',cause:'producer',producerReported:true,detail:'exit code: 0'}},
 {seq:8,type:'tool/result',sourceEventSeqs:[5],data:{turn:2,step:5,meta:{cwd,'dsh-go/companion-result':{v:1,runId:'copy',runKind:'command',result:'unknown',exitCode:0,durationMs:1,passed:null,failed:null,skipped:null}},message:{role:'tool',source:{kind:'tool',callId:'copy'},toolCallId:'copy',isError:false,content:[{type:'text',text:'untrusted stdout'}]}}}];
}
const history=(command=cmd)=>[...ev(2,'read',src),...shell(command),...ev(9,'read',dst)];
const checks={decision:'accept',checks:[{step:1,refs:[3],finding:'实际读取原件'},{step:2,refs:[10],finding:'实际按字节复制'},{step:3,refs:[10],finding:'独立读回新文件'}]};
const record=(p,override={})=>{p.copyInitial={sessionId:'work',sources:[{file:src,version:sv}]};p.copyFileReads=[{file:src,sessionId:'work',callId:'call2',version:sv},{file:dst,sessionId:'work',callId:'call9',version:dv}];p.copyAttempts=[{source:src,destination:dst,sessionId:'work',callId:'copy',sourceVersion:sv,destinationVersion:dv,...override}];return p;};
const fold=(p,events=history(),trusted=true)=>{advance(p,events,{anchorSeq:1,turn:2},cwd,{nativeBashTrusted:trusted,sessionId:'work'});return p;};
test('natural reference, explicit and inferred structural copy contract',()=>{
  for(const explicit of [true,false]){
    const p=make(explicit);assert.equal(p.copy,undefined);assert.equal(copyIntent(p,cwd,{command:cmd})?.supported,true);
    assert.equal(copyIntent(p,cwd,{command:'cp -- '+src+' '+dst})?.supported,true);assert.equal(copyIntent(p,cwd,{command:guarded})?.supported,true);
    fold(record(p),history(explicit?guarded:cmd));assert.equal(p.evidence.find(e=>e.seq===8)?.copyWitness?.sourceVersion.sha256,hash);
    assert.deepEqual(subjectCandidates(p),[{step:1,refs:[3]},{step:2,refs:[8,10]},{step:3,refs:[10]}]);
    assert.equal(verdict(p,checks).ok,true);
  }
});
test('no arbitrary shell, external destinations, wrong producer or replaced native stdout',()=>{
 for(const command of [cmd+' && touch '+dst,cmd+'; echo IDENTICAL','cp '+src+' ../'+dst,'cp '+src+' /tmp/'+dst,
   'cp -- a.txt '+dst,'cp '+src+' '+src,'cp -a '+src+' '+dst,'cd /other && cp '+src+' '+dst,
   'echo IDENTICAL && cp '+src+' '+dst,'sha256sum '+dst+' && cp '+src+' '+dst,'touch '+src+' && cp '+src+' '+dst,'cp '+src+' '+dst+' && cp '+src+' '+dst,'cp '+src+' '+dst+' && cmp different.txt '+dst]){
   const p=record(make());fold(p,history(command));assert.equal(verdict(p,checks).ok,false,command);
 }
 for(const x of [{source:'/tmp/foreign.txt'},{destination:'other.txt'},{callId:'other'},{sessionId:'other'},{sourceVersion:undefined},{destinationVersion:{...dv,sha256:'3'.repeat(64)}}]){
   assert.equal(verdict(fold(record(make(),x)),checks).ok,false);
 }
 assert.equal(verdict(fold(record(make()),history(),false),checks).ok,false);
 for(const change of [evs=>evs[2].data.step=1,evs=>evs[3].data.owner='other',evs=>evs[4].data.status='failed',evs=>evs[5].data.meta.cwd='/other',evs=>evs[5].data.meta['dsh-go/companion-result'].exitCode=2,evs=>evs[5].sourceEventSeqs=[2]]){
   const events=history();change(events);assert.equal(verdict(fold(record(make()),events),checks).ok,false);
 }
});
test('explicit or actual copy cannot be replaced with last-write text, stale read, or version-changed source/target',async()=>{
 const p=fold(record(make(false)));
 assert.equal(await currentCopyProofs(p,checks,path=>path===src?sv:dv),true);
 assert.equal(await currentCopyProofs(p,checks,path=>({...(path===src?sv:dv),version:'b'.repeat(64)})),false);
 assert.equal(await currentCopyProofs(p,checks,path=>path===src?{...sv,sha256:'b'.repeat(64)}:dv),false);
 const staleSource=record(make());staleSource.copyFileReads[0].version={...sv,version:'9'.repeat(64)};
 assert.equal(verdict(fold(staleSource),checks).ok,false);
 const earlyRead=history();earlyRead[6].seq=4;earlyRead.sort((a,b)=>a.seq-b.seq);
 assert.equal(verdict(fold(record(make()),earlyRead),checks).ok,false);
 const stale=structuredClone(checks);stale.checks[2].refs=[8];assert.equal(verdict(structuredClone(p),stale).ok,false);
 fold(p,[...history(),...ev(12,'write',dst),...ev(14,'read',dst)]);
 const latest=structuredClone(checks);latest.checks[1].refs=[15];latest.checks[2].refs=[15];
 assert.equal(verdict(p,latest).ok,false);
 const explicit=fold(make(),[...ev(2,'read',src),...ev(12,'write',dst),...ev(14,'read',dst)]);
 assert.equal(verdict(explicit,latest).ok,false);
 assert.equal(copyWitness(sv,sv,dv,dv),null);assert.equal(copyWitness(sv,{...sv,version:'f'.repeat(64)},dv),null);
});
test('actual host bytes/version witness rejects links, outside paths and same-byte replacement',async t=>{
 const root=await mkdtemp(join(tmpdir(),'zy-copy-unit-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const reader=createWorkspaceDeliverableReader({webCtx:{get:()=>({resolveAgent:async()=>({agent:{session:{header:{cwd:root}}}})})}});
 const meta=path=>reader.readMetadata({chatSessionId:'owner',path,expectedCwd:root,strictVersion:true});
 await writeFile(join(root,src),body);await writeFile(join(root,dst),body);
 const a=await meta(src),b=await meta(dst);assert.ok(copyWitness(a,a,b));
 await symlink(src,join(root,'link.txt'));assert.equal((await meta('link.txt')).exists,false);
 await link(join(root,src),join(root,'hard.txt'));assert.equal((await meta(src)).exists,false);
 assert.equal((await meta('../outside-test.txt')).exists,false);
 await rm(join(root,'hard.txt'));const prior=await meta(src);
 await new Promise(r=>setTimeout(r,5));await writeFile(join(root,src),body);
 assert.equal(copyWitness(prior,await meta(src),b),null);
 assert.equal((await readFile(join(root,dst),'utf8')),body);
});

test('actual per-file versions preserve only unchanged bound source/destination across opaque native diagnostics',async()=>{
  // Same original Q4 sequence: initial pwd/ls, source read, independent
  // diagnostic, cp+cmp, additional opaque read-only-looking diagnostic, then read.
  // Do not certify the diagnosticians themselves or assume their commands are safe.
  const cp=shell().map(e=>({...e,seq:e.seq+4,...(e.sourceEventSeqs?{sourceEventSeqs:e.sourceEventSeqs.map(n=>n+4)}:{})}));
  const events=[...ev(2,'bash','opaque-before'),...ev(4,'read',src),...ev(6,'bash','opaque-source'),...cp,
    ...ev(13,'bash','opaque-after'),...ev(15,'read',dst)];
  const refs={decision:'accept',checks:[{step:1,refs:[5],finding:'原件实读'},{step:2,refs:[12,16],finding:'同源字节副本'},{step:3,refs:[16],finding:'独立读回'}]};
  const bound=()=>{
    const p=record(make());
    p.copyFileReads[0].callId='call4';p.copyFileReads[1].callId='call15';
    return p;
  };
  const p=fold(bound(),events);
  assert.equal(p.opaqueFileEvent,14);assert.equal(p.evidence.find(e=>e.seq===5)?.lineageUnknown,undefined);
  assert.equal(p.evidence.find(e=>e.seq===16)?.lineageUnknown,undefined);
  assert.deepEqual(subjectCandidates(p),refs.checks.map(({step,refs})=>({step,refs})));
  assert.equal(await currentCopyProofs(p,refs,path=>path===src?sv:dv),true);
  assert.equal(verdict(structuredClone(p),refs).ok,true);
  for(const change of [
    q=>delete q.copyInitial,
    q=>q.copyInitial.sources=[],
    q=>q.copyInitial.sessionId='another-worker',
    q=>q.copyInitial.sources[0].version={...sv,version:'5'.repeat(64)},
    q=>q.copyFileReads[0].version={...sv,version:'6'.repeat(64)},
    q=>q.copyFileReads[1].version={...dv,version:'7'.repeat(64)},
    q=>q.copyFileReads.pop()
  ]){
    const q=bound();change(q);fold(q,events);
    assert.equal(verdict(q,refs).ok,false);
  }
  // A later opaque command has no global power to wash or invalidate file
  // versions; final current metadata is still an independent required check.
  const late=fold(bound(),[...events,...ev(18,'bash','opaque-later')]);
  assert.equal(await currentCopyProofs(late,refs,path=>path===src?sv:dv),true);
  assert.equal(await currentCopyProofs(late,refs,path=>path===src?sv:{...dv,version:'8'.repeat(64)}),false);
});

test('command publication has a separate native write witness and cannot satisfy a required original-byte copy',async()=>{
  const output='derived.txt',args={source:'result.txt',destination:output};
  const proposed=validatePlan({steps:[
    {goal:'生成 derived.txt',expect:'计算结果',proof:'artifact',file:output,dependsOn:[]},
    {goal:'独立回读',expect:'结果内容',proof:'artifact',readbackOf:1,dependsOn:[1]}
  ]},{id:'owner',text:'通过离线计算创建 derived.txt，读回给我。',ledger:[]});assert.ok(proposed.plan,proposed.error);
  const publicationRecord={method:'native-command-publication-v1',source:args.source,destination:output,sessionId:'work',callId:'published',destinationVersion:dv};
  const call={seq:5,type:'tool/call',data:{name:'zy_publish_command_file',callId:'published',step:5,turn:2,arguments:JSON.stringify(args)}};
  const result={seq:6,type:'tool/result',sourceEventSeqs:[5],data:{turn:2,step:5,message:{role:'tool',source:{kind:'tool',callId:'published'},toolCallId:'published',isError:false,content:[{type:'text',text:JSON.stringify({ok:true,kind:'native-command-publication',destination:output,bytes:dv.bytes,sha256:dv.sha256})}]}}};
  assert.ok(publishedNativeCall([publicationRecord],call,result,'work',cwd));
  for(const bad of [{...publicationRecord,sessionId:'other'},{...publicationRecord,source:'different.txt'},
    {...publicationRecord,callId:'other'},{...publicationRecord,destinationVersion:{...dv,sha256:'e'.repeat(64)}}])
    assert.equal(publishedNativeCall([bad],call,result,'work',cwd),null);
  const current=bindPlan(proposed.plan,'task');
  current.publications=[publicationRecord];current.copyFileReads=[{file:output,sessionId:'work',callId:'call9',version:dv}];
  const events=[call,result,...ev(9,'read',output)];
  fold(current,events,false);
  const verify={decision:'accept',checks:[{step:1,refs:[6,10],finding:'真实生成并发布'},{step:2,refs:[10],finding:'独立回读'}]};
  assert.equal(await currentPublishedProofs(current,verify,()=>dv),true);
  assert.equal(await currentPublishedProofs(current,verify,()=>({...dv,version:'5'.repeat(64)})),false);
  assert.equal(verdict(structuredClone(current),verify).ok,true);
  const missing=structuredClone(verify);missing.checks[1].refs=[6];
  assert.equal(verdict(structuredClone(current),missing).ok,false);
  const overwritten=structuredClone(current);
  fold(overwritten,[...events,...ev(12,'write',output),...ev(14,'read',output)]);
  const latest={decision:'accept',checks:[{step:1,refs:[13,15],finding:'不同生产者'},{step:2,refs:[15],finding:'独立读回'}]};
  assert.equal(verdict(overwritten,latest).ok,false);
  const required=record(make());
  const copyCall={...call,data:{...call.data,arguments:JSON.stringify({...args,destination:dst})}};
  const copyResult={...result,data:{...result.data,message:{...result.data.message,content:[{type:'text',text:JSON.stringify({ok:true,kind:'native-command-publication',destination:dst,bytes:dv.bytes,sha256:dv.sha256})}]}}};
  required.publications=[{...publicationRecord,destination:dst}];required.copyAttempts=[];
  fold(required,[...ev(2,'read',src),copyCall,copyResult,...ev(9,'read',dst)],false);
  assert.equal(verdict(required,checks).ok,false);
});
