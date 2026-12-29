import {ProfileError} from './profile.js';
const error=(code,message)=>({v:1,ok:false,error:{code,message}});
const statusFor={ 'not-found':404,'version-conflict':409,'readback-unconfirmed':409,'confirmation-required':400,'invalid-text':400 };
export async function ownerIdentityRoute({path,url,req,res,isOwner,profile,ownerPolicy,getMemory,send,readBody}){
  res.setHeader('Cache-Control','no-store');
  if(!isOwner)return send(res,403,error('denied','仅主人可读取或编辑此资料'));
  if(!['GET','POST'].includes(req.method))return send(res,405,error('method-not-allowed','不支持此方法'));
  if(req.method==='POST'&&req.headers['content-type']?.split(';')[0]!=='application/json')return send(res,400,error('invalid-content-type','需要 JSON'));
  try{
    if(path.endsWith('/persona')){
      if(!profile)return send(res,503,error('persona-unavailable','人格服务未就绪'));
      if(req.method==='POST')profile.update(JSON.parse((await readBody(req,100000)).toString('utf8')));
      const rules=ownerPolicy.snapshot();
      return send(res,200,{v:1,ok:true,profile:profile.snapshot(),ownerRules:{revision:rules.revision,configured:!!rules.rules},applies:'next-turn'});
    }
    const memory=getMemory();
    if(!memory)return send(res,503,error('native-memory-unavailable','原生记忆服务未就绪'));
    if(path.endsWith('/memory-forget-confirm')){
      if(req.method!=='POST')return send(res,405,error('method-not-allowed','仅支持 POST'));
      // The owner endpoint is a distinct interactive click witness, not a
      // model tool. No cross-origin browser can stage a destructive decision.
      let origin;
      try{origin=new URL(req.headers.origin??'');}catch{return send(res,403,error('origin-denied','需要同源主人确认'));}
      if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||
         origin.origin!==req.headers.origin||origin.host.toLowerCase()!==String(req.headers.host??'').toLowerCase()||
         req.headers['sec-fetch-site']==='cross-site')
        return send(res,403,error('origin-denied','需要同源主人确认'));
      const input=JSON.parse((await readBody(req,2000)).toString('utf8'));
      if(!input||Object.keys(input).some(k=>!['sessionId','approvalId','decision'].includes(k))||
         typeof input.sessionId!=='string'||!input.sessionId||input.sessionId.length>160||
         typeof input.approvalId!=='string'||!/^[a-f0-9-]{36}$/i.test(input.approvalId)||
         !['allow','deny'].includes(input.decision))
        return send(res,400,error('invalid-confirmation','需要原生审批 ID 与明确决定'));
      if(typeof memory.confirmForget!=='function')return send(res,503,error('native-memory-unavailable','审批服务未就绪'));
      const result=memory.confirmForget(input);
      if(!result?.ok)return send(res,result?.status??409,error(result?.code??'unverified','审批未生效，记忆未删除'));
      return send(res,200,{v:1,...result});
    }
    if(req.method==='GET'){
      const limit=url.searchParams.has('limit')?Number(url.searchParams.get('limit')):20;
      const view=await memory.list({category:url.searchParams.get('category')??'all',limit,cursor:url.searchParams.get('cursor')??undefined});
      return send(res,200,{v:1,ok:true,memory:view});
    }
    const input=JSON.parse((await readBody(req,8000)).toString('utf8'));
    if(!['entry.update','entry.forget'].includes(input?.action)||typeof input.id!=='string'||input.id.length>160||
       typeof input.expectedVersion!=='string'||!/^[a-f0-9]{16}$/.test(input.expectedVersion)||input.confirm!==true)
      return send(res,400,error('invalid-memory-edit','需指定原生条目、版本并确认'));
    const out=await memory.edit(input);
    if(!out?.ok||!out.verified)return send(res,statusFor[out?.kind]??409,error(out?.kind??'unverified',out?.message??'记忆操作尚未回读确认'));
    return send(res,200,{v:1,ok:true,...(input.action==='entry.forget'?{deletedId:out.id}:{entry:out.entry,replacedId:input.id}),verified:true});
  }catch(e){
    if(e instanceof ProfileError)return send(res,e.status,error(e.code,e.message));
    if(e?.status&&e?.code)return send(res,e.status,error(e.code,e.code));
    if(e instanceof SyntaxError)return send(res,400,error('invalid-json','JSON无效'));
    // Never include stored personal data or library source in server errors.
    return send(res,503,error('service-unavailable','暂时无法确认此项资料'));
  }
}
