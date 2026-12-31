// Private durable Spaces. Reuses the existing owner-scoped zy-life transaction
// store. The only executable operations are explicit, typed native mutations:
// space contents are data, not tools, credentials, HTML or script programs.
import { createHash, randomUUID } from 'node:crypto';
import { ZyLifeError } from './errors.js';

const MAX_SPACES = 64, MAX_BYTES = 48 * 1024, MAX_OPS = 4096, MAX_GRANTS = 128, MAX_HISTORY = 8, MAX_HISTORY_BYTES = 3 * 1024 * 1024;
const ACTIONS = new Set(['create','update','toggle','archive','restore','reorder','configure','restore-version']);
const TYPES = new Set(['text','checklist','table','metric','chart']);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const SPACE_ID = /^space-[a-f0-9]{32}$/;
const SCHEDULE_ID = /^schedule-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,120}$/;
const HASH = /^[a-f0-9]{64}$/;
const dangerous = new Set(['__proto__','constructor','prototype']);
const owns = (o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const clone = x=>structuredClone(x);
const bytes = x=>Buffer.byteLength(JSON.stringify(x),'utf8');
const stable = x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'
  ?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const digest = x=>createHash('sha256').update(JSON.stringify(stable(x))).digest('hex');
const issue = (code,status,message,details)=>{throw new ZyLifeError('zy/space-'+code,status,message,details);};
const bad = (message)=>issue('invalid',400,message);
const forbid = (message)=>issue('forbidden',403,message);
const stale = revision=>issue('stale',409,'空间已经更新，请读取新版本后再编辑。',{revision});
const iso = now=>new Date(now()).toISOString();
function object(x,keys,required=[]){
  if(!x||typeof x!=='object'||Array.isArray(x)||Object.getPrototypeOf(x)!==Object.prototype&&Object.getPrototypeOf(x)!==null)bad('请求必须为结构化对象。');
  if(Object.keys(x).some(k=>dangerous.has(k)||!keys.includes(k))||required.some(k=>!owns(x,k)))bad('字段不属于空间数据契约。');
  return x;
}
function text(x,max,{required=false}={}){
  if(typeof x!=='string'||x.length>max||/\u0000/.test(x)||(required&&!x.trim()))bad('空间文本字段无效或超长。');
  return x;
}
function id(x,re=ID){if(typeof x!=='string'||!re.test(x)||dangerous.has(x))bad('空间标识无效。');return x;}
function integer(x,min,max){if(!Number.isSafeInteger(x)||x<min||x>max)bad('空间数值无效。');return x;}
function boolean(x){if(typeof x!=='boolean')bad('空间开关必须是布尔值。');return x;}
function number(x){if(typeof x!=='number'||!Number.isFinite(x)||Math.abs(x)>1e15)bad('空间数值无效。');return x;}
function boundedArray(x,max,map){if(!Array.isArray(x)||x.length>max)bad('空间数据列表无效或超长。');return x.map(map);}
function unique(rows){
  if(new Set(rows.map(r=>r.id)).size!==rows.length)bad('空间数据标识不能重复。');
  return rows;
}
export const spaceLimits=Object.freeze({maxSpaces:MAX_SPACES,maxBytesPerSpace:MAX_BYTES,maxBlocks:24,maxItems:80,maxRows:80,maxColumns:12,maxPoints:120,maxHistory:MAX_HISTORY});
export function validateSpaceBlocks(raw){
  const result=unique(boundedArray(raw,spaceLimits.maxBlocks,b=>{
    if(!b||!TYPES.has(b.type))bad('不支持该空间组件。使用文本、清单、表格、指标或图表，不可执行任意HTML/JS。');
    const fields={text:['text'],checklist:['items'],table:['columns','rows'],metric:['value','unit'],chart:['points']}[b.type];
    const required=['id','type','title',...fields.filter(k=>k!=='unit')];
    const missing=required.filter(k=>!owns(b,k));
    if(missing.length)bad('空间组件 '+b.type+' 缺少必填字段 '+missing.join('、')+'。空清单用 items:[]，空表格用真实 columns 和 rows:[]，空图表用 points:[]。请修正参数后再拟议。');
    object(b,['id','type','title',...fields],required);
    const out={id:id(b.id),type:b.type,title:text(b.title,140)};
    if(b.type==='text')out.text=text(b.text,8000);
    if(b.type==='checklist')out.items=unique(boundedArray(b.items,spaceLimits.maxItems,r=>{
      object(r,['id','text','checked'],['id','text','checked']);
      return {id:id(r.id),text:text(r.text,300,{required:true}),checked:boolean(r.checked)};
    }));
    if(b.type==='table'){
      out.columns=unique(boundedArray(b.columns,spaceLimits.maxColumns,c=>{
        object(c,['id','label'],['id','label']);return {id:id(c.id),label:text(c.label,80,{required:true})};
      }));
      if(!out.columns.length)bad('表格至少需要一列。');
      const keys=out.columns.map(c=>c.id);
      out.rows=unique(boundedArray(b.rows,spaceLimits.maxRows,r=>{
        object(r,['id','values'],['id','values']);object(r.values,keys);
        return {id:id(r.id),values:Object.fromEntries(keys.map(k=>[k,owns(r.values,k)?text(r.values[k],500):'']))};
      }));
    }
    if(b.type==='metric'){out.value=number(b.value);out.unit=owns(b,'unit')?text(b.unit,30):'';}
    if(b.type==='chart')out.points=boundedArray(b.points,spaceLimits.maxPoints,p=>{
      object(p,['label','value'],['label','value']);return {label:text(p.label,80,{required:true}),value:number(p.value)};
    });
    return out;
  }));
  if(bytes(result)>MAX_BYTES)bad('空间组件数据超过大小限制。');
  return result;
}
const defaultPermissions=()=>({chatEdit:true,workEdit:false,refreshEnabled:false});
const defaultRefresh=()=>({mode:'off',status:'disabled',scheduleId:null,chatSessionId:null,promptHash:null,lastRunAt:null,lastResult:null});
const viewShape=space=>[space.title,space.description,space.blocks.map(b=>[
  b.id,b.type,b.title,b.type==='table'?b.columns:b.type==='metric'?b.unit:null
])];
const dataShape=space=>space.blocks.map(b=>[
  b.id,b.type,b.type==='text'?b.text:b.type==='checklist'?b.items:b.type==='table'?b.rows:b.type==='metric'?b.value:b.points
]);
function state(doc){
  if(doc.spaces===undefined)doc.spaces=[];
  if(doc.spaceOperations===undefined)doc.spaceOperations={};
  if(doc.spaceWorkGrants===undefined)doc.spaceWorkGrants=[];
  if(doc.spaceVersions===undefined)doc.spaceVersions={};
  if(doc.richSpaceApps===undefined)doc.richSpaceApps={};
  if(!doc.richSpaceApps||typeof doc.richSpaceApps!=='object'||Array.isArray(doc.richSpaceApps))issue('corrupt',500,'空间应用数据不可读。');
  if(doc.spaceScopeId===undefined)doc.spaceScopeId=null;
  if(doc.spaceScopeId!==null&&(typeof doc.spaceScopeId!=='string'||!/^[a-f0-9-]{36}$/i.test(doc.spaceScopeId)))issue('corrupt',500,'空间宿主范围不可读。');
  if(!Array.isArray(doc.spaces)||!doc.spaceOperations||typeof doc.spaceOperations!=='object'||Array.isArray(doc.spaceOperations)||!Array.isArray(doc.spaceWorkGrants)||!doc.spaceVersions||typeof doc.spaceVersions!=='object'||Array.isArray(doc.spaceVersions))issue('corrupt',500,'空间存储不可读，未覆盖旧数据。');
  if(!Number.isSafeInteger(doc.spaceRevision)||doc.spaceRevision<0)doc.spaceRevision=0;
  return doc;
}
function find(doc,spaceId){const row=doc.spaces.find(s=>s.id===id(spaceId,SPACE_ID));if(!row)issue('not-found',404,'空间不存在。');return row;}
const linkCollection={feed:'feedItems',idea:'ideas',goal:'goals'};
function validateLinks(raw){
  const out=boundedArray(raw,20,l=>{
    object(l,['kind','id'],['kind','id']);
    if(!Object.hasOwn(linkCollection,l.kind))bad('空间只能引用当前主人的动态、点子或目标。');
    return {kind:l.kind,id:id(l.id)};
  });
  if(new Set(out.map(l=>l.kind+':'+l.id)).size!==out.length)bad('空间引用不能重复。');
  return out;
}
function verifyLinks(links,doc){
  for(const l of links)if(!doc[linkCollection[l.kind]]?.some(x=>x.id===l.id))issue('link-not-found',404,'引用的原生条目不存在。');
}
function projectLinks(links,doc){
  return (links??[]).map(l=>{
    const row=doc[linkCollection[l.kind]]?.find(x=>x.id===l.id);
    const status=l.kind==='goal'?row?.phase:l.kind==='feed'?row?.verification:row?.status;
    const updatedAt=row?.updatedAt??row?.createdAt??null;
    return {...l,resolved:Boolean(row),title:typeof row?.title==='string'?row.title.slice(0,140):null,
      status:typeof status==='string'?status.slice(0,60):null,updatedAt:typeof updatedAt==='string'||Number.isFinite(updatedAt)?updatedAt:null};
  });
}
function snapshot(s){return clone({revision:s.revision,viewVersion:s.viewVersion,dataRevision:s.dataRevision,
  updatedAt:s.updatedAt,title:s.title,description:s.description,blocks:s.blocks,links:s.links??[]});}
function keepVersion(doc,s){
  const history=doc.spaceVersions[s.id]??[];
  if(!Array.isArray(history))issue('corrupt',500,'空间历史不可读，未覆盖旧数据。');
  if(!history.some(v=>v.revision===s.revision))history.push(snapshot(s));
  doc.spaceVersions[s.id]=history.slice(-MAX_HISTORY);
  // Keep the globally bounded private undo history in the existing state
  // document; evict the oldest snapshot first, never current space data.
  let total=0;
  const all=[];
  for(const [id,rows] of Object.entries(doc.spaceVersions)){
    if(!Array.isArray(rows))issue('corrupt',500,'空间历史不可读。');
    for(const row of rows){const size=bytes(row);total+=size;all.push({id,row,size});}
  }
  all.sort((a,b)=>String(a.row.updatedAt).localeCompare(String(b.row.updatedAt))||a.row.revision-b.row.revision);
  for(const entry of all){
    if(total<=MAX_HISTORY_BYTES)break;
    doc.spaceVersions[entry.id]=doc.spaceVersions[entry.id].filter(x=>x.revision!==entry.row.revision);
    total-=entry.size;
  }
}
function publicSpace(s,doc,now=Date.now){
  // The native prompt hash, internal grant identity, and request journal are not
  // exposed to components or model text; only a user's exact scoped surface.
  const {creationFingerprint,creationRequestKey,refresh,...p}=s;
  const {promptHash,chatSessionId,lastOccurrenceRef,lastAttemptRef,...refreshView}=refresh??defaultRefresh();
  const activeWorkGrants=doc.spaceWorkGrants.filter(g=>g.spaceId===s.id&&!g.consumed&&!g.revoked&&g.expiresAt>now()&&g.baseRevision===s.revision).length;
  const app=doc.richSpaceApps[s.id];
  const summary=app?{appRevision:app.appRevision,schemaRevision:app.schemaRevision,dataRevision:app.dataRevision,sourceHash:app.sourceHash,
    permissions:app.permissions,status:app.status,runtimeStatus:app.runtimeStatus??null}:null;
  return clone({...p,links:projectLinks(p.links,doc),refresh:refreshView,activeWorkGrants,app:summary});
}
export function validateSpaceRequest(input){
  object(input,['action','requestId','spaceId','expectedRevision','title','description','blocks','pinned','order','permissions','blockId','itemId','checked','refresh','links','versionRevision'],['action','requestId']);
  if(!ACTIONS.has(input.action))bad('不支持该空间操作。');
  const allowed={
    create:['title','description','blocks','links','pinned','order'],
    update:['spaceId','expectedRevision','title','description','blocks','links'],
    toggle:['spaceId','expectedRevision','blockId','itemId','checked'],
    archive:['spaceId','expectedRevision'],restore:['spaceId','expectedRevision'],
    reorder:['spaceId','expectedRevision','pinned','order'],
    configure:['spaceId','expectedRevision','permissions','refresh'],
    'restore-version':['spaceId','expectedRevision','versionRevision'],
  }[input.action];
  if(Object.keys(input).some(k=>!['action','requestId',...allowed].includes(k)))bad('操作字段与空间动作不匹配。');
  id(input.requestId,REQUEST_ID);
  const out={action:input.action,requestId:input.requestId};
  if(input.action!=='create'){out.spaceId=id(input.spaceId,SPACE_ID);out.expectedRevision=integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);}
  if(input.action==='create'||owns(input,'title'))out.title=text(input.title,140,{required:true}).trim();
  if(owns(input,'description'))out.description=text(input.description,2000);
  if(owns(input,'blocks'))out.blocks=validateSpaceBlocks(input.blocks);
  if(owns(input,'links'))out.links=validateLinks(input.links);
  if(input.action==='restore-version')out.versionRevision=integer(input.versionRevision,1,Number.MAX_SAFE_INTEGER);
  if(owns(input,'pinned'))out.pinned=boolean(input.pinned);
  if(owns(input,'order'))out.order=integer(input.order,0,100000);
  if(input.action==='toggle'){out.blockId=id(input.blockId);out.itemId=id(input.itemId);out.checked=boolean(input.checked);}
  if(owns(input,'permissions')){
    object(input.permissions,['chatEdit','workEdit','refreshEnabled']);
    out.permissions=Object.fromEntries(Object.entries(input.permissions).map(([k,v])=>[k,boolean(v)]));
  }
  if(owns(input,'refresh')){
    object(input.refresh,['mode','scheduleId'],['mode']);
    if(!['off','scheduled'].includes(input.refresh.mode))bad('请选择已存在的原生日程或关闭刷新。');
    if(input.refresh.mode==='off'&&owns(input.refresh,'scheduleId')&&input.refresh.scheduleId!==null)bad('关闭刷新不能绑定日程。');
    out.refresh=input.refresh.mode==='scheduled'?{mode:'scheduled',scheduleId:id(input.refresh.scheduleId,SCHEDULE_ID)}:{mode:'off'};
  }
  if(input.action==='update'&&!['title','description','blocks','links'].some(k=>owns(out,k)))bad('没有要更新的内容。');
  if(input.action==='reorder'&&!['pinned','order'].some(k=>owns(out,k)))bad('没有要更新的排序。');
  if(input.action==='configure'&&!['permissions','refresh'].some(k=>owns(out,k)))bad('没有要更新的权限或日程。');
  return out;
}
function authorization(scope){
  if(!scope||!['owner','chat','work','refresh'].includes(scope.actor))forbid('缺少真实主人操作范围。');
  if(scope.actor!=='owner'&&typeof scope.valid!=='function')forbid('缺少真实原生授权。');
  if(scope.valid&&!scope.valid())forbid('当前授权已失效。');
}
function actorKey(s){
  if(s.actor==='work')return 'work:'+s.grantId;
  if(s.actor==='refresh')return 'refresh:'+s.scheduleId+':'+s.occurrenceRef;
  return s.actor;
}
function checkScope(input,s,doc,scope,now){
  authorization(scope);
  const a=scope.actor;
  if(a==='owner')return;
  if(a==='chat'){
    if(!['create','update','toggle','archive','restore','reorder'].includes(input.action))forbid('空间权限与自动刷新只能由主人在界面明确配置。');
    if(s&&!s.permissions.chatEdit)forbid('主人已关闭知遥对该空间的编辑权限。');
    return;
  }
  if(!s||s.status!=='active'||s.id!==scope.spaceId||input.expectedRevision!==scope.expectedRevision)forbid('空间操作超出了当前原生任务授权。');
  if(!['update','toggle'].includes(input.action)||owns(input,'title')||owns(input,'description')||owns(input,'links'))forbid('任务只能更新明确授权空间的组件数据。');
  if(a==='work'){
    if(!s.permissions.workEdit)forbid('主人已关闭空间工作任务写入。');
    const g=doc.spaceWorkGrants.find(g=>g.grantId===scope.grantId);
    if(!g||g.revoked||g.consumed||g.expiresAt<=now()||g.spaceId!==s.id||g.baseRevision!==s.revision||
      (g.purpose??'data')!==(scope.requiredGrantPurpose??'data')||
      (g.purpose==='app-publish'&&(!doc.richSpaceApps[s.id]?.permissions.workPublish||doc.richSpaceApps[s.id].appRevision!==g.baseAppRevision))||
      ['taskId','workSessionId','chatSessionId','promptRequestId'].some(k=>g[k]!==scope[k]))forbid('工作任务的空间授权已失效或范围不符。');
    return g;
  }
  const r=s.refresh;
  if(!s.permissions.refreshEnabled||r?.mode!=='scheduled'||r.scheduleId!==scope.scheduleId||
      r.promptHash!==scope.promptHash||r.chatSessionId!==scope.chatSessionId||typeof scope.occurrenceRef!=='string'||!HASH.test(scope.occurrenceRef)||
      doc.schedule?.emergencyStopped===true)forbid('自动刷新授权已关闭或原生日程不匹配。');
  if(typeof scope.occurrenceAt!=='string'||!Number.isFinite(Date.parse(scope.occurrenceAt)))forbid('缺少实际日程发生时间。');
  if(r.lastOccurrenceRef===scope.occurrenceRef||
      r.lastOccurrenceAt&&Date.parse(scope.occurrenceAt)<=Date.parse(r.lastOccurrenceAt))
    issue('occurrence-used',409,'该原生日程发生已完成或早于最新结果，不重复更新。');
}
function expireGrants(doc,space,reason,except){
  for(const g of doc.spaceWorkGrants)if(g.spaceId===space.id&&!g.consumed&&!g.revoked&&g.grantId!==except){
    g.revoked=true;g.revocationReason=reason;
  }
}
function remember(doc,key,fingerprint,space,extra={}){
  doc.spaceOperations[key]={fingerprint,spaceId:space.id,revision:space.revision,...extra};
  const keys=Object.keys(doc.spaceOperations);
  for(let i=0;i<keys.length-MAX_OPS;i++)delete doc.spaceOperations[keys[i]];
}
function lookupReplay(doc,key,fingerprint,scope,now){
  const old=doc.spaceOperations[key];
  if(!old)return null;
  if(old.fingerprint!==fingerprint)issue('request-conflict',409,'同一请求编号已用于另一项操作。');
  const s=find(doc,old.spaceId);
  // Retries still require the live scope. Never return newly private data to
  // a revoked Work or schedule even if a request fingerprint once matched.
  if(scope.actor==='work'){
    const g=doc.spaceWorkGrants.find(g=>g.grantId===scope.grantId);
    if(!g||g.revoked||g.expiresAt<=now()||g.spaceId!==s.id||s.status!=='active'||
      !s.permissions.workEdit||!s.permissions.chatEdit||
      ['taskId','workSessionId','chatSessionId','promptRequestId'].some(k=>g[k]!==scope[k]))forbid('工作任务授权已失效。');
  }
  if(scope.actor==='refresh'&&(!s.permissions.refreshEnabled||s.status!=='active'||s.refresh.mode!=='scheduled'||
    s.refresh.scheduleId!==scope.scheduleId||s.refresh.promptHash!==scope.promptHash||
    s.refresh.chatSessionId!==scope.chatSessionId||doc.schedule?.emergencyStopped===true))forbid('刷新授权已失效。');
  if(scope.actor==='chat'&&!s.permissions.chatEdit)forbid('空间编辑权限已关闭。');
  return {space:publicSpace(s,doc,now),deduplicated:true,operationRevision:old.revision,...(old.grantId?{grantId:old.grantId}:{})};
}

/** Owner-scoped authoritative read/write; no second database or scheduler.
 * validateSchedule is a trusted native-admission callback, never user input.
 * A worker/refresh scope is constructed only in-process by the native tool.
 */
export function createSpaceService({store,now=Date.now,validateSchedule}={}){
  if(!store?.owner||typeof store.read!=='function'||typeof store.mutate!=='function')throw Error('space-store-required');
  const owner=store.owner;
  async function checkOwner(){
    const raw=await store.load();
    if(raw&&raw.owner!==owner)forbid('空间范围不可确认。');
  }
  async function read(){await checkOwner();return state(await store.read());}
  async function list(){
    const doc=await read();
    const sort=(a,b)=>Number(b.pinned)-Number(a.pinned)||a.order-b.order||a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id);
    return {spaces:doc.spaces.slice().sort(sort).map(s=>publicSpace(s,doc,now)),revision:doc.spaceRevision,scopeId:doc.spaceScopeId,limits:spaceLimits};
  }
  async function get(spaceId){const doc=await read();return publicSpace(find(doc,spaceId),doc,now);}
  async function versions(spaceId){
    const doc=await read();find(doc,spaceId);
    const rows=doc.spaceVersions[spaceId]??[];
    if(!Array.isArray(rows))issue('corrupt',500,'空间历史不可读。');
    return {versions:rows.slice().reverse().map(({revision,viewVersion,dataRevision,updatedAt,title})=>({revision,viewVersion,dataRevision,updatedAt,title})),limit:MAX_HISTORY};
  }
  async function execute(raw,scope){
    authorization(scope);
    const input=validateSpaceRequest(raw);
    await checkOwner();
    let schedule=null;
    // Resolve actual native schedule before entering serialized storage. No user
    // string is a grant. Native scope is reverified at every occurrence.
    if(input.refresh?.mode==='scheduled'){
      if(scope.actor!=='owner'||typeof validateSchedule!=='function')forbid('当前宿主无法确认原生日程授权。');
      schedule=await validateSchedule(input.refresh.scheduleId,input.spaceId);
      if(!schedule||schedule.scheduleId!==input.refresh.scheduleId||typeof schedule.chatSessionId!=='string'||
        !HASH.test(schedule.promptHash??'')||schedule.status!=='active')forbid('请选择当前主聊天中真实、已启用且明确针对本空间的日程。');
    }
    const key=digest(input.requestId),fingerprint=digest([actorKey(scope),input]);
    return store.mutate(doc0=>{
      const doc=state(doc0);authorization(scope);
      const replay=lookupReplay(doc,key,fingerprint,scope,now);
      if(replay)return replay;
      if(input.action==='create'){
        checkScope(input,null,doc,scope,now);
        // Deterministic owner/request-derived creation ID preserves idempotence
        // even after the bounded operation ledger has rotated.
        const legacyId='space-'+digest([owner,input.requestId]).slice(0,32);
        if(!doc.spaceScopeId)doc.spaceScopeId=randomUUID();
        const spaceId='space-'+digest([doc.spaceScopeId,owner,input.requestId]).slice(0,32);
        const older=doc.spaces.find(s=>s.id===spaceId||s.creationRequestKey===key||s.id===legacyId);
        if(older){
          if(older.creationFingerprint!==fingerprint)issue('request-conflict',409,'新建请求编号已使用。');
          return {space:publicSpace(older,doc,now),deduplicated:true,operationRevision:1};
        }
        if(doc.spaces.length>=MAX_SPACES)issue('capacity',409,'空间达到本机容量限制。归档不会删除数据。');
        const stamp=iso(now);
        const s={id:spaceId,title:input.title,description:input.description??'',revision:1,viewVersion:1,dataRevision:1,
          status:'active',pinned:input.pinned??false,order:input.order??doc.spaces.length,createdAt:stamp,updatedAt:stamp,
          permissions:defaultPermissions(),blocks:input.blocks??[],links:input.links??[],refresh:defaultRefresh(),creationFingerprint:fingerprint,creationRequestKey:key,
          lastUpdate:{actor:scope.actor,action:'create',at:stamp}};
        verifyLinks(s.links,doc);
        if(bytes(s)>MAX_BYTES)bad('空间数据超过大小限制。');
        doc.spaces.push(s);doc.spaceRevision++;remember(doc,key,fingerprint,s);
        return {space:publicSpace(s,doc,now),deduplicated:false,operationRevision:s.revision};
      }
      const s=find(doc,input.spaceId);
      if(s.revision!==input.expectedRevision)stale(s.revision);
      const grant=checkScope(input,s,doc,scope,now);
      if(s.status==='archived'&&!['restore','archive'].includes(input.action))issue('archived',409,'空间已归档，恢复后才能编辑。');
      const previous=snapshot(s),before=JSON.stringify(s),oldView=digest(viewShape(s)),oldData=digest(dataShape(s)),oldLinks=digest(s.links??[]);
      switch(input.action){
        case 'update':
          for(const k of ['title','description','blocks','links'])if(owns(input,k))s[k]=input[k];
          if(owns(input,'links'))verifyLinks(s.links,doc);
          break;
        case 'restore-version':{
          const v=doc.spaceVersions[s.id]?.find(v=>v.revision===input.versionRevision);
          if(!v)issue('version-not-found',404,'该历史版本已不在保留范围内。');
          // Do NOT restore old permissions, grant, nav, schedule or owner
          // identity. Restoration is a new monotonic revision of data/view.
          s.title=v.title;s.description=v.description;s.blocks=validateSpaceBlocks(v.blocks);
          s.links=validateLinks(v.links??[]);
          break;
        }
        case 'toggle':{
          const b=s.blocks.find(b=>b.id===input.blockId&&b.type==='checklist');
          const item=b?.items.find(i=>i.id===input.itemId);
          if(!item)issue('not-found',404,'所选清单或条目已不存在。');
          item.checked=input.checked;break;
        }
        case 'archive':s.status='archived';s.pinned=false;s.permissions.refreshEnabled=false;s.refresh=defaultRefresh();
          if(doc.richSpaceApps[s.id]){
            doc.richSpaceApps[s.id].permissions.interactiveWrite=false;
            doc.richSpaceApps[s.id].permissions.workPublish=false;
          }
          break;
        case 'restore':s.status='active';break;
        case 'reorder':
          for(const k of ['pinned','order'])if(owns(input,k))s[k]=input[k];
          break;
        case 'configure':{
          if(input.permissions)s.permissions={...s.permissions,...input.permissions};
          if(input.refresh?.mode==='scheduled'){
            if(doc.spaces.some(other=>other.id!==s.id&&other.refresh?.mode==='scheduled'&&other.refresh.scheduleId===schedule.scheduleId))
              issue('schedule-conflict',409,'该原生日程已绑定另一个空间。');
            if(s.refresh.mode!=='scheduled'||s.refresh.scheduleId!==schedule.scheduleId||
              s.refresh.promptHash!==schedule.promptHash||s.refresh.chatSessionId!==schedule.chatSessionId)
              s.refresh={mode:'scheduled',status:'configured',scheduleId:schedule.scheduleId,chatSessionId:schedule.chatSessionId,promptHash:schedule.promptHash,lastRunAt:null,lastResult:null,lastSuccessAt:null,lastAttemptAt:null,lastError:null,nextRunAt:schedule.nextRunAt??null};
          } else if(input.refresh?.mode==='off'){s.refresh=defaultRefresh();s.permissions.refreshEnabled=false;}
          if(!s.permissions.refreshEnabled&&s.refresh.mode==='scheduled')s.refresh={...s.refresh,status:'paused'};
          else if(s.permissions.refreshEnabled&&s.refresh.mode==='scheduled'&&s.refresh.status==='paused')s.refresh={...s.refresh,status:'configured'};
          else if(s.permissions.refreshEnabled&&s.refresh.mode==='off')issue('schedule-required',409,'请绑定真实原生日程后再启用自动刷新。');
          break;
        }
      }
      if((scope.actor==='work'||scope.actor==='refresh')&&oldView!==digest(viewShape(s)))
        forbid('工作与自动刷新只能修改现有组件的数据，不能改变布局或授权。');
      if(scope.actor==='work'){
        grant.consumed=true;grant.consumedAt=iso(now);
      }
      if(scope.actor==='refresh'){
        s.refresh={...s.refresh,status:'updated',lastRunAt:iso(now),lastSuccessAt:iso(now),lastAttemptAt:iso(now),lastResult:'committed',lastError:null,
          lastOccurrenceRef:scope.occurrenceRef,lastOccurrenceAt:scope.occurrenceAt,lastAttemptRef:scope.occurrenceRef,lastAttemptOccurrenceAt:scope.occurrenceAt,nextRunAt:null};
      }
      if(oldView!==digest(viewShape(s)))s.viewVersion++;
      if(oldData!==digest(dataShape(s))||oldLinks!==digest(s.links??[]))s.dataRevision++;
      if(oldView!==digest(viewShape(s))||oldData!==digest(dataShape(s))||oldLinks!==digest(s.links??[]))keepVersion(doc,{id:s.id,...previous});
      // Consume a valid scoped Work grant even for a no-op so it cannot become
      // a standing capability; the operation receipt still yields true readback.
      if(before!==JSON.stringify(s)||scope.actor==='work'){
        s.revision++;s.updatedAt=iso(now);doc.spaceRevision++;
        s.lastUpdate={actor:scope.actor,action:input.action,at:s.updatedAt,
          ...(scope.actor==='work'?{taskId:scope.taskId}:{}),...(scope.actor==='refresh'?{scheduleId:scope.scheduleId,occurrenceAt:scope.occurrenceAt}:{})};
        expireGrants(doc,s,'space-revision-changed',grant?.grantId);
      }
      authorization(scope);
      if(bytes(s)>MAX_BYTES)bad('空间数据超过大小限制。');
      if(grant)grant.committedRevision=s.revision;
      remember(doc,key,fingerprint,s);
      return {space:publicSpace(s,doc,now),deduplicated:false,operationRevision:s.revision};
    },{protectOwner:true,commitIf:result=>!result.deduplicated,commitGuard:()=>authorization(scope)});
  }

  // Link exactly one already admitted native Work prompt, with a short-lived
  // single-use capability. This is INTERNAL: the HTTP route cannot call it.
  async function linkWork(input,scope){
    if(scope?.actor!=='chat')forbid('只有实际主人主聊天能授权工作写入。');
    authorization(scope);
    object(input,['spaceId','expectedRevision','requestId','taskId','workSessionId','chatSessionId','promptRequestId','purpose'],['spaceId','expectedRevision','requestId','taskId','workSessionId','chatSessionId','promptRequestId']);
    if(!['data','app-publish'].includes(input.purpose??'data'))bad('Work只能获得数据或指定小应用代码发布的单次授权。');
    id(input.spaceId,SPACE_ID);id(input.requestId,REQUEST_ID);integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
    for(const k of ['taskId','workSessionId','chatSessionId','promptRequestId'])text(input[k],200,{required:true});
    await checkOwner();
    const key=digest(input.requestId),fingerprint=digest(['link-work',input]);
    return store.mutate(doc0=>{
      const doc=state(doc0);authorization(scope);
      const replay=lookupReplay(doc,key,fingerprint,scope,now);
      if(replay)return replay;
      const s=find(doc,input.spaceId);
      if(s.status!=='active'||!s.permissions.workEdit||!s.permissions.chatEdit)forbid('主人未启用该空间工作写入授权。');
      const purpose=input.purpose??'data';
      const app=doc.richSpaceApps[s.id];
      if(purpose==='app-publish'&&!app?.permissions.workPublish)forbid('主人未允许指定Work发布该小应用代码。');
      if(s.revision!==input.expectedRevision)stale(s.revision);
      if(doc.spaceWorkGrants.some(g=>g.taskId===input.taskId&&g.promptRequestId===input.promptRequestId))
        issue('grant-conflict',409,'该工作提示已绑定空间，不能扩大授权范围。');
      expireGrants(doc,s,'superseded-by-owner');
      s.revision++;s.updatedAt=iso(now);doc.spaceRevision++;
      const g={grantId:randomUUID(),spaceId:s.id,taskId:input.taskId,workSessionId:input.workSessionId,chatSessionId:input.chatSessionId,
        promptRequestId:input.promptRequestId,baseRevision:s.revision,purpose,baseAppRevision:app?.appRevision??null,
        createdAt:iso(now),expiresAt:now()+3600000,consumed:false,revoked:false};
      doc.spaceWorkGrants.push(g);
      if(doc.spaceWorkGrants.length>MAX_GRANTS)doc.spaceWorkGrants=doc.spaceWorkGrants.filter(g=>!g.revoked&&!g.consumed&&g.expiresAt>now()).slice(-MAX_GRANTS);
      remember(doc,key,fingerprint,s,{grantId:g.grantId});
      return {space:publicSpace(s,doc,now),grantId:g.grantId,deduplicated:false};
    },{protectOwner:true,commitIf:result=>!result.deduplicated,commitGuard:()=>authorization(scope)});
  }
  async function resolveWorkGrant({taskId,workSessionId,promptRequestId}={}){
    if(!taskId||!workSessionId||!promptRequestId)return null;
    const doc=await read();
    const g=doc.spaceWorkGrants.find(g=>g.taskId===taskId&&g.workSessionId===workSessionId&&g.promptRequestId===promptRequestId&&!g.revoked&&g.expiresAt>now());
    if(!g)return null;
    const s=find(doc,g.spaceId);
    if(s.status!=='active'||!s.permissions.workEdit||!s.permissions.chatEdit||(g.consumed?s.revision!==g.committedRevision:s.revision!==g.baseRevision)||
       g.purpose==='app-publish'&&(!doc.richSpaceApps[s.id]?.permissions.workPublish||
         !g.consumed&&doc.richSpaceApps[s.id].appRevision!==g.baseAppRevision))return null;
    return {spaceId:g.spaceId,grantId:g.grantId,expectedRevision:g.baseRevision,chatSessionId:g.chatSessionId,
      purpose:g.purpose??'data',baseAppRevision:g.baseAppRevision??null,
      taskId:g.taskId,workSessionId:g.workSessionId,promptRequestId:g.promptRequestId,consumed:g.consumed};
  }
  // Persist a failure only for a real currently authorized native occurrence
  // that attempted a typed operation but did not commit. Never accept a model
  // assertion of failure, an arbitrary error string, or a stale/revoked scope.
  async function recordRefreshFailure(scope,errorCode){
    if(scope?.actor!=='refresh'||!['zy/space-invalid','zy/space-not-found','zy/space-capacity','zy/space-forbidden'].includes(errorCode))
      return {recorded:false};
    authorization(scope);await checkOwner();
    return store.mutate(doc0=>{
      const doc=state(doc0);const s=find(doc,scope.spaceId);
      if(s.revision!==scope.expectedRevision||s.refresh.lastAttemptRef===scope.occurrenceRef)return {recorded:false};
      try{checkScope({action:'update',expectedRevision:scope.expectedRevision},s,doc,scope,now);}catch{return {recorded:false};}
      const stamp=iso(now);
      s.refresh={...s.refresh,status:'failed',lastResult:'failed',lastError:errorCode,lastAttemptAt:stamp,lastRunAt:stamp,
        lastAttemptRef:scope.occurrenceRef,lastAttemptOccurrenceAt:scope.occurrenceAt,nextRunAt:null};
      s.revision++;s.updatedAt=stamp;doc.spaceRevision++;
      s.lastUpdate={actor:'refresh',action:'failed-attempt',at:stamp,scheduleId:scope.scheduleId,occurrenceAt:scope.occurrenceAt};
      expireGrants(doc,s,'space-revision-changed');
      authorization(scope);
      return {recorded:true,space:publicSpace(s,doc,now)};
    },{protectOwner:true,commitIf:result=>result.recorded===true,commitGuard:()=>authorization(scope)});
  }
  // Resolve exact bound schedule from trusted native receipt. Not an HTTP API.
  async function resolveRefresh({scheduleId,chatSessionId,promptHash}={}){
    const doc=await read();
    if(doc.schedule?.emergencyStopped===true)return null;
    const matches=doc.spaces.filter(s=>s.status==='active'&&s.permissions.refreshEnabled&&s.refresh.mode==='scheduled'&&
      s.refresh.scheduleId===scheduleId&&s.refresh.chatSessionId===chatSessionId&&s.refresh.promptHash===promptHash);
    return matches.length===1?{spaceId:matches[0].id,expectedRevision:matches[0].revision,lastOccurrenceRef:matches[0].refresh.lastOccurrenceRef??null,lastRunAt:matches[0].refresh.lastRunAt??null,lastResult:matches[0].refresh.lastResult??null}:null;
  }
  return {owner,list,get,versions,execute,linkWork,resolveWorkGrant,resolveRefresh,recordRefreshFailure};
}

// Internal shared transaction primitives used only by the rich-app service
// mounted under the same owner zy-life store. No generic mutation endpoint.
export const spaceInternals=Object.freeze({
  state,find,publicSpace,authorization,checkScope,expireGrants,remember,lookupReplay,
  actorKey,defaultPermissions,defaultRefresh,owns,clone,bytes,digest,issue,bad,forbid,
  stale,iso,id,integer,boolean,number,text,object,boundedArray,unique,SPACE_ID,REQUEST_ID,
  ID,MAX_SPACES
});
