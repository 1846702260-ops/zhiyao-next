import {WebSocket} from 'ws';
import {display} from './display.mjs';
import {join} from 'node:path';
import {channel,control} from './viewer.mjs';
import {once} from 'node:events';

export async function exercise({api,cookie,rows,check,waitFor,workRoot,modeClicks}){
  const view=await waitFor(async()=>{
    const state=(await rows())[0]?.browser;
    return state?.state==='waiting_user'&&state;
  },'login',15000);
  const command=(action,other={})=>api.post(control,{action,epoch:view.controlEpoch,browserId:view.browserId,taskId:view.taskId,...other});
  check('forged browser rejected',(await command('take',{browserId:'other'})).status===409);
  const screen=await fetch(api.base+'/dsh-go/v1/browser/screen',{headers:{cookie,origin:api.base}});
  check('viewer authenticated',screen.status===200);
  const html=await screen.text();
  const runtime=await display({chrome:process.env.ZY_CHROME,xserver:process.env.ZY_XSERVER},join(workRoot,'phone'));
  const url=api.base.replace(/^http/,'ws')+channel;
  let ws;
  try{
    const anon=new WebSocket(url);
    check('anonymous socket denied',await new Promise(resolve=>{
      anon.once('error',()=>resolve(true));anon.once('open',()=>{anon.terminate();resolve(false);});
    }));
    let lastGrant;
    const draw=async lease=>{
      const {body,status}=await command('ticket',{lease});
      check('short ticket',status===200&&!!body.ticket&&body.input===!!lease);
      const ack=extra=>command('frame_ack',{viewGeneration:body.viewGeneration,frameSeq:body.frameSeq,...extra});
      if(process.env.MUSE_B29_BROWSER&&lastGrant){
        const stale=await command('frame_ack',lastGrant);check('B29 closed previous renderer generation cannot ACK a new viewer',stale.status===409);
      }
      if(process.env.MUSE_B29_BROWSER)lastGrant={viewGeneration:body.viewGeneration,frameSeq:body.frameSeq};
      if(process.env.MUSE_B29_BROWSER)check('B29 issued ticket is not a rendered frame',(await ack({})).status===409);
      const page=await runtime.context.newPage();
      let loaded=false,ready=false,bytes=0;
      page.on('pageerror',e=>console.log('viewer error',e.name,e.message.slice(0,100)));
      await page.exposeFunction('post',s=>{
        if(s==='loaded')loaded=true;
        else if(s==='frame:0')ready=true;
        else if(s!=='closed')ws.send(Buffer.from(s,'base64'));
      });
      await page.evaluate(()=>{window.ZyScreen={postMessage:window.post};});
      await page.setContent(html);
      await waitFor(()=>loaded,'viewer loaded',4000);
      ws=new WebSocket(url,{headers:{cookie,origin:api.base}});
      await once(ws,'open');
      const start=Date.now();
      ws.on('message',data=>{
        bytes+=data.length;
        page.evaluate(b=>window.receive(b),data.toString('base64')).catch(()=>{});
      });
      ws.on('error',()=>{});
      await page.evaluate(input=>window.start(input),!!lease);
      ws.send(body.ticket);
      await waitFor(()=>ready&&bytes>2000,'viewer connected',6000);
      check('live noVNC',true,{bytes,ms:Date.now()-start});
      if(process.env.MUSE_B29_BROWSER){
        const wrong=await ack({frameSeq:body.frameSeq+1});
        const seen=await ack({});const twice=await ack({});
        check('B29 actual noVNC rendered frame acknowledged only for exact scope',wrong.status===409&&seen.status===200&&
          seen.body.ack==='rendered'&&seen.body.presentation.frameAcked&&seen.body.presentation.viewers===1,{wrong:wrong.status,ack:seen.status,viewer:seen.body.presentation?.viewers??null});
        check('B29 live ACK is idempotent',twice.body.presentation.firstFrameAt===seen.body.presentation.firstFrameAt);
      }
      if(process.env.MUSE_B28_BROWSER){
        const shape=await page.locator('canvas').first().evaluate(c=>[c.width,c.height]);
        check('B28 real decoded noVNC dimensions',shape[0]===view.width&&shape[1]===view.height,shape);
      }
      return page;
    };
    if(process.env.MUSE_BROWSER_EXPIRE){
      const {body}=await command('ticket');
      await new Promise(ok=>setTimeout(ok,15100));
      const expired=new WebSocket(url,{headers:{cookie,origin:api.base}});
      await once(expired,'open');
      expired.send(body.ticket);
      check('expired ticket rejected',await new Promise(resolve=>{
        expired.once('close',()=>resolve(true));expired.once('message',()=>{expired.terminate();resolve(false);});
      }));
    }
    // The fixture has an intentional solid #edf2fa background around the
    // edges. RFB canvas dimensions alone cannot detect an old narrow actual
    // Chromium X11 window leaving half of the wider framebuffer black.
    async function verifyFullFixtureViewport(rendered,label){
      const colors=async()=>rendered.locator('canvas').first().evaluate(c=>{
        const ctx=c.getContext('2d'),w=c.width,h=c.height;
        const pts=[[2,2],[w-3,2],[2,h-3],[w-3,h-3],[Math.floor(w*.85),Math.floor(h*.9)]];
        return pts.map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data));
      });
      let sampled;
      await waitFor(async()=>{
        sampled=await colors();
        return sampled.every(([r,g,b,a])=>a===255&&Math.abs(r-237)<20&&Math.abs(g-242)<20&&Math.abs(b-250)<20);
      },label,6000);
      check(label,true,sampled);
    }
    const watcher=await draw();
    if(process.env.MUSE_B29_BROWSER&&process.env.MUSE_B28_BROWSER)
      await verifyFullFixtureViewport(watcher,'B29 actual mobile framebuffer four corners and right-bottom region visible');
    if(process.env.MUSE_VIEWER_CAPTURE==='1')await watcher.screenshot({path:join(workRoot,'viewer-first-frame.png')});
    ws.close();await watcher.close();
    check('disconnect leaves task paused',(await rows())[0].browser.state==='waiting_user');
    const taken=await command('take');
    check('human lease',taken.status===200&&taken.body.state.state==='human');
    check('stale epoch rejected',(await command('take')).status===409);
    const {lease,state}=taken.body;
    view.controlEpoch=state.controlEpoch;
    await draw(lease);
    check('concurrent recovery rejected',(await command('recover')).status===409);
    ws.close();await once(ws,'close');
    const recovered=await command('recover');
    check('resume human control',recovered.status===200&&recovered.body.lease!==lease);
    view.controlEpoch=recovered.body.state.controlEpoch;
    check('retired lease rejected',(await command('ticket',{lease})).status===409);
    let leaseNow=recovered.body.lease;
    let human=await draw(leaseNow);
    if(process.env.MUSE_B28_BROWSER){
      check('B28 model chose real mobile viewport',view.mode==='mobile'&&view.width===480);
      const changed=await command('mode',{lease:leaseNow,mode:'desktop'});
      check('B28 native switch while human',changed.status===200&&changed.body.state.mode==='desktop'&&changed.body.lease!==leaseNow);
      await human.close();
      Object.assign(view,changed.body.state);
      leaseNow=changed.body.lease;
      human=await draw(leaseNow);
      if(process.env.MUSE_B29_BROWSER)
        await verifyFullFixtureViewport(human,'B29 actual desktop framebuffer four corners and right-bottom region visible');
      const count=modeClicks();
      const canvas=await human.locator('canvas').first().boundingBox();
      await human.mouse.click(canvas.x+60*canvas.width/view.width,canvas.y+35*canvas.height/view.height);
      await waitFor(()=>modeClicks()>count,'B28 real physical pointer coordinate',5000);
      check('B28 real physical pointer reaches scaled target',true);
      if(process.env.MUSE_VIEWER_CAPTURE==='1')await human.screenshot({path:join(workRoot,'b28-desktop-live-frame.png')});
      if(process.env.MUSE_B29_BROWSER){
        const roundtrip=await command('mode',{lease:leaseNow,mode:'mobile'});
        check('B29 same native viewport roundtrip renews human lease',roundtrip.status===200&&
          roundtrip.body.state.mode==='mobile'&&roundtrip.body.lease!==leaseNow);
        await human.close();Object.assign(view,roundtrip.body.state);leaseNow=roundtrip.body.lease;
        human=await draw(leaseNow);
        await verifyFullFixtureViewport(human,'B29 actual mobile roundtrip framebuffer four corners and full right-bottom region visible');
        if(process.env.MUSE_VIEWER_CAPTURE==='1')await human.screenshot({path:join(workRoot,'b29-mobile-roundtrip-frame.png')});
        // Keep the existing end-to-end human workflow on the same original page.
        // The focus may change during a fullscreen resize, so use the existing
        // native physical target again before typing the synthetic passcode.
        const canvas=await human.locator('canvas').first().boundingBox();
        const count=modeClicks();
        await human.mouse.click(canvas.x+60*canvas.width/view.width,canvas.y+35*canvas.height/view.height);
        await waitFor(()=>modeClicks()>count,'B29 native physical pointer after roundtrip',5000);
        check('B29 pointer still reaches page after roundtrip',true);
      }
    }
    await human.evaluate(()=>window.typeKeys('abc\r'));
    await new Promise(ok=>setTimeout(ok,900));
    check('wrong lease rejected',(await command('give',{lease:'x'})).status===409);
    check('resume',(await command('give',{lease:leaseNow})).status===200);
    await human.close();
    if(process.env.MUSE_B29_BROWSER&&process.env.MUSE_HOLD_TEST){
      const projection=async()=> (await api.get('/dsh-go/v1/browser/tasks/'+view.taskId)).body.browser;
      const held=await waitFor(async()=>{const [r]=await rows();if(r?.review!=='delivered')return false;
        const browser=await projection();return browser?.readOnly&&{...r,browser};},'B29 retained real Work',45000);
      Object.assign(view,held.browser);
      const verdict=process.env.MUSE_B29_INSUFFICIENT?'insufficient':'verified';
      check('B29 execution verdict is independent of real screen and handoff',view.presentation.verification===verdict&&view.presentation.firstFrameAt>0&&
        held.plan.stopReason===verdict&&view.handoffs>0);
      const rew=await draw();
      const live=await projection();
      check('B29 retained viewer uses same task, a fresh actual RFB generation and no input',live.readOnly&&live.presentation.frameAcked&&live.presentation.viewers===1&&live.presentation.retainUntil>Date.now());
      if(process.env.MUSE_B29_OWNER_HANDOFF&&verdict==='verified'){
        check('explicit owner takeover is a distinct terminal, live owner-only state',live.workFinished&&live.ownerOnlyControl);
        ws.close();await once(ws,'close');await rew.close();
        const ownerTake=await command('take');
        check('actual owner can take the retained verified task, same browser and new epoch',ownerTake.status===200&&ownerTake.body.state.state==='human'&&ownerTake.body.state.workFinished&&ownerTake.body.state.ownerOnlyControl&&ownerTake.body.state.browserId===view.browserId);
        const oldEpoch=view.controlEpoch;Object.assign(view,ownerTake.body.state);
        check('old epoch cannot obtain input after retained takeover',(await command('ticket',{epoch:oldEpoch,lease:ownerTake.body.lease})).status===409);
        const terminalHuman=await draw(ownerTake.body.lease);
        check('retained owner input does not reanimate Work',(await rows())[0].plan.stopReason===verdict&&(await rows())[0].review==='delivered');
        const returned=await command('give',{lease:ownerTake.body.lease});
        check('return after Work is view-only, never agent execution',returned.status===200&&returned.body.state.workFinished&&returned.body.state.state==='agent'&&returned.body.state.presentation.verification===verdict);
        await terminalHuman.close();Object.assign(view,returned.body.state);
        check('retired terminal owner lease cannot act',(await command('ticket',{epoch:ownerTake.body.state.controlEpoch,lease:ownerTake.body.lease})).status===409);
      }else {
        check('B29 retained view cannot perform work or take control',(await command('take')).status===409);
        ws.close();await once(ws,'close');await rew.close();
      }
      const reopened=await draw();
      check('B29 close and reopen never stops or upgrades task',(await rows())[0].browser.presentation.verification===verdict);
      await reopened.close();
    }
  }finally{ws?.terminate();await runtime.close();}
}

export async function stopExercise({api,cookie,rows,check,waitFor}){
  const task=await waitFor(async()=>{
    const [r]=await rows();
    return r?.browser?.state==='waiting_user'&&r;
  },'waiting for stop',15000);
  const command=action=>api.post(control,{taskId:task.taskId,browserId:task.browser.browserId,
    epoch:task.browser.controlEpoch,action});
  const {body}=await command('ticket');
  const stopped=await command('stop');
  check('stop accepted',stopped.status===200&&stopped.body.state.state==='stopped',stopped.status);
  const work=()=>api.rpc('session/events',{request:{address:{kind:'session',sessionId:task.work.sessionId},maxMessages:120}});
  const end=await waitFor(async()=> (await work()).records.find(r=>r.event.type==='turn/end'),'native end',12000);
  check('native cancellation',end.event.data.reason.kind==='aborted',end.event.data.reason.kind);
  check('no fresh ticket',(await command('ticket')).status===409);
  const ws=new WebSocket(api.base.replace(/^http/,'ws')+channel,{headers:{cookie,origin:api.base}});
  await once(ws,'open');
  ws.send(body.ticket);
  check('pre-stop ticket revoked',await new Promise(resolve=>{
    ws.once('close',()=>resolve(true));ws.once('message',()=>{ws.terminate();resolve(false);});
  }));
  check('no prompt replay',(await work()).records.filter(r=>r.event.type==='turn/start').length===1);
}
