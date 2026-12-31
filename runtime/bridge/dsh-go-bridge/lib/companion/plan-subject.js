import {sameVersion,requiredCopies,copiedReadMatches,publishedReadMatches,nativeProducerReadMatches} from './native-copy-proof.js';
// A proof describes evidence, not the verb used to obtain it.  A readback
// consumes the named result of a particular producer in this same task.
// These selectors narrow acceptance; they are never used to open a path,
// add permission, or change an admitted checklist.
const own=(o,k)=>Object.hasOwn(o,k);
const bad=s=>!!s.match(/[\\:*?"<>|\x00-\x1f\x7f]/u)||s.split('/').some(p=>!p||p==='.'||p==='..'||p==='.zy-work-inputs');
const escaped=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const named=(text,s)=>new RegExp('(?<![A-Za-z0-9._/\\-])'+escaped(s)+'(?![A-Za-z0-9._/\\-])','u').test(text);
export function compileSubjects(steps,raw,{copy,ownerText}) {
  const ancestors=[],issues=[];
  for(const [i,s] of steps.entries()){
    const r=raw[i],from=r.readbackOf,file=r.file;
    const deps=new Set(s.dependsOn.flatMap(k=>[k,...ancestors[k-1]]));ancestors.push(deps);
    if(file!==undefined){
      if(!['source','artifact'].includes(s.proof)||typeof file!=='string'||file.length>200||bad(file)||
         ![s.goal,s.expect,ownerText].some(t=>typeof t==='string'&&named(t,file)))
        {issues.push({error:'file 必须是该步骤或主人目标内可核对的工作区相对文件名，仅限 source/artifact。',step:i+1});continue;}
      s.file=file;
    }
    if(own(r,'copyFrom')){
      const n=r.copyFrom, p=steps[n-1];
      if(!Number.isSafeInteger(n)||!s.dependsOn.includes(n)||p?.proof!=='source'||!p.file||!s.file||
        s.proof!=='artifact'||s.file===p.file||own(r,'readbackOf'))
        {issues.push({error:'原样复制的产出须 artifact+file，copyFrom 指向直接依赖的 source+file 步骤，源与目标文件不同。',step:i+1});continue;}
      s.copyFrom=n;
    }
    if(own(r,'readbackOf')){
      const p=steps[from-1];
      if(!Number.isSafeInteger(from)||!s.dependsOn.includes(from)||p?.proof!=='artifact'||!p.file||
         s.proof!=='artifact'||(file!==undefined&&file!==p.file)||p.readbackOf)
        {issues.push({error:'独立回读须 proof=artifact、readbackOf 指向直接依赖的 artifact 产出步骤（产出步骤填 file），不得更改其对象。',step:i+1});continue;}
      s.readbackOf=from;s.file=p.file;
    }
    if(['source','artifact'].includes(s.proof)&&!s.readbackOf&&[...deps].some(k=>steps[k-1].proof==='artifact')){
      if(copy&&steps.length===2&&!own(r,'file')&&!own(r,'readbackOf'))continue; // exact native owner-scoped cp+cmp compatibility contract
      if(!s.file||[...deps].some(k=>steps[k-1].proof==='artifact'&&(!steps[k-1].file||steps[k-1].file===s.file)))
        issues.push({error:'先区分读取对象，再派活：若为上一步生成的成果，给产出步骤补 file，当前步骤用 proof=artifact、readbackOf=产出步骤序号；若为另一份已有资料，用 proof=source 并填实际 file；另一份新成果用 artifact+file。保留各步 goal、expect 和依赖，不删验收项。',step:i+1});
    }
  }
  if(issues.length)return {...issues[0],steps:issues.map(p=>p.step)};
}
export function subjectVerdict(step,refs,checked,evidence,opaque){
  if(!step.file)return true;
  const matching=refs.filter(e=>e?.kind===step.proof&&e.file===step.file);
  // Do not let unrelated (even higher seq) events satisfy ordering, version
  // or acceptance. Copied files follow the existing stronger cmp gate.
  if(!matching.length||matching.some(e=>e.lineageUnknown||step.proof==='artifact'&&opaque>e.write&&!copiedReadMatches(e,evidence.find(w=>w.seq===e.write))&&!publishedReadMatches(e,evidence.find(w=>w.seq===e.write))&&!nativeProducerReadMatches(e,evidence.find(w=>w.seq===e.write)))||refs.some(e=>!e||e.file!==step.file||
     !(e.kind===step.proof||(e.kind==='write'&&matching.some(a=>a.write===e.seq)))))return false;
  if(!step.readbackOf)return true;
  const parent=checked[step.readbackOf-1];
  const independent=matching.filter(r=>r.tool==='read'&&(r.callSeq??r.seq)>r.write);
  return !!parent&&independent.length>0&&independent.every(r=>
    parent.refs.some(n=>evidence.some(p=>p.seq===n&&p.file===r.file&&p.kind==='artifact'&&p.write===r.write))&&
    evidence.findLast(p=>p.file===r.file&&(p.kind==='write'||p.readback==='native-write-readback'))?.seq===r.write);
}

// Evidence selectors provide the model with actual candidate refs, not a
// verdict on the business requirement. No model guessing of event numbers.
// Never infer refs from prose or include obsolete/other-file events.
export function subjectCandidates(plan){
  const e=plan.evidence??[],out=[],copyDestinations=new Set(requiredCopies(plan).map(p=>p.destination));
  for(const [i,s] of (plan.steps??[]).entries()){
    if(!s.file)continue;
    let refs=[];
    if(s.proof==='source'){
      const copied=e.findLast(w=>w.copyWitness?.sourceStep===i+1);
      const a=e.findLast(r=>r.kind==='source'&&r.file===s.file&&!r.lineageUnknown&&
        (!copied||r.seq<copied.callSeq&&sameVersion(r.sourceVersion,copied.copyWitness.sourceVersion)));
      if(a)refs=[a.seq];
    }else if(s.proof==='artifact'){
      const w=e.findLast(r=>r.file===s.file&&(r.kind==='write'||r.readback==='native-write-readback'));
      if(w&&(!(plan.opaqueFileEvent>w.seq)||w.copyWitness||w.publishWitness||w.producerVersion)&&(!copyDestinations.has(s.file)||w.copyWitness)){
        const a=e.findLast(r=>r.file===s.file&&r.kind==='artifact'&&!r.lineageUnknown&&r.write===w.seq&&
          (!w.copyWitness||copiedReadMatches(r,w))&&(!w.publishWitness||publishedReadMatches(r,w))&&(!w.producerVersion||nativeProducerReadMatches(r,w)||r.seq===w.seq&&w.readback==='native-write-readback')&&(!s.readbackOf&&!w.copyWitness&&!w.publishWitness||r.tool==='read'&&(r.callSeq??r.seq)>w.seq));
        if(a)refs=w.kind==='write'&&(w.compared||w.publishWitness||w.producerVersion)&&!s.readbackOf?[w.seq,a.seq]:[a.seq];
      }
    }
    if(refs.length)out.push({step:i+1,refs});
  }
  return out;
}
// Apply a bounded proposal edit BEFORE dispatch, never to an executing or
// terminal plan. Copy the original owner/context/goal/expect/tool/model and
// only add an evidence subject to the challenged step or its predecessors.
export function applySubjectRepair(draft,repair){
  const steps=draft?.args?.steps, edits=repair?.bindings, bad=()=>null;
  if(!Array.isArray(steps)||!Array.isArray(edits)||!edits.length||edits.length>steps.length||
     Object.keys(repair).some(k=>k!=='id'&&k!=='bindings')||!draft.step)return bad();
  const targets=new Set(draft.steps??[draft.step]);
  const out=structuredClone(draft.args),seen=new Set();
  for(const b of edits){
    if(!b||typeof b!=='object'||Object.keys(b).some(k=>!['step','file','readbackOf','copyFrom','proof'].includes(k))||
       !Number.isSafeInteger(b.step)||b.step<1||b.step>Math.max(...targets)||seen.has(b.step))return bad();
    seen.add(b.step);
    const s=out.steps[b.step-1];
    if(!['source','artifact'].includes(s.proof??'source')||s.file!==undefined&&b.file!==undefined&&b.file!==s.file||
       s.readbackOf!==undefined&&b.readbackOf!==undefined&&s.readbackOf!==b.readbackOf||
       s.copyFrom!==undefined&&b.copyFrom!==undefined&&s.copyFrom!==b.copyFrom||
       b.proof!==undefined&&(!targets.has(b.step)||!['source','artifact'].includes(b.proof)))return bad();
    for(const k of ['proof','readbackOf','file','copyFrom'])if(own(b,k))s[k]=b[k];
  }
  return [...targets].every(i=>seen.has(i))?out:bad();
}
