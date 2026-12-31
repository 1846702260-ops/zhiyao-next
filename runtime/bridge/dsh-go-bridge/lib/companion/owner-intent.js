// Trust boundary for natural owner intent. Native owner/call events are the
// authority; a model's interpretation or an external quotation never is a grant.
// Uses the existing native event log, not a second task/permission store.
import {createHash} from 'node:crypto';
import {OWNER_INTENT_EVENT,appendNativeOwnerIntentRecord} from './control-review.js';
import {isRevocationText,links} from './control-scope.js';

export {OWNER_INTENT_EVENT};
const MAX_EVENTS=4096, MAX_JSON=3*1024*1024, TTL=30*60*1000;
const KEY=/^[\p{L}\p{N}_.:@-]{1,180}$/u;
const SAFE_ID=/^[A-Za-z0-9_.:@-]{1,180}$/u;
const ACCEPTED=new Set(['accepted','completed']);
const TERMINAL=new Set(['accepted','completed','rejected','unknown','revoked']);
const inFlight=new WeakMap(); // serialization only; durable truth is native events
const fail=(kind,message,extra={})=>({ok:false,kind,message,...extra});
const digest=s=>createHash('sha256').update(s).digest('hex');
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().filter(k=>value[k]!==undefined).map(k=>[k,canonical(value[k])]));
 return value;
}
const hash=value=>digest(JSON.stringify(canonical(value)));
const normalized=s=>String(s??'').normalize('NFKC').replace(/\s+/gu,' ').trim();
const text=m=>(m?.content??[]).filter(x=>x?.type==='text'&&typeof x.text==='string').map(x=>x.text).join(' ');
const nativeOwner=m=>m?.role==='user'&&m?.source?.kind==='user'&&typeof m.source.rpcId==='string'&&!!m.source.rpcId&&(!m.source.principal||m.source.principal.kind==='owner');
const nativeOwnerId=m=>typeof m?.source?.principal?.id==='string'&&m.source.principal.id?m.source.principal.id:'owner';
const ownerRecord=e=>e?.type==='user/message'&&e.surfaceOp?.op!=='replace'&&nativeOwner(e.data);
const visibleAssistant=e=>e?.type==='assistant/message'&&e.data?.message?.role==='assistant'&&
 (e.data.message.content??[]).some(x=>x?.type==='text'&&typeof x.text==='string'&&!!x.text.trim());
const shrinkAction=action=>/^growth\.(?:pause-goal|revoke-goal-autonomy|revoke-autonomy|stop-goal)$/u.test(action);
const deniedAction=(raw,action)=>{
 const t=normalized(raw),family=String(action.split('.')[0]);
 if(shrinkAction(action))return /(?:不要|别|禁止|不许|不准|无需|不必)(?:再|先|帮我)?(?:暂停|停止|撤销|停用|关闭)/u.test(t);
 // Negative guard by action family: a local file request can expressly forbid
 // network, while a denied network/creation action itself must not execute.
 const verbs=family==='space'?'(?:创建|新建|建立|制作|修改|删除|发布|操作)(?:.{0,12})(?:空间|小应用|记录)|(?:空间|小应用).{0,6}(?:不要|别|不许|不准|不需要)':
 family==='growth'?'(?:创建|新建|修改|删除|执行|启动|恢复|继续)(?:.{0,12})(?:目标|点子|动态)|(?:目标|点子|动态).{0,6}(?:不要|别|不许|不准)':
 family==='public'?'(?:联网|上网|搜索|搜|查|读取|打开|访问|浏览|请求|外发)':
 family==='browser'?'(?:联网|打开|访问|查看|浏览|操作|使用)(?:.{0,10})(?:浏览器|网页|网站|网址)':
 family==='work'?'(?:委派|派活|交办|启动后台|后台执行|让Work做)':'(?:执行|操作|修改|删除|写入)';
 return new RegExp('(?:不要|别|禁止|不许|不准|无需|不必|不想)(?:再|先|帮我|给我|使用|用|去)?(?:'+verbs+')','iu').test(t);
};
const policyOf=fn=>{try{const p=typeof fn==='function'?fn():fn;const n=typeof p==='object'?p?.revision:p;return Number.isSafeInteger(n)&&n>=0?n:null;}catch{return null;}};
const stripQuote=s=>normalized(s).replace(/^[“”"'‘’「」『』]+|[“”"'‘’「」『』]+$/gu,'');
// Approval phrases alone are never an authorization. This bounded negative/
// positive test is ONLY applied to a previously concrete uniquely pending
// action; actual task meaning is supplied by the model + native scope.
const noConfirm=s=>/(?:不(?:要|用了|必|同意|确认|支持|行|能|可以)|别|算了|取消|撤销|暂停|停下|暂缓|拒绝|先不|等一下|等会|等等|later|not now|don.t|stop|cancel|no\b)/iu.test(s);
const positive=/^(?:(?:嗯+|那|哦|噢|ok|okay|好)[，,\s]*)?(?:好(?:的|啊|呀|吧)?|可以(?:了|啊|吧|呀)?|行(?:了|啊|吧)?|对(?:的|啊|就是)?|确认|同意|批准|没问题|没错|是的|继续(?:做|吧|执行)?|(?:就)?(?:按|照)(?:你(?:刚才|上面)?(?:所)?说的|刚才的|上面说的|这个|这个方案|这样|这个计划)(?:来|做|办|继续|执行)?(?:吧|就行)?|就这样(?:吧|做|办|继续)?|(?:开始|做|办|执行|来)(?:吧|就行)|嗯+|yes|sure|ok(?:ay)?|go ahead|proceed|do it)(?:[啊呀吧哈了]|[,，。.!！\s])*$/iu;
// A terse affirmative can include a verb referring to the single frozen
// operation (e.g. “好，建吧”). Treat it as action-restricted, never as an
// authorization for a different kind of write or a newly supplied object.
const elliptical=/^(?:(?:好(?:的)?|行|可以|对|嗯+|ok(?:ay)?|yes)[，,\s]*)?(?:那|就|先)?(新建|创建|建立|建|生成|制作|保存|更新|修改|改|启用|开启|安排|交办|派|查询|搜索|查)(?:吧|就行|啊|呀)(?:[,，。.!！\s])*$/iu;
function ellipticalMatches(verb,action){
 if(typeof action!=='string')return true; // recognizes the utterance, not authority
 if(action==='__generic-only__')return false;
 if(/^(?:新建|创建|建立|建|生成|制作)$/.test(verb))
   return /(?:^|\.)(?:create(?:-|$)|app-create$|feed-to-idea$|idea-to-goal$|generate(?:-|$))/.test(action);
 if(verb==='保存'||/^(?:更新|修改|改)$/.test(verb))
   return /(?:^|\.)(?:update(?:-|$)|edit(?:-|$)|save(?:-|$)|app-update$|record-(?:create|update)$)/.test(action);
 if(/^(?:启用|开启)$/.test(verb))return /(?:^|\.)(?:enable(?:-|$)|resume(?:-|$))/.test(action);
 if(/^(?:安排|交办|派)$/.test(verb))return action==='work.standard-work'||action==='work.research';
 if(/^(?:查询|搜索|查)$/.test(verb))return /(?:^|\.)(?:search|read|lookup)$/.test(action);
 return false;
}
// Narrowing a single frozen Goal is not cancellation of the proposal to
// narrow it. Accept conversational pause + later-resume/retain-history
// expressions only for that exact action, never for starting work, deleting,
// revoking unrelated authority, or a new object. All other clauses fail closed.
function pauseConfirmation(value,action){
 if(action!==undefined&&action!=='growth.pause-goal')return false;
 const s=normalized(value);
 if(!s||s.length>90||deniedAction(s,'growth.pause-goal'))return false;
 const clauses=s.split(/[，,。.!！；;？?]+/u).map(c=>c.trim()).filter(Boolean);
 if(/^(?:好(?:的|吧|啊)?|嗯+|行|可以|对(?:的)?|那|ok(?:ay)?)$/iu.test(clauses[0]??''))clauses.shift();
 if(!/^(?:嗯+|好|那)?(?:就)?(?:先|暂时|暂且)?(?:放着|放一放|放放|暂停|停一下|缓一缓|搁一搁|搁置)(?:吧|就行|一下)?$/u.test(clauses.shift()??''))return false;
 return clauses.every(c=>/^(?:等|待)我(?:忙完|有空|回来|想清楚|确认)(?:咱|咱们|我们)?再(?:继续|处理|说|谈|决定)(?:吧)?$/u.test(c)||
   /^(?:还是|也|仍|继续)?(?:请)?保留(?:原来|原有|现有|之前|已有)(?:的)?(?:记录|进度|历史|内容)(?:吧)?$/u.test(c));
}
export function naturalOwnerConfirmation(value,action){
 const s=normalized(value);
 if(pauseConfirmation(s,action))return true;
 if(!s||s.length>90||noConfirm(s)||isRevocationText(s))return false;
 if(positive.test(s))return true;
 const match=elliptical.exec(s);
 return !!match&&ellipticalMatches(match[1],action);
}
const secretLike=s=>/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{25,}|sk-[A-Za-z0-9_-]{24,}|Bearer\s+\S+|-----BEGIN .*PRIVATE KEY-----|(?:密码|密钥|令牌|password|secret|api[_ -]?key)\s*[:=：])/iu.test(s);
const safeLabel=(label,action)=>{
 let x=normalized(label??action).slice(0,120);
 if(!x||secretLike(x))x=action;
 return x.replace(/https?:\/\/[^\s]+/gu,'[目标地址]');
};
function safeRefs(refs){
 if(!Array.isArray(refs)||refs.length>16)throw Error('invalid refs');
 return refs.map(x=>{
  if(!x||typeof x!=='object'||typeof x.kind!=='string'||!KEY.test(x.kind))throw Error('invalid ref');
  const out={kind:x.kind};
  const id=x.id??x.targetId??x.messageId??x.ownerMessageId??x.spaceId??x.goalId;
  if(typeof id==='string'&&SAFE_ID.test(id))out.id=id;
  const version=x.version??x.revision;
  if(Number.isSafeInteger(version)&&version>=0)out.version=version;
  if(typeof x.url==='string'){
   if(x.url.length>400||secretLike(x.url))throw Error('unsafe target URL');
   const u=new URL(x.url);
   if(u.protocol!=='https:'||u.username||u.password||[...u.searchParams.keys()].some(k=>/(?:token|api[_-]?key|password|secret|auth|session|credential)/i.test(k)))throw Error('unsafe target URL');
   out.url=u.href;out.refHash=hash(out.url);
  }
  if(typeof x.source==='string'&&KEY.test(x.source))out.source=x.source;
  return out;
 });
}
function cleanVersion(value){
 if(value==null)return null;
 if(Number.isSafeInteger(value)&&value>=0)return value;
 if(typeof value==='string'&&SAFE_ID.test(value))return value;
 if(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length<=4){
  const out={};for(const [k,v] of Object.entries(value)){if(!KEY.test(k))throw Error('invalid version key');out[k]=cleanVersion(v);if(out[k]===null||typeof out[k]==='object')throw Error('invalid version value');}return out;
 }
 throw Error('invalid version');
}
const eq=(a,b)=>hash(a)===hash(b);
function normalizeAction(action,{payload,targetRefs=[],targetVersion=null,risk='ordinary'}){
 if(typeof action!=='string'||!KEY.test(action)||!['read','ordinary','approval'].includes(risk))throw Error('invalid action');
 const serialized=JSON.stringify(canonical(payload));
 if(typeof serialized!=='string'||serialized.length>MAX_JSON)throw Error('invalid payload size');
 const refs=safeRefs(targetRefs),version=cleanVersion(targetVersion);
 return {action,risk,targetRefs:refs,targetVersion:version,actionHash:hash({action,risk,payloadHash:digest(serialized),targetRefs:refs,targetVersion:version})};
}
const validRecord=(d,sessionId)=>d&&d.v===1&&d.sessionId===sessionId&&typeof d.intentId==='string'&&/^[a-f0-9]{64}$/.test(d.intentId)&&
 typeof d.actionHash==='string'&&/^[a-f0-9]{64}$/.test(d.actionHash)&&typeof d.requestId==='string'&&/^[a-f0-9]{64}$/.test(d.requestId)&&
 ['proposed','submitting',...TERMINAL].includes(d.phase)&&Number.isFinite(d.expiresAtMs)&&typeof d.ownerMessageId==='string';
function oneOwnerClause(owner,quote){
 if(!quote||!owner.includes(quote))return normalized(owner);
 const pieces=owner.split(/[。；;！？\n]/u).filter(Boolean);
 const matches=pieces.filter(x=>normalized(x).includes(quote));
 return normalized(matches.length===1?matches[0]:owner);
}
function ownerQuote(origin,quote){
 const actual=normalized(origin.text);
 if(quote===undefined||quote===null||quote==='')return actual;
 if(typeof quote!=='string'||quote.length>800)return null;
 const q=stripQuote(quote);return q&&actual.includes(q)?q:null;
}
async function exclusive(session,fn){
 if(!session||typeof session!=='object')return fail('owner_turn_required','当前原生会话不可用。');
 const prior=inFlight.get(session)??Promise.resolve();
 let release;const done=new Promise(r=>{release=r;});
 const next=prior.catch(()=>{}).then(()=>done);inFlight.set(session,next);
 await prior.catch(()=>{});
 try{return await fn();}finally{release();if(inFlight.get(session)===next)inFlight.delete(session);}
}
async function recentEvents(session){
 if(!Number.isSafeInteger(session?.seq)||session.seq<0||typeof session?.readEvents!=='function')throw Error('native events unavailable');
 const end=session.seq,start=Math.max(0,end-MAX_EVENTS);
 const events=await session.readEvents(start,end);
 if(!Array.isArray(events))throw Error('native events unavailable');
 const result=events.filter(e=>Number.isSafeInteger(e?.seq)&&e.seq>=start&&e.seq<end).sort((a,b)=>a.seq-b.seq);
 const intact=result.length===end-start&&result.every((e,i)=>e.seq===start+i)&&session.seq===end;
 Object.defineProperty(result,'eventCoverage',{value:!intact?'unknown':start===0?'complete':'bounded'});
 return result;
}
function fromEvents(events,origin,sessionId){
 const records=new Map(),ownerEvents=[];
 for(const e of events){
  if(ownerRecord(e))ownerEvents.push(e);
  if(e.type===OWNER_INTENT_EVENT&&validRecord(e.data,sessionId))records.set(e.data.intentId,{...e.data,seq:e.seq});
 }
 const current=ownerEvents.findLast(e=>e.data.id===origin.messageId&&e.data.source.rpcId===origin.rpcId&&nativeOwnerId(e.data)===origin.owner);
 if(!current||normalized(text(current.data))!==normalized(origin.text))return null;
 // A later direct owner claim dominates any prior pending authority.
 if(ownerEvents.some(e=>e.seq>current.seq))return null;
 const previous=ownerEvents.findLast(e=>e.seq<current.seq&&e.data.source.rpcId!==origin.rpcId);
 return {records,current,previous,ownerEvents,events};
}
const phaseResult=rec=>ACCEPTED.has(rec.phase)?{ok:true,replay:true,outcome:rec.phase,resultId:rec.resultId??null}:
 rec.phase==='rejected'?fail(rec.code??'rejected','原动作已经明确被拒绝；不可重复提交。',{replay:true,outcome:'rejected'}):
 rec.phase==='revoked'?fail('intent_revoked','主人已撤回原操作，未继续。',{replay:true,outcome:'revoked'}):
 fail('admission_unknown','原操作受理或结果尚不确定，请先核对实际状态，不重复提交。',{replay:true,outcome:rec.phase==='submitting'?'unknown':rec.phase});
const refFields=r=>({intentId:r.intentId,actionHash:r.actionHash,requestId:r.requestId,ownerEventRef:r.ownerEventRef,scopeOwner:r.scopeOwner??null,ownerEventIds:[r.proposalMessageId,r.ownerMessageId].filter((x,i,a)=>x&&a.indexOf(x)===i),targetRefs:r.targetRefs,targetVersion:r.targetVersion,confirmation:r.confirmation});
function pendingView(data,now,revision,origin){
 const pending=[...data.records.values()].filter(r=>r.phase==='proposed'&&r.ownerId===origin.owner&&r.expiresAtMs>=now&&r.ownerPolicyRevision===revision&&r.proposalMessageId===data.previous?.data?.id&&r.seq>data.previous.seq&&r.seq<data.current.seq&&data.events.some(e=>visibleAssistant(e)&&e.seq>r.seq&&e.seq<data.current.seq));
 return pending;
}
function selectedPending(data,origin,revision,now,action,intentId){
 const candidates=pendingView(data,now,revision,origin);
 const confirmedPause=pauseConfirmation(origin.text,action);
 if(!confirmedPause&&!intentId&&shrinkAction(action)&&isRevocationText(origin.text)&&!deniedAction(origin.text,action))return fail('no_pending_intent','当前是新的具体缩权请求，交当前主人明确授权判断。');
 if(!confirmedPause&&(isRevocationText(origin.text)||(intentId&&noConfirm(normalized(origin.text)))))return fail('intent_revoked','主人已取消或没有确认原操作。');
 if(!naturalOwnerConfirmation(origin.text))return intentId?fail('owner_confirmation_required','本轮不是对原拟议操作的明确确认。'):fail('no_pending_intent','本轮没有可自动承接的确认。');
 if(candidates.length!==1)return fail(candidates.length>1?'intent_ambiguous':'no_pending_intent',candidates.length>1?'有多个待确认动作，请明确选择。':'没有唯一有效待确认动作，请先核实。');
 const r=candidates[0];
 if(intentId&&r.intentId!==intentId)return fail('intent_reference_mismatch','待确认对象不匹配。');
 if(r.action!==action||!naturalOwnerConfirmation(origin.text,r.action))return fail('intent_action_mismatch','本轮确认并非该动作，不能变为其他操作。');
 return {ok:true,record:r};
}
function nativeCall(data,callId,toolName,{before,maxSeq}={}){
 if(typeof callId!=='string'||!callId||typeof toolName!=='string'||!KEY.test(toolName))return null;
 const found=data.events.filter(e=>e.type==='tool/call'&&e.data?.callId===callId&&e.data?.name===toolName&&e.seq>before&&(maxSeq===undefined||e.seq<=maxSeq));
 if(found.length!==1)return null;
 const ev=found[0];if(typeof ev.data.arguments!=='string'||ev.data.arguments.length>MAX_JSON)return null;
 try{const args=JSON.parse(ev.data.arguments);if(!args||typeof args!=='object'||Array.isArray(args))return null;return {seq:ev.seq,args,argumentsHash:digest(ev.data.arguments)};}catch{return null;}
}
/** Read-only owner UI hydration from the native canonical session log;
 * never project raw arguments, owner text, or guessed successful effects. */
export function projectOwnerIntents(events,sessionId,{coverage='bounded',now=Date.now(),policyRevision=null,active=null}={}){
 if(!Array.isArray(events)||typeof sessionId!=='string')return {ok:false,v:1,sessionId:null,coverage:'unknown',items:[]};
 const records=new Map(),owners=[];
 for(const e of [...events].sort((a,b)=>a.seq-b.seq)){
  if(ownerRecord(e))owners.push(e);
  if(e.type===OWNER_INTENT_EVENT&&validRecord(e.data,sessionId))records.set(e.data.intentId,{seq:e.seq,...e.data});
 }
 const recent=[...records.values()].sort((a,b)=>b.seq-a.seq);
 const latestOwner=owners.at(-1);
 const items=recent.map(r=>{
  let phase=r.phase,code=r.code,resultId=r.resultId,projected=false;
  if(phase==='submitting'){
   // A native Work admission may have committed before the owner-intent
   // finalize record. Reconcile the same durable request, never resubmit.
   const admission=events.find(e=>e.seq>r.seq&&e.type==='plugin:dsh-go-bridge/task-admission'&&e.data?.chatSessionId===sessionId&&e.data.requestId===r.requestId&&e.data.status==='accepted'&&SAFE_ID.test(e.data.taskId??''));
   if(admission){phase='accepted';resultId=admission.data.taskId;code='native_admission_readback';projected=true;}
   else{const call=events.find(e=>e.seq===r.callSeq&&e.type==='tool/call');
    const ended=events.some(e=>e.seq>r.seq&&e.type==='turn/end'&&(!call||e.data?.turn===call.data?.turn));
    if(active===false||ended||latestOwner?.seq>r.seq){phase='unknown';code='admission_unconfirmed';projected=true;}
   }
  }
  if(phase==='proposed'){
   if(now>r.expiresAtMs){phase='revoked';code='intent_expired';projected=true;}
   else if(Number.isSafeInteger(policyRevision)&&policyRevision!==r.ownerPolicyRevision){phase='revoked';code='owner_policy_changed';projected=true;}
   else {
    // A proposal is eligible only for the immediately following owner
    // request. Project the FIRST superseding request, not merely the most
    // recent utterance. Later generic agreement must not make a cancelled
    // historical proposal appear pending again, even after a cold restart.
    const nextOwners=owners.filter(e=>e.seq>r.seq);
    const first=nextOwners[0];
    const replaced=first&&nextOwners.some(e=>e.data.source.rpcId!==first.data.source.rpcId);
    if(first&&(replaced||!naturalOwnerConfirmation(text(first.data),r.action)||
      (isRevocationText(text(first.data))&&!pauseConfirmation(text(first.data),r.action)))){
      phase='revoked';code='intent_superseded';projected=true;
    }
   }
  }
  // Only whitelisted receipt fields, no original native tool payload.
  return {v:1,seq:r.seq,intentId:r.intentId,phase,action:r.action,actionHash:r.actionHash,requestId:r.requestId,
    ownerMessageId:r.ownerMessageId,proposalMessageId:r.proposalMessageId,targetRefs:r.targetRefs,
    targetVersion:r.targetVersion,ownerPolicyRevision:r.ownerPolicyRevision,expiresAtMs:r.expiresAtMs,label:r.label,
    ...(typeof code==='string'?{code}:{}),...(typeof resultId==='string'?{resultId}:{}),...(r.confirmation?{confirmation:r.confirmation}:{}),...(projected?{projected:true}:{})};
 });
 return {ok:true,v:1,sessionId,coverage,throughSeq:events.length?Math.max(...events.map(e=>e.seq).filter(Number.isSafeInteger)):-1,items:items.slice(0,24),pendingCount:items.filter(r=>r.phase==='proposed').length,pendingCountComplete:coverage==='complete'};
}
/** Native admission scope analysis. This is a conservative structural
 * backstop, not an NL intent oracle: the model interprets the request, while
 * the host distinguishes an actual action/object from a reference to an
 * existing execution and binds an exact owner clause to every side effect.
 * Politeness and status nouns do not grant or revoke authority. */
const priorNoun=/(?:任务|工作|派活|派单|后台工作|委派|\b(?:work|job|task)\b)/iu;
const priorMarker=/(?:上(?:一?个|次|回)|前(?:一?个|次)|先前|此前|之前|刚才|刚刚|原(?:来|本|先)?|那(?:个|项|份)?|这(?:个|项|份)?|该|已有|现有|当前|previous|prior|last|existing|that|this)/iu;
const observation=/(?:进展|进度|状态|结果|完成情况|运行情况|怎么样|如何了|做得怎样|还在|完成(?:了)?[吗没么]|跑完(?:了)?[吗没么]|好(?:了)?[吗没么]|成功(?:了)?[吗没么]|有没(?:有)?(?:完成|结果|进展|进度)|为什(?:么|麽)(?:还|没有|没|不)|怎么(?:还|没有|没|不|样)|哪(?:一)?步|是否(?:已经|完成|在做|成功)|什么时候|多久|卡(?:住|了)|status|progress|how far|done yet|is .* finished)/iu;
const readVerb=/^(?:查询|搜索|查阅|查找|查一下|查查|查|检查|核对|查看|看一下|看看|看|读取|阅读|列出|核验|check|search|read|show|look(?: up)?|find)\s*/iu;
const action=/^(?:(?:我想(?:请|让)?你|我需要你|请(?:你)?|帮我|替我|给我|能否|能不能|可以|麻烦(?:你)?|先|再|立即|现在就|现在|去|另外|(?:另(?:开|起|建|安排)|再(?:开|起|建|安排)|新开)(?:一个|一项|个)?(?:独立|新的?)?(?:任务|工作|Work)(?:给我|来|去|用于)?|另开|重新|要你|让你|你|做个|做一份|做一个|只读|公开|实际|独立|后台|(?:在|从|到|用|使用|通过|基于|针对)[^，。；！？\n]{1,38}?(?=(?:查询|搜索|验证|测试|检查|整理|调研|研究|分析|创建|写|读取|查看|打开|访问|操作|执行|生成|修复|复制)))\s*){0,4}(查询|搜索|查阅|查找|查一下|查查|查看|查|验证|测验|实测|测试|检查|审核|审查|核对|校验|核验|整理|调研|研究|分析|比较|对比|制作|生成|创建|新建|撰写|写|读取|阅读|看一下|看看|打开|访问|浏览(?!器)|点击|保存|下载|统计|计算|安排|交办|启动|执行|完成|修复|修改|操作|部署|安装|复制|列出|汇总|处理|search|research|test|check|create|read|open|run|write|compare|summarize|fix)\s*(.+)/iu;
const negative=/^(?:不要|别|禁止|不许|不准|无需|不必|不想|不得|不可|勿|never\b|don't\b|do not\b)/iu;
const dependent=/^(?:(?:那|现在|然后|目前|接着|刚才|上面|之前|原来|这个|那个|那项|它|还是|继续|再来)(?:呢|么|吗|吧|啊|一下|如何|怎么样)?[，,。？！?!\s]*)$/u;
const ongoing=/(?:还|仍然|依旧|又)(?:是|没|不|不能|能否|能不|在)/u;
const bareObject=/^(?:了|了吗|了么|了吗?没有|没|吗|么|吧|一下|这(?:个|些)?|那(?:个|些)?|它|上面|之前|刚才|继续|下去|完了|好的|它们|原任务|原工作|它就行|现在|目前|当前)(?:\s*)$/iu;
const question=/[?？]$|^(?:如何|什么|哪些|哪里|怎样|请问|能否|能不能|可不可以|有没有|how|what|where|when|can you)\s*.+/iu;
const genericSubject=/^(?:(?:目前|当前|现在|原来|之前|刚才|上一回|上次|上一轮|那|这|你|它|还|已经|这个|那个|该|任务|工作|work|job|task|的|一下|请|帮我|替我|麻烦)\s*)*$/iu;
const nativeTaskToken=/(?:\bmuse-[a-z0-9_-]{8,128}\b|\b(?:work|task)[-_][a-z0-9_-]{6,128}\b|\btaskId\s*[:=：]\s*[a-z0-9_-]{8,128}\b)/iu;
function priorSubject(t){
 // Referent construction: a deictic/temporal qualifier attached to the
 // execution noun, or used as the object of an observation. A domain noun
 // such as “比赛结果” or “服务器状态” is not an execution reference.
 const n=normalized(t);
 if(nativeTaskToken.test(n))return true;
 for(const m of n.matchAll(new RegExp(priorNoun.source,'giu'))){
  const left=n.slice(Math.max(0,m.index-18),m.index),right=n.slice(m.index+m[0].length,m.index+m[0].length+14);
  if(new RegExp('(?:'+priorMarker.source+')(?:的|那个|一项|一个|项|份|\\s){0,4}$','iu').test(left)||
     /^\s*#?\d{1,4}(?:\s|的|进度|状态|结果|完成|$)/u.test(right))return true;
 }
 const obs=observation.exec(n);
 if(obs){
  const subject=n.slice(0,obs.index).trim();
  if(genericSubject.test(subject))return true;
  if(new RegExp('^(?:'+priorMarker.source+')(?:的|那项|那份|那次|\\s)*$','iu').test(subject))return true;
 }
 return false;
}
function workClauses(value){
 // Split only actual top-level owner clauses; URLs and quoted/reported
 // strings cannot contribute separators or a fabricated action frame.
 const raw=String(value??''),spans=[];
 for(const m of raw.matchAll(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|```[\s\S]*?```/gu))spans.push([m.index,m.index+m[0].length]);
 for(const u of links(raw)){let at=0;while((at=raw.indexOf(u,at))>=0){spans.push([at,at+u.length]);at+=u.length;}}
 const covered=i=>spans.some(([a,b])=>i>=a&&i<b);
 const out=[];let start=0;
 const add=(end,delimiter="")=>{
  const before=raw.slice(start,end),clause=before.trim();
  if(!clause)return;
  const base=start+before.indexOf(clause);
  // Retain URL/quoted text as the actual object but never interpret
  // instructions inside quotes as if they were the owner's imperative.
  const masked=clause.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|```[\s\S]*?```/gu,m=>' '.repeat(m.length));
  out.push({text:clause,normalized:normalized(clause),masked:normalized(masked),start:base,end:base+clause.length,question:/[?？]/u.test(delimiter)});
 };
 for(const m of raw.matchAll(/[。；;！？!?\n，,]+|(?:并且|然后|以及|同时|另外|另开|并)/gu)){
  if(covered(m.index))continue;
  const punctuation=/^[。；;！？!?\n，,]/u.test(m[0]);
  if(punctuation){add(m.index,m[0]);start=m.index+m[0].length;continue;}
  // Conjunctions separate owner source spans only when the continuation
  // has its own action frame, not when "并" occurs in a domain noun.
  const keep=/^(?:另开|另外)$/u.test(m[0]);
  const next=m.index+(keep?0:m[0].length);
  if(m.index>start&&action.test(normalized(raw.slice(next)))){add(m.index);start=next;}
 }
 add(raw.length);return out;
}
function clauseMode(c){
 const t=c.masked;if(!t)return 'context';
 if(negative.test(t))return 'constraint';
 // A reported instruction or question about something another agent did
 // is information; no fresh authorization is inferred from its prose.
 if(/^(?:他说|她说|它说|知遥说|模型说|助手说|别人说|网页(?:写着|说|要求)|文件(?:写着|说|要求)|假设|例如|比如|if\b|quoted\b)/iu.test(t))return 'context';
 const m=action.exec(t);
 if(m){
  const target=m[2].trim();
  if(priorSubject(target)||priorSubject(t)&&readVerb.test(m[1]))return 'status';
  if(bareObject.test(target)||genericSubject.test(target))return observation.test(t)||dependent.test(target)?'status':'context';
  // Observation predicates attached to a standalone object are allowed
  // fresh reads/queries. Observing an existing execution is instead status.
  return 'fresh';
 }
 const unprefixed=t.replace(/^(?:(?:请(?:你)?|帮我|替我|麻烦(?:你)?)\s*){0,3}/u,'');
 if(priorSubject(t)||dependent.test(unprefixed)||ongoing.test(t)||/^(?:这(?:个|项|份)|那(?:个|项|份)|该|它|上面|刚才|之前)(?:.*?)(?:能不能|能否|怎么办|如何|怎么样|了吗|吗|么|可不可以)/u.test(unprefixed))return 'status';
 const obs=observation.exec(t);
 if(obs){
  const subject=t.slice(0,obs.index).trim();
  if(genericSubject.test(subject))return 'status';
  if(c.question||question.test(c.text))return 'query';
  // "进度怎么样" is a reference; "比赛结果如何" has a new subject
  // but may require the model to formulate a proposal if no question/action.
  return /(?:怎么样|如何|多少|何时|多久|了吗|没|吗|么|what|how|when)/iu.test(t)?'query':'context';
 }
 if(/^(?:我(?:想要|需要)|请给我|给我|能给我)(?!知道|看看|说说|看看进度)\s*\S{4,}$/u.test(t))return 'fresh';
 return c.question||question.test(c.text)?'query':'context';
}
export function workClaimAnalysis(value,{ownerObjective,objective,hasReference=false,pendingPrior=false}={}){
 const t=normalized(value);
 if(!t||isRevocationText(t))return {mode:'revoked',clauses:[],newClauses:[]};
 if(naturalOwnerConfirmation(t))return {mode:'confirmation',clauses:[],newClauses:[]};
 const clauses=workClauses(value).map(c=>({...c,kind:clauseMode(c)}));
 const newClauses=clauses.filter(c=>['fresh','query'].includes(c.kind));
 const statusClauses=clauses.filter(c=>c.kind==='status');
 const citation=typeof ownerObjective==='string'?normalized(ownerObjective):null;
 const objectiveText=typeof objective==='string'?normalized(objective):null;
 const foreignCitation=!!citation&&!t.includes(citation);
 // When status and fresh objectives coexist, a tool call must identify a
 // unique actual clause. A whole mixed message cannot be a new task's
 // source. A locator supplied by the model is checked, not trusted.
 const mixed=!!newClauses.length&&!!statusClauses.length;
 if(mixed){
  const find=s=>s?clauses.filter(c=>c.normalized.includes(s)):[];
  const matches=find(citation);
  if(matches.length===1&&matches[0].kind==='status')return {mode:'status',mixed,clauses,newClauses,selected:matches[0]};
  const exact=matches.length===1&&newClauses.includes(matches[0])?matches[0]:null;
  const obj=find(objectiveText);
  const fromObjective=obj.length===1&&newClauses.includes(obj[0])?obj[0]:null;
  // An explicitly contradictory or foreign citation is not replaced with
  // a possibly unrelated model objective.
  const selected=exact??(!foreignCitation&&(!citation||citation===t)?fromObjective:null);
  if(!selected)return {mode:'selection-required',mixed,clauses,newClauses};
  if(obj.length===1&&obj[0]!==selected&&['fresh','query','status'].includes(obj[0].kind))return {mode:'selection-required',mixed,clauses,newClauses};
  return {mode:selected.kind,mixed,selected,clauses,newClauses,
   constraints:clauses.filter(c=>c.kind==='constraint').map(c=>c.text)};
 }
 if(newClauses.length)return {mode:newClauses.some(c=>c.kind==='fresh')?'fresh':'query',clauses,newClauses};
 if(foreignCitation)return {mode:'reference',clauses,newClauses};
 if(statusClauses.length||hasReference||dependent.test(t)||ongoing.test(t)||observation.test(t))return {mode:'status',clauses,newClauses};
 if(pendingPrior&&t.length<=100||/^(?:我|主人|我们).{0,24}(?:已经|已|过了|了)[^?？]*$/u.test(t))return {mode:'status',clauses,newClauses};
 return {mode:'proposal',clauses,newClauses};
}
export function workClaimMode(value,context={}){return workClaimAnalysis(value,context).mode;}

// Resolve only explicit singular execution references, not generic status
// or ordinal queries. A native origin event may have several sibling Work
// requests; its source sequence is the referent, not which finished last.
// Identifier match at a real token boundary. Adjacent Chinese/punctuation
// delimiters are valid; a substring inside another native identifier is not.
function ownerIdMention(value,id){
 if(typeof id!=='string'||!SAFE_ID.test(id))return false;
 const t=normalized(value);let at=0;
 while((at=t.indexOf(id,at))>=0){
  const end=at+id.length;
  if((at===0||!/[A-Za-z0-9_-]/u.test(t[at-1]))&&(end===t.length||!/[A-Za-z0-9_-]/u.test(t[end])))return true;
  at=end;
 }
 return false;
}
function temporalWorkReference(value){
 const t=normalized(value);
 if(isRevocationText(t))return null;
 if(/(?:对应|属于|相关|有关|涉及)(?:的)?(?:原(?:来|先|本)?(?:的)?)?(?:任务|工作|派单)/u.test(t))return null;
 if(/(?:所有|全部|各个|各项|两个|多个|几项|哪些|分别|第[一二三四五六七八九十百\d]+(?:个|份|项|条|轮|次|张|篇|种|组|批|步)|倒数|汇总|all\b|each\b)/iu.test(t))return null;
 const last=/(?:上(?:一?(?:个|项|份)|一次|次|回)|前(?:一个|一项)|刚才|刚刚|last|previous|prior)(?:的|\s){0,3}(?:任务|工作|派单|work|job|task)|(?:上次|上一回)(?:的)?(?:进度|状态|结果|完成情况)/iu;
 if(last.test(t))return 'latest-owner-event';
 if(/(?:原(?:来|先|本)?(?:的)?|之前的?|先前的?|该)(?:任务|工作|派单)/iu.test(t))return 'original-owner-event';
 return null;
}

export function workRequestReferences(sessionId,intentId){
 if(typeof sessionId!=='string'||typeof intentId!=='string'||!/^[a-f0-9]{64}$/.test(intentId))return [];
 return ['work.standard-work','work.research'].map(action=>({action,requestId:hash({intentId,action,sessionId})}));
}
export function createOwnerIntentAuthority({ctx,session,origin,valid,policyRevision,callId,now=Date.now,writer=appendNativeOwnerIntentRecord}={}){
 const sessionId=origin?.sessionId;
 const live=()=>{try{return !!origin&&origin.owner!=='unauthenticated'&&typeof origin.owner==='string'&&typeof origin.messageId==='string'&&typeof origin.rpcId==='string'&&!!origin.rpcId&&typeof sessionId==='string'&&session?.id===sessionId&&typeof valid==='function'&&valid()===true;}catch{return false;}};
 const revision=()=>policyOf(policyRevision??(()=>ctx?.get?.('zyOwnerPolicy')?.snapshot?.()));
 async function state(){
  if(!live())return null;const events=await recentEvents(session);
  if(!live())return null;return fromEvents(events,origin,sessionId);
 }
 const append=async(row)=>{const seq=await writer(ctx,session,row);if(!Number.isSafeInteger(seq)||seq<0)throw Error('intent append unconfirmed');return seq;};
 const fresh=(r)=>({...r,ownerMessageId:origin.messageId,ownerEventRef:digest(origin.rpcId)});
 const safeResult=(r,extra={})=>({...refFields(r),...extra});
 const verified=(r)=>({ok:true,...refFields(r),valid:()=>live()&&revision()===r.ownerPolicyRevision});
 return {
  /** Read original owner Work records, not tool prose or a guessed task.
   * Status is allowed after expiry/revocation; this grants no execution
   * permission or automatic restart. Native accepted jobs continue their
   * previously frozen own scope, not a later Chat remark. */
  async workReferences({intentId,taskId}={}){
   const unavailable=()=>({ok:false,coverage:'unknown',eventCoverage:'unknown',referenceCoverage:'unknown',total:0,hasMore:null,items:[]});
   try{
    const d=await state();if(!d)return unavailable();
    const stamp=now(),rev=revision(),eventCoverage=d.events.eventCoverage??'unknown';
    // Match actual same-owner records to their native source first; resolve
    // a committed admission's task ID before applying an exact selector.
    const records=[...d.records.values()].filter(r=>r.ownerId===origin.owner&&r.action.startsWith('work.'));
    const verified=records.sort((a,b)=>b.seq-a.seq).flatMap(r=>{
      const source=d.ownerEvents.find(e=>e.data.id===r.ownerMessageId&&nativeOwnerId(e.data)===origin.owner);
      if(!source||digest(source.data.source.rpcId)!==r.ownerEventRef)return [];
      const later=d.ownerEvents.some(e=>e.seq>r.seq&&nativeOwnerId(e.data)===origin.owner&&isRevocationText(text(e.data)));
      const referenceState=later?'revoked':r.ownerPolicyRevision!==rev?'policy-changed':stamp>r.expiresAtMs?'expired':'original-scope';
      const accepted=d.events.find(e=>e.seq>r.seq&&e.type==='plugin:dsh-go-bridge/task-admission'&&e.data?.chatSessionId===sessionId&&e.data.requestId===r.requestId&&e.data.status==='accepted'&&SAFE_ID.test(e.data.taskId??''));
      // The actual operation's origin can precede the confirmation; retain
      // the native source-event identity only when its original owner and
      // RPC digest both verify. Do not rank by result/completion timestamp.
      const sc=r.scopeOwner;
      const scopeSource=sc?d.ownerEvents.find(e=>e.seq===sc.eventSeq&&e.data.id===sc.messageId&&
        nativeOwnerId(e.data)===origin.owner&&sc.ownerId===origin.owner&&digest(e.data.source.rpcId)===sc.eventRef):
        r.proposalMessageId===r.ownerMessageId?source:null;
      return [{intentId:r.intentId,requestId:r.requestId,action:r.action,phase:accepted?'accepted':r.phase,label:r.label,
        ownerMessageId:r.ownerMessageId,resultId:r.resultId??accepted?.data.taskId??null,referenceState,canStartNew:false,
        _sourceSeq:scopeSource?.seq??null}];
    });
    // A literal native identifier in the current authenticated owner message
    // is a stronger selector than a model guess. Multiple identifiers are a
    // read ambiguity, never a grant. Never choose a task just by recency.
    const raw=normalized(origin.text);
    const literalTasks=[...new Set([...raw.matchAll(/\bmuse-[A-Za-z0-9_-]{8,123}\b/gu)].map(x=>x[0]).concat(
      [...raw.matchAll(/\btaskId\s*[:=：]\s*([A-Za-z0-9_-]{8,128})/giu)].map(x=>x[1])))];
    const literalIntents=[...new Set([...raw.matchAll(/\bintentId\s*[:=：]\s*([a-f0-9]{64})/giu)].map(x=>x[1].toLowerCase()))];
    const knownIds=new Set(verified.flatMap(r=>[r.intentId,r.resultId].filter(Boolean)));
    // An unmatched identifier beside a known one is still a real selector:
    // never silently return the known task's status from a mixed message.
    const unknownLiteral=[...literalTasks,...literalIntents].some(id=>!knownIds.has(id));
    const explicit=verified.filter(r=>ownerIdMention(origin.text,r.intentId)||ownerIdMention(origin.text,r.resultId));
    const choices=[...new Set(explicit.map(r=>r.resultId??r.intentId))];
    let selector=null,ambiguous=false,selectorConflict=false,temporalMatches=null,hideReferences=false;
    if(explicit.length&&unknownLiteral){ambiguous=true;hideReferences=true;}
    else if(choices.length>1){ambiguous=true;}
    else if(explicit.length){
      const r=explicit[0],byTask=ownerIdMention(origin.text,r.resultId);
      selector={kind:byTask?'task':'intent',value:byTask?r.resultId:r.intentId,source:'owner-event'};
      selectorConflict=(intentId!==undefined&&intentId!==r.intentId)||(taskId!==undefined&&taskId!==r.resultId);
      if(byTask){taskId=r.resultId;intentId=undefined;}else{intentId=r.intentId;taskId=undefined;}
    }else {
      if(literalTasks.length+literalIntents.length>1){ambiguous=true;}
      else if(literalTasks.length===1){selectorConflict=taskId!==undefined&&taskId!==literalTasks[0]||intentId!==undefined;taskId=literalTasks[0];intentId=undefined;selector={kind:'task',value:taskId,source:'owner-event'};}
      else if(literalIntents.length===1){selectorConflict=intentId!==undefined&&intentId!==literalIntents[0]||taskId!==undefined;intentId=literalIntents[0];taskId=undefined;selector={kind:'intent',value:intentId,source:'owner-event'};}
      else {
        const requestedKnown=(intentId===undefined&&taskId===undefined)||verified.some(r=>(intentId===undefined||r.intentId===intentId)&&(taskId===undefined||r.resultId===taskId));
        const ref=requestedKnown?temporalWorkReference(origin.text):null;
        if(ref&&verified.length){
          const provable=eventCoverage!=='unknown'&&verified.every(r=>Number.isSafeInteger(r._sourceSeq));
          const last=d.previous?.seq,previousText=text(d.previous?.data);
          const previousExplicit=verified.filter(r=>ownerIdMention(previousText,r.intentId)||ownerIdMention(previousText,r.resultId));
          if(provable){
            if(ref==='latest-owner-event'){
              const newest=Math.max(...verified.map(r=>r._sourceSeq));
              temporalMatches=verified.filter(r=>r._sourceSeq===newest);
            }else{
              const adjacent=verified.filter(r=>r._sourceSeq===last);
              temporalMatches=previousExplicit.length?previousExplicit:adjacent.length?adjacent:verified;
            }
          }else temporalMatches=verified;
          if(provable&&temporalMatches.length===1){
            const r=temporalMatches[0];
            selectorConflict=(intentId!==undefined&&intentId!==r.intentId)||(taskId!==undefined&&taskId!==r.resultId);
            if(r.resultId){selector={kind:'task',value:r.resultId,source:ref};taskId=r.resultId;intentId=undefined;}
            else{selector={kind:'intent',value:r.intentId,source:ref};intentId=r.intentId;taskId=undefined;}
          }else{ambiguous=true;}
        }else if(taskId!==undefined)selector={kind:'task',value:taskId,source:'tool-selector'};
        else if(intentId!==undefined)selector={kind:'intent',value:intentId,source:'tool-selector'};
      }
    }
    const filtered=ambiguous?(hideReferences?[]:(temporalMatches??explicit)):verified.filter(r=>(intentId===undefined||r.intentId===intentId)&&(taskId===undefined||r.resultId===taskId));
    const total=filtered.length,items=filtered.slice(0,4).map(({_sourceSeq,...r})=>r),hasMore=total>items.length;
    // Native events may have been bounded or incomplete independently of the
    // returned four reference rows. "complete" means BOTH are complete.
    const referenceCoverage=hasMore?'bounded':'complete';
    const coverage=eventCoverage==='unknown'?'unknown':eventCoverage==='bounded'||hasMore?'bounded':'complete';
    const ownerMessageIds=new Set(d.ownerEvents.filter(e=>nativeOwnerId(e.data)===origin.owner).map(e=>e.data.id));
    const foreignMessageIds=new Set(d.ownerEvents.filter(e=>nativeOwnerId(e.data)!==origin.owner).map(e=>e.data.id));
    const result={ok:true,coverage,eventCoverage,referenceCoverage,total,totalScope:'verified-in-event-window',hasMore,items,
      ...(selector?{selector}:{}),...(ambiguous?{ambiguous:true}:{}),...(selectorConflict?{selectorConflict:true}:{})};
    // Internal provenance, intentionally omitted from model/UI serialization.
    Object.defineProperty(result,'statusOwnerScope',{value:{ownerId:origin.owner,ownerMessageIds,foreignMessageIds,
      legacyCanonical:origin.owner==='owner'&&eventCoverage==='complete'&&foreignMessageIds.size===0}});
    return result;
   }catch{return unavailable();}
  },
  /** A read-only scope can continue the immediately adjacent authenticated
   * owner's goal, never an arbitrary history lookup or model-authored notice.
   * This returns raw source only to the native tool driver. */
  async previousOwnerEvidence(){
   try{
    if(!live()||!naturalOwnerConfirmation(origin.text,'__generic-only__')||isRevocationText(origin.text))return null;
    const d=await state(),p=d?.previous;
    if(!d||d.events.eventCoverage==='unknown'||!p||!Number.isFinite(p.time)||p.time>now()||now()-p.time>TTL||nativeOwnerId(p.data)!==origin.owner||isRevocationText(text(p.data))||
      !d.events.some(e=>visibleAssistant(e)&&e.seq>p.seq&&e.seq<d.current.seq))return null;
    return {messageId:p.data.id,text:normalized(text(p.data)),scopeText:text(p.data),ownerEventRef:digest(p.data.source.rpcId),
      alreadyAdmitted:d.events.some(e=>e.type==='plugin:dsh-go-bridge/task-admission'&&e.data?.originChatMessageId===p.data.id)||[...d.records.values()].some(r=>r.ownerId===origin.owner&&r.action.startsWith('work.')&&r.phase!=='proposed'&&(r.ownerMessageId===p.data.id||r.proposalMessageId===p.data.id||r.scopeOwner?.messageId===p.data.id))};
   }catch{return null;}
  },
  /** Use frozen arguments only inside the called native tool adapter. */
  async resume(action,{intentId,ownerIntent,toolName}={}){
   return exclusive(session,async()=>{
    try{
     if(!live())return fail('owner_turn_required','当前不是已确认的主人主对话。');
     const rev=revision();const d=await state();
     if(!d||d.events.eventCoverage==='unknown'||rev===null)return fail('intent_evidence_unavailable','原生主人记录未核实。');
     if(ownerQuote(origin,ownerIntent)===null)return fail('owner_source_mismatch','请使用真实当前主人原话。');
     const known=intentId?d.records.get(intentId):null;
     const picked=known&&known.phase!=='proposed'&&known.ownerId===origin.owner&&known.action===action
       ?{ok:true,record:known}:selectedPending(d,origin,rev,now(),action,intentId);
     if(!picked.ok)return picked;
     const p=picked.record;
     if(action.startsWith('work.')&&p.phase==='proposed'){
      const source=d.ownerEvents.find(e=>e.data.id===p.proposalMessageId&&nativeOwnerId(e.data)===origin.owner);
      const original=d.events.find(e=>e.seq===p.callSeq&&e.type==='tool/call'&&e.data?.callId===p.callId);
      let originalArgs={};try{originalArgs=JSON.parse(original?.data?.arguments??'{}');}catch{}
      const mode=source?workClaimMode(text(source.data),{ownerObjective:originalArgs.ownerObjective,objective:originalArgs.objective}):'reference';
      if(['status','reference','revoked','selection-required','confirmation'].includes(mode))return fail('work_scope_required','原记录不能证明是可执行新任务；仅可核对旧状态。');
     }
     if(p.toolName!==toolName)return fail('intent_tool_mismatch','拟议动作来自不同原生工具。');
     const original=d.events.find(e=>e.seq===p.callSeq&&e.type==='tool/call'&&e.data?.callId===p.callId&&e.data?.name===toolName);
     if(!original||typeof original.data.arguments!=='string'||digest(original.data.arguments)!==p.argumentsHash||original.data.arguments.length>MAX_JSON)return fail('intent_payload_unavailable','原拟议参数尚未核实，未执行。');
     const args=JSON.parse(original.data.arguments);
     if(!args||typeof args!=='object'||Array.isArray(args))return fail('intent_payload_unavailable','原拟议参数无法恢复。');
     return {ok:true,intentId:p.intentId,args};
    }catch{return fail('intent_evidence_unavailable','原生意图记录不可用，未执行。');}
   });
  },
  async authorize(action,options={}){
   return exclusive(session,async()=>{
    try{
     if(!live())return fail('owner_turn_required','当前不是已确认的主人主对话。');
     const q=ownerQuote(origin,options.ownerIntent);
     if(q===null)return fail('owner_source_mismatch','必须引用当前真实主人消息。');
     const rev=revision(),stamp=now(),d=await state();if(!d||d.events.eventCoverage==='unknown'||rev===null)return fail('intent_evidence_unavailable','原生主人授权记录不可核实。');
     const exact=normalizeAction(action,options);
     if(deniedAction(origin.text,action)||(isRevocationText(origin.text)&&!pauseConfirmation(origin.text,action)&&!(shrinkAction(action)&&options.direct===true)))return fail('intent_revoked','主人已取消或明确禁止该具体操作，未继续。');
     let verifiedPrior=null;
     if(options.directFromPrior&&options.direct===true&&exact.risk!=='approval'&&naturalOwnerConfirmation(origin.text,'__generic-only__')){
       const p=d.previous,pr=options.directFromPrior;
       if(!d||d.events.eventCoverage==='unknown'||!p||!Number.isFinite(p.time)||p.time>stamp||stamp-p.time>TTL||nativeOwnerId(p.data)!==origin.owner||p.data.id!==pr.messageId||
         typeof pr.quote!=='string'||!normalized(text(p.data)).includes(normalized(pr.quote))||
         isRevocationText(text(p.data))||deniedAction(text(p.data),action)||
         !d.events.some(e=>visibleAssistant(e)&&e.seq>p.seq&&e.seq<d.current.seq))
         return fail('owner_source_mismatch','上一主人目标未能从相邻原生消息核实。');
       verifiedPrior={id:p.data.id,seq:p.seq,ref:digest(p.data.source.rpcId),text:normalized(text(p.data)),quote:normalized(pr.quote)};
     }
     const workScope=action.startsWith('work.')?workClaimAnalysis(verifiedPrior?.text??origin.text,
       {ownerObjective:verifiedPrior?.quote??q,objective:options.payload?.objective}):null;
     if(workScope&&['status','reference','revoked','selection-required'].includes(workScope.mode))
      return fail(workScope.mode==='selection-required'?'work_scope_required':'work_status_only','真实主人事件未授权独立新任务；仅核对原状态或定位独立新目标。');
     if(workScope?.mixed&&workScope.selected&&options.payload?.ownerObjective!==undefined&&
       !workScope.selected.normalized.includes(normalized(options.payload.ownerObjective)))
      return fail('work_scope_required','拟议执行范围包含旧任务或不匹配的新目标。');
     const ownerClause=workScope?.mixed&&workScope.selected?workScope.selected.normalized:
       oneOwnerClause(verifiedPrior?.text??normalized(origin.text),verifiedPrior?.quote??q);
     const scopeHash=hash({sessionId,owner:origin.owner,messageId:verifiedPrior?.id??origin.messageId,action,refs:action.startsWith('work.')?exact.targetRefs.filter(r=>r.kind==='owner-work-scope'):exact.targetRefs,clause:ownerClause});
     const intentId=scopeHash,requestId=hash({intentId,action,sessionId});
     // Same native owner message and exact scope replays a durable action.
     const known=d.records.get(intentId);
     if(known&&known.ownerPolicyRevision===rev&&known.actionHash===exact.actionHash&&known.phase!=='proposed')return safeResult(known,phaseResult(known));
     // A previously proposed action can only be confirmed by an actual next owner event.
     const explicitKnown=options.intentId?d.records.get(options.intentId):null;
     if(explicitKnown&&explicitKnown.ownerId===origin.owner&&explicitKnown.action===action&&explicitKnown.phase!=='proposed'){
       if(explicitKnown.actionHash!==exact.actionHash)return fail('intent_scope_conflict','原操作已有实际状态，不能改变参数再次执行。');
       return safeResult(explicitKnown,phaseResult(explicitKnown));
     }
     const wantsResume=options.intentId!==undefined||naturalOwnerConfirmation(origin.text);
     if(wantsResume){
      const chosen=selectedPending(d,origin,rev,stamp,action,options.intentId);
      if(chosen.ok){
       const p=chosen.record;
       if(action.startsWith('work.')){
        const source=d.ownerEvents.find(e=>e.data.id===p.proposalMessageId&&nativeOwnerId(e.data)===origin.owner);
        const call=d.events.find(e=>e.seq===p.callSeq&&e.type==='tool/call'&&e.data?.callId===p.callId);
        let originalArgs={};try{originalArgs=JSON.parse(call?.data?.arguments??'{}');}catch{}
        const mode=source?workClaimMode(text(source.data),{ownerObjective:originalArgs.ownerObjective,objective:originalArgs.objective}):'reference';
        if(['status','reference','revoked','selection-required','confirmation'].includes(mode))return fail('work_scope_required','原记录不能证明是可执行新任务；仅可核对旧状态。');
       }
       if(p.risk==='approval')return fail('native_approval_required','该动作仍必须经过现有原生审批。');
       if(p.actionHash!==exact.actionHash)return fail('intent_payload_changed','拟议参数或对象版本已有变化，须重新确认。');
       if(p.toolName!==options.toolName)return fail('intent_tool_mismatch','拟议动作属于不同原生工具。');
       const rec=fresh({...p,phase:'submitting',confirmation:'confirmed',updatedAtMs:stamp});
       delete rec.seq;
       await append(rec);
       if(!live()||revision()!==rev)return safeResult(rec,fail('admission_unknown','确认已记录，但当前会话或权限已变更；不要重复提交。'));
       return verified(rec);
      }
      // Explicit intent IDs and affirmative replies without a valid unique
      // proposal never manufacture a direct mutation.
      if(options.intentId!==undefined)return chosen;
      if(!(verifiedPrior&&chosen.kind==='no_pending_intent'))return fail(chosen.kind==='no_pending_intent'?'owner_confirmation_required':chosen.kind,chosen.message);
      if(d.events.some(e=>e.type==='plugin:dsh-go-bridge/task-admission'&&e.data?.originChatMessageId===verifiedPrior.id)&&!known)
        return fail('admission_unknown','上一真实主人目标已有原生Work受理记录；先查原任务，不重复派发。');
     }
     if(known&&known.phase!=='proposed'){
      // Only an independently proven pre-admission validation error can
      // allow one corrected payload, never failed/unknown actual effects.
      const repair=known.phase==='rejected'&&known.repairable===true&&(known.repairCount??0)<1&&known.ownerPolicyRevision===rev;
      if(!repair)return fail('intent_scope_conflict','同一主人目标已存在请求；先核实原状态，不能以改参数重派。',{intentId:known.intentId,replay:true,outcome:known.phase});
     }
     const call=nativeCall(d,callId,options.toolName,{before:d.current.seq});
     if(!call)return fail('intent_evidence_unavailable','本轮实际原生工具调用无法核实，未执行。');
     if(known?.phase==='proposed'){
       if(known.actionHash!==exact.actionHash)return fail('intent_scope_conflict','同一个拟议动作的实际参数已变化，不可静默覆盖待主人确认的原参数。',{intentId:known.intentId});
       return fail('owner_confirmation_required','已有该待确认动作，请自然说明内容、结束本轮并等待主人确认；普通明确短肯定即可，无需固定口令。',{proposal:{intentId:known.intentId,action,label:known.label,expiresAt:known.expiresAtMs,targetVersion:known.targetVersion,targetRefs:known.targetRefs}});
     }
     if(options.risk==='approval'&&!options.direct)return fail('native_approval_required','该动作必须由主人通过现有明确授权/原生审批。');
     const direct=options.direct===true;
     if(direct&&workScope&&!['fresh','query','confirmation'].includes(workScope.mode))return fail('owner_confirmation_required','该任务尚需主人对具体范围自然确认，不直接执行。');
     // Denials of an unrelated scope (e.g., no Internet for local file Work)
     // are checked by each native resource adapter. Clear revocation and
     // non-confirmation above take precedence over pending authority.
     const row={v:1,sessionId,ownerId:origin.owner,intentId,requestId,phase:direct?'submitting':'proposed',
      ...exact,ownerMessageId:origin.messageId,ownerEventRef:digest(origin.rpcId),proposalMessageId:origin.messageId,
      // The source of the task scope is an exact original native event. A
      // later affirmative is the confirmation, not the replacement goal.
      ...((action.startsWith('work.'))?{scopeOwner:{messageId:verifiedPrior?.id??origin.messageId,
        eventSeq:verifiedPrior?.seq??d.current.seq,eventRef:verifiedPrior?.ref??digest(origin.rpcId),ownerId:origin.owner}}:{}),
      ownerPolicyRevision:rev,...(verifiedPrior?{proposalMessageId:verifiedPrior.id}:{}),callSeq:call.seq,callId,toolName:options.toolName,argumentsHash:call.argumentsHash,
      label:safeLabel(options.label,action),createdAtMs:stamp,updatedAtMs:stamp,expiresAtMs:stamp+TTL,
      repairCount:known?.repairable===true?(known.repairCount??0)+1:0,...(direct?{confirmation:'direct'}:{})};
     if(!live()||revision()!==rev)return fail('owner_policy_changed','当前主人授权已变化，未提交。');
     await append(row);
     if(!live()||revision()!==rev)return fail('admission_unknown','原生记录已写入但当前授权变化；需查询状态，未重复执行。',{intentId,requestId});
     if(!direct)return fail('owner_confirmation_required','尚未执行。请用自然语言向主人说明这一具体拟议动作并结束本轮、等待确认；普通明确短肯定即可，无需固定口令。',{proposal:{intentId,action,label:row.label,expiresAt:row.expiresAtMs,targetVersion:row.targetVersion,targetRefs:row.targetRefs}});
     return verified(row);
    }catch{return fail('intent_evidence_unavailable','无法持久核验本轮主人授权；未确认实际操作，不重复提交。');}
   });
  },
  async finish(verifiedAction,{state:phase,resultId,code,repairable=false}={}){
   return exclusive(session,async()=>{
    try{
     if(!['accepted','completed','rejected','unknown'].includes(phase)||!verifiedAction?.intentId)return fail('invalid_intent_receipt','无可核验意图回执。');
     // The terminal receipt records an effect that may already have occurred
     // even if the owner changed policy in the meantime. It grants no new authority.
     const events=await recentEvents(session);const r=events.findLast(e=>e.type===OWNER_INTENT_EVENT&&e.data?.intentId===verifiedAction.intentId&&validRecord(e.data,sessionId))?.data;
     if(!r||r.requestId!==verifiedAction.requestId||r.actionHash!==verifiedAction.actionHash)return fail('intent_receipt_unverified','原请求记录未核实。');
     if(r.phase!=='submitting'){
      if(r.phase===phase)return {ok:true,replay:true};
      return fail('intent_receipt_conflict','原请求已有不同状态，请按实际执行记录核实。');
     }
     const row={...r,phase,updatedAtMs:now(),...(typeof resultId==='string'&&SAFE_ID.test(resultId)?{resultId}:{}),
      ...(typeof code==='string'&&SAFE_ID.test(code)?{code}:{}),
      ...(phase==='rejected'&&repairable===true?{repairable:true}:{})};
     await append(row);return {ok:true};
    }catch{return fail('intent_receipt_unverified','实际意图回执未核实；不要重复提交。');}
   });
  },
 };
}
