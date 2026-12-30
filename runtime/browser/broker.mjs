import {Presentation} from './presentation.mjs';
import {publicTarget,safeNavigation} from './network.mjs';
import {fork} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {isAbsolute} from 'node:path';
import {isIP} from 'node:net';
import {trustedPath} from './isolation.mjs';

function checkIsolation(config){
  if(config.fixture){
    const url=new URL(config.fixture);
    if(url.origin!==config.fixture||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||
        config.allowedOrigins.some(o=>o!==config.fixture))throw Error('fixture must be loopback only');
    return;
  }
  if(!Number.isInteger(config.workerUid)||config.workerUid<=0||config.workerUid===process.getuid()||
      !config.launcher||!isAbsolute(config.launcher))throw Error('dedicated browser account required');
  trustedPath(config.launcher);
}

export const ended=state=>['completed','stopped','failed'].includes(state);
export class Broker extends EventEmitter{
  constructor(config,row,publish){
    super();
    const {taskId,chat,work,plan}=row;
    const {hostId,ownerId,profileId}=config;
    this.scope={taskId,chatSessionId:chat?.sessionId??null,workSessionId:work?.sessionId??null,hostId,ownerId,profileId,manual:row.manualBrowser===true,requestedMode:plan.browserMode??'auto',
      browserId:plan.browserId,urls:plan.urls,origin:new URL(plan.urls[0]).origin};
    this.presentation=new Presentation(this.scope.manual?'show':plan.presentationIntent);
    this.ownerHandoffRequested=plan.ownerHandoffRequested===true&&plan.presentationIntent==='show';
    this.ownerOnlyControl=false;
    this.wireSeq=row.browser.seq??0;
    this.view={...row.browser,presentation:this.presentation.snapshot()};
    this.publish=publish;
    this.config=config;
    this.pending=new Map();
  }
  update(state){
    if(ended(this.view.state)||state.seq<=this.wireSeq)return;
    if(state.controlEpoch!==this.view.controlEpoch)this.presentation.epochChanged();
    if(ended(state.state))this.presentation.end();
    this.wireSeq=state.seq;
    this.view={...state,seq:this.view.seq+1,workFinished:!!this.viewTimer,ownerOnlyControl:!ended(state.state)&&this.ownerOnlyControl,presentation:this.presentation.snapshot()};
    this.publish(this.view);
    this.emit('change',this.view);
  }
  displayChanged(){
    if(ended(this.view.state))return;
    this.view={...this.view,seq:this.view.seq+1,updatedAt:Date.now(),workFinished:!!this.viewTimer,ownerOnlyControl:this.ownerOnlyControl,presentation:this.presentation.snapshot()};
    this.publish(this.view);this.emit('change',this.view);
    this.refreshRetention?.();
  }
  async start(){
    checkIsolation(this.config);
    this.child=fork(fileURLToPath(new URL('./worker.mjs',import.meta.url)),[],{
      execArgv:[],execPath:this.config.fixture?process.execPath:this.config.launcher,cwd:'/',env:{PATH:'/usr/bin:/bin'},stdio:['ignore','ignore','ignore','ipc']});
    this.child.on('message',(m,handle)=>{
      if(m.state)return this.update(m.state);
      const p=this.pending.get(m.id);
      if(!p){handle?.destroy();return;}
      this.pending.delete(m.id);
      if(m.error)p.reject(Error(m.error));
      else if(handle){
        handle.unshift(Buffer.from(m.banner,'latin1'));
        p.resolve(handle);
      }else p.resolve(m.value);
    });
    const lost=()=>{
      for(const p of this.pending.values())p.reject(Error('browser_lost'));
      this.pending.clear();
      if(!ended(this.view.state))this.end('failed');
    };
    this.child.once('error',lost);
    this.child.once('exit',lost);
    await this.request('start',this.config);
    this.timeout=setTimeout(()=>this.end('failed'),this.config.lifetimeMs??900000);
    this.timeout.unref();
  }
  request(method,args,epoch=this.view.controlEpoch){
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      if(!this.child?.connected)return reject(Error('browser_lost'));
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('unknown'));},25000);
      const clear=fn=>v=>{clearTimeout(timer);fn(v);};
      this.pending.set(id,{resolve:clear(resolve),reject:clear(reject)});
      this.child.send({id,method,args,epoch,scope:this.scope},error=>{
        if(error)this.pending.get(id)?.reject(Error('browser_lost'));
      });
    });
  }
  async wait(signal){
    while(!ended(this.view.state)&&this.view.state!=='agent')await once(this,'change',{signal});
    if(ended(this.view.state)||signal.aborted)throw Error('stopped');
  }
  async act(args,signal,epoch){
    if(this.viewTimer)throw Error('work_finished');
    if(this.busy)throw Error('busy');
    this.busy=true;
    try{
      await this.wait(signal);
      if(this.uncertain&&!['snapshot','tabs','wait'].includes(args.action))throw Error('action_unknown');
      if(epoch!==this.view.controlEpoch)return this.request('act',{action:'snapshot'});
      if(args.action==='mode'){
        // This is a display-only operation, not a navigation or action retry.
        const switched=await this.request('mode',{mode:args.mode,agent:true},epoch);
        if(signal.aborted||switched.state.controlEpoch!==this.view.controlEpoch)throw Error('stopped');
        return this.request('act',{action:'snapshot'});
      }
      const value=await this.request('act',args,epoch).catch(()=>({status:'unknown'}));
      if(this.view.state!=='agent'||epoch!==this.view.controlEpoch){
        await this.wait(signal);
        return this.request('act',{action:'snapshot'});
      }
      if(value.status==='unknown'){
        this.uncertain=true;
      }
      return value;
    }finally{this.busy=false;}
  }
  async end(state='stopped'){
    if(ended(this.view.state))return;
    clearTimeout(this.timeout);
    clearTimeout(this.viewTimer);
    this.ownerOnlyControl=false;
    this.update({...this.view,state,previewAvailable:false,shareUrl:null,shareableUrl:null,controlEpoch:this.view.controlEpoch+1,seq:this.view.seq+1,updatedAt:Date.now()});
    try{await this.request('stop',state);}catch{}finally{if(this.child?.connected)this.child.disconnect();}
  }
}

// Pure browser-policy check shared by the broker and tests.
export function browserPolicyAllows(config, policy, urls) {
  return !!policy && policy.mode!=='off' && Array.isArray(urls) && urls.length>0 && urls.every(value=>{
    if(!URL.canParse(value))return false;
    const url=new URL(value);
    if(!safeNavigation(url))return false;
    if(url.origin!==new URL(urls[0]).origin)return false;
    if(policy.mode==='configured' || config.fixture)
      return config.allowedOrigins.includes(url.origin)&&(url.protocol==='https:'||config.fixture===url.origin);
    return publicTarget(url)&&(policy.mode==='public'||policy.sites.includes(url.origin));
  });
}

export function manager(config){
  const allowPublicWeb=config.allowPublicWeb===true;
  if(!config.hostId||!config.ownerId||!config.profileId||!isAbsolute(config.root)||!Array.isArray(config.allowedOrigins)||
      (!config.allowedOrigins.length&&!allowPublicWeb))
    throw Error('browser configuration incomplete');
  config=Object.freeze({...config,allowedOrigins:Object.freeze([...config.allowedOrigins]),allowPublicWeb});
  checkIsolation(config);
  let active;
  let policy={mode:allowPublicWeb?'public':'configured',sites:[],disabled:[],rules:'',revision:0};
  let ownerPolicyInitialized=false,lastOwnerRevision=0;
  // The owner policy CAS also versions unrelated preferences (personality,
  // memory and automatic reasoning). Keep that monotonic revision separate
  // from the effective browser grant generation. A model preference edit is
  // not revocation of an already authorized browser task.
  const policyList=values=>[...new Set(values)].sort().join('\n');
  // Unwatched optional results may yield our single native browser slot to new
  // work. Never evict an active owner socket, a requested presentation or an
  // acknowledged/recently viewed result within its advertised retention.
  const canYield=b=>!!b?.viewTimer&&b.view.state!=='human'&&!b.lease&&!b.view.handoffs&&b.presentation.intent!=='show'&&
    b.presentation.firstFrameAt===null&&!b.presentation.views.size;
  return {
    get enabled(){return policy.mode!=='off';},
    scopeId:createHash('sha256').update(JSON.stringify([config.hostId,config.ownerId,config.profileId])).digest('hex'),
    capacity(){return {active:active&&!ended(active.view.state)&&!canYield(active)?1:0,max:1};},
    get revision(){return policy.revision;},
    setPolicy(next){
      // The first authenticated owner snapshot can be revision zero. It must
      // supersede the legacy launcher default, even when the revision matches.
      // Later equal/stale snapshots cannot re-open a revoked lease.
      if(!Number.isSafeInteger(next?.revision)||next.revision<lastOwnerRevision||
          (ownerPolicyInitialized&&next.revision===lastOwnerRevision)||
          !['off','configured','custom','public'].includes(next.mode)||!Array.isArray(next.sites))return;
      const firstSnapshot=!ownerPolicyInitialized;ownerPolicyInitialized=true;lastOwnerRevision=next.revision;
      const disabled=Array.isArray(next.disabled)?next.disabled:[];
      const rules=typeof next.rules==='string'?next.rules:'';
      const materialChanged=next.mode!==policy.mode||policyList(next.sites)!==policyList(policy.sites)||
        policyList(disabled)!==policyList(policy.disabled)||rules!==policy.rules;
      policy={mode:next.mode,sites:[...next.sites],disabled:[...disabled],rules,
        revision:firstSnapshot||materialChanged?next.revision:policy.revision};
      // Preserve the existing revoke-on-policy-change semantics. Only a
      // reasoning preference (or identical policy save) is not a browser
      // authority change, so its revision must not kill active work.
      // end() publishes terminal epoch synchronously, invalidating tickets.
      if(active&&materialChanged)
        void this.close(active.scope.taskId,active.viewTimer?(active.presentation.verification==='verified'?'completed':'failed'):'stopped');
    },
    canonicalUrl(value){try{return safeNavigation(new URL(value));}catch{return null;}},
    supports(urls){
      return browserPolicyAllows(config, policy, urls);
    },
    get:()=>active,
    async finishForView(id,verification){
      const b=active;
      if(!b||b.scope.taskId!==id||ended(b.view.state))return false;
      if(b.presentation.finishAt!==null)return true;
      clearTimeout(b.timeout);
      b.presentation.finish(verification);
      // The Work verdict is final. For an explicit owner takeover request
      // retain ONLY the owner's already-scoped manual control affordance,
      // never resurrect the agent loop or the task's execution authority.
      b.ownerOnlyControl=b.ownerHandoffRequested&&verification==='verified';

      const close=()=>this.close(id,b.presentation.verification==='verified'?'completed':'failed');
      b.refreshRetention=()=>{
        clearTimeout(b.viewTimer);
        const ms=Math.max(0,b.presentation.deadline()-Date.now());
        b.viewTimer=setTimeout(close,ms);b.viewTimer.unref();
      };
      b.refreshRetention();b.displayChanged();
      if(!b.ownerOnlyControl&&(b.view.state==='human'||b.view.state==='handing_over')){
        b.lease=null;
        try{await b.request('freeze',null,b.view.controlEpoch);}
        catch{await this.close(id,'failed');}
      }
      return true;
    },
    // Compatibility when paired with the old bridge. New bridge supplies the real verdict.
    holdForView(id){
      if(!active||active.scope.taskId!==id||ended(active.view.state))return false;
      void this.finishForView(id,'verified');return true;
    },
    async open(row,publish){
      if((row.plan.browserRevision??0)!==policy.revision||!this.supports(row.plan.urls))throw Error('browser_busy_or_denied');
      if(active&&(ended(active.view.state)||canYield(active)))await this.close(active.scope.taskId,ended(active.view.state)?active.view.state:active.presentation.verification==='verified'?'completed':'failed');
      if((row.plan.browserRevision??0)!==policy.revision || active||!this.supports(row.plan.urls))throw Error('browser_busy_or_denied');
      active=new Broker({...config,publicRead:!config.fixture&&policy.mode==='public'},row,publish);
      try{await active.start();return active;}
      catch{await this.close(row.taskId,'failed');throw Error('browser_unavailable');}
    },
    async close(id,state){
      const old=active;
      if(old?.scope.taskId!==id)return;
      await old.end(state);
      if(active===old)active=null;
    }
  };
}
