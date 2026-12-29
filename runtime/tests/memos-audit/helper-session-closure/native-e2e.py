#!/usr/bin/env python3
"""Native rc.4 MemOS transport isolation with loopback-only synthetic models."""
import argparse, concurrent.futures, hashlib, http.cookiejar, json, os, pathlib, secrets, shutil, socket, subprocess, tempfile, time, urllib.request, urllib.error
from pathlib import Path
p=argparse.ArgumentParser()
for n in ('repo','node','dsh','plugin','dependency-root','model-cache','lab-parent','output'):p.add_argument('--'+n,type=Path,required=True)
p.add_argument('--keep-lab',action='store_true')
a=p.parse_args();repo=a.repo.resolve();fixtures=repo/'runtime/tests/memos-audit';here=Path(__file__).resolve().parent
bridge=repo/'runtime/bridge/dsh-go-bridge';root=Path(tempfile.mkdtemp(prefix='memos-helper-native-',dir=a.lab_parent))
checks=[];procs=[];host=None;op=None;hostLogs=[]
def check(name,ok,detail=None):
    checks.append({'name':name,'ok':bool(ok),'detail':detail});print(('PASS ' if ok else 'FAIL ')+name,flush=True)
    if not ok:raise AssertionError(name)
def ports(n):
    sockets=[socket.socket() for _ in range(n)]
    try:
        for s in sockets:s.bind(('127.0.0.1',0))
        return [s.getsockname()[1] for s in sockets]
    finally:
        for s in sockets:s.close()
hp,vp,mp=ports(3);base=f'http://127.0.0.1:{hp}';viewer=f'http://127.0.0.1:{vp}';endpoint=f'http://127.0.0.1:{mp}/v1'
token=secrets.token_hex(24)
env={'HOME':str(root/'user-home'),'DSH_HOME':str(root/'home'),'PATH':str(a.node.parent)+':/usr/bin:/bin','LANG':'C.UTF-8','DSH_FIXED_LAUNCH_TOKEN':token,'FIXTURE_MAIN_KEY':'synthetic-only',
     'MEMOS_HELPER_CALLS':str(root/'internal.jsonl'),'MEMOS_HELPER_ENDPOINT':endpoint,'DSH_TELEMETRY_DISABLED':'1'}
def write(path,data):
    f=root/path;f.parent.mkdir(parents=True,exist_ok=True);f.write_text(data)
def run(args,log):
    with (root/log).open('wb') as fp:p=subprocess.Popen([str(x) for x in args],cwd=root/'workspace',env=env,stdin=subprocess.DEVNULL,stdout=fp,stderr=fp,start_new_session=True)
    procs.append(p);return p
def stop(p):
    if p and p.poll() is None:
        p.terminate()
        try:p.wait(timeout=8)
        except subprocess.TimeoutExpired:p.kill();p.wait(timeout=5)
def wait(fn,timeout=45):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            value=fn()
            if value:return value
        except (OSError,urllib.error.URLError):pass
        time.sleep(.15)
    raise TimeoutError('isolated readiness timeout')
def connect(port):
    with socket.create_connection(('127.0.0.1',port),timeout=.5):return True
def start():
    global host,op
    hostLogs.append(f'host-{len(hostLogs)+1}.log')
    host=run([a.node,a.dsh,'--profile','lab','--patch',root/'overlay.yml','--no-open','--host','127.0.0.1','--port',str(hp)],hostLogs[-1])
    wait(lambda:host.poll() is None and connect(hp) and connect(vp))
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def login():
        with op.open(base+'/?token='+token,timeout=3) as res:return res.status==200
    wait(login,timeout=15)
def request(url,body=None,viewerOnly=False):
    headers={'Accept':'application/json'}
    if body is not None:headers.update({'Content-Type':'application/json','Origin':viewer if viewerOnly else base,'Sec-Fetch-Site':'same-origin'})
    r=urllib.request.Request(url,data=json.dumps(body).encode() if body is not None else None,headers=headers)
    client=urllib.request.build_opener(urllib.request.ProxyHandler({})) if viewerOnly else op
    with client.open(r,timeout=30) as rr:return json.load(rr)
def lines(name):
    f=root/name
    return [json.loads(x) for x in f.read_text().splitlines() if x.strip()] if f.exists() else []
def prompt(label,sid=None):
    data={'preset':'standard','cwd':str(root/'workspace'),'prompt':'回忆我之前记录的望远镜校准事项，有哪些不同的提醒？','timeoutMs':22000}
    if sid:data['sessionId']=sid
    res=request(base+('/memos-audit/prompt' if sid else '/memos-audit/session'),data)
    if not res.get('ok'):raise RuntimeError('isolated native prompt failed')
    return res
def alias(sid):
    payload=json.dumps(['zy-memory-aux-v1',sid,'custom-go','deepseek-v4.1-flash'],separators=(',',':'),ensure_ascii=False)
    return 'memos-helper-'+hashlib.sha256(payload.encode()).hexdigest()[:48]
def assert_wire(sids,since=0):
    external=lines('wire.jsonl')[since:]; internal=lines('internal.jsonl')
    helper=[r for r in external if r.get('sessionHeader','') and r['sessionHeader'].startswith('memos-helper-')]
    check('helper requests actually sent to loopback provider with isolated header',bool(helper) and all(r['status']==200 for r in helper),len(helper))
    check('no MissingSessionID error in patched wire',not any(r['status']==400 for r in external))
    # Internal real session ID remains available for the native budget policy;
    # it is not reused as the vendor's helper header.
    for sid in sids:
        check('main native request retains true transport session',any(r['mode']=='main' and r['sessionHeader']==sid and r['status']==200 for r in external))
        check('separate helper header corresponds to native route, not live conversation',any(r['sessionHeader']==alias(sid) for r in helper))
        check('native helper carries true internal session and auxiliary purpose only',any(r['sessionId']==sid and r['purpose']=='zy-memory-aux' and not r['tools'] for r in internal))
    check('helper IDs are unique per owning session',len({alias(s) for s in sids})==len(sids))
try:
    for n in ('user-home','workspace','memos-home','home/profiles/lab/node_modules/@memtensor','models-cache'):(root/n).mkdir(parents=True,exist_ok=True)
    dest=root/'home/profiles/lab/node_modules/@memtensor/memos-local-plugin'
    subprocess.run(['python3',str(here/'stage-runtime.py'),'--source-package',str(a.plugin),'--output',str(dest)],check=True,stdout=subprocess.DEVNULL)
    dep=root/'home/profiles/lab/node_modules'
    for item in a.dependency_root.iterdir():
        if item.name.startswith('.') or item.name in ('@memtensor','@deepseek-ai') or item.name.startswith('dsh'):continue
        (dep/item.name).symlink_to(item.resolve())
    (dep/'@deepseek-ai').symlink_to(a.dsh.parent.parent.parent)
    shutil.copytree(a.model_cache/'Xenova',root/'models-cache/Xenova')
    write('home/profiles/lab/package.json',json.dumps({'name':'lab','private':True,'dependencies':{'@memtensor/memos-local-plugin':'2.0.16-beta.1'},'dsh':{'profile':{'bundles':['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@memtensor/memos-local-plugin']}}}))
    write('home/profiles/lab/cordis.yml','[]\n')
    write('home/profiles/lab/cordis.patch.yml',f"""- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: custom-go
    model: deepseek-v4.1-flash
- id: memos-local-memory
  name: '@memtensor/memos-local-plugin/dist/adapters/deepseek-harness/index.js'
  config:
    enabled: true
    profileId: synthetic-helper-native
    home: {root}/memos-home
    recallEnabled: true
    captureEnabled: true
    toolsEnabled: true
    hostLlmEnabled: true
    viewerEnabled: true
    viewerPort: {vp}
    recallTimeoutMs: 2500
    contextMaxChars: 6000
    toolResultMaxChars: 1200
    failOnStartupError: true
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      custom-go:
        apiKeyEnv: FIXTURE_MAIN_KEY
        api: openai-completions
        baseURL: {endpoint}
        models:
          - id: deepseek-v4.1-flash
            input: [text]
            contextWindow: 1000000
            maxTokens: 2048
            reasoningEfforts: false
""")
    write('overlay.yml',f"""- insert:
    - id: dsh-go-bridge
      name: {bridge}/lib/index.js
      config:
        appExecHosts: true
    - id: zy-policy
      name: {bridge}/lib/companion/control-policy.js
    - id: synthetic-header-budget
      name: {root}/fixture.mjs
    - id: memos-audit-driver
      name: {fixtures}/driver.mjs
""")
    write('fixture.mjs',"""import {appendFileSync} from 'node:fs';
export function apply(ctx){
 const local=process.env.MEMOS_HELPER_ENDPOINT;
 if(!/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/v1$/.test(local))throw Error('local fixture only');
 ctx.provide('zyResearchBudget',{localGoEndpoint:local});
 ctx.on('llm/stream',(options,next)=>{
  if(options.purpose==='zy-memory-aux') appendFileSync(process.env.MEMOS_HELPER_CALLS,JSON.stringify({sessionId:options.sessionId,purpose:options.purpose,provider:options.provider,model:options.model,tools:options.tools?.length??0})+'\\n');
  return next();
 });
}""")
    write('memos-home/config.yaml',f"""version: 1
viewer:
  bindHost: "127.0.0.1"
embedding:
  provider: local
  model: Xenova/all-MiniLM-L6-v2
  local:
    cacheDir: "{root}/models-cache"
    remoteHost: "http://127.0.0.1:1"
storage:
  ftsTokenizer: trigram
llm:
  provider: ""
  fallbackToHost: false
  timeoutMs: 2500
  maxRetries: 0
algorithm:
  lightweightMemory:
    enabled: true
hub:
  enabled: false
telemetry:
  enabled: false
logging:
  level: info
""")
    mock=run([a.node,fixtures/'hostllm-mock-server.mjs',f'--port={mp}',f'--out={root}/wire.jsonl'],'mock.log')
    wait(lambda:connect(mp));start()
    health=request(viewer+'/api/v1/health',viewerOnly=True)
    check('same pinned native MemOS namespace',health.get('namespace',{}).get('profileId')=='synthetic-helper-native')
    sids=[]
    for i in range(4):
        row=prompt('SEED'+str(i));sids.append(row['sessionId'])
        time.sleep(.55)
    # Real native imported synthetic memories, with indexed content distinct
    # from the active sessions. Identical session copies can collapse in rank.
    now=int(time.time()*1000)
    rows=[{'id':f'tr_fixture_{i}','ownerAgentKind':'deepseek-harness','ownerProfileId':'synthetic-helper-native','episodeId':f'ep_fixture_{i}','sessionId':f'session-fixture-{i}','ts':now-i*1000,'turnId':1,'userText':f'我之前记录的望远镜校准提醒：{label}','agentText':f'已记录望远镜校准事项：{label}','summary':f'望远镜校准提醒：{label}','tags':['fact','calibration'],'priority':1,'value':.8} for i,label in enumerate(['反射镜检查','激光对准','星图更新','计时记录'])]
    imported=request(viewer+'/api/v1/import',{'version':1,'exportedAt':now,'traces':rows,'policies':[],'worldModels':[],'skills':[]},viewerOnly=True)
    check('genuine imported fixture memories',imported.get('imported')==len(rows),imported)
    wait(lambda:request(viewer+'/api/v1/embeddings/rebuild',{'mode':'repair'},viewerOnly=True).get('done') is True,timeout=30)
    def traces():return request(viewer+'/api/v1/traces?limit=50&includeTotal=true',viewerOnly=True)
    wait(lambda:len(traces().get('traces',[]))>=3,timeout=20)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
        results=list(ex.map(lambda pair:prompt(*pair), [('CONCURRENT_A',sids[0]),('CONCURRENT_B',sids[1])]))
    time.sleep(1.2);assert_wire(sids[:2])
    check('recall filter actually traversed helper transport',any(r['promptShape']=='retrieval-filter' and str(r['sessionHeader']).startswith('memos-helper-') for r in lines('wire.jsonl')))
    check('native turn terminal and helper requests do not add assistant turns',all(x.get('ok') and sum((v.get('event') or v).get('type')=='assistant/message' for v in x.get('events',[]))<=2 for x in results))
    stop(host);start();count=len(lines('wire.jsonl'));prompt('RESTART',sids[0]);time.sleep(.8);assert_wire([sids[0]],count)
    check('same helper alias retained after isolated restart',any(r['sessionHeader']==alias(sids[0]) for r in lines('wire.jsonl')[count:]))
finally:
    for proc in reversed(procs):stop(proc)
    a.output.parent.mkdir(parents=True,exist_ok=True);a.output.write_text(json.dumps({'engine':'0.3.0-rc.4','package':'2.0.16-beta.1','syntheticLoopbackOnly':True,'checks':checks},ensure_ascii=False,indent=2)+'\n')
    if a.keep_lab:print('LAB '+str(root))
    else:shutil.rmtree(root)
