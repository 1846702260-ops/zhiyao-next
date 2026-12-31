"""Run against an isolated official DSH binary with only synthetic local files."""
import base64
import http.cookiejar
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

node, entry = map(lambda p: Path(p).resolve(), sys.argv[1:])
here = Path(__file__).resolve().parent
encode = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
with tempfile.TemporaryDirectory() as temp:
    home = Path(temp)
    for n in ('a','b','fixed'):
        (home/n).mkdir()
    for n in ('alpha.txt','beta.txt'):
        (home/'fixed'/n).write_text('synthetic only')
    subprocess.run([str(node),'--input-type=module','-e',
        f'import {{initializeHermesSyntheticLedger as init}} from {json.dumps((here/"ledger.mjs").as_uri())}; init(process.argv[1]);',
        str(home/'ledger.sqlite')],check=True)
    wrapper = home/'fixture.mjs'
    wrapper.write_text(f"""import fs from 'node:fs';
import * as plugin from {json.dumps((here/'host.mjs').as_uri())};
export const name='lab-enrollment-fixture';
export const inject=['webServer','jobs'];
export function apply(ctx) {{
 const grant=process.env.HOME + '/grant.json';
 const timer=setInterval(()=>{{
  if(!fs.existsSync(grant))return;
  clearInterval(timer);
  const config=JSON.parse(fs.readFileSync(grant,'utf8'));
  plugin.apply(ctx,config);
  const probe=setInterval(()=>{{
   const pending=process.env.HOME+'/jobs.request';
   if(!fs.existsSync(pending))return;
   const owners=JSON.parse(fs.readFileSync(pending,'utf8'));
   fs.unlinkSync(pending);
   const lists=owners.map(owner=>ctx.jobs.list(owner).map(job=>({{id:job.id,status:job.status}})));
   fs.writeFileSync(process.env.HOME+'/jobs.temp',JSON.stringify(lists));
   fs.renameSync(process.env.HOME+'/jobs.temp',process.env.HOME+'/jobs.result');
  }},20);
  ctx.on('dispose',()=>clearInterval(probe));
  fs.writeFileSync(process.env.HOME + '/ready',String(process.pid));
 }},20);
 ctx.on('dispose',()=>clearInterval(timer));
}}
""")
    (home/'patch.yml').write_text(f'- insert:\n    - id: zhiyao-approval-fixture\n      name: {wrapper}\n')
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port=s.getsockname()[1]
    origin=f'http://127.0.0.1:{port}'
    env={'PATH':str(node.parent)+':/usr/bin:/bin','HOME':temp,'DSH_HOME':str(home/'.dsh'),
         'XDG_CONFIG_HOME':str(home/'.config'),'XDG_CACHE_HOME':str(home/'.cache'),
         'XDG_DATA_HOME':str(home/'.local/share'),'TMPDIR':temp,'LANG':'C.UTF-8','NO_PROXY':'*'}
    log=home/'boot.log'
    with log.open('wb') as fd:
        p=subprocess.Popen([str(node),'--max-old-space-size=256',str(entry),'web','--patch',str(home/'patch.yml'),
            '--host','127.0.0.1','--port',str(port),'--no-open'],cwd=home,env=env,stdout=fd,stderr=subprocess.STDOUT)
    try:
        jar=http.cookiejar.CookieJar()
        client=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(jar))
        anon=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(100):
            if p.poll() is not None: raise RuntimeError('DSH died on start')
            m=re.search(re.escape(origin)+r'/\?token=[A-Za-z0-9._~%+-]+',log.read_text(errors='replace'))
            if m:break
            time.sleep(.2)
        assert m
        with client.open(m.group(0),timeout=8) as resp: assert resp.status==200
        def call(method,args,opener=client):
            rpcId=str(uuid.uuid4())
            data=json.dumps({'type':'client-request','rpcId':rpcId,'method':method,'payload':{'args':args}}).encode()
            req=urllib.request.Request(origin+'/api/'+method,data=data,
                headers={'Content-Type':'application/json','Origin':origin},method='POST')
            try:
                with opener.open(req,timeout=8) as r:
                    reply=json.load(r)
                    assert reply.get('rpcId')==rpcId, reply
                    assert reply['result']['ok'], reply['result']
                    return r.status,reply['result']['value']
            except urllib.error.HTTPError as ex:
                return ex.code,None
        a,b=[call('session/create',{'request':{'cwd':str(home/room)}})[1]['sessionId'] for room in ['a','b']]
        phone=Ed25519PrivateKey.generate()
        rogue=Ed25519PrivateKey.generate()
        public=encode(phone.public_key().public_bytes_raw())
        scope=dict(protocol='zhiyao.hermes-dispatch/v1',hostId='isolated-dsh',sessionId=a,connectionId='test-phone',generation=1)
        grant=dict(enabled=True,hostId=scope['hostId'],sessionId=a,taskId='fixed-task-1',publicKey=public,
                   ledgerPath=str(home/'ledger.sqlite'),fixturePath=str(home/'fixed'))
        (home/'grant.tmp').write_text(json.dumps(grant))
        (home/'grant.tmp').rename(home/'grant.json')
        for _ in range(80):
            if (home/'ready').exists():break
            assert p.poll() is None,'test host plugin died'
            time.sleep(.1)
        assert (home/'ready').read_text()==str(p.pid)
        caps, approve='zhiyaoHermes/capabilities','zhiyaoHermes/approveSyntheticReadonly'
        assert call(caps,scope,anon)[0]==401
        assert call(caps,scope|{'sessionId':b})[0]==403
        status, proposal=call(caps,scope)
        assert status==200 and proposal['capabilities']['humanConfirmationRequired'] is True
        def signed(c,private=phone):
            payload=json.dumps([c[k] for k in ('protocol',)]+['approveSyntheticReadonly']+
                [c[k] for k in ('hostId','sessionId','connectionId','generation')]+['synthetic-readonly-list',c['taskId'],c['nonce']],
                separators=(',',':')).encode()
            return scope|dict(taskKind='synthetic-readonly-list',taskId=c['taskId'],nonce=c['nonce'],signature=encode(private.sign(payload)))
        assert call(approve,scope)[0]==403
        assert call(approve,signed(proposal,rogue))[0]==403
        assert call(approve,signed(proposal)|{'generation':2})[0]==403
        assert call(approve,signed(proposal),anon)[0]==401
        def lists():
            request=home/'jobs.request'
            result=home/'jobs.result'
            (home/'jobs-in.tmp').write_text(json.dumps([a,b]))
            (home/'jobs-in.tmp').rename(request)
            for _ in range(80):
                if result.exists():
                    value=json.loads(result.read_text())
                    result.unlink()
                    return value
                time.sleep(.025)
            raise RuntimeError('job snapshot unavailable')
        assert lists()==[[],[]]
        dart=os.getenv("ZY_DART")
        if dart:
            app=here.parents[1]/"app"
            data=dict(url=m.group(0), seed=base64.urlsafe_b64encode(phone.private_bytes_raw()).decode(),
                      sessionId=a, hostId=scope["hostId"])
            result=subprocess.run([dart, "--packages="+str(app/".dart_tool/package_config.json"),
                str(app/"tool/hermes_readonly_native_probe.dart")], cwd=app, text=True,
                input=json.dumps(data)+"\n", capture_output=True, timeout=80)
            assert result.returncode==0,(result.stderr[-2400:],result.stdout[-300:])
            receipt=json.loads(result.stdout.strip().splitlines()[-1])
            assert receipt["pass"] and receipt["status"]=="completed"
            print("PASS real Dart DSH carrier -> device signature -> DSH host -> official followJob -> app receipt wire")
        else:
            status,receipt=call(approve,signed(proposal))
            assert status==200 and receipt['accepted'] and receipt['owner']==a
            assert call(approve,signed(proposal))[0]==403
        second=call(caps,scope)[1]
        assert call(approve,signed(second))[0]==409
        for _ in range(30):
            jobs,other=lists()
            if jobs and jobs[0]['status']=='completed': break
            time.sleep(.1)
        assert len(jobs)==1 and jobs[0]['id']==receipt['jobId'] and jobs[0]['status']=='completed'
        assert other==[]
        print('PASS official DSH HTTP + distinct Ed25519 device signature -> 1 fixed job; anonymous, wrong key, scope, replay, duplicate, other session denied')
    finally:
        if p.poll() is None:
            p.terminate()
            try:p.wait(6)
            except subprocess.TimeoutExpired:p.kill();p.wait()
