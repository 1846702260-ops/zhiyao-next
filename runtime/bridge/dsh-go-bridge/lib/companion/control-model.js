// Only host-approved free or explicitly metered candidates. Never infer cost
// from a provider name, and never change either existing Chat or Work.
export async function selectAnalysis(agent, routes, depth) {
  const llm = (agent.loopCtx ?? agent.ctx).get('llm');
  for (const route of routes) {
    if ((route.free !== true && route.meteredGrant !== true) || !route.provider || !route.model || !Array.isArray(route.efforts)) continue;
    const {provider, model} = route;
    const info = await llm.resolveModelInfo(provider, model);
    const available = info.reasoning?.efforts.map(e=>e.id) ?? [];
    const preferences = depth === 'deep' ? ['high','medium','low'] : ['low','medium','off'];
    const effort = preferences.find(id=>available.includes(id) && route.efforts.includes(id));
    if (!effort && !route.efforts.includes('default')) continue;
    const selection = {provider,model,...(effort ? {reasoningEffort:effort} : {})};
    await llm.resolveCallConfig(selection);
    agent.model.select(selection);
    return selection;
  }
  throw Error('No approved analysis route');
}
