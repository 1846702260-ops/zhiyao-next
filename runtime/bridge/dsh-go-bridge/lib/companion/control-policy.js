import {checkedStream,receiptStream,transformFor} from './control-check.js';
import {chatCandidates,selectChatTurn} from './control-model.js';
import {wrapController,unwrapController} from './history-budget.js';

export function apply(ctx) {
  ctx.on('llm-pi-ai/request-headers',(request,headers,next)=>{
    const result=next();
    if (['custom-opencode-go','custom-go'].includes(request.provider) && request.sessionId &&
        (request.baseURL?.replace(/\/$/,'')==='https://opencode.ai/inference/go/openai/v1' ||
         (/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(request.baseURL) &&
          ctx.get('zyResearchBudget')?.localGoEndpoint===request.baseURL)))
      result.set('x-opencode-session',String(request.sessionId));
    return result;
  });
  ctx.on('llm/stream',(options,next)=>{
    const transform=options.sessionId && transformFor(options.messages);
    if (typeof transform==='string') return receiptStream(transform);
    return transform ? checkedStream(next(),transform) : next();
  });
  let warm=()=>{};
  ctx.inject(['zyResearchBudget','llm'],scope=>{
    const budget=scope.get('zyResearchBudget');
    if (!Array.isArray(budget.chatRoutes)) return;
    let choices=[];
    const restores=new Map();
    let loading;
    warm=()=>{
      if (choices.length) return;
      loading ??= chatCandidates(scope.get('llm'),budget.chatRoutes)
        .then(ready=>{choices=ready;}).finally(()=>{loading=undefined;});
      return loading;
    };
    scope.effect(()=>()=>{warm=()=>{};});
    scope.on('agent/inbox/inserted',()=>{void warm();});
    const restore=session=>{
      const reset=restores.get(session);
      restores.delete(session);
      reset?.();
    };
    scope.on('agent/inbox/claimed',({agent,message})=>{
      if (scope.get('agentPresets')?.presetForSession(agent.session)!=='dsh-go-companion') return;
      if (restores.has(agent.session)) return;
      const reset=selectChatTurn(agent,message,choices,budget);
      if (reset) restores.set(agent.session,reset);
    });
    scope.on('session/event',(session,event)=>{
      if (event.type==='turn/end' && restores.has(session)) queueMicrotask(()=>restore(session));
    });
    scope.on('agent/disposed',({agent})=>restores.delete(agent.session));
    scope.effect(()=>()=>{for (const session of restores.keys()) restore(session);});
  });
  ctx.inject(['sessionController'], scope => {
    const controller = scope.get('sessionController');
    wrapController(controller);
    scope.effect?.(() => () => unwrapController(controller));
  });
  ctx.provide('zyControlPolicy', Object.freeze({enabled: true, warm:()=>warm()}));
}
