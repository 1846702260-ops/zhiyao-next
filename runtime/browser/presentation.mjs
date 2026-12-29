// Display is independent of the Work verdict. No content, tickets or client IDs are persisted.
export const reopenMs=45_000, initialMs=90_000, maximumMs=300_000;
export class Presentation {
  constructor(intent='available',now=()=>Date.now()){
    this.now=now;
    this.intent=intent==='show'?'show':'available';this.views=new Set();this.firstFrameAt=null;
    this.finishAt=null;this.until=null;this.verification='pending';this.currentFrameAt=null;this.terminal=false;
  }
  seen(view){
    if(!this.views.has(view))return false;
    if(!view.acked){view.acked=true;this.currentFrameAt??=this.now();this.firstFrameAt??=this.currentFrameAt;return true;}
    return false;
  }
  epochChanged(){this.currentFrameAt=null;}
  end(){this.terminal=true;this.views.clear();}
  join(view){this.views.add(view);}
  leave(view){
    const removed=this.views.delete(view);
    if(removed&&this.finishAt!=null&&!this.views.size){
      this.until=Math.min(this.finishAt+maximumMs,Math.max(this.until,this.now()+reopenMs));
    }
  }
  finish(verdict){
    if(this.finishAt!==null)return;
    this.finishAt=this.now();this.verification=verdict==='verified'?'verified':'insufficient';
    this.until=this.finishAt+(this.firstFrameAt===null?initialMs:reopenMs);
  }
  deadline(){
    if(this.finishAt===null||this.terminal)return null;
    return this.views.size?this.finishAt+maximumMs:this.until;
  }
  snapshot(){return {intent:this.intent,firstFrameAt:this.firstFrameAt,currentFrameAt:this.currentFrameAt,frameAcked:this.currentFrameAt!==null,
    viewers:this.views.size,retainUntil:this.deadline(),verification:this.verification};}
}
