import {publicLinkDestination,publicReaderControl} from './public-navigation.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {rm,stat,writeFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {display,capacity,effectiveMode,allowedModes,geometry} from './display.mjs';
import {network,publicTarget,safeNavigation,previewNavigation} from './network.mjs';

const sensitive='iframe[src*="hcaptcha.com"],iframe[src*="/recaptcha/"],iframe[src*="challenges.cloudflare.com"],input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"],input[type=file]';
const danger=/password|otp|secret|token|credit card|login|sign in|purchase|checkout|place\s+order|refund|captcha|verify\s+(?:you|human)|submit|send|delete|支付|购买|结[算账]|下单|退款|发帖|发布|提交|删除|密码|验证码|人机验证|登录|发送|转账|上传|授权/i;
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
    this.requestedMode=scope.requestedMode??'auto';this.mode=effectiveMode(this.requestedMode);
    this.actionLabel='正在启动';this.domain=null;this.shareUrl=null;this.previewAvailable=false;
    this.manual=scope.manual===true;this.previewAt=0;
    this.modeAuthority=this.requestedMode==='auto'?'default':this.manual?'owner':'agent';
    this.profilePath=profile(config,scope);
  }
  stateView(){
    const {browserId,taskId,origin}=this.scope;
    return {browserId,taskId,origin,state:this.state,controlEpoch:this.epoch,seq:this.seq,
      handoffs:this.handoffs,updatedAt:this.updatedAt,frameSeq:this.version,url:this.url,
      requestedMode:this.requestedMode,mode:this.mode,modeAuthority:this.modeAuthority,...geometry(this.mode),
      actionLabel:this.actionLabel,domain:this.domain,shareUrl:this.shareUrl,shareableUrl:this.shareUrl,
      previewAvailable:this.previewAvailable,manual:this.manual};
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
    this.runtime=await display(this.config,this.profilePath,this.requestedMode);
    // A profile can have credential-bearing state from a previous task.
    // Its durable handoff marker survives task/session restart. Full owner
    // viewer remains usable; background snapshots are conservative.
    this.profilePrivate=await stat(join(this.profilePath,'.zy-preview-private')).then(()=>true,error=>error.code!=='ENOENT');
    const {context}=this.runtime;
    this.network=await network(context,this.scope.origin,()=>this.state==='human',this.config.fixture,this.config.publicRead);
    this.page=await context.newPage();
    await this.runtime.configure(this.page);
    for(const p of context.pages())if(p!==this.page)await p.close();
    context.on('close',()=>{if(!terminal.has(this.state))this.stop('failed');});
    this.watch(this.page);
    context.on('page',p=>{if(this.state==='human')this.page=p;this.watch(p);void this.runtime.configure(p).catch(()=>this.stop('failed'));});
    if(this.manual){
      this.actionLabel='打开网页';
      await this.page.goto(safeNavigation(new URL(this.scope.urls[0])),{waitUntil:'domcontentloaded',timeout:12000});
      this.entry=this.scope.urls[0];
      await this.pageFacts();
      this.actionLabel='等待你接管';this.emit('waiting_user');
    }else{this.actionLabel='等待浏览器任务';this.emit('agent');}
  }
  watch(p){
    p.setDefaultTimeout(4000);
    p.on('dialog',d=>d.dismiss().catch(()=>{}));
    p.on('framenavigated',frame=>{
      if(frame===p.mainFrame()&&this.page===p){
        this.invalidate();this.clearPreview();
        try{const u=new URL(frame.url());this.domain=publicTarget(u)||this.config.fixture===u.origin?u.hostname:null;}
        catch{this.domain=null;}
        // Invalidation on navigation is immediate; only the checked next snapshot may grant preview.
        if(!terminal.has(this.state))this.emit();
      }
    });
    p.on('crash',()=>this.stop('failed'));
  }
  invalidate(){this.version++;this.refs.clear();}
  clearPreview(){this.previewAvailable=false;this.shareUrl=null;}
  async previewSafe(page=this.page){
    if(!page||page.isClosed()||!['agent','waiting_user','starting'].includes(this.state)||this.handoffs>0||this.previewTainted||this.profilePrivate)return false;
    const url=new URL(page.url());
    if(url.origin!==this.scope.origin||!this.scope.urls.some(v=>safeNavigation(new URL(v))===url.href)||!previewNavigation(url)||!this.network?.publicDocument(url.href)||
       !(this.config.fixture===url.origin||publicTarget(url))||await this.gated())return false;
    if((await this.runtime.context.cookies()).length)return false;
    // Only uncredentialed, declared public read contexts get background thumbnails.
    // If a page has acquired any storage/form, or inspection fails, show no thumbnail.
    try{
      return await page.evaluate(async()=>{
        try{return localStorage.length===0&&sessionStorage.length===0&&
          (await indexedDB.databases()).length===0&&(await caches.keys()).length===0&&
          !document.querySelector('form,textarea,[contenteditable],input:not([type=button]):not([type=submit])');}
        catch{return false;}
      });
    }catch{return false;}
  }
  async pageFacts(){
    const page=this.page,url=new URL(page.url());
    this.domain=(url.protocol==='https:'||this.config.fixture===url.origin)?url.hostname:null;
    this.clearPreview();
    if(await this.previewSafe(page)&&page.url()===url.href){
      this.previewAvailable=true;
      // A share action may only use the actual checked public URL, never a
      // guessed reconstruction, private test destination or authenticated URL.
      if(!this.config.fixture&&!url.search&&!url.hash&&publicTarget(url)&&
         /^\/(?:[a-z0-9._~-]{1,24}\/?)*$/i.test(url.pathname)&&url.pathname.length<100&&
         !danger.test(url.pathname))this.shareUrl=url.href;
    }
  }
  preview(scope,epoch){
    this.match(scope,epoch);
    if(this.previewBusy||Date.now()-this.previewAt<1750)return null;
    this.previewBusy=true;this.previewAt=Date.now();
    return (async()=>{
      try{
        const page=this.page,seq=this.seq,version=this.version,url=page.url();
        if(!this.previewAvailable||!await this.previewSafe(page))return null;
        const shot=await this.runtime.thumbnail(page);
        this.match(scope,epoch);
        if(this.seq!==seq||this.version!==version||page!==this.page||page.url()!==url||!await this.previewSafe(page))return null;
        this.match(scope,epoch);
        if(this.seq!==seq||this.version!==version)return null;
        return {taskId:scope.taskId,browserId:scope.browserId,controlEpoch:epoch,seq,capturedAt:Date.now(),
          mode:this.mode,...geometry(this.mode),mime:'image/jpeg',...shot};
      }catch{return null;}
      finally{this.previewBusy=false;}
    })();
  }
  async changeMode(scope,epoch,{mode,lease,agent=false}={}){
    this.match(scope,epoch);
    if(!allowedModes.has(mode)||!['agent','human','waiting_user'].includes(this.state))throw Error('mode_denied');
    if(agent&&(this.manual||this.state!=='agent'))throw Error('mode_denied');
    if(agent&&this.modeAuthority==='owner')return {state:this.stateView(),modeDenied:'owner_pinned'};
    if(this.state==='human'&&(!lease||lease!==this.lease))throw Error('not_controller');
    const previous=this.state;
    this.epoch++;this.lease=null;this.invalidate();this.clearPreview();
    const newEpoch=this.epoch;
    this.actionLabel='正在切换浏览器显示模式';this.emit('handing_over');
    return this.serial(async()=>{
      this.match(scope,newEpoch);
      try{
        const changed=await this.runtime.switchMode(mode);
        this.match(scope,newEpoch);
        this.mode=changed.mode;this.requestedMode=mode;this.modeAuthority=mode==='auto'?'default':agent?'agent':'owner';
        if(previous==='human')this.lease=randomUUID();
        this.actionLabel=previous==='human'?'你正在使用浏览器':previous==='waiting_user'?'等待你接管':'浏览器显示模式已切换';
        this.state=previous;
        await this.pageFacts();
        this.match(scope,newEpoch);
        this.emit(previous);
        return {state:this.stateView(),...(this.lease?{lease:this.lease}:{})};
      }catch(e){
        // A partially resized screen has no valid coordinate mapping. Fail
        // closed rather than leave an old lease or report the previous mode.
        if(!terminal.has(this.state))await this.stop('failed');
        throw e;
      }
    });
  }
  match(scope,epoch){
    if(terminal.has(this.state)||epoch!==this.epoch||Object.keys(this.scope).some(k=>k==='urls'?JSON.stringify(this.scope.urls)!==JSON.stringify(scope.urls):this.scope[k]!==scope[k]))
      throw Error('stale_control');
  }
  async take(scope,epoch){
    this.match(scope,epoch);
    if(!['agent','waiting_user'].includes(this.state))throw Error('control_busy');
    this.epoch++;this.invalidate();this.clearPreview();this.actionLabel='正在交接';this.emit('handing_over');
    return this.serial(async()=>{
      this.match(scope,epoch+1);
      // Persist the known private-profile marker before opening a human-input
      // lease. If disk persistence fails, do not grant the lease.
      this.profilePrivate=true;
      try{await writeFile(join(this.profilePath,'.zy-preview-private'),'',{mode:0o600,flag:'a'});}
      catch(error){if(!terminal.has(this.state))await this.stop('failed');throw error;}
      this.match(scope,epoch+1);
      this.handoffs++;this.lease=randomUUID();this.actionLabel='你正在使用浏览器';this.emit('human');
      return this.lease;
    });
  }
  freeze(scope,epoch){
    this.match(scope,epoch);
    // Completion may race a human handoff. Preserve the real page/profile
    // but retire every input lease, pending action and stale controller.
    this.lease=null;this.epoch++;this.invalidate();this.clearPreview();
    this.actionLabel='任务已结束，仅供查看';this.emit('agent');return this.stateView();
  }
  recover(scope,epoch){
    this.match(scope,epoch);
    if(this.state!=='human')throw Error('not_controller');
    this.epoch++;this.lease=randomUUID();this.emit();
    return this.lease;
  }
  async give(scope,epoch,lease){
    this.match(scope,epoch);
    if(this.manual||this.state!=='human'||!lease||lease!==this.lease)throw Error('not_controller');
    this.lease=null;this.epoch++;this.invalidate();this.clearPreview();this.actionLabel='正在交还控制';this.emit('resuming');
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
    this.epoch++;this.lease=null;this.invalidate();this.clearPreview();this.actionLabel=state==='completed'?'浏览结束':state==='stopped'?'浏览已停止':'浏览中断';this.emit(state);
    await this.runtime?.close();
  }
  pause(){
    this.previewTainted=true;
    if(this.state!=='agent')throw Error('paused');
    this.invalidate();this.clearPreview();this.actionLabel='等待你接管';this.emit('waiting_user');
    return {status:'waiting_user'};
  }
  async gated(){
    for(const frame of this.page.frames()){
      if(frame!==this.page.mainFrame()&&new URL(frame.url()||'about:blank').origin!==this.scope.origin)return true;
      if(await frame.locator(sensitive).count())return true;
      if(await frame.getByRole('heading',{name:/^(?:verify (?:that )?you are human|security verification|unusual traffic|人机验证|安全验证|请完成验证|请进行安全验证)[.!。！]?$/iu}).count())return true;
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
    await this.pageFacts();
    if(this.state!=='agent'||page.url()!==url.href)return {status:'changed'};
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
      url:this.url,mode:this.mode,modeAuthority:this.modeAuthority,requestedMode:this.requestedMode,at:this.updatedAt,humanHandoffs:this.handoffs,tree:lines.join('\n').slice(0,3500)};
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
      this.actionLabel=({open:'打开网页',tab:'切换网页',tabs:'查看打开的网页',wait:'等待页面加载',
        scroll:'滚动页面',click:'操作网页',fill:'填写已授权文字',press:'操作网页',snapshot:'查看网页内容'})[args.action]??'正在浏览';
      this.clearPreview();this.emit();
      try{
        if(args.action==='open'){
          if(!scope.urls.includes(args.url)||new URL(args.url).origin!==scope.origin)throw Error('site_denied');
          if(this.failedPage===page){
            const replacement=await this.runtime.context.newPage();
            await this.runtime.configure(replacement);
            this.match(scope,epoch);
            await page.close().catch(()=>{});
            page=this.page=replacement;
            this.failedPage=null;
            this.match(scope,epoch);
          }
          // Repeated opens after the owner signs in must not reset the site to the login route.
          if(this.entry!==args.url||new URL(page.url()).origin!==scope.origin){
            this.entry=null;
            await page.goto(safeNavigation(new URL(args.url)),{waitUntil:'domcontentloaded',timeout:12000});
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
          if(args.action==='click'&&this.config.publicRead&&!this.config.fixture){
            const href=await item.getAttribute('href');
            const destination=publicLinkDestination(href,page.url());
            if(href&&!destination)return this.pause();
            if(!destination&&!publicReaderControl(await item.getAttribute('role'),await item.getAttribute('aria-expanded'),await item.getAttribute('aria-haspopup'),ref.label))return this.pause();
            this.match(scope,epoch);
            // Follow the link itself, not its arbitrary page click handlers.
            if(destination)await page.goto(destination,{waitUntil:'domcontentloaded',timeout:12000});
            else await item.click({timeout:2000});
          }else if(args.action==='click')await item.click({timeout:2000});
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
