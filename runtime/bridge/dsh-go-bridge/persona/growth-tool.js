// Native Chat's own model may use genuine curated memory as evidence for
// incremental expression/interest growth. No extra agent or paid model call.
export function includePersonaGrowth(ctx,profile,getProof){
 const tool={name:'zy_persona_growth',host:'independent',
   description:'陈知遥的自然成长工具。仅主人启用人格成长后可用：先 list 获取原生已分类主人记忆与版本；只有基于真实可信来源、值得保留的少量兴趣/表达变化才 propose。核心身份、重要原则和权限不自动改变。主人非要求成长时不用机械调用；变化真实保存后可自然说明。不是新增记忆库或任务授权。',
   parameters:{type:'object',additionalProperties:false,required:['action'],properties:{
     action:{type:'string',enum:['list','propose']},
     type:{type:'string',enum:['interest','expression','core']},
     proposal:{type:'string',maxLength:360},sourceId:{type:'string',maxLength:160},sourceVersion:{type:'string',maxLength:16},
   }},output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
   async execute(args,exec){
     const proof=getProof()?.ownerOrigin(exec);
     if(!proof?.valid()||ctx.get('zyOwnerPolicy')?.blocked('memory-search'))return JSON.stringify({ok:false,reason:'owner_turn_required'});
     const plan=(exec.agent.loopCtx??exec.agent.ctx)?.get('planMode')?.get(exec.agent);
     const memory=ctx.get('zyCuratedMemory');
     if(!profile?.snapshot()?.growth.enabled||!memory)return JSON.stringify({ok:false,reason:'growth_disabled_or_memory_unavailable'});
     try{
       if(args.action==='list')return JSON.stringify({ok:true,entries:(await memory.list({limit:8})).entries});
       if(args.action!=='propose'||plan?.active||plan?.pending)return JSON.stringify({ok:false,reason:'read_only'});
       const result=await profile.propose(args,{evidence:async(id,version)=>{
         const item=await memory.evidence(id,version);
         return proof.valid()?item:null;
       }});
       return JSON.stringify({ok:true,proposal:result.proposal,deduplicated:result.deduplicated,notice:'已实际保存；自然告知有价值的变化，不宣称未执行的核心修改。'});
     }catch(e){return JSON.stringify({ok:false,reason:e?.code??'growth_unavailable'});}
   }};
 const visible=scope=>scope===undefined||ctx.get('agentPresets')?.presetForSession(scope?.session)==='dsh-go-companion'&&profile?.snapshot()?.growth.enabled;
 ctx.tools.include({get:(name,scope)=>name===tool.name&&visible(scope)?tool:undefined,getAll:scope=>visible(scope)?[tool]:[]});
}
