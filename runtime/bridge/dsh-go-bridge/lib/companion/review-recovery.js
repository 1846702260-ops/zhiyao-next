// Existing native receipt/review authority, driven only by the exact affected
// session. This is an in-process event coalescer, not another scheduler,
// persisted queue, or model admission. Startup recovery still uses its
// existing single global retry directly.
export function createReviewRecovery({getTasks,isActiveChat,schedule=setImmediate,onError=()=>{}}) {
  const chats=new Map(),works=new Map();
  let disposed=false;
  const valid=id=>typeof id==='string'&&id.length>0;
  function active(id){try{return isActiveChat(id)===true;}catch{return false;}}
  function enqueue(map,id,run){
    if(disposed||!valid(id))return;
    const existing=map.get(id);
    if(existing){if(existing.running)existing.dirty=true;return;}
    const entry={running:false,dirty:false};
    map.set(id,entry);
    function pass(){
      schedule(async()=>{
        if(disposed||map.get(id)!==entry)return;
        entry.running=true;entry.dirty=false;
        try{await run(id);}catch{try{onError();}catch{/* diagnostics never alter authority */}}
        finally{
          entry.running=false;
          if(disposed||map.get(id)!==entry)return;
          // Requests while this pass is in flight collapse into one new pass.
          // A newer trigger during that next pass is not lost. Yield between
          // passes, so a burst does not monopolize the agent event loop.
          if(entry.dirty)pass();
          else map.delete(id);
        }
      });
    }
    pass();
  }
  function chat(id){
    // added may fire just before the native agent becomes visible; defer
    // the authoritative presence check until our event turn.
    if(!valid(id)||!getTasks())return;
    enqueue(chats,id,async sid=>{
      // The same Chat may have detached before the deferred pass starts.
      // Existing durable receipt remains pending until attach/idle.
      if(active(sid))await getTasks()?.retryReviews?.(sid);
    });
  }
  function work(id){
    if(!getTasks())return;
    enqueue(works,id,async sid=>{
      const outcome=await getTasks()?.onEnd?.(sid);
      if(!Array.isArray(outcome?.deferredChatSessionIds))return;
      for(const chatId of outcome.deferredChatSessionIds)chat(chatId);
    });
  }
  return {chat,work,dispose(){disposed=true;chats.clear();works.clear();}};
}
