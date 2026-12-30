// Muse Chat→Work 桥接隔离宿主端到端验收（可复现回执用）。
//
// 需要：已按 repo 补丁链打好补丁的 DSH 0.3.0-rc.x 隔离前缀（DSH_PREFIX），Node 24。
// 不需要：任何真实 API Key（使用同目录 mock-model.mjs 的本地合成模型）、当前日用宿主、生产端口。
//
//   DSH_PREFIX=/path/to/dsh-prefix node runtime/tests/muse-tasks/e2e.mjs
//
// 全程只监听 127.0.0.1 临时端口，使用临时 HOME/DSH_HOME（MUSE_E2E_ROOT 可指定）。
// 场景：提交→执行中→完成回执；幂等去重（并发/重放不重复执行）；待确认（原生审批）；
//       宿主停机（接口不可达）→ 重启后冷读：已完成保留回执、被停机打断的任务如实 interrupted；重放仍不重复执行。
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rmdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const bridgeDir = join(repoRoot, 'runtime', 'bridge', 'dsh-go-bridge');
const dshPrefix = process.env.DSH_PREFIX;
if (!dshPrefix) { console.error('DSH_PREFIX is required (patched DSH prefix dir)'); process.exit(2); }
const binJs = join(dshPrefix, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const nodeBin = process.execPath;

const workRoot = process.env.MUSE_E2E_ROOT ? resolve(process.env.MUSE_E2E_ROOT) : await mkdtemp(join(tmpdir(), 'muse-e2e-'));
const homeDir = join(workRoot, 'home');
const dshHome = join(homeDir, '.dsh');
await mkdir(homeDir, { recursive: true });
await mkdir(dshHome, { recursive: true });
await mkdir(join(homeDir, 'work'), { recursive: true });
const fakeBin = join(workRoot, 'fake-bin');
await mkdir(fakeBin, { recursive: true });
await writeFile(join(fakeBin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) throw new Error(`check failed: ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. 隔离 overlay（与 rtbuild.py overlay_entries(with_bridge=True) 相同的两条行） ----
const patchText = await readFile(join(bridgeDir, 'cordis.patch.yml'), 'utf8');
const [head, sharedRaw] = patchText.split('    # --- shared rows ---\n');
if (sharedRaw === undefined) throw new Error('cordis.patch.yml: shared rows marker not found');
let shared = sharedRaw
  .replace('name: dsh-go-bridge/companion/full-context', `name: ${join(bridgeDir, 'lib', 'companion', 'full-context.js')}`).replace('name: dsh-go-bridge/companion/live-persona', `name: ${join(bridgeDir, 'lib', 'companion', 'live-persona.js')}`);
const control = process.env.MUSE_CONTROL_TEST === '1';
if (control) {
  const {controlOverlay} = await import(join(bridgeDir,'lib','companion','control-overlay.js'));
  shared = controlOverlay(shared, bridgeDir) + `
    - id: test-budget
      name: ${join(here,'budget.mjs')}
${process.env.MUSE_MEMOS_DIST && process.env.MUSE_DISPATCH_TEST==='1' ? `    - id: synthetic-memos
      name: ${join(here,'memory-fixture.mjs')}` : ''}
`;
}
let fixture,modeClicks=0;
if(process.env.MUSE_BROWSER_TEST==='1'){
  const {createServer}=await import('node:http');
  fixture=createServer((req,res)=>{
    res.setHeader('content-type','text/html;charset=UTF-8');
    if(process.env.MUSE_B28_FLUTTER&&req.url==='/')
      return res.end(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>
      body{background:#eef2f8;color:#123;font:24px sans-serif;margin:12px}
      .mobile{display:none}@media(max-width:600px){.mobile{display:block}.desktop{display:none}}
      </style><h1 class="desktop">DESKTOP</h1><h1 class="mobile">MOBILE</h1><h2 id="ticker">FRAME 0</h2>
      <button onclick="document.body.style.background='pink'">Change</button>
      <script>let n=0;setInterval(()=>document.querySelector('#ticker').textContent='FRAME '+(++n),700)</script>`);
    if(process.env.MUSE_B28_BROWSER&&req.url==='/b28-manual')
      return res.end('<meta name="viewport" content="width=device-width"><h1>Public synthetic manual</h1>');
    if(process.env.MUSE_B28_BROWSER&&req.url==='/b28-click'){modeClicks++;return res.end('ok');}
    if(process.env.MUSE_VIEWER_TEST&&req.url==='/')return res.end(`<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>星河 · 隔离测试</title>
      <style>body{font:28px sans-serif;background:#edf2fa;color:#182743;margin:8%}main{background:white;border-radius:30px;padding:6%}input{display:block;font:inherit;border-radius:10px;margin-top:24px}</style>
      <main>星河 · 隔离测试<h1>查看用量</h1>请接管浏览器并输入测试口令
      ${process.env.MUSE_B28_BROWSER?`<button style="position:absolute;left:10px;top:10px;width:100px;height:50px" onclick="fetch('/b28-click');document.querySelector('input').focus()">测试坐标</button>`:''}
      <input autofocus type=password onkeydown="if(event.key==='Enter' && this.value==='abc')location.href='/ready'"></main>`);
    res.end(`<button onclick="this.outerHTML='用量 37GB，更新于 10:15'">查看用量</button>`);
  });
  await new Promise(ok=>fixture.listen(0,'127.0.0.1',ok));
  const origin=process.env.ZY_FIXTURE='http://127.0.0.1:'+fixture.address().port;
  const root=join(workRoot,'profiles');
  await mkdir(root,{mode:0o700});
  shared+='    - id: test-browser\n      name: '+join(repoRoot,'runtime/browser/plugin.mjs')+
    '\n      config: '+JSON.stringify({root,allowedOrigins:[origin],fixture:origin,chrome:process.env.ZY_CHROME,
      xserver:process.env.ZY_XSERVER,ownerId:'demo',hostId:'test',profileId:'demo'})+'\n';
  console.log('isolated',workRoot);
}
const live=process.env.ZY_PUBLIC_VIEW==='1' ? await (await import('./public-view.mjs')).liveViewer(repoRoot) : null;
if(live)shared+=live.plugin;
// Optional actual Flutter dashboard test, with real native task/schedule/approval
// endpoints. The admin plugin's memory route is tested separately against the
// isolated real MemOS viewer; no external service or production host is used.
if(process.env.PET_HUB_FLUTTER){
  shared+='    - id: pet-hub-admin-test\n      name: '+join(repoRoot,'runtime/plugins/zy-host-admin/lib/index.js')+
    '\n      config: {memosUrl: "http://127.0.0.1:1"}\n';
}
const overlay = `- insert:\n    - id: dsh-go-bridge\n      name: ${join(bridgeDir, 'lib', 'index.js')}\n      config:\n        appExecHosts: true\n${shared}`;
const overlayPath = join(workRoot, 'overlay.yml');
const newApi=process.env.DSH_WEB_FETCH_PROVIDER==='deepseek-fetch-api';
const webConfig=process.env.MUSE_PUBLIC_TEST==='1' ? `
- id: web
  config:
    searchProvider: ${newApi?'deepseek-search-api':'deepseek-official'}
    fetchProvider: ${newApi?'deepseek-fetch-api':'http'}
` : '';
await writeFile(overlayPath, overlay+(live?.overlay??webConfig));

// ---- 2. 合成模型 ----
const mockLog = [];
const mock = spawn(nodeBin, [join(here, 'mock-model.mjs')], { env: { ...process.env, MUSE_MOCK_PORT: '0', MUSE_MOCK_DELAY_MS: '1200' }, stdio: ['ignore', 'pipe', 'pipe'] });
let mockBase;
mock.stdout.on('data', (d) => { const s = String(d); mockLog.push(s); const m = s.match(/listening (http:\/\/127\.0\.0\.1:\d+)/); if (m) mockBase = m[1]; });
mock.stderr.on('data', (d) => mockLog.push(String(d)));
const waitFor = async (fn, label, timeoutMs = 30000) => { const start = Date.now(); while (Date.now() - start < timeoutMs) { const v = await fn(); if (v) return v; await sleep(120); } throw new Error(`timeout waiting for ${label}`); };
await waitFor(() => mockBase, 'mock-model');

// ---- 3. 宿主进程管理 ----
const hostLogs = [];
function startHost(port = 0) {
  const child = spawn(nodeBin, [binJs, 'web', '--patch', overlayPath, '--host', '127.0.0.1', '--port', String(port), '--no-open'], {
    cwd: workRoot,
    env: {
      ...process.env, ...live?.childEnv, HOME: homeDir, DSH_HOME: dshHome, TZ: 'Asia/Shanghai', LANG: 'C.UTF-8',
      PATH: `${fakeBin}:${process.env.PATH}`,
      DEEPSEEK_API_KEY: 'muse-isolated-e2e-key', DEEPSEEK_BASE_URL: mockBase,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, url: null, log: '' };
  const onData = (d) => { const s = String(d); state.log += s; hostLogs.push(s); const m = state.log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/); if (m) state.url = m[1]; };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  state.exited = new Promise((resolveExit) => child.on('exit', (code, signal) => resolveExit({ code, signal })));
  return state;
}
async function stopHost(state) {
  if (!state || state.child.exitCode !== null) return;
  state.child.kill('SIGTERM');
  await Promise.race([state.exited, sleep(5000)]);
  if (state.child.exitCode === null) { state.child.kill('SIGKILL'); await state.exited; }
}
async function login(url) {
  const res = await fetch(url, { redirect: 'manual' });
  const set = res.headers.getSetCookie?.() ?? [];
  const cookie = set.map((c) => c.split(';', 1)[0]).join('; ');
  if (!cookie) throw new Error(`login failed: HTTP ${res.status}`);
  return cookie;
}
function client(url, cookie) {
  const base = new URL(url).origin;
  const headers = { cookie, origin: base };
  const json = async (res) => { const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch { body = { raw: text }; } return { status: res.status, body }; };
  return {
    base,
    async post(path, body, method='POST') { return json(await fetch(base + path, { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })); },
    async get(path) { return json(await fetch(base + path, { method: 'GET', headers })); },
    async rpc(method, args) {
      const rpcId = crypto.randomUUID();
      const res = await fetch(`${base}/api/${method}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }) });
      const body = await res.json();
      if (!body?.result?.ok) throw new Error(`${method}: ${JSON.stringify(body?.result?.error)}`);
      return body.result.value;
    },
  };
}
const TASKS = '/dsh-go/v1/muse/tasks';
const pollTask = async (api, taskId, stopWhen, timeoutMs = 25000) => {
  const seen = [];
  const start = Date.now();
  for (;;) {
    const { status, body } = await api.get(`${TASKS}/${taskId}`);
    if (status !== 200) throw new Error(`GET task ${taskId}: HTTP ${status} ${JSON.stringify(body)}`);
    seen.push(body.task.status);
    if (stopWhen(body.task)) return { task: body.task, seen };
    if (Date.now() - start > timeoutMs) throw new Error(`poll timeout; seen=${JSON.stringify(seen)} last=${JSON.stringify(body.task)}`);
    await sleep(80);
  }
};

// Synthetic Feed fixtures only in the freshly created isolated HOME. Owner
// reactions themselves must enter through the actual hosted HTTP route below.
if(process.env.MUSE_IDEA_CAPS_TEST==='1' && process.env.MUSE_IDEA_FEEDBACK_TEST==='1'){
  const {createZyStore}=await import(join(bridgeDir,'lib','zy-life','store.js'));
  const store=createZyStore({home:dshHome,owner:'owner'});
  await store.mutate(doc=>{
    const at=new Date().toISOString();
    for(const [number,title] of [[1,'A1 synthetic disliked event'],[2,'A1 synthetic liked event']]){
      const id='feed-'+String(number).padStart(4,'0'),url='https://example.org/a1-fixture/'+number;
      doc.feedItems.push({id,title,summary:'Synthetic fixture, not a real public event.',source:{url,title,publishedAt:at},canonicalUrl:url,
        verification:'verified',eventVersion:1,whyCreated:'Isolated fixture',eventAt:at,publishedAt:at,lastMeaningfulChange:at,
        createdAt:at,updatedAt:at,topic:'fixture-'+number,status:{read:false,feedback:null,discussed:false},
        evidence:[{ref:url,quote:'Synthetic test only'}],revisions:[],updates:[],linkedGoalIds:[],linkedTaskIds:[]});
    }
    doc.counters.feed=2;
  });
}
let host = startHost(0);
let exitCode = 1;
const evidence = { workRoot, dshPrefix, startedAt: new Date().toISOString() };
try {
  await waitFor(() => { if (host.child.exitCode !== null) throw Error('host exited'); return host.url; }, 'dsh web startup', 180000);
  const hostPort = new URL(host.url).port;
  evidence.host = { url: host.url.replace(/token=.*/, 'token=<redacted>'), port: hostPort };
  let cookie = await login(host.url);
  let api = client(host.url, cookie);

  const caps = await api.get('/dsh-go/v1/capabilities');
  check('capabilities 含 muse-tasks', caps.status === 200 && caps.body.capabilities.includes('muse-tasks'), caps.body.capabilities.slice(-3));

  if(live){
    await live.run({api,host,workRoot,homeDir,dshHome,check,sleep});
  }else if (control) {
    check('opt-in control capability',caps.body.capabilities.includes('zy-control-v1'));
    check('unrestricted POST blocked',(await api.post(TASKS,{v:1,requestId:'manual-1234',
      chat:{sessionId:'chat'},goal:'test'})).status===403);
    if(process.env.MUSE_POLICY_TEST){
      const path='/dsh-go/v1/owner-policy';
      const initial=await api.get(path);
      check('policy default',initial.status===200 && initial.body.revision===0 && initial.body.mode==='configured' && initial.body.browserAvailable);
      const saved=await api.post(path,{...initial.body,disabled:['env'],rules:'合成偏好',mode:'off'});
      check('policy owner update',saved.status===200 && saved.body.revision===1);
      check('policy stale blocked',(await api.post(path,initial.body)).status===409);
      check('anonymous policy denied',!(await fetch(host.url+path)).ok);
      await stopHost(host);
      host=startHost(0);
      await waitFor(()=>host.url,'restart policy',25000);
      cookie=await login(host.url);
      api=client(host.url,cookie);
      const current=(await api.get(path)).body;
      check('profile policy restored',current.rules==='合成偏好' && current.disabled.includes('env') && current.mode==='off');
      check('owner revocation',(await api.post(path,{...initial.body,revision:current.revision})).body.rules==='');
    }
    const chat = await api.rpc('session/create', {request:{agentPreset:'dsh-go-companion',cwd:workRoot}});
    const sessionId = chat.sessionId;
    const say = text => api.rpc('session/prompt',{request:{sessionId,requestId:crypto.randomUUID(),
      mode:'queue',content:[{type:'text',text}]}});
    const events = async () => (await api.rpc('session/events', {request:{
      address:{kind:'session',sessionId},maxMessages:200}})).records.map(r=>r.event);
    const ended = async n => (await events()).filter(e=>e.type==='turn/end' && e.data.reason.kind==='completed').length >= n;
    const receiptFor = async (task, expected) => {
      const log = await events();
      const records = log.filter(e => e.type === 'plugin:dsh-go-bridge/task-receipt' &&
        e.data.taskId === task.taskId);
      const ev = records[0];
      return records.length === 1 && ev.data.chatSessionId === sessionId &&
        ev.data.reviewId === 'rcpt-' + task.taskId && ev.data.summary.includes(expected) &&
        ev.data.resultRef.workSessionId === task.work.sessionId;
    };
    if (process.env.MUSE_IDEA_CAPS_TEST==='1') {
      const zy='/dsh-go/v1/zy';
      const selection={provider:'deepseek-official',model:'deepseek-flash'};
      const config=await api.post(zy+'/schedule',{growthModelSelection:selection,budget:{maxModelUnitsPerDay:4}},'PUT');
      const costClass=config.body.schedule.growthModelStatus.costClass;
      check('Ideas uses isolated approved synthetic route',config.status===200&&config.body.schedule.growthModelStatus.available===true&&['free','paid','unknown'].includes(costClass));
      check('Ideas starts with real goal', (await api.post(zy+'/goals',{title:'实际文件交付验收',nextStep:'生成并回读验收文件',requestId:'a1-goal'})).status===201);
      await say('A1 隔离验收，请完成当前实际工作。');
      await waitFor(()=>ended(1),'A1 companion current turn',15000);
      if(process.env.MUSE_IDEA_FEEDBACK_TEST==='1'){
        for(const [id,action] of [['feed-0001','dislike'],['feed-0002','like']]){
          const reaction=await api.post(zy+'/feed/items/'+id+'/feedback',{action,eventVersion:1});
          check('Owner Feed reaction through real HTTP '+action,reaction.status===200&&reaction.body.item.status.feedback===action);
        }
        const ledger=(await api.get(zy+'/schedule')).body.schedule.runsToday;
        check('Owner feedback did not start model work',ledger.modelUnits===0&&ledger.reservedUnits===0);
      }
      const genRequest={requestId:'a1-native-generation',maxItems:1,budgetUnits:1,...(costClass==='free'?{}:{
        authorizePaidModel:true,authorizeUnknownCost:costClass==='unknown',approvalScope:{...selection,costClass,budgetUnits:1}})};
      const generated=await api.post(zy+'/ideas/generate',genRequest);
      const idea=generated.body.ideas?.[0];
      check('Production Ideas prompt sees actual native file capability',generated.status===201&&idea?.feasibility==='ready'&&idea.requiredCapabilities.includes('files')&&idea.capabilityGaps.length===0, {status:generated.status,result:generated.body.run?.result,reason:generated.body.error?.code,feasibility:idea?.feasibility});
      check('One model unit, true goal reference',generated.body.run.actualUnits===1&&idea.evidenceRefs.some(r=>r.kind==='goal'));
      const replay=await api.post(zy+'/ideas/generate',genRequest);
      check('Generation replay preserves same card and run',replay.status===200&&replay.body.ideas[0].id===idea.id&&replay.body.run.id===generated.body.run.id);
      const result=await api.post(zy+'/ideas/'+idea.id+'/to-work',{requestId:'a1-native-accept',chatSessionId:sessionId,expectedVersion:idea.proposalVersion});
      const taskId=result.body.work?.taskId;
      check('Confirmed Ideas enters actual native standard Work',!!taskId, {status:result.status,reason:result.body.error?.code});
      const terminal=await pollTask(api,taskId,task=>['completed','failed','cancelled'].includes(task.status),45000);
      check('Actual native Work completes file',terminal.task.status==='completed'&&(await readFile(join(workRoot,'a1-proof.txt'),'utf8'))==='a1-discovery-proof');
      const nativeEvents=(await api.rpc('session/events',{request:{address:{kind:'session',sessionId:terminal.task.work.sessionId},maxMessages:180}})).records.map(r=>r.event);
      check('Native command and actual file evidence',nativeEvents.some(e=>e.type==='tool/result'&&JSON.stringify(e.data).includes('a1-discovery-proof')));
      // Native result projection and repeated acceptance must read the same task, not dispatch twice.
      const synced=await api.post(zy+'/ideas/'+idea.id+'/work-sync',{taskId,requestId:'a1-native-sync'});
      check('Ideas reads back native terminal outcome',synced.status===200&&synced.body.idea.result?.status==='completed');
      const repeat=await api.post(zy+'/ideas/'+idea.id+'/to-work',{requestId:'a1-native-accept',chatSessionId:sessionId,expectedVersion:idea.proposalVersion});
      check('Same confirmed Work replay is idempotent',repeat.status===200&&repeat.body.work.taskId===taskId&&(await api.get(TASKS+'?chatSessionId='+sessionId)).body.tasks.length===1);
      if(process.env.MUSE_IDEA_FEEDBACK_TEST==='1'){
        await stopHost(host);
        host=startHost(0);await waitFor(()=>host.url,'A1 feedback restart',30000);
        api=client(host.url,await login(host.url));
        const disliked=(await api.get(zy+'/feed/items/feed-0001')).body.item;
        const liked=(await api.get(zy+'/feed/items/feed-0002')).body.item;
        check('Owner reactions survive actual host restart without rewriting history',disliked.status.feedback==='dislike'&&liked.status.feedback==='like');
        const previous=await api.post(zy+'/ideas/generate',genRequest);
        check('No model replay after real restart',previous.status===200&&previous.body.run.id===generated.body.run.id&&previous.body.ideas[0].id===idea.id);
      }
    } else if (process.env.MUSE_UNIFIED_TEST) {
      const {tlsClient} = await import('../../browser/test-tls.mjs');
      await writeFile(join(workRoot,'fixture.txt'),'sample-42');
      const run = phase => tlsClient({host,workRoot,sessionId,repoRoot,phase});
      const zy = '/dsh-go/v1/zy';
      const schedule = zy+'/schedule';
      const put = data => api.post(schedule,data,'PUT');
      check('isolated schedule off',(await api.get(schedule)).body.schedule.mode==='off');
      await put({ideas:{enabled:true}});
      const config=(await put({approvals:{majorUpdates:true},budget:{maxRemindersPerDay:1}})).body.schedule;
      check('independent settings',config.ideas.enabled && config.approvals.majorUpdates &&
        config.budget.maxRemindersPerDay===1 && config.growthModelSelection===null);
      const idea=(await api.post(zy+'/ideas',{title:'合并验收',description:'同一条点子转为目标',requestId:'unified-idea'})).body.idea;
      const convert=()=>api.post(zy+'/ideas/'+idea.id+'/to-goal',{requestId:'unified-goal'});
      const [one,two]=await Promise.all([convert(),convert()]);
      check('single conversion',one.body.goal?.id && one.body.goal.id===two.body.goal?.id);
      check('stop',(await api.post(schedule+'/stop',{})).body.schedule.emergencyStopped);
      await run('submit');
      const tasks = async () => (await api.get(TASKS+'?chatSessionId='+sessionId)).body.tasks;
      const before = await tasks();
      check('two original messages, two Work sessions', before.length === 2 &&
        new Set(before.map(t => t.originChatMessageId)).size === 2 &&
        new Set(before.map(t => t.work.sessionId)).size === 2);
      for(const t of before) {
        check('file readback',await readFile(join(workRoot,t.receipt.summary+'.txt'),'utf8') === 'sample-42');
        check('original native event',await receiptFor(t,t.receipt.summary));
      }
      await stopHost(host);
      // Simulate loss of the secondary index write after native commit.
      // Only touch the freshly-created fixture, with the Host fully stopped.
      const path=join(dshHome,'dsh-go','muse-tasks.json');
      const doc=JSON.parse(await readFile(path,'utf8'));
      const lost=doc.tasks.find(t=>t.taskId===before[0].taskId);
      if (!lost || lost.chat.sessionId!==sessionId || doc.tasks.length!==2) throw Error('fixture mismatch');
      for (const field of ['receipt','review','reviewId','receiptDelivered','receiptDeliveredAtMs',
        'deliveredAt','deliveredEventSeq','deliveredEventType']) delete lost[field];
      delete lost.receiptAdmission.eventSeq;
      delete lost.receiptAdmission.confirmedAtMs;
      lost.receiptAdmission.state='appending';
      await writeFile(path,JSON.stringify(doc));
      host = startHost(0);
      await waitFor(()=>host.url,'restart',30000);
      api = client(host.url,await login(host.url));
      const saved=(await api.get(schedule)).body.schedule;
      check('persisted settings and stop',saved.emergencyStopped && saved.ideas.enabled &&
        saved.approvals.majorUpdates && saved.budget.maxRemindersPerDay===1);
      check('same goal on retry',(await convert()).body.goal?.id===one.body.goal.id);
      await waitFor(async()=> (await tasks()).find(t=>t.taskId===lost.taskId)?.receipt?.recoveredFromNativeLog,
        'passive original receipt recovery',20000);
      check('cold native recovery before new prompt',await receiptFor(lost,before[0].receipt.summary));
      await run('restore');
      const after = await tasks();
      check('no new tasks after restart', after.length === before.length);
      for(const t of before) {
        const fresh = after.find(x=>x.taskId===t.taskId);
        check('original cursor and payload',fresh?.receiptEventSeq===t.receiptEventSeq &&
          fresh.stateSeq>=t.stateSeq && fresh.receipt.summary===t.receipt.summary && await receiptFor(t,t.receipt.summary));
      }
    }else if(fixture){
      if(process.env.MUSE_BROWSER_ROUTING){
        await say('早上好呀');
        await waitFor(()=>ended(1),'greeting',15000);
        check('no tool for greeting',!(await events()).some(e=>e.type==='tool/call'));
        await say('读一下网页 https://example.org/');
        await waitFor(()=>ended(2),'web read',30000);
        check('public page without browser',(await events()).some(e=>e.type==='tool/result'&&
          JSON.stringify(e.data).includes('Example Domain')) &&
          !(await import('node:fs/promises').then(fs=>fs.readdir(join(workRoot,'profiles')))).length);
      }
      if(process.env.MUSE_B28_BROWSER&&!process.env.MUSE_B28_FLUTTER){
        const root='/dsh-go/v1/browser/tasks',control='/dsh-go/v1/browser/control';
        const modelEventsBefore=(await events()).length;
        const before=(await api.get(root)).body;
        check('B28 empty native task list',before.items.length===0&&before.capacity.max===1);
        check('B28 unauthenticated tasks refused',!(await fetch(api.base+root)).ok);
        const input={requestId:'manual-intent-b28',title:'合成手动浏览',url:process.env.ZY_FIXTURE+'/b28-manual',mode:'mobile'};
        const first=await api.post(root,input);
        check('B28 manual real browser task',first.status===201&&first.body.source==='manual'&&
          first.body.browser.state==='waiting_user'&&first.body.browser.mode==='mobile'&&first.body.browser.width===480,first.body.browser?.state);
        const id=first.body.taskId,command=(action,args={})=>api.post(control,{
          taskId:id,browserId:first.body.browser.browserId,epoch:first.body.browser.controlEpoch,action,...args});
        check('B28 same manual intent readback no duplicate',(await api.post(root,input)).body.taskId===id);
        check('B28 conflict same id',(await api.post(root,{...input,mode:'desktop'})).status===409);
        check('B28 another manual task while active refused',(await api.post(root,{...input,requestId:'manual-another-b28'})).status===409);
        const list=(await api.get(root)).body;
        check('B28 persisted active task + capacity',list.items.length===1&&list.items[0].taskId===id&&list.capacity.active===1);
        check('B28 detail same live scope',(await api.get(root+'/'+id)).body.browser.browserId===first.body.browser.browserId);
        const preview='/dsh-go/v1/browser/preview?taskId='+id+'&browserId='+first.body.browser.browserId+'&epoch='+first.body.browser.controlEpoch;
        const shot=await api.get(preview);
        check('B28 native real thumbnail',shot.status===200&&shot.body.mime==='image/jpeg'&&
          Buffer.from(shot.body.data,'base64').readUInt16BE(0)===0xffd8&&Math.max(shot.body.previewWidth,shot.body.previewHeight)<=320);
        check('B28 preview rate limited',(await api.get(preview)).status===204);
        check('B28 guest preview denied',!(await fetch(api.base+preview)).ok);
        const take=await command('take');
        check('B28 manual owner control',take.status===200&&take.body.state.state==='human');
        const mode=await command('mode',{mode:'desktop',epoch:take.body.state.controlEpoch,lease:take.body.lease});
        check('B28 native control mode same task and renewed lease',mode.status===200&&mode.body.state.taskId===id&&
          mode.body.state.mode==='desktop'&&mode.body.state.width===1024&&mode.body.lease!==take.body.lease);
        check('B28 old lease/epoch cannot control',(await command('ticket',{epoch:mode.body.state.controlEpoch,lease:take.body.lease})).status===409);
        check('B28 manual cannot give AI control',(await command('give',{epoch:mode.body.state.controlEpoch,lease:mode.body.lease})).status===409);
        check('B28 safe preview disabled after handoff',(await api.get(preview.replace(/epoch=\d+$/,'epoch='+mode.body.state.controlEpoch))).status===204);
        const stop=await command('stop',{epoch:mode.body.state.controlEpoch,lease:mode.body.lease});
        check('B28 explicit stop manual',stop.status===200&&stop.body.state.state==='stopped');
        check('B28 manual no model native events',(await events()).length===modelEventsBefore);
        await waitFor(async()=> (await api.get(root+'/'+id)).body.browser.state==='stopped','manual durable stop',3000);
        await stopHost(host);host=startHost(0);await waitFor(()=>host.url,'B28 actual host restart',25000);
        cookie=await login(host.url);api=client(host.url,cookie);
        const restored=(await api.get(root)).body;
        check('B28 cold persisted manual receipt, no active browser',restored.items.length===1&&restored.items[0].taskId===id&&restored.items[0].browser.state==='stopped'&&restored.capacity.active===0);
        check('B28 same create after restart only reads old task',(await api.post(root,input)).body.browser.state==='stopped');
      }
      await say((process.env.MUSE_B29_VIEWER_DEVICE?'现在我在手机上，':'')+'打开 '+process.env.ZY_FIXTURE+'/ ，帮我查星河用量和更新时间'+(process.env.MUSE_HOLD_TEST?'，让我看实时画面':'')+(process.env.MUSE_B29_OWNER_HANDOFF?'，让我接管看看':''));
      await waitFor(()=>ended(process.env.MUSE_BROWSER_ROUTING?3:1),'dispatch',25000);
      const rows=async()=>{
        try { return JSON.parse(await readFile(join(dshHome,'dsh-go','muse-tasks.json'),'utf8')).tasks; }
        catch (error) { if (error.code==='ENOENT') return []; throw error; }
      };
      if(process.env.MUSE_B30_ADMISSION_FAILURE){
        // Intentionally invoke the actual Chromium launcher at a nonexistent
        // executable, within the isolated fixture. No spoof of native Work.
        let [failed]=await rows();
        check('actual browser launch failure before native Work submission',failed?.phase==='submit_failed'&&failed?.browser?.state==='failed'&&failed?.lastErrorCode==='browser_unavailable'&&!failed.acceptedAtMs);
        const workEvents=async()=> (await api.rpc('session/events',{request:{address:{kind:'session',sessionId:failed.work.sessionId},maxMessages:180}})).records.map(r=>r.event);
        const nativePrompt=ev=>ev.some(e=>e.type==='agent/inbox/spliced'&&e.data?.inserted?.some(m=>m.id===failed.work.promptRequestId)||e.type==='user/message'&&e.data?.id===failed.work.promptRequestId);
        check('no actual native Work prompt on pre-submission launch failure',!nativePrompt(await workEvents()));
        let single=(await api.get(TASKS+'/'+failed.taskId)).body.task;
        check('legacy HTTP display safe failure, explicit admission rejected+browser failure',single.status==='failed'&&single.admissionPhase==='rejected'&&single.lastError==='browser_unavailable'&&single.browserState==='failed'&&!single.admissionDurable);
        const queryStatus=async text=>{
          const before=(await events()).at(-1)?.seq??0;await say(text);
          return waitFor(async()=>{
            const es=await events();
            const call=es.find(e=>e.seq>before&&e.type==='tool/call'&&e.data.name==='zy_read'&&(typeof e.data.arguments==='string'?JSON.parse(e.data.arguments):e.data.arguments)?.action==='status');
            const result=call&&es.find(e=>e.type==='tool/result'&&e.data.message?.toolCallId===call.data.callId);
            return result&&es.some(e=>e.type==='turn/end'&&e.data.turn===call.data.turn&&e.data.reason.kind==='completed')?result:null;
          },'exact native status result and terminal owner turn',25000);
        };
        let last=await queryStatus('帮我查看星河任务状态');
        check('actual Chat status tool projects rejected (not pending/running)',JSON.stringify(last.data).includes('admissionPhase')&&JSON.stringify(last.data).includes('rejected'),{hasResult:!!last});
        check('no fabricated execution review/model admission for a pre-launch rejection',!(await rows())[0].review&&!(await events()).some(e=>e.type==='plugin:dsh-go-bridge/task-admission'));
        // Exercise the exact observed B29 legacy migration state in the
        // isolated index while the disposable Host is stopped.
        await stopHost(host);
        const path=join(dshHome,'dsh-go','muse-tasks.json');
        const legacy=JSON.parse(await readFile(path,'utf8'));
        const row=legacy.tasks.find(r=>r.taskId===failed.taskId);row.phase='unknown';delete row.lastErrorCode;await writeFile(path,JSON.stringify(legacy));
        host=startHost(0);await waitFor(()=>host.url,'restart unconfirmed admission',25000);cookie=await login(host.url);api=client(host.url,cookie);
        single=(await api.get(TASKS+'/'+failed.taskId)).body.task;
        check('legacy actual unknown with no native anchor stays explicitly unconfirmed after restart',single.status==='failed'&&single.admissionPhase==='unknown'&&single.outcome==='admission_unconfirmed'&&single.browserState==='failed'&&!single.nativePromptDurable);
        last=await queryStatus('再核对一次星河任务状态');
        check('actual Chat status tool reports unknown and no new Work',JSON.stringify(last.data).includes('admissionPhase')&&JSON.stringify(last.data).includes('unknown')&&(await rows()).length===1&&!nativePrompt(await workEvents()));
      }else if(process.env.MUSE_B29_REASONING_POLICY_TEST){
        const active=await waitFor(async()=>{
          const r=(await rows())[0];return r?.browser&&['agent','waiting_user','human'].includes(r.browser.state)&&r;
        },'actual original native browser before reasoning preference CAS',20000);
        const path='/dsh-go/v1/owner-policy';
        const policy=(await api.get(path)).body;
        const enabled=await api.post(path,{...policy,chatAutoReasoning:true});
        const disabled=await api.post(path,{...enabled.body,chatAutoReasoning:false});
        const current=(await api.get('/dsh-go/v1/browser/tasks/'+active.taskId)).body.browser;
        check('B29 actual authenticated reasoning-only CAS preserves active native browser identity/epoch',enabled.status===200&&enabled.body.chatAutoReasoning===true&&disabled.status===200&&disabled.body.chatAutoReasoning===false&&
          current.browserId===active.browser.browserId&&current.controlEpoch===active.browser.controlEpoch&&['agent','waiting_user','human'].includes(current.state));
        const ticket=await api.post('/dsh-go/v1/browser/control',{action:'ticket',taskId:active.taskId,browserId:active.browser.browserId,epoch:active.browser.controlEpoch});
        check('B29 actual pre-CAS viewer epoch still grants a valid scoped ticket',ticket.status===200);
        check('B29 true browser/owner permission still unchanged',disabled.body.mode===policy.mode&&JSON.stringify(disabled.body.sites)===JSON.stringify(policy.sites)&&
          JSON.stringify(disabled.body.disabled)===JSON.stringify(policy.disabled)&&disabled.body.rules===policy.rules);
      }
      if(process.env.MUSE_B30_ADMISSION_FAILURE){
        // Assertions above have closed this isolated failure-mode scenario.
      }else if(process.env.MUSE_B28_FLUTTER){
        const active=await waitFor(async()=>{
          const r=(await rows())[0];return r?.browser?.state==='agent'&&r.browser.previewAvailable&&r;
        },'B28 real public agent page and preview',20000);
        const hook=spawn(process.env.MUSE_B28_FLUTTER,[],{cwd:join(repoRoot,'app'),
          env:{...process.env,ZY_B28_TEST_BASE:api.base,ZY_B28_TEST_COOKIE:cookie,ZY_B28_TEST_LAUNCH_URL:host.url,
            ZY_B28_TEST_TASK_ID:active.taskId,ZY_B28_TEST_BROWSER_ID:active.browser.browserId,
            ZY_B28_TEST_CHAT_ID:sessionId,ZY_B28_TEST_FIXTURE_URL:process.env.ZY_FIXTURE+'/'},
          stdio:['ignore','inherit','inherit']});
        const result=await Promise.race([new Promise(resolve=>hook.once('exit',resolve)),sleep(180000).then(()=>{hook.kill('SIGTERM');return -1;})]);
        check('B28 real native Flutter hook',result===0);
        const current=(await api.get('/dsh-go/v1/browser/tasks/'+active.taskId)).body;
        if(['agent','human','waiting_user'].includes(current.browser.state)){
          const stopped=await api.post('/dsh-go/v1/browser/control',{action:'stop',taskId:active.taskId,
            browserId:active.browser.browserId,epoch:current.browser.controlEpoch});
          check('B28 fixture cleanup stops remaining browser',stopped.status===200);
        }
        check('B28 real hook browser scope remains exact',(await rows()).filter(r=>r.taskId===active.taskId).length===1);
      }else if(process.env.MUSE_BROWSER_STOP){
        const {stopExercise}=await import('../../browser/exercise.mjs');
        await stopExercise({api,cookie,rows,check,waitFor});
      }else{
        if(process.env.MUSE_VIEWER_TEST){
          if(process.env.MUSE_TLS_TEST){
            await waitFor(async()=> (await rows())[0]?.browser?.state==='waiting_user','login page',15000);
            const {tlsClient}=await import('../../browser/test-tls.mjs');
            await tlsClient({host,workRoot,sessionId,repoRoot});
          }
          const {exercise}=await import('../../browser/exercise.mjs');
          await exercise({api,cookie,rows,check,waitFor,workRoot,modeClicks:()=>modeClicks});
        }
        await waitFor(async()=> (await rows())[0]?.review==='delivered','browser receipt',40000);
        if(process.env.MUSE_HOLD_TEST){
          const [held]=await rows();
          const command=action=>api.post('/dsh-go/v1/browser/control',{action,taskId:held.taskId,
            epoch:held.browser.controlEpoch,browserId:held.browser.browserId});
          check('viewer remains available after receipt',held.browser.state==='agent'&&(await command('ticket')).body.input===false);
          if(process.env.MUSE_B29_OWNER_HANDOFF&&!process.env.MUSE_B29_INSUFFICIENT)
            check('completed Work is view-only unless actual owner takes retained lease',held.browser.workFinished&&held.browser.ownerOnlyControl&&held.browser.state==='agent');
          else check('completed Work grants no input',(await command('take')).status===409);
          if(process.env.MUSE_POLICY_TEST){
            const route='/dsh-go/v1/owner-policy';
            const settings=(await api.get(route)).body;
            check('revoke held browser via owner settings',(await api.post(route,{...settings,mode:'off'})).status===200);
            check('closed browser rejects previous epoch',(await command('ticket')).status!==200);
          }else check('close without cancelling Work',(await command('stop')).body.state.state===(process.env.MUSE_B29_INSUFFICIENT?'failed':'completed'));
          await waitFor(async()=> (await rows())[0].browser.state===(process.env.MUSE_B29_INSUFFICIENT?'failed':'completed'),'release',4000);
        }
        const [task]=await rows();
        const required=process.env.MUSE_B29_INSUFFICIENT?'insufficient':'verified';
        check('real browser proof',task.plan.stopReason===required&&task.plan.evidence.some(e=>e.kind==='browser')
          &&(task.browser.state===(required==='verified'?'completed':'failed')||task.browser.presentation?.retainUntil&&task.browser.presentation.verification===required),[task.plan.stopReason,task.plan.evidence,task.browser.state]);
        const reports=(await events()).filter(e=>e.type==='assistant/message' &&
          e.data.message.content.some(c=>c.text?.includes('37GB')));
        if(process.env.MUSE_B29_INSUFFICIENT)check('insufficient evidence never marked accepted',task.plan.steps.every(s=>s.status!=='verified')&&task.browser.presentation.verification==='insufficient');
        else check('one original chat model report',task.reviewMode==='model' && reports.length===1 &&
          reports[0].data.message.id===task.deliveredMessageId && !(await receiptFor(task,'37GB')));
      }
    }else if(process.env.MUSE_PLAN_TEST) {
      await say('早上好呀');
      await waitFor(()=>ended(1),'greeting',15000);
      check('no planning on greeting',!(await events()).some(e=>e.type==='tool/call'));
      await writeFile(join(workRoot,'alpha.txt'),'Alfa\n');
      await writeFile(join(workRoot,'beta.txt'),'Delta');
      await writeFile(join(workRoot,'draft.txt'),'草案');
      const proc=spawn('python3',['-c','import time;open("/proc/self/comm","w").write("zyTideTest");time.sleep(80)']);
      const rows=async()=>JSON.parse(await readFile(join(dshHome,'dsh-go','muse-tasks.json'),'utf8')).tasks;
      try {
        await say('看看这里开了哪些程序，回想我的风筝，对照 https://example.org/ ，比较两份方案（乙含 Delta），检查草案并生成潮汐报告 result.txt，回读报告应有推荐乙');
        await waitFor(()=>ended(2),'combined',50000);
        const ev=await events();
        const results=ev.filter(e=>e.type==='tool/result').map(e=>JSON.stringify(e.data.message.content));
        check('combined public, host and memory', ['Example Domain','zyTideTest','蓝色'].every(x=>results.some(r=>r.includes(x))),results.map(x=>x.length));
        const [active]=await rows();
        await say('办到哪了');
        await waitFor(()=>ended(3),'progress',10000);
        check('progress reports source plan',(await events()).some(e=>e.type==='tool/result' &&
          JSON.stringify(e.data).includes(active.plan.planId)));
        await say('补充：汇报时只讲结论');
        await waitFor(()=>ended(4),'supplement',10000);
        check('owner supplement',(await rows())[0].supplement==='汇报时只讲结论');
        await waitFor(async()=> (await rows())[0]?.review==='delivered','plan receipt',50000);
        const [task]=await rows();
        check('one task, one repair',task.plan.revision===1 && task.plan.stopReason==='verified' &&
          task.plan.cursor===2 && (await rows()).length===1,task.plan);
        check('artifact read back',await readFile(join(workRoot,'result.txt'),'utf8')==='推荐乙');
        check('exactly one report',(await events()).filter(e=>e.type==='assistant/message'&&
          JSON.stringify(e.data).includes('已核对潮汐报告')).length===1,{taskId:task.taskId,review:task.review});
        await stopHost(host);
        host=startHost(0);
        await waitFor(()=>host.url,'plan restart',25000);
        api=client(host.url,await login(host.url));
        const restored=(await api.get(TASKS+'?chatSessionId='+sessionId)).body.tasks;
        const [saved]=await rows();
        check('restart preserves plan and delivery',restored.length===1 && restored[0].taskId===task.taskId &&
          saved.plan.planId===active.plan.planId && saved.reviewId===task.reviewId &&
          saved.deliveredMessageId===task.deliveredMessageId && saved.review==='delivered');
      } finally {proc.kill();}
    } else if (process.env.MUSE_DISPATCH_TEST==='1') {
      const proc=spawn('python3',['-c','import time;open("/proc/self/comm","w").write("zyScopeTest");time.sleep(30)']);
      try {
        await say('看看电脑上开了啥');
        await waitFor(()=>ended(1),'applications',15000);
        check('host process visible',(await events()).some(e=>e.type==='tool/result' && JSON.stringify(e.data).includes('zyScopeTest')));
      } finally {proc.kill();}
      await writeFile(join(workRoot,'fixture.txt'),'sample-42');
      // A directory at the index path fails reads. Never replace an existing file.
      const broken=join(dshHome,'dsh-go','muse-tasks.json');
      await mkdir(join(dshHome,'dsh-go'),{recursive:true});
      await mkdir(broken);
      const {default:WS}=await import(join(dshPrefix,'node_modules/ws/index.js'));
      const socket=new WS(api.base.replace(/^http/,'ws')+'/api/remote.mux',{headers:{cookie,origin:api.base}});
      let clientId,answerError;
      socket.on('open',()=>socket.send(JSON.stringify({type:'open',streamId:crypto.randomUUID(),endpoint:'$events',payload:{args:{}}})));
      socket.on('message',raw=>{
        const event=JSON.parse(raw).value;
        if(event?.type==='ready') clientId=event.clientId;
        if(event?.type==='waterfall' && event.event==='approval/request')
          api.rpc('$events/result',{clientId,eventId:event.eventId,outcome:{kind:'result',value:'rejected'}})
            .catch(error=>{answerError=error;});
      });
      await waitFor(()=>clientId,'approval stream',6000);
      const manual=await api.rpc('session/create',{request:{agentPreset:'standard',cwd:workRoot}});
      await api.rpc('session/prompt',{request:{sessionId:manual.sessionId,requestId:crypto.randomUUID(),mode:'queue',
        content:[{type:'text',text:'手工合成验证，执行命令复制 fixture.txt 到 manual.txt 并读取，查风筝记忆和公开示例网页'}]}});
      await waitFor(()=>readFile(join(workRoot,'manual.txt'),'utf8').then(x=>x==='sample-42',()=>false),'manual',15000);
      const nativeLog=async id=>(await api.rpc('session/events',{request:{address:{kind:'session',sessionId:id},maxMessages:200}})).records.map(r=>r.event);
      await waitFor(async()=> (await nativeLog(manual.sessionId)).some(e=>e.type==='turn/end'),'manual complete',40000);
      await rmdir(broken);
      await say('合成验证，执行命令复制 fixture.txt 到 assigned.txt 并读取，查风筝记忆和公开示例网页');
      await waitFor(()=>ended(2),'dispatch',15000);
      const list=async()=> (await api.get(TASKS+'?chatSessionId='+sessionId)).body.tasks;
      const [work]=await list();
      check('standard Work created',work?.control?.executionMode==='standard-work' && work.control.mode==='analysis',work?.control?.executionMode);
      await waitFor(async()=> (await list())[0].control.reviewState==='delivered','report',45000);
      const wEvents=(await api.rpc('session/events',{request:{address:{kind:'session',sessionId:work.work.sessionId},maxMessages:200}})).records.map(r=>r.event);
      socket.close();
      if(answerError) throw answerError;
      for(const [label,log,file] of [['manual',await nativeLog(manual.sessionId),'manual.txt'],['assigned',wEvents,'assigned.txt']]){
        const results=log.filter(e=>e.type==='tool/result').map(e=>JSON.stringify(e.data));
        const calls=log.filter(e=>e.type==='tool/call').map(e=>e.data.name);
        check(label+' file + command',calls.includes('bash') && (await readFile(join(workRoot,file),'utf8'))==='sample-42',calls);
        check(label+' native rejection',log.some(e=>e.type==='approval/decided' && e.data.outcome==='rejected'));
        if(process.env.MUSE_MEMOS_DIST) check(label+' MemOS',calls.includes('memos_search') && results.some(r=>r.includes('蓝色')));
        if(process.env.MUSE_MEMOS_DIST && process.env.MUSE_PUBLIC_TEST==='1' && !newApi)
          check(label+' native HTTP',calls.includes('web_fetch') && results.some(r=>r.includes('Example Domain')));
      }
      check('manual independent',(await list()).length===1 && manual.sessionId!==work.work.sessionId);
      check('real native command',wEvents.some(e=>e.type==='tool/result' && e.data.message.content.some(c=>c.text?.includes('sample-42'))));
      check('original Chat got one model report',(await events()).filter(e=>e.type==='assistant/message' && e.data.message.content.some(c=>c.text==='合成验证已完成')).length===1);
      if (process.env.MUSE_MEMOS_DIST) {
        for(const [i,expected] of ['蓝色','红色','memory_no_match'].entries()){
          const before=(await events()).length;
          await say('你记得我的风筝吗？'+i);
          await waitFor(async()=> (await events()).slice(before).some(e=>e.type==='turn/end'),'memory',45000);
          const raw=(await events()).slice(before).find(e=>e.type==='tool/result')?.data.message.content[0].text;
          check('memory '+i,raw?.includes(expected) && (!i || !raw.includes('蓝色')),JSON.parse(raw).kind);
        }
      }
      if (process.env.MUSE_PUBLIC_TEST==='1') {
        for (const text of ['12 乘 3','这台电脑的配置','阳江天气','那北京呢','今天呢','读一下网页 https://example.org/','今天的新闻' ]) {
          const before=(await events()).length;
          await say(text);
          await waitFor(async()=> (await events()).slice(before).some(e=>e.type==='turn/end'),text,45000);
          const step=(await events()).slice(before);
          const payload=step.find(e=>e.type==='tool/result')?.data.message.content[0].text;
          let r;
          try { r=JSON.parse(payload); } catch {r={kind:payload?.slice(0,50)};}
          const article=r.articles?.find(a=>a.kind==='ok' && a.publication?.date && a.url.startsWith('https://'));
          const valid=text==='12 乘 3'?r===36:text.includes('配置')?!!r.cpu:
            text.includes('网页')?r.kind==='ok' && r.text.includes('Example Domain'):
            text.includes('新闻')?!!article:r.city===(text==='阳江天气'?'阳江':'北京') && Number.isFinite(r.celsius);
          check(text,valid,{date:article?.publication.date,kind:r.kind,city:r.city,utc:r.utc,celsius:r.celsius,engine:r.engine,
            article:r.articles?.find(a=>a.publication)?.url,source:r.source,status:r.status,keys:Object.keys(r).slice(0,6)});
        }
        await say('帮我研究公开示例网页并核验');
        const analysis=await waitFor(async()=> (await list()).find(r=>r.control?.executionMode==='analysis'),'research');
        await waitFor(async()=> (await list()).some(r=>r.taskId===analysis.taskId && r.control.reviewState==='delivered'),'research delivery',40000);
        const records=(await api.rpc('session/events',{request:{address:{kind:'session',sessionId:analysis.work.sessionId},maxMessages:200}})).records.map(r=>r.event);
        check('research used real public reader',records.some(e=>e.type==='tool/call' && e.data.name==='zy_web_read') &&
          records.some(e=>e.type==='tool/result' && JSON.stringify(e.data).includes('Example Domain')));
        check('verified default and registered http',hostLogs.join('').includes('isolated default checked: '+process.env.DSH_WEB_FETCH_PROVIDER),process.env.DSH_WEB_FETCH_PROVIDER);
        check('two distinct tasks, pinned origins',work.taskId!==analysis.taskId && work.work.sessionId!==analysis.work.sessionId &&
          (await list()).length===2,{tasks:[work.taskId,analysis.taskId],work:work.work.sessionId,chat:sessionId});
      }
    } else {
    await say('快答，普通闲聊');
    await waitFor(()=>ended(1),'ordinary chat',8000);
    check('direct chat',(await events()).every(e=>e.type!=='tool/call'));
    check('quick turn disabled reasoning',(await events()).some(e=>e.type==='request/header' && e.data.header.config.reasoningEffort==='off'));
    const chatTools = [...new Set((await events()).filter(e=>e.type==='request/header').flatMap(e=>(e.data.header.tools??[]).map(t=>t.name)))];
    check('Chat exposes native tools alongside compatibility zy_read',
      chatTools.includes('zy_read') && ['bash','read','write','web_search'].every(t=>chatTools.includes(t)),chatTools);
    await say('CONTROL_CALC');
    await waitFor(()=>ended(2),'calculation',8000);
    check('calculation result',JSON.stringify(await events()).includes('"text":"36"'));
    check('direct arithmetic without a synthesis call',(await events()).some(e=>e.type==='assistant/message' && e.data.message.content.some(c=>c.text==='36')));
    await say('CONTROL_ANALYSIS');
    const list = async () => (await api.get(TASKS+'?chatSessionId='+sessionId)).body.tasks;
    await waitFor(async () => (await list()).length, 'automatic task', 10000);
    const [row] = await list();
    check('analysis started',row?.control?.mode === 'analysis' && row.control.selection?.provider==='deepseek-official');
    await say('补充：算出18天步行和4天公交的总时间和费用');
    await waitFor(()=>ended(4),'continued chat',10000);
    check('durable local receipt',JSON.stringify(await events()).includes('已把这条补充写入任务'));
    check('work still active during chat',(await list())[0].status==='running');
    const done = await pollTask(api,row.taskId,t=>t.status==='completed');
    check('analysis receipt',!!done.task.receipt?.summary);
    check('worker used scoped read-only tool set',done.task.receipt.summary==='公交省时 15 分钟。',done.task.receipt.summary);
    const wEvs = (await api.rpc('session/events', { request: { address: { kind: 'session', sessionId: row.work.sessionId }, maxMessages: 200 } })).records.map(r=>r.event);
    const wTools = [...new Set(wEvs.filter(e=>e.type==='request/header').flatMap(e=>(e.data.header.tools??[]).map(t=>t.name)))].sort();
    check('worker tools are only zy_search and zy_web_read', JSON.stringify(wTools)===JSON.stringify(['zy_search','zy_web_read']), wTools);
    check('worker pinned to read-only permission preset', wEvs.some(e=>e.type==='permission/preset' && e.data?.preset==='read-only') && !wEvs.some(e=>e.type==='permission/preset' && e.data?.preset==='danger-full-access'), wEvs.filter(e=>e.type.startsWith('permission')).map(e=>({type:e.type, data:e.data})));
    await waitFor(()=>ended(5),'native review',8000);
    const reviewed=async()=> (await events()).filter(e=>e.type==='assistant/message' &&
      e.data.message.content.some(c=>c.text==='总时间1420分钟（23小时40分），合计16元。')).length;
    check('review persisted in Chat',await reviewed()===1);
    check('no receipt mirroring',!('reply' in done.task.control));
    await say('CONTROL_ANALYSIS');
    await waitFor(()=>ended(6),'budget',8000);
    check('budget refused',JSON.stringify(await events()).includes('没有可用额度'));
    await stopHost(host);
    host = startHost(0);
    await waitFor(()=>host.url,'restart',15000);
    api = client(host.url,await login(host.url));
    check('restored task',(await list())[0]?.taskId===row.taskId && (await list())[0]?.control.reviewState==='delivered' && await reviewed()===1);
    check('single work',(await list()).length===1);
    await say('补充：这是迟到的条件');
    await waitFor(()=>ended(7),'late receipt',8000);
    check('no false confirmation after restart',JSON.stringify(await events()).includes('未确认这条补充已写入任务'));
    }
  } else {
  // ---- A. 自然请求 → 真实 Work 任务 → 运行 → 完成回执 ----
  const goalA = '帮我调研 zhiyao-next 的开源项目并整理三条结论';
  const bodyA = { v: 1, requestId: 'chatreq-A-0001', chat: { sessionId: 'chat-demo', scope: 'e2e-host' }, goal: goalA, title: '调研开源项目' };
  const createdA = await api.post(TASKS, bodyA);
  check('POST 提交 A → 201 pending/running', createdA.status === 201 && ['pending', 'running'].includes(createdA.body.task.status), { http: createdA.status, status: createdA.body.task.status, work: createdA.body.task.work.sessionId });
  const taskA = createdA.body.task;
  check('work 会话是新创建的真实会话 id', typeof taskA.work.sessionId === 'string' && taskA.work.sessionId.startsWith('session-') && taskA.work.created === true && taskA.work.link === `dsh-work://session/${taskA.work.sessionId}`, taskA.work);
  const polledA = await pollTask(api, taskA.taskId, (t) => ['completed', 'failed'].includes(t.status));
  check('A 轮询期间观察到真实 running', polledA.seen.includes('running'), polledA.seen);
  check('A 终态 completed + 回执摘要来自会话日志', polledA.task.status === 'completed' && polledA.task.outcome === 'completed' && typeof polledA.task.receipt?.summary === 'string' && polledA.task.receipt.summary.length > 0, { status: polledA.task.status, receipt: polledA.task.receipt });
  check('A 回执关联同一 Work 会话与 event seq', polledA.task.receipt?.sessionId === taskA.work.sessionId && polledA.task.receipt?.link === taskA.work.link && Number.isInteger(polledA.task.receipt?.seq) && polledA.task.native.endSeq >= polledA.task.receipt.seq, { seq: polledA.task.receipt?.seq, endSeq: polledA.task.native.endSeq, anchorSeq: polledA.task.native.anchorSeq, turn: polledA.task.native.turn });
  const workTools = [...new Set((await api.rpc('session/events', { request: { address: { kind: 'session', sessionId: taskA.work.sessionId }, maxMessages: 200 } })).records.map(r=>r.event).filter(e=>e.type==='request/header').flatMap(e=>(e.data.header.tools??[]).map(t=>t.name)))];
  check('标准 Work 保留原生 peers 工具', workTools.includes('peers') && workTools.includes('peers_read'), workTools);
  check('标准 Work 不泄漏研究/Chat 专用工具', !workTools.includes('zy_search') && !workTools.includes('zy_web_read') && !workTools.includes('zy_read'), workTools);
  evidence.taskA = { taskId: polledA.task.taskId, workSessionId: polledA.task.work.sessionId, status: polledA.task.status, seen: polledA.seen, receipt: polledA.task.receipt };

  // ---- B. 幂等：重放同键 + 并发同键都不重复执行 ----
  const sessionsBefore = (await api.rpc('session/list', { _request: {} })).items.length;
  const replayA = await api.post(TASKS, bodyA);
  check('重放 A → 200 同一 taskId/同一 Work 会话', replayA.status === 200 && replayA.body.task.taskId === taskA.taskId && replayA.body.task.work.sessionId === taskA.work.sessionId, { http: replayA.status, taskId: replayA.body.task.taskId });
  const bodyC = { v: 1, requestId: 'chatreq-C-0003', chat: { sessionId: 'chat-demo', scope: 'e2e-host' }, goal: '并发同键：只应执行一次的任务', title: '并发任务' };
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => api.post(TASKS, bodyC)));
  const concurrentIds = new Set(concurrent.map((r) => r.body.task?.taskId));
  check('6 路并发同键 → 同一 taskId，且只有 1 个 201', concurrentIds.size === 1 && concurrent.filter((r) => r.status === 201).length === 1 && concurrent.filter((r) => r.status === 200).length === 5, concurrent.map((r) => r.status));
  const polledC = await pollTask(api, [...concurrentIds][0], (t) => ['completed', 'failed'].includes(t.status));
  const sessionsAfter = (await api.rpc('session/list', { _request: {} })).items.length;
  check('重放 + 6 路并发只多出 1 个 Work 会话（共 +1）', sessionsAfter === sessionsBefore + 1 && polledC.task.status === 'completed', { before: sessionsBefore, after: sessionsAfter, taskC: polledC.task.taskId });
  const conflict = await api.post(TASKS, { ...bodyA, goal: '完全不同的目标，不应复用同一 requestId' });
  check('同键不同内容 → 409 muse/request-conflict', conflict.status === 409 && conflict.body.error?.code === 'muse/request-conflict', conflict.body);

  // ---- C. 待确认：原生审批 ----
  const bodyB = { v: 1, requestId: 'chatreq-B-0002', chat: { sessionId: 'chat-demo', scope: 'e2e-host' }, goal: '审批探针：执行一个需要授权的命令', title: '审批探针任务' };
  const createdB = await api.post(TASKS, bodyB);
  check('POST 提交 B → 201', createdB.status === 201, createdB.status);
  const taskB = createdB.body.task;
  const polledB = await pollTask(api, taskB.taskId, (t) => t.status === 'waiting_approval');
  check('B 进入 waiting_approval 且 pendingInput 来自原生审批', polledB.task.status === 'waiting_approval' && polledB.task.pendingInput.includes('approval') && polledB.task.native.running === true, { status: polledB.task.status, pendingInput: polledB.task.pendingInput });
  evidence.taskB = { taskId: taskB.taskId, workSessionId: taskB.work.sessionId, statusAtStop: polledB.task.status, pendingInput: polledB.task.pendingInput };

  // ---- D. 列表（Chat 重开找回） ----
  const listed = await api.get(`${TASKS}?chatSessionId=chat-demo&limit=10`);
  const listedIds = (listed.body.tasks ?? []).map((t) => t.taskId);
  check('列表按 chatSessionId 找回 A/B/C；其它 Chat 不可见', listed.status === 200 && listedIds.includes(taskA.taskId) && listedIds.includes(taskB.taskId) && listedIds.includes([...concurrentIds][0]) && listed.body.tasks.every((t) => t.chat.sessionId === 'chat-demo'), { count: listedIds.length });
  const listedOther = await api.get(`${TASKS}?chatSessionId=chat-other`);
  check('其它 Chat 列表为空', listedOther.status === 200 && listedOther.body.tasks.length === 0, listedOther.body);
  const missing = await api.get(`${TASKS}/muse-0000000000000000000000`);
  check('不存在的任务 → 404 muse/task-not-found', missing.status === 404 && missing.body.error?.code === 'muse/task-not-found', missing.status);

  if(process.env.PET_HUB_FLUTTER){
    // Independent approval probes, separate from task B which must remain
    // pending for the existing restart acceptance.
    const approvals=[];
    for(let i=0;i<2;i++){
      const made=await api.post(TASKS,{v:1,requestId:'pet-hub-approval-'+i,
        chat:{sessionId:'pet-hub-chat-fixture'},goal:'审批探针：隔离授权验证 '+i});
      check('pet hub approval submitted '+i,made.status===201);
      const waiting=await pollTask(api,made.body.task.taskId,t=>t.status==='waiting_approval');
      approvals.push(waiting.task.work.sessionId);
    }
    const manual=await api.rpc('session/create',{request:{agentPreset:'standard',cwd:workRoot}});
    const schedule=await api.rpc('schedule/create',{request:{title:'Pet Hub synthetic reminder',prompt:'Never triggered by this test',
      timing:{kind:'after',after_seconds:86400},target:{kind:'session',sessionId:manual.sessionId}}});
    check('pet hub native schedule created',typeof schedule.id==='string');
    const petB25 = process.env.PET_HUB_B25_NATIVE === '1';
    let chatIds=[];
    if(petB25){
      const pointerRoute='/dsh-go/v1/zy/main-chat';
      const historyRoute='/dsh-go/v1/zy/approval-history';
      const guest=await fetch(api.base+historyRoute+'?sessionId='+approvals[0]);
      check('native owner approval history rejects unauthenticated reads',[401,403].includes(guest.status),guest.status);
      for(const name of ['original','older']){
        const chat=await api.rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd:workRoot}});
        chatIds.push(chat.sessionId);
        await api.rpc('session/prompt',{request:{sessionId:chat.sessionId,requestId:crypto.randomUUID(),mode:'queue',content:[{type:'text',text:'Synthetic PetHub Chat '+name}]}});
        await waitFor(async()=> (await api.rpc('session/events',{request:{address:{kind:'session',sessionId:chat.sessionId},maxMessages:20}})).records.some(r=>r.event.type==='turn/end'),'synthetic Chat completed',20000);
      }
      const before=await api.get(pointerRoute);
      check('native main pointer read available',before.status===200);
      const bound=await api.post(pointerRoute,{action:'bind',sessionId:chatIds[0],expectedRevision:before.body.mainChat.revision,confirm:true});
      check('isolated initial main Chat bound',bound.status===200&&bound.body.mainChat.sessionId===chatIds[0]);
      const stale=await api.post(pointerRoute,{action:'bind',sessionId:chatIds[1],expectedRevision:before.body.mainChat.revision,confirm:true});
      check('native stale Chat pointer CAS denied',stale.status===409);
    }
    const ui=spawn(process.env.PET_HUB_FLUTTER,['test','--no-pub','-j','1','test/pets/pet_hub_test.dart'],{
      cwd:join(repoRoot,'app'),env:{...process.env,PET_HUB_TEST_MODE:'tasks',PET_HUB_LAUNCH_URL:host.url,
        PET_HUB_FIXTURE_JSON:JSON.stringify({taskId:taskA.taskId,manualId:manual.sessionId,
          scheduleId:schedule.id,approvalSessions:approvals,chatIds,petB25,taskReceipt:polledA.task.receipt.summary})},stdio:'inherit',
    });
    const exit=await new Promise(resolve=>ui.on('exit',resolve));
    check('actual Flutter PetHub native task/approval/schedule flows',exit===0,{exit});
    if(petB25){
      const pointer=await api.get('/dsh-go/v1/zy/main-chat');
      check('Flutter explicit pointer change really reached native durable state',pointer.body.mainChat.sessionId===chatIds[1]);
      for(const [index,id] of approvals.entries()){
        const path='/dsh-go/v1/zy/approval-history?sessionId='+id+'&limit=1';
        let next=null,cursor=null,pages=0,records=[];
        do{
          const response=await api.get(path+(cursor===null?'':'&throughSeq='+cursor)+(next===null?'':'&beforeSeq='+next));
          if(response.status!==200||response.body.ok!==true)throw new Error('native approval page unavailable');
          const page=response.body;
          if(cursor!==null&&page.cursor!==cursor)throw new Error('native cursor changed');
          if(next!==null&&page.hasMore&&page.nextBeforeSeq>=next)throw new Error('native cursor did not advance');
          cursor=page.cursor;next=page.hasMore?page.nextBeforeSeq:null;records.push(...page.records);
          if(++pages>120)throw new Error('native pagination failed to terminate');
        }while(next!==null);
        check('native pagination finds exact approval ask/decision '+index,pages>1&&records.some(r=>r.event.type==='approval/asked')&&records.some(r=>r.event.type==='approval/decided'),{pages,records:records.length});
      }
    }

  }

  // Optional native prompt idempotency probe: isolated synthetic model only.
  let intentSession=null;
  const intentId='muse-send-native-loss-fixture';
  const intentText='Synthetic native reconnect receipt test';
  const issueIntent=(id)=>api.rpc('session/prompt',{request:{sessionId:intentSession,requestId:id,
    mode:'queue',content:[{type:'text',text:intentText}]}});
  const intentEvents=async()=> (await api.rpc('session/events',{request:{
      address:{kind:'session',sessionId:intentSession},maxMessages:30}})).records.map(r=>r.event);
  const intentEchoes=async id=>(await intentEvents()).filter(e=>e.type==='user/message'&&e.data?.source?.rpcId===id);
  if(process.env.MUSE_PROMPT_INTENT_TEST==='1'){
    const created=await api.rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd:workRoot}});
    intentSession=created.sessionId;
    // Deliberately close the first HTTP response before decoding its ACK.
    // The gateway has actually admitted the request; the caller has no RPC
    // result and retries the same ID over a new connection.
    const {request}=await import('node:http');
    const payload=JSON.stringify({type:'client-request',rpcId:crypto.randomUUID(),method:'session/prompt',
      payload:{args:{request:{sessionId:intentSession,requestId:intentId,mode:'queue',content:[{type:'text',text:intentText}]}}}});
    await new Promise((resolve,reject)=>{
      const req=request(api.base+'/api/session/prompt',{method:'POST',
        headers:{cookie,origin:api.base,'content-type':'application/json','content-length':Buffer.byteLength(payload)}},res=>{
          res.destroy();req.destroy();resolve();
        });
      req.on('error',reject);req.end(payload);
    });
    await waitFor(async()=> (await intentEchoes(intentId)).length===1,'first request admitted with response lost',25000);
    check('lost response caller recovered native admission',(await intentEchoes(intentId)).length===1);
    await issueIntent(intentId);
    await waitFor(async()=> (await intentEvents()).some(e=>e.type==='turn/end'),'first intent completed',25000);
    check('same native intent twice has one user echo',(await intentEchoes(intentId)).length===1);
    await issueIntent(intentId+'-distinct');
    await waitFor(async()=> (await intentEchoes(intentId+'-distinct')).length===1,'distinct equal text accepted',25000);
    await waitFor(async()=> (await intentEvents()).filter(e=>e.type==='turn/end').length>=2,'second intent completed',25000);
    check('distinct native IDs with equal text each consumed',(await intentEchoes(intentId)).length===1&&(await intentEchoes(intentId+'-distinct')).length===1);
  }

  // ---- E. 宿主停机：接口不可达（诚实显示未连接），重启后冷读 ----
  const downUrl = host.url;
  await stopHost(host);
  let offline = false;
  try { const r = await fetch(new URL(TASKS, downUrl), { headers: { cookie, origin: new URL(downUrl).origin } }); offline = r.status >= 500; } catch { offline = true; }
  check('宿主停机后接口不可达（fetch 失败 / 5xx）', offline, offline ? 'connection refused' : 'unexpected');

  host = startHost(0);
  await waitFor(() => host.url, 'dsh web restart', 180000);
  cookie = await login(host.url);
  api = client(host.url, cookie);
  evidence.hostRestarted = { url: host.url.replace(/token=.*/, 'token=<redacted>') };
  if(intentSession){
    await issueIntent(intentId);
    await sleep(1800);
    check('same native intent after host restart still has one echo and two total turns',(await intentEchoes(intentId)).length===1&&(await intentEvents()).filter(e=>e.type==='turn/end').length===2);
  }

  const coldA = await api.get(`${TASKS}/${taskA.taskId}`);
  check('重启后冷读 A：仍 completed 且回执摘要保持', coldA.status === 200 && coldA.body.task.status === 'completed' && coldA.body.task.receipt?.summary === polledA.task.receipt.summary && coldA.body.task.native.active === false, { status: coldA.body.task.status, active: coldA.body.task.native.active, summary: coldA.body.task.receipt?.summary });
  const coldB = await api.get(`${TASKS}/${taskB.taskId}`);
  check('重启后冷读 B：诚实 failed/interrupted（宿主停机未完成）', coldB.status === 200 && coldB.body.task.status === 'failed' && coldB.body.task.outcome === 'interrupted' && typeof coldB.body.task.detail === 'string', { status: coldB.body.task.status, outcome: coldB.body.task.outcome, detail: coldB.body.task.detail });
  const coldC = await api.get(`${TASKS}/${[...concurrentIds][0]}`);
  check('重启后冷读 C：completed', coldC.status === 200 && coldC.body.task.status === 'completed', coldC.body.task.status);
  const idsBeforeReplay = (await api.rpc('session/list', { _request: {} })).items.map((x) => x.sessionId).sort();
  const replayAfterRestart = await api.post(TASKS, bodyA);
  const idsAfterReplay = (await api.rpc('session/list', { _request: {} })).items.map((x) => x.sessionId).sort();
  check('重启后重放 A → 200 同一 taskId 且不新增 Work 会话', replayAfterRestart.status === 200 && replayAfterRestart.body.task.taskId === taskA.taskId && replayAfterRestart.body.task.status === 'completed' && JSON.stringify(idsBeforeReplay) === JSON.stringify(idsAfterReplay) && idsAfterReplay.includes(taskA.work.sessionId), { http: replayAfterRestart.status, sessionsBeforeReplay: idsBeforeReplay.length, sessionsAfterReplay: idsAfterReplay.length });
  evidence.sessions = { before: sessionsBefore, afterConcurrent: sessionsAfter, afterRestartBeforeReplay: idsBeforeReplay.length, afterRestartAfterReplay: idsAfterReplay.length };

  // 本机任务索引：极小、0600
  const indexPath = join(dshHome, 'dsh-go', 'muse-tasks.json');
  const indexStat = await (await import('node:fs/promises')).stat(indexPath);
  const indexDoc = JSON.parse(await readFile(indexPath, 'utf8'));
  check('本机任务索引文件 0600 且只含极小字段', (indexStat.mode & 0o777) === 0o600 && indexDoc.v === 1 && Array.isArray(indexDoc.tasks) && indexDoc.tasks.length === (process.env.PET_HUB_FLUTTER ? 5 : 3) && Object.keys(indexDoc.tasks[0]).sort().join(',') === 'anchorSeq,chat,createdAtMs,goal,key,lastError,lastOutcome,lastStatus,phase,requestId,taskId,title,updatedAtMs,work', { bytes: indexStat.size, tasks: indexDoc.tasks.length });
  evidence.index = { path: 'DSH_HOME/dsh-go/muse-tasks.json', bytes: indexStat.size, mode: '0600', tasks: indexDoc.tasks.length };

  }
  evidence.ok = true;
  exitCode = 0;
  console.log('\nALL CHECKS PASSED (' + checks.length + ')');
} catch (error) {
  console.error('\nE2E FAILED:', error?.stack ?? error);
  evidence.ok = false;
  evidence.error = String(error?.message ?? error);
} finally {
  evidence.checks = checks;
  evidence.finishedAt = new Date().toISOString();
  await writeFile(join(workRoot, 'evidence.json'), JSON.stringify(evidence, null, 2)).catch(() => {});
  live?.close();
  fixture?.close();
  await writeFile(join(workRoot, 'host.log'), hostLogs.join('').replace(/token=[A-Za-z0-9_-]+/g,'token=<redacted>')).catch(() => {});
  await stopHost(host).catch(() => {});
  mock.kill('SIGTERM');
  console.log('evidence:', join(workRoot, 'evidence.json'));
}
process.exit(exitCode);
