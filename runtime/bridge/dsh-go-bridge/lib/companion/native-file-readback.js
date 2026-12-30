// A private evidence adapter, not a shell executor. A native job/result pair
// with a checked simple read-only digest command can demonstrate an actual
// file read alongside native read(path). Never infer trust from a tool name,
// arbitrary stdout, model's claimed hash, or successful process alone.
import {isAbsolute,relative,resolve} from 'node:path';
const HEX=/^[a-f0-9]{64}$/;
const legalWord=/^[\p{L}\p{N}_.\/-]+$/u;
function readOnlyArgs(input){
  if(typeof input!=='string'||!input.trim()||input.length>4096||/[\r\n\0\x01-\x1f$\x60\\|;<>*?\[\]{}]/u.test(input))return null;
  const groups=[[]];let i=0;let needsWord=true;
  while(i<input.length){
    if(/\s/u.test(input[i])){i++;continue;}
    if(input.slice(i,i+2)==='&&'){
      if(needsWord||!groups.at(-1).length)return null;
      groups.push([]);i+=2;needsWord=true;continue;
    }
    let word;
    if(input[i]==='"'||input[i]==="'"){
      const quote=input[i++],end=input.indexOf(quote,i);
      if(end<0)return null;word=input.slice(i,end);i=end+1;
      if(!word||i<input.length&&!/\s/u.test(input[i])&&input.slice(i,i+2)!=='&&')return null;
    }else{
      const begin=i;while(i<input.length&&!/\s/u.test(input[i])&&input.slice(i,i+2)!=='&&')i++;
      word=input.slice(begin,i);if(!legalWord.test(word))return null;
    }
    groups.at(-1).push(word);needsWord=false;
  }
  return needsWord?null:groups;
}
function asTarget(cwd,p){
  if(typeof p!=='string'||!p||p.startsWith('-')||p.length>1024)return null;
  const rel=relative(cwd,resolve(cwd,p));
  return !rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel)?null:rel;
}
export function nativeDigestReadback({row,call,result,range,committedRun,output}){
  if(!committedRun||committedRun.metadata?.runId!==call?.data?.callId||
      committedRun.metadata.exitCode!==0||result?.data?.message?.isError!==false||
      result.data.error||result.data.meta?.cwd!==row?.cwd||!isAbsolute(row?.cwd??'')||
      typeof output!=='string'||output.length>300000||!Array.isArray(range))return null;
  let args;try{args=JSON.parse(call.data.arguments);}catch{return null;}
  if(!args||typeof args!=='object'||['host','sandbox_permissions','cwd','workdir'].some(k=>Object.hasOwn(args,k)))return null;
  const command=args.command,groups=readOnlyArgs(command);
  if(!groups?.length)return null;
  if(groups[0][0]==='cd'){
    const a=groups.shift().slice(1);if(a[0]==='--')a.shift();
    if(a.length!==1||resolve(row.cwd,a[0])!==row.cwd)return null;
  }
  let target,digestArg;
  for(const group of groups){
    const [exe,...a]=group;const name=exe.startsWith('/usr/bin/')?exe.slice(9):exe;
    if(!['sha256sum','wc','cat'].includes(name))return null;
    if(name==='wc'&&a.shift()!=='-c')return null;
    if(a[0]==='--')a.shift();
    if(a.length!==1)return null;
    const rel=asTarget(row.cwd,a[0]);
    if(!rel||(target&&target!==rel))return null;
    target=rel;
    if(name==='sha256sum'){
      if(digestArg!==undefined)return null;
      digestArg=a[0];
    }
  }
  if(!target||!digestArg)return null;
  const same=e=>e.data?.owner===row.work.sessionId&&e.data.kind==='bash'&&
    e.data.toolCall?.callId===call.data.callId&&e.data.toolCall.rootCallId===call.data.callId&&
    e.data.label===command&&e.seq>call.seq&&e.seq<result.seq;
  const registered=range.filter(e=>e.type==='job/registered'&&same(e));
  const settled=range.filter(e=>e.type==='job/settled'&&same(e));
  if(registered.length!==1||settled.length!==1||registered[0].seq>=settled[0].seq||
      registered[0].data.jobId!==settled[0].data.jobId||settled[0].data.status!=='completed'||
      settled[0].data.cause!=='producer'||settled[0].data.producerReported!==true||
      settled[0].data.detail!=='exit code: 0')return null;
  const digests=output.split('\n').flatMap(line=>{
    const m=/^([a-f0-9]{64}) [ *](.+)$/u.exec(line);
    return m&&m[2]===digestArg&&HEX.test(m[1])?[m[1]]:[];
  });
  return digests.length===1?{relativePath:target,sha256:digests[0]}:null;
}
