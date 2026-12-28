// Canonical module ownership, combined with the current listBundles authority.
// The installation map anchors core bundle declarations; ADDENDUM4 permits
// optional plugins from that same installation or a verified profile update.
// No client/entry metadata can grant ownership or bypass the core boundary.
import {readFileSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const inside=(root,file)=>{const path=relative(root,file);return path===''||path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);};
const unknown=()=>({kind:'unknown',owner:null,source:'unverified',proof:null});
function createMemo(){
 const realpaths=new Map(),manifests=new Map(),nearest=new Map();
 const realpath=p=>{
  let hit=realpaths.get(p);
  if(hit===undefined){
   try{hit={ok:true,value:realpathSync(p)};}
   catch(error){hit={ok:false,error};}
   realpaths.set(p,hit);
  }
  if(!hit.ok)throw hit.error;
  return hit.value;
 };
 const readManifest=dir=>{
  let hit=manifests.get(dir);
  if(hit===undefined){
   try{
    const manifest=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
    hit={ok:true,manifest};
   }catch(error){hit={ok:false,error};}
   manifests.set(dir,hit);
  }
  if(!hit.ok)throw hit.error;
  return hit.manifest;
 };
 const nearestPackage=file=>{
  const start=dirname(file),cached=nearest.get(start);
  if(cached!==undefined){if(!cached.ok)throw cached.error;return cached.value;}
  const trail=[];
  for(let dir=start;;dir=dirname(dir)){
   // `file` was canonicalized via realpathSync, so every ancestor dir is symlink-free.
   if(!realpaths.has(dir))realpaths.set(dir,{ok:true,value:dir});
   const hit=nearest.get(dir);
   if(hit!==undefined){
    for(const d of trail)nearest.set(d,hit);
    if(!hit.ok)throw hit.error;
    return hit.value;
   }
   trail.push(dir);
   try{
    const manifest=readManifest(dir);
    if(typeof manifest.name!=='string'||!manifest.name)throw Error('Unnamed package');
    const result={ok:true,value:{dir,name:manifest.name}};
    for(const d of trail)nearest.set(d,result);
    return result.value;
   }catch(error){
    if(error.code!=='ENOENT'){
     const fail={ok:false,error};
     for(const d of trail)nearest.set(d,fail);
     throw error;
    }
   }
   if(dirname(dir)===dir){
    const fail={ok:false,error:Error('No owning package')};
    for(const d of trail)nearest.set(d,fail);
    throw fail.error;
   }
  }
 };
 return {realpath,readManifest,nearestPackage};
}
function boundary(ctx,memo){
 const entries=ctx.get('pluginPackages')?.resolution?.entries;
 if(!Array.isArray(entries))throw Error('No runtime source boundary');
 const selected=entries.filter(x=>x.scope==='installation');
 if(!selected.length)throw Error('No installation packages');
 const names=new Set(),roots=new Set(),packages=new Map();
 for(const row of selected){
  if(typeof row.name!=='string'||!row.name||typeof row.packageDir!=='string')throw Error('Incomplete installation package');
  const root=memo.realpath(row.packageDir),manifest=memo.readManifest(root);
  if(manifest.name!==row.name)throw Error('Installation ownership mismatch');
  if(packages.has(row.name)&&packages.get(row.name)!==root)throw Error('Ambiguous installation package');
  names.add(row.name);roots.add(root);packages.set(row.name,root);
 }
 const anchor=memo.realpath(ctx.get('profileContext')?.installAnchor),anchorDir=dirname(anchor);
 const manifest=anchor===join(anchorDir,'package.json')?memo.readManifest(anchorDir):JSON.parse(readFileSync(anchor,'utf8'));
 if(!names.has(manifest.name)||!roots.has(anchorDir))throw Error('Installation anchor is not protected');
 return {names,roots:[...roots],packages};
}
function resolveFile(loader,name,base,memo){
 const internal=loader?.internal;
 if(!internal||typeof internal.resolveSync!=='function')throw Error('No active Node resolver');
 const result=internal.version==='v2'?internal.resolveSync(base,{specifier:name,attributes:{}}):internal.resolveSync(name,base,{});
 return memo.realpath(fileURLToPath(result.url));
}
function sourceOf(ctx,entry,protectedSource,memo){
 try{
  const name=entry.options?.name,base=entry.parent?.tree?.ctx?.baseUrl;
  if(typeof name!=='string'||typeof base!=='string')return unknown();
  const file=resolveFile(ctx.get('loader'),name,base,memo),actual=memo.nearestPackage(file);
  const core=()=>({kind:'protected',owner:actual.name,source:'host-installation',proof:[actual.name,actual.dir,file]});
  if(protectedSource.names.has(actual.name)||protectedSource.roots.some(root=>inside(root,file)||inside(root,actual.dir)))return core();
  // packageOf accepts bare requests only. Missing ownership (including direct
  // paths, file: and #imports) never becomes evidence of an external plugin.
  const pkg=ctx.get('pluginPackages').packageOf(name,base);
  if(!pkg||typeof pkg.name!=='string'||!pkg.name)return unknown();
  const root=memo.realpath(pkg.dir),manifestPath=memo.realpath(pkg.manifestPath);
  if(protectedSource.names.has(pkg.name)||protectedSource.roots.some(dir=>inside(dir,root)))return core();
  if(root!==actual.dir||pkg.name!==actual.name||manifestPath!==join(root,'package.json')||!inside(root,file))return unknown();
  return {kind:'plugin',owner:actual.name,source:'external-package',proof:[actual.name,root,file]};
 }catch{return unknown();}
}
// A managed MCP server row is a core module instance whose advanced options
// (how its tools load, timeouts, reconnecting) are the person's to set; the
// connectors plugin writes the rest of it. Only this module of the
// installation's own manager qualifies, as a top-level row; plugin-config.js
// limits a write to those options.
const MCP_SERVER_MODULE='@deepseek-ai/dsh-mcp-manager/server',MCP_MANAGER='@deepseek-ai/dsh-mcp-manager';
const mcpServerRow=(entry,source)=>entry.options.id.startsWith('mcp-server-')&&entry.options.name===MCP_SERVER_MODULE&&source.kind==='protected'&&source.owner===MCP_MANAGER&&entry.id===`include:${entry.options.id}`&&entry.parent?.tree?.ctx?.fiber?.entry?.id==='include';
// rc.4 declares native CUA packages as optional dependencies and explicitly
// disables their rows outside their supported OS. On Linux they legitimately
// have no Loader entry or canonical module file. The exception below is only
// for these specific protected installation declarations; their absent module
// names remain in the protected core set. Unknown/changed rows fail closed.
const PLATFORM_CORE_ROWS=new Map([
 ['@deepseek-ai/dsh-cua-mcp:cua-mcp-provider',{module:'@deepseek-ai/dsh-cua-macos',platform:'darwin',patch:'cordis.patch.yml'}],
 ['@deepseek-ai/dsh-web-app:cua-macos',{module:'@deepseek-ai/dsh-cua-macos',platform:'darwin',patch:'cua.patch.yml'}],
 ['@deepseek-ai/dsh-cua-mcp:cua-mcp-provider-windows',{module:'@deepseek-ai/dsh-cua-windows',platform:'win32',patch:'cordis.patch.yml'}],
 ['@deepseek-ai/dsh-web-app:cua-windows',{module:'@deepseek-ai/dsh-cua-windows',platform:'win32',patch:'cua.patch.yml'}],
]);
function absentPlatformCore(b,row,entries,protectedSource,memo){
 try{
  const known=PLATFORM_CORE_ROWS.get(b.name+':'+row.rowId);
  if(!known||row.moduleName!==known.module||process.platform===known.platform||
     row.entryId!=null||entries.some(entry=>entry.options?.id===row.rowId))return false;
  const root=protectedSource.packages.get(b.name),manifest=memo.readManifest(root);
  if(manifest.name!==b.name||!Object.hasOwn(manifest.optionalDependencies??{},known.module)||
     typeof manifest.optionalDependencies[known.module]!=='string')return false;
  // Verify this is the installed pinned package-lock, not a profile lock or
  // arbitrary file. Only a real optional dependency excluded by authoritative
  // package OS metadata may be omitted. A Linux-compatible Windows package,
  // for example, is not skippable merely because the row is disabled.
  const installRoot=dirname(dirname(dirname(root)));
  if(root!==join(installRoot,'node_modules',b.name)||
     protectedSource.packages.get('@deepseek-ai/dsh')!==join(installRoot,'node_modules','@deepseek-ai/dsh'))return false;
  const lockPath=join(installRoot,'package-lock.json');
  if(memo.realpath(lockPath)!==lockPath)return false;
  const lock=JSON.parse(readFileSync(lockPath,'utf8')),packageRows=lock.packages;
  const ownerLock=packageRows?.['node_modules/'+b.name],moduleLock=packageRows?.['node_modules/'+known.module];
  const exact=manifest.optionalDependencies[known.module];
  if(ownerLock?.version!==manifest.version||ownerLock?.optionalDependencies?.[known.module]!==exact||
     moduleLock?.optional!==true||moduleLock?.version!==exact||!Array.isArray(moduleLock.os)||
     moduleLock.os.length!==1||moduleLock.os[0]!==known.platform||moduleLock.os.includes(process.platform))return false;
  const listed=manifest.dsh?.bundle?.patch;
  if(!(Array.isArray(listed)?listed:[listed]).includes('./'+known.patch))return false;
  const file=memo.realpath(join(root,known.patch));if(!inside(root,file))return false;
  const lines=readFileSync(file,'utf8').split(/\r?\n/),starts=[];
  for(let i=0;i<lines.length;i++){
   const m=/^( +)- id: ([A-Za-z0-9_-]+) *$/.exec(lines[i]);
   if(m?.[2]===row.rowId)starts.push({i,indent:m[1].length});
  }
  if(starts.length!==1)return false;
  const {i,indent}=starts[0],keys=new Map();
  for(let j=i+1;j<lines.length;j++){
   const line=lines[j];
   if(!line.trim()||line.trimStart().startsWith('#'))continue;
   const width=/^ */.exec(line)[0].length;
   if(width<=indent)break;
   if(width!==indent+2)continue;
   const key=/^ *([a-zA-Z_-]+): *(.*?) *$/.exec(line);
   if(!key||keys.has(key[1]))return false;
   keys.set(key[1],key[2]);
  }
  return keys.get('name')==="'"+known.module+"'"&&keys.get('disabled')==="!!js process.platform !== '"+known.platform+"'";
 }catch{return false;}
}
const bundleKind=b=>b?.official===true&&b.optional===true?'optional':b?.installed===true&&typeof b.source==='string'&&b.source.trim().length>0?'installed':'core';
// listBundles is the authority for entitlement; canonical resolution remains an
// additional conservative source check. Metadata supplied by an entry/client
// never grants a bundle or changes this relationship.
export function bundleEntrySources(ctx,entries,bundles){
 const empty=entry=>({kind:'overlay',owner:'overlay',package:null,bundle:null,source:'unverified',allowed:false,proof:null});
 if(!Array.isArray(bundles))return entries.map(empty);
 const memo=createMemo();
 let protectedSource;
 try{protectedSource=boundary(ctx,memo);}catch{return entries.map(empty);}
 const sources=entries.map(entry=>sourceOf(ctx,entry,protectedSource,memo));
 const declarations=new Map(),coreNames=new Set(),coreRoots=new Set(),coreFiles=new Set();
 let complete=true;
 for(const b of bundles){
  if(typeof b?.name!=='string'||!Array.isArray(b.rows)){complete=false;continue;}
  for(const row of b.rows){
   if(typeof row?.rowId!=='string'||typeof row.moduleName!=='string'){complete=false;continue;}
   const list=declarations.get(row.rowId)??[];list.push({bundle:b,row});declarations.set(row.rowId,list);
  }
  // A core module remains protected when an optional bundle declares another
  // instance. Resolve trusted installation declarations even if the original
  // core instance is disabled, renamed by an overlay, or currently unloaded.
  if(bundleKind(b)!=='core'||!protectedSource.packages.has(b.name))continue;
  if(b.error!=null){complete=false;continue;}
  const base=pathToFileURL(join(protectedSource.packages.get(b.name),'package.json')).href;
  for(const row of b.rows){
   const origin=sourceOf(ctx,{options:{name:row.moduleName},parent:{tree:{ctx:{baseUrl:base}}}},protectedSource,memo);
   if(origin.kind==='unknown'){
    if(absentPlatformCore(b,row,entries,protectedSource,memo)){coreNames.add(row.moduleName);continue;}
    complete=false;continue;
   }
   coreNames.add(origin.owner);coreRoots.add(origin.proof[1]);coreFiles.add(origin.proof[2]);
  }
 }
 const isCore=source=>source.proof&&(coreNames.has(source.owner)||coreRoots.has(source.proof[1])||coreFiles.has(source.proof[2]));
 const owned=(entry,source)=>{
  try{
   if(!source.proof)return false;
   const pkg=ctx.get('pluginPackages').packageOf(entry.options.name,entry.parent.tree.ctx.baseUrl);
   return pkg?.name===source.owner&&memo.realpath(pkg.dir)===source.proof[1]&&memo.realpath(pkg.manifestPath)===join(source.proof[1],'package.json')&&inside(source.proof[1],source.proof[2]);
  }catch{return false;}
 };
 // Cordis shares runtimes by callback. This recognizes simple re-exports of
 // observed core/unknown callbacks, not arbitrary third-party wrapper code.
 const coreCallbacks=new Set(entries.flatMap((entry,i)=>(isCore(sources[i])||sources[i].kind==='unknown')&&entry.fiber?.runtime?.callback?[entry.fiber.runtime.callback]:[]));
 return entries.map((entry,index)=>{
  const source=sources[index],declared=declarations.get(entry.options.id)??[];
  // Disabled catalog bundles do not contribute a composition layer. They may
  // describe the same potential row as the one enabled bundle that owns it.
  const active=declared.filter(x=>x.bundle.enabled===true),matches=active.length?active:declared;
  const result={...empty(entry),package:source.owner};
  if(mcpServerRow(entry,source))return {...result,kind:'mcp-server',owner:'core',bundle:matches.length===1?matches[0].bundle.name:null,source:'mcp-server-row',allowed:true,proof:[source.proof,'mcp-server',entry.options.id,entry.id]};
  if(matches.length!==1)return {...result,owner:matches.some(x=>bundleKind(x.bundle)==='core')?'core':'overlay',kind:matches.some(x=>bundleKind(x.bundle)==='core')?'core':'overlay'};
  const {bundle,row}=matches[0],owner=bundleKind(bundle);
  const base={...result,owner,kind:owner==='core'?'core':'plugin',bundle:bundle.name,label:bundle.meta?.title};
  // The same bare module in a separately inserted overlay is not a declared
  // plugin instance. Do not strip prefixes or authorize by package membership.
  if(entry.parent?.tree?.ctx?.fiber?.entry?.id!=='include'||entry.id!==`include:${entry.options.id}`||row.entryId!==entry.id||row.rowId!==entry.options.id||row.moduleName!==entry.options.name)return {...result};
  if(owner==='core'||bundle.enabled!==true||bundle.error!=null)return base;
  // Eligible optional packages may resolve from a profile update. Location
  // alone grants nothing and must not revoke otherwise proved entitlement.
  // The canonical core declaration set, not all installation packages, is the
  // additional protected boundary under ADDENDUM4.
  const proven=complete&&coreNames.size>0&&owned(entry,source);
  if(!proven||isCore(source)||coreCallbacks.has(entry.fiber?.runtime?.callback))return base;
  return {...base,kind:'plugin',source:owner==='optional'?'official-optional-bundle':'installed-bundle',allowed:true,
   proof:[source.proof,owner,bundle.name,bundle.official,bundle.optional,bundle.installed,bundle.source??null,row.rowId,row.entryId,row.moduleName]};
 });
}
