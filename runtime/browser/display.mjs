import {spawn,execFileSync} from 'node:child_process';
import {randomInt,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,rm,stat,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {trustedPath} from './isolation.mjs';
import {chromium} from 'playwright-core';

export async function capacity(){
  const info=await readFile('/proc/meminfo','utf8');
  const available=Number(info.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
  if(!(available>=200*1024)) throw Error('memory_floor');
  return available;
}

// Each instance owns an authenticated virtual X display. Neither RFB nor CDP listens on TCP.
export const allowedModes = new Set(['auto','mobile','desktop']);
export const geometry = mode=>mode==='mobile'?{width:480,height:840}:{width:1024,height:768};
export function effectiveMode(mode='auto'){
  if(!allowedModes.has(mode))throw Error('invalid_browser_mode');
  return mode==='mobile'?'mobile':'desktop';
}
// Validate actual encoded image dimensions, rather than trusting a scale estimate.
function jpegSize(data){
  const bytes=Buffer.from(data,'base64');
  if(bytes.length<16||bytes[0]!==255||bytes[1]!==216)throw Error('preview_unavailable');
  let at=2;
  while(at+8<bytes.length&&bytes[at]===255){
    const marker=bytes[at+1];at+=2;
    if(marker===0xd9||marker===0xda)break;
    const len=bytes.readUInt16BE(at);
    if(len<2||at+len>bytes.length)break;
    if([0xc0,0xc1,0xc2].includes(marker)){
      const previewHeight=bytes.readUInt16BE(at+3),previewWidth=bytes.readUInt16BE(at+5);
      if(!previewWidth||!previewHeight||Math.max(previewWidth,previewHeight)>320)throw Error('preview_unavailable');
      return {previewWidth,previewHeight};
    }
    at+=len;
  }
  throw Error('preview_unavailable');
}
export async function display(config,profile,requested='auto'){
  await capacity();
  await mkdir(profile,{recursive:true,mode:0o700});
  if(config.workerUid!==undefined&&!config.fixture)trustedPath(profile,config.workerUid);
  const dir=await mkdtemp(join(tmpdir(),'zy-x-'));
  const socket=join(dir,'rfb');
  const env={HOME:dir,PATH:'/usr/bin:/bin',LANG:'C.UTF-8',DISPLAY:':'+randomInt(1000,20000),
    XAUTHORITY:join(dir,'auth'),XDG_RUNTIME_DIR:dir};
  let context,server,closed=false;
  let mode=effectiveMode(requested),desktopUA,desktopUAData;
  const sessions=new WeakMap();
  const command=(...args)=>execFileSync('/usr/bin/xrandr',args,{env,timeout:5000,encoding:'utf8'});
  function resize(next){
    command('--output','VNC-0','--mode',next==='mobile'?'ZYMobile':'1024x768');
    const {width,height}=geometry(next);
    if(!command('--query').includes('current '+width+' x '+height+','))
      throw Error('viewport_unverified');
  }
  // Xvnc changes its root/framebuffer dimensions, not the existing top-level
  // Chromium X11 window. With no WM a fullscreen-state request alone is a
  // no-op (e.g. a 500px mobile window stays 500px on a 1024px desktop screen).
  // Resize the actual window first; only then apply the emulated viewport.
  // Chromium's minimum mobile width can be 500; one extra pixel avoids a
  // one-pixel work-area clamp on Xvnc. The virtual screen clips that margin.
  const covers=(b,size)=>b?.windowState==='fullscreen' && b.left===0 && b.top===0 &&
    b.width>=size.width && b.height>=size.height &&
    b.width<=Math.max(size.width+2,500) && b.height<=size.height+2;
  async function resizeNativeWindow(cdp,size){
    const {windowId,bounds}=await cdp.send('Browser.getWindowForTarget');
    if(covers(bounds,size))return;
    await cdp.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}});
    await cdp.send('Browser.setWindowBounds',{windowId,bounds:{
      left:0,top:0,width:size.width+1,height:size.height+1
    }});
    await cdp.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'fullscreen'}});
    for(let i=0;i<20;i++){
      const actual=await cdp.send('Browser.getWindowBounds',{windowId});
      if(covers(actual.bounds,size))return;
      await sleep(30);
    }
    throw Error('viewport_unverified');
  }
  async function configure(page,next){
    if(page.isClosed())return;
    let cdp=sessions.get(page);
    if(!cdp){cdp=await context.newCDPSession(page);sessions.set(page,cdp);}
    const mobile=next==='mobile', size=geometry(next);
    await resizeNativeWindow(cdp,size);
    // The rendered screen and actual browser device layout, UA, and touch characteristics
    // change together. No navigation/reload (particularly never replay a submitted form).
    if(!desktopUA){
      const info=await cdp.send('Browser.getVersion');
      desktopUA=info.userAgent;
      const version=info.product.split('/').at(-1);
      const brands=await page.evaluate(()=>navigator.userAgentData?.brands??[]);
      desktopUAData={brands:brands.length?brands:[{brand:'Chromium',version:version.split('.')[0]}],
        fullVersion:version,platform:'Linux',platformVersion:'',architecture:'x86',model:'',
        mobile:false,bitness:'64',wow64:false};
    }
    const mobileUA=desktopUA.replace(/\([^)]*\)/,'(Linux; Android 14; Mobile)').replace(' Safari/',' Mobile Safari/');
    await cdp.send('Emulation.setUserAgentOverride',{
      userAgent:mobile?mobileUA:desktopUA,
      platform:mobile?'Linux armv8l':'Linux x86_64',
      userAgentMetadata:{...desktopUAData,...(mobile?{platform:'Android',platformVersion:'14.0.0',architecture:'arm',mobile:true}:{})},
    });
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:mobile,maxTouchPoints:mobile?5:1});
    await cdp.send('Emulation.setDeviceMetricsOverride',{
      width:size.width,height:size.height,deviceScaleFactor:1,mobile,
      screenWidth:size.width,screenHeight:size.height,positionX:0,positionY:0,
      screenOrientation:{type:mobile?'portraitPrimary':'landscapePrimary',angle:0}
    });
    const observed=await page.evaluate(()=>({width:screen.width,height:screen.height,ua:navigator.userAgent}));
    if(observed.width!==size.width||observed.height!==size.height||observed.ua!==(mobile?mobileUA:desktopUA))
      throw Error('viewport_unverified');
  }
  async function switchMode(next){
    const selected=effectiveMode(next);
    if(selected!==mode){
      resize(selected);
      for(const page of context.pages())await configure(page,selected);
      mode=selected;
    }
    return {mode,...geometry(mode)};
  }
  async function close(){
    if(closed)return;
    closed=true;
    try{await context?.close();}finally{
      server?.kill();
      await rm(dir,{recursive:true,force:true});
    }
  }
  try{
    await writeFile(env.XAUTHORITY,'',{mode:0o600});
    execFileSync('xauth',['-q'],{env,input:'add '+env.DISPLAY+' . '+randomBytes(16).toString('hex')+'\n'});
    server=spawn(config.xserver??'/usr/bin/Xtigervnc',[env.DISPLAY,'-auth',env.XAUTHORITY,
      '-geometry','1024x768','-depth','24','-nolisten','tcp','-rfbport','-1','-rfbunixpath',socket,
      '-SecurityTypes','None','-AcceptCutText=0','-SendCutText=0','-SendPrimary=0','-SetPrimary=0',
      '-NeverShared=0','-AlwaysShared=1'],{env,stdio:'ignore'});
    let failed=false;
    server.on('error',()=>{failed=true;});
    for(let i=0;!(await stat(socket).catch(()=>null))?.isSocket();i++){
      if(failed||server.exitCode!==null||i>=100)throw Error('display_failed');
      await sleep(30);
    }
    command('--newmode','ZYMobile','32.50','480','504','552','624','840','843','853','872','-hsync','+vsync');
    command('--addmode','VNC-0','ZYMobile');
    resize(mode);
    const size=geometry(mode);
    context=await chromium.launchPersistentContext(profile,{executablePath:config.chrome??'/usr/bin/chromium',
      env,headless:false,chromiumSandbox:true,serviceWorkers:'block',viewport:null,acceptDownloads:false,
      permissions:[],args:['--disable-gpu','--no-first-run','--disable-extensions','--disable-sync',
        '--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>','--window-position=0,0','--window-size='+size.width+','+size.height,'--kiosk','--force-device-scale-factor=1']});
    for(const page of context.pages())await configure(page,mode);
    return {context,socket,close,pid:server.pid,configure:(page)=>configure(page,mode),
      switchMode,mode:()=>({mode,...geometry(mode)}),
      async thumbnail(page){
        const cdp=sessions.get(page);
        if(!cdp)throw Error('preview_unavailable');
        const {cssVisualViewport:viewport}=await cdp.send('Page.getLayoutMetrics');
        const {clientWidth:width,clientHeight:height,pageX:x,pageY:y}=viewport;
        if(!(width>0&&height>0))throw Error('preview_unavailable');
        const ratio=Math.min(1,320/Math.max(width,height));
        const shot=await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:42,
          captureBeyondViewport:false,fromSurface:true,clip:{x,y,width,height,scale:ratio}});
        if(typeof shot.data!=='string'||shot.data.length>100*1024)throw Error('preview_unavailable');
        return {data:shot.data,...jpegSize(shot.data)};
      }};
  }catch{await close();throw Error('browser_start_failed');}
}
