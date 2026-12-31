#!/usr/bin/env python3
"""Actual rc.4 + same-version MemOS admin settings, isolated loopback mocks only."""
import argparse, json, os, pathlib, shutil, subprocess, tempfile, time, socket, secrets, urllib.request, urllib.error, http.cookiejar, signal
from pathlib import Path
p=argparse.ArgumentParser()
for flag in ('repo','node','dsh','plugin','dependency-root','model-cache','output','lab-parent'): p.add_argument('--'+flag,type=Path,required=True)
p.add_argument('--keep-lab',action='store_true')
p.add_argument('--prepare-only',action='store_true')
p.add_argument('--browser-script',type=Path)
p.add_argument('--playwright',type=Path)
p.add_argument('--chromium',type=Path)
a=p.parse_args()
repo=a.repo.resolve(); fixtures=repo/'runtime/tests/memos-audit'; bridge=repo/'runtime/bridge/dsh-go-bridge'; admin=repo/'runtime/plugins/zy-host-admin/lib/index.js'
root=Path(tempfile.mkdtemp(prefix='memos-owner-admin-',dir=a.lab_parent)); root.chmod(0o700)
procs=[]; host=None; idx=0; op=None; checks=[]; details={}
def check(label,condition,detail=None):
    checks.append({'name':label,'ok':bool(condition),**({'detail':detail} if detail is not None else {})}); print(('PASS ' if condition else 'FAIL ')+label,flush=True)
    return bool(condition)
def ports(n):
    ss=[socket.socket() for _ in range(n)]
    try:
        for s in ss:s.bind(('127.0.0.1',0))
        return [s.getsockname()[1] for s in ss]
    finally:
        for s in ss:s.close()
hport,vport,mport,aport=ports(4); base=f'http://127.0.0.1:{hport}'; viewer=f'http://127.0.0.1:{vport}'; endpoint=f'http://127.0.0.1:{aport}/v1'; token=secrets.token_hex(32)
env={'HOME':str(root/'user-home'),'PATH':str(a.node.parent)+':/usr/bin:/bin','LANG':'C.UTF-8','DSH_HOME':str(root/'home'),'DSH_FIXED_LAUNCH_TOKEN':token,'FIXTURE_MAIN_KEY':'synthetic-main-fixture','LLM_API_KEY':'synthetic-aux-fixture','HF_HUB_OFFLINE':'1','ZY_LIFE_MEMOS_URL':viewer,'MUSE_DISPATCH_TEST':'1'}
def write(rel, data):
    path=root/rel;path.parent.mkdir(parents=True,exist_ok=True); path.write_text(data)
def launch(args,log):
    with open(root/log,'wb') as fp:
        proc=subprocess.Popen([str(x) for x in args],cwd=root/'workspace',env=env,stdin=subprocess.DEVNULL,stdout=fp,stderr=fp,start_new_session=True)
    procs.append(proc);return proc
def stop(proc):
    if proc and proc.poll() is None:
        proc.terminate()
        try:proc.wait(timeout=7)
        except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=3)
def wait(fn,timeout=45):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            value=fn()
            if value:return value
        except (OSError,urllib.error.URLError):pass
        time.sleep(.1)
    raise RuntimeError('isolated readiness timeout')
def connect(port):
    with socket.create_connection(('127.0.0.1',port),timeout=.5):return True
def request(url,body=None,method=None,auth=True):
    headers={'Accept':'application/json'}
    if body is not None:headers.update({'Content-Type':'application/json','Origin':base,'Sec-Fetch-Site':'same-origin'})
    req=urllib.request.Request(url,data=None if body is None else json.dumps(body).encode(),method=method,headers=headers)
    client=op if auth and op else urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with client.open(req,timeout=12) as res:return res.status,json.load(res)
    except urllib.error.HTTPError as e:
        try:return e.code,json.load(e)
        except:return e.code,{}
def start():
    global host,idx,op
    idx+=1; host=launch([a.node,a.dsh,'--profile','lab','--patch',root/'overlay.yml','--no-open','--host','127.0.0.1','--port',str(hport)],f'host-{idx}.log')
    try:wait(lambda:host.poll() is None and connect(hport) and connect(vport))
    except Exception:
        # avoid showing launch tokens or raw configs
        raise RuntimeError('isolated host or viewer did not start')
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def login_ready():
        try:
            with op.open(base+'/?token='+token,timeout=3) as response:return response.status==200
        except urllib.error.HTTPError as e:
            if e.code in (401,403): return False
            raise
    wait(login_ready,timeout=20)
def lines(name):
    path=root/name
    return [json.loads(x) for x in path.read_text().splitlines() if x.strip()] if path.exists() else []
def native(body=None):
    return request(viewer+'/api/v1/config',body,method='PATCH' if body else None)
def learning():
    s,d=request(base+'/zy-admin/api/memory')
    return s,d.get('data',{}).get('learning',{})
def action(state,mode,model=None,quota=False,**extras):
    body={'action':'memory.learning.update','requestId':'mem-learn-'+secrets.token_hex(8),'expectedVersion':state['version'],'mode':mode,'confirm':True,'quotaConfirmed':quota}
    if model:body['model']=model
    body.update(extras)
    return request(base+'/zy-admin/api/actions',body)
try:
    for name in ('user-home','workspace','memos-home','home/profiles/lab/node_modules/@memtensor','models-cache'):(root/name).mkdir(parents=True)
    destination=root/'home/profiles/lab/node_modules/@memtensor/memos-local-plugin'
    subprocess.run(['python3',str(fixtures/'skill-closure/stage-runtime.py'),'--source-package',str(a.plugin),'--output',str(destination)],check=True,stdout=subprocess.DEVNULL)
    version=json.loads((destination/'package.json').read_text())['version'];assert version=='2.0.16-beta.1'
    deps=root/'home/profiles/lab/node_modules'
    for item in a.dependency_root.iterdir():
        if item.name.startswith('.') or item.name in ('@memtensor','@deepseek-ai') or item.name.startswith('dsh'):continue
        (deps/item.name).symlink_to(item.resolve())
    (deps/'@deepseek-ai').symlink_to(a.dsh.parent.parent.parent)
    shutil.copytree(a.model_cache/'Xenova',root/'models-cache/Xenova')
    # Crucial: installed bundle is present in actual profile dependencies, as
    # native plugin-manager determines installed/source from this manifest.
    write('home/profiles/lab/package.json',json.dumps({'name':'lab','private':True,'dependencies':{'@memtensor/memos-local-plugin':version},'dsh':{'profile':{'bundles':['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@memtensor/memos-local-plugin']}}}))
    write('home/profiles/lab/cordis.yml','[]\n')
    write('home/profiles/lab/cordis.patch.yml',f"""- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: plain-test
    model: deepseek-v4.1-flash-plain
- id: permission
  name: '@deepseek-ai/dsh-permission-presets'
  config:
    presets:
      workspace-write:
        sandbox: workspace-write
        approval: ask
    defaultPreset: workspace-write
- id: memos-local-memory
  name: '@memtensor/memos-local-plugin/dist/adapters/deepseek-harness/index.js'
  config:
    enabled: true
    profileId: astra-memory-owner-audit
    home: {root}/memos-home
    recallEnabled: true
    captureEnabled: true
    toolsEnabled: true
    hostLlmEnabled: false
    viewerEnabled: true
    viewerPort: {vport}
    recallTimeoutMs: 1500
    contextMaxChars: 6000
    toolResultMaxChars: 1200
    failOnStartupError: true
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      plain-test:
        apiKeyEnv: FIXTURE_MAIN_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:{mport}/v1
        models:
          - id: deepseek-v4.1-flash-plain
            input: [text]
            contextWindow: 32768
            maxTokens: 2048
            reasoningEfforts: false
""")
    write('overlay.yml',f"""- insert:
    - id: dsh-go-bridge
      name: {bridge}/lib/index.js
      config:
        appExecHosts: true
    - id: zy-host-admin
      name: {admin}
      config:
        memosUrl: {viewer}
    - id: memos-audit-driver
      name: {fixtures}/driver.mjs
""")
    write('memos-home/config.yaml',f"""version: 1
viewer:
  bindHost: "127.0.0.1"
embedding:
  provider: local
  model: Xenova/all-MiniLM-L6-v2
  local:
    remoteHost: "http://127.0.0.1:1"
    cacheDir: "{root}/models-cache"
storage:
  ftsTokenizer: trigram
llm:
  provider: openai_compatible
  endpoint: "{endpoint}"
  model: "synthetic-independent"
  apiKey: "__memos_secret__"
  fallbackToHost: false
  temperature: 0
  timeoutMs: 3000
  maxRetries: 0
  maxTokens: 2048
algorithm:
  lightweightMemory:
    enabled: true
  capture:
    granularity: per_step
  reward:
    feedbackWindowSec: 2
    minContentCharsForCompletion: 0
hub:
  enabled: false
telemetry:
  enabled: false
logging:
  level: error
""")
    # Load the actual native companion preset from the exact copied source.
    # Keep legacy secondary companion memory disabled; MemOS remains one store.
    overlay=root/'overlay.yml'
    text=overlay.read_text().replace('        appExecHosts: true','        appExecHosts: true\n        legacyCompanionMemory: false')
    shared=(bridge/'cordis.patch.yml').read_text().split('    # --- shared rows ---\n')[1]
    shared=shared.replace('name: dsh-go-bridge/companion/full-context',f'name: {bridge}/lib/companion/full-context.js').replace('name: dsh-go-bridge/companion/live-persona',f'name: {bridge}/lib/companion/live-persona.js')
    overlay.write_text(text+shared)
    main=launch([a.node,fixtures/'hostllm-mock-server.mjs',f'--port={mport}',f'--out={root}/main.jsonl','--watch-tokens=青蓝色,赤红色'],'mock-main.log')
    aux=launch([a.node,fixtures/'fullmode-mock-llm.mjs',f'--port={aport}',f'--out={root}/aux.jsonl','--expected-key=synthetic-aux-fixture'],'mock-aux.log')
    wait(lambda:connect(mport) and connect(aport));start()
    health=request(viewer+'/api/v1/health')[1]
    check('actual MemOS namespace is isolated profile',health.get('namespace',{}).get('profileId')=='astra-memory-owner-audit')
    import sqlite3
    def traces_for(session):
        uri=(root/'memos-home/data/memos.db').as_uri()+'?mode=ro'
        with sqlite3.connect(uri,uri=True) as db:
            result=db.execute('select owner_profile_id, user_text from traces where session_id=?',(session,)).fetchall()
            return result
    def ask(preset,prompt):
        before=len(lines('main.jsonl'))
        status,data=request(base+'/memos-audit/session',{'preset':preset,'cwd':str(root/'workspace'),'prompt':prompt,'timeoutMs':8500})
        assert status==200 and data.get('ok'), (status,data.get('error',{}))
        session=data['sessionId']
        trace=wait(lambda:traces_for(session),timeout=8)
        requests=lines('main.jsonl')[before:]
        mains=[{k:q[k] for k in ('mode','model','hasMemosContext','watchedTokens','toolsCount')} for q in requests if q.get('mode')=='main']
        assert mains
        return {'preset':preset,'nativeCaptureCount':len(trace),'namespaceCorrect':all(t[0]=='astra-memory-owner-audit' for t in trace),'main':mains}
    old=ask('standard','请记住一个合成测试偏好：我的纸鸢工艺配色选青蓝色。')
    details['oldPreference']=old
    check('native Work captures synthetic preference',old['nativeCaptureCount']>0 and old['namespaceCorrect'])
    chat=ask('dsh-go-companion','我以前说过的纸鸢工艺配色是什么颜色？')
    details['chatRecall']=chat
    check('native Chat automatically retrieves Work preference from shared MemOS',any(m['hasMemosContext'] and '青蓝色' in m['watchedTokens'] for m in chat['main']),chat)
    corrected=ask('dsh-go-companion','我来更正之前记录的纸鸢工艺配色：青蓝色不用了，现在我明确选择赤红色。')
    details['chatCorrection']=corrected
    check('native Chat captures owner correction in same namespace',corrected['nativeCaptureCount']>0 and corrected['namespaceCorrect'])
    work=ask('standard','我之前最新确定的纸鸢工艺配色是什么颜色？')
    details['workRecallAfterCorrection']=work
    check('native Work request contains new Chat correction from same MemOS',any(m['hasMemosContext'] and '赤红色' in m['watchedTokens'] for m in work['main']),work)
    # No semantic claim: marker-driven mock can only prove availability of
    # correction, not whether any real LLM chooses the right fact.
    check('independent provider isolated',all(q.get('model')=='synthetic-independent' and q.get('authOk') for q in lines('aux.jsonl')))

finally:
    for q in reversed(procs):stop(q)
    a.output.parent.mkdir(parents=True,exist_ok=True)
    a.output.write_text(json.dumps({'engine':'0.3.0-rc.4','package':'2.0.16-beta.1','syntheticLoopbackOnly':True,'providerPrepareOnly':a.prepare_only,'nonLoopbackConfigOnly':a.prepare_only,'production':False,'checks':checks,'details':details},ensure_ascii=False,indent=2)+'\n')
    if a.keep_lab: print('LAB '+str(root),flush=True)
    else:shutil.rmtree(root,ignore_errors=True)

if not all(x['ok'] for x in checks): raise SystemExit(1)
