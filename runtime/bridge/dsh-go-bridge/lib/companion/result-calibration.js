// Shared host calibration contract. The existing executionEvidence record is
// the single authoritative task snapshot; task-receipt is its historical
// owner projection. Validators add no permissions, task engine or storage.
import {inspectComparisonCsv,numericFactText,numericFailureText} from './control-numeric-facts.js';
const idx=v=>Number.isSafeInteger(v)&&v>=0;
const CODE='explicit-comparison-csv';
const validators=[{
  type:'numeric.comparison',method:CODE,
  inspect:({content,source})=>inspectComparisonCsv(content,source?.text??null),
  display:a=>a.state==='verified'?numericFactText(a.value):numericFailureText({v:1,method:CODE,state:'unverified',reason:a.reason}),
}];
const validator=a=>validators.find(v=>v.type===a?.type&&v.method===a.method);
function binding(row,evidence){
 return {taskId:row.taskId,chatSessionId:row.chat?.sessionId??null,originChatMessageId:row.originChatMessageId??null,
  workSessionId:row.work?.sessionId??null,anchorSeq:evidence.anchorSeq,turn:evidence.turn,endSeq:evidence.endSeq};
}
function sameBinding(c,row,e){
 const b=binding(row,e);
 return c?.v===1&&Object.keys(b).every(k=>c.binding?.[k]===b[k])&&
  typeof b.taskId==='string'&&typeof b.chatSessionId==='string'&&typeof b.workSessionId==='string'&&
  idx(b.anchorSeq)&&idx(b.turn)&&idx(b.endSeq);
}
function sameArtifact(a,b){
 return a&&b&&['path','sha256','bytes','turn','endSeq','seq','callId'].every(k=>a[k]===b[k])&&b.readback==='verified';
}
/** Called only from the existing exact native work-event fold. Future
 * artifact validators consume this boundary, not model text or arbitrary
 * paths. Other evidence kinds can use the same binding/typed assertion
 * envelope after their own native proof producers establish provenance. */
export async function calibrateDeliveredResult({row,evidence,presented,files,facts,readOwnerSource}){
 if(!row.standardWork||row.preparation||evidence.coverage!=='complete'||evidence.terminal!=='completed'||presented.size!==1||
    row.plan?.stopReason!=='verified'||!row.plan.steps?.length||!row.plan.steps.every(s=>s.status==='verified')||
    typeof readOwnerSource!=='function')return null;
 const [item]=presented.values(),d=evidence.deliverables?.find(x=>x.path===item.path);
 const file=files.get(item.path),w=file?.lastWrite,r=file?.lastRead;
 // Prefer the actual proof selected by the verifier, not just an arbitrary
 // additional read. Native same-call readback still has an independent
 // filesystem byte witness; semantic arithmetic is verified below against
 // the real owner source and current file.
 const selections=ref=>row.plan.steps.every(s=>s.proof==='artifact'&&s.refs?.includes(ref));
 const separate=r&&r.callSeq>w?.resultSeq&&selections(r.resultSeq);
 const native=!!w?.nativeReadback&&w.nativeReadback.sha256===w.expectedHash&&w?.nativeReadback?.resultSeq===w?.resultSeq&&selections(w.resultSeq);
 if(!w?.content||!separate&&!native)return null;
 const readSeq=separate?r.resultSeq:w.resultSeq;
 const verified=facts.find(f=>f.kind==='verification'&&f.verificationResult==='accepted'&&f.resultSeq>readSeq);
 if(!verified)return null;
 let source;try{source=await readOwnerSource();}catch{/* fail closed */}
 const bound=source?.sessionId===row.chat?.sessionId&&source.messageId===row.originChatMessageId&&idx(source.seq);
 const version=Boolean(d&&w.fact.readback?.status==='matches-write'&&d.readback==='verified'&&
   w.expectedHash===d.sha256&&Buffer.byteLength(w.content)===d.bytes);
 const assertions=[];
 for(const v of validators){
  const result=v.inspect({content:w.content,source:bound?source:null});if(!result)continue;
  const reason=!bound?'source-mismatch':!version?'artifact-version-unavailable':result.state==='verified'?null:result.reason;
  const proof={kind:'native-artifact',source:bound?{kind:'owner-message',sessionId:source.sessionId,messageId:source.messageId,seq:source.seq,match:'ordered-values-and-unit'}:null,
    writeSeq:w.resultSeq,readSeq,verificationSeq:verified.resultSeq,presentSeq:item.seq,
    ...(!separate&&native?{readKind:'native-write-readback'}:{}),
    ...(version?{artifact:d}:{})};
  assertions.push({type:v.type,method:v.method,state:reason?'unverified':'verified',
    ...(reason?{reason}:{value:result}),proof});
 }
 if(!assertions.length)return null;
 return {v:1,coverage:'closed-artifact-computation',binding:binding(row,evidence),assertions};
}
// A typed receipt cannot infer verification from plan/terminal status alone.
// The registry owns the result interpretation; the renderer consumes it.
export function calibratedReceipt(row){
 const e=row?.executionEvidence,c=e?.resultCalibration;
 if(!e||!c||c.coverage!=='closed-artifact-computation'||!sameBinding(c,row,e)||!Array.isArray(c.assertions)||c.assertions.length!==1)return null;
 const a=c.assertions[0],v=validator(a);if(!v||!['verified','unverified'].includes(a.state))return null;
 if(a.state==='verified'){
  const p=a.proof;
  if(p?.kind!=='native-artifact'||p.source?.kind!=='owner-message'||p.source.sessionId!==row.chat.sessionId||
    p.source.messageId!==row.originChatMessageId||!idx(p.source.seq)||!idx(p.readSeq)||!idx(p.writeSeq)||
    !idx(p.verificationSeq)||p.verificationSeq<=p.readSeq||
    !(p.readKind==='native-write-readback'?p.readSeq===p.writeSeq&&e.facts?.some(f=>f.kind==='file-write'&&f.resultSeq===p.writeSeq&&f.nativeWriteReadback==='matches-write'):p.readKind===undefined&&p.readSeq>p.writeSeq)||
    p.presentSeq!==p.artifact?.seq||p.artifact?.turn!==e.turn||p.artifact?.endSeq!==e.endSeq||
    !e.deliverables?.some(d=>sameArtifact(p.artifact,d)))return null;
 }
 const text=v.display(a);
 return text?{state:a.state,text,artifact:a.proof?.current===false?null:a.proof?.artifact??null}:null;
}
export async function calibrationCurrent(row,readMetadata){
 const receipt=calibratedReceipt(row);if(!receipt||typeof readMetadata!=='function')return false;
 const d=receipt.artifact; if(!d)return false;
 const m=await readMetadata(d.path);
 return m?.exists===true&&m.sha256===d.sha256&&m.bytes===d.bytes;
}
export function invalidateCalibration(row){
 const e=row.executionEvidence,c=e.resultCalibration;
 const paths=new Set(c.assertions.filter(a=>a.proof?.artifact).map(a=>a.proof.artifact.path));
 return {...e,resultCalibration:{...c,assertions:c.assertions.map(({value,...a})=>
   a.proof?.artifact?{...a,state:'unverified',reason:'artifact-version-unavailable',proof:{...a.proof,current:false}}:{...a,...(value?{value}:{})})},
   deliverables:(e.deliverables??[]).filter(d=>!paths.has(d.path)),
   limitations:[...new Set([...(e.limitations??[]),'calibrated-artifact-version-unavailable'])]};
}

// A later authorized Chat status lookup can use the same facts, without
// exporting owner event identifiers, raw paths, digests or native proof.
export function calibrationForModel(row){
 const receipt=calibratedReceipt(row);if(!receipt)return null;
 const assertion=row.executionEvidence.resultCalibration.assertions[0];
 return {v:1,asOf:row.executionEvidence.capturedAt??null,
   scope:row.receiptDelivered===true?'recorded-receipt':'native-evidence-snapshot',
   assertions:[{type:assertion.type,method:assertion.method,state:assertion.state,
     ...(assertion.state==='verified'?{value:assertion.value}:{reason:assertion.reason})}]};
}
