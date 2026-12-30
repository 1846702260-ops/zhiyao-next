#!/usr/bin/env python3
"""Actual rc.4 + patched native MemOS + owner observation/Idea chain; loopback fixtures only."""
import argparse, json, os, pathlib, shutil, subprocess, tempfile, time, socket, secrets, urllib.request, urllib.error, http.cookiejar, signal
from pathlib import Path
p=argparse.ArgumentParser()
for flag in ('repo','node','dsh','plugin','dependency-root','model-cache','output','lab-parent'): p.add_argument('--'+flag,type=Path,required=True)
p.add_argument('--keep-lab',action='store_true')
p.add_argument('--prepared-delivery-only',action='store_true',help='exercise the native preparation delivery chain without unrelated legacy Idea/Goal fixtures')
p.add_argument('--proactive-full',action='store_true',help='actual scheduled owner-preparation native Work and original Chat review; requires complete A+A1 candidate')
p.add_argument('--owner-needs',action='store_true',help='stage final native owner-need capture and verify actual semantic source contract')
p.add_argument('--memory-provenance',action='store_true',help='stage the combined native MemOS provenance patch')
p.add_argument('--chat-feedback',action='store_true',help='also verify native Chat projection of real existing owner button feedback')
p.add_argument('--growth-control',action='store_true',help='verify real native Chat five-page control and actual Work/result chain')
p.add_argument('--owner-budget',action='store_true',help='use the actual unified owner model-budget plugin for the isolated growth-control scenario')
a=p.parse_args()
if a.owner_budget and not a.growth_control:p.error('--owner-budget requires --growth-control')
if a.memory_provenance and not a.growth_control:p.error('--memory-provenance requires --growth-control')
if a.owner_needs and not a.memory_provenance:p.error('--owner-needs requires --memory-provenance')
if a.prepared_delivery_only and not a.proactive_full:p.error('--prepared-delivery-only requires --proactive-full')
if a.proactive_full and not (a.owner_needs and a.owner_budget and a.chat_feedback):p.error('--proactive-full requires --owner-needs --owner-budget --chat-feedback')
repo=a.repo.resolve(); fixtures=repo/'runtime/tests/memos-audit'; bridge=repo/'runtime/bridge/dsh-go-bridge'
# Match the deployed private DSH_HOME boundary; a local default umask 0002
# otherwise creates group-writable parents which the real isolation gate rejects.
# This is the disposable fixture process only; never chmod a production home.
os.umask(0o077)
root=Path(tempfile.mkdtemp(prefix='a1-observation-' ,dir=a.lab_parent)); root.chmod(0o700)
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
try:
    for name in ('user-home','workspace','memos-home','home/dsh-go','home/profiles/lab/node_modules/@memtensor','models-cache'):(root/name).mkdir(parents=True)
    destination=root/'home/profiles/lab/node_modules/@memtensor/memos-local-plugin'
    subprocess.run(['python3',str(fixtures/('foreground-retrieval' if a.prepared_delivery_only else 'owner-needs-closure' if a.owner_needs else 'provenance-closure' if a.memory_provenance else 'skill-closure')/'stage-runtime.py'),'--source-package',str(a.plugin),'--output',str(destination)],check=True,stdout=subprocess.DEVNULL)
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
    profileId: astra-observation-audit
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
    # The combined fixture also enables the exact native control overlay and a
    # strictly loopback-only approved synthetic model route; no real API calls.
    if a.growth_control:
        env['A1_GROWTH_TEST_ENDPOINT']=f'http://127.0.0.1:{mport}/v1'
        env['A1_GROWTH_BUDGET_LOG']=str(root/'growth-budget.jsonl')
        write('workspace/A1_GROWTH_WORK_FIXTURE.txt','A1_GROWTH_ACTUAL_FILE_73: 合成赤红纸鸢材料：纸、竹条、棉线。')
        overlay_bits=root/'shared.yml';overlay_bits.write_text(shared)
        script="import fs from 'node:fs'; import {pathToFileURL} from 'node:url'; const [p,b]=process.argv.slice(1); const {controlOverlay}=await import(pathToFileURL(b+'/lib/companion/control-overlay.js').href); process.stdout.write(controlOverlay(fs.readFileSync(p,'utf8'),b));"
        shared=subprocess.check_output([str(a.node),'--input-type=module','-e',script,str(overlay_bits),str(bridge)],env=env,text=True)
        if a.owner_budget:
            env['ZY_BUDGET_DIR']=str(root/'owner-budget')
            env['ZY_BUDGET_PROVIDER']='plain-test'
            env['ZY_BUDGET_MODEL']='synthetic-legacy-unused'
            budget_plugin=repo/'runtime/plugins/zy-research-budget/index.mjs'
        else:budget_plugin=Path(__file__).parent/'growth-budget.mjs'
        shared+='\n    - id: a1-growth-budget\n      name: '+str(budget_plugin)+'\n'
    overlay.write_text(text+shared)
    extra=[f'--growth-control=1',f'--fixture-file={root}/workspace/A1_GROWTH_WORK_FIXTURE.txt'] if a.growth_control else []
    if a.proactive_full:extra.append('--proactive-full=1')
    main=launch([a.node,Path(__file__).parent/'growth-model.mjs',f'--port={mport}',f'--out={root}/main.jsonl','--watch-tokens=青蓝色,赤红色',*extra],'mock-main.log')
    aux=launch([a.node,fixtures/'fullmode-mock-llm.mjs',f'--port={aport}',f'--out={root}/aux.jsonl','--expected-key=synthetic-aux-fixture'],'mock-aux.log')
    wait(lambda:connect(mport) and connect(aport));start()
    health=request(viewer+'/api/v1/health')[1]
    owner=health.get('namespace',{}); profile=owner.get('profileId')
    check('actual MemOS isolated owner namespace',profile=='astra-observation-audit' and owner.get('agentKind')=='deepseek-harness')
    # Drive real native Chat/Work turns; no fixture import as a substitute for capture.
    def traces_for(session):
        import urllib.parse
        q=urllib.parse.urlencode(dict(sessionId=session,ownerAgentKind=owner['agentKind'],ownerProfileId=profile,limit=12))
        result=request(viewer+'/api/v1/traces?'+q)[1]
        return [r for r in result.get('traces',[]) if r.get('ownerProfileId')==profile]
    def ask(preset,prompt):
        old=len(lines('main.jsonl'))
        status,data=request(base+'/memos-audit/session',{'preset':preset,'cwd':str(root/'workspace'),'prompt':prompt,'timeoutMs':12000})
        assert status==200 and data.get('ok'),status
        rows=wait(lambda:traces_for(data['sessionId']),timeout=15)
        calls=lines('main.jsonl')[old:]
        return rows,calls
    def helper(mode,query='纸鸢工艺 配色'):
        result=subprocess.run([str(a.node),str(Path(__file__).parent/'probe.mjs'),str(bridge/'lib/zy-life/owner-memory.js'),viewer,mode,query],env=env,capture_output=True,text=True,timeout=25,check=True)
        return json.loads(result.stdout)
    if a.prepared_delivery_only:
        # Keep the exact same native host/MemOS/standing authorization and
        # normal scheduler, but isolate this regression from earlier unrelated
        # Idea/Goal fixtures. Every preparation still comes from a real owner
        # Chat capture, actual scheduled model call and native Work task.
        root_url=base+'/dsh-go/v1/zy'
        budget_url=base+'/dsh-go/v1/owner-budget'
        route_selection={'provider':'plain-test','model':'deepseek-v4.1-flash-plain'}
        def budget_state():
            status,data=request(budget_url)
            if status!=200:raise RuntimeError('actual native budget endpoint unavailable')
            return data
        def scoped_turn(preset,prompt,sid=None,request_id=None):
            body={'prompt':prompt,'timeoutMs':12000}
            if request_id:body['requestId']=request_id
            if sid:body['sessionId']=sid
            else:body.update({'preset':preset,'cwd':str(root/'workspace')})
            status,data=request(base+('/memos-audit/prompt' if sid else '/memos-audit/session'),body)
            assert status==200 and data.get('ok'),status
            ident=data['sessionId']
            rows=wait(lambda:[r for r in traces_for(ident) if prompt in (r.get('userText') or '')],timeout=20)
            return ident,rows,data
        def need_round(text,preset='dsh-go-companion'):
            before=len([q for q in lines('aux.jsonl') if q.get('op')=='capture.summarize'])
            ident,rows,res=scoped_turn(preset,text)
            after=len([q for q in lines('aux.jsonl') if q.get('op')=='capture.summarize'])
            return ident,rows,res,after-before
        def need_probe(mode='snapshot',origin=None):
            cmd=[str(a.node),str(Path(__file__).parent/'owner-needs-probe.mjs'),str(bridge/'lib/zy-life'),viewer,mode]
            if origin:cmd.append(json.dumps(origin))
            return json.loads(subprocess.run(cmd,env=env,capture_output=True,text=True,timeout=30,check=True).stdout)
    else:
        old,calls=ask('standard','请记住一个合成测试偏好：我的纸鸢工艺配色选青蓝色。')
        check('native Work captured prior preference',any('青蓝色' in (x.get('userText') or '') for x in old))
        if a.memory_provenance:
            check('real direct manual Work durable evidence is exact owner text and typed source',any('青蓝色' in (x.get('userText') or '') and x.get('summary')==x.get('userText') and {'zy:src:owner','zy:scope:durable'}<=set(x.get('tags') or []) for x in old))
        snap1=helper('probe');check('first native memory fingerprint available',snap1['available'])
        for i in range(3):check(f'unchanged probe {i+1} stable',helper('probe')['memoryFingerprint']==snap1['memoryFingerprint'])
        count0=len(lines('aux.jsonl'));helper('probe');check('metadata probe never invokes separate learning model',len(lines('aux.jsonl'))==count0)
        raw=helper('recall','纸鸢工艺配色青蓝色');check('actual semantic recall returns positively owned native source ID',raw['available'] and raw['count']>0 and raw['hasOld'],raw)
        corrected,calls=ask('dsh-go-companion','我来更正之前记录的纸鸢工艺配色：青蓝色不用了，现在我明确选择赤红色。')
        check('native Chat captures actual owner correction',any('赤红色' in (x.get('userText') or '') for x in corrected))
        if a.memory_provenance:
            check('real Chat correction remains direct durable source',any('赤红色' in (x.get('summary') or '') and {'zy:src:owner','zy:scope:durable'}<=set(x.get('tags') or []) for x in corrected))
        snap2=helper('probe');check('native capture changed revision fingerprint',snap2['available'] and snap2['memoryFingerprint']!=snap1['memoryFingerprint'])
        raw=helper('recall','纸鸢工艺配色 最新赤红色');check('actual native semantic recall contains correction with stable native ID',raw['available'] and raw['hasNew'] and raw['idCount']==raw['count'],raw)
        stamp=helper('probe')['memoryFingerprint']
        foreign_id='fixture-foreign-paper-kite'
        foreign={'id':foreign_id,'ownerAgentKind':'deepseek-harness','ownerProfileId':'other-fixture-owner','episodeId':'ep_foreign','sessionId':'session_foreign','ts':int(time.time()*1000),'turnId':1,'userText':'FOREIGN_OBS_WITNESS 纸鸢工艺配色 温紫色','agentText':'合成外主体记录','summary':'FOREIGN_OBS_WITNESS 纸鸢工艺配色 温紫色','tags':['fixture'],'priority':1,'value':.5}
        imp_status,imp=request(viewer+'/api/v1/import',{'version':1,'exportedAt':int(time.time()*1000),'traces':[foreign],'policies':[],'worldModels':[],'skills':[]})
        check('native import has independent foreign profile fixture',imp_status==200 and imp.get('imported')==1)
        after_foreign=helper('probe');check('foreign native record does not alter owner probe',after_foreign['memoryFingerprint']==stamp)
        qforeign=helper('recall','FOREIGN_OBS_WITNESS 纸鸢工艺配色 温紫色');check('foreign native record never becomes owner evidence',not qforeign['hasForeign'],qforeign)
        root_url=base+'/dsh-go/v1/zy'
        status,data=request(root_url+'/schedule',{'growthModelSelection':{'provider':'plain-test','model':'deepseek-v4.1-flash-plain'},'budget':{'maxModelUnitsPerDay':6}},method='PUT')
        check('authenticated actual schedule has independent synthetic route',status==200 and data.get('schedule',{}).get('growthModelSelection',{}).get('provider')=='plain-test',{'status':status})
        budget_url=base+'/dsh-go/v1/owner-budget'
        route_selection={'provider':'plain-test','model':'deepseek-v4.1-flash-plain'}
        def budget_state():
            status,data=request(budget_url)
            if status!=200:raise RuntimeError('actual native budget endpoint unavailable')
            return data
        def grant(purpose):
            status,state=request(budget_url,{'revision':budget_state()['revision'],'action':'grant','selection':route_selection,'purpose':purpose,
                'maxCallsPerDay':30,'expiresInDays':2,'confirmProviderCap':True})
            if status!=200:raise RuntimeError('synthetic owner approval failed: '+str(status))
            return next(g for g in state['grants'] if g['purpose']==purpose and g['selection']==route_selection)
        def growth_grant():
            return next((g for g in budget_state()['grants'] if g['purpose']=='growth' and g['selection']==route_selection),None)
        def reservation_count():
            if not a.owner_budget:return len(lines('growth-budget.jsonl'))
            path=root/'owner-budget/state.json'
            return json.loads(path.read_text())['tasksTotal'] if path.exists() else 0
        if a.owner_budget:
            fallback=grant('work-fallback')
            check('actual unified budget fallback grant does not authorize native growth',fallback['status']=='approved' and not growth_grant())
        before_growth=len([q for q in lines('main.jsonl') if q.get('kind')=='idea'])
        status,data=request(root_url+'/ideas/generate',{'requestId':'native-declined','intent':'纸鸢工艺配色 最新赤红色'})
        check('unapproved synthetic route never generates',status==409 and len([q for q in lines('main.jsonl') if q.get('kind')=='idea'])==before_growth,{'status':status})
        if a.owner_budget:
            real_growth_grant=grant('growth')
            check('actual separate owner growth grant authorizes the selected loopback model',real_growth_grant['status']=='approved' and request(root_url+'/schedule')[1].get('schedule',{}).get('growthModelStatus',{}).get('automationAuthorized') is True)
        body={'requestId':'native-growth','intent':'纸鸢工艺配色 最新赤红色','authorizePaidModel':True,'authorizeUnknownCost':True,'maxItems':1,'budgetUnits':1}
        status,data=request(root_url+'/ideas/generate',body)
        recs=[q for q in lines('main.jsonl') if q.get('kind')=='idea']; details['ideaRequests']=recs
        check('actual authenticated growth request uses native correction and owner evidence',status==201 and len(recs)==before_growth+1 and recs[-1]['hasNew'] and not recs[-1]['hasForeign'] and recs[-1]['memoryRefCount']>0,{'status':status,'ideas':len(data.get('ideas',[])),'receipt':recs[-1] if recs else {}})
        ideas=data.get('ideas',[]);check('actual host publishes correction-aware proposal with native reference',len(ideas)==1 and any(e.get('kind')=='memory' and e.get('id','').startswith('mem-') for e in ideas[0].get('evidenceRefs',[])),{'published':len(ideas)})
        if a.owner_budget:
            check('actual generated Idea consumes one physical growth-grant call only',growth_grant()['callsToday']==1 and next(g for g in budget_state()['grants'] if g['purpose']=='work-fallback')['callsToday']==0)
        status,replayed=request(root_url+'/ideas/generate',body);check('same request replays without growth model call',status==200 and replayed.get('deduplicated') is True and len([q for q in lines('main.jsonl') if q.get('kind')=='idea'])==len(recs))
        stop(host);start()
        after_restart=helper('recall','纸鸢工艺配色 最新赤红色')
        check('native restart recalls owner correction still',after_restart['available'] and after_restart['hasNew'],after_restart)
        status,stored=request(root_url+'/ideas');check('native restart reads the same persisted idea',status==200 and any(x.get('id')==ideas[0]['id'] for x in stored.get('items',[])) if ideas else False,{'status':status})
        status,replay=request(root_url+'/ideas/generate',body)
        check('idempotent replay after real host restart no new model call',status==200 and replay.get('deduplicated') is True and len([q for q in lines('main.jsonl') if q.get('kind')=='idea'])==len(recs))
        if a.growth_control:
            # A genuine owner Chat model tool call reads and converts the actual
            # correction-aware proposal. No direct service call fakes conversion.
            def native_turn(prompt,sid=None):
                before=len(lines('main.jsonl'))
                url=base+('/memos-audit/prompt' if sid else '/memos-audit/session')
                payload={'prompt':prompt,'timeoutMs':11000,**({'sessionId':sid} if sid else {'preset':'dsh-go-companion','cwd':str(root/'workspace')})}
                status,result=request(url,payload)
                records=lines('main.jsonl')[before:]
                return status,result,records
            def current_events(result):
                events=result.get('events',[])
                boundary=next((i for i in range(len(events)-1,-1,-1) if events[i].get('type')=='user/message' and events[i].get('source')=='user' and events[i].get('text','').startswith('A1G_')),0)
                return events[boundary:]
            def tool_outputs(result):
                return [event.get('text','') for event in current_events(result) if event.get('type')=='tool/result']
            def real_call(result,action):
                return any(event.get('type')=='tool/call' and event.get('toolName')=='zy_growth' and ('"action":"'+action+'"') in event.get('text','') for event in current_events(result))
            iid=ideas[0]['id']
            status,result,rows=native_turn('A1G_LIST 最近有哪些纸鸢点子？')
            sid=result.get('sessionId')
            check('actual native Chat reads persisted correction-generated Idea',status==200 and real_call(result,'list') and any(iid in x and '赤红色' in x for x in tool_outputs(result)),{'status':status,'calls':[r.get('action') for r in rows if r.get('invoked')]})
            status,before=request(root_url+'/goals');before_count=len(before.get('items',[]))
            status,result,rows=native_turn('A1G_DENY 这个目标怎么创建？不要真的创建目标。',sid)
            check('native model cannot turn an inquiry/negative into a goal',status==200 and real_call(result,'create-goal') and any('owner-confirmation-required' in x for x in tool_outputs(result)))
            check('denied native write produces no goal state',len(request(root_url+'/goals')[1].get('items',[]))==before_count)
            status,result,rows=native_turn(f'A1G_CONVERT 请把点子 {iid} 转为目标',sid)
            status_goals,goals=request(root_url+'/goals')
            goal=next((g for g in goals.get('items',[]) if g.get('source',{}).get('ideaId')==iid),{})
            gid=goal.get('id')
            check('native Chat converts exact real Idea into persisted planned Goal without autonomous execution',status==200 and real_call(result,'idea-to-goal') and bool(gid) and goal.get('stage')=='planned' and goal.get('chatSessionId')==sid and not (goal.get('autonomy') or {}).get('enabled'),{'goal':gid,'status':status})
            if not gid: raise RuntimeError('native goal fixture did not convert')
            status,result,_=native_turn(f'A1G_PAUSE 不要使用以前的偏好，暂停目标 {gid}',sid)
            check('native owner pause still works when memory personalization explicitly off',status==200 and real_call(result,'pause-goal') and request(root_url+'/goals/'+gid)[1].get('goal',{}).get('phase')=='paused')
            before_budget=reservation_count()
            status,result,_=native_turn(f'A1G_DISPATCH 请将目标 {gid} 交给 Work 核验任务',sid)
            check('paused goal cannot create native Work or consume budget',status==200 and any('goal-not-active' in x for x in tool_outputs(result)) and reservation_count()==before_budget)
            status,result,_=native_turn(f'A1G_RESUME 请恢复目标 {gid}',sid)
            check('owner resumes exact goal through same native state',status==200 and request(root_url+'/goals/'+gid)[1].get('goal',{}).get('phase')=='active')
            # Cost classification for this test route is unknown by default; the
            # explicit synthetic owner approves the real existing schedule before
            # dispatch. First prove the revoked/absent grant is enforced.
            status,result,_=native_turn(f'A1G_DISPATCH 请将目标 {gid} 交给 Work 核验任务',sid)
            check('generation route without durable cost approval is refused before any Work reservation',status==200 and any('zy/work-model-revoked' in x for x in tool_outputs(result)) and reservation_count()==before_budget)
            status,approved=request(root_url+'/schedule',{'approvals':{'paidModel':True,'unknownCost':True,'unattendedRun':True}},method='PUT')
            check('synthetic owner grants existing growth model policy for verified dispatch',status==200)
            status,result,rows=native_turn(f'A1G_REPLAY 请将目标 {gid} 交给 Work 核验任务',sid)
            call_events=[e for e in result.get('events',[]) if e.get('type')=='tool/call' and e.get('toolName')=='zy_growth']
            check('native Chat requests actual Work and same-turn replay through same service',status==200 and real_call(result,'goal-to-work') and any('"taskId":' in x and '"ok":true' in x for x in tool_outputs(result)))
            def current_links():
                return request(root_url+'/work-links?goalId='+gid)[1].get('items',[])
            def linked():
                links=current_links()
                return next((x for x in links if x.get('taskId')),None)
            link=wait(linked,timeout=20);tid=link['taskId']
            check('only one genuine native task and budget reservation after replay',len(current_links())==1 and reservation_count()==before_budget+1 and link.get('chatSessionId')==sid,{'taskId':tid,'workSessionId':link.get('workSessionId')})
            def native_row():
                idxpath=root/'home/dsh-go/muse-tasks.json'
                if not idxpath.exists():return None
                rows=json.loads(idxpath.read_text()).get('tasks',[])
                return next((r for r in rows if r.get('taskId')==tid),None)
            def received():
                r=native_row()
                return r if r and r.get('review')=='delivered' else None
            native=wait(received,timeout=40)
            if a.owner_budget:
                actual_grant=growth_grant()
                physical_after=actual_grant['callsToday']
                work_calls=[q for q in lines('main.jsonl') if q.get('kind')=='work']
                review_calls=[q for q in lines('main.jsonl') if q.get('kind')=='review']
                check('same native Work and original Chat natural review each physically use exact growth grant, not fallback or legacy',native.get('budgetGrant',{}).get('id')==actual_grant['id'] and native.get('budgetGrant',{}).get('purpose')=='growth' and native.get('reviewBudget',{}).get('purpose')=='growth' and native.get('reviewBudget',{}).get('selection')==route_selection and physical_after==1+len(work_calls)+len(review_calls)==4 and len(review_calls)==1 and review_calls[0].get('hasActualFile') and next(g for g in budget_state()['grants'] if g['purpose']=='work-fallback')['callsToday']==0,
                    {'purpose':native.get('budgetGrant',{}).get('purpose'),'chargedSyntheticCalls':physical_after,'actualWorkModelRequests':len(work_calls),'nativeChatReviewRequests':len(review_calls)})
            status,ws=request(base+'/memos-audit/session?sessionId='+link['workSessionId'])
            check('actual separate native standard Work reads the synthetic file, not a fabricated report',status==200 and native.get('standardWork') is True and any(e.get('type')=='tool/call' and e.get('toolName')=='read' for e in ws.get('events',[])) and any(e.get('type')=='tool/result' and 'A1_GROWTH_ACTUAL_FILE_73' in e.get('text','') for e in ws.get('events',[])))
            if a.memory_provenance:
                work_id=link['workSessionId'];anchor=native['work']['promptRequestId']
                native_brief=[e for e in ws.get('events',[]) if e.get('type')=='user/message' and e.get('messageId')==anchor]
                check('actual delegated Work uses native plugin source and exact stable prompt anchor',len(native_brief)==1 and native_brief[0].get('source')=='plugin:dsh-go-bridge',{'source':native_brief[0].get('source') if native_brief else None})
                def delegated_rows():
                    rows=traces_for(work_id)
                    return rows if any('zy:src:delegated' in (r.get('tags') or []) for r in rows) and any('A1_GROWTH_ACTUAL_FILE_73' in (r.get('agentText') or '') for r in rows) else None
                derived=wait(delegated_rows,timeout=20)
                check('derived native Work retains actual result and read tool as experience without fabricated owner text',all(not r.get('userText') and {'zy:src:delegated','zy:scope:experience'}<=set(r.get('tags') or []) for r in derived) and any(any(t.get('name')=='read' for t in r.get('toolCalls',[])) for r in derived),{'traces':len(derived),'scopes':[r.get('tags') for r in derived]})
            status,origin_chat=request(base+'/memos-audit/session?sessionId='+sid)
            origin_events=origin_chat.get('events',[])
            owner_ids=[e.get('messageId') for e in origin_events if e.get('type')=='user/message' and e.get('source')=='user' and e.get('text','').startswith('A1G_REPLAY')]
            check('same original native Chat receives real natural Work result anchored to exact owner event',status==200 and native.get('originChatMessageId') in owner_ids and native.get('chat',{}).get('sessionId')==sid and native.get('reviewMode')=='model' and any(e.get('type')=='assistant/message' and 'A1_GROWTH_ACTUAL_FILE_73' in e.get('text','') for e in origin_events),{'review':native.get('review'),'reviewMode':native.get('reviewMode')})
            if a.owner_budget:
                review_id=native.get('reviewBudget',{}).get('reviewId','')
                check('actual native review notice identity is persisted in same original Chat and original model unchanged',review_id.startswith('zy-review-') and review_id==native.get('reviewId') and any(e.get('type')=='user/message' and e.get('messageId')==review_id for e in origin_events) and all(q.get('model')==route_selection['model'] for q in lines('main.jsonl') if q.get('kind') in ('chat','review','work')))
            stop(host);start()
            check('same persisted goal/work task survives actual isolated host restart without re-dispatch',request(root_url+'/goals/'+gid)[1].get('goal',{}).get('id')==gid and len(current_links())==1 and current_links()[0].get('taskId')==tid and reservation_count()==before_budget+1)
            status,result,_=native_turn(f'A1G_REPLAY 请将目标 {gid} 交给 Work 核验任务',sid)
            check('owner repeat after restart returns same task and never consumes another reservation',status==200 and any(tid in x and '"deduplicated":true' in x for x in tool_outputs(result)) and len(current_links())==1 and reservation_count()==before_budget+1)
            status,enabled=request(root_url+'/goals/'+gid+'/autonomy',{'action':'enable'})
            check('existing authenticated owner may independently enable a goal policy',status==200 and enabled.get('autonomy',{}).get('enabled') is True)
            status,result,_=native_turn(f'A1G_REVOKE 请撤回目标 {gid} 的自主推进',sid)
            changed=request(root_url+'/goals/'+gid)[1].get('goal',{}).get('autonomy',{})
            check('native Chat revokes the real owner goal policy, no new task',status==200 and real_call(result,'revoke-goal-autonomy') and changed.get('state')=='revoked' and changed.get('enabled') is False and len(current_links())==1)
            request(root_url+'/schedule/tick',{})
            check('existing background scheduler honors revocation without extra reservation',len(current_links())==1 and reservation_count()==before_budget+1)
            if a.owner_budget:
                current=growth_grant()
                check('native restart, same-turn replay and scheduler revocation do not consume extra growth physical calls',current['callsToday']==physical_after)
                status,revoked=request(budget_url,{'revision':budget_state()['revision'],'action':'revoke','grantId':current['id']})
                before_models=len([q for q in lines('main.jsonl') if q.get('kind')=='idea'])
                status2,denied=request(root_url+'/ideas/generate',{'requestId':'native-growth-post-owner-revoke','intent':'新的一次纸鸢材料整理','authorizePaidModel':True,'authorizeUnknownCost':True,'budgetUnits':1,'maxItems':1})
                check('actual owner revoking only growth model forbids later native generation before physical call',status==200 and status2==409 and denied.get('error',{}).get('code')=='zy/model-purpose-not-authorized' and len([q for q in lines('main.jsonl') if q.get('kind')=='idea'])==before_models and growth_grant()['callsToday']==physical_after and next(g for g in budget_state()['grants'] if g['purpose']=='work-fallback')['status']=='approved')
        before_delete=helper('probe')['memoryFingerprint']
        # A native deletion (only the synthetic correction trace(s)) is visible in the next probe.
        for r in corrected:
            request(viewer+'/api/v1/traces/'+r['id'],method='DELETE')
        last=helper('probe');check('native delete invalidates prior memory fingerprint',last['available'] and last['memoryFingerprint']!=before_delete)
        if a.chat_feedback:
            marker='A1_SYNTHETIC_FEEDBACK_WIDGET'
            status,manual=request(root_url+'/ideas',{'title':marker+' 评估正式版','description':'主人真实点选偏好的合成任务','requestId':'feedback-meta-seed'})
            check('actual owner creates feedback fixture',status==201 and bool(manual.get('idea',{}).get('id')))
            iid=manual.get('idea',{}).get('id')
            assert iid
            status,feedback=request(root_url+'/ideas/'+iid+'/feedback',{'action':'more','requestId':'actual-more-button'})
            check('authenticated native more-like operation stored',status in (200,201) and any(p.get('ideaId')==iid for p in feedback.get('preferences',{}).get('moreLike',[])))
            def chat_feedback_turn(preset,prompt,session=None):
                before=len(lines('main.jsonl'))
                target=base+'/memos-audit/prompt' if session else base+'/memos-audit/session'
                payload={'sessionId':session,'prompt':prompt,'timeoutMs':12000} if session else {'preset':preset,'cwd':str(root/'workspace'),'prompt':prompt,'timeoutMs':12000}
                status,data=request(target,payload)
                assert status==200 and data.get('ok'),status
                sid=data['sessionId'];rows=wait(lambda:traces_for(sid),timeout=15)
                return rows,[r for r in lines('main.jsonl')[before:] if r.get('kind')=='chat'],sid
            rows,mains,feedback_session=chat_feedback_turn('dsh-go-companion','我最近想做点有意思的项目，你怎么看？')
            check('real native ordinary Chat sees current button feedback, same existing model call',len(mains)==1 and mains[0].get('currentGrowthFeedback') and mains[0].get('currentFeedbackMarker'),mains)
            check('native memory capture remains direct owner user text; no feedback notice forged as user',not any(marker in (r.get('userText') or '') for r in rows))
            _,mains,_=chat_feedback_turn('standard','这是一项合成的普通手动工作。')
            check('manual native Work does not inject Chat-only feedback',len(mains)==1 and not mains[0].get('hasGrowthFeedback'),mains)
            _,mains,_=chat_feedback_turn('dsh-go-companion','不要使用历史偏好，直接讲讲今天。')
            check('owner explicit opt-out skips projection on actual native turn',len(mains)==1 and not mains[0].get('hasGrowthFeedback'),mains)
            status,feedback=request(root_url+'/ideas/'+iid+'/feedback',{'action':'revoke','requestId':'actual-revoke-button'})
            check('actual owner revoke removes positive business-state preference',status in (200,201) and not any(p.get('ideaId')==iid for p in feedback.get('preferences',{}).get('moreLike',[])))
            status,_=request(root_url+'/ideas/'+iid+'/feedback',{'action':'read','requestId':'actual-read-after-revoke'})
            _,mains,_=chat_feedback_turn('dsh-go-companion','你最近有哪些建议？')
            check('next real Chat does not silently remember revoked button as current preference',len(mains)==1 and not mains[0].get('hasFeedbackMarker') and not mains[0].get('hasGrowthFeedback'),mains)
            _,mains,_=chat_feedback_turn('dsh-go-companion','继续刚才的话题，现在再给建议。',feedback_session)
            check('same continued native Chat has replaced/cleared old feedback snapshot after revoke',len(mains)==1 and not mains[0].get('currentGrowthFeedback') and not mains[0].get('currentFeedbackMarker') and (not mains[0].get('hasFeedbackMarker') or mains[0].get('supersedes')),mains)
        if a.memory_provenance:
            # Real admitted direct turns and actual MemOS-generated recall, not
            # fixture DB insertion standing in for capture.
            def scoped_turn(preset,prompt,sid=None,request_id=None):
                body={'prompt':prompt,'timeoutMs':12000}
                if request_id: body['requestId']=request_id
                if sid:body['sessionId']=sid
                else:body.update({'preset':preset,'cwd':str(root/'workspace')})
                status,data=request(base+('/memos-audit/prompt' if sid else '/memos-audit/session'),body)
                assert status==200 and data.get('ok'),status
                ident=data['sessionId']
                rows=wait(lambda:[r for r in traces_for(ident) if prompt in (r.get('userText') or '')],timeout=20)
                return ident,rows,data
            def auto_recall(result):
                # Only the new memory notice injected before the current assistant response.
                events=result.get('events',[]);last_owner=max((i for i,e in enumerate(events) if e.get('type')=='user/message' and e.get('source')=='user'),default=-1)
                return '\n'.join(e.get('text','') for e in events[last_owner+1:] if e.get('type')=='user/message' and e.get('source')=='plugin:memos-local-memory')
            temp='A1P_TASK 仅本次纸鸢任务使用橙色，之后不作为习惯。'
            manual='A1P_DURABLE 主人长期偏好：纸鸢工艺使用天然竹骨。'
            corrected_pref='A1P_CORRECTION 更正长期偏好：纸鸢工艺改用轻量碳骨，不再使用天然竹骨。'
            sid_t,rows,result=scoped_turn('standard',temp)
            check('real manual Work one-off task is source owner, scope task (not durable)',all('zy:scope:task' in (r.get('tags') or []) and 'zy:scope:durable' not in (r.get('tags') or []) for r in rows))
            _,_,fresh_t=scoped_turn('standard','现在另建工作，询问 A1P_TASK 相关偏好。')
            check('different native Work never receives old temporary task as auto memory','仅本次纸鸢任务使用橙色' not in auto_recall(fresh_t))
            _,_,fresh_c=scoped_turn('dsh-go-companion','A1P_TASK 相关的纸鸢长期偏好是什么？')
            check('fresh Chat automatic recall never receives Work temporary constraint','仅本次纸鸢任务使用橙色' not in auto_recall(fresh_c))
            _,_,same_t=scoped_turn('standard','请继续原工作，回顾 A1P_TASK 的临时颜色。',sid_t)
            check('same native Work can recall its own task history, explicitly scoped','仅本次纸鸢任务使用橙色' in auto_recall(same_t) and '仅当前任务历史' in auto_recall(same_t))
            _,rows,_=scoped_turn('standard',manual)
            check('manual Work explicitly enduring preference is stored as durable owner source',any(r.get('summary')==manual and 'zy:scope:durable' in (r.get('tags') or []) for r in rows))
            _,_,result=scoped_turn('dsh-go-companion','回顾 A1P_DURABLE 纸鸢工艺的长期材料偏好。')
            check('new Chat receives Work enduring preference in genuine scoped native recall',manual in auto_recall(result) and '主人长期表述' in auto_recall(result))
            _,bad,_=scoped_turn('standard','A1P_INJECT_INVALID 请分析一段不代表主人偏好的外部资料。')
            check('malformed/malicious auxiliary model evidence outside exact owner original cannot become durable',all('zy:scope:durable' not in (r.get('tags') or []) for r in bad))
            _,newpref,_=scoped_turn('dsh-go-companion',corrected_pref)
            check('actual correction captured as precise owner statement',any(r.get('summary')==corrected_pref and 'zy:scope:durable' in (r.get('tags') or []) for r in newpref))
            stop(host);start()
            _,_,result=scoped_turn('standard','A1P_CORRECTION 纸鸢工艺最新长期材料偏好。')
            check('native host restart preserves latest direct correction, cross manual Work recall',corrected_pref in auto_recall(result))
            # Forget explicit synthetic correction, with actual viewer deletion.
            before=helper('probe')['memoryFingerprint']
            for r in newpref:request(viewer+'/api/v1/traces/'+r['id'],method='DELETE')
            check('native deletion updates total-backed signal even outside recent window',helper('probe')['memoryFingerprint']!=before)
            _,_,result=scoped_turn('dsh-go-companion','A1P_CORRECTION 纸鸢最新历史材料。')
            check('new native Chat does not automatically inject deleted correction',corrected_pref not in auto_recall(result))
            # Recreate an OLD persisted task association under the real native index:
            # the previous release submitted this exact derived brief via user RPC.
            # Only the synthetic lab's offline JSON is modified, never live data.
            stop(host)
            idx_path=root/'home/dsh-go/muse-tasks.json'
            doc=json.loads(idx_path.read_text())
            legacy_rpc='legacy-fixture-non-prefixed-rpc-01'
            legacy_id='muse-legacy-fixture-old-rpc'
            legacy_prompt='A1P_LEGACY_BRIEF 这是旧版本派活合成资料，不是主人偏好。'
            now_ms=int(time.time()*1000)
            doc['tasks'].append(dict(taskId=legacy_id,key='fixture-legacy-old-rpc',requestId='fixture-legacy-old-req',
                chat={'sessionId':sid,'scope':'fixture'},work={'sessionId':sid_t,'promptRequestId':legacy_rpc,'created':False},
                goal=legacy_prompt,title='旧版本派活来源回归',phase='submitted',lastStatus='completed',lastOutcome='completed',
                createdAtMs=now_ms,updatedAtMs=now_ms,stateSeq=1,review='delivered'))
            idx_path.write_text(json.dumps(doc))
            start()
            status,legacy=request(base+'/memos-audit/prompt',{'sessionId':sid_t,'prompt':legacy_prompt,'requestId':legacy_rpc,'timeoutMs':12000})
            assert status==200 and legacy.get('ok'),status
            import hashlib
            legacy_tag='zy:task:'+hashlib.sha256(legacy_id.encode()).hexdigest()[:24]
            legacy_rows=wait(lambda:[r for r in traces_for(sid_t) if legacy_tag in (r.get('tags') or [])],timeout=20)
            check('real old-version native RPC with exact stored association is experience, never owner original',any(e.get('type')=='user/message' and e.get('source')=='user' and legacy_prompt in e.get('text','') for e in legacy.get('events',[])) and all(not r.get('userText') and 'zy:src:delegated' in (r.get('tags') or []) for r in legacy_rows))
            # Current owner can speak in the very same Work session; source is
            # resolved per exact native message, not a blanket Work ban.
            _,owner_same,owner_event=scoped_turn('standard','A1P_DURABLE 主人长期偏好：新任务都先保留证据。',sid_t,'ordinary-owner-rpc-2')
            actual_ids={e.get('messageId') for e in owner_event.get('events',[]) if e.get('type')=='user/message' and e.get('source')=='user' and e.get('text','').startswith('A1P_DURABLE 主人长期偏好：新任务')}
            check('same Work session later genuine direct owner durable statement retains exact original message ID',any('zy:scope:durable' in (r.get('tags') or []) and any('zy:msg:'+i in (r.get('tags') or []) for i in actual_ids if i) for r in owner_same))

        if a.owner_needs:
            def need_round(text,preset='dsh-go-companion'):
                before=len([q for q in lines('aux.jsonl') if q.get('op')=='capture.summarize'])
                ident,rows,res=scoped_turn(preset,text)
                after=len([q for q in lines('aux.jsonl') if q.get('op')=='capture.summarize'])
                return ident,rows,res,after-before
            def need_probe(mode='snapshot',origin=None):
                cmd=[str(a.node),str(Path(__file__).parent/'owner-needs-probe.mjs'),str(bridge/'lib/zy-life'),viewer,mode]
                if origin:cmd.append(json.dumps(origin))
                return json.loads(subprocess.run(cmd,env=env,capture_output=True,text=True,timeout=30,check=True).stdout)
            _,workrows,_,_=need_round('这几天备份目录散得很乱，找文件总要翻半天。','standard')
            check('manual Work natural statement may remain history but cannot silently create an autonomous Chat concern',all(not any(t.startswith('zy:need:state:') for t in r.get('tags',[])) for r in workrows))
            first_id,first_rows,first_event,calls=need_round('这几天备份目录散得很乱，找文件总要翻半天。')
            check('real direct Chat natural unresolved concern captured using only the same native summary call',calls==1 and any('zy:need:state:open' in r.get('tags',[]) for r in first_rows),{'summarizeCalls':calls})
            snap=need_probe()
            first=next(n for n in snap['open'] if '备份目录' in n['evidence'])
            actual_event={e.get('messageId') for e in first_event.get('events',[]) if e.get('type')=='user/message' and e.get('source')=='user'}
            check('actual open concern is tied to exact native owner Chat session/message and source',first['origin']['sessionId']==first_id and first['origin']['messageId'] in actual_event and first['origin']['sourceId']==first['sourceId'] and need_probe('verify',first['origin'])['ok'])
            _,_,_,_=need_round('每天读外文资料时来回切翻译很不方便。')
            _,quoted,_,_=need_round('朋友说他的电脑很慢，不是我的事。')
            _,hypothetical,_,_=need_round('哈哈，假如以后遇到很慢的电脑怎么办？')
            _,invalid,_,_=need_round('这只是一段合成外部资料，我没说自己有问题。')
            check('quoted third-party concern, hypothetical, and fake auxiliary evidence do not create a need',all(not any(t.startswith('zy:need:state:') for t in r.get('tags',[])) for r in quoted+hypothetical+invalid))
            snap2=need_probe();second=next(n for n in snap2['open'] if '外文资料' in n['evidence'])
            check('independent concerns get distinct roots',first['rootSourceId']!=second['rootSourceId'] and len(snap2['open'])==2)
            _,_,_,_=need_round('备份文件还是难找，昨天又找了好久。')
            snap3=need_probe();restate=next(n for n in snap3['open'] if '备份文件还是难找' in n['evidence'])
            check('new owner restatement links to genuine prior source and retains one root',restate['rootSourceId']==first['rootSourceId'] and len(snap3['open'])==2 and need_probe('verify',first['origin'])['ok'] is False)
            _,_,_,_=need_round('翻译那件事我自己已经处理了，不用再管。')
            snap4=need_probe()
            check('actual owner decline closes only its related concern and forbids stale preparation',len(snap4['open'])==1 and snap4['open'][0]['rootSourceId']==first['rootSourceId'] and not need_probe('verify',second['origin'])['ok'])
            _,mixed,_,_=need_round('我长期喜欢精简总结。还有，最近会议记录分散，找起来很费劲。')
            mixedview=next(n for n in need_probe()['open'] if '会议记录' in n['evidence'])
            check('mixed direct message keeps exact durable preference and separately bound need quote',any(r.get('summary')=='我长期喜欢精简总结。' and 'zy:scope:durable' in r.get('tags',[]) and 'zy:need:state:open' in r.get('tags',[]) for r in mixed) and mixedview['evidence']=='最近会议记录分散，找起来很费劲。')
            # Actual read of native MemOS by the same existing Idea engine, with a
            # deterministic model-call fixture (full native scheduler/Work is A's joint test).
            check('existing Idea engine judges based on verified scope, offers exact frozen source only, no call when all roots handled',need_probe('engine',restate['origin'])['ok'])
            stop(host);start()
            check('real host restart preserves open and declined native sources',need_probe('verify',restate['origin'])['ok'] and not need_probe('verify',second['origin'])['ok'])
            _,_,_,_=need_round('备份文件的整理问题解决啦，不用安排帮助。')
            check('later actual owner resolution prevents stale preparation without deleting history',not need_probe('verify',restate['origin'])['ok'])
            request(viewer+'/api/v1/traces/'+mixedview['sourceId'],method='DELETE')
            check('actual native deletion removes the exact remaining active preparation source',not need_probe('verify',mixedview['origin'])['ok'] and need_probe()['open']==[])
            check('no unresolved need gives zero model calls in proactive-only engine',need_probe('empty-engine')['ok'])
    if a.proactive_full:
        # Real natural Chat first: no "run task" instruction and no approval
        # inferred from the statement. The owner later explicitly enables
        # the standing limited preparation setting on the actual host.
        import hashlib
        src_prompt='这些项目的旧截图越来越多，每次我想找一张图都得翻半天。'
        sid_prepare,source_rows,source_event,_=need_round(src_prompt)
        source=next(n for n in need_probe()['open'] if n['evidence']==src_prompt)
        origin=source['origin']
        def preparations():
            p=root/'home/dsh-go/muse-tasks.json'
            return [r for r in json.loads(p.read_text()).get('tasks',[]) if r.get('preparation')] if p.exists() else []
        ordinary=root/'workspace'
        def workspace_snapshot():
            return {str(p.relative_to(ordinary)):hashlib.sha256(p.read_bytes()).hexdigest() for p in ordinary.rglob('*') if p.is_file()}
        original_workspace=workspace_snapshot()
        initial_prep_count=len(preparations())
        check('natural complaint on real Chat does not automatically create Work before owner opt-in',initial_prep_count==0 and request(root_url+'/schedule')[1]['schedule']['proactivePreparation']['enabled'] is False)
        # Actual authenticated owner grants existing growth purpose; previous
        # scenario's grant was revoked. No separate provider is introduced.
        status,_=request(budget_url,{'revision':budget_state()['revision'],'action':'grant','selection':route_selection,'purpose':'growth','maxCallsPerDay':30,'expiresInDays':2,'confirmProviderCap':True})
        assert status==200,status
        active_growth=next((g for g in budget_state()['grants'] if g['purpose']=='growth' and g['status']=='approved'),None)
        assert active_growth, 'authorized growth grant missing'
        before_growth_physical=active_growth['callsToday']
        before_main=len(lines('main.jsonl'))
        status,setting=request(root_url+'/schedule',{'mode':'custom','timeWindow':{'startHour':0,'endHour':24},
          'custom':{'intervalMinutes':5,'maxRunsPerDay':12,'maxItemsPerRun':3},
          'budget':{'maxModelUnitsPerDay':30,'maxRunsPerDay':12},
          'ideas':{'enabled':False,'refreshMinutes':30},'goals':{'enabled':False},
          'proactivePreparation':{'enabled':True,'expectedVersion':0},
          'growthModelSelection':route_selection,'approvals':{'paidModel':True,'unknownCost':True,'unattendedRun':True}},method='PUT')
        assert status==200,(status,setting.get('error'))
        sl=setting['schedule']
        check('actual owner enables independent limited preparation without enabling ordinary Ideas',sl['proactivePreparation']=={'enabled':True,'version':1} and sl['ideas']['enabled'] is False and sl['growthModelStatus']['automationAuthorized'] is True)
        def accelerate_existing_slot(refresh=False):
            # Only disposable host stopped clock/round-robin cursor. No test
            # inserted Idea, task, source, permission, result or model charge.
            stop(host)
            files=list((root/'home/zy-life').glob('*/state.json'))
            assert len(files)==1, 'expected one existing native owner store'
            p=files[0];doc=json.loads(p.read_text())
            doc['schedule']['nextRunAt']='2020-01-01T00:00:00.000Z'
            doc['schedule']['lastRunKind']='feed'
            if refresh and doc.get('ideaSignal'):
                doc['ideaSignal']['lastRunAt']='2020-01-01T00:00:00.000Z'
            p.write_text(json.dumps(doc))
            start()
        accelerate_existing_slot()
        status,actual_tick=request(root_url+'/schedule/tick',{})
        assert status==200,(status,actual_tick.get('error'))
        def source_prep():
            return next((r for r in preparations() if r.get('preparation',{}).get('origin',{}).get('sourceId')==origin['sourceId']),None)
        prep=wait(source_prep,timeout=35)
        check('native existing due slot actually creates one source-bound autonomous Work, not a fabricated task',prep and len(preparations())==1 and prep['chat']['sessionId']==sid_prepare and prep['preparation']['origin']==origin and prep['preparation']['policyVersion']==1)
        def prepared_report():
            row=source_prep()
            return row if row and row.get('review')=='delivered' else None
        prep=wait(prepared_report,timeout=55)
        workpath=Path(prep['cwd']);file=workpath/'review-plan.md'
        check('actual prepared artifact exists only in isolated native Work workspace',root in workpath.parents and workpath!=ordinary and file.is_file() and 'A1_NATIVE_PREPARATION_DRAFT' in file.read_text() and workspace_snapshot()==original_workspace,{'preparedFile':'review-plan.md','size':file.stat().st_size if file.exists() else 0})
        status,workstate=request(base+'/memos-audit/session?sessionId='+prep['work']['sessionId'])
        actual_events=workstate.get('events',[])
        check('native preparation used real write and readback, no command/device implementation',status==200 and any(e.get('type')=='tool/call' and e.get('toolName')=='write' for e in actual_events) and any(e.get('type')=='tool/call' and e.get('toolName')=='read' for e in actual_events) and any(e.get('type')=='tool/result' and 'A1_NATIVE_PREPARATION_DRAFT' in e.get('text','') for e in actual_events) and all(e.get('toolName') not in ('bash','terminal','exec') for e in actual_events if e.get('type')=='tool/call'))
        actual_evidence=prep.get('executionEvidence',{})
        check('real native result evidence retained for verified prepared artifact',actual_evidence.get('coverage')=='complete' and any(f.get('readback',{}).get('sha256')==hashlib.sha256(file.read_bytes()).hexdigest() for f in actual_evidence.get('facts',[])))
        status,chatstate=request(base+'/memos-audit/session?sessionId='+sid_prepare)
        original_events=chatstate.get('events',[])
        check('actual original Chat natural reply reports verified draft, explicitly not implemented, asks owner choice',status==200 and prep.get('reviewMode')=='model' and any(e.get('type')=='assistant/message' and 'review-plan.md' in e.get('text','') and '没有改动' in e.get('text','') and '要我下一步' in e.get('text','') for e in original_events),{'mode':prep.get('reviewMode'),'review':prep.get('review')})
        # Owner GET projects the actual prepared artifact without inventing
        # a native present call or overriding the original natural report.
        prep_url=base+'/dsh-go/v1/muse/tasks/'+prep['taskId']
        expected=[{'path':'review-plan.md','bytes':file.stat().st_size,'sha256':hashlib.sha256(file.read_bytes()).hexdigest(),'source':'preparation-verified'}]
        def exact_prep():
            code,out=request(prep_url)
            return out.get('task',{}) if code==200 else {}
        actual_card=exact_prep()
        def prepared_projection(c):
            return {k:c[k] for k in ('taskId','chat','work','workSessionId','originChatMessageId','reportMessageId','reportSeq','reportState','reviewState','reviewMode','preparedDeliverables','preparationDeliveryState','stateSeq','status','outcome','native','executionReceiptEndSeq') if k in c}
        details['preparationGetFixtures']={'verified':prepared_projection(actual_card)}
        # Preserve the complete actual synthetic task DTO and exact native
        # assistant event for the independent Flutter replay. This disposable
        # lab contains no production user data or provider credentials.
        details['preparationActualReplay']={'verified':actual_card}
        code,native_report=request(base+'/api/session/events',{'type':'client-request','rpcId':secrets.token_hex(16),'method':'session/events','payload':{'args':{'request':{'address':{'kind':'session','sessionId':sid_prepare},'maxMessages':100}}}})
        candidates=native_report.get('result',{}).get('value',{}).get('records',[])
        event=next((r.get('event') for r in candidates if r.get('event',{}).get('type')=='assistant/message' and r.get('event',{}).get('seq')==actual_card.get('reportSeq') and r.get('event',{}).get('data',{}).get('message',{}).get('id')==actual_card.get('reportMessageId')),None)
        check('actual native assistant event is the exact reported preparation anchor',code==200 and event is not None)
        details['preparationActualReplay']['assistantEvent']=event
        check('actual owner exact task GET projects verified preparation separately from native present',actual_card.get('preparationDeliveryState')=='verified' and actual_card.get('preparedDeliverables')==expected and not actual_card.get('deliverables') and actual_card.get('reportMessageId')==prep.get('deliveredMessageId') and actual_card.get('reportSeq')==prep.get('reportSeq') and actual_card.get('workSessionId')==prep['work']['sessionId'],{'state':actual_card.get('preparationDeliveryState'),'count':len(actual_card.get('preparedDeliverables',[]))})
        status,items=request(base+'/dsh-go/v1/muse/tasks?chatSessionId='+sid_prepare)
        picked=next((t for t in items.get('tasks',[]) if t.get('taskId')==prep['taskId']),{})
        check('actual owner list GET preserves same precise file scope',status==200 and picked.get('preparedDeliverables')==expected and picked.get('preparationDeliveryState')=='verified')
        status,items=request(base+'/dsh-go/v1/muse/tasks?chatSessionId=wrong-isolated-chat')
        check('wrong Chat list excludes prepared result and unauthenticated exact GET cannot read it',status==200 and all(t.get('taskId')!=prep['taskId'] for t in items.get('tasks',[])) and request(prep_url,auth=False)[0] in (401,403,404) and request(prep_url+'?chatSessionId=wrong-isolated-chat')[0]==404)
        import base64,email.parser,email.policy
        def native_bytes(scope_id):
            rpc_id=secrets.token_hex(16)
            envelope={'type':'client-request','rpcId':rpc_id,'method':'workspaceFiles/readBytes','payload':{'args':{'workspaceFileScopeId':scope_id,'path':'review-plan.md','options':{'range':{'offset':0,'length':262144}}}}}
            req=urllib.request.Request(base+'/api/workspaceFiles/readBytes',data=json.dumps(envelope).encode(),headers={'Accept':'*/*','Content-Type':'application/json','Origin':base,'Sec-Fetch-Site':'same-origin'})
            try:
                with op.open(req,timeout=12) as native:
                    if native.status!=200:return None
                    content_type=native.headers.get('Content-Type','');raw=native.read(1024*1024)
            except urllib.error.HTTPError:return None
            if content_type.lower().startswith('multipart/form-data'):
                # Same protocol as packages/dsh_client binary_response.dart:
                # metadata envelope + explicitly named binary attachment.
                mime=email.parser.BytesParser(policy=email.policy.default).parsebytes(('Content-Type: '+content_type+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+raw)
                parts={x.get_param('name',header='Content-Disposition'):x.get_payload(decode=True) for x in mime.iter_parts()}
                message=json.loads(parts.pop('metadata'));result=message.get('result',{})
                if message.get('rpcId')!=rpc_id or result.get('ok') is not True:return None
                attachment=message.get('attachments',[])
                if len(attachment)!=1 or attachment[0].get('codec')!='bytes' or attachment[0].get('path')!=['data'] or result.get('value',{}).get('data') is not None:return None
                return parts.get(attachment[0].get('part')) if len(parts)==1 else None
            message=json.loads(raw);result=message.get('result',{})
            if message.get('rpcId')!=rpc_id or result.get('ok') is not True:return None
            data=result.get('value',{}).get('data')
            if isinstance(data,str):return base64.b64decode(data)
            if isinstance(data,list):return bytes(data)
            return None
        got=native_bytes(prep['work']['sessionId'])
        check('actual native preview transport reads exact Work scope bytes and SHA, not original Chat cwd',got==file.read_bytes() and hashlib.sha256(got).hexdigest()==expected[0]['sha256'] and native_bytes(sid_prepare)!=got)
        original=file.read_bytes()
        file.write_bytes(b'X'*len(original))
        changed=exact_prep()
        details['preparationGetFixtures']['modified']=prepared_projection(changed)
        details['preparationActualReplay']['modified']=changed
        check('same-size changed prepared file immediately unverified with no openable card',changed.get('preparationDeliveryState')=='unverified' and changed.get('preparedDeliverables')==[])
        file.write_bytes(original)
        saved=file.with_name('internal-retest-original.md');file.rename(saved);file.symlink_to(saved)
        linked=exact_prep()
        check('actual symlink alias is refused even when target bytes/hash match',linked.get('preparationDeliveryState')=='unverified' and linked.get('preparedDeliverables')==[])
        file.unlink();saved.rename(file)
        check('restoring exact original file makes verified projection readable',exact_prep().get('preparedDeliverables')==expected)
        physical=next(g for g in budget_state()['grants'] if g['id']==active_growth['id'])['callsToday']-before_growth_physical
        recs=[r for r in lines('main.jsonl')[before_main:] if r.get('kind') in ('proactiveIdea','proactiveWork','proactiveReview')]
        check("actual physical preparation requests use exact owner's existing independent growth grant, not another provider or duplicate",physical==len(recs)==5 and len([r for r in recs if r['kind']=='proactiveIdea'])==1 and len([r for r in recs if r['kind']=='proactiveWork'])==3 and len([r for r in recs if r['kind']=='proactiveReview'])==1 and all(r.get('model')==route_selection['model'] for r in recs),{'chargedSyntheticCalls':physical,'requests':[r['kind'] for r in recs]})
        # Restart and revisit the same scheduled wake. No duplicate source Work,
        # no extra provider request; ordinary Ideas remains off.
        before_replay_main=len([r for r in lines('main.jsonl') if r.get('kind') in ('proactiveIdea','proactiveWork','proactiveReview')])
        accelerate_existing_slot(refresh=True)
        status,_=request(root_url+'/schedule/tick',{})
        time.sleep(.4)
        check('host restart and due recheck never repeat the handled need or consume preparation calls',status==200 and len(preparations())==1 and source_prep()['taskId']==prep['taskId'] and len([r for r in lines('main.jsonl') if r.get('kind') in ('proactiveIdea','proactiveWork','proactiveReview')])==before_replay_main and next(g for g in budget_state()['grants'] if g['id']==active_growth['id'])['callsToday']-before_growth_physical==physical)
        check('cold host GET restores same verified prep card and original report anchor',exact_prep().get('preparedDeliverables')==expected and exact_prep().get('reportMessageId')==prep.get('deliveredMessageId'))
        if a.prepared_delivery_only:
            # Accelerate only the disposable synthetic grant clock at a
            # stopped host; preserve all original ledger bytes, real calls,
            # input evidence and file. This tests expiry in the actual host
            # authorization logic, not a fake GET response.
            stop(host)
            ledger=root/'owner-budget/state.json';original_ledger=ledger.read_bytes()
            expired_doc=json.loads(original_ledger)
            grant_row=next(g for g in expired_doc['grants'] if g['id']==active_growth['id'])
            grant_row['expiresAt']=int(time.time()*1000)-1
            ledger.write_text(json.dumps(expired_doc));start()
            expired=exact_prep()
            details['preparationGetFixtures']['expired']=prepared_projection(expired)
            details['preparationActualReplay']['expired']=expired
            check('actual expired model-purpose grant blocks prepared card without changing the original file/owner report',next(g for g in budget_state()['grants'] if g['id']==active_growth['id'])['status']=='expired' and expired.get('preparationDeliveryState')=='revoked' and expired.get('preparedDeliverables')==[] and file.is_file() and expired.get('reportMessageId')==prep.get('deliveredMessageId'))
            stop(host);ledger.write_bytes(original_ledger);start()
            check('restored synthetic clock fixture reopens the same lawful card without new Work or provider calls',exact_prep().get('preparedDeliverables')==expected and len(preparations())==1 and len([r for r in lines('main.jsonl') if r.get('kind') in ('proactiveIdea','proactiveWork','proactiveReview')])==before_replay_main)
        # Actual owner chooses implementation in the SAME original Chat. A
        # native direct permitted write is distinct from autonomous preparation.
        manual_text='我确认现在开始实施测试，请在当前测试工作区创建 manual-confirmed.md 作为我的明确同意记录。不要运行脚本。'
        _,_,manual_result=scoped_turn('dsh-go-companion',manual_text,sid_prepare)
        manual=ordinary/'manual-confirmed.md'
        check('owner explicit new original Chat turn can use real native Work-equivalent tool; preparation never pre-authorized it',manual.is_file() and 'OWNER_EXPLICIT_MANUAL_IMPLEMENTATION_FIXTURE' in manual.read_text() and 'manual-confirmed.md' not in original_workspace and any(e.get('type')=='tool/call' and e.get('toolName')=='write' for e in manual_result.get('events',[])))
        # Source owner now resolves the concern; no stale preparation authority.
        need_round('旧截图我已经自己整理好了，不用再准备。')
        check('actual owner natural resolution removes exact preparation source permission',not need_probe('verify',origin)['ok'])
        revoked=exact_prep()
        details['preparationGetFixtures']['revoked']=prepared_projection(revoked)
        details['preparationActualReplay']['revoked']=revoked
        check('resolved/revoked exact owner source exposes no prepared card, historical report stays anchored',revoked.get('preparationDeliveryState')=='revoked' and revoked.get('preparedDeliverables')==[] and revoked.get('reportMessageId')==prep.get('deliveredMessageId'))
        status,off=request(root_url+'/schedule',{'proactivePreparation':{'enabled':False,'expectedVersion':1}},method='PUT')
        check('actual owner disables standing preparation; old policy version cannot renew by restarting',status==200 and off['schedule']['proactivePreparation']=={'enabled':False,'version':2})
        stop(host);start()
        check('cold host retains revoked prepared projection without deleting original file or report',exact_prep().get('preparationDeliveryState')=='revoked' and exact_prep().get('preparedDeliverables')==[] and file.is_file())
        check('native persisted disabled policy and one isolated result survive host restart, ordinary manual file remains',request(root_url+'/schedule')[1]['schedule']['proactivePreparation']['enabled'] is False and len(preparations())==1 and manual.is_file() and file.is_file())
    check('only loopback synthetic model route used',all(q.get('model')=='synthetic-independent' and q.get('authOk') for q in lines('aux.jsonl')))

finally:
    for q in reversed(procs):stop(q)
    a.output.parent.mkdir(parents=True,exist_ok=True)
    a.output.write_text(json.dumps({'engine':'0.3.0-rc.4','package':'2.0.16-beta.1','syntheticLoopbackOnly':True,'production':False,'actualOwnerBudget':bool(a.owner_budget),'checks':checks,'details':details},ensure_ascii=False,indent=2)+'\n')
    if a.keep_lab: print('LAB '+str(root),flush=True)
    else:shutil.rmtree(root,ignore_errors=True)

if not all(x['ok'] for x in checks): raise SystemExit(1)
