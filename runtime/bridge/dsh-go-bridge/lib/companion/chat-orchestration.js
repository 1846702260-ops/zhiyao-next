// A transient execution-pressure view for the native permanent Chat. No new
// planner, scheduler, model call, task store, or permission. The existing
// Work dispatch and receipt service remains the only background executor.
// The model sees real native progress and makes the route decision.
const NAME='zy-chat:orchestration';
const TEXT_READY='主人当前对话优先。先判断任务是否能一次直接完成；普通问答、轻量查询与单次工具直接处理。需要多阶段、可能长期等待、编程/调查/多次命令、持续核验或并行工作的任务，默认选择原生独立 Work: zy_read 的 standard-work 或 research；你仍拥有原生全部工具。用本轮真实主人目标创建独立任务，不重复已完成的副作用。受理后用自然简短正文告诉主人已接手/实际派发状态，立即结束主Chat当前轮，允许主人继续交流；任务在宿主后台运行，真实回执返回此Chat。先给必要的自然确认，不把长串内部工具链留在聊天里。独立任务可并行派发；短任务不为派发而派发。';
export function orchestrationHint(state, now=Date.now()) {
  if(!state || state.owner!==true)return '';
  const elapsed=Math.max(0,Math.floor((now-state.startedAt)/1000));
  // These are reminders, never a capability cap or a hard task classifier.
  // A model may perform more steps locally if that really is the right route.
  if(state.steps<3 && state.directTools<2 && elapsed<12 && !state.workAccepted)return '';
  if(state.workAccepted)return '本轮已有原生 Work 受理回执。仅在确有另一独立目标时继续派活；不要等待/轮询运行中的子任务。现在用自然语言报告已确认的受理或进度并结束本轮，让主Chat可接收新消息；最终结果由原生回执返回。若尚有未受理步骤，不能说已派出。';
  return '主Chat目前已经历 '+state.steps+' 个实际模型步骤、'+state.directTools+' 次直接工具操作，约 '+elapsed+' 秒。请重估尚未完成的部分：若仍需多步、等待或独立探索，将剩余范围交给真实原生 Work，保留已完成的证据和副作用，不重做；若当前已有可靠答案，直接结束。若确有必要继续一次短操作，先自然说明真实进度，不编造工具或回执。不要在主Chat反复试同一失败路径。';
}
export function mountChatOrchestration(ctx,{now=Date.now}={}){
  const states=new WeakMap();
  const active=agent=>agent?.session&&ctx.get('agents')?.get(agent.id)===agent&&
    ctx.get('agentPresets')?.presetForSession(agent.session)==='dsh-go-companion';
  ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
    if(!active(agent)||message?.source?.kind!=='user')return;
    const s=message.source;
    const owner=typeof s.rpcId==='string'&&!!s.rpcId&&(!s.principal||s.principal.kind==='owner');
    const old=states.get(agent.session);
    if(!old||old.turn!==turn)states.set(agent.session,{turn,owner,startedAt:now(),steps:0,directTools:0,workAccepted:false,toolCalls:new Map()});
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
    if(event.type==='step/start')state.steps++;
    if(event.type==='tool/call'){
      state.toolCalls.set(d.callId,d.name);
      if(d.name!=='zy_read')state.directTools++;
    }
    if(event.type==='tool/result'&&state.toolCalls.get(d.message?.toolCallId)==='zy_read')state.directTools++;

  });
  ctx.on('agent/disposed',({agent})=>states.delete(agent.session));
  ctx.inject(['systemPrompt'],scope=>{
    const prompt=scope.get('systemPrompt');
    if(typeof prompt?.context!=='function')return;
    const off=prompt.context({name:NAME,required:true,order:prompt.getContextOrder('WEB_SURFACE')+2,
      interpolate:false,text:({agent}={})=>{
        if(!active(agent))return '';
        const s=states.get(agent.session);if(!s||s.owner!==true)return '';
        const hint=orchestrationHint(s,now());
        // Required context is projected/replaced by the original DSH
        // runtime-context mechanism. No accumulating per-step notices.
        return TEXT_READY+(hint?'\n'+hint:'');
      }});
    scope.effect(()=>()=>off?.(),'zy-chat: native foreground/background execution pressure');
  });
  return {markAccepted(session){
    // Called in-process only by the native coordinator after an actual
    // dispatch receipt. A tool output or model cannot forge this marker.
    const state=states.get(session);if(state)state.workAccepted=true;
  }};
}
