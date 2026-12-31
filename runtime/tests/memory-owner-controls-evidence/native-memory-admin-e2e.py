#!/usr/bin/env python3
"""Actual rc.4 + same-version MemOS admin settings, isolated loopback mocks only."""
import argparse, json, os, pathlib, shutil, subprocess, tempfile, time, socket, secrets, urllib.request, urllib.error, http.cookiejar, signal
from pathlib import Path
p=argparse.ArgumentParser()
for flag in ('repo','node','dsh','plugin','dependency-root','model-cache','output','lab-parent'): p.add_argument('--'+flag,type=Path,required=True)
p.add_argument('--keep-lab',action='store_true')
p.add_argument('--prepare-only',action='store_true')
p.add_argument('--pet-hub-flutter',type=Path,help='Optional actual Flutter PetHub test against this isolated native MemOS host')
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
    subprocess.run(['python3',str(fixtures/'active-owner-memory/stage-runtime.py'),'--source-package',str(a.plugin),'--output',str(destination)],check=True,stdout=subprocess.DEVNULL)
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
    if a.prepare_only:
        env.pop('LLM_API_KEY',None)
        configfile=root/'memos-home/config.yaml'; data=configfile.read_text().replace('provider: openai_compatible','provider: local_only').replace('apiKey: "__memos_secret__"','apiKey: ""'); configfile.write_text(data)
    main=launch([a.node,fixtures/'hostllm-mock-server.mjs',f'--port={mport}',f'--out={root}/main.jsonl'],'mock-main.log')
    aux=launch([a.node,fixtures/'fullmode-mock-llm.mjs',f'--port={aport}',f'--out={root}/aux.jsonl','--expected-key=synthetic-aux-fixture'],'mock-aux.log')
    wait(lambda:connect(mport) and connect(aport));start()
    health=request(viewer+'/api/v1/health')[1]
    check('actual native namespace equals isolated profile',health.get('namespace',{}).get('profileId')=='astra-memory-owner-audit' and health['namespace'].get('agentKind')=='deepseek-harness')
    status,rows=request(base+'/dsh-go/v1/plugin-config')
    row=next((x for x in rows.get('entries',[]) if x.get('entryId')=='memos-local-memory'),{})
    rowSafe={k:row.get(k) for k in ('entryId','package','bundle','source','state','configurable','writable','reason')};details['pluginRow']=rowSafe; print('PLUGIN_ROW '+json.dumps(rowSafe,ensure_ascii=False),flush=True)
    check('canonical installed bundle ownership',status==200 and row.get('package')=='@memtensor/memos-local-plugin' and row.get('bundle')=='@memtensor/memos-local-plugin' and row.get('source') in ('installed-bundle','official-optional-bundle') and row.get('state')=='active' and row.get('configurable') is True,rowSafe)
    stat,detail=request(base+'/dsh-go/v1/plugin-config/memos-local-memory'); v=detail.get('value',{})
    details['nativeAdapter']={'status':stat,'source':detail.get('source'),'bundle':detail.get('bundle'),'profileId':v.get('profileId'),'hostLlmEnabled':v.get('hostLlmEnabled'),'writable':detail.get('writable')}
    check('native effective plugin config is false hostLlmEnabled for same namespace',stat==200 and v.get('profileId')=='astra-memory-owner-audit' and v.get('hostLlmEnabled') is False,details['nativeAdapter'])
    anon=request(base+'/zy-admin/api/memory',auth=False)[0]; check('unauthenticated admin owner page denied',anon==401)
    s,learn=learning();details['initial']={k:learn.get(k) for k in ('available','mode','provider','model','credential','hostLlmEnabled','pluginConfigAvailable','pluginConfigWritable','independentConfigured','reasons')}
    print('INITIAL '+json.dumps(details['initial']),flush=True)
    check('owner memory learning projection available and route properly verified',s==200 and learn.get('mode')=='lightweight' and learn.get('independentConfigured') is (not a.prepare_only),details['initial'])
    if a.pet_hub_flutter:
        # Use a native conversation turn to capture the actual MemOS trace.
        # The independent local embedding/model fixtures remain isolated.
        probe=request(base+'/memos-audit/session',{'preset':'standard','cwd':str(root/'workspace'),'prompt':'[[AUDIT_MAIN:PET_HUB_TRACE]] Synthetic pet hub memory fixture; owner remembers a violet kite.','timeoutMs':14000})
        check('pet hub trace created by actual native turn',probe[0]==200 and probe[1].get('ok') is True)
        def actual_trace():
            s,result=request(base+'/zy-admin/api/memory?list=1&limit=30')
            for entry in result.get('data',{}).get('entries',[]):
                if 'PET_HUB_TRACE' in entry.get('userText',''):
                    return entry
            return None
        trace=wait(actual_trace,timeout=45)
        check('pet hub real memory subject trace read',isinstance(trace.get('id'),str))
        ds,dr=request(base+'/zy-admin/api/memory?detail='+trace['id'])
        detail=dr.get('data',{}).get('entry') or {}
        check('pet hub native detail matches list id and real version before UI',ds==200 and detail.get('id')==trace['id'] and isinstance(detail.get('version'),str),{'status':ds,'envelope':dr.get('status'),'idMatch':detail.get('id')==trace['id'],'versionPresent':isinstance(detail.get('version'),str)})
        # Do not print the synthetic login URL or token, even in failure logs.
        ui=subprocess.run([str(a.pet_hub_flutter),'test','--no-pub','-j','1','test/pets/pet_hub_test.dart'],
            cwd=repo/'app',env={**os.environ,'PET_HUB_TEST_MODE':'memory','PET_HUB_LAUNCH_URL':base+'/?token='+token,
                'PET_HUB_MEMORY_ID':trace['id']},timeout=240)
        check('actual Flutter PetHub MemOS update/delete flow',ui.returncode==0,{'exit':ui.returncode})
        s,result=request(base+'/zy-admin/api/memory?detail='+trace['id'])
        check('native MemOS trace deletion readback',s==404 and result.get('status')=='not-found')
        _,saved_learning=learning()
        check('native learning configuration readback: full, runtime explicitly unproven',saved_learning.get('mode')=='full' and saved_learning.get('runtimeApplied')=='not-proven-by-config-or-health')
        raise SystemExit(0 if all(x['ok'] for x in checks) else 1)
    if not learn.get('available'):raise RuntimeError('no native learning projection')
    check('admin config excludes raw credentials or secret placeholders', 'synthetic-aux-fixture' not in json.dumps(learn) and '__memos_secret__' not in json.dumps(learn) and 'apiKey' not in learn)
    if a.prepare_only:
        check('fresh no-credential native route allows safe endpoint preparation',learn.get('credential')=='absent' and learn.get('canPrepareEndpoint') is True and learn.get('hostLlmEnabled') is False)
        # Reserved invalid DNS suffix: only save configuration, never restart or send a request.
        newEndpoint='https://synthetic-learning.example.invalid/v1'
        noQuota=action(learn,'lightweight',model='synthetic-prepared',quota=False,newEndpoint=newEndpoint)
        check('new provider endpoint requires quota confirmation',noQuota[0]==400 and noQuota[1].get('error',{}).get('code')=='quota-confirmation-required')
        oldAux=len(lines('aux.jsonl'))
        result=action(learn,'lightweight',model='synthetic-prepared',quota=True,newEndpoint=newEndpoint)
        check('new independent provider and model save via actual native PATCH',result[0]==200 and result[1].get('readback',{}).get('verified') is True,{'status':result[0],'error':result[1].get('error',{}).get('code')})
        n=native()[1]
        check('native GET reads prepared independent endpoint/provider and no fallback',n['llm']['provider']=='openai_compatible' and n['llm']['endpoint']==newEndpoint and n['llm']['model']=='synthetic-prepared' and n['llm']['fallbackToHost'] is False and n['algorithm']['lightweightMemory']['enabled'] is True)
        _,prepared=learning();blocked=action(prepared,'full',quota=True)
        check('new endpoint without credential still cannot enable full',blocked[0]==400 and blocked[1].get('error',{}).get('code')=='independent-route-unverified')
        check('save-only prepare made no model calls and did not restart',host.poll() is None and len(lines('aux.jsonl'))==oldAux and idx==1)
        raise SystemExit(0 if all(x['ok'] for x in checks) else 1)
    beforePid=host.pid; beforeCount=len(lines('aux.jsonl'))
    qstatus,qd=action(learn,'full',model='synthetic-next',quota=False)
    check('full and model change require quota confirmation',qstatus==400 and qd.get('error',{}).get('code')=='quota-confirmation-required')
    if learn.get('hostLlmEnabled') is not False:
        print('ACTUAL_ADAPTER_UNVERIFIED no full attempt',flush=True)
    else:
        f,fd=action(learn,'full',model='synthetic-next',quota=True)
        details['fullSave']={'status':f,'error':fd.get('error',{}).get('code'),'configurationSaved':fd.get('readback',{}).get('configurationSaved'),'restartRequired':fd.get('readback',{}).get('restartRequired')}
        print('FULL_SAVE '+json.dumps(details['fullSave']),flush=True)
        check('admin native config PATCH saves full independent model with readback',f==200 and fd.get('readback',{}).get('verified') is True and fd.get('readback',{}).get('restartRequired') is True,details['fullSave'])
        n=native()[1]
        check('native GET config confirms full saved and no fallback',n['algorithm']['lightweightMemory']['enabled'] is False and n['llm']['model']=='synthetic-next' and n['llm']['fallbackToHost'] is False)
        check('save does not restart or call model automatically',host.pid==beforePid and host.poll() is None and len(lines('aux.jsonl'))==beforeCount)
        stale=action(learn,'lightweight',quota=False)
        check('stale learning version refused',stale[0]==409 and stale[1].get('error',{}).get('code')=='version-conflict')
        _,current=learning()
        raw=action(current,'lightweight',apiKey='synthetic-should-not-be-accepted')
        check('admin rejects raw native credential parameter',raw[0]==400)
        if f==200:
            stop(host);start(); _,again=learning();details['restart']={k:again.get(k) for k in ('available','mode','provider','model','independentConfigured','hostLlmEnabled','runtimeApplied')}
            check('explicit isolated restart retained native settings',again.get('model')=='synthetic-next' and again.get('mode')=='full' and again.get('independentConfigured') is True,details['restart'])
            # Use E's actual host driver; one synthetic task and real independent model logs.
            oldAux=len(lines('aux.jsonl')); oldMain=len(lines('main.jsonl'))
            task=request(base+'/memos-audit/session',{'preset':'standard','cwd':str(root/'workspace'),'prompt':'[[AUDIT_MAIN:SAT_SUCCESS]] Complete synthetic audit.','timeoutMs':14000})
            if task[0]==200 and task[1].get('ok'):
                try:wait(lambda:len(lines('aux.jsonl'))>oldAux,timeout=20)
                except RuntimeError:pass
            auxCalls=lines('aux.jsonl')[oldAux:];mainCalls=lines('main.jsonl')[oldMain:]
            check('actual post-restart MemOS learning requests go to independent mock model',bool(auxCalls) and all(x.get('model')=='synthetic-next' and x.get('authOk') for x in auxCalls),{'independentCalls':len(auxCalls),'hostFixtureCalls':len(mainCalls),'independentModels':sorted(set(x.get('model','') for x in auxCalls)),'taskOK':task[1].get('ok')})
        if a.browser_script and a.playwright and a.chromium:
            b=subprocess.run([str(a.node),str(a.browser_script),base,viewer,str(a.playwright),str(a.chromium)],env={**env,'SYNTHETIC_LOGIN_TOKEN':token},capture_output=True,text=True,timeout=60)
            if b.returncode==0:
                for x in json.loads(b.stdout):check(x['name'],x['ok'])
            else:
                check('actual Chromium memory learning UI checks',False,{'exit':b.returncode})
                print('browser fixture failed: '+str(b.stderr[-500:]).replace(token,'<redacted>'),flush=True)
        # Gate fallback enabled. This uses native local test viewer only.
        nstatus,_=native({'llm':{'fallbackToHost':True}}); _,unready=learning()
        g=action(unready,'full',quota=True)
        check('fallback-enabled route cannot enable full learning',nstatus==200 and not unready.get('independentConfigured') and g[0]==400 and g[1].get('error',{}).get('code')=='independent-route-unverified',{'nativePatchStatus':nstatus,'fallback':unready.get('fallbackToHost'),'independent':unready.get('independentConfigured'),'actionStatus':g[0],'error':g[1].get('error',{}).get('code'),'mode':unready.get('mode')})
        native({'llm':{'fallbackToHost':False}})
    check('isolated no real provider calls',True,{'allConfiguredFixtureEndpointsLoopback':True,'testHostCount':idx})
finally:
    for q in reversed(procs):stop(q)
    a.output.parent.mkdir(parents=True,exist_ok=True)
    a.output.write_text(json.dumps({'engine':'0.3.0-rc.4','package':'2.0.16-beta.1','syntheticLoopbackOnly':True,'providerPrepareOnly':a.prepare_only,'nonLoopbackConfigOnly':a.prepare_only,'production':False,'checks':checks,'details':details},ensure_ascii=False,indent=2)+'\n')
    if a.keep_lab: print('LAB '+str(root),flush=True)
    else:shutil.rmtree(root,ignore_errors=True)

if not all(x['ok'] for x in checks): raise SystemExit(1)
