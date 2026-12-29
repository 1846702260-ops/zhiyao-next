import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const repo = resolve(process.argv[2]);
const bin = resolve(process.argv[3]);
const root = await mkdtemp(join(tmpdir(), 'zy-admin-real-policy-'));
const home = join(root, 'home');
const dshHome = join(home, '.dsh');
await mkdir(dshHome, { recursive: true });
const bridgeDir = join(repo, 'runtime/bridge/dsh-go-bridge');
const admin = join(repo, 'runtime/plugins/zy-host-admin/lib/index.js');
const patch = await readFile(join(bridgeDir, 'cordis.patch.yml'), 'utf8');
const [, raw] = patch.split('    # --- shared rows ---\n');
assert(raw, 'shared rows missing');
const { controlOverlay } = await import(join(bridgeDir, 'lib/companion/control-overlay.js'));
const shared = controlOverlay(raw.replace('name: dsh-go-bridge/companion/full-context', 'name: ' + join(bridgeDir, 'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona', 'name: ' + join(bridgeDir, 'lib/companion/live-persona.js')), bridgeDir);
const overlay = join(root, 'overlay.yml');
await writeFile(overlay, `- insert:
    - id: dsh-go-bridge
      name: ${join(bridgeDir, 'lib/index.js')}
      config:
        appExecHosts: true
    - id: zy-host-admin
      name: ${admin}
      config:
        memosUrl: http://127.0.0.1:9
${shared}`);
let host;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const privateRule = 'SYNTHETIC_OWNER_POLICY_TEST_RULE_NOT_FOR_ADMIN';
function check(label, truth) {
  results.push({ label, ok: !!truth });
  if (!truth) throw Error('FAIL ' + label);
  console.log('PASS ' + label);
}
async function start() {
  const child = spawn(process.execPath, [bin, 'web', '--patch', overlay, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: home, DSH_HOME: dshHome, LANG: 'C.UTF-8', TZ:'Asia/Shanghai',
      DEEPSEEK_API_KEY:'synthetic-isolated-key', DEEPSEEK_BASE_URL:'http://127.0.0.1:9', ZY_LIFE_MEMOS_URL:'http://127.0.0.1:9',
      MUSE_DISPATCH_TEST:'1' },
    stdio:['ignore','pipe','pipe'],
  });
  host={ child, output:'', url:null, exited:new Promise(r=>child.on('exit',r)) };
  const data = chunk => {
    host.output += chunk;
    const m = host.output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/);
    if(m)host.url=m[1];
  };
  child.stdout.on('data',data);child.stderr.on('data',data);
  const deadline = Date.now()+45000;
  while(!host.url && Date.now()<deadline && child.exitCode===null) await sleep(100);
  if(!host.url) {console.error(host.output.replace(/token=[A-Za-z0-9_-]+/g,'token=<redacted>').slice(-1800));throw Error('isolated startup failed');}
  const login=await fetch(host.url,{redirect:'manual'});
  const cookie=login.headers.getSetCookie().map(x=>x.split(';',1)[0]).join('; ');
  assert(cookie,'isolated login failed');
  const base=new URL(host.url).origin;
  return {base,cookie,async api(path,body){
    const response=await fetch(base+path,{headers:{cookie,origin:base,'sec-fetch-site':'same-origin',...(body?{'content-type':'application/json'}:{})},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    return {status:response.status,data:await response.json()};
  }};
}
async function stop() {
  const h=host;if(!h)return;
  if(h.child.exitCode===null){h.child.kill('SIGTERM');await Promise.race([h.exited,sleep(5000)]);if(h.child.exitCode===null){h.child.kill('SIGKILL');await h.exited;}}
  host=null;
}
try {
  let c=await start();
  const unauth=await fetch(c.base+'/zy-admin/api/permissions',{redirect:'manual'});
  check('actual admin requires authentication',unauth.status===401);
  const nativePath='/dsh-go/v1/owner-policy', adminPath='/zy-admin/api/permissions';
  let n=await c.api(nativePath);
  check('actual rc4 native owner-policy available',n.status===200&&n.data.source==='owner');
  let seeded=await c.api(nativePath,{revision:n.data.revision,mode:'configured',disabled:[],sites:[],rules:privateRule});
  check('actual native private rules present in native authenticated owner endpoint',seeded.status===200&&seeded.data.rules===privateRule);
  let p=await c.api(adminPath);
  let group=p.data.data.groups.find(x=>x.id==='unified-policy');
  check('admin GET uses actual native revision, actions, mode',p.status===200&&group.available&&group.value.revision===seeded.data.revision&&group.value.actions.length===8);
  check('admin does not disclose native private rules',!JSON.stringify(p).includes(privateRule)&&group.value.rules===undefined);
  const originalRevision=seeded.data.revision;
  const body={action:'policy.update',requestId:'policy-actual-'+randomUUID(),expectedRevision:originalRevision,mode:'custom',disabled:['search','memory-search'],sites:['https://example.org/'],confirm:true};
  const out=await c.api('/zy-admin/api/actions',body);
  check('admin POST actual native CAS and verified readback',out.status===200&&out.data.readback.verified&&out.data.readback.revision===originalRevision+1);
  check('admin response no private rules',!JSON.stringify(out).includes(privateRule));
  n=await c.api(nativePath);
  check('native readback retains private owner rule and selected switches',n.data.rules===privateRule&&n.data.mode==='custom'&&n.data.disabled.includes('search')&&n.data.disabled.includes('memory-search')&&n.data.sites[0]==='https://example.org');
  const ledger=await readFile(join(dshHome,'zy-host-admin/idempotency.json'),'utf8');
  const audit=await readFile(join(dshHome,'zy-host-admin/audit.jsonl'),'utf8');
  check('durable ledger and audit do not retain private rule',!ledger.includes(privateRule)&&!audit.includes(privateRule));
  const stale=await c.api('/zy-admin/api/actions',{...body,requestId:'stale-'+randomUUID()});
  check('stale admin expectedRevision rejected by actual owner state',stale.status===409);
  await stop();
  c=await start();
  n=await c.api(nativePath);
  check('actual host restart persisted owner revision and rule',n.data.revision===originalRevision+1&&n.data.rules===privateRule);
  const replay=await c.api('/zy-admin/api/actions',body);
  check('actual admin restart idempotency returns safe receipt',replay.status===200&&replay.data.idempotent===true&&replay.data.readback.revision===originalRevision+1&&!JSON.stringify(replay).includes(privateRule));
  n=await c.api(nativePath);
  check('idempotent replay did not change native revision',n.data.revision===originalRevision+1);
  // Real headless browser on the same isolated owner interface; no external site opens.
  if(process.argv[5]&&process.argv[6]) {
    const require=createRequire(import.meta.url);
    const {chromium}=require(process.argv[5]);
    const browser=await chromium.launch({headless:true,executablePath:process.argv[6],args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
    try {
      const page=await browser.newPage({ viewport:{width:390,height:844} });
      await page.goto(host.url,{waitUntil:'domcontentloaded'});
      await page.goto(c.base+'/zy-admin/#permissions',{waitUntil:'domcontentloaded'});
      const save=page.getByRole('button',{name:'保存主人策略',exact:true});
      await save.waitFor();
      const mode=page.getByRole('combobox',{name:'浏览器策略'});
      const search=page.getByRole('checkbox',{name:'搜索',exact:true});
      check('real admin browser shows current switches and browser mode',await mode.inputValue()==='custom'&&!(await search.isChecked()));
      check('real admin browser DOM contains no private rule',!(await page.locator('body').innerText()).includes(privateRule));
      await search.check();
      await mode.selectOption('off');
      await save.click();
      await page.getByRole('button',{name:'取消',exact:true}).click();
      n=await c.api(nativePath);
      check('real browser cancel leaves native revision unchanged',n.data.revision===originalRevision+1);
      await save.click();
      await page.getByRole('button',{name:'确认',exact:true}).click();
      const end=Date.now()+7000;
      do { await sleep(100);n=await c.api(nativePath); } while(n.data.revision===originalRevision+1&&Date.now()<end);
      check('real browser save changes actual native state only once',n.data.revision===originalRevision+2&&n.data.mode==='off'&&!n.data.disabled.includes('search')&&n.data.rules===privateRule);
      const group=page.locator('article').filter({hasText:'统一主人开关与全局策略'});
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
      check('real narrow browser page has no horizontal overflow',!overflow);
    } finally { await browser.close(); }
  }
  console.log('ALL PASS',results.length);
  await writeFile(process.argv[4],JSON.stringify({engine:'DSH rc.4 actual isolated host',checks:results,production:false,paidModelCalls:0},null,2)+'\n');
} finally {await stop();await rm(root,{recursive:true,force:true});}
