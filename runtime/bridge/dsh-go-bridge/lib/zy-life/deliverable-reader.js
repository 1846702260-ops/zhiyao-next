// Read-only workspace deliverables, bound to the original Chat's actual cwd.
// Existing goal verification uses text; ordinary native Work evidence needs
// only an independent byte-count/hash, never the file contents in Chat.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';

const unavailable=reason=>({exists:false,reason});
const errorReason=error=>error?.code==='ENOENT'?'file-missing':String(error?.code??'read-error').slice(0,80);

export function createWorkspaceDeliverableReader({ webCtx, maxBytes = 262144 } = {}) {
  async function resolveFile({chatSessionId,path:relPath,expectedCwd,strictVersion=false}={}) {
    if(typeof relPath!=='string'||!relPath.length)return unavailable('invalid-path');
    const ctl=webCtx?.get?.('sessionController');
    if(typeof ctl?.resolveAgent!=='function')return unavailable('session-controller-unavailable');
    if(typeof chatSessionId!=='string'||!chatSessionId.length)return unavailable('chat-session-required');
    let cwd;
    try{const {agent}=await ctl.resolveAgent(chatSessionId);cwd=agent?.session?.header?.cwd;}
    catch{return unavailable('chat-session-not-found');}
    if(typeof cwd!=='string'||!path.isAbsolute(cwd))return unavailable('workspace-unknown');
    if(expectedCwd!==undefined&&cwd!==expectedCwd)return unavailable('workspace-changed');
    const root=path.resolve(cwd),target=path.resolve(root,relPath),rel=path.relative(root,target);
    if(!rel||rel.startsWith('..')||path.isAbsolute(rel))return unavailable('path-outside-workspace');
    try{
      const [realRoot,realTarget]=await Promise.all([fs.realpath(root),fs.realpath(target)]);
      if(strictVersion){
        let current=root;
        for(const part of rel.split(path.sep)){
          current=path.join(current,part);
          if((await fs.lstat(current)).isSymbolicLink())return unavailable('symbolic-link');
        }
      }
      const relReal=path.relative(realRoot,realTarget);
      if(!relReal||relReal.startsWith('..')||path.isAbsolute(relReal))return unavailable('path-outside-workspace');
      const stat=await fs.stat(realTarget);
      return stat.isFile()&&(!strictVersion||stat.nlink===1)?{exists:true,realTarget,stat}:unavailable('not-a-unique-file');
    }catch(error){return unavailable(errorReason(error));}
  }
  return {
    kind:'host-workspace-readonly',
    async readFile(input={}) {
      const f=await resolveFile(input);if(!f.exists)return f;
      if(f.stat.size>maxBytes)return {exists:true,bytes:f.stat.size,content:'',truncated:true,reason:'file-too-large'};
      try {
        const content=await fs.readFile(f.realTarget,'utf8');
        return {exists:true,bytes:Buffer.byteLength(content,'utf8'),content,truncated:false};
      }catch(error){return unavailable(errorReason(error));}
    },
    async readMetadata(input={}) {
      const f=await resolveFile(input);if(!f.exists)return f;
      // If large, return existence and size without reading content. Open the
      // same inspected file, then check it again before accepting a digest.
      if(f.stat.size>maxBytes)return {exists:true,bytes:f.stat.size,reason:'file-too-large'};
      let handle;
      try {
        handle=await fs.open(f.realTarget,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
        const start=await handle.stat();
        if(!start.isFile()||start.dev!==f.stat.dev||start.ino!==f.stat.ino)return unavailable('file-changed');
        if(start.size>maxBytes)return {exists:true,bytes:start.size,reason:'file-too-large'};
        const buffer=Buffer.alloc(start.size+1);
        let length=0;
        while(length<buffer.length){
          const {bytesRead}=await handle.read(buffer,length,buffer.length-length,length);
          if(bytesRead===0)break;
          length+=bytesRead;
        }
        const end=await handle.stat();
        if(input.strictVersion){
          const current=await resolveFile(input);
          if(!current.exists||current.stat.dev!==end.dev||current.stat.ino!==end.ino||
             current.stat.ctimeMs!==end.ctimeMs||current.stat.mtimeMs!==end.mtimeMs||current.stat.size!==end.size||
             current.stat.nlink!==1||start.nlink!==1)return unavailable('file-changed');
        }
        if(length!==start.size||end.size!==start.size||end.mtimeMs!==start.mtimeMs||end.ctimeMs!==start.ctimeMs)
          return {exists:true,bytes:end.size,reason:'file-changed'};
        return {exists:true,bytes:length,sha256:createHash('sha256').update(buffer.subarray(0,length)).digest('hex'),
          ...(input.strictVersion?{version:createHash('sha256').update(JSON.stringify([end.dev,end.ino,end.size,end.ctimeMs,end.mtimeMs])).digest('hex')}:{})};
      }catch(error){return unavailable(errorReason(error));}
      finally{if(handle)await handle.close().catch(()=>{});}
    },
  };
}
