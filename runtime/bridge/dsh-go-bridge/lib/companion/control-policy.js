import {createHash} from 'node:crypto';
import {checkedStream,receiptStream,transformFor} from './control-check.js';
import {chatCandidates,selectChatTurn} from './control-model.js';
import {wrapController,unwrapController} from './history-budget.js';

// The native owning session remains internal routing/budget/checkpoint
// metadata. Only the OpenCode transport header for the auxiliary memory
// operation receives a different opaque stable identity. Neither provider
// tools nor model output can choose this internal purpose.
export function opencodeTransportSession(request){
  if(!request?.sessionId)return undefined;
  if(!['zy-memory-aux','zy-growth-aux'].includes(request.purpose))return String(request.sessionId);
  const id=createHash('sha256').update(JSON.stringify([request.purpose+'-v1',request.sessionId,
    request.provider,request.model])).digest('hex');
  return (request.purpose==='zy-memory-aux'?'memos-helper-':'growth-helper-')+id.slice(0,48);
}

export function apply(ctx) {
  ctx.on('llm-pi-ai/request-headers',(request,headers,next)=>{
    const result=next();
    if (['custom-opencode-go','custom-go'].includes(request.provider) && request.sessionId &&
        (request.baseURL?.replace(/\/$/,'')==='https://opencode.ai/inference/go/openai/v1' ||
         (/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(request.baseURL) &&
          ctx.get('zyResearchBudget')?.localGoEndpoint===request.baseURL)))
      result.set('x-opencode-session',opencodeTransportSession(request));
    return result;
  });
  ctx.on('llm/stream',(options,next)=>{
    const transform=!['zy-memory-aux','zy-growth-aux'].includes(options.purpose) && options.sessionId && transformFor(options.messages);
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
      const settings=scope.get('zyOwnerPolicy')?.snapshot?.();
      const reset=selectChatTurn(agent,message,choices,{autoReasoning:settings?.chatAutoReasoning===true,allowChat:(key,selection)=>budget.allowChat?.(key,selection)});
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
