// Loaded only in a temporary DSH_HOME with the local synthetic provider.
export function apply(ctx) {
  if (!/^http:\/\/127\.0\.0\.1:\d+/.test(process.env.DEEPSEEK_BASE_URL)) throw Error('fixture only');
  let remaining = 1, reviews = 1;
  ctx.provide('zyResearchBudget', {reserve: () => remaining-- > 0, review: () => reviews-- > 0,
    chatRoutes:[{provider:'deepseek-official',model:'deepseek-flash',free:true,efforts:['off','high']}],
    allowChat:()=>true,
    routes: () => [{provider:'deepseek-official', model:'deepseek-flash', free:true, efforts:['default']}]});
}
