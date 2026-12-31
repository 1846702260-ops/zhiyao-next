// Observe an approved native cp; never execute a shell or grant permission.
// The copy's identity is a committed native call plus independent workspace
// byte witnesses before/after. A copy proposal is not an authorization.
import {isAbsolute,resolve,relative} from 'node:path';
import {literalCommandGroups} from './native-file-readback.js';
import {SIGNAL_META,validateCommittedRunResult} from './signals-schema.js';

const program=p=>p.startsWith('/usr/bin/')?p.slice(9):p;
const literalTarget=(cwd,p)=>{
  if(typeof p!=='string'||!p||p.startsWith('-')||p.split('/').includes('..')||p.length>400)return null;
  const rel=relative(cwd,resolve(cwd,p));
  return !rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel)?null:rel;
};
const pairKey=({source,destination})=>JSON.stringify([source,destination]);
export const sameCopy=(a,b)=>!!a&&!!b&&pairKey(a)===pairKey(b);

export function copyIntent(plan,cwd,args) {
  if(!plan||!isAbsolute(cwd??'')||!args||args.host!==undefined||args.sandbox_permissions!==undefined||
      [args.cwd,args.workdir].some(d=>d!==undefined&&(typeof d!=='string'||resolve(cwd,d)!==cwd)))return null;
  const groups=literalCommandGroups(args.command);if(!groups?.length)return null;
  if(program(groups[0][0])==='cd'){
    const a=groups.shift().slice(1);if(a[0]==='--')a.shift();
    if(a.length!==1||resolve(cwd,a[0])!==cwd)return null;
  }
  const cpIndex=groups.findIndex(g=>program(g[0])==='cp');
  if(cpIndex<0)return null;
  const operands=groups[cpIndex].slice(1);if(operands[0]==='--')operands.shift();
  if(operands.length!==2)return null;
  const [source,destination]=operands.map(p=>literalTarget(cwd,p));
  if(!source||!destination||source===destination)return null;
  const pair=plannedCopyPair(plan,cwd,{source,destination});
  if(!pair)return null;
  const allowed=groups.every(([exe,...a],i)=>{
    if(i===cpIndex)return true;
    const name=program(exe),before=i<cpIndex;
    if(name==='echo')return !before&&a.length===1&&/^[\w.-]+$/u.test(a[0]);
    if(name==='wc'){if(a.shift()!=='-c')return false;}
    else if(name==='ls'){if(['-l','-la'].includes(a[0]))a.shift();}
    else if(!['cmp','sha256sum'].includes(name))return false;
    if(a[0]==='--')a.shift();
    const paths=a.map(p=>literalTarget(cwd,p));
    if(name==='cmp')return !before&&paths.length===2&&paths[0]===source&&paths[1]===destination;
    return paths.length>=1&&paths.length<=2&&new Set(paths).size===paths.length&&
      paths.every(p=>p===source||!before&&p===destination);
  });
  return {...pair,supported:allowed};
}

// Exact structured input shares the same admitted producer/consumer binding as
// historical native Bash evidence, but never interprets shell text.
export function plannedCopyPair(plan,cwd,args){
  if(!plan||!isAbsolute(cwd??'')||!args||Object.keys(args).some(k=>!['source','destination'].includes(k)))return null;
  const source=literalTarget(cwd,args.source),destination=literalTarget(cwd,args.destination);
  if(!source||!destination||source===destination)return null;
  const pair={source,destination};
  // The native producer/consumer relationship is part of the admitted
  // checklist, not inferred from a coincidental basename or a shell output.
  const destinationStep=plan.steps.findIndex(s=>s.proof==='artifact'&&!s.readbackOf&&s.file===destination);
  const step=plan.steps[destinationStep];
  const sourceStep=step?.dependsOn.find(i=>plan.steps[i-1]?.proof==='source'&&plan.steps[i-1]?.file===source);
  if(!sameCopy(plan.copy,pair)&&(!sourceStep||destinationStep<0||step.copyFrom!==undefined&&step.copyFrom!==sourceStep))return null;
  return {...pair,...(sourceStep?{sourceStep,destinationStep:destinationStep+1}:{}),supported:true};
}

// Only named source→artifact relationships in this admitted plan qualify
// for file-local version witnesses. A proposal cannot widen workspace scope.
export function copySubjects(plan){
  const sources=new Set(),destinations=new Set();
  for(const s of plan.steps??[]){
    if(s.proof!=='artifact'||s.readbackOf||!s.file)continue;
    for(const n of s.dependsOn){
      const p=plan.steps[n-1];
      if(p?.proof==='source'&&p.file&&(s.copyFrom===undefined||s.copyFrom===n)){
        sources.add(p.file);destinations.add(s.file);
      }
    }
  }
  if(plan.copy){sources.add(plan.copy.source);destinations.add(plan.copy.destination);}
  return {sources,destinations};
}
export function candidateCopyFile(plan,cwd,args){
  if(!args||args.host!==undefined||args.sandbox_permissions!==undefined||args.offset||args.limit)return null;
  const file=literalTarget(cwd,args.file_path);
  const {sources,destinations}=copySubjects(plan);
  return file&&(sources.has(file)||destinations.has(file)||
    plan.steps?.some(s=>['source','artifact'].includes(s.proof)&&s.file===file))?file:null;
}
export function fileReadVersion(plan,call,result,file,sessionId){
  if(result.sourceEventSeqs?.length!==1||result.sourceEventSeqs[0]!==call.seq||call.data.step!==result.data.step||
    result.data.message?.isError!==false||result.data.message?.role!=='tool'||result.data.error||
    result.data.message?.source?.kind!=='tool'||result.data.message.source.callId!==call.data.callId||
    result.data.message.toolCallId!==call.data.callId)return null;
  const rec=(plan.copyFileReads??plan.copySourceReads)?.find(r=>r.file===file&&r.callId===call.data.callId&&r.sessionId===sessionId);
  return valid(rec?.version)?rec.version:null;
}
export function nativeFileMutationVersion(plan,call,result,file,sessionId){
  if(!['write','edit'].includes(call?.data?.name)||result?.sourceEventSeqs?.length!==1||
      result.sourceEventSeqs[0]!==call.seq||call.data.step!==result.data.step||
      result.data.message?.isError!==false||result.data.error||result.data.message?.source?.kind!=='tool'||
      result.data.message.source.callId!==call.data.callId||result.data.message.toolCallId!==call.data.callId)return null;
  const witness=plan.fileMutations?.find(r=>r.file===file&&r.callId===call.data.callId&&r.sessionId===sessionId&&r.tool===call.data.name);
  return valid(witness?.version)?witness.version:null;
}
export const initialCopySource=(plan,file,sessionId)=>plan.copyInitial?.sessionId===sessionId?
  plan.copyInitial.sources.find(r=>r.file===file)?.version:null;
const valid=m=>m?.exists===true&&Number.isSafeInteger(m.bytes)&&m.bytes>=0&&
  /^[0-9a-f]{64}$/.test(m.sha256??'')&&/^[0-9a-f]{64}$/.test(m.version??'');
export const sameBytes=(a,b)=>valid(a)&&valid(b)&&a.bytes===b.bytes&&a.sha256===b.sha256;
export const sameVersion=(a,b)=>sameBytes(a,b)&&a.version===b.version;
export function copyWitness(before,source,destination,prior) {
  if(!sameVersion(before,source)||!sameBytes(source,destination)||sameVersion(prior,destination))return null;
  return {source,destination};
}
export function copiedNativeCall(plan,call,result,{events,sessionId,nativeBashTrusted,cwd}) {
  if(!['bash','zy_copy_file'].includes(call?.data?.name)||result?.sourceEventSeqs?.length!==1||
     result.sourceEventSeqs[0]!==call?.seq||call.data.step!==result.data.step||
     result.data.message?.isError!==false||result.data.error||result.data.message?.source?.kind!=='tool'||
     result.data.message?.source?.callId!==call.data.callId||result.data.message?.toolCallId!==call.data.callId)return null;
  let args;try{args=JSON.parse(call.data.arguments);}catch{return null;}
  const pair=call.data.name==='zy_copy_file'?plannedCopyPair(plan,cwd,args):copyIntent(plan,cwd,args);
  if(!pair?.supported)return null;
  const record=plan.copyAttempts?.find(a=>a.callId===call.data.callId&&a.sessionId===sessionId&&sameCopy(a,pair));
  if(!record||!valid(record.sourceVersion)||!valid(record.destinationVersion)||!sameBytes(record.sourceVersion,record.destinationVersion)||
     !sameVersion(initialCopySource(plan,pair.source,sessionId),record.sourceVersion))return null;
  if(call.data.name==='zy_copy_file'){
    if(record.method!=='native-copy-bytes-v1')return null;
    let receipt;try{receipt=JSON.parse(result.data.message.content?.filter(x=>x.type==='text').map(x=>x.text).join(''));}catch{return null;}
    if(receipt?.ok!==true||receipt.kind!=='native-byte-copy'||!sameCopy(receipt,pair)||
        receipt.bytes!==record.destinationVersion.bytes||receipt.sha256!==record.destinationVersion.sha256)return null;
    return {source:pair.source,destination:pair.destination,sourceStep:pair.sourceStep,sourceVersion:record.sourceVersion,destinationVersion:record.destinationVersion};
  }
  if(!nativeBashTrusted||result.data.meta?.cwd!==cwd)return null;
  const committed=validateCommittedRunResult({source:{sessionId,turn:call.data.turn,step:call.data.step,callId:call.data.callId,seq:result.seq},
    metadata:result.data.meta?.[SIGNAL_META]});
  if(committed?.metadata.exitCode!==0||['failed','cancelled','not_run'].includes(committed.metadata.result))return null;
  const same=e=>e.data?.owner===sessionId&&e.data.kind==='bash'&&e.data.toolCall?.callId===call.data.callId&&
    e.data.toolCall.rootCallId===call.data.callId&&e.data.label===args.command&&e.seq>call.seq&&e.seq<result.seq;
  const registered=events.filter(e=>e.type==='job/registered'&&same(e)),settled=events.filter(e=>e.type==='job/settled'&&same(e));
  if(registered.length!==1||settled.length!==1||registered[0].seq>=settled[0].seq||
     registered[0].data.jobId!==settled[0].data.jobId||settled[0].data.status!=='completed'||
     settled[0].data.cause!=='producer'||settled[0].data.producerReported!==true||settled[0].data.detail!=='exit code: 0')return null;
  return {source:pair.source,destination:pair.destination,sourceStep:pair.sourceStep,sourceVersion:record.sourceVersion,destinationVersion:record.destinationVersion};
}

// A native copy observed in the admitted source→artifact graph makes this
// output a byte-copy obligation, even if the model omitted copyFrom. Merely
// choosing write/edit later cannot replace the original copied bytes.
export function requiredCopies(plan) {
  const pairs=(plan.steps??[]).flatMap(s=>s.copyFrom?[{source:plan.steps[s.copyFrom-1].file,destination:s.file}]:[]);
  if(plan.copy&&plan.proofContract>=2)pairs.push(plan.copy);
  for(const a of plan.copyAttempts??[])pairs.push({source:a.source,destination:a.destination});
  return [...new Map(pairs.map(p=>[pairKey(p),p])).values()];
}
export function copiedReadMatches(read,producer){
  return read?.kind==='artifact'&&read?.tool==='read'&&read.callSeq>producer?.seq&&read.write===producer.seq&&
    !!producer.copyWitness&&sameVersion(read.observedVersion,producer.copyWitness.destinationVersion);
}
export function selectedCopyProofs(plan,refs,checks) {
  const selected=[];
  for(const pair of requiredCopies(plan)){
    const w=plan.evidence.findLast(e=>e.file===pair.destination&&(e.kind==='write'||e.readback==='native-write-readback'));
    if(!w?.copyWitness||!sameCopy(w.copyWitness,pair)||
       !plan.evidence.some(e=>refs.has(e.seq)&&e.file===pair.destination&&!e.lineageUnknown&&copiedReadMatches(e,w)))return null;
    if(w.copyWitness.sourceStep){
      const sourceRefs=checks?.[w.copyWitness.sourceStep-1]?.refs??[];
      if(!plan.evidence.some(e=>sourceRefs.includes(e.seq)&&e.kind==='source'&&e.file===pair.source&&e.tool==='read'&&
        e.seq<w.callSeq&&sameVersion(e.sourceVersion,w.copyWitness.sourceVersion)))return null;
    }
    selected.push(w.copyWitness);
  }
  return selected;
}
export async function currentCopyProofs(plan,args,metadata) {
  const refs=new Set(args.checks?.flatMap(c=>Array.isArray(c?.refs)?c.refs:[])??[]);
  const proofs=selectedCopyProofs(plan,refs,args.checks);
  if(!proofs)return false;
  for(const p of proofs){
    if(!sameVersion(p.sourceVersion,await metadata(p.source))||
       !sameVersion(p.destinationVersion,await metadata(p.destination)))return false;
  }
  return true;
}

// The command output was a snapshot of *this* session's isolated scratch;
// its trusted host receipt records a new native file write, not proof of an
// arbitrary shell's success, original owner's input, or modified old file.
export function publishedNativeCall(records,call,result,sessionId,cwd){
  if(!Array.isArray(records)||call?.data?.name!=='zy_publish_command_file'||result?.sourceEventSeqs?.length!==1||
      result.sourceEventSeqs[0]!==call.seq||call.data.step!==result.data.step||
      result.data.message?.isError!==false||result.data.error||result.data.message?.source?.kind!=='tool'||
      result.data.message.source.callId!==call.data.callId||result.data.message.toolCallId!==call.data.callId)return null;
  let args,receipt;try{
    args=JSON.parse(call.data.arguments);
    receipt=JSON.parse(result.data.message.content?.filter(c=>c.type==='text').map(c=>c.text).join(''));
  }catch{return null;}
  const destination=literalTarget(cwd,args.destination);
  const row=records.find(a=>a.method==='native-command-publication-v1'&&a.callId===call.data.callId&&a.sessionId===sessionId&&
      a.source===args.source&&a.destination===destination);
  if(!destination||!valid(row?.destinationVersion)||receipt?.ok!==true||receipt.kind!=='native-command-publication'||
      receipt.destination!==destination||receipt.bytes!==row.destinationVersion.bytes||receipt.sha256!==row.destinationVersion.sha256)return null;
  return {destination,destinationVersion:row.destinationVersion};
}
export function publishedReadMatches(read,producer){
  return read?.kind==='artifact'&&read?.tool==='read'&&read.callSeq>producer?.seq&&read.write===producer.seq&&
    !!producer.publishWitness&&sameVersion(read.observedVersion,producer.publishWitness.destinationVersion);
}
export function selectedPublishedProofs(plan,args){
  const refs=new Set(args.checks?.flatMap(c=>Array.isArray(c?.refs)?c.refs:[])??[]);
  const selected=[];
  const files=new Set(plan.evidence?.filter(e=>e.publishWitness).map(e=>e.file)??[]);
  for(const file of files){
    const w=plan.evidence.findLast(e=>e.file===file&&(e.kind==='write'||e.readback==='native-write-readback'));
    if(!w?.publishWitness)return null;
    if(!plan.evidence.some(e=>refs.has(e.seq)&&e.file===w.file&&!e.lineageUnknown&&publishedReadMatches(e,w)))return null;
    selected.push(w.publishWitness);
  }
  return selected;
}
export async function currentPublishedProofs(plan,args,metadata){
  const selected=selectedPublishedProofs(plan,args);if(!selected)return false;
  for(const p of selected)if(!sameVersion(p.destinationVersion,await metadata(p.destination)))return false;
  return true;
}

export function nativeProducerReadMatches(read,producer){
 return read?.kind==='artifact'&&read?.tool==='read'&&read.callSeq>producer?.seq&&read.write===producer.seq&&
  !!producer.producerVersion&&sameVersion(read.observedVersion,producer.producerVersion);
}
export async function currentGeneratedVersions(plan,args,metadata){
 const refs=new Set(args.checks?.flatMap(c=>Array.isArray(c?.refs)?c.refs:[])??[]);
 for(const e of plan.evidence??[]){
  if(!['edit','write'].includes(e.tool)||!['write','artifact'].includes(e.kind))continue;
  const last=plan.evidence.findLast(w=>w.file===e.file&&(w.kind==='write'||w.readback==='native-write-readback'));
  if(last!==e)continue;
  const bound=plan.steps?.some(s=>s.file===e.file&&s.proof==='artifact'&&!s.readbackOf);
  if(!bound)continue;
  if(e.tool==='edit'&&!e.producerVersion)return false;
  if(e.producerVersion){
   const used=plan.evidence.some(r=>refs.has(r.seq)&&r.file===e.file&&r.kind==='artifact'&&r.write===e.seq&&
    (r.seq===e.seq&&e.readback==='native-write-readback'||r.tool==='read'&&r.callSeq>e.seq&&sameVersion(r.observedVersion,e.producerVersion)));
   if(!used||!sameVersion(e.producerVersion,await metadata(e.file)))return false;
  }
 }
 return true;
}
