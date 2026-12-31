import {lstatSync} from 'node:fs';
import {resolve} from 'node:path';

// Walk from the trusted root down. Never resolve a link or a ".." segment.
export function trustedPath(path,workerUid){
  const error=workerUid===undefined?'trusted launcher required':'private profile root required';
  if(typeof path!=='string'||path==='/'||resolve(path)!==path)throw Error(error);
  let current='';
  for(const name of path.slice(1).split('/')){
    current+='/'+name;
    const stat=lstatSync(current);
    if(current===path&&workerUid===undefined){
      if(stat.uid!==0||!stat.isFile()||(stat.mode&0o022)||!(stat.mode&0o111))throw Error(error);
    }else if(current===path){
      if(!stat.isDirectory()||stat.uid!==workerUid||(stat.mode&0o777)!==0o700)throw Error(error);
    }else if(!stat.isDirectory()||(stat.uid!==0&&stat.uid!==workerUid)||(stat.mode&0o022)){
      throw Error(error);
    }
  }
}
