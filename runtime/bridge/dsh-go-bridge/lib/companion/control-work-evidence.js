// Ordinary Work receipt evidence. The caller supplies only an actual native
// task event window, not a worker/model-generated transcript. No new model,
// task, or history store. All sensitive arguments/output remain in Work.
import {createHash} from 'node:crypto';
import {isAbsolute,relative,resolve} from 'node:path';
import {fileEvidence} from './control-plan.js';
import {nativeDigestReadback} from './native-file-readback.js';
import {copiedNativeCall,publishedNativeCall,requiredCopies,sameVersion} from './native-copy-proof.js';
import {verifiedNativeWrite} from './native-write-readback.js';
import {calibrateDeliveredResult} from './result-calibration.js';
import {SIGNAL_META,validateCommittedRunResult} from './signals-schema.js';
import {preparationArtifactPath} from './proactive-preparation.js';

const MAX_FACTS=24,MAX_FILES=8,MAX_TEXT=300_000,MAX_WINDOW=2400;
const SAFE_TOOLS=new Set(['read','write','edit','bash','pwsh','glob','grep','web_fetch','zy_search','zy_web_read','zy_browser','terminal_send','terminal_read','terminal_create','present','zy_verify','zy_copy_file','zy_publish_command_file']);
const SENSITIVE_PATH=/(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.git|\.ssh|\.aws|\.gnupg|\.config|[^\\/]*(?:credential|secret|password|token|id_rsa|id_ed25519)[^\\/]*|[^\\/]*\.(?:pem|key|p12|pfx|sqlite|db))(?:$|[\\/])/iu;
const SHA=/^[a-f0-9]{64}$/;
const CONTROLLED_PROMPT=/^muse-[A-Za-z0-9_-]{22}-p$/;
const idx=v=>Number.isSafeInteger(v)&&v>=0;
const positive=v=>Number.isSafeInteger(v)&&v>0;
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const safeId=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\u0000-\u001f\u007f]/u.test(v);
const hash=value=>createHash('sha256').update(value).digest('hex');
function matchesPrompt(message,id){
  return message?.source?.kind==='user'&&message.source.rpcId===id ||
    message?.source?.kind==='plugin:dsh-go-bridge'&&message.source.plugin==='dsh-go-bridge'&&message.id===id;
}
function distinctOwnerPrompt(message,id){
  const source=message?.source;
  return source?.kind==='user'&&safeId(source.rpcId)&&source.rpcId!==id ||
    // The bridge inserts a trusted runtime notice into every standard worker
    // turn. It is not a second independent task; only a different derived
    // native controlled prompt has that identity.
    source?.kind==='plugin:dsh-go-bridge'&&source.plugin==='dsh-go-bridge'&&CONTROLLED_PROMPT.test(message.id??'')&&message.id!==id;
}
function ownerMessages(event){
  if(event.type==='agent/inbox/spliced'&&Array.isArray(event.data?.inserted))return event.data.inserted;
  if(event.type==='user/message')return [event.data];
  return [];
}
function textOf(message){
  if(!Array.isArray(message?.content))return null;
  const blocks=message.content;
  if(blocks.some(b=>b?.type!=='text'||typeof b.text!=='string'))return null;
  let length=0;
  for(const b of blocks){length+=b.text.length;if(length>MAX_TEXT)return null;}
  return blocks.map(b=>b.text).join('\n');
}
function safePath(call,text,cwd) {
  if(!isAbsolute(cwd??'')||typeof text!=='string'||!['read','write','edit'].includes(call.name))return null;
  let args;
  try{args=JSON.parse(call.arguments);}catch{return null;}
  if(!obj(args)||['host','sandbox_permissions','offset','limit'].some(k=>Object.hasOwn(args,k)) ||
    [args.cwd,args.workdir].some(d=>d!==undefined&&(typeof d!=='string'||resolve(cwd,d)!==cwd)))return null;
  const relativePath=fileEvidence(call,text,cwd);
  if(!relativePath||relativePath.length>400||/[\u0000-\u001f\u007f]/u.test(relativePath)||SENSITIVE_PATH.test(relativePath))return null;
  // Only known write args may supply an expected byte digest. This is never
  // exposed to Chat; the hash remains private to the optional readback check.
  const expectedHash=call.name==='write'&&typeof args.content==='string'&&Buffer.byteLength(args.content)<=262144?hash(args.content):null;
  return {relativePath,expectedHash,writeContent:expectedHash&&/\.csv$/iu.test(relativePath)&&Buffer.byteLength(args.content)<=65536?args.content:null};
}
function emptyEvidence() {
  return {v:1,coverage:'unknown',anchorSeq:null,turn:null,endSeq:null,terminal:null,
    tools:{called:0,paired:0,failed:0,unknown:0,omitted:0},facts:[],limitations:[]};
}
function coverageClaim(coverage){return coverage===true||coverage?.complete===true||coverage?.covered===true;}
function terminalKind(event){
  const kind=event?.data?.reason?.kind;
  return ['completed','max-tokens','error','blocked','aborted','interrupted','forked'].includes(kind)?kind:null;
}

/** Plain committed event evidence (turn/call/step/source sequence). */
export async function collectWorkEvidence({row,events,coverage,location,nativeBashTrusted=false,nativeWriteTrusted=false,verifyFile,readOwnerSource,onVerifiedArtifact}={}) {
  const out=emptyEvidence();
  const add=code=>{if(!out.limitations.includes(code))out.limitations.push(code);};
  if(!safeId(row?.work?.sessionId)||!safeId(row?.work?.promptRequestId)||!Array.isArray(events)){
    add('task-anchor-unverified');return out;
  }
  const id=row.work.promptRequestId,expectedAnchor=location?.anchorSeq;
  const expectedTurn=location?.turn,expectedEnd=location?.end?.seq??location?.endSeq;
  const valid=events.filter(e=>obj(e)&&idx(e.seq));
  let incomplete=valid.length!==events.length||valid.length>MAX_WINDOW;
  const sorted=valid.slice(-MAX_WINDOW).sort((a,b)=>a.seq-b.seq);
  const map=new Map(),duplicateSeqs=new Set();
  for(const e of sorted){if(map.has(e.seq)){incomplete=true;duplicateSeqs.add(e.seq);add('duplicate-events');}else map.set(e.seq,e);}
  const ordered=[...map.values()];
  const anchor=map.get(expectedAnchor);
  if(!idx(expectedAnchor)||!positive(expectedTurn)||!anchor||!ownerMessages(anchor).some(m=>matchesPrompt(m,id))){
    add('task-anchor-unverified');return out;
  }
  // An anchor is accepted only when the original prompt was actually present,
  // and this is the first subsequent native start (never a guessed later turn).
  const start=ordered.find(e=>e.seq>=anchor.seq&&e.type==='turn/start');
  if(!start||start.data?.turn!==expectedTurn){add('task-turn-unverified');return out;}
  // If events between the original anchor and first start are missing, a
  // later start cannot prove which turn actually claimed this prompt.
  const anchorToStart=ordered.filter(e=>e.seq>=anchor.seq&&e.seq<=start.seq);
  if(anchorToStart.length!==start.seq-anchor.seq+1){add('task-turn-unverified');add('history-gap');return out;}
  const candidateEnd=ordered.find(e=>e.seq>start.seq&&e.type==='turn/end');
  const end=candidateEnd?.seq===expectedEnd&&candidateEnd.data?.turn===expectedTurn?candidateEnd:null;
  if(!end||!terminalKind(end)){incomplete=true;add('task-terminal-unverified');}
  // Mixed independent owner prompts cannot be assigned to just one task.
  const boundary=end?.seq??ordered.at(-1)?.seq??start.seq;
  const range=ordered.filter(e=>e.seq>=anchor.seq&&e.seq<=boundary);
  if(range.some(e=>duplicateSeqs.has(e.seq))){add('task-turn-unverified');return out;}
  if(range.some(e=>ownerMessages(e).some(m=>distinctOwnerPrompt(m,id)))||
    range.some(e=>e.type==='turn/start'&&e.seq!==start.seq)){
    add('mixed-or-ambiguous-turn');return out;
  }
  for(let i=1;i<range.length;i++)if(range[i].seq!==range[i-1].seq+1){incomplete=true;add('history-gap');break;}
  out.anchorSeq=anchor.seq;out.turn=expectedTurn;out.endSeq=end?.seq??null;out.terminal=terminalKind(end);
  if(!coverageClaim(coverage)||incomplete){out.coverage='partial';add('history-incomplete');}
  else out.coverage='complete';
  if(!out.terminal)add('task-terminal-unverified');
  if(out.terminal==='max-tokens')add('worker-output-truncated');

  const calls=new Map(),results=new Map();
  for(const e of range){
    if(e.seq<=start.seq||(end&&e.seq>=boundary))continue;
    if(!['tool/call','tool/result'].includes(e.type))continue;
    if(e.data?.turn!==expectedTurn){out.tools.unknown++;add('tool-turn-unverified');continue;}
    const d=e.data;
    if(e.type==='tool/call'){
      out.tools.called++;
      if(!safeId(d.callId)||!positive(d.step)||typeof d.name!=='string'){
        out.tools.unknown++;add('tool-identity-unverified');continue;
      }
      calls.set(e.seq,e);
    }else if(e.type==='tool/result'){
      const refs=e.sourceEventSeqs;
      if(!Array.isArray(refs)||refs.length!==1||!idx(refs[0])){
        add('unmatched-tool-result');out.tools.unknown++;continue;
      }
      const call=calls.get(refs[0]),m=d.message;
      if(!call||call.seq>=e.seq||d.step!==call.data.step||
        m?.role!=='tool'||m?.source?.kind!=='tool'||m?.toolCallId!==call.data.callId||m?.source?.callId!==call.data.callId){
        add('unmatched-tool-result');out.tools.unknown++;continue;
      }
      const seen=results.get(call.seq)??[];seen.push(e);results.set(call.seq,seen);
    }
  }
  if(out.coverage==='complete'&&out.tools.called===0&&!out.tools.unknown)add('no-native-tool-evidence');
  const facts=[],files=new Map(),fileRefs=new Map();
  const fileRef=p=>{if(!fileRefs.has(p))fileRefs.set(p,'file-'+(fileRefs.size+1));return fileRefs.get(p);};
  const orderedCalls=[...calls.values()].sort((a,b)=>(results.get(a.seq)?.[0]?.seq??a.seq)-(results.get(b.seq)?.[0]?.seq??b.seq));
  for(const call of orderedCalls){
    const d=call.data,tool=SAFE_TOOLS.has(d.name)?d.name:'other';
    const matching=results.get(call.seq);
    if(matching?.length!==1){
      out.tools.unknown++;add(matching?.length?'duplicated-tool-result':'tool-result-unverified');
      facts.push({tool,callSeq:call.seq,resultSeq:null,kind:'tool',status:'unknown'});continue;
    }
    const result=matching[0],message=result.data.message;
    out.tools.paired++;
    let fact={tool,callSeq:call.seq,resultSeq:result.seq,kind:tool==='read'?'file-read':['write','edit'].includes(tool)?'file-write':'tool',
      status:message.isError===true||result.data.error?'failed':message.isError===false?'returned':'unknown'};
    if(tool==='zy_publish_command_file'){
      const publication=publishedNativeCall(row.plan?.publications??row.nativePublications,call,result,row.work.sessionId,row.cwd);
      if(publication&&!SENSITIVE_PATH.test(publication.destination)){
        fact.kind='file-write';fact.status='returned';fact.fileRef=fileRef(publication.destination);
        fact.nativePublication='command-scratch-copy';
        files.set(publication.destination,{lastWrite:{fact,resultSeq:result.seq,callSeq:call.seq,expectedHash:publication.destinationVersion.sha256,publishWitness:publication},lastRead:null});
      }else{fact.status='unknown';add('command-publication-unverified');}
    }else if(tool==='zy_copy_file'){
      const copied=row.plan?.proofContract>=2?copiedNativeCall(row.plan,call,result,
        {events:range,sessionId:row.work.sessionId,nativeBashTrusted,cwd:row.cwd}):null;
      if(copied&&!SENSITIVE_PATH.test(copied.destination)&&!SENSITIVE_PATH.test(copied.source)){
        fact.kind='file-write';fact.status='returned';fact.fileRef=fileRef(copied.destination);
        fact.nativeCopy='matched-source-bytes';
        files.set(copied.destination,{lastWrite:{fact,resultSeq:result.seq,callSeq:call.seq,expectedHash:copied.destinationVersion.sha256,copyWitness:copied},lastRead:null});
      }else{fact.status='unknown';add('structured-copy-unverified');}
    }else if(tool==='bash'||tool==='pwsh'){
      fact.kind='process';
      const native=tool==='bash'&&nativeBashTrusted===true?validateCommittedRunResult({
        source:{sessionId:row.work.sessionId,turn:expectedTurn,step:d.step,callId:d.callId,seq:result.seq},
        metadata:result.data.meta?.[SIGNAL_META]}):null;
      if(native){
        const m=native.metadata;
        fact={...fact,exitCode:m.exitCode,runKind:m.runKind,runResult:m.result};
        if(m.result==='cancelled')fact.status='cancelled';
        else if(m.result==='not_run')fact.status='not-run';
        else if(m.result==='failed'||m.exitCode!==null&&m.exitCode!==0)fact.status='failed';
        else if(fact.status!=='failed'&&m.result==='succeeded')fact.status='returned';
        else if(fact.status!=='failed'&&m.result==='unknown'){fact.status='unknown';add('process-outcome-unverified');}
        // A command is not a verified test result merely because it exits 0.
        // For the private artifact witness, admit only a committed, exact
        // read-only digest operation tied to an already written file.
        const digests=nativeDigestReadback({row,call,result,range,committedRun:native,output:textOf(message),
          allowTarget:p=>p.length<=400&&!SENSITIVE_PATH.test(p)});
        for(const digest of digests??[]){
          const f=files.get(digest.relativePath);
          if(f?.lastWrite?.expectedHash===digest.sha256&&f.lastWrite.resultSeq<call.seq)
            f.lastRead={fact,resultSeq:result.seq,callSeq:call.seq,kind:'native-digest-read'};
        }
        const copied=row.plan?.proofContract>=2?copiedNativeCall(row.plan,call,result,
          {events:range,sessionId:row.work.sessionId,nativeBashTrusted,cwd:row.cwd}):null;
        if(copied&&!SENSITIVE_PATH.test(copied.destination)&&!SENSITIVE_PATH.test(copied.source)){
          fact.kind='file-write';fact.status='returned';fact.fileRef=fileRef(copied.destination);
          fact.nativeCopy='matched-source-bytes';
          files.set(copied.destination,{lastWrite:{fact,resultSeq:result.seq,callSeq:call.seq,expectedHash:copied.destinationVersion.sha256,copyWitness:copied},lastRead:null});
        }
      }else if(tool==='bash'&&row.plan?.copyAttempts?.some(a=>a.callId===d.callId&&a.sessionId===row.work.sessionId&&a.method==='structured-copy-required')){
        fact.status='not-run';fact.kind='tool';fact.nativeCopy='structured-tool-required';
      }else{
        fact.exitCode=null;
        if(fact.status!=='failed')fact.status='unknown';
        add('process-exit-unverified');
      }
    }else if(tool==='zy_verify'&&fact.status==='returned'){
      // Native verifier reports typed ok:false inside a successful tool
      // transport envelope. It is not a successful verification.
      fact.kind='verification';
      let check,params;try{check=JSON.parse(textOf(message));params=JSON.parse(d.arguments);}catch{}
      if(check?.ok===false){fact.status='failed';fact.verificationResult='rejected';}
      else if(check?.ok===true&&['accept','insufficient','revise'].includes(params?.decision))
        fact.verificationResult=params.decision==='accept'?'accepted':params.decision;
      else{fact.status='unknown';add('verifier-outcome-unverified');}
    }else if(['read','write','edit'].includes(tool)&&fact.status==='returned'){
      const t=textOf(message);
      const info=safePath(d,t,row.cwd);
      if(info){
        fact.kind=tool==='read'?'file-read':'file-write';
        fact.fileRef=fileRef(info.relativePath);
        let f=files.get(info.relativePath);
        if(!f){f={lastWrite:null,lastRead:null};files.set(info.relativePath,f);}
        if(tool==='read'){
          f.lastRead={fact,resultSeq:result.seq,callSeq:call.seq};
          if(f.lastWrite&&f.lastWrite.resultSeq<call.seq)fact.readAfterWrite=f.lastWrite.resultSeq;
        }else{
          f.lastWrite={fact,resultSeq:result.seq,expectedHash:info.expectedHash,content:info.writeContent,callSeq:call.seq,
            nativeReadback:verifiedNativeWrite(call,result,{trusted:nativeWriteTrusted})};
          if(f.lastWrite.nativeReadback)fact.nativeWriteReadback='matches-write';
          f.lastRead=null;
        }
      }else{
        fact.kind=tool==='read'?'file-read':'file-write';
        // Native call returned, but its path/completeness cannot safely
        // establish a workspace file read/write fact.
        fact.status='unknown';add('file-path-or-content-unverified');
      }
    }
    if(['failed','cancelled','not-run'].includes(fact.status))out.tools.failed++;
    else if(fact.status==='unknown')out.tools.unknown++;
    facts.push(fact);
  }
  // Current durable readback is separate from historical tool facts. Do not
  // inspect unwitnessed paths, failed/unmatched calls or earlier file versions.
  // No raw path/hash/content is returned to the model or persisted receipt.
  if(typeof verifyFile==='function'&&out.coverage==='complete'){
    let checked=0;
    for(const [relativePath,f] of files){
      const w=f.lastWrite;if(!w)continue;
      if(checked++>=MAX_FILES){add('file-readback-limit');break;}
      const readAfterWrite=f.lastRead&&f.lastRead.callSeq>w.resultSeq;
      let metadata;
      try{metadata=await verifyFile({row,relativePath,callSeq:w.callSeq,resultSeq:w.resultSeq,kind:'file-write',
        readAfterWrite:Boolean(readAfterWrite),readResultSeq:readAfterWrite?f.lastRead.resultSeq:null,strictVersion:!!(w.copyWitness||w.publishWitness)});}catch{/* unavailable */}
      if(!obj(metadata)||metadata.exists!==true||!idx(metadata.bytes)){
        w.fact.readback={status:metadata?.exists===false?'missing-or-unavailable':'unavailable'};
        add('durable-file-unverified');continue;
      }
      let match=w.expectedHash&&typeof metadata.sha256==='string'&&SHA.test(metadata.sha256)?metadata.sha256===w.expectedHash:null;
      if(w.publishWitness)match=!!match&&sameVersion(w.publishWitness.destinationVersion,metadata);
      if(w.copyWitness){
        let source;try{source=await verifyFile({relativePath:w.copyWitness.source,strictVersion:true});}catch{}
        match=!!match&&sameVersion(w.copyWitness.destinationVersion,metadata)&&sameVersion(w.copyWitness.sourceVersion,source);
      }
      w.fact.readback={status:match===true?'matches-write':match===false?'differs-from-write':'exists-now',bytes:metadata.bytes,
        ...(!row.preparation && row.standardWork && out.coverage==='complete' && match===true &&
          /^[\p{L}\p{N}_-]{1,80}\.zysurface$/u.test(relativePath)
          ? {artifactPath:relativePath,sha256:metadata.sha256}:{}),
        ...(row.preparation?{hashVerified:typeof metadata.sha256==='string'&&SHA.test(metadata.sha256),
          ...(typeof metadata.sha256==='string'&&SHA.test(metadata.sha256)&&preparationArtifactPath(relativePath)?
            {artifactPath:relativePath,sha256:metadata.sha256}:{})}:{})};
      if(match!==true)add(match===false?'durable-file-mismatch':'durable-file-content-unverified');
    }
  }
  // Real native present declarations, tied to this exact task turn and a
  // committed successful present tool execution. No guessed path from prose.
  // This metadata is owner-only; model review must not receive paths/digests.
  if(typeof verifyFile==='function'&&out.coverage==='complete'&&out.endSeq!==null&&isAbsolute(row.cwd??'')){
    const presented=new Map();
    for(const event of range){
      if(event.type!=='deliverables/presented'||event.data?.turn!==expectedTurn||
        !Array.isArray(event.data.files)||event.seq>=out.endSeq)continue;
      const call=[...calls.values()].find(c=>c.data.name==='present'&&c.data.callId===event.data.callId&&c.seq<event.seq);
      const paired=call&&results.get(call.seq);
      if(paired?.length!==1||paired[0].data.message?.isError!==false||paired[0].data.error)continue;
      for(const [index,file] of event.data.files.entries()){
        if(typeof file?.path!=='string'||file.path.length>1024||/[\u0000-\u001f\u007f]/u.test(file.path))continue;
        const rel=relative(row.cwd,resolve(row.cwd,file.path));
        // Native file path may be absolute; only owner-scoped work-root
        // relative paths can become Chat attachments. Keep signed zysurface
        // on its existing separate evidence protocol.
        if(!rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel)||rel.length>400||
          SENSITIVE_PATH.test(rel)||/\.zysurface$/iu.test(rel))continue;
        const description=typeof file.description==='string'&&file.description.length<=240&&
          !/[\u0000-\u001f\u007f]/u.test(file.description)?file.description.trim():null;
        presented.set(rel,{path:rel,...(description?{description}:{}),turn:expectedTurn,endSeq:out.endSeq,
          seq:event.seq,index,callId:call.data.callId,source:'native-present'});
      }
    }
    const deliverables=[];
    for(const item of [...presented.values()].slice(0,MAX_FILES)){
      const required=requiredCopies(row.plan??{}).filter(p=>p.destination===item.path);
      const f=files.get(item.path),w=f?.lastWrite,r=f?.lastRead;
      const generated=row.plan?.steps?.some(step=>step.proof==='artifact'&&!step.readbackOf&&step.file===item.path);
      const independent=row.plan?.steps?.some(step=>step.proof==='artifact'&&step.readbackOf&&step.file===item.path);
      const declaredSource=!generated&&row.plan?.steps?.some(step=>step.proof==='source'&&step.file===item.path);
      const sourceReadVersion=declaredSource&&r?.fact?.tool==='read'&&r.resultSeq<item.seq?
        row.plan?.evidence?.find(e=>e.kind==='source'&&e.file===item.path&&e.seq===r.resultSeq&&!e.lineageUnknown)?.observedVersion:null;
      if(declaredSource&&!sourceReadVersion){add('native-present-source-unverified');continue;}

      const separate=r?.callSeq>w?.resultSeq&&r.resultSeq<item.seq&&r.fact?.tool==='read';
      const native=w?.nativeReadback&&w.resultSeq<item.seq;
      const readVersion=separate?row.plan?.evidence?.find(e=>e.kind==='artifact'&&e.file===item.path&&
        e.seq===r.resultSeq&&e.write===w.resultSeq&&!e.lineageUnknown)?.observedVersion:null;
      const producerVersion=w?row.plan?.evidence?.find(e=>e.file===item.path&&e.seq===w.resultSeq&&
        e.callId===calls.get(w.callSeq)?.data?.callId)?.producerVersion:null;

      // A present event for a pre-existing file alone isn't proof of the
      // requested newly generated/modified artifact. A legitimate existing
      // source file stays deliverable; never quietly promote it to artifact.
      if(generated&&(!w||w.resultSeq>=item.seq||(!separate&&(independent||w.publishWitness||w.copyWitness||!native))||
        w.publishWitness&&!sameVersion(readVersion,w.publishWitness.destinationVersion)||
        w.fact.tool==='edit'&&(!producerVersion||!sameVersion(readVersion,producerVersion))||
        producerVersion&&separate&&!sameVersion(readVersion,producerVersion)||
        !w.expectedHash&&!readVersion)){
        add('native-present-artifact-unverified');continue;
      }
      if(required.length&&(!w?.copyWitness||w.fact.readback?.status!=='matches-write'||
          !r||r.callSeq<=w.resultSeq||r.resultSeq>=item.seq||required.some(p=>p.source!==w.copyWitness.source))){
        add('native-present-copy-unverified');continue;
      }
      let m;try{m=await verifyFile({row,relativePath:item.path,kind:'native-present',strictVersion:!!(w?.copyWitness||w?.publishWitness||sourceReadVersion||generated&&(readVersion||producerVersion))});}catch{/* unavailable */}
      if(m?.exists!==true||!idx(m.bytes))continue;
      const verified=typeof m.sha256==='string'&&SHA.test(m.sha256);
      // If a native write bound the exact bytes, don't attach a later
      // replacement at the same path as if it were this task's result.
      const expected=files.get(item.path)?.lastWrite?.expectedHash;
      if(declaredSource&&!sameVersion(sourceReadVersion,m)){add('native-present-source-unverified');continue;}
      if(expected&&m.sha256!==expected||w?.copyWitness&&!sameVersion(w.copyWitness.destinationVersion,m)||w?.publishWitness&&!sameVersion(w.publishWitness.destinationVersion,m)||generated&&readVersion&&!sameVersion(readVersion,m)||generated&&producerVersion&&!sameVersion(producerVersion,m)){add('native-present-version-changed');continue;}
      if(generated&&!verified){add('native-present-artifact-unverified');continue;}
      if(!verified&&m.reason!=='file-too-large')continue;
      const role=generated||w?.fact?.readback?.status==='matches-write'&&(separate||native)?'artifact':
        row.plan?.steps?.some(s=>s.proof==='source'&&s.file===item.path)||!w?'source':'file';
      deliverables.push({...item,role,bytes:m.bytes,...(verified?{sha256:m.sha256}:{}),readback:verified?'verified':'metadata-only'});
      // An internal consumer may use the same independently verified write,
      // read-after-write and native presentation chain. Never add raw path or
      // extra SHA to the public/model receipt just to learn a procedure.
      if(verified&&expected===m.sha256&&w?.fact?.readback?.status==='matches-write'){
        const separate=r?.callSeq>w.resultSeq&&r.resultSeq<item.seq;
        const native=w.nativeReadback?.sha256===m.sha256&&w.nativeReadback.bytes===m.bytes&&w.resultSeq<item.seq;
        if(separate||native)onVerifiedArtifact?.({writeSeq:w.callSeq,writeResultSeq:w.resultSeq,
          readResultSeq:separate?r.resultSeq:w.resultSeq,presentSeq:item.seq,
          ...(native&&!separate?{readbackKind:'native-write-readback'}:{})});
      }

    }
    if(presented.size)out.deliveryObservations={requested:presented.size,delivered:deliverables.length,withheld:presented.size-deliverables.length};
    if(deliverables.length)out.deliverables=deliverables;
    const calibration=await calibrateDeliveredResult({row,evidence:out,presented,files,facts,readOwnerSource});
    if(calibration)out.resultCalibration=calibration;
    if(presented.size>deliverables.length)add('native-present-readback-incomplete');
  }
  if([...files.values()].some(f=>f.lastWrite&&!f.lastWrite.fact.readback))add('durable-file-unverified');
  out.facts=facts.sort((a,b)=>a.callSeq-b.callSeq).slice(0,MAX_FACTS);
  out.tools.omitted=Math.max(0,facts.length-MAX_FACTS);
  if(out.tools.omitted)add('facts-limited');
  return out;
}
