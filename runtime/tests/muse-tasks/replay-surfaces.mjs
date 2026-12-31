// Restart only an isolated test export, with no inference endpoint or real credential.
import {spawn} from 'node:child_process';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
const dir=process.env.ZY_SURFACE_EXPORT;
if(!/^\/tmp\/muse-e2e-[a-zA-Z0-9]+$/.test(dir))throw Error('expected isolated run');
const home=join(dir,'home'),overlay=join(dir,'overlay.yml');
const config=await readFile(overlay,'utf8');
if(!config.includes('ZY_ISOLATED_ACCESS')||!config.includes('test-budget'))throw Error('not isolated');
const env={PATH:process.env.PATH,HOME:home,DSH_HOME:join(home,'.dsh'),DEEPSEEK_BASE_URL:'http://127.0.0.1:1',DEEPSEEK_API_KEY:'unused',ZY_ISOLATED_ACCESS:'unused',ZY_PUBLIC_VIEW:'1'};
const child=spawn(process.execPath,[join(process.env.DSH_PREFIX,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',overlay,'--host','127.0.0.1','--port','0','--no-open'],{cwd:dir,env});
let logs='';
try{
 const url=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('host timeout')),45000);
   const data=d=>{logs+=d;const match=logs.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/);
    if(match){clearTimeout(timer);resolve(new URL(match[1]));}};
   child.stdout.on('data',data);child.stderr.on('data',data);
 });
 const flutter=spawn('flutter',['test','--no-pub','test/surface_live_test.dart','-r','expanded'],{
  cwd:resolve('app'),stdio:'inherit',env:{...process.env,ZY_SURFACE_BASE:url.origin,ZY_SURFACE_LOGIN:url.searchParams.get('token')}});
 const [code]=await once(flutter,'exit');
 process.exitCode=code??1;
}finally{child.kill();}
