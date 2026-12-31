// One bounded native byte-copy, not a shell command and not a second execution
// engine. The native filesystem's observation and create-only sandbox remain
// authoritative. No owner file is overwritten, deleted or sent elsewhere.
import {createHash} from 'node:crypto';
import {realpath,lstat} from 'node:fs/promises';
import {isAbsolute,resolve,relative} from 'node:path';
import {homedir} from 'node:os';
import {sameVersion,sameBytes} from './native-copy-proof.js';

const MAX_BYTES=262144;
const sensitive=/(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.git|\.ssh|\.aws|\.gnupg|\.config|[^\\/]*(?:credential|secret|password|token|id_rsa|id_ed25519)[^\\/]*|[^\\/]*\.(?:pem|key|p12|pfx|sqlite|db))(?:$|[\\/])/iu;
export const copyPath=(root,p)=>{
  if(!isAbsolute(root??'')||typeof p!=='string'||!p||p.length>400||/[\x00-\x1f\x7f\\]/u.test(p)||p.split('/').includes('..')||sensitive.test(p))return null;
  const r=relative(root,resolve(root,p));
  return !r||r==='..'||r.startsWith('../')||isAbsolute(r)||sensitive.test(r)?null:r;
};
const reject=reason=>({ok:false,kind:reason,message:'原生字节复制未获核实。不会覆盖现有文件；请核查作用域、源文件及新的目标路径。'});
export async function nativeExactCopy(exec,{root,source,destination,metadata,active,expectedSource}){
  if(exec.host!==undefined||!isAbsolute(root??'')||!active()||exec.signal?.aborted)return reject('copy-scope');
  const a=copyPath(root,source),b=copyPath(root,destination);
  if(!a||!b||a===b)return reject('copy-path');
  const ctx=exec.agent?.ctx,fs=ctx?.get?.('fs'),sandbox=ctx?.get?.('sandboxPolicy'),session=exec.agent?.session;
  if(!fs?.writeBytes||!fs?.readBytes||!fs?.resolve||!fs?.contains||!fs.sandboxMode||!sandbox?.resolve||!session)return reject('native-filesystem-unavailable');
  let rootIdentity;
  // Refuse unusual aliases, hard links, symlinks and nonexistent parent
  // directories. In particular do not allow a write to acquire a newly
  // retargeted parent alias or an unrelated additional writable root.
  async function paths(){
    if(await realpath(root)!==root)return null;
    const rootStat=await lstat(root);
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink())return null;
    const identity=[rootStat.dev,rootStat.ino].join(':');
    if(rootIdentity!==undefined&&rootIdentity!==identity)return null;
    rootIdentity=identity;
    for(const [file,exists] of [[a,true],[b,false]]){
      const parts=file.split('/');
      let p=root;
      for(const [i,part] of parts.entries()){
        p=resolve(p,part);
        const last=i===parts.length-1;
        let info;try{info=await lstat(p);}catch(e){if(e?.code==='ENOENT'&&last&&!exists)continue;throw e;}
        if(info.isSymbolicLink()||(!last&&!info.isDirectory())||(last&&(!info.isFile()||info.nlink!==1)))return null;
        if(last&&!exists)return null;
      }
    }
    return true;
  }
  const live=()=>active()&&!exec.signal?.aborted&&session.header.cwd===root;
  try{
    const policy=sandbox.resolve({session});
    if(policy.mode!=='workspace-write'||policy.workspaceRoot!==root||!live()||!await paths())return reject('copy-scope');
    const [before,old]=await Promise.all([metadata(a),metadata(b)]);
    if(!before?.version||before.exists!==true||!Number.isSafeInteger(before.bytes)||before.bytes>MAX_BYTES||
      old?.reason!=='file-missing'||(expectedSource!==undefined&&!sameVersion(before,expectedSource)))return reject('copy-source-or-target');
    const opts={cwd:root,signal:exec.signal};
    const [base,input,output]=await Promise.all([root,resolve(root,a),resolve(root,b)].map(p=>fs.resolve(p,opts)));
    if(fs.processPath(base)!==root||fs.processPath(input)!==resolve(root,a)||fs.processPath(output)!==resolve(root,b)||
       !fs.contains(base,input)||!fs.contains(base,output))return reject('copy-native-path');
    const [sourceStat,targetStat]=await Promise.all([fs.stat(input,exec.signal),fs.stat(output,exec.signal)]);
    if(sourceStat?.type!=='file'||targetStat!==undefined)return reject('copy-target-exists');
    const bytes=await fs.readBytes(input,exec.signal,MAX_BYTES);
    if(bytes.byteLength!==before.bytes||createHash('sha256').update(bytes).digest('hex')!==before.sha256||
       !sameVersion(before,await metadata(a))||!await paths()||!live())return reject('copy-source-changed');
    // Keep the actual native observation policy in the loop. It may deny,
    // but only the create-if-absent intent can authorize this new file.
    ctx.emit('fs/observed',input,{kind:'present',version:sourceStat.version},exec);
    ctx.emit('fs/observed',output,{kind:'absent'},exec);
    const intent=await ctx.waterfall('fs/write-intent',output,exec,()=>undefined);
    if(intent!==undefined&&intent?.kind!=='createIfAbsent')return reject('copy-target-exists');
    const currentPolicy=sandbox.resolve({session});
    if(!live()||currentPolicy.mode!=='workspace-write'||currentPolicy.workspaceRoot!==root||!await paths())return reject('copy-scope');
    const outcome=await fs.writeBytes(output,bytes,{kind:'createIfAbsent'},exec.signal,currentPolicy);
    ctx.emit('fs/observed',output,{kind:'present',version:outcome.version},exec);
    const [after,target]=await Promise.all([metadata(a),metadata(b)]);
    if(!live()||!sameVersion(before,after)||!sameBytes(after,target)||!target?.version)return reject('copy-readback-unverified');
    return {ok:true,sourceVersion:after,destinationVersion:target};
  }catch{return reject('copy-native-failure');}
}
// Only a genuinely narrow owner-selected native workspace qualifies for an
// ordinary manual Work copy. Managed scope additionally needs its task plan.
export function narrowNativeCopyRoot(root){
  if(!isAbsolute(root??'')||resolve(root)!==root||root===homedir()||root==='/'||root.split('/').filter(Boolean).length<2||
     ['etc','proc','sys','dev','run','boot','usr','bin','sbin','lib','root','var'].includes(root.split('/')[1])||root.split('/').some(p=>p.startsWith('.')&&p.length>1)||sensitive.test(root))return null;
  const h=relative(root,homedir());
  if(!h||(!h.startsWith('../')&&h!=='..'&&!isAbsolute(h)))return null;
  return root;
}

// Publish one exact immutable snapshot from the session's command scratch
// through the same *local* native filesystem, never by giving a command a
// write mount into the real owner workspace.
export async function nativeCreateFromBytes(exec,{root,destination,bytes,sha256,metadata,active}){
  const file=isAbsolute(root??'')?copyPath(root,destination):null;
  if(!file||exec.host!==undefined||!active()||exec.signal?.aborted||
     !(bytes instanceof Uint8Array)||bytes.byteLength>MAX_BYTES||
     !/^[a-f0-9]{64}$/.test(sha256??'')||createHash('sha256').update(bytes).digest('hex')!==sha256)return reject('publish-scope');
  const ctx=exec.agent?.ctx,session=exec.agent?.session,fs=ctx?.get?.('fs'),sandbox=ctx?.get?.('sandboxPolicy');
  if(!fs?.sandboxMode||!fs?.writeBytes||!fs?.processPath||!sandbox?.resolve||!session)return reject('native-filesystem-unavailable');
  const live=()=>active()&&!exec.signal?.aborted&&session.header.cwd===root;
  let identity;
  async function safeParent(){
    if(await realpath(root)!==root)return false;
    const stat=await lstat(root),id=[stat.dev,stat.ino].join(':');
    if(!stat.isDirectory()||stat.isSymbolicLink()||identity!==undefined&&identity!==id)return false;
    identity=id;
    const parts=file.split('/');
    let p=root;
    for(const [i,part] of parts.entries()){
      p=resolve(p,part);
      let info;try{info=await lstat(p);}catch(e){if(e?.code==='ENOENT'&&i===parts.length-1)return true;throw e;}
      if(info.isSymbolicLink()||!info.isDirectory()||i===parts.length-1)return false;
    }
    return false;
  }
  try{
    const policy=sandbox.resolve({session});
    if(policy.mode!=='workspace-write'||policy.workspaceRoot!==root||!live()||!await safeParent()||
       (await metadata(file))?.reason!=='file-missing')return reject('publish-destination');
    const opts={cwd:root,signal:exec.signal};
    const [base,target]=await Promise.all([fs.resolve(root,opts),fs.resolve(resolve(root,file),opts)]);
    if(fs.processPath(base)!==root||fs.processPath(target)!==resolve(root,file)||!fs.contains(base,target)||
      await fs.stat(target,exec.signal)!==undefined)return reject('publish-destination');
    ctx.emit('fs/observed',target,{kind:'absent'},exec);
    const intent=await ctx.waterfall('fs/write-intent',target,exec,()=>undefined);
    if(intent!==undefined&&intent?.kind!=='createIfAbsent')return reject('publish-destination');
    const latest=sandbox.resolve({session});
    if(!live()||latest.mode!=='workspace-write'||latest.workspaceRoot!==root||!await safeParent())return reject('publish-scope');
    const outcome=await fs.writeBytes(target,bytes,{kind:'createIfAbsent'},exec.signal,latest);
    ctx.emit('fs/observed',target,{kind:'present',version:outcome.version},exec);
    const after=await metadata(file);
    if(!live()||after?.exists!==true||after.sha256!==sha256||after.bytes!==bytes.byteLength||!after.version)return reject('publish-readback-unverified');
    return {ok:true,destinationVersion:after};
  }catch{return reject('publish-native-failure');}
}

// Explicit native staging does not expose the live workspace to the command.
// Only a bounded byte snapshot from a current local authorized source can be
// put into scratch by its trusted session owner lock.
export async function nativeReadSnapshot(exec,{root,source,metadata,active}){
  const file=copyPath(root,source),session=exec.agent?.session,ctx=exec.agent?.ctx;
  if(!file||exec.host!==undefined||!session||!active()||exec.signal?.aborted)return reject('stage-scope');
  const fs=ctx?.get?.('fs'),sandbox=ctx?.get?.('sandboxPolicy');
  const live=()=>active()&&!exec.signal?.aborted&&session.header.cwd===root;
  if(!fs?.readBytes||!fs?.sandboxMode||!sandbox?.resolve)return reject('native-filesystem-unavailable');
  try{
    const policy=sandbox.resolve({session});
    if(!['read-only','workspace-write'].includes(policy.mode)||policy.workspaceRoot!==root||await realpath(root)!==root)return reject('stage-scope');
    const info=await metadata(file);
    if(info?.exists!==true||!info.version||info.bytes>MAX_BYTES||!live())return reject('stage-source-unverified');
    const [base,target]=await Promise.all([fs.resolve(root,{signal:exec.signal}),fs.resolve(resolve(root,file),{signal:exec.signal})]);
    if(fs.processPath(base)!==root||fs.processPath(target)!==resolve(root,file)||!fs.contains(base,target))return reject('stage-source-unverified');
    const stat=await fs.stat(target,exec.signal);
    if(stat?.type!=='file')return reject('stage-source-unverified');
    const bytes=await fs.readBytes(target,exec.signal,MAX_BYTES),sha256=createHash('sha256').update(bytes).digest('hex');
    if(bytes.byteLength!==info.bytes||sha256!==info.sha256||!sameVersion(info,await metadata(file))||!live())return reject('stage-source-changed');
    ctx.emit('fs/observed',target,{kind:'present',version:stat.version},exec);
    return {ok:true,bytes,sha256};
  }catch{return reject('stage-native-failure');}
}
