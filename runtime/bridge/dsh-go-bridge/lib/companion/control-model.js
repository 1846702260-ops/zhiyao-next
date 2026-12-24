import {formulaPrefix} from './control-check.js';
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

// Resolve outside the turn. DSH fixes its selection synchronously just after
// inbox/claimed; a late lookup must never change a subsequent turn.
export async function chatCandidates(llm, routes) {
  const choices=[];
  for (const route of routes) {
    if (!(route.free===true || route.meteredGrant===true) || !Array.isArray(route.efforts)) continue;
    const {provider,model}=route;
    try {
      const info=await llm.resolveModelInfo(provider,model);
      for (const {id} of info.reasoning?.efforts??[]) {
        if (!route.efforts.includes(id)) continue;
        const selection={provider,model,reasoningEffort:id};
        await llm.resolveCallConfig(selection);
        choices.push({selection,free:route.free===true});
      }
    } catch { /* An unresolved adapter supplies no further choices. */ }
  }
  return choices.sort((a,b)=>Number(b.free)-Number(a.free));
}

function same(a,b) {
  return a && b && a.provider===b.provider && a.model===b.model && a.reasoningEffort===b.reasoningEffort;
}

export function selectChatTurn(agent,message,choices,policy) {
  const source=message.source;
  const review=source?.kind==='plugin:dsh-go-bridge' && source.form==='notice' &&
    message.id && message.content[0]?.text?.startsWith(formulaPrefix);
  if (!choices.length || (!review && (source?.kind!=='user' || !source.rpcId ||
      (source.principal!==undefined && source.principal?.kind!=='owner')))) return;
  const current=agent.model.current();
  if (!current) return;
  const text=message.content.filter(c=>c.type==='text').map(c=>c.text).join('\n').trim();
  if (!text || /^补充[：:]/u.test(text)) return;
  const fast=/快答|简答|简单说|不必深入|不要深入/u.test(text);
  const deep=!fast && (/深入|详细分析|逐步推理/u.test(text) ||
    text.length>=400 || message.content.some(c=>c.type!=='text'));
  const order=review?['low','off']:deep?['high','medium','low']:fast?['off','low']:['low','medium'];
  const permitted=choices.filter(({selection:s})=>(!review && policy.autoModel===true) ||
    (s.provider===current.provider && s.model===current.model));
  const tier=permitted.filter(c=>c.free===permitted[0]?.free);
  const choice=order.map(level=>tier.find(c=>c.selection.reasoningEffort===level)).find(Boolean);
  if (!choice || same(choice.selection,current) ||
      policy.allowChat?.(review?message.id:source.rpcId,choice.selection)!==true) return;
  agent.model.select(choice.selection);
  return ()=>{
    if (same(agent.model.current(),choice.selection)) agent.model.select(current);
  };
}
