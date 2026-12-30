import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(process.argv[2] || '.');
const out = resolve(process.argv[3] || '.');
const playwrightDir = process.env.ZY_PLAYWRIGHT_DIR;
if (!playwrightDir) throw new Error('ZY_PLAYWRIGHT_DIR required (local playwright-core module directory)');
const { chromium } = createRequire(join(playwrightDir, 'package.json'))('playwright-core');
const { publicMemoryLearning, memoryLearningPlan } = await import(pathToFileURL(join(root, 'lib/memory-learning.js')).href);
const home = await mkdtemp(join(tmpdir(), 'zy-memos-ui-browser-'));
await mkdir(out, {recursive:true});
const source = await readFile(join(root, 'public/admin.js'));
const result = {candidateAdminJs: createHash('sha256').update(source).digest('hex'),viewport:[390,844],startedAt:new Date().toISOString(),checks:[],errors:[],requests:[],screenshots:[]};
let setting, adapter, posts=[], nativeMutations=0, allPaths=[], browser, context;
const check = (name, pass, detail) => {result.checks.push({name,pass:Boolean(pass),...(detail===undefined?{}:{detail})}); console.log((pass?'PASS ':'FAIL ')+name); return !!pass;};
const mkSetting = changes => ({
 profile:'fixture-owner', mode:'lightweight', provider:'openai_compatible',model:'fixture-model',
 endpoint:'https://api.example.org/v1',endpointPresent:true,credential:'configured-or-referenced',
 noHeaders:true,fallbackToHost:false,inheritL3:true,inheritSkill:true,hostLlm:false,...changes
});
const response = (res, status, body) => {res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
const mime = {'/zy-admin/':['index.html','text/html;charset=utf-8'],'/zy-admin/admin.js':['admin.js','text/javascript;charset=utf-8'],'/zy-admin/admin.css':['admin.css','text/css;charset=utf-8']};
const server=createServer(async (req,res)=>{
  const p=new URL(req.url,'http://127.0.0.1').pathname;allPaths.push([req.method,p]);
  if(mime[p]){const [file,type]=mime[p];res.writeHead(200,{'content-type':type,'cache-control':'no-store'});res.end(await readFile(join(root,'public',file)));return;}
  if(req.method==='GET'&&p==='/zy-admin/api/memory') return response(res,200,{status:'ok',data:{status:{state:'healthy',version:'2.0.16-beta.1',namespace:{agentKind:'deepseek-harness',profileId:'fixture-owner'},counts:{traces:0,episodes:0,skills:0,policies:0}},learning:{available:true,...publicMemoryLearning(setting,adapter)}},errors:[]});
  if(req.method==='POST'&&p==='/zy-admin/api/actions'){
    let s='';for await (const c of req)s+=c;
    const payload=JSON.parse(s);posts.push(payload);
    const plan=memoryLearningPlan(payload,setting);
    // A real native projection/plan is invoked but only synthetic settings are mutated.
    if(!plan.ok)return response(res,400,{error:{code:plan.code,message:'Rejected unsafe fixture input'}});
    setting=plan.next;nativeMutations++;
    return response(res,200,{ok:true,readback:{restartRequired:true,value:publicMemoryLearning(setting,adapter)}});
  }
  response(res,404,{error:{code:'unhandled-fixture-path',message:'Unexpected path'}});
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
async function open(changes, hostAdapter){
 setting=mkSetting(changes);adapter=hostAdapter;
 const page=await context.newPage(); page.on('pageerror',e=>result.errors.push(e.message));
 await page.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
 await page.goto(base+'/zy-admin/#memory');
 try {await page.getByRole('heading',{name:'记忆学习设置'}).waitFor({timeout:3000});}catch(e){check('memory page actually renders',false,{pageErrors:result.errors.slice(-3)});throw e;}
 return page;
}
const mode=p=>p.getByLabel('记忆学习模式',{exact:true});
const model=p=>p.getByRole('textbox',{name:'独立学习模型',exact:true});
const endpoint=p=>p.getByRole('textbox',{name:'首次独立模型 HTTPS 端点',exact:true});
const quota=p=>p.getByRole('checkbox',{name:'我确认独立模型的实际免费额度或硬配额',exact:true});
const save=p=>p.getByRole('button',{name:'保存记忆学习设置',exact:true});
const dialog=p=>p.getByRole('dialog');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function confirm(p){await dialog(p).getByRole('button',{name:'确认',exact:true}).click();}
async function cancel(p){await dialog(p).getByRole('button',{name:'取消',exact:true}).click();}
async function payloadCheck(name, expected, previous, p){
 const sent=posts.at(-1);
 check(name,posts.length===previous+1 && Object.entries(expected).every(([k,v])=>sent[k]===v) &&
 /^[a-f0-9]{64}$/.test(sent.expectedVersion) && typeof sent.requestId==='string' &&
 sent.action==='memory.learning.update' && sent.confirm===true &&
 Object.keys(sent).every(k=>['action','requestId','expectedVersion','mode','model','newEndpoint','confirm','quotaConfirmed'].includes(k)),
 {keys:Object.keys(sent??{}).sort(),mode:sent?.mode,quota:sent?.quotaConfirmed});
}
try{
 browser=await chromium.launch({executablePath:process.env.ZY_CHROME||'/usr/bin/chromium',headless:true,chromiumSandbox:true,args:['--disable-dev-shm-usage','--disable-gpu','--disable-background-networking','--no-proxy-server'],env:{PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:join(home,'.config'),XDG_CACHE_HOME:join(home,'.cache'),LANG:'C.UTF-8'}});
 context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1});
 const p=await open({hostLlm:null,mode:'lightweight'},null);
 check('unverified host bridge displayed, full unavailable and mode/model disabled',await p.getByText('未核实',{exact:true}).isVisible()&&await mode(p).isDisabled()&&await model(p).isDisabled()&&await p.locator('option[value=full]').isDisabled()&&await endpoint(p).count()===0);
 check('unknown provider quota is stated, not verified',await p.getByText('由服务商账单或硬配额核对，宿主未验证',{exact:true}).isVisible());
 check('initial memory card read does not mutate',posts.length===0&&nativeMutations===0);
 await p.close();

 const q=await open({}, {writable:true});
 check('saved mode/independent provider/model/origin/host bridge displayed',await q.getByText('已保存轻量模式',{exact:true}).isVisible()&&await q.getByText('openai_compatible / fixture-model',{exact:true}).isVisible()&&await q.getByText('https://api.example.org',{exact:true}).isVisible()&&await q.getByText('关闭',{exact:true}).isVisible());
 check('existing endpoint cannot be changed through UI and no credential field',await endpoint(q).count()===0&&await q.locator('input[type=password]').count()===0&&await model(q).isEnabled());
 check('unchanged form save disabled',await save(q).isDisabled());
 check('narrow layout has no horizontal page overflow',await q.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await mode(q).selectOption('full');await save(q).click();
 check('full mode requires explicit quota acknowledgment',await q.getByText('请先确认该独立模型的实际免费额度或服务商硬配额。',{exact:true}).isVisible()&&posts.length===0&&!(await dialog(q).isVisible()));
 await quota(q).check();await save(q).click();await dialog(q).waitFor();
 check('confirmation copy is save-only, no auto restart',await dialog(q).getByText('不会自动重启',{exact:false}).isVisible());
 await cancel(q); await sleep(150);
 check('cancel confirmation no native mutation',posts.length===0&&nativeMutations===0);
 await save(q).click();await dialog(q).waitFor();await confirm(q);
 await q.getByText('已保存完整模式',{exact:true}).waitFor();await payloadCheck('confirmed full emits only safe CAS model-quota fields',{mode:'full',quotaConfirmed:true},0,q);
 check('full saved status does not claim runtime applied',await q.getByText('当前保存值，不代表已重启生效',{exact:true}).isVisible()&&setting.mode==='full'&&nativeMutations===1);
 await q.screenshot({path:join(out,'ready-full-390.png'),fullPage:true});result.screenshots.push('ready-full-390.png');
 await mode(q).selectOption('lightweight');await save(q).click();await dialog(q).waitFor();await confirm(q);await q.getByText('已保存轻量模式',{exact:true}).waitFor();
 await payloadCheck('pause to light requires no recap of quota and no endpoint',{mode:'lightweight',quotaConfirmed:false},1,q);
 await model(q).fill('fixture-model-new');await quota(q).check();await save(q).click();await confirm(q);await q.getByText('openai_compatible / fixture-model-new',{exact:true}).waitFor();
 await payloadCheck('change model same configured endpoint with quota and confirmation',{model:'fixture-model-new',mode:'lightweight',quotaConfirmed:true},2,q);
 check('same-endpoint model change did not transmit endpoint or credentials',!('newEndpoint' in posts.at(-1))&&setting.endpoint==='https://api.example.org/v1');
 await q.close();

 const a=await open({provider:'host',model:'',endpoint:'',endpointPresent:false,credential:'absent',fallbackToHost:true}, {writable:true});
 check('first safe route form only when empty credential and bridge off',await endpoint(a).isVisible()&&await model(a).isEnabled()&&await a.locator('option[value=full]').isDisabled()&&await a.locator('input[type=password]').count()===0);
 const before=posts.length, beforeWrites=nativeMutations;
 await model(a).fill('fixture-first-model');
 await endpoint(a).fill('http://127.0.0.1:9999/v1');await quota(a).check();await save(a).click();
 // If old client opens confirmation, confirm against local fixture (server rejects). A corrected client must reject before POST.
 if(await dialog(a).isVisible()){await confirm(a);await sleep(150);}
 check('reject unsafe first endpoint locally (no POST)',posts.length===before&&nativeMutations===beforeWrites);
 check('unsafe first endpoint cannot reach native config',nativeMutations===beforeWrites);
 const forbiddenEndpoints=['https://fake-user:fake-pass@api.example.org/v1','https://api.example.org/v1?token=fixture','https://api.example.org/v1#fixture','https://service.internal/v1','https://api.example.org/token-fixture'];
 for (const candidate of forbiddenEndpoints) {
   await endpoint(a).fill(candidate);await save(a).click();
   check('locally rejects unsafe URL variant '+forbiddenEndpoints.indexOf(candidate),posts.length===before&&!(await dialog(a).isVisible()));
 }
 await endpoint(a).fill('https://api.example.org/v1');await model(a).fill('sk-fixture-not-a-real-key');await save(a).click();
 check('locally rejects key-shaped model before POST',posts.length===before&&!(await dialog(a).isVisible()));
 const next=posts.length;
 await endpoint(a).fill('https://api.example.org/v1'); await model(a).fill('fixture-first-model'); await quota(a).check(); await save(a).click();await dialog(a).waitFor();await confirm(a);await a.getByText('openai_compatible / fixture-first-model',{exact:true}).waitFor();
 await payloadCheck('first HTTPS endpoint only saved with model, explicit quota and lightweight mode',{mode:'lightweight',model:'fixture-first-model',newEndpoint:'https://api.example.org/v1',quotaConfirmed:true},next,a);
 check('new endpoint has no credentials/bridge fallback, still not ready for full',setting.credential==='absent'&&setting.fallbackToHost===false&&await a.locator('option[value=full]').isDisabled());
 await a.screenshot({path:join(out,'first-route-390.png'),fullPage:true});result.screenshots.push('first-route-390.png');
 await a.close();
 const learn=await open({mode:'full',evolution:{enabled:false,maxCallsPerDay:24,maxTokensPerDay:300000}},{writable:true});
 const opt=learn.getByRole('checkbox',{name:'从已核验任务自主学习技能',exact:true});
 const calls=learn.getByRole('spinbutton',{name:'每日学习请求上限',exact:true});
 const tokens=learn.getByRole('spinbutton',{name:'每日学习保守Token预算',exact:true});
 check('new learning controls display saved independent opt-in off',!(await opt.isChecked())&&await calls.isDisabled());
 const beforeGrant=posts.length;await opt.check();await calls.fill('8');await tokens.fill('80000');await save(learn).click();
 check('evolution grant requires explicit owner quota confirmation before POST',posts.length===beforeGrant&&!(await dialog(learn).isVisible()));
 await quota(learn).check();await save(learn).click();await dialog(learn).waitFor();await confirm(learn);
 await learn.waitForFunction(()=>document.querySelector('[aria-label="从已核验任务自主学习技能"]')?.checked===true&&document.querySelector('[aria-label="每日学习请求上限"]')?.value==='8');
 check('native evolution grant precise fields and preserved independent model',posts.length===beforeGrant+1&&setting.evolution.enabled===true&&setting.evolution.maxCallsPerDay===8&&setting.evolution.maxTokensPerDay===80000&&setting.model==='fixture-model');
 await learn.screenshot({path:join(out,'learning-quota-390.png'),fullPage:true});result.screenshots.push('learning-quota-390.png');
 const beforeStop=posts.length;await opt.uncheck();await save(learn).click();await dialog(learn).waitFor();await confirm(learn);
 await learn.waitForFunction(()=>document.querySelector('[aria-label="从已核验任务自主学习技能"]')?.checked===false);
 check('explicit stop without new cost grant retains full mode and independent route',posts.length===beforeStop+1&&posts.at(-1).quotaConfirmed===false&&setting.mode==='full'&&setting.evolution.enabled===false);
 await learn.close();
 check('only expected actions were POSTed, no restart/other endpoint',allPaths.filter(([m])=>m==='POST').every(([,p])=>p==='/zy-admin/api/actions')&&posts.every(p=>p.action==='memory.learning.update'));
 check('no page JS errors',result.errors.length===0);
}catch(error){
  result.errors.push(String(error.message).slice(0,300));console.error(String(error));
}finally{
 result.requests=posts.map(p=>({keys:Object.keys(p).sort(),mode:p.mode,quotaConfirmed:p.quotaConfirmed,hasNewEndpoint:'newEndpoint' in p,hasModel:'model' in p}));
 result.nativeMutations=nativeMutations;result.finishedAt=new Date().toISOString();result.pass=result.checks.filter(c=>c.pass).length;result.total=result.checks.length;result.ok=result.errors.length===0&&result.pass===result.total;
 await writeFile(join(out,'memory-learning-ui.json'),JSON.stringify(result,null,2)+'\n');
 await browser?.close();await new Promise(r=>server.close(r));await rm(home,{recursive:true,force:true});
}
if(!result.ok) process.exitCode=1;
