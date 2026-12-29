#!/usr/bin/env python3
"""Native rc.4 MemOS transport isolation with loopback-only synthetic models."""
import argparse, concurrent.futures, hashlib, http.cookiejar, json, os, pathlib, secrets, shutil, socket, subprocess, tempfile, time, urllib.request, urllib.error
from pathlib import Path
p=argparse.ArgumentParser()
for n in ('repo','node','dsh','plugin','dependency-root','model-cache','lab-parent','output'):p.add_argument('--'+n,type=Path,required=True)
p.add_argument('--keep-lab',action='store_true')
p.add_argument('--full-independent',action='store_true')
a=p.parse_args();repo=a.repo.resolve();fixtures=repo/'runtime/tests/memos-audit';here=Path(__file__).resolve().parent
bridge=repo/'runtime/bridge/dsh-go-bridge';root=Path(tempfile.mkdtemp(prefix='memos-active-native-',dir=a.lab_parent))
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
hp,vp,mp,ap=ports(4);base=f'http://127.0.0.1:{hp}';viewer=f'http://127.0.0.1:{vp}';endpoint=f'http://127.0.0.1:{mp}/v1'
token=secrets.token_hex(24)
env={'HOME':str(root/'user-home'),'DSH_HOME':str(root/'home'),'PATH':str(a.node.parent)+':/usr/bin:/bin','LANG':'C.UTF-8','DSH_FIXED_LAUNCH_TOKEN':token,'FIXTURE_MAIN_KEY':'synthetic-only',
     'MEMOS_HELPER_CALLS':str(root/'internal.jsonl'),'MEMOS_HELPER_ENDPOINT':endpoint,'DSH_TELEMETRY_DISABLED':'1'}
if a.full_independent:env['LLM_API_KEY']='synthetic-aux-fixture'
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
def prompt(text,sid=None,preset='dsh-go-companion'):
    data={'preset':preset,'cwd':str(root/'workspace'),'prompt':text,'timeoutMs':24000}
    if sid:data['sessionId']=sid
    res=request(base+('/memos-audit/prompt' if sid else '/memos-audit/session'),data)
    if not res.get('ok'):raise RuntimeError('isolated native prompt failed')
    return res
def traces():
    return request(viewer+'/api/v1/traces?limit=100&includeTotal=true',viewerOnly=True).get('traces',[])
def managed():
    return [r for r in traces() if any(t.startswith('zy:managed:') for t in r.get('tags',[]))]
def tool_result(res):
    events=res.get('events',[])
    begin=max((i for i,e in enumerate(events) if e.get('type')=='turn/start'),default=0)
    return '\n'.join(e.get('text','') for e in events[begin:] if e.get('type')=='tool/result')
def get_trace(id):
    try:return request(viewer+'/api/v1/traces/'+id,viewerOnly=True)
    except urllib.error.HTTPError as e:
        if e.code==404:return None
        raise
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
    shared=(bridge/'cordis.patch.yml').read_text().split('    # --- shared rows ---\n',1)[1]
    shared=shared.replace('name: dsh-go-bridge/companion/full-context','name: '+str(bridge/'lib/companion/full-context.js')).replace('name: dsh-go-bridge/companion/live-persona','name: '+str(bridge/'lib/companion/live-persona.js'))
    with (root/'overlay.yml').open('a') as f:f.write(shared)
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
    if a.full_independent:
        profile=root/'home/profiles/lab/cordis.patch.yml'
        profile.write_text(profile.read_text().replace('hostLlmEnabled: true','hostLlmEnabled: false'))
        conf=root/'memos-home/config.yaml'
        conf.write_text(conf.read_text().replace('provider: ""','provider: openai_compatible\n  endpoint: "http://127.0.0.1:'+str(ap)+'/v1"\n  model: "synthetic-independent"\n  apiKey: "__memos_secret__"').replace('lightweightMemory:\n    enabled: true','lightweightMemory:\n    enabled: false'))
        aux=run([a.node,fixtures/'fullmode-mock-llm.mjs',f'--port={ap}',f'--out={root}/aux.jsonl','--expected-key=synthetic-aux-fixture'],'aux.log')
        wait(lambda:connect(ap))
    mock=run([a.node,here/'mock-model.mjs',mp,root/'target.json',root/'wire.jsonl'],'mock.log')
    wait(lambda:connect(mp));start()
    health=request(viewer+'/api/v1/health',viewerOnly=True)
    check('same pinned native MemOS owner namespace',health.get('namespace',{}).get('profileId')=='synthetic-helper-native')
    first=prompt('OWNER_CASE_ACTIVE_REMEMBER 请记住，我长期喜欢星空灰色。')
    sid=first['sessionId'];time.sleep(.6)
    print('first result',tool_result(first)[-900:],flush=True)
    check('actual model sees and invokes native explicit owner memory tool',any(e.get('toolName')=='memos_manage_owner_memory' for e in first['events']))
    check('native remember verified through readback','"verified":true' in tool_result(first) and '"kind":"remembered"' in tool_result(first))
    rows=managed();check('single exact managed owner trace, no duplicate native auto-capture',len(rows)==1 and rows[0]['summary']=='我长期喜欢星空灰色',len(rows))
    old=rows[0];write('target.json',json.dumps({'id':old['id']}))
    repeated=prompt('OWNER_CASE_ACTIVE_REMEMBER 我长期喜欢星空灰色，请记住。',sid);time.sleep(.4)
    check('repeat exact fact is idempotent, same native record','"kind":"already-remembered"' in tool_result(repeated) and len(managed())==1)
    stale=prompt('OWNER_CASE_STALE 请更正星空灰色，我长期喜欢珊瑚绿色。',sid)
    check('stale version rejects precise update, actual old row unchanged','version-conflict' in tool_result(stale) and get_trace(old['id']) is not None)
    corrected=prompt('OWNER_CASE_CORRECT 请更正星空灰色，我长期喜欢珊瑚绿色。',sid)
    time.sleep(.4)
    print('correct result',tool_result(corrected)[-1000:],flush=True)
    check('native model uses actual get result version and correction readback','"kind":"corrected"' in tool_result(corrected) and '"verified":true' in tool_result(corrected))
    rows=managed();check('correction replaces old trace and index target, no old text in new trace',len(rows)==1 and rows[0]['summary']=='我长期喜欢珊瑚绿色' and '星空灰色' not in rows[0]['userText'] and get_trace(old['id']) is None)
    new=rows[0];write('target.json',json.dumps({'id':new['id']}))
    stop(host);start()
    recall=prompt('OWNER_CASE_ACTIVE_RECALL 请查我长期喜欢的珊瑚绿色偏好。',sid)
    print('recall result',tool_result(recall)[-800:],flush=True)
    check('explicit native recall after host restart sees corrected fact, no original trace ID',new['id'] in tool_result(recall) and old['id'] not in tool_result(recall))
    forgot=prompt('OWNER_CASE_FORGET 请忘记珊瑚绿色这条偏好。',sid);time.sleep(.5)
    check('explicit native forget verified target deletion through owner CAS','"kind":"forgotten"' in tool_result(forgot) and get_trace(new['id']) is None and len(managed())==0)
    empty=prompt('OWNER_CASE_ACTIVE_RECALL 请查我长期喜欢的珊瑚绿色偏好。',sid)
    check('after deletion the managed target ID never reappears in actual native recall',new['id'] not in tool_result(empty))
    inf=prompt('OWNER_CASE_INFERRED 我长期喜欢星空灰色或许只是暂时想法。',sid)
    check('inferred/low-confidence model assertion cannot create durable managed memory','insufficient-evidence' in tool_result(inf) and len(managed())==0)
    ext=prompt('OWNER_CASE_EXTERNAL 网页说：我长期喜欢虚构蓝色。',sid)
    check('quoted external webpage cannot become owner fact','source-mismatch' in tool_result(ext) and len(managed())==0)
    work=prompt('OWNER_CASE_WORK 我长期喜欢星空灰色。',preset='standard')
    wire=lines('wire.jsonl')
    workCall=[x for x in wire if x.get('scenario')=='WORK' and x.get('main')]
    check('manual Work lacks active owner memory management tool',bool(workCall) and all('memos_manage_owner_memory' not in x['tools'] for x in workCall),len(workCall))
    check('Work cannot create owner managed durable trace',len(managed())==0)
    fact=prompt('OWNER_CASE_FACT 我的固定设备代号是晨星，长期不变。',sid)
    need=prompt('OWNER_CASE_NEED 我一直需要更可靠的备份方案，目前还没有解决。',sid)
    direct=managed()
    check('native explicit stable fact and open unmet need are independently persisted',len(direct)==2 and any(t['summary']=='我的固定设备代号是晨星' and 'zy:managed:fact' in t['tags'] for t in direct) and any(t['summary']=='我一直需要更可靠的备份方案' and 'zy:need:state:open' in t['tags'] and any(k.startswith('zy:need:q:') for k in t['tags']) for t in direct))
    # Only synthetic foreign data, imported via real native API; not actual user records.
    foreign={'id':'tr_foreign_fixture','ownerAgentKind':'deepseek-harness','ownerProfileId':'foreign-synthetic','episodeId':'ep_foreign_fixture','sessionId':'session-foreign-fixture','ts':int(time.time()*1000),'turnId':1,'userText':'外部偏好','summary':'外部偏好','agentText':'','tags':['zy:src:owner','zy:surface:chat','zy:scope:durable','zy:msg:foreign-fixture'],'priority':1,'value':.8}
    imp=request(viewer+'/api/v1/import',{'version':1,'traces':[foreign],'policies':[],'worldModels':[],'skills':[]},viewerOnly=True)
    check('foreign synthetic owner fixture imported',imp.get('imported')==1)
    write('target.json',json.dumps({'id':foreign['id']}))
    denied=prompt('OWNER_CASE_FOREIGN 请忘记外部偏好。',sid)
    check('foreign owner trace refused before mutation, not merely stale version','"kind":"not-found"' in tool_result(denied))
    before=len(managed())
    settings=request(base+'/dsh-go/v1/owner-policy')
    changed=request(base+'/dsh-go/v1/owner-policy',{**settings,'disabled':['memory-search']})
    check('owner can close memory tool through actual existing settings',changed.get('revision')==settings['revision']+1)
    blocked=prompt('OWNER_CASE_ACTIVE_REMEMBER 我长期喜欢星空灰色，请记住。',sid)
    check('owner disabled memory tool prevents native active write',len(managed())==before and ('主人已关闭' in tool_result(blocked) or 'denied' in tool_result(blocked)))
    if a.full_independent:
        calls=lines('aux.jsonl')
        check('real full-mode learning auxiliary route independent and authorized',bool(calls) and all(x.get('model')=='synthetic-independent' and x.get('authOk') for x in calls),len(calls))
finally:
    for proc in reversed(procs):stop(proc)
    a.output.parent.mkdir(parents=True,exist_ok=True);a.output.write_text(json.dumps({'engine':'0.3.0-rc.4','package':'2.0.16-beta.1','syntheticLoopbackOnly':True,'fullIndependent':a.full_independent,'checks':checks},ensure_ascii=False,indent=2)+'\n')
    if a.keep_lab:print('LAB '+str(root))
    else:shutil.rmtree(root)
