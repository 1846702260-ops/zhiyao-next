export function apply(ctx){
 if(!/^http:\/\/127\.0\.0\.1:\d+/.test(process.env.DEEPSEEK_BASE_URL))throw Error('isolated fixture only');
 let remaining=process.env.ZY_RECOVERY_CASE==='budget'?1:3;
 const routes=['deepseek-flash','deepseek-v4-pro'].map(model=>({provider:'deepseek-official',model,free:true,efforts:['default','off','high']}));
 ctx.provide('zyResearchBudget',{reserve:()=>remaining-->0,review:()=>true,routes:()=>routes,chatRoutes:routes,allowChat:()=>true});
}
