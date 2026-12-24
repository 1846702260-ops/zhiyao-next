// Loaded only in a temporary DSH_HOME with the local synthetic provider.
export function apply(ctx) {
  if (!/^http:\/\/127\.0\.0\.1:\d+/.test(process.env.DEEPSEEK_BASE_URL)) throw Error('fixture only');
  let remaining = 1;
  ctx.provide('zyResearchBudget', {reserve: () => remaining-- > 0});
}
