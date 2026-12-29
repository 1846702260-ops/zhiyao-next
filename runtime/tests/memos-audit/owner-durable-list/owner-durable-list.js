// Native read projection; no SQL from the model, no embedding/LLM request,
// no shadow database. Reuse the native owner-pinned keyset repository query.
import { createHash } from 'node:crypto';
import { ownerFromNamespace } from '../runtime/namespace.js';
import { ownerMemoryVersion, editOwnerSelected } from './owner-memory.js';
const fail=(code)=>Object.assign(Error(code),{status:400,code});
const canonical=v=>String(v).normalize('NFKC').toLocaleLowerCase('und');
const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const tag=(row,prefix)=>row.tags?.find(t=>t.startsWith(prefix))?.slice(prefix.length);
const categories=['all','fact','preference','commitment','uncategorized'];
export function durableOwnerEntry(row,owner){
  if(!row||row.ownerAgentKind!==owner.ownerAgentKind||row.ownerProfileId!==owner.ownerProfileId||row.share?.scope==='hub'||
     !row.tags?.includes('zy:src:owner')||!row.tags.includes('zy:scope:durable')||
     !row.tags.some(x=>x==='zy:surface:chat'||x==='zy:surface:owner-ui')||!tag(row,'zy:msg:')||
     typeof row.summary!=='string'||!row.summary.trim()||!row.userText?.includes(row.summary))return null;
  const managed=tag(row,'zy:managed:'),kind=tag(row,'zy:kind:'),need=tag(row,'zy:need:state:');
  const category=managed==='need'||need?'commitment':managed==='preference'||kind==='preference'?'preference':managed==='fact'||kind==='fact'?'fact':kind==='commitment'?'commitment':'uncategorized';
  const confirmed=row.tags.includes('zy:surface:owner-ui');
  return {id:row.id,version:ownerMemoryVersion(row),category,text:row.summary,source:{kind:confirmed?'owner-ui':'owner-chat',
    sessionId:row.sessionId,messageId:tag(row,'zy:msg:'),sourceId:tag(row,'zy:nm:')??tag(row,'zy:msg:')},
    observedAt:new Date(row.ts).toISOString(),updatedAt:new Date(row.ts).toISOString(),reliability:confirmed?'owner-confirmed':'owner-exact',...(need?{state:need}:{})};
}
export function listOwnerDurable(handle,namespace,input={}){
  const owner=ownerFromNamespace(namespace),category=input.category??'all',limit=input.limit??20;
  if(!categories.includes(category)||!Number.isInteger(limit)||limit<1||limit>50||typeof(input.q??'')!=='string'||(input.q??'').length>200)throw fail('invalid_query');
  const q=canonical((input.q??'').trim()),stamp=sha([owner.ownerAgentKind,owner.ownerProfileId,category,q]);
  if(input.detailId!=null){
    if(typeof input.detailId!=='string'||! /^[A-Za-z0-9_-]{6,160}$/.test(input.detailId))throw fail('invalid_id');
    return {view:'durable',source:'native-memos',detail:durableOwnerEntry(handle.repos.traces.getById(input.detailId),owner)};
  }
  let cursor=null;
  if(input.cursor){
    if(typeof input.cursor!=='string'||input.cursor.length>1000)throw fail('invalid_cursor');
    try{const c=JSON.parse(Buffer.from(input.cursor,'base64url').toString('utf8'));
      if(c.stamp!==stamp||!Number.isSafeInteger(c.ts)||typeof c.id!=='string'||c.id.length>160)throw Error();
      cursor={ts:c.ts,id:c.id};
    }catch{throw fail('invalid_cursor');}
  }
  const entries=[];let last=null,more=false;
  // At most 1000 native durable candidates per response. Empty page with a
  // non-null cursor means scan not finished; do not falsely declare no match.
  for(let round=0;round<10;round++){
    const rows=handle.repos.traces.listOwnerSelected({...owner,cursor,limit:100});
    if(!rows.length){more=false;break;}
    more=rows.length===100;
    for(const row of rows){
      const item=durableOwnerEntry(row,owner);
      if(item&&(category==='all'||item.category===category)&&(!q||canonical(item.text).includes(q))){
        if(entries.length===limit){more=true;break;}
        entries.push(item);
      }
      last={ts:row.ts,id:row.id};
    }
    if((entries.length===limit&&more)||!more)break;
    cursor=last;
  }
  return {view:'durable',source:'native-memos',entries,nextCursor:more&&last?Buffer.from(JSON.stringify({...last,stamp})).toString('base64url'):null,
    updatedAt:entries[0]?.updatedAt??null,markdown:'',scanComplete:!more};
}

// A formerly unclassified native row may be corrected only when the owner
// explicitly chooses a category. Never infer it from text. The direct native
// correction path preserves its version/reference/tombstone transaction.
export async function editOwnerDurable(handle,namespace,input,signal){
  const row=handle.repos.traces.getById(input.id),owner=ownerFromNamespace(namespace),old=durableOwnerEntry(row,owner);
  const failure=(kind,message)=>({ok:false,kind,message});
  if(!old)return failure('not-found','无此主人长期记忆。');
  if(old.version!==input.expectedVersion)return failure('version-conflict','记忆已变化。');
  if(input.confirm!==true)return failure('confirmation-required','需要主人确认。');
  if(old.category!=='uncategorized')return editOwnerSelected(handle,namespace,input,signal);
  if(input.action!=='entry.update'||!['fact','preference','commitment'].includes(input.category)||input.text!==old.text)
    return failure('invalid-text','请先为原文明确选择类别；分类后可单独更正文本。');
  // Classification changes only tags of the exact immutable evidence, not
  // its source or text. Native transaction/CAS prevents an old operation
  // changing a different row. Later content changes use ordinary correction.
  let committed=false;
  handle.db.tx(()=>{
    const current=handle.repos.traces.getById(input.id),live=durableOwnerEntry(current,owner);
    if(!live||live.version!==input.expectedVersion||live.category!=='uncategorized'||live.text!==input.text)return;
    handle.repos.traces.updateBody(current.id,{tags:[...(current.tags??[]).filter(t=>!t.startsWith('zy:kind:')),`zy:kind:${input.category}`]});
    committed=true;
  });
  const entry=durableOwnerEntry(handle.repos.traces.getById(input.id),owner);
  return committed&&entry&&entry.text===input.text&&entry.category===input.category&&entry.version!==old.version
    ?{ok:true,verified:true,id:entry.id,entry,kind:'classified'}:failure('readback-unconfirmed','分类回读未确认。');
}
