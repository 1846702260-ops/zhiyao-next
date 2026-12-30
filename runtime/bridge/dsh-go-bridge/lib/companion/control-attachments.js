// A file reference is authority only when the current native owner inbox
// contains that exact file block. File metadata in model text is not proof.
import {createHash} from 'node:crypto';
import {basename,isAbsolute,join,relative,resolve,sep} from 'node:path';
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {deniesRecovery} from './control-recovery.js';

const digest=v=>createHash('sha256').update(v).digest('hex');
const owner=m=>m?.source?.kind==='user'&&typeof m.source.rpcId==='string'&&m.source.rpcId.length>0&&
  (!m.source.principal||m.source.principal.kind==='owner');
const text=m=>(m?.content??[]).filter(x=>x?.type==='text').map(x=>x.text).join('\n');
const safeName=n=>typeof n==='string'&&n.length>0&&n.length<=240&&basename(n)===n&&n!=='.'&&n!=='..'&&!/[\\/\x00-\x1f\x7f]/u.test(n);
const validRef=r=>r&&/^sha256:[a-f0-9]{64}$/.test(r.attachmentId)&&safeName(r.name)&&Number.isSafeInteger(r.bytes)&&r.bytes>=0;
const same=(a,b)=>a?.attachmentId===b?.attachmentId&&a?.name===b?.name&&a?.bytes===b?.bytes;
const veto=t=>deniesRecovery(t)||/(?:不要|不许|禁止|别|停止|取消|暂不|无需)(?:再|继续|使用|处理|读取|读|打开|分析|复制|查看|看|整理|传递|交给|交办|委派|这个|该|刚才|刚上传的|本轮|附件|文件|CSV|\s){1,12}(?:附件|文件|CSV|交办|委派)|(?:do not|don't|never|stop|ignore)\s+(?:read|use|process|copy|delegate|look at)\s+(?:the |this |that )?(?:attachment|file|csv)/iu.test(String(t??''));
export function claimedAttachments(message){
 if(!owner(message)||typeof message.id!=='string'||veto(text(message)))return [];
 const refs=(message.content??[]).filter(x=>x?.type==='file').map(x=>x.attachment).filter(validRef)
  .map(({attachmentId,name,bytes})=>({attachmentId,name,bytes}));
 return refs.filter((r,i)=>refs.findIndex(x=>same(x,r))===i).slice(0,12);
}
const marker=/(?:\.dsh[\\/]attachments[\\/]v1|attachments[\\/]v1[\\/](?:files|file-objects)|\.zy-work-inputs(?:[\\/]|$))/iu;
const fields=['objective','context','criteria','purpose'];
function strings(args){return [...fields.map(k=>args[k]),...(Array.isArray(args.steps)?args.steps.flatMap(s=>[s?.goal,s?.expect]):[])].filter(v=>typeof v==='string');}
const exactPathReplace=(value,path,label)=>{
 let start=0,out='';
 for(;;){
  const at=value.indexOf(path,start);if(at<0)return out+value.slice(start);
  const before=value[at-1],after=value[at+path.length];
  // The native path must be an entire argument, not a prefix/suffix of a
  // different file or an alias inside another model-authored path.
  const bounded=(!before||/[\s:：=（(【[“'"]/u.test(before))&&
    (!after||/[\s，。；、：)）】\]”'";,!?！？]/u.test(after));
  out+=value.slice(start,at)+(bounded?label:path);start=at+path.length;
 }
};
// Only references to the store-returned exact path or native file ID are
// repaired; arbitrary user/model-supplied store paths are not transferable.
// We don't widen opaque/path checks for any other provider/tool.
export function prepareAttachmentBrief(args,origin,store,cwd,sourceObjective){
 const refs=origin?.attachmentClaims??[], raw=strings(args), corpus=raw.join('\n');
 const explicitlyReferenced=marker.test(corpus)||refs.some(r=>raw.some(v=>v.includes(r.name)||v.includes(r.attachmentId)));
 // A complete current owner utterance plus its native file blocks is one
 // scoped input envelope. A model need not repeat raw paths just to use it.
 // A separate cited clause does not automatically inherit sibling files.
 const completeOwnerScope=refs.length>0&&typeof sourceObjective==='string'&&sourceObjective.trim()===String(origin.text??'').trim();
 const browser=args.steps?.some?.(s=>s?.proof==='browser');
 if(args.action!=='standard-work')return explicitlyReferenced||completeOwnerScope?{error:'attachment_scope_unverified'}:{args};
 if(!explicitlyReferenced&&(!completeOwnerScope||browser))return {args};
 if(!origin.owner||!origin.nativeMessageId||!origin.nativeRpcId||origin.revokedReference||veto(origin.text)||
    !refs.length||typeof store?.fileHostPath!=='function'||args.steps?.some?.(s=>s?.proof==='browser'))return {error:'attachment_scope_unverified'};
 const candidates=[];
 for(const r of refs){
  let path;try{path=store.fileHostPath(r);}catch{continue;}
  if(typeof path!=='string'||!isAbsolute(path))continue;
  if(completeOwnerScope&&!explicitlyReferenced||corpus.includes(path)||corpus.includes(r.attachmentId)||raw.some(v=>v.includes(r.name)))candidates.push({ref:r,path});
 }
 if(!candidates.length)return {error:'attachment_scope_unverified'};
 const replace=value=>{
  if(typeof value!=='string')return value;
  for(let i=0;i<candidates.length;i++){
   const {ref,path}=candidates[i],label='已核实主人附件 '+(i+1);
   value=exactPathReplace(value,path,label).replaceAll(ref.attachmentId,label);
  }
  // The native Work uses the same cwd; no model-supplied host path is needed.
  if(typeof cwd==='string'&&isAbsolute(cwd)){
   value=value.replaceAll(cwd+'/', '当前工作区内的相对路径：');
   value=exactPathReplace(value,cwd,'当前工作区');
  }
  return value;
 };
 const next={...args};
 for(const k of fields)if(k in next)next[k]=replace(next[k]);
 if(Array.isArray(next.steps))next.steps=next.steps.map(s=>s&&typeof s==='object'?{...s,goal:replace(s.goal),expect:replace(s.expect)}:s);
 if(marker.test(strings(next).join('\n')))return {error:'attachment_scope_unverified'};
 // A valid native owner reference does not authorize processing a neighboring
 // path, traversal or arbitrary store alias (including path-prefix tricks).
 if(strings(next).some(v=>/已核实主人附件 \d+(?:[\w.\\/:-]|\s*\/)|当前工作区(?:[.\\/]|\s*\/)|(?:^|[\s:：=（(【[“'"])\/(?!\/)|(?:^|[\s/：])\.\.\//u.test(v)))return {error:'attachment_scope_unverified'};
 return {args:next,scope:{version:1,messageId:origin.nativeMessageId,ownerRef:digest(origin.nativeRpcId),
   refs:candidates.map(c=>c.ref)}};
}
async function plainPath(path,kind){
 if(!isAbsolute(path)||resolve(path)!==path)throw Error('attachment-path');
 let current=path;
 for(;;){
  const st=await fs.lstat(current);if(st.isSymbolicLink())throw Error('attachment-symlink');
  if(current===path?(kind==='file'?!st.isFile():!st.isDirectory()):!st.isDirectory())throw Error('attachment-path');
  const parent=resolve(current,'..');if(parent===current)break;current=parent;
 }
}
async function hashFile(path,size){
 const handle=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const st=await handle.stat();if(!st.isFile()||st.size!==size)throw Error('attachment-length');
  const hash=createHash('sha256');let count=0;
  for await(const chunk of handle.createReadStream({autoClose:false})){count+=chunk.length;hash.update(chunk);}
  if(count!==size)throw Error('attachment-length');return hash.digest('hex');
 }finally{await handle.close();}
}
export function exactAttachmentClaim(scope,events,originMessageId,ownerRef){
 if(!scope||scope.version!==1||scope.messageId!==originMessageId||scope.ownerRef!==ownerRef||
   !Array.isArray(scope.refs)||!scope.refs.length||scope.refs.length>12||!scope.refs.every(validRef))return false;
 const event=events.find(e=>e.type==='user/message'&&e.data?.id===scope.messageId);
 if(!event||!owner(event.data)||digest(event.data.source.rpcId)!==scope.ownerRef||veto(text(event.data)))return false;
 if(events.some(e=>e.seq>event.seq&&e.type==='user/message'&&owner(e.data)&&veto(text(e.data))))return false;
 const actual=claimedAttachments(event.data);
 return scope.refs.every(r=>actual.some(a=>same(a,r)));
}
const stableTaskPart=id=>digest(String(id)).slice(0,32);
export const attachmentRelative=(taskId,i,name)=>join('.zy-work-inputs',stableTaskPart(taskId),String(i+1),name);
async function ensureDir(cwd,rel){
 let p=cwd;await plainPath(p,'directory');
 for(const part of rel.split(sep)){
  p=join(p,part);try{await fs.mkdir(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  await plainPath(p,'directory');
 }
 return p;
}
/** Bind the exact durable native claim to immutable, task-local input bytes.
 * On replay existing bytes must match; never overwrite a path or link.
 * Called only by the admitted native standard Work, after permission checks. */
export async function mountAttachmentScope({scope,taskId,cwd,store,events,originMessageId,ownerRef,signal,valid}){
 if(!exactAttachmentClaim(scope,events,originMessageId,ownerRef)||signal?.aborted||valid&&!valid()||
    typeof store?.fileHostPath!=='function')throw Error('attachment-claim-unverified');
 await plainPath(cwd,'directory');
 const paths=[];
 for(const [i,ref] of scope.refs.entries()){
  const src=store.fileHostPath(ref);
  await plainPath(src,'file');
  const sha=ref.attachmentId.slice(7);
  if(await hashFile(src,ref.bytes)!==sha)throw Error('attachment-integrity');
  const rel=attachmentRelative(taskId,i,ref.name),target=resolve(cwd,rel);
  await ensureDir(cwd,relative(cwd,resolve(target,'..')));
  if(signal?.aborted||valid&&!valid())throw Error('attachment-revoked');
  try{await fs.copyFile(src,target,constants.COPYFILE_EXCL);await fs.chmod(target,0o400);}
  catch(e){if(e.code!=='EEXIST')throw e;}
  await plainPath(target,'file');
  const st=await fs.lstat(target);
  if((st.mode&0o222)!==0||await hashFile(target,ref.bytes)!==sha)throw Error('attachment-integrity');
  paths.push({path:rel,name:ref.name,bytes:ref.bytes,sha256:sha});
 }
 if(signal?.aborted||valid&&!valid())throw Error('attachment-revoked');
 return paths;
}
export function attachmentInput(row,path){
 const rel=relative(row.cwd,resolve(row.cwd,path));
 return (row.plan?.ownerAttachments?.refs??[]).some((r,i)=>rel===attachmentRelative(row.taskId,i,r.name));
}

/** A completed, durably delivered task may retire only its own exact copy.
 * Keep the native upload and persisted source/evidence metadata. Modified
 * files/links and uncertain recovery are retained rather than removed. */
export async function cleanupAttachmentScope(row){
 const scope=row?.plan?.ownerAttachments;
 if(!scope||!Array.isArray(scope.refs)||!scope.refs.every(validRef)||
    row.review!=='delivered'||row.reviewMode!=='model'||!Number.isSafeInteger(row.deliveryManifestSeq)||
    row.plan.stopReason!=='verified'||row.executionEvidence?.coverage!=='complete'||
    !Number.isSafeInteger(row.executionEvidence.endSeq))return false;
 for(const [i,ref] of scope.refs.entries()){
  const rel=attachmentRelative(row.taskId,i,ref.name),target=resolve(row.cwd,rel),folder=resolve(target,'..');
  try{await plainPath(target,'file');}catch(e){if(e.code==='ENOENT')continue;return false;}
  try{
   const st=await fs.lstat(target);
   if(!st.isFile()||st.nlink!==1||(st.mode&0o222)!==0||
     await hashFile(target,ref.bytes)!==ref.attachmentId.slice(7))return false;
   await fs.unlink(target);
   // Nonempty or changed directories are not ours to remove.
   try{await fs.rmdir(folder);}catch{}
  }catch{return false;}
 }
 const root=resolve(row.cwd,'.zy-work-inputs',stableTaskPart(row.taskId));
 try{await plainPath(root,'directory');await fs.rmdir(root);}catch{}
 return true;
}

/** Re-verify the exact task inputs at acceptance. A standard Work may use
 * normal shell tools under its native permission; if anything touched the
 * staged source, the plan cannot attest to the original attachment bytes. */
export async function intactAttachmentInputs(row){
 const refs=row?.plan?.ownerAttachments?.refs;
 if(!Array.isArray(refs)||!refs.length||!refs.every(validRef))return false;
 try{
  for(const [i,ref] of refs.entries()){
   const p=resolve(row.cwd,attachmentRelative(row.taskId,i,ref.name));await plainPath(p,'file');
   const st=await fs.lstat(p);
   if((st.mode&0o222)!==0||await hashFile(p,ref.bytes)!==ref.attachmentId.slice(7))return false;
  }
  return true;
 }catch{return false;}
}
