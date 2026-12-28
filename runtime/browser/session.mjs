import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {rm} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {display,capacity} from './display.mjs';
import {network,publicTarget} from './network.mjs';

const sensitive='input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"],input[type=file]';
const danger=/password|otp|secret|token|credit card|login|sign in|purchase|submit|send|delete|支付|购买|提交|删除|密码|验证码|登录|发送|转账|上传|授权/i;
const terminal=new Set(['completed','failed','stopped']);
export function profile(config,scope){
  const key=createHash('sha256').update(JSON.stringify([scope.hostId,scope.ownerId,scope.profileId,scope.origin])).digest('hex');
  return join(config.root,key);
}
export async function clearProfile(config,scope){await rm(profile(config,scope),{recursive:true,force:true});}

export class Session{
  constructor(config,scope,notify=()=>{}){
    this.config=config;
    this.scope=Object.freeze({...scope});
    this.notify=notify;
    this.handoffs=0;this.epoch=0;this.version=0;this.seq=0;this.refs=new Map();
    this.state='starting';this.lock=Promise.resolve();this.url=null;
  }
  stateView(){
    const {browserId,taskId,origin}=this.scope;
    return {browserId,taskId,origin,state:this.state,controlEpoch:this.epoch,seq:this.seq,
      handoffs:this.handoffs,updatedAt:this.updatedAt,frameSeq:this.version,url:this.url};
  }
  emit(state=this.state){
    this.state=state;this.seq++;this.updatedAt=Date.now();
    this.notify(this.stateView());
  }
  serial(fn){
    const p=this.lock.then(fn);
    this.lock=p.catch(()=>{});
    return p;
  }
  async start(){
    this.runtime=await display(this.config,profile(this.config,this.scope));
    const {context}=this.runtime;
    await network(context,this.scope.origin,()=>this.state==='human',this.config.fixture,this.config.publicRead);
    this.page=await context.newPage();
    for(const p of context.pages())if(p!==this.page)await p.close();
    context.on('close',()=>{if(!terminal.has(this.state))this.stop('failed');});
    this.watch(this.page);
    context.on('page',p=>this.watch(p));
    this.emit('agent');
  }
  watch(p){
    p.setDefaultTimeout(4000);
    p.on('dialog',d=>d.dismiss().catch(()=>{}));
    p.on('framenavigated',frame=>{
      if(frame===p.mainFrame()&&this.page===p)this.invalidate();
    });
    p.on('crash',()=>this.stop('failed'));
  }
  invalidate(){this.version++;this.refs.clear();}
  match(scope,epoch){
    if(terminal.has(this.state)||epoch!==this.epoch||Object.keys(this.scope).some(k=>k==='urls'?JSON.stringify(this.scope.urls)!==JSON.stringify(scope.urls):this.scope[k]!==scope[k]))
      throw Error('stale_control');
  }
  async take(scope,epoch){
    this.match(scope,epoch);
    if(!['agent','waiting_user'].includes(this.state))throw Error('control_busy');
    this.epoch++;this.invalidate();this.emit('handing_over');
    return this.serial(()=>{
      this.match(scope,epoch+1);
      this.handoffs++;this.lease=randomUUID();this.emit('human');
      return this.lease;
    });
  }
  recover(scope,epoch){
    this.match(scope,epoch);
    if(this.state!=='human')throw Error('not_controller');
    this.epoch++;this.lease=randomUUID();this.emit();
    return this.lease;
  }
  async give(scope,epoch,lease){
    this.match(scope,epoch);
    if(this.state!=='human'||!lease||lease!==this.lease)throw Error('not_controller');
    this.lease=null;this.epoch++;this.invalidate();this.emit('resuming');
    return this.serial(async()=>{
      this.match(scope,epoch+1);
      this.page=this.runtime.context.pages().at(-1)??this.page;
      await this.page.waitForLoadState('domcontentloaded',{timeout:3000}).catch(()=>{});
      this.match(scope,epoch+1);
      this.emit('agent');
      return this.snapshot();
    });
  }
  async stop(state='stopped'){
    if(terminal.has(this.state))return;
    this.epoch++;this.lease=null;this.invalidate();this.emit(state);
    await this.runtime?.close();
  }
  pause(){
    if(this.state!=='agent')throw Error('paused');
    this.invalidate();this.emit('waiting_user');
    return {status:'waiting_user'};
  }
  async gated(){
    for(const frame of this.page.frames()){
      if(frame!==this.page.mainFrame()&&new URL(frame.url()||'about:blank').origin!==this.scope.origin)return true;
      if(await frame.locator(sensitive).count())return true;
    }
    return false;
  }
  async snapshot(){
    if(this.state!=='agent')throw Error('paused');
    const page=this.page;
    this.invalidate();
    const url=new URL(page.url());
    if((url.origin!==this.scope.origin && !(this.config.publicRead && publicTarget(url))) || await this.gated())return this.pause();
    if(this.state!=='agent')throw Error('paused');
    const tree=await page.ariaSnapshot({mode:'ai',timeout:3000});
    if(this.state!=='agent'||await this.gated()||page.url()!==url.href)return {status:'changed'};
    this.url=url.origin+url.pathname.replace(/[^/]{32,}/g,'…');
    const lines=[];
    for(let line of tree.split('\n')){
      if(/\/url:|\/placeholder:|password|验证码|cookie|bearer|token|secret|[A-Za-z0-9_-]{32,}/i.test(line))continue;
      const m=line.match(/\[ref=((?:f\d+)?e\d+)\]/);
      if(m){
        const ref=this.version+'-'+m[1];
        this.refs.set(ref,{id:m[1],label:line});
        line=line.replace(m[0],'['+ref+']');
      }
      lines.push(line.slice(0,220));
      if(lines.length>=65)break;
    }
    this.emit();
    return {status:'observed',browserId:this.scope.browserId,seq:this.seq,epoch:this.epoch,
      url:this.url,at:this.updatedAt,humanHandoffs:this.handoffs,tree:lines.join('\n').slice(0,3500)};
  }
  act(scope,epoch,args){
    this.match(scope,epoch);
    if(this.state!=='agent')throw Error('paused');
    return this.serial(async()=>{
      this.match(scope,epoch);
      if(this.state!=='agent')throw Error('paused');
      await capacity();
      this.match(scope,epoch);
      let page=this.page;
      try{
        if(args.action==='open'){
          if(!scope.urls.includes(args.url)||new URL(args.url).origin!==scope.origin)throw Error('site_denied');
          if(this.failedPage===page){
            const replacement=await this.runtime.context.newPage();
            this.match(scope,epoch);
            await page.close().catch(()=>{});
            page=this.page=replacement;
            this.failedPage=null;
            this.match(scope,epoch);
          }
          // Repeated opens after the owner signs in must not reset the site to the login route.
          if(this.entry!==args.url||new URL(page.url()).origin!==scope.origin){
            this.entry=null;
            await page.goto(args.url,{waitUntil:'domcontentloaded',timeout:12000});
            this.entry=args.url;
          }
        }else if(args.action==='tab'){
          const next=this.runtime.context.pages()[args.index];
          if(!next)throw Error('missing_tab');
          this.page=next;await next.bringToFront();
        }else if(args.action==='tabs'){
          return {tabs:this.runtime.context.pages().map((p,index)=>({index,origin:new URL(p.url()).origin}))};
        }else if((new URL(page.url()).origin!==scope.origin && !(this.config.publicRead&&publicTarget(new URL(page.url()))))||await this.gated())return this.pause();
        else if(this.epoch!==epoch)throw Error('paused');
        else if(args.action==='wait')await sleep(500);
        else if(args.action==='scroll')await page.mouse.wheel(0,args.up?-520:520);
        else if(args.action!=='snapshot'){
          const ref=this.refs.get(args.ref);
          if(!ref)return {status:args.ref?'stale_ref':'ref_required'};
          const item=page.getByRef(ref.id);
          if(await item.count()!==1)return {status:'stale_ref'};
          if(danger.test(ref.label)||await item.getAttribute('download')!==null||await item.locator('xpath=ancestor-or-self::form[translate(@method,"POST","post")="post"]').count())
            return this.pause();
          if(args.action==='fill'&&!this.config.fixture&&!this.scope.allowedText?.includes(args.text))return this.pause();
          this.match(scope,epoch);
          if(args.action==='click')await item.click({timeout:2000});
          else if(args.action==='fill'&&typeof args.text==='string'&&args.text.length<=160&&!danger.test(args.text))
            await item.fill(args.text);
          else if(args.action==='press'&&['ArrowDown','ArrowUp','Tab','Escape'].includes(args.key))await item.press(args.key);
          else throw Error('action_denied');
        }
        this.match(scope,epoch);
        const result=await this.snapshot();
        this.match(scope,epoch);
        return result;
      }catch(e){
        this.invalidate();
        this.match(scope,epoch);
        if(['site_denied','action_denied','missing_tab'].includes(e.message))throw e;
        if(args.action==='open'){
          this.failedPage=page;
          return {status:'navigation_failed',message:'导航失败，未验证页面。请勿重试被拦截的地址。'};
        }
        return {status:'unknown',message:'动作结果不明，不重放。请重新观察。'};
      }
    });
  }
}
