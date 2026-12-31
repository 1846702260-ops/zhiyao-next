// A transient execution-pressure view for the native permanent Chat. No new
// planner, scheduler, model call, task store, or permission. The existing
// Work dispatch and receipt service remains the only background executor.
// The model sees real native progress and makes the route decision.
import {dispatchOutcome} from './control.js';
import {appendNativeForegroundYield,TASK_ADMISSION_EVENT} from './control-review.js';
const NAME='zy-chat:orchestration';
export const TEXT_READY='对话优先。日常直接答/办；适合长期、多阶段或并行的目标交给真实原生Work。同批只在全部受理结果返回后逐项自然报告，拒绝可修复项限一次，已受理/未知不重派。后台继续工作，主Chat及时结束并接收新消息；最后只按真实回执汇报。需要多步工具或可能等待时，先用一句自然语言向主人说明当前在做什么，再继续；不要长时间只有思考或工具调用而没有可见回复。';
export function orchestrationHint(state, now=Date.now()) {
  if(!state||state.owner!==true)return '';
  const elapsed=Math.max(0,Math.floor((now-state.startedAt)/1000));
  const queue=Number.isSafeInteger(state.queuedOwner)?state.queuedOwner:0;
  const batch=state.lastBatch?.length?state.lastBatch:null;
  const lines=[];
  if(batch){
    const names={accepted:'确已受理',repair:'明确未受理，可修正一次',rejected:'明确未受理',unknown:'受理未确认'};
    const stages=batch.map((r,i)=>'第'+(i+1)+'项 '+(names[r.state]??'尚无确认')+
      (r.taskId?'（任务ID '+r.taskId+'）':'')+(r.kind?' ['+r.kind+']':''));
    lines.push('最近一次已结算原生派活批次：'+stages.join('；')+'。逐项依据各自工具结果自然报告；只有明确未提交且可修复的分支才可纠正一次。受理/未知分支不能重新提交。');
  }
  if(queue>0)lines.push('已有 '+queue+' 条真实主人新消息进入下一轮队列。它们不是取消旧任务，也不属于旧任务授权；尽快报告已受理/未受理/未知，适合独立执行的剩余范围按原任务授权交给Work，勿轮询或等待；保留未完成范围，不宣称没做过的事。随后让新消息独立处理。');
  if(state.workAccepted)lines.push('本轮已有原生 Work 受理回执。仅在确有另一独立目标或可明确修正的未提交项时继续派活；不要等待/轮询运行中的子任务。现在用自然语言报告已确认的受理或进度并结束本轮，让主Chat可接收新消息；最终结果由原生回执返回。若尚有未受理步骤，不能说已派出。');
  else if(state.steps>=3||state.directTools>=2||elapsed>=8)
    lines.push('主Chat目前已经历 '+state.steps+' 个实际模型步骤、'+state.directTools+' 次直接工具操作，约 '+elapsed+' 秒。'+
      (state.visibleText?'':'本轮尚无可见助手文本；请现在先用一句自然语言向主人报告真实进度，再继续。')+
      '请重估尚未完成的部分：若仍需多步、等待或独立探索，将剩余范围交给真实原生 Work，保留已完成的证据和副作用，不重做；若当前已有可靠答案，直接结束。若确有必要继续一次短操作，先自然说明真实进度，不编造工具或回执。不要在主Chat反复试同一失败路径。');
  return lines.join('\n');
}
const ownerMessage=m=>m?.source?.kind==='user'&&typeof m.source.rpcId==='string'&&!!m.source.rpcId&&(!m.source.principal||m.source.principal.kind==='owner');
const delegation=(name,args)=>{
  if(!['zy_read','workflow'].includes(name))return false;
  if(typeof args==='string')try{args=JSON.parse(args);}catch{return false;}
  if(name==='workflow')return args?.run_in_background===true;
  return ['standard-work','research'].includes(args?.action)&&args.operation!=='applications';
};
const resultText=content=>Array.isArray(content)?content.filter(x=>x?.type==='text').map(x=>x.text??'').join('\n'):String(content??'');
const hasVisibleAssistantText=message=>{
  const content=message?.content;
  if(typeof content==='string')return !!content.trim();
  return Array.isArray(content)&&content.some(part=>part?.type==='text'&&typeof part.text==='string'&&!!part.text.trim());
};
const safeId=v=>typeof v==='string'&&/^[a-zA-Z0-9_/-]{1,128}$/.test(v)?v:null;
export function mountChatOrchestration(ctx,{now=Date.now}={}){
  const states=new WeakMap();
  const active=agent=>agent?.session&&ctx.get('agents')?.get(agent.id)===agent&&
    ctx.get('agentPresets')?.presetForSession(agent.session)==='dsh-go-companion';
  ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
    if(!active(agent)||message?.source?.kind!=='user')return;
    const s=message.source;
    const owner=typeof s.rpcId==='string'&&!!s.rpcId&&(!s.principal||s.principal.kind==='owner');
    const old=states.get(agent.session);
    if(!old||old.turn!==turn)states.set(agent.session,{turn,owner,startedAt:now(),steps:0,directTools:0,visibleText:false,workAccepted:false,toolCalls:new Map(),stepsByCall:new Map(),batches:new Map(),lastBatch:null,admittedTasks:new Set(),nativeWorkflowJobs:new Map(),lastBatchStep:null,stepOtherCalls:new Set(),keepForeground:new Set(),yielded:false});
    else if(!owner)old.owner=false;
    // New owner messages in the same native turn are not cancellation.
    // Start fresh only if previous scope was unrelated/new turn; keep actual
    // pressure counters while that same synchronous turn is still occupied.
  });
  ctx.on('session/event',(session,event)=>{
    const state=states.get(session);if(!state)return;
    if(event.type==='turn/end'){states.delete(session);return;}
    const d=event.data??{};
    if(d.turn!==undefined&&d.turn!==state.turn)return;
    if(event.type==='assistant/message'&&hasVisibleAssistantText(d.message))state.visibleText=true;
    if(event.type==='step/start')state.steps++;
    if(event.type==='job/registered'&&d.kind==='workflow'&&d.owner===session.id&&safeId(d.jobId)&&d.toolCall?.callId===d.toolCall?.rootCallId&&
      state.toolCalls.get(d.toolCall.callId)==='workflow'&&state.stepsByCall.has(d.toolCall.callId)){
      state.nativeWorkflowJobs.set(d.toolCall.callId,d.jobId);
    }
    if(event.type===TASK_ADMISSION_EVENT&&d.chatSessionId===session.id&&d.status==='accepted'&&safeId(d.taskId)){
      state.admittedTasks.add(d.taskId);
    }
    if(event.type==='tool/call'){
      state.toolCalls.set(d.callId,d.name);
      if(d.name!=='zy_read')state.directTools++;
      if(delegation(d.name,d.arguments)){
        // The model may identify a separate foreground question to finish
        // after delegation. Preserve that explicit choice and mixed direct
        // tool batches; no forced loss of unsubmitted scope.
        try{const a=typeof d.arguments==='string'?JSON.parse(d.arguments):d.arguments;if(a?.foreground==='continue')state.keepForeground.add(d.step);}catch{state.keepForeground.add(d.step);}
        const batch=state.batches.get(d.step)??new Map();
        batch.set(d.callId,{callId:d.callId,state:'unknown',kind:null,taskId:null,originType:d.name==='workflow'?'native-workflow':null});
        state.batches.set(d.step,batch);state.stepsByCall.set(d.callId,d.step);
      }else state.stepOtherCalls.add(d.step);
    }
    if(event.type==='tool/result'){
      const id=d.message?.toolCallId;
      if(state.toolCalls.get(id)==='zy_read')state.directTools++;
      const batch=state.batches.get(state.stepsByCall.get(id));
      if(batch?.has(id)){
        if(state.toolCalls.get(id)==='workflow'){
          const jobId=state.nativeWorkflowJobs.get(id);
          // Actual top-level native job/registered with exact owner/call and
          // settled native success, not the model renderer's 'started' prose.
          const accepted=!!jobId&&d.message?.isError===false;
          batch.set(id,{callId:id,state:accepted?'accepted':'unknown',kind:accepted?'native-workflow-job':'admission_unconfirmed',taskId:null,nativeJobId:jobId??null,originType:'native-workflow'});
          if(accepted)state.workAccepted=true;
        }else{
          const outcome=dispatchOutcome(resultText(d.message?.content));
          const kind=safeId(outcome.result.kind??outcome.result.code);
          batch.set(id,{callId:id,state:d.message?.isError?'unknown':outcome.state,kind,taskId:safeId(outcome.result.taskId)});
          if(outcome.state==='accepted'&&!d.message?.isError)state.workAccepted=true;
        }
      }
    }
    if(event.type==='step/end'&&state.batches.has(d.step)){
      // By native step/end every sibling tool result is durable or marked
      // unknown. Never derive the batch from one successful tool's promise.
      state.lastBatch=[...state.batches.get(d.step).values()];state.lastBatchStep=d.step;
      state.batches.delete(d.step);
    }
  });
  ctx.on('agent/disposed',({agent})=>states.delete(agent.session));
  ctx.inject(['systemPrompt'],scope=>{
    const prompt=scope.get('systemPrompt');
    if(typeof prompt?.context!=='function')return;
    const off=prompt.context({name:NAME,required:true,order:prompt.getContextOrder('WEB_SURFACE')+2,
      interpolate:false,text:({agent}={})=>{
        if(!active(agent))return '';
        const s=states.get(agent.session);if(!s||s.owner!==true)return '';
        // Native next-turn queue is authoritative; only count authenticated
        // owner messages, never inspect or merge their content into this turn.
        let queuedOwner=0;
        try{queuedOwner=agent.inbox?.nextTurn?.filter(ownerMessage).length??0;}catch{/* runtime may not expose queue */}
        const hint=orchestrationHint({...s,queuedOwner},now());
        // Required context is projected/replaced by the original DSH
        // runtime-context mechanism. No accumulating per-step notices.
        return TEXT_READY+(hint?'\n'+hint:'');
      }});
    scope.effect(()=>()=>off?.(),'zy-chat: native foreground/background execution pressure');
  });
  return {async afterNativeStep({agent,turn,step,signal}){
    // Native loop calls here only AFTER step/end and all tool/result commits,
    // BEFORE claiming any next-step owner input. No abort, no fake assistant
    // message, no clearing either inbox, no effect on Work's own agent.
    if(!active(agent)||signal?.aborted)return false;
    const s=states.get(agent.session);
    if(!s?.owner||s.turn!==turn||s.yielded||!s.workAccepted||s.lastBatchStep!==step||!s.lastBatch?.length||s.keepForeground.has(step)||s.stepOtherCalls.has(step))return false;
    const queue=agent.inbox?.nextTurn;
    const next=agent.inbox?.nextStep;
    if(!Array.isArray(queue)||!Array.isArray(next)||next.length!==0)return false;
    const queued=queue.filter(ownerMessage).length;if(queued<1)return false;
    const settled=s.lastBatch;
    const accepted=settled.filter(r=>r.state==='accepted'&&(r.taskId&&s.admittedTasks.has(r.taskId)||r.originType==='native-workflow'&&r.nativeJobId&&s.nativeWorkflowJobs.get(r.callId)===r.nativeJobId));
    if(accepted.length===0||accepted.length!==settled.filter(r=>r.state==='accepted').length)return false;
    const refused=settled.filter(r=>['repair','rejected'].includes(r.state)).length;
    const unknown=settled.filter(r=>r.state==='unknown').length;
    if(accepted.length+refused+unknown!==settled.length)return false;
    // A mixed batch must still receive its actual model's bounded repair /
    // natural settlement. A truthful host status is not a substitute for the
    // model reading the rejected sibling and explaining the result.
    if(refused||unknown)return false;
    const label='已确认 '+accepted.length+' 项后台任务受理，'+refused+' 项未受理，'+unknown+' 项受理尚未确认。正在后台的任务继续执行；未受理或未知的部分保留状态，不能当作完成。准备优先处理主人的新消息。';
    try{
      await appendNativeForegroundYield(ctx,agent.session,{v:1,sessionId:agent.id,turn,step,
        phase:'handoff-ready',reason:'owner-next-turn',queuedOwnerMessages:queued,
        accepted:accepted.length,rejected:refused,unknown,
        outcomes:settled.map(r=>({...(safeId(r.callId)?{callId:r.callId}:{}),state:r.state,kind:r.kind??null,taskId:r.taskId??null,...(r.nativeJobId?{nativeJobId:r.nativeJobId,originType:'native-workflow'}:{})})),
        message:label});
      // A newly steered message for THIS turn must remain in this turn.
      if(signal?.aborted||agent.inbox?.nextStep?.length!==0||!agent.inbox?.nextTurn?.some(ownerMessage))return false;
      s.yielded=true;return true;
    }catch{return false;}
  },markAccepted(session){
    // Called in-process only by the native coordinator after an actual
    // dispatch receipt. A tool output or model cannot forge this marker.
    const state=states.get(session);if(state)state.workAccepted=true;
  }};
}
