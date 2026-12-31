// A private evidence adapter, not a shell executor. A native job/result pair
// with a checked simple read-only digest command can demonstrate an actual
// file read alongside native read(path). Never infer trust from a tool name,
// arbitrary stdout, model's claimed hash, or successful process alone.
import {isAbsolute,relative,resolve} from 'node:path';
const HEX=/^[a-f0-9]{64}$/;
const legalWord=/^[\p{L}\p{N}_.\/-]+$/u;
export function literalCommandGroups(input){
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
export function nativeDigestReadback({row,call,result,range,committedRun,output,allowTarget=()=>true}){
  if(!committedRun||committedRun.metadata?.runId!==call?.data?.callId||
      committedRun.metadata.exitCode!==0||result?.data?.message?.isError!==false||
      result.data.error||result.data.meta?.cwd!==row?.cwd||!isAbsolute(row?.cwd??'')||
      typeof output!=='string'||output.length>300000||!Array.isArray(range))return null;
  let args;try{args=JSON.parse(call.data.arguments);}catch{return null;}
  if(!args||typeof args!=='object'||['host','sandbox_permissions','cwd','workdir'].some(k=>Object.hasOwn(args,k)))return null;
  const command=args.command,groups=literalCommandGroups(command);
  if(!groups?.length)return null;
  if(groups[0][0]==='cd'){
    const a=groups.shift().slice(1);if(a[0]==='--')a.shift();
    if(a.length!==1||resolve(row.cwd,a[0])!==row.cwd)return null;
  }
  // General pure-file observation grammar, not a special command string.
  // A worker may check several artifacts and source files in one native job.
  // Only known read-only operations and literal current-workspace targets
  // qualify. Each digest is a separate witness for its own actual write.
  const digestArgs=new Map();
  for(const group of groups){
    const [exe,...a]=group;const name=exe.startsWith('/usr/bin/')?exe.slice(9):exe;
    if(!['sha256sum','wc','cat','head','tail'].includes(name))return null;
    if(name==='wc'&&!['-c','-l','-w'].includes(a.shift()))return null;
    if(name==='head'||name==='tail'){
      if(a[0]==='-n'||a[0]==='-c'){
        a.shift();if(!/^\d{1,6}$/.test(a.shift()??''))return null;
      }else if(/^-[0-9]{1,6}$/.test(a[0]??''))a.shift();
    }
    if(a[0]==='--')a.shift();
    if(!a.length||a.length>16)return null;
    for(const arg of a){
      const rel=asTarget(row.cwd,arg);
      if(!rel||!allowTarget(rel))return null;
      if(name==='sha256sum'){
        if(digestArgs.has(rel)||digestArgs.size>=16)return null;
        digestArgs.set(rel,arg);
      }
    }
  }
  if(!digestArgs.size)return null;
  const same=e=>e.data?.owner===row.work.sessionId&&e.data.kind==='bash'&&
    e.data.toolCall?.callId===call.data.callId&&e.data.toolCall.rootCallId===call.data.callId&&
    e.data.label===command&&e.seq>call.seq&&e.seq<result.seq;
  const registered=range.filter(e=>e.type==='job/registered'&&same(e));
  const settled=range.filter(e=>e.type==='job/settled'&&same(e));
  if(registered.length!==1||settled.length!==1||registered[0].seq>=settled[0].seq||
      registered[0].data.jobId!==settled[0].data.jobId||settled[0].data.status!=='completed'||
      settled[0].data.cause!=='producer'||settled[0].data.producerReported!==true||
      settled[0].data.detail!=='exit code: 0')return null;
  const found=new Map(),ambiguous=new Set();
  for(const line of output.split('\n')){
    // Native shell stdout is a byte stream: cat/head may return a file
    // without a final newline, so sha256sum starts immediately after
    // those bytes. Match the exact 64-hex digest + exact target suffix,
    // not a guessed line start. The native job/grammar and subsequent
    // write/current SHA witness remain independent prerequisites.
    const m=/([a-f0-9]{64}) [ *](.+)$/u.exec(line);
    if(!m||!HEX.test(m[1]))continue;
    for(const [rel,arg] of digestArgs){
      if(m[2]!==arg)continue;
      if(found.has(rel))ambiguous.add(rel);
      else found.set(rel,m[1]);
    }
  }
  return [...found].filter(([rel])=>!ambiguous.has(rel)).map(([relativePath,sha256])=>({relativePath,sha256}));
}
