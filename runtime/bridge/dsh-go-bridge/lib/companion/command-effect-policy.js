// Tighten the SINGLE native shell/sandbox service for model tool calls.
// Original DSH tools, approvals, subprocess/Job lifecycle and result schema
// remain the execution source. Never select a less confined runner on error.
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
import {mkdir,lstat,realpath,readdir,open,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {constants as FS} from 'node:fs';
import {resolve,join,dirname,isAbsolute,sep} from 'node:path';
import {homedir} from 'node:os';
const ORIGINAL=Symbol.for('cordis.original');
const COMMAND_SCOPE=Symbol('zy-native-command-execution');
const raw=v=>v?.[ORIGINAL]??v;
const commands=new Set(['bash','pwsh']);
// These are actual current rc4/bridge model tool producers, not guesses
// about the words in a requested command. External peer CLI, raw CUA,
// generated PTC JS and unverified remote tools have no equivalent fence.
const otherProcessTools=new Set(['terminal_open','terminal_create','terminal_send','terminal_read','terminal_signal','terminal_close','terminal_list',
 'change_host','run_code','workflow','ralph','cua','cua_run_code','cua_reset','peers_send','peers_work','load_workspace_dependencies']);
// Native model schema and execution guard share this list. run_code is a
// reserved registry root name; the guard rejects it when selected instead of
// asking native ToolRestriction to mask a reserved name.
export const isolatedModelHiddenTools=Object.freeze([...otherProcessTools].filter(x=>x!=='run_code').concat(['pwsh']));
const pluginLists=new Set(['list_plugins','list_bundles','list_version_exemptions']);
const scratchRedirectTools=new Set(['read','read_image','present','glob','grep']);
function blockedProcessRoute(exec){
 const name=exec.name;
 if(otherProcessTools.has(name))return true;
 if(name==='plugin_manager')return !pluginLists.has(exec.arguments?.action);
 if(name==='plugin_market')return exec.arguments?.action!=='list_indexes';
 // Pinned MCP producer registers external tools under this namespace.
 // Externally advertised readOnlyHint is not a host effect proof.
 return typeof name==='string'&&name.startsWith('mcp__');
}
const LIMIT=64*1024*1024, MAX_ENTRIES=2048, MAX_ARTIFACT=262144, TOTAL_BYTES=384*1024*1024, TOTAL_ENTRIES=8192, MAX_SESSIONS=64;
const fail=message=>{throw Object.assign(new Error(message),{code:'ZY_COMMAND_ISOLATION_REQUIRED'});};
const deny=reason=>({kind:'deny',reason});
const unavailable='此宿主/执行方式尚无可验证的命令隔离，未启动。可使用原生读写工具，或把需影响宿主的方案交主人亲自操作。';
function processDenial(exec){
 if(['workflow','ralph','run_code','cua_run_code'].includes(exec.name))
  return '此动态程序未接入已验证的进程隔离，未执行。可改用原生 Work 或 subagent 并行处理，保留真实结果验证。';
 if(['peers_send','peers_work'].includes(exec.name))
  return '跨外部 CLI 的任务派发未接入同一权限与隔离，未发送。可使用原生 Work 或 subagent。';
 if(['plugin_manager','plugin_market','load_workspace_dependencies'].includes(exec.name))
  return '此调用可能修改/安装宿主插件或访问未核联网源，未执行。请把具体方案交主人决定。';
 return unavailable;
}
const within=(base,file)=>file===base||file.startsWith(base+sep);
function schemaIsNative(exec) {
 const props=exec.definition?.parameters?.properties;
 return exec.definition?.host==='bound'&&props?.command?.type==='string'&&props?.workdir?.type==='string'&&props?.timeoutMs?.type==='number';
}
async function privateDirectory(path){
 if(await realpath(dirname(path)).catch(()=>null)!==dirname(path))return fail('命令工作区父目录未核实。');
 await mkdir(path,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
 const st=await lstat(path);
 if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path||
    (typeof process.getuid==='function'&&st.uid!==process.getuid())||(st.mode&0o077)!==0)
   return fail('命令安全工作区身份异常，未启动。');
 return path;
}
async function inspectTree(path,maxBytes=LIMIT,maxEntries=MAX_ENTRIES){
 let bytes=0,count=0;
 async function walk(dir){
  for(const ent of await readdir(dir,{withFileTypes:true})){
   if(++count>maxEntries)return fail('命令安全工作区文件数超限。');
   const file=join(dir,ent.name);const st=await lstat(file);
   if(st.isDirectory()&&!st.isSymbolicLink())await walk(file);
   else if(st.isFile()){bytes+=st.size;if(bytes>maxBytes)return fail('命令安全工作区容量超限。');}
  }
 }
 await walk(path);return {bytes,count};
}
async function safeReadRoot(root,agent,home,ctx){
 if(typeof root!=='string'||!isAbsolute(root)||await realpath(root).catch(()=>null)!==root)return null;
 const actual=ctx.get('sandboxPolicy')?.resolve({session:agent.session})?.workspaceRoot;
 const cwd=agent.session.header?.cwd;
 if(root!==actual||root!==cwd||!within(homedir(),root)||root===homedir()||
    root.split(sep).some(x=>x.startsWith('.'))||within(home,root)||within(root,home))return null;
 const st=await lstat(root);return st.isDirectory()&&!st.isSymbolicLink()?root:null;
}
// A *copy* rather than ro-bind of the live authorized directory: AF_UNIX
// sockets and device nodes reachable through a filesystem mount can affect
// the host even in a separate network namespace. Only bounded regular bytes
// from a trusted named input root are copied, never hidden files or links.
async function mirror(root,dir,paths){
 if(!Array.isArray(paths)||!paths.length||paths.length>512||new Set(paths).size!==paths.length)
   return fail('输入文件必须由已验证的主人决定，不能自动挂整个目录。');
 let total=0;
 for(const name of paths){
  if(typeof name!=='string'||isAbsolute(name)||name.length>512||
     name.split(sep).some(x=>!x||x.startsWith('.')))return fail('输入路径不属于已验证普通文件。');
  const file=resolve(root,name),out=resolve(dir,name);
  if(!within(root,file)||!within(dir,out)||await realpath(file).catch(()=>null)!==file)
    return fail('输入文件不是当前授予区域内的真实路径。');
  const st=await lstat(file);
  if(!st.isFile()||st.nlink!==1)return fail('输入链接或特殊文件不进入命令区域。');
  total+=st.size;if(total>24*1024*1024)return fail('输入镜像超过容量上限，使用明确选中的原生文件输入。');
  const input=await open(file,FS.O_RDONLY|FS.O_NOFOLLOW|FS.O_NONBLOCK);
  const same=x=>x.isFile()&&x.nlink===1&&x.dev===st.dev&&x.ino===st.ino&&x.size===st.size&&x.mtimeMs===st.mtimeMs;
  try{
   if(!same(await input.stat()))return fail('输入工作区镜像期间变化，未运行命令。');
   const bytes=Buffer.alloc(st.size);let offset=0;
   while(offset<bytes.length){const {bytesRead}=await input.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
   if(offset!==bytes.length||!same(await input.stat())||!same(await lstat(file))||
      await realpath(file)!==file)return fail('输入工作区镜像期间变化，未运行命令。');
   await mkdir(dirname(out),{recursive:true,mode:0o700});await writeFile(out,bytes,{flag:'wx',mode:0o600});
  }finally{await input.close();}
 }
}
async function trustedSystemPath(path,directory=false){
 const st=await lstat(path).catch(()=>null);
 return Boolean(st&&(directory?st.isDirectory():st.isFile())&&!st.isSymbolicLink()&&st.uid===0&&
  (st.mode&0o022)===0&&await realpath(path).catch(()=>null)===path);
}
async function platformFacts(){
 if(process.platform!=='linux')return null;
 const exe='/usr/bin/bwrap';
 for(const path of [exe,'/usr/bin/bash','/usr/bin/prlimit'])if(!await trustedSystemPath(path))return null;
 for(const path of ['/usr/bin','/usr/lib','/usr/lib64','/usr/share'])if(!await trustedSystemPath(path,true))return null;
 const node=await trustedSystemPath('/opt/zy-node24',true)&&await trustedSystemPath('/opt/zy-node24/bin/node');
 return {exe,node};
}
// This exact argv is formed by the host, not by interpolation into a shell.
// No original root/home/run/credentials/network/host socket is mounted.
function confinementArgv(scope,command,exe){
 const work=scope.scratch,actual=scope.input?scope.inputRoot:work;
 const args=[exe,'--unshare-all','--unshare-user','--disable-userns','--new-session','--die-with-parent','--cap-drop','ALL','--clearenv',
  '--dir','/usr','--ro-bind','/usr/bin','/usr/bin','--ro-bind','/usr/lib','/usr/lib',
  '--ro-bind','/usr/lib64','/usr/lib64','--ro-bind','/usr/share','/usr/share','--symlink','usr/bin','/bin',
  '--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--proc','/proc','--dev','/dev',
  '--size','67108864','--tmpfs','/tmp','--dir','/home','--dir','/run','--dir','/etc','--dir','/var',
  '--bind',work,work,'--symlink',work,'/work'];
 if(scope.node)args.push('--ro-bind','/opt/zy-node24','/opt/zy-node24');
 if(scope.input)args.push('--ro-bind',scope.input,actual,'--symlink',actual,'/workspace');
 args.push('--remount-ro','/','--chdir',scope.commandCwd,'--setenv','PATH','/usr/bin:/bin'+(scope.node?':/opt/zy-node24/bin':''),
  '--setenv','HOME','/work','--setenv','TMPDIR','/tmp','--setenv','LANG','C.UTF-8','--setenv','TERM','dumb',
  '--','/usr/bin/prlimit','--fsize=33554432','--core=0','--nofile=128','--cpu=120','--','/usr/bin/bash','--noprofile','--norc','-c',command);
 return args;
}
export function installCommandIsolation(ctx,{verifiedAgent,policyRevision,readRoot=()=>null,readInputs=()=>[],onScratchRedirect=()=>{},home=process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'),maxDurationMs=600000}={}){
 if(typeof verifiedAgent!=='function'||typeof policyRevision!=='function'||typeof readRoot!=='function'||typeof readInputs!=='function'||typeof onScratchRedirect!=='function')throw new TypeError('Command isolation requires trusted owner/session callbacks');
 const als=new AsyncLocalStorage(),base=join(resolve(home),'dsh-go','command-scratch'),live=new Set(),busy=new Set();
 let bindings=null,pending=0,lastGlobalScan=0,platformState='unknown',lastLaunch='unknown',verifiedAt=null;
 const redirected=new WeakSet();
 async function scratchRedirect(exec){
  if(!scratchRedirectTools.has(exec.name)||redirected.has(exec))return;
  redirected.add(exec);try{await onScratchRedirect(exec);}catch{/* denial is authoritative regardless of record failure */}
 }
 const rev=()=>{try{const x=policyRevision();return Number.isSafeInteger(x)&&x>=0?x:null;}catch{return null;}};
 const active=scope=>scope&&scope.rev!==null&&scope.rev===rev()&&!scope.controller.signal.aborted&&verifiedAgent(scope.exec.agent)===true;
 const scratchPath=agent=>join(base,'session-'+createHash('sha256').update(String(agent.id)).digest('hex').slice(0,32));
 const facts=platformFacts().then(f=>{platformState=f?'ready':'unavailable';return f;},()=>{platformState='unavailable';return null;});
 async function ensureBase(){
  const root=resolve(home),parent=dirname(base);
  if(await realpath(root).catch(()=>null)!==root)return fail('命令状态根目录未核实。');
  await mkdir(parent,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
  const st=await lstat(parent);
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(parent)!==parent||st.uid!==process.getuid())
   return fail('命令状态父目录未核实。');
  return privateDirectory(base);
 }
 async function inspectBase(nextScratch,extraBytes=0){
  const entries=await readdir(base,{withFileTypes:true});let sessions=0,exists=false;
  for(const ent of entries){
   const path=join(base,ent.name);
   if(!ent.isDirectory()||ent.isSymbolicLink()||await realpath(path).catch(()=>null)!==path||
      !(/^(?:session-[0-9a-f]{32}|input-[a-zA-Z0-9]+)$/.test(ent.name)))return fail('命令工作区目录布局异常。');
   if(ent.name.startsWith('session-'))sessions++;
   if(path===nextScratch)exists=true;
  }
  if(sessions>MAX_SESSIONS||nextScratch&&!exists&&sessions>=MAX_SESSIONS)return fail('已达到命令结果会话目录上限；保留未交付结果，请主人整理后继续。');
  const stats=await inspectTree(base,TOTAL_BYTES,TOTAL_ENTRIES);
  if(stats.bytes+extraBytes>TOTAL_BYTES)return fail('命令安全工作区总容量已满；保留既有文件，请主人整理。');
  return stats;
 }
 const relativeParts=path=>typeof path==='string'&&path.length>0&&path.length<=512&&!isAbsolute(path)&&
   !path.includes('\0')&&!path.split(sep).some(x=>!x||x==='.'||x==='..')?path.split(sep):null;
 async function stageInput(agent,relativePath,artifact){
  const parts=relativeParts(relativePath),bindingRev=rev(),stillActive=()=>artifact?.active===undefined||typeof artifact.active==='function'&&artifact.active()===true;
  if(!await facts||verifiedAgent(agent)!==true||bindingRev===null||!stillActive()||!parts||!(artifact?.bytes instanceof Uint8Array)||
    artifact.bytes.length>MAX_ARTIFACT||createHash('sha256').update(artifact.bytes).digest('hex')!==artifact.sha256)
    return fail('投料必须提供明确验证的普通文件字节及SHA。');
  const scratch=scratchPath(agent);
  if(busy.has(scratch))return fail('该会话命令/交付尚在运行，稍后再试。');
  busy.add(scratch);
  try{
   await ensureBase();await inspectBase(scratch,artifact.bytes.length);await privateDirectory(scratch);
   if((await inspectTree(scratch)).bytes+artifact.bytes.length>LIMIT)return fail('命令安全工作区容量超限。');
   let dir=scratch;
   for(const part of parts.slice(0,-1)){dir=join(dir,part);await privateDirectory(dir);}
   const path=join(dir,parts.at(-1));
   if(rev()!==bindingRev||verifiedAgent(agent)!==true||!stillActive())return fail('主人授权已变化，未投料。');
   const bytes=Buffer.from(artifact.bytes);const sha256=createHash('sha256').update(bytes).digest('hex');
   if(sha256!==artifact.sha256)return fail('输入字节已经变化。');
   await writeFile(path,bytes,{flag:'wx',mode:0o600}); // No replace or symlink following.
   const st=await lstat(path);
   if(!st.isFile()||st.nlink!==1||await realpath(path)!==path)return fail('投料结果不满足真实文件契约。');
   return {relativePath,sha256,size:bytes.length};
  }finally{busy.delete(scratch);}
 }
 async function withArtifact(agent,relativePath,fn){
  if(!await facts||verifiedAgent(agent)!==true||typeof fn!=='function'||typeof relativePath!=='string'||!relativePath||
     isAbsolute(relativePath)||relativePath.length>512||relativePath.includes('\0')||
     relativePath.split(sep).some(x=>!x||x==='.'||x==='..'))return fail('请选择此会话命令工作区内的普通结果文件。');
  const scratch=scratchPath(agent),path=join(scratch,relativePath),bindingRev=rev();
  if(bindingRev===null||busy.has(scratch))return fail('该会话命令/交付尚在运行，稍后再试。');
  busy.add(scratch);
  try{
   if(await realpath(scratch).catch(()=>null)!==scratch||await realpath(path).catch(()=>null)!==path||!within(scratch,path))
     return fail('结果不是当前工作区内的真实普通文件。');
   const first=await lstat(path);
   if(!first.isFile()||first.nlink!==1||first.size>MAX_ARTIFACT)return fail('结果类型不受支持或文件过大，需要拆分交付。');
   const input=await open(path,FS.O_RDONLY|FS.O_NOFOLLOW|FS.O_NONBLOCK);
   const same=x=>x.isFile()&&x.nlink===1&&x.dev===first.dev&&x.ino===first.ino&&x.size===first.size&&x.mtimeMs===first.mtimeMs;
   try{
    if(!same(await input.stat()))return fail('结果在读取期间变化，未交付。');
    const bytes=Buffer.alloc(first.size);let offset=0;
    while(offset<bytes.length){const {bytesRead}=await input.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
    if(offset!==bytes.length||!same(await input.stat())||!same(await lstat(path))||await realpath(path)!==path||
       rev()!==bindingRev||verifiedAgent(agent)!==true)return fail('结果或主人授权已变化，未交付。');
    return await fn({bytes,sha256:createHash('sha256').update(bytes).digest('hex')});
   }finally{await input.close();}
  }finally{busy.delete(scratch);}
 }
 async function referencesScratch(exec){
  if(exec.host!==undefined)return false;
  const args=exec.arguments??{},name=exec.name;
  const simple=['read','read_image','write','edit','str_replace_editor'].includes(name),search=['glob','grep'].includes(name);
  let values=name==='present'?(Array.isArray(args.files)?args.files.map(x=>x.path):[]):simple?[args.file_path,args.path]:search?[args.path??'.']:[];
  if(name==='apply_patch'&&typeof args.input==='string'){
   // Use the pinned native parser, including move destinations; do not
   // guess file actions from textual command/patch keywords.
   try{
    const {parsePatch}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-fs-patch')).href);
    values=parsePatch(args.input).flatMap(op=>[op.path,op.moveTo]);
   }catch(error){
    if(error?.name==='PatchParseError')return false; // Native rejects malformed input itself.
    return 'unverified'; // Missing native parser: fail closed.
   }
  }
  if(!values.length)return false;
  const wd=ctx.get('workingDirectory');
  const cwd=wd?.ensure?await wd.ensure(exec.agent,exec.signal):exec.agent.session.header?.cwd;
  let matched=false;const own=scratchPath(exec.agent);
  for(const v of values){
   if(typeof v!=='string')continue;
   const path=v.startsWith('~/')?resolve(homedir(),v.slice(2)):resolve(cwd??homedir(),v);
   if(within(base,path)){
    const real=await realpath(path).catch(()=>null);
    if(!within(own,path)||!real||!within(own,real))return 'foreign';
    matched='own';continue;
   }
   if(search&&within(path,base))return 'ancestor';
   // Resolve the existing ancestor too, so an absent destination reached
   // through a symbolic directory cannot write into another scratch.
   let ancestor=path,canonical=null;
   while(ancestor!==dirname(ancestor)){
    canonical=await realpath(ancestor).catch(()=>null);if(canonical)break;ancestor=dirname(ancestor);
   }
   if(canonical&&within(base,canonical))return 'foreign';
   if(canonical&&search&&within(canonical,base))return 'ancestor';
  }
  return matched;
 }
 async function scratchGuard(exec){
  const match=await referencesScratch(exec);if(!match)return null;
  if(match==='own')await scratchRedirect(exec);
  return deny(match==='ancestor'?'搜索根包含命令隔离结果区，请缩小到明确的普通工作目录。':
    match==='own'?'命令工作区是可变隔离区；先用 zy_publish_command_file 验证并复制真实结果，再用原生读/展示。':
    '不允许直接访问其他会话、未核实或非普通的隔离文件。未执行。');
 }
 // Hooks execute before native escalation prompts. Unknown modes cannot
 // widen this boundary; remote/PTY/persistent paths are not silently used.
 ctx.on('tools/pre-execute',async(exec,next)=>{
  if(!exec?.agent)return next();
  if(blockedProcessRoute(exec))return deny(processDenial(exec));
  const scratchDenied=await scratchGuard(exec);if(scratchDenied)return scratchDenied;
  if(!commands.has(exec.name))return next();
  if(exec.name!=='bash'||exec.host!==undefined||!schemaIsNative(exec)||!bindings||!await facts||
     verifiedAgent(exec.agent)!==true||rev()===null)return deny(unavailable);
  if(exec.arguments?.sandbox_permissions!==undefined||exec.arguments?.justification!==undefined)
    return deny('命令只在隔离工作区运行；不得以权限升级改为直接操作宿主。若需要宿主危险动作，向主人展示对象、命令和影响，由主人决定并亲自操作。');
  return next();
 },{prepend:true});
 // Install around the existing native providers. Cordis raw identities and
 // exact disposers make a reload fail closed; no fallback to native broad RO.
 ctx.inject(['shell','sandbox'],scopeCtx=>{
  const shell=raw(scopeCtx.get('shell')),sandbox=raw(scopeCtx.get('sandbox'));
  if(!shell||!sandbox||shell.constructor?.name!=='SandboxBashExecutor'||
     typeof shell.execute!=='function'||typeof shell.resolve!=='function'||typeof sandbox.confine!=='function')return;
  const originalExecute=shell.execute,originalResolve=shell.resolve,originalConfine=sandbox.confine;
  const ep=Object.getOwnPropertyDescriptor(shell,'execute'),rp=Object.getOwnPropertyDescriptor(shell,'resolve'),cp=Object.getOwnPropertyDescriptor(sandbox,'confine');
  const restore=(obj,key,descriptor,wrapped)=>{
   if(obj[key]!==wrapped)return;
   if(descriptor)Object.defineProperty(obj,key,descriptor);else delete obj[key];
  };
  function wrappedResolve(request){
   const scope=als.getStore();
   if(!scope)return originalResolve.call(this,request);
   if(scope.kind!=='command'||!active(scope)||request.command!==scope.command)return fail(unavailable);
   const spec=originalResolve.call(this,request);
   const wanted=spec.workdir;
   let cwd=scope.scratch;
   if(scope.input&&wanted===scope.inputRoot)cwd=scope.inputRoot;
   else if(scope.exec.arguments?.workdir&&![scope.scratch,'/work'].includes(wanted))
     return fail('请求的命令目录不在已验证隔离区域；未运行。可使用命令安全工作区 '+scope.scratch+'。');
   scope.commandCwd=cwd;
   // Native tool reporting observes this exact resolved spec (including cwd).
   return {...spec,[COMMAND_SCOPE]:scope,workdir:cwd,sandboxPolicy:{mode:'workspace-write',workspaceRoot:scope.scratch},env:{},dshEnv:{},stdin:undefined};
  }
  async function wrappedExecute(spec){
   const ambient=als.getStore(),marked=spec[COMMAND_SCOPE],scope=ambient??marked;
   if(!scope)return originalExecute.call(this,spec); // Not a model tool invocation.
   if(scope.kind!=='command'||marked!==scope||!active(scope)||scope.launched||spec.command!==scope.command||
      spec.workdir!==scope.commandCwd||bindings?.shell!==shell||bindings?.sandbox!==sandbox)return fail(unavailable);
   scope.launched=true;
   const signal=AbortSignal.any([scope.controller.signal,scope.exec.signal,...(spec.signal?[spec.signal]:[])]);
   signal.throwIfAborted();
   // Native executor receives a true existing directory as process cwd. The
   // bwrap command sets actual sandbox cwd, and both paths are truthful.
   const confined={...spec,workdir:scope.commandCwd,sandboxPolicy:{mode:'workspace-write',workspaceRoot:scope.scratch},
    env:{},dshEnv:{},stdin:undefined,signal};
   const handle=await als.run(scope,()=>originalExecute.call(this,confined));
   if(!scope.confined){handle?.kill?.();return fail('未证实原生安全执行边界，停止。');}
   scope.handle=handle;scope.started.resolve();
   handle.done.finally(()=>scope.finish()).catch(()=>{});
   // Genuine native settlement evidence, not inference from an executable
   // existing or from model text. Reading the native memoized outcome starts
   // no extra command and leaves the Job's original handle unchanged.
   handle.done.then(async()=>{
    try{const proof=await handle.result();
     if(bindings?.shell===shell&&bindings?.sandbox===sandbox&&proof?.sandbox?.enforcement==='full'&&
        proof.sandbox.runnerFailed!==true&&!proof.aborted&&!proof.timedOut&&Number.isInteger(proof.exitCode)){
      lastLaunch='available';verifiedAt=Date.now();
     }
    }catch(error){if(bindings?.shell===shell&&bindings?.sandbox===sandbox&&error?.code==='SANDBOX_UNAVAILABLE')lastLaunch='unavailable';}
   }).catch(()=>{});
   return handle;
  }
  async function wrappedConfine(argv,policy,signal){
   const scope=als.getStore();
   if(!scope)return originalConfine.call(this,argv,policy,signal);
   if(scope.kind!=='command'||!active(scope)||!scope.launched||scope.confined||
      policy.mode!=='workspace-write'||policy.workspaceRoot!==scope.scratch||
      argv.length!==3||argv[0]!=='bash'||argv[1]!=='-c'||argv[2]!==scope.command)return fail(unavailable);
   signal?.throwIfAborted();
   const f=await facts;if(!f)return fail(unavailable);
   if(!active(scope))return fail('主人权限已变化，未运行命令。');
   scope.confined=true;
   return {argv:confinementArgv(scope,argv[2],f.exe),enforcement:'full',
    denialSignatures:['read-only file system','permission denied','operation not permitted'],
    runnerFailureRules:[{fatalSignatures:['bwrap: ']}]};
  }
  scopeCtx.effect(()=>{
   Object.defineProperty(shell,'execute',{configurable:true,writable:true,value:wrappedExecute});
   Object.defineProperty(shell,'resolve',{configurable:true,writable:true,value:wrappedResolve});
   Object.defineProperty(sandbox,'confine',{configurable:true,writable:true,value:wrappedConfine});
   const current={shell,sandbox,wrappedExecute,wrappedResolve,wrappedConfine};bindings=current;lastLaunch='unknown';verifiedAt=null;
   return ()=>{
    if(bindings===current)bindings=null;
    for(const scope of live)scope.controller.abort(new Error('命令隔离服务重载'));
    restore(shell,'execute',ep,wrappedExecute);restore(shell,'resolve',rp,wrappedResolve);restore(sandbox,'confine',cp,wrappedConfine);
   };
  },'zy-native-command-isolation');
 });
 ctx.on('tools/execute',async(exec,next)=>{
  if(!exec?.agent)return next();
  if(blockedProcessRoute(exec))return fail(processDenial(exec));
  const scratchMatch=await referencesScratch(exec);
  if(scratchMatch){if(scratchMatch==='own')await scratchRedirect(exec);return fail(scratchMatch==='ancestor'?
   '搜索根包含命令隔离结果区，请缩小到明确的普通工作目录。':'须先用 zy_publish_command_file 从安全结果区正式交付。');}
  if(!commands.has(exec.name))return als.run({kind:'other-model-call'},()=>next());
  if(exec.name!=='bash'||exec.host!==undefined||!schemaIsNative(exec)||!bindings||!await facts||
    verifiedAgent(exec.agent)!==true||rev()===null||typeof exec.arguments?.command!=='string'||
    exec.arguments.sandbox_permissions!==undefined||exec.arguments.justification!==undefined||
    raw(ctx.get('shell'))!==bindings.shell||raw(ctx.get('sandbox'))!==bindings.sandbox||
    bindings.shell.execute!==bindings.wrappedExecute||bindings.shell.resolve!==bindings.wrappedResolve||bindings.sandbox.confine!==bindings.wrappedConfine)return fail(unavailable);
  const scratchId=scratchPath(exec.agent);
  if(live.size+pending>=2||busy.has(scratchId))return fail('当前安全命令执行已满，或本会话正在生成/交付结果，请稍候。');
  busy.add(scratchId);pending++;let reserved=true;
  try{
  await ensureBase();await inspectBase(scratchId);const scratch=await privateDirectory(scratchId);
  await inspectTree(scratch);
  const scope={kind:'command',exec,rev:rev(),command:exec.arguments.command,scratch,controller:new AbortController(),started:Promise.withResolvers(),launched:false,confined:false};
  if(!active(scope))return fail('主人权限已变化，未运行命令。');
  // Single per-session scratch persists for actual artifacts. A small
  // optional read-only, regular-file-only mirror is cleaned on completion.
  scope.node=(await facts)?.node===true;
  const trusted=await readRoot(exec.agent),selected=await readInputs(exec.agent),input=Array.isArray(selected)&&selected.length?await safeReadRoot(trusted,exec.agent,resolve(home),ctx):null;
  if(Array.isArray(selected)&&selected.length&&!input)return fail('主人已选的输入区域当前无法核实，未运行命令。');
  if(input){
   scope.inputRoot=input;scope.input=await mkdtemp(join(base,'input-'));
   try{await mirror(input,scope.input,selected);await inspectBase(scratch);}catch(error){await rm(scope.input,{recursive:true,force:true});throw error;}
  }
  let done=false,checking=false,timer,watch;
  scope.finish=()=>{
   if(done)return;done=true;live.delete(scope);busy.delete(scratchId);clearTimeout(timer);clearInterval(watch);
   if(scope.input)void rm(scope.input,{recursive:true,force:true}).catch(()=>{});
  };
  live.add(scope);pending--;reserved=false;
  timer=setTimeout(()=>scope.controller.abort(new Error('安全命令运行时间已达上限')),maxDurationMs);timer.unref();
  watch=setInterval(async()=>{
   if(checking||done)return;checking=true;
   try{if(!active(scope))scope.controller.abort(new Error('主人权限已撤销'));else {await inspectTree(scratch);if(Date.now()-lastGlobalScan>1500){lastGlobalScan=Date.now();await inspectBase(scratch);}}}
   catch(error){scope.controller.abort(error);}finally{checking=false;}
  },250);watch.unref();
  try{
   const result=await als.run(scope,()=>next());
   if(result?.isError===true&&!scope.launched)return result;
   if(!scope.handle){
    // Native background jobs schedule their starter asynchronously. The
    // unforgeable symbol survives the native spec spread, and we wait for
    // the actual confined handle before reporting the native job ID.
    await Promise.race([scope.started.promise,new Promise(resolve=>{const t=setTimeout(resolve,3000);t.unref();})]);
   }
   if(!scope.confined||!scope.handle)return fail('没有实际通过原生命令隔离，未取得安全结果。');
   return result;
  }catch(error){if(error?.code==='SANDBOX_UNAVAILABLE'){lastLaunch='unavailable';return fail(unavailable);}throw error;}finally{if(!scope.handle){scope.controller.abort(new Error('未取得已验证隔离进程'));scope.finish();}}
  }finally{if(reserved){pending--;busy.delete(scratchId);}}
 },{prepend:true});
 ctx.effect(()=>()=>{for(const scope of live)scope.controller.abort(new Error('命令隔离已停止'));},'zy-command-isolation-shutdown');
 return Object.freeze({scratchFor:agent=>verifiedAgent(agent)===true?scratchPath(agent):null,withArtifact,stageInput,scratchGuard,
  status:()=>({status:platformState==='unavailable'||!bindings?'unavailable':lastLaunch,scope:'isolated-scratch',
    platform:process.platform,nativeBinding:bindings!==null,verifiedAt})});
}
