import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {collectWorkEvidence} from '../bridge/dsh-go-bridge/lib/companion/control-work-evidence.js';
import {SIGNAL_META,validateCommittedRunResult,projectRunResult} from '../bridge/dsh-go-bridge/lib/companion/signals-schema.js';

const row={taskId:'task-fixture',standardWork:true,cwd:'/synthetic/workspace',work:{sessionId:'native-worker-1',promptRequestId:'exact-native-prompt'}};
const prompt={role:'user',source:{kind:'user',rpcId:row.work.promptRequestId}};
const ev=(seq,type,data={},extra={})=>({seq,type,data,...extra});
const anchor=()=>ev(1,'agent/inbox/spliced',{inserted:[prompt]});
const start=()=>ev(2,'turn/start',{turn:1});
const finish=(seq,kind='completed')=>ev(seq,'turn/end',{turn:1,reason:{kind}});
const call=(seq,name,args={},step=1,id='c-'+seq)=>ev(seq,'tool/call',{turn:1,step,name,arguments:JSON.stringify(args),callId:id});
const result=(seq,c,body='tool output',error=false,meta)=>ev(seq,'tool/result',{turn:1,step:c.data.step,message:{role:'tool',source:{kind:'tool',callId:c.data.callId},toolCallId:c.data.callId,isError:error,content:[{type:'text',text:body}]},...(meta?{meta:{[SIGNAL_META]:meta}}:{})},{sourceEventSeqs:[c.seq]});
const run=(middle=[],extra={})=>{const events=[anchor(),start(),...middle,finish(middle.at(-1)?.seq+1||3)];return collectWorkEvidence({row,events,coverage:true,location:{anchorSeq:1,turn:1,end:events.at(-1)},...extra});};
const native=(c,kind='test',status='succeeded',exitCode=0)=>({v:1,runId:c.data.callId,runKind:kind,result:status,exitCode,durationMs:10,passed:null,failed:null,skipped:null});
const rendered=(p,text)=>`<path>${p}</path>\n<type>file</type>\n<content>\n${text}\n</content>`;
const digest=s=>createHash('sha256').update(s).digest('hex');

test('completed no-tool result not asserted as success, no false negative for knowledge-only tasks',async()=>{
  const evidence=await run([ev(3,'assistant/message',{turn:1,message:{content:[{type:'text',text:'I created SECRET_FILE'}]}})]);
  assert.equal(evidence.coverage,'complete');assert.equal(evidence.terminal,'completed');
  assert.deepEqual(evidence.tools,{called:0,paired:0,failed:0,unknown:0,omitted:0});
  assert.deepEqual(evidence.facts,[]);assert.ok(evidence.limitations.includes('no-native-tool-evidence'));
  assert.doesNotMatch(JSON.stringify(evidence),/SECRET_FILE|I created/);
});
test('native tool failure with successful terminal is retained as failure, not model claimed success',async()=>{
  const c=call(3,'read',{file_path:'missing.txt'}), r=result(4,c,'secret error for /private/path',true);
  const evidence=await run([c,r,ev(5,'assistant/message',{turn:1,message:{content:[{type:'text',text:'all done'}]}})]);
  assert.equal(evidence.terminal,'completed');assert.equal(evidence.tools.failed,1);
  assert.deepEqual(evidence.facts,[{tool:'read',kind:'file-read',status:'failed',callSeq:3,resultSeq:4}]);
  assert.doesNotMatch(JSON.stringify(evidence),/private|missing\.txt|all done/);
});
test('exact real write/read anchored, independently matched file content without leaking path or hash',async()=>{
  const p=row.cwd+'/real-result.txt', content='PRIVATE_SYNTHETIC_RESULT\n';
  const w=call(3,'write',{file_path:p,content}), wr=result(4,w,rendered(p,'Created file'));
  const read=call(5,'read',{file_path:p},2), rr=result(6,read,rendered(p,'1: PRIVATE_SYNTHETIC_RESULT\n\n(End of file - total 1 lines)'));
  const seen=[];
  const proof=await run([w,wr,read,rr],{verifyFile:async a=>{seen.push(a);return {exists:true,bytes:Buffer.byteLength(content),sha256:digest(content),content:'never leak'};}});
  assert.equal(seen.length,1);assert.equal(seen[0].relativePath,'real-result.txt');assert.equal(seen[0].readResultSeq,6);assert.equal(seen[0].readAfterWrite,true);
  assert.equal(proof.facts[0].fileRef,proof.facts[1].fileRef);
  assert.deepEqual(proof.facts[0].readback,{status:'matches-write',bytes:Buffer.byteLength(content)});
  assert.equal(proof.facts[1].readAfterWrite,4);
  assert.doesNotMatch(JSON.stringify(proof),/PRIVATE|real-result\.txt|never leak|sha256/);
});
test('shell exit metadata exactly paired, trusted pinned producer required, test counts never inferred',async()=>{
  const a=call(3,'bash',{command:'private command'}), b=call(5,'bash',{command:'private compound'},2);
  const middle=[a,result(4,a,'fake stdout [exit code: 0]',false,native(a,'test','failed',1)),b,result(6,b,'all tests passed',false,native(b,'command','unknown',0))];
  const proof=await run(middle,{nativeBashTrusted:true});
  assert.deepEqual(proof.facts.map(f=>[f.status,f.exitCode,f.runKind,f.runResult]),[['failed',1,'test','failed'],['unknown',0,'command','unknown']]);
  assert.equal(proof.tools.failed,1);assert.equal(proof.tools.unknown,1);
  assert.doesNotMatch(JSON.stringify(proof),/private|stdout|all tests|passed/);
  const untrusted=await run(middle);
  assert.deepEqual(untrusted.facts.map(f=>[f.status,f.exitCode]),[['unknown',null],['unknown',null]]);
  assert.ok(untrusted.limitations.includes('process-exit-unverified'));
});
test('metadata validator remains strict and SSE exact same original contract',()=>{
  const c=call(3,'bash',{command:'test'});
  const source={sessionId:'x',turn:1,step:1,callId:c.data.callId,seq:4};
  const valid={source,metadata:native(c)};
  assert.deepEqual(validateCommittedRunResult(valid),valid);
  const e=projectRunResult(valid,'00000000-0000-4000-8000-000000000000');
  assert.equal(e.payload.exitCode,0);assert.equal(e.payload.passed,null);assert.equal(e.source.seq,4);
  assert.equal(validateCommittedRunResult({...valid,metadata:{...valid.metadata,passed:1}}),null);
  assert.equal(validateCommittedRunResult({...valid,metadata:{...valid.metadata,runId:'wrong'}}),null);
  assert.equal(projectRunResult(valid,'not a generation'),null);
});
test('sourceEventSeqs/turn/step/call identity mismatches and duplicate result do not grant success',async()=>{
  const c=call(3,'bash'), base=result(4,c,'text',false,native(c));
  for(const malformed of [
    {...base,sourceEventSeqs:[999]},
    {...base,sourceEventSeqs:[3,999]},
    {...base,data:{...base.data,step:2}},
    {...base,data:{...base.data,message:{...base.data.message,source:{kind:'tool',callId:'wrong'}}}},
    {...base,data:{...base.data,message:{...base.data.message,toolCallId:'wrong'}}},
    {...base,data:{...base.data,turn:2}},
  ]){
    const e=await run([c,malformed],{nativeBashTrusted:true});
    assert.equal(e.tools.paired,0);assert.equal(e.facts[0].status,'unknown');assert.equal(e.facts[0].exitCode,undefined);
  }
  const duplicate=await run([c,base,{...base,seq:5}],{nativeBashTrusted:true});
  assert.equal(duplicate.tools.paired,0);assert.ok(duplicate.limitations.includes('duplicated-tool-result'));
});
test('partial page reports positive facts only, no absence/readback; missing real anchor or foreign prompt unverified',async()=>{
  const c=call(3,'read',{file_path:'safe.txt'}),r=result(4,c,rendered(row.cwd+'/safe.txt','1: safe'));
  const seen=[];
  const partial=await run([c,r],{coverage:false,verifyFile:a=>seen.push(a)});
  assert.equal(partial.coverage,'partial');assert.equal(partial.tools.paired,1);assert.equal(seen.length,0);
  const noTool=await run([],{coverage:false});assert.ok(!noTool.limitations.includes('no-native-tool-evidence'));
  const evs=[start(),c,r,finish(5)];
  const missing=await collectWorkEvidence({row,events:evs,coverage:true,location:{anchorSeq:1,turn:1,end:evs.at(-1)}});
  assert.equal(missing.coverage,'unknown');assert.equal(missing.facts.length,0);
  const mixed=await run([ev(3,'user/message',{source:{kind:'user',rpcId:'foreign'}}),call(4,'read')]);
  assert.equal(mixed.coverage,'unknown');assert.ok(mixed.limitations.includes('mixed-or-ambiguous-turn'));
  const gap=await run([call(4,'read'),result(5,call(4,'read'))]);assert.equal(gap.coverage,'partial');assert.ok(gap.limitations.includes('history-gap'));
});
test('sensitive, foreign, host, partial or failed reads/writes never invoke file readback',async()=>{
  for(const args of [
    {file_path:row.cwd+'/.env',content:'secret'},
    {file_path:'/other/file',content:'secret'},
    {file_path:row.cwd+'/normal.txt',host:'foreign',content:'secret'},
    {file_path:row.cwd+'/normal.txt',sandbox_permissions:'extra',content:'secret'},
    {file_path:row.cwd+'/normal.txt',offset:1,content:'secret'}
  ]){
    const c=call(3,'write',args), proof=await run([c,result(4,c,rendered(args.file_path,'Created file'))],{verifyFile:()=>assert.fail('unauthorized readback')});
    assert.equal(proof.facts[0].status,'unknown');assert.equal(proof.facts[0].fileRef,undefined);
    assert.doesNotMatch(JSON.stringify(proof),/\.env|secret|foreign|normal\.txt|other\/file/);
  }
  const w=call(3,'write',{file_path:row.cwd+'/safe',content:'contents'});
  const proof=await run([w,result(4,w,'Created file',true)],{verifyFile:()=>assert.fail('failed result')});assert.equal(proof.tools.failed,1);
});
test('simultaneous read not falsely called after write and current bytes mismatch stays explicit',async()=>{
  const p=row.cwd+'/safe',w=call(3,'write',{file_path:p,content:'actual'}),r=call(4,'read',{file_path:p});
  const proof=await run([w,r,result(5,w,rendered(p,'Created file')),result(6,r,rendered(p,'1: old'))],
    {verifyFile:async a=>{assert.equal(a.readAfterWrite,false);return {exists:true,bytes:3,sha256:digest('different')};}});
  assert.equal(proof.facts[1].readAfterWrite,undefined);assert.equal(proof.facts[0].readback.status,'differs-from-write');
  assert.ok(proof.limitations.includes('durable-file-mismatch'));
});
test('terminal max-tokens separate from paired positive fact and no file contents on evidence output',async()=>{
  const c=call(3,'read',{file_path:'safe'}),r=result(4,c,rendered(row.cwd+'/safe','1: sensitive raw data'));
  const events=[anchor(),start(),c,r,finish(5,'max-tokens')];
  const proof=await collectWorkEvidence({row,events,coverage:true,location:{anchorSeq:1,turn:1,end:events.at(-1)}});
  assert.equal(proof.terminal,'max-tokens');assert.equal(proof.tools.paired,1);assert.ok(proof.limitations.includes('worker-output-truncated'));
  assert.doesNotMatch(JSON.stringify(proof),/sensitive raw data/);
});

test('real Work bridge notice and original user message after turn/start do not mix task identity',async()=>{
  const ordinary=ev(3,'user/message',{id:'runtime-notice-uuid',source:{kind:'plugin:dsh-go-bridge',plugin:'dsh-go-bridge',form:'notice'},content:[{type:'text',text:'trusted runtime context'}]});
  const actual=ev(4,'user/message',prompt);
  const c=call(5,'read',{file_path:'safe'}),r=result(6,c,rendered(row.cwd+'/safe','1: safe'));
  assert.equal((await run([ordinary,actual,c,r])).coverage,'complete');
  const other={...ordinary,data:{...ordinary.data,id:'muse-ABCDEFGHIJKLMNOPQRSTUV-p'}};
  const mixed=await run([other,actual,c,r]);assert.equal(mixed.coverage,'unknown');assert.ok(mixed.limitations.includes('mixed-or-ambiguous-turn'));
});

test('anchor-to-start hole or conflicting exact event sequence cannot prove original turn',async()=>{
  const events=[anchor(),ev(3,'turn/start',{turn:1}),call(4,'bash'),finish(5)];
  const result=await collectWorkEvidence({row,events,coverage:{covered:true},location:{anchorSeq:1,turn:1,end:events.at(-1)}});
  assert.equal(result.coverage,'unknown');assert.equal(result.facts.length,0);
  const callEvent=call(3,'read',{file_path:'safe'});
  const duplicate=await run([callEvent,{...callEvent,data:{...callEvent.data,name:'write'}},resultFixture(4,callEvent),]);
  assert.equal(duplicate.coverage,'unknown');assert.equal(duplicate.facts.length,0);
});
function resultFixture(seq,c){return result(seq,c,rendered(row.cwd+'/safe','1: safe'));}
test('surface link requires matched bytes in a complete ordinary Work window',async()=>{
  const content='{}';
  for(const [name,coverage,same] of [['报价.zysurface',true,true],['报价.zysurface',true,false],['报价.zysurface',false,true],['sub/a.zysurface',true,true]]){
    const path=row.cwd+'/'+name;
    const write=call(3,'write',{file_path:path,content});
    const proof=await run([write,result(4,write,rendered(path,'Created file'))],{coverage,
      verifyFile:async()=>({exists:true,bytes:2,sha256:digest(same?content:'[]')})});
    const expected=coverage&&same&&!name.includes('/');
    assert.equal(proof.facts[0]?.readback?.artifactPath,expected?name:undefined);
    assert.equal(proof.facts[0]?.readback?.sha256,expected?digest(content):undefined);
  }
});

test('native verification structured refusal cannot be counted as successful tool action',async()=>{
  const a=call(3,'zy_verify',{decision:'accept',checks:[]});
  const b=call(5,'zy_verify',{decision:'insufficient'},2);
  const proof=await run([a,result(4,a,JSON.stringify({ok:false,message:'type mismatch'})),b,result(6,b,JSON.stringify({ok:true,stop:true}))]);
  assert.equal(proof.tools.failed,1);
  assert.deepEqual(proof.facts.map(f=>[f.kind,f.status,f.verificationResult]),[
    ['verification','failed','rejected'],['verification','returned','insufficient']]);
});

test('a later different file at the same native presented path is never attached as the verified original write',async()=>{
  const filePath=row.cwd+'/fixed-result.txt';
  const w=call(3,'write',{file_path:filePath,content:'original\n'});
  const r=call(5,'read',{file_path:filePath},2);
  const p=call(7,'present',{files:[{path:filePath}]},3);
  const presented=ev(8,'deliverables/presented',{turn:1,callId:p.data.callId,files:[{path:filePath}]});
  const middle=[w,result(4,w,rendered(filePath,'Created file')),r,result(6,r,rendered(filePath,'1: original\n\n(End of file - total 1 lines)')),p,presented,result(9,p,'Delivered')];
  const proof=await run(middle,{verifyFile:async()=>({exists:true,bytes:11,sha256:digest('replacement')})});
  assert.equal(proof.facts[0].readback.status,'differs-from-write');
  assert.equal(proof.deliverables,undefined);
  assert.ok(proof.limitations.includes('native-present-version-changed'));
  const matches=await run(middle,{verifyFile:async()=>({exists:true,bytes:9,sha256:digest('original\n')})});
  assert.equal(matches.deliverables.length,1);
  assert.equal(matches.deliverables[0].sha256,digest('original\n'));
});

test('private learning witness recognizes actual native committed read-only digest but not arbitrary shell claims',async()=>{
  const name='transfer.csv',path=row.cwd+'/'+name,content='x,y\n1,2\n',hash=digest(content);
  const w=call(3,'write',{file_path:path,content});
  const p=call(9,'present',{files:[{path}]},3);
  const presented=ev(10,'deliverables/presented',{turn:1,callId:p.data.callId,files:[{path}]});
  async function fold({command='cd "'+row.cwd+'" && wc -c transfer.csv && sha256sum transfer.csv && cat transfer.csv',
      printed=hash,producer=true,trusted=true,changed=false,wrongOwner=false,extraOutput="",merged=false}={}){
    const c=call(5,'bash',{command},2);
    const common={jobId:'actual-bash-job',owner:wrongOwner?'other':row.work.sessionId,kind:'bash',label:command,
      toolCall:{callId:c.data.callId,rootCallId:c.data.callId}};
    const r=result(8,c,`8 ${name}\n${merged?"total,27,10":""}${printed}  ${name}\n${content}${extraOutput}`,false,native(c,'command','unknown',0));
    r.data.meta.cwd=row.cwd;
    const acts=[w,result(4,w,rendered(path,'Created file')),c,ev(6,'job/registered',common),
      ev(7,'job/settled',{...common,status:'completed',cause:'producer',producerReported:producer,detail:'exit code: 0'}),
      r,p,presented,result(11,p,'Delivered')];
    const witnesses=[];
    const evidence=await run(acts,{nativeBashTrusted:trusted,verifyFile:async()=>({exists:true,bytes:8,sha256:changed?digest('other'):hash}),onVerifiedArtifact:x=>witnesses.push(x)});
    return {evidence,witnesses};
  }
  const ok=await fold();
  assert.deepEqual(ok.witnesses,[{writeSeq:3,writeResultSeq:4,readResultSeq:8,presentSeq:10}]);
  assert.equal(ok.evidence.facts.find(f=>f.tool==='bash').status,'unknown'); // exit 0 !== all checks pass
  const multi=await fold({command:'wc -c transfer.csv && sha256sum transfer.csv source.csv && head -3 source.csv',
    extraOutput:digest('source bytes')+'  source.csv\n'});
  assert.deepEqual(multi.witnesses,ok.witnesses);
  assert.deepEqual((await fold({command:'cat transfer.csv && sha256sum transfer.csv && wc -c transfer.csv',merged:true})).witnesses,ok.witnesses);
  for(const command of ['sha256sum transfer.csv ../../outside.csv','sha256sum transfer.csv .env',
    'sha256sum transfer.csv && head -n 5 /etc/passwd','sha256sum transfer.csv && tail -n 2 -- source.csv && cat > newfile'])
    assert.deepEqual((await fold({command})).witnesses,[]);

  for(const negative of [{trusted:false},{printed:digest('incorrect')},{changed:true},{producer:false},{wrongOwner:true},
    {command:'echo '+hash+'  transfer.csv'},{command:'sha256sum other.csv'},
    {command:'sha256sum transfer.csv && rm transfer.csv'},
    {command:'sha256sum transfer.csv; cat transfer.csv'},
    {command:'cd /tmp && sha256sum transfer.csv'},
    {command:'sha256sum transfer.csv && sha256sum transfer.csv'}])
    assert.deepEqual((await fold(negative)).witnesses,[],JSON.stringify(negative));
});

test('same-call real byte witness, exact present and current terminal file form one private learning proof',async()=>{
  const content='synthetic bytes\n',path=row.cwd+'/final.txt',w=call(3,'write',{file_path:path,content});
  const r=result(4,w,rendered(path,'Created file'));
  const proof={v:1,status:'matches-write',callId:w.data.callId,bytes:Buffer.byteLength(content),sha256:digest(content)};
  r.data.meta={'dsh-go/native-write-readback':proof};
  const p=call(5,'present',{files:[{path}]},2), m=ev(6,'deliverables/presented',{turn:1,callId:p.data.callId,files:[{path}]});
  const end=result(7,p,'Presented '+path);
  const witnesses=[],verifyFile=async()=>({exists:true,bytes:proof.bytes,sha256:proof.sha256});
  const e=await run([w,r,p,m,end],{nativeWriteTrusted:true,verifyFile,onVerifiedArtifact:x=>witnesses.push(x)});
  assert.equal(e.facts.find(f=>f.tool==='write').nativeWriteReadback,'matches-write');
  assert.deepEqual(witnesses,[{writeSeq:3,writeResultSeq:4,readResultSeq:4,presentSeq:6,readbackKind:'native-write-readback'}]);
  // No native producer, stale or wrong byte evidence, no presentation, or
  // changed file all fail closed, even if the model says it read the file.
  for(const scenario of [
    {trusted:false}, {p:{...proof,sha256:'b'.repeat(64)}},
    {p:{...proof,callId:'other'}}, {p:{...proof,bytes:123}},
    {current:'b'.repeat(64)}, {skipPresent:true},
  ]){
    const wr={...r,data:{...r.data,meta:{'dsh-go/native-write-readback':scenario.p??proof}}};
    const seen=[];
    await run(scenario.skipPresent?[w,wr]:[w,wr,p,m,end],{nativeWriteTrusted:scenario.trusted!==false,
      verifyFile:async()=>({exists:true,bytes:proof.bytes,sha256:scenario.current??proof.sha256}),onVerifiedArtifact:x=>seen.push(x)});
    assert.equal(seen.length,0,JSON.stringify(scenario));
  }
});

test('declared generated artifact cannot be replaced by a present existing source; real source presentation remains available',async()=>{
  const file='already-existed.txt',path=row.cwd+'/'+file,content='an existing source';
  const rd=call(3,'read',{file_path:path});
  const cel=call(5,'present',{files:[{path}]},2);
  const end=ev(6,'deliverables/presented',{turn:1,callId:cel.data.callId,files:[{path}]});
  const middle=[rd,result(4,rd,rendered(path,'1: '+content)),cel,end,result(7,cel,'Delivered')];
  const metadata=()=>({exists:true,bytes:Buffer.byteLength(content),sha256:digest(content),version:'1'.repeat(64)});
  const requestedArtifact={...row,plan:{proofContract:2,steps:[{proof:'artifact',file}],evidence:[]}};
  const blocked=await run(middle,{row:requestedArtifact,verifyFile:metadata});
  assert.equal(blocked.deliverables,undefined);
  assert.deepEqual(blocked.deliveryObservations,{requested:1,delivered:0,withheld:1});
  assert.ok(blocked.limitations.includes('native-present-artifact-unverified'));
  const source=await run(middle,{row:{...row,plan:{proofContract:2,steps:[{proof:'source',file}],evidence:[{kind:'source',tool:'read',file,seq:4,observedVersion:metadata()}]}},verifyFile:metadata});
  assert.equal(source.deliverables[0].role,'source');
  assert.equal(source.deliverables[0].sha256,digest(content));
});
