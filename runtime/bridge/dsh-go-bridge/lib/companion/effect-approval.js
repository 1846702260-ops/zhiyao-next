// File deletion in model-executed Chat and Work. Only the native observed
// filesystem version + a freshly delivered owner decision can release the
// existing provider CAS. No global grant, task approval, or model-supplied
// words authorize a deletion. This also covers model-executed manual Work.
// Direct non-agent owner filesystem operations retain native access controls.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,180}$/.test(v);
const fail=why=>{throw Object.assign(new Error(why),{code:'zy-owner-effect/confirmation-required'});};
const result=(status,body)=>({status,body});
const safeLabel=v=>typeof v==='string'&&v.length>0&&v.length<=600&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(v)&&!/(?:Bearer\s+\S+|-----BEGIN [^-]*PRIVATE KEY-----|(?:sk-|ghp_|github_pat_|xoxb-)[A-Za-z0-9_-]{12,}|\w+:\/\/[^/\s]*@|[?&](?:token|key|signature)=)/i.test(v);
const TOOL='zy_owner_delete_file';
export function installManagedDeleteApproval(ctx,{mustConfirm,policyRevision}={}){
 if(typeof mustConfirm!=='function'||typeof policyRevision!=='function')throw new TypeError('Trusted agent and owner-policy resolvers required');
 const revision=()=>{try{const n=policyRevision();return Number.isSafeInteger(n)&&n>=0?n:null;}catch{return null;}};
 const pending=new Map();
 // apply_patch performs an observed-version preflight and asks the same
 // waterfall again during actual commit. Reuse exactly once for that SAME
 // executor object/opaque native token, never a later tool invocation.
 const patchPreflightReceipts=new WeakMap();
 const reject=(status,code)=>result(status,{ok:false,error:{code}});
 // This method MUST only be mounted behind the authenticated owner HTTP
 // boundary. The app sends the separate native response after explicit click.
 const confirm=input=>{
   if(!input||Object.keys(input).some(k=>!['sessionId','approvalId','decision'].includes(k))||
      !validId(input.sessionId)||!validId(input.approvalId)||!['allow','deny'].includes(input.decision))return reject(400,'owner-effect/invalid');
   const row=pending.get(input.approvalId);
   if(!row||row.sessionId!==input.sessionId||row.signal.aborted||Date.now()>=row.expires)return reject(404,'owner-effect/not-pending');
   if(row.decision!==null)return reject(409,'owner-effect/already-decided');
   row.decision=input.decision;
   return result(200,{v:1,ok:true,accepted:true,sessionId:input.sessionId,approvalId:input.approvalId,decision:input.decision});
 };
 ctx.on('fs/delete-intent',async(target,exec,next)=>{
   const agent=exec?.agent;
   if(!agent)return next(); // Non-agent filesystem callers are unchanged.
   if(!agent.session)return fail('无法核实删除所属会话；未删除。');
   const rev=revision(),classification=await mustConfirm(agent);
   if(rev===null||revision()!==rev||classification!==true)return fail('无法核实删除所属会话；未删除。');
   // Resolve native observed version FIRST. Downstream refusal is final.
   const intent=await next();
   const version=intent?.version,key=target?.targetKey,path=target?.displayPath,host=exec.host?.id??null;
   if((host!==null&&!safeLabel(host))||!safeLabel(path)||!safeLabel(version)||typeof key!=='string'||!key||!validId(agent.id)||!exec.signal)
     return fail('无法安全显示目标或核对文件版本；未删除。');
   // exec.token is executor-assigned, not a model argument. The same
   // trusted patch call alone may consume its existing preflight receipt.
   const patch=exec.name==='apply_patch'&&typeof exec.token==='symbol'&&validId(exec.callId);
   const saved=patch?patchPreflightReceipts.get(exec)?.get(key):undefined;
   if(saved){
     patchPreflightReceipts.get(exec).delete(key);
     if(saved.rev!==rev||saved.agent!==agent||saved.token!==exec.token||saved.callId!==exec.callId||saved.path!==path||
        saved.host!==host||saved.version!==version||saved.signal.aborted||exec.signal.aborted||
        Date.now()>=saved.expires||await mustConfirm(agent)!==true||target.targetKey!==key||
        target.displayPath!==path||(exec.host?.id??null)!==host||intent.version!==version||Date.now()>=saved.expires||saved.signal.aborted||revision()!==rev)
       return fail('审批后的提交目标已变化或授权已失效；未删除。');
     return {version};
   }
   const scope=agent.ctx??ctx,sessions=scope.get('sessions'),approval=scope.get('approval');
   if(revision()!==rev||!sessions?.flush||!approval?.dshGoRequestTask)return fail('原生审批不可用；未删除。');
   const ttl=120000,expires=Date.now()+ttl,signal=AbortSignal.any([exec.signal,AbortSignal.timeout(ttl)]);
   signal.throwIfAborted();
   const {dshGoBindTaskDelivery}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-api-gateway')).href);
   const request={agent,toolName:TOOL,signal,...(validId(exec.callId)?{callId:exec.callId}:{}),
     reason:'将删除文件：'+path+'\n执行宿主：'+(host??'本机')+'\n文件版本：'+version+'\n影响：从原位置移除这一个文件；仅本次，不能由助手自动允许。'};
   const row={sessionId:agent.id,signal,expires,decision:null};let event=null,audit=null;
   const unbind=dshGoBindTaskDelivery(request,async obs=>{
     if(!audit||signal.aborted||obs?.agentId!==agent.id||event||!validId(obs?.eventId)||pending.has(obs.eventId))return fail('未证实原生审批已安全送达。');
     event=obs.eventId;pending.set(event,row);
   });
   try{
     const response=await approval.dshGoRequestTask(request,{asked:async({approvalId})=>{
       if(!validId(approvalId)||signal.aborted||await sessions.flush(agent.session)!==true)return fail('原生审批未持久化。');audit=approvalId;
     }});
     const same=event&&pending.get(event)===row&&audit&&response.approvalId===audit;
     if(!same||signal.aborted||Date.now()>=expires||await sessions.flush(agent.session)!==true||
        response.outcome!=='allowed-once'||row.decision!=='allow')return fail('未取得主人对当前文件的有效单次确认；未删除。');
     // The FS provider checks version atomically; never replace it with a
     // fresh stat or approve a different operation after the dialog.
     if(await mustConfirm(agent)!==true||revision()!==rev||target.targetKey!==key||target.displayPath!==path||(exec.host?.id??null)!==host||intent.version!==version||signal.aborted||Date.now()>=expires)return fail('会话、目标或版本已变化；未删除。');
     if(patch){
       let receipts=patchPreflightReceipts.get(exec);
       if(!receipts){receipts=new Map();patchPreflightReceipts.set(exec,receipts);}
       receipts.set(key,{agent,rev,token:exec.token,callId:exec.callId,path,host,version,signal,expires});
     }
     return {version};
   } finally {unbind();if(event&&pending.get(event)===row)pending.delete(event);}
 },{prepend:true});
 return Object.freeze({confirm});
}
