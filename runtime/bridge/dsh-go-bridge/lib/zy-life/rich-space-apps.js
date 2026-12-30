// Generated application presentation is untrusted source, never evaluated by
// the Host. Same owner transaction / stable Space identity as typed V1.
// The authoritative state is a versioned schema + records with immutable IDs;
// the native renderer receives only its current space's projected data.
import {createHash,randomUUID} from 'node:crypto';
import {spaceInternals as I} from './spaces.js';

const {
  state,find,publicSpace,authorization,checkScope,expireGrants,remember,lookupReplay,
  actorKey,defaultPermissions,defaultRefresh,owns,clone,bytes,digest,issue,bad,forbid,stale,
  iso,id,integer,boolean,number,text,object,boundedArray,unique,SPACE_ID,REQUEST_ID,MAX_SPACES,
}=I;
const SOURCE_MAX=128*1024, DATA_MAX=256*1024, RICH_MAX=12*1024*1024, HISTORY_MAX=6;
const MAX_COLLECTIONS=24, MAX_FIELDS=48, MAX_ROWS=1000, MAX_OPS=50;
const TYPES=['string','number','boolean','date','json'];
const ACTIONS=['create','publish','mutate','configure','rollback','runtime-state'];
const forbiddenKeys=new Set(['__proto__','prototype','constructor']);
const sourceHash=source=>createHash('sha256').update(source,'utf8').digest('hex');
const encode=x=>JSON.stringify(x);
const same=(a,b)=>digest(a)===digest(b);
const appPermissions=()=>({runScripts:true,interactiveWrite:false,workPublish:false});
const ownValue=(record,field)=>owns(record.values,field.id)?record.values[field.id]:undefined;
const recordCount=records=>Object.values(records).reduce((n,a)=>n+a.length,0);
function boundedSource(value){
  if(typeof value!=='string'||!value.trim()||Buffer.byteLength(value,'utf8')>SOURCE_MAX||value.includes('\u0000'))
    bad('小应用源码必须是有效的独立HTML文本，大小不超过128KiB。');
  // Do not conflate source scanning with a security sandbox. Even hostile
  // scripts can be stored for review; the dedicated native renderer enforces
  // network/credential/navigation isolation and never evaluates it on Host.
  return value;
}
function safeJson(value,depth=0){
  if(depth>8)bad('JSON数据层级过深。');
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='number')return number(value);
  if(typeof value==='string')return text(value,8192);
  if(Array.isArray(value))return boundedArray(value,256,x=>safeJson(x,depth+1));
  if(value&&typeof value==='object'){
    const keys=Object.keys(value);
    if(keys.length>64||keys.some(k=>!k||k.length>120||forbiddenKeys.has(k)||/[\u0000-\u001f]/u.test(k)))bad('JSON字段无效。');
    object(value,keys);
    return Object.fromEntries(keys.map(k=>[k,safeJson(value[k],depth+1)]));
  }
  bad('JSON值类型无效。');
}
function typed(field,value){
  if(value===null){if(field.required)bad('必填字段缺失：'+field.id);return null;}
  switch(field.type){
    case 'string':return text(value,8192);
    case 'number':return number(value);
    case 'boolean':return boolean(value);
    case 'date':{
      if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value)||!Number.isFinite(Date.parse(value)))
        bad('日期需要ISO日期或UTC时间。');
      if(value.slice(0,10)!==new Date(value).toISOString().slice(0,10))bad('日期无效。');
      return value;
    }
    case 'json':{
      const parsed=safeJson(value);
      if(bytes(parsed)>32768)bad('单个JSON字段超过32KiB。');
      return parsed;
    }
    default:bad('字段类型无效。');
  }
}
function parseSchema(input){
  object(input,['collections'],['collections']);
  const collections=unique(boundedArray(input.collections,MAX_COLLECTIONS,c=>{
    object(c,['id','label','fields'],['id','label','fields']);
    return {id:id(c.id),label:text(c.label,140,{required:true}),fields:unique(boundedArray(c.fields,MAX_FIELDS,f=>{
      object(f,['id','label','type','required','default'],['id','label','type','required']);
      if(!TYPES.includes(f.type))bad('未知应用数据类型。');
      const out={id:id(f.id),label:text(f.label,100,{required:true}),type:f.type,required:boolean(f.required)};
      if(owns(f,'default'))out.default=typed(out,f.default);
      return out;
    }))};
  }));
  if(bytes(collections)>64*1024)bad('应用数据结构超过64KiB。');
  return {collections};
}
function collection(schema,collectionId){
  const c=schema.collections.find(x=>x.id===id(collectionId));
  if(!c)issue('not-found',404,'应用集合不存在或当前版本未启用。');
  return c;
}
function parseValues(c,raw,{complete=false}={}){
  const keys=c.fields.map(f=>f.id);
  object(raw,keys);
  const out={};
  for(const f of c.fields){
    if(owns(raw,f.id))out[f.id]=typed(f,raw[f.id]);
    else if(complete)out[f.id]=owns(f,'default')?clone(f.default):typed(f,null);
  }
  if(bytes(out)>32768)bad('单条应用记录超过32KiB。');
  return out;
}
function initialRecords(schema,raw={}){
  object(raw,schema.collections.map(c=>c.id));
  const out={};
  for(const c of schema.collections)out[c.id]=unique(boundedArray(raw[c.id]??[],MAX_ROWS,r=>{
    object(r,['id','values'],['id','values']);
    return {id:id(r.id),values:parseValues(c,r.values,{complete:true}),deleted:false};
  }));
  checkData(out);
  return out;
}
function checkData(records){
  if(recordCount(records)>MAX_ROWS||bytes(records)>DATA_MAX)issue('capacity',409,'小应用记录容量达到上限（1000条或256KiB，含归档记录）。');
}
function buildCatalog(previous,schema){
  const catalog=clone(previous??{collections:[]});
  for(const c of schema.collections){
    let existing=catalog.collections.find(x=>x.id===c.id);
    if(!existing){existing={id:c.id,label:c.label,fields:[]};catalog.collections.push(existing);}
    existing.label=c.label;
    for(const f of c.fields){
      const prior=existing.fields.find(x=>x.id===f.id);
      if(prior&&prior.type!==f.type)issue('invalid',400,'同一字段ID不能直接改变类型。请新建字段ID并通过copyField安全迁移，旧值保留。',{collectionId:c.id,fieldId:f.id});
      if(prior){const i=existing.fields.indexOf(prior);existing.fields[i]=clone(f);}else existing.fields.push(clone(f));
    }
    if(existing.fields.length>MAX_FIELDS*2)issue('capacity',409,'保留的数据字段过多，请导出后重新组织。');
  }
  if(catalog.collections.length>MAX_COLLECTIONS*2)issue('capacity',409,'保留的数据集合过多，请导出后重新组织。');
  return catalog;
}
function convert(value,conversion){
  if(value===null)return null;
  switch(conversion){
    case 'identity':case 'json':return clone(value);
    case 'string':return typeof value==='string'?value:encode(value);
    case 'number':if(typeof value==='number')return number(value);if(typeof value==='string'&&/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()))return number(Number(value));break;
    case 'boolean':if(typeof value==='boolean')return value;if(value==='true'||value===1)return true;if(value==='false'||value===0)return false;break;
  }
  bad('迁移无法无损转换该值；旧记录未改动。');
}
function parseMigrations(raw){
  return boundedArray(raw??[],48,m=>{
    object(m,['op','collectionId','from','to','convert'],['op','collectionId','from','to','convert']);
    if(m.op!=='copyField'||!['identity','string','number','boolean','json'].includes(m.convert)||m.from===m.to)bad('只支持保留原值的copyField迁移。');
    return {op:'copyField',collectionId:id(m.collectionId),from:id(m.from),to:id(m.to),convert:m.convert};
  });
}
function evolve(app,nextSchema,migrations=[]){
  const catalog=buildCatalog(app.catalog,nextSchema),records=clone(app.records);
  for(const c of nextSchema.collections)if(!owns(records,c.id))records[c.id]=[];
  for(const m of migrations){
    const active=collection(nextSchema,m.collectionId);
    const known=collection(catalog,m.collectionId);
    const from=known.fields.find(f=>f.id===m.from),to=active.fields.find(f=>f.id===m.to);
    if(!from||!to)bad('迁移字段不属于实际应用数据结构。');
    for(const r of records[known.id]){
      const old=ownValue(r,from);
      if(old===undefined||old===null)continue;
      const value=typed(to,convert(old,m.convert));
      if(owns(r.values,to.id)&&r.values[to.id]!==null&&!same(r.values[to.id],value))
        issue('invalid',409,'迁移目标已有不同数据，未覆盖原记录。',{collectionId:known.id,recordId:r.id,fieldId:to.id});
      r.values[to.id]=value;
    }
  }
  // Hide absent fields/collections rather than erase them. New required
  // fields need a valid default or explicit copy migration for all records.
  // Rollback projects an old schema over the same growing canonical records.
  for(const c of nextSchema.collections)for(const r of records[c.id]){
    for(const f of c.fields){
      const v=ownValue(r,f);
      r.values[f.id]=v===undefined||v===null&&f.required&&owns(f,'default')
        ?(owns(f,'default')?clone(f.default):typed(f,null)):typed(f,v);
    }
    if(bytes(r.values)>32768)issue('capacity',409,'保留字段后的单条记录超过32KiB。');
  }
  checkData(records);
  return {catalog,records};
}
function visibleRecords(app){
  const records={},deletedIds={};
  for(const c of app.schema.collections){
    const rows=app.records[c.id]??[];
    records[c.id]=rows.filter(r=>!r.deleted).map(r=>({
      id:r.id,values:Object.fromEntries(c.fields.map(f=>[f.id,ownValue(r,f)??null]))
    }));
    deletedIds[c.id]=rows.filter(r=>r.deleted).map(r=>r.id);
  }
  return {records,deletedIds};
}
const version=(app)=>({appRevision:app.appRevision,schemaRevision:app.schemaRevision,sourceHash:app.sourceHash,source:app.source,schema:clone(app.schema),createdAt:app.publishedAt});
const publicVersion=v=>({appRevision:v.appRevision,schemaRevision:v.schemaRevision,sourceHash:v.sourceHash,createdAt:v.createdAt});
function project(app,space){
  if(!app)return null;
  return clone({spaceId:space.id,appRevision:app.appRevision,schemaRevision:app.schemaRevision,dataRevision:app.dataRevision,
    sourceHash:app.sourceHash,source:app.source,schema:app.schema,...visibleRecords(app),permissions:{...appPermissions(),...app.permissions},status:app.status,
    lastUpdate:app.lastUpdate,runtimeStatus:app.runtimeStatus??null,
    versions:[publicVersion(version(app)),...app.versions.slice().reverse().map(publicVersion)]});
}
function result(doc,s,now,extra={}){
  return {space:publicSpace(s,doc,now),app:project(doc.richSpaceApps[s.id],s),...extra};
}
function checkCapacity(doc){
  // Prune only old code versions globally before refusing a too-large current
  // app. Never discard current app records or authorization state.
  let total=bytes(doc.richSpaceApps);
  if(total<=RICH_MAX)return;
  const historical=[];
  for(const app of Object.values(doc.richSpaceApps))for(const v of app.versions)historical.push({app,v});
  historical.sort((a,b)=>a.v.createdAt.localeCompare(b.v.createdAt)||a.v.appRevision-b.v.appRevision);
  for(const entry of historical){
    if(total<=RICH_MAX)break;
    entry.app.versions=entry.app.versions.filter(x=>x.appRevision!==entry.v.appRevision);
    total=bytes(doc.richSpaceApps);
  }
  if(total>RICH_MAX)issue('capacity',409,'主人小应用当前数据总容量达到上限；未丢弃任何当前记录。');
}
function newApp(input,stamp){
  const schema=input.schema,records=initialRecords(schema,input.initialRecords??{});
  return {appRevision:1,schemaRevision:1,dataRevision:1,source:input.source,sourceHash:sourceHash(input.source),schema,catalog:buildCatalog(null,schema),
    records,permissions:appPermissions(),status:'published',runtimeStatus:null,publishedAt:stamp,lastUpdate:{actor:'owner',action:'publish',at:stamp},versions:[]};
}
export function validateRichSpaceRequest(raw,spaceId){
  object(raw,['action','requestId','spaceId','expectedRevision','expectedAppRevision','title','description','source','schema','initialRecords','migrations','operations','permissions','versionRevision','interactive','runtimeStatus','sourceHash'],['action','requestId']);
  if(!ACTIONS.includes(raw.action))bad('未知小应用动作。');
  if(spaceId&&owns(raw,'spaceId')&&spaceId!==raw.spaceId)forbid('应用请求范围不匹配。');
  const action=raw.action,allowed={
    create:['title','description','source','schema','initialRecords'],
    publish:['spaceId','expectedRevision','expectedAppRevision','source','schema','initialRecords','migrations'],
    mutate:['spaceId','expectedRevision','expectedAppRevision','operations','interactive'],
    configure:['spaceId','expectedRevision','expectedAppRevision','permissions'],
    rollback:['spaceId','expectedRevision','expectedAppRevision','versionRevision'],
    'runtime-state':['spaceId','expectedRevision','expectedAppRevision','runtimeStatus','sourceHash']
  }[action];
  if(Object.keys(raw).some(k=>!['action','requestId',...allowed].includes(k)))bad('字段与小应用动作不匹配。');
  const out={action,requestId:id(raw.requestId,REQUEST_ID)};
  if(action!=='create'){out.spaceId=id(spaceId??raw.spaceId,SPACE_ID);out.expectedRevision=integer(raw.expectedRevision,1,Number.MAX_SAFE_INTEGER);out.expectedAppRevision=integer(raw.expectedAppRevision,0,Number.MAX_SAFE_INTEGER);}
  if(action==='create'){out.title=text(raw.title,140,{required:true}).trim();out.description=owns(raw,'description')?text(raw.description,2000):'';}
  if(action==='create'||action==='publish'){
    out.source=boundedSource(raw.source);out.schema=parseSchema(raw.schema);
    if(owns(raw,'initialRecords')){
      const normalized=initialRecords(out.schema,raw.initialRecords);
      out.initialRecords=Object.fromEntries(Object.entries(normalized).map(([k,rows])=>[k,rows.map(({id,values})=>({id,values}))]));
    }
    if(action==='publish')out.migrations=parseMigrations(raw.migrations);
  }
  if(action==='mutate'){
    out.interactive=owns(raw,'interactive')?boolean(raw.interactive):false;
    out.operations=boundedArray(raw.operations,MAX_OPS,op=>{
      object(op,['op','collectionId','recordId','values'],['op','collectionId']);
      if(!['insert','update','delete','restore'].includes(op.op))bad('未知记录动作。');
      const r={op:op.op,collectionId:id(op.collectionId)};
      if(op.op!=='insert'||owns(op,'recordId'))r.recordId=id(op.recordId);
      if(['insert','update'].includes(op.op)){r.values=safeJson(op.values??{});if(!r.values||typeof r.values!=='object'||Array.isArray(r.values))bad('记录值必须是对象。');}
      else if(owns(op,'values'))bad('删除/恢复不能同时写入值。');
      return r;
    });
    if(!out.operations.length)bad('没有记录动作。');
  }
  if(action==='configure'){
    object(raw.permissions,['runScripts','interactiveWrite','workPublish']);
    if(!Object.keys(raw.permissions).length)bad('没有要更新的小应用权限。');
    out.permissions=Object.fromEntries(Object.entries(raw.permissions).map(([k,v])=>[k,boolean(v)]));
  }
  if(action==='rollback')out.versionRevision=integer(raw.versionRevision,1,Number.MAX_SAFE_INTEGER);
  if(action==='runtime-state'){
    if(!['ready','failed'].includes(raw.runtimeStatus)||typeof raw.sourceHash!=='string'||!/^([a-f0-9]{64})$/.test(raw.sourceHash))bad('运行状态必须对应实际代码hash。');
    out.runtimeStatus=raw.runtimeStatus;out.sourceHash=raw.sourceHash;
  }
  return out;
}
function nativeScope(input,s,doc,scope,now){
  authorization(scope);
  if(scope.actor==='owner')return null;
  if(scope.actor==='chat'){
    if(!['create','publish','mutate'].includes(input.action))forbid('代码版本回滚、脚本与交互权限需主人在交互端明确决定。');
    if(s&&!s.permissions.chatEdit)forbid('主人已关闭该空间Chat编辑。');
    if(input.interactive)forbid('非交互原生工具不能声称用户点击。');
    return null;
  }
  if(scope.actor==='work'&&input.action==='publish'){
    const app=doc.richSpaceApps[s.id];
    if(scope.purpose!=='app-publish'||!app?.permissions.workPublish||input.expectedAppRevision!==scope.baseAppRevision)
      forbid('指定Work尚未获得当前代码版本的独立发布授权。');
    return checkScope({action:'update',expectedRevision:input.expectedRevision},s,doc,{...scope,requiredGrantPurpose:'app-publish'},now);
  }
  if(input.action!=='mutate'||input.interactive)forbid('原生工作/刷新只能在准确授权的同一空间更新数据，不能发布代码或变更权限。');
  if(input.operations.some(o=>['delete','restore'].includes(o.op))&&!(scope.actor==='refresh'&&scope.allowRecordLifecycle===true))
    forbid('委派工作或定时更新不能扩大到记录归档/恢复，需主人明确授权。');
  return checkScope({action:'update',expectedRevision:input.expectedRevision},s,doc,scope,now);
}
function applyRecords(app,ops,requestId,spaceId){
  const records=clone(app.records);
  const operationResults=[];
  for(let index=0;index<ops.length;index++){
    const op=ops[index],c=collection(app.schema,op.collectionId);
    const rows=records[c.id]??(records[c.id]=[]);
    const rowId=op.recordId??'record-'+digest([spaceId,requestId,index]).slice(0,24);
    const row=rows.find(r=>r.id===rowId);
    if(op.op==='insert'){
      if(row)issue('request-conflict',409,'该记录ID已存在，未覆盖原记录。');
      rows.push({id:rowId,values:parseValues(c,op.values,{complete:true}),deleted:false});
    }else{
      if(!row)issue('not-found',404,'该记录不存在。');
      if(op.op==='update'){
        if(row.deleted)issue('invalid',409,'记录已归档，请先恢复。');
        row.values={...row.values,...parseValues(c,op.values)};
      }else if(op.op==='delete')row.deleted=true;
      else{
        const active=parseValues(c,Object.fromEntries(c.fields.filter(f=>owns(row.values,f.id)).map(f=>[f.id,row.values[f.id]])),{complete:true});
        row.values={...row.values,...active};row.deleted=false;
      }
      if(bytes(row.values)>32768)issue('capacity',409,'记录超过大小限制。');
    }
    operationResults.push({op:op.op,collectionId:c.id,recordId:rowId});
  }
  checkData(records);
  return {records,operationResults};
}

/** This is mounted as an internal sibling of the V1 space API. It shares the
 * owner store, CAS, grant and actual native schedule authority. No execution,
 * transport, model call, browser session, or extra persistence service here.
 */
export function createRichSpaceService({store,now=Date.now}={}){
  if(!store?.owner)throw Error('rich-space-store-required');
  const owner=store.owner;
  async function checkOwner(){const raw=await store.load();if(raw&&raw.owner!==owner)forbid('小应用所在主人范围不可确认。');}
  async function get(spaceId){await checkOwner();const doc=state(await store.read());return result(doc,find(doc,spaceId),now);}
  // Only explicit authenticated owner export calls this. The application JS
  // bridge and model detail never receive hidden/soft-deleted data or historical
  // source from this backup. No prior approval, grant, or credential is exported.
  async function exportApp(spaceId){
    await checkOwner();const doc=state(await store.read()),s=find(doc,spaceId),app=doc.richSpaceApps[s.id];
    return {...result(doc,s,now),...(app?{backup:{format:'zy-rich-app-backup/1',
      catalog:clone(app.catalog),canonicalRecords:clone(app.records),
      codeVersions:[version(app),...app.versions.slice().reverse()].map(clone),
      note:'主人私有业务备份；历史数据与代码均未授予权限，恢复时不得恢复旧授权。'}}:{})};
  }
  async function execute(raw,scope,pathSpaceId){
    authorization(scope);
    const input=validateRichSpaceRequest(raw,pathSpaceId);
    await checkOwner();
    const key=digest(input.requestId),fingerprint=digest(['rich-space',actorKey(scope),input]);
    return store.mutate(doc0=>{
      const doc=state(doc0);authorization(scope);
      const replay=lookupReplay(doc,key,fingerprint,scope,now);
      if(replay){
        const s=find(doc,replay.space.id),app=doc.richSpaceApps[s.id];
        if(input.interactive&&(!app?.permissions.runScripts||!app?.permissions.interactiveWrite||s.status!=='active'))forbid('主人已关闭该应用的交互写入。');
        if(scope.actor==='work'&&input.action==='publish'&&!app?.permissions.workPublish)forbid('主人已撤销Work代码发布权限。');
        return result(doc,s,now,{deduplicated:true,operationRevision:replay.operationRevision});
      }
      if(input.action==='create'){
        if(pathSpaceId)bad('已有空间不能再次创建。');
        nativeScope(input,null,doc,scope,now);
        if(!doc.spaceScopeId)doc.spaceScopeId=randomUUID();
        const sid='space-'+digest([doc.spaceScopeId,owner,input.requestId]).slice(0,32);
        const older=doc.spaces.find(s=>s.id===sid||s.creationRequestKey===key);
        if(older){
          if(older.creationFingerprint!==fingerprint)issue('request-conflict',409,'创建请求已用于不同空间。');
          return result(doc,older,now,{deduplicated:true,operationRevision:1});
        }
        if(doc.spaces.length>=MAX_SPACES)issue('capacity',409,'空间达到本机容量限制。');
        const stamp=iso(now),app=newApp(input,stamp);
        app.lastUpdate.actor=scope.actor;
        const s={id:sid,title:input.title,description:input.description,revision:1,viewVersion:1,dataRevision:1,status:'active',pinned:false,order:doc.spaces.length,
          createdAt:stamp,updatedAt:stamp,permissions:defaultPermissions(),blocks:[],links:[],refresh:defaultRefresh(),
          creationFingerprint:fingerprint,creationRequestKey:key,lastUpdate:{actor:scope.actor,action:'app-create',at:stamp}};
        doc.spaces.push(s);doc.richSpaceApps[s.id]=app;doc.spaceRevision++;
        checkCapacity(doc);authorization(scope);remember(doc,key,fingerprint,s);
        return result(doc,s,now,{deduplicated:false,operationRevision:s.revision});
      }
      const s=find(doc,input.spaceId);
      if(s.revision!==input.expectedRevision)stale(s.revision);
      const grant=nativeScope(input,s,doc,scope,now);
      if(s.status!=='active')issue('archived',409,'空间已归档，恢复后才能运行或编辑。');
      let app=doc.richSpaceApps[s.id],viewChanged=false,dataChanged=false,metaChanged=false,operationResults;
      if((app?.appRevision??0)!==input.expectedAppRevision)issue('stale',409,'应用代码版本已变化，请重新打开当前版本。',{appRevision:app?.appRevision??0,revision:s.revision});
      if(!app&&input.action!=='publish')issue('not-found',404,'空间尚未发布自由小应用。');
      const stamp=iso(now);
      switch(input.action){
        case 'publish':{
          if(!app){
            if(input.migrations?.length)bad('首次发布没有旧字段可迁移。');
            app=doc.richSpaceApps[s.id]=newApp(input,stamp);viewChanged=dataChanged=true;
          }else{
            if(owns(input,'initialRecords'))bad('修改代码时不能用初始记录覆盖已有数据。请用真实记录操作。');
            const evolved=evolve(app,input.schema,input.migrations);
            const schemaChanged=!same(app.schema,input.schema);
            const sourceChanged=app.sourceHash!==sourceHash(input.source);
            dataChanged=!same(app.records,evolved.records)||!same(visibleRecords(app),visibleRecords({...app,schema:input.schema,records:evolved.records}));
            viewChanged=schemaChanged||sourceChanged;
            if(viewChanged){
              app.versions.push(version(app));app.versions=app.versions.slice(-HISTORY_MAX);
              app.appRevision++;if(schemaChanged)app.schemaRevision++;
              app.source=input.source;app.sourceHash=sourceHash(input.source);app.schema=input.schema;app.publishedAt=stamp;app.runtimeStatus=null;
            }
            app.catalog=evolved.catalog;app.records=evolved.records;
            if(dataChanged)app.dataRevision++;
          }
          break;
        }
        case 'rollback':{
          if(scope.actor!=='owner')forbid('恢复旧应用代码需要主人明确选择。');
          const target=app.versions.find(v=>v.appRevision===input.versionRevision);
          if(!target)issue('not-found',404,'该代码版本已不在保留范围。');
          const evolved=evolve(app,target.schema);
          const schemaChanged=!same(app.schema,target.schema);
          dataChanged=!same(app.records,evolved.records)||!same(visibleRecords(app),visibleRecords({...app,schema:target.schema,records:evolved.records}));
          app.versions.push(version(app));app.versions=app.versions.slice(-HISTORY_MAX);
          app.appRevision++;if(schemaChanged)app.schemaRevision++;
          app.source=target.source;app.sourceHash=target.sourceHash;app.schema=clone(target.schema);
          app.catalog=evolved.catalog;app.records=evolved.records;app.publishedAt=stamp;app.runtimeStatus=null;
          if(dataChanged)app.dataRevision++;viewChanged=true;
          break;
        }
        case 'mutate':{
          if(input.interactive&&(scope.actor!=='owner'||!app.permissions.runScripts||!app.permissions.interactiveWrite))forbid('主人未启用该空间的脚本交互写入。');
          const out=applyRecords(app,input.operations,input.requestId,s.id);
          dataChanged=!same(app.records,out.records);app.records=out.records;operationResults=out.operationResults;
          if(dataChanged)app.dataRevision++;
          break;
        }
        case 'configure':{
          if(scope.actor!=='owner')forbid('应用脚本权限只能由主人在交互端选择。');
          const next={...app.permissions,...input.permissions};
          if(!next.runScripts)next.interactiveWrite=false;
          metaChanged=!same(app.permissions,next);app.permissions=next;
          break;
        }
        case 'runtime-state':{
          if(scope.actor!=='owner'||input.sourceHash!==app.sourceHash)forbid('运行回执须来自当前实际应用代码。');
          app.runtimeStatus={state:input.runtimeStatus,sourceHash:input.sourceHash,at:stamp,source:'owner-client-report'};
          // Runtime status is an observation, not a durable record write or
          // permission; it does not invalidate owner edits / Work CAS.
          break;
        }
      }
      if(scope.actor==='work'){
        grant.consumed=true;grant.consumedAt=stamp;metaChanged=true;
      }
      if(scope.actor==='refresh'){
        s.refresh={...s.refresh,status:'updated',lastRunAt:stamp,lastSuccessAt:stamp,lastAttemptAt:stamp,lastResult:'committed',lastError:null,
          lastOccurrenceRef:scope.occurrenceRef,lastOccurrenceAt:scope.occurrenceAt,lastAttemptRef:scope.occurrenceRef,lastAttemptOccurrenceAt:scope.occurrenceAt,nextRunAt:null};metaChanged=true;
      }
      if(viewChanged)s.viewVersion++;
      if(dataChanged)s.dataRevision++;
      if(viewChanged||dataChanged||metaChanged){
        s.revision++;s.updatedAt=stamp;doc.spaceRevision++;
        s.lastUpdate={actor:scope.actor,action:'app-'+input.action,at:stamp,...(scope.actor==='work'?{taskId:scope.taskId}:{}),...(scope.actor==='refresh'?{scheduleId:scope.scheduleId,occurrenceAt:scope.occurrenceAt}:{})};
        app.lastUpdate=clone(s.lastUpdate);
        expireGrants(doc,s,'space-revision-changed',grant?.grantId);
      }
      if(grant)grant.committedRevision=s.revision;
      authorization(scope);checkCapacity(doc);
      remember(doc,key,fingerprint,s);
      return result(doc,s,now,{deduplicated:false,operationRevision:s.revision,...(operationResults?{operationResults}:{})});
    },{protectOwner:true,commitIf:r=>!r.deduplicated,commitGuard:()=>authorization(scope)});
  }
  return {owner,get,exportApp,execute};
}
