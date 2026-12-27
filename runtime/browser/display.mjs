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
export async function display(config,profile){
  await capacity();
  await mkdir(profile,{recursive:true,mode:0o700});
  if(config.workerUid!==undefined&&!config.fixture)trustedPath(profile,config.workerUid);
  const dir=await mkdtemp(join(tmpdir(),'zy-x-'));
  const socket=join(dir,'rfb');
  const env={HOME:dir,PATH:'/usr/bin:/bin',LANG:'C.UTF-8',DISPLAY:':'+randomInt(1000,20000),
    XAUTHORITY:join(dir,'auth'),XDG_RUNTIME_DIR:dir};
  let context,server,closed=false;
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
    context=await chromium.launchPersistentContext(profile,{executablePath:config.chrome??'/usr/bin/chromium',
      env,headless:false,chromiumSandbox:true,serviceWorkers:'block',viewport:null,acceptDownloads:false,
      permissions:[],args:['--disable-gpu','--no-first-run','--disable-extensions','--disable-sync',
        '--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>','--window-position=0,0','--window-size=1024,768']});
    return {context,socket,close,pid:server.pid};
  }catch{await close();throw Error('browser_start_failed');}
}
