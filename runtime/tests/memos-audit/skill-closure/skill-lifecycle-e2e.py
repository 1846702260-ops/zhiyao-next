#!/usr/bin/env python3
"""Synthetic real-rc.4 MemOS lifecycle audit. Never reads production DB/config.
Only launches isolated HOME/DSH_HOME and loopback fixture models; no paid calls.
Use original E driver and mock files via --fixtures. Outputs synthetic JSON only.
"""
import argparse, contextlib, hashlib, http.cookiejar, json, os, pathlib, secrets, shutil, socket, sqlite3, subprocess, tempfile, time, urllib.error, urllib.request
from pathlib import Path

args = argparse.ArgumentParser(description=__doc__)
for flag in ("node", "dsh", "plugin", "dependency-root", "model-cache", "fixtures", "output", "lab-parent"):
    args.add_argument("--" + flag, type=Path, required=True)
args.add_argument("--patched-dist", type=Path, help="Optional built dist overlay, same package version; omit for baseline reproduction.")
args.add_argument("--zy-bridge",type=Path,help="Real isolated DSH bridge for mandatory owner/native Work provenance classification.")
args.add_argument("--rollback-plugin",type=Path,help="Optional prior verified runtime; checks readback on a harmless synthetic database without tombstones.")
args.add_argument("--keep-lab", action="store_true")
cfg = args.parse_args()
cfg.output.mkdir(parents=True, exist_ok=True); cfg.lab_parent.mkdir(parents=True,exist_ok=True)
root = Path(tempfile.mkdtemp(prefix="memos-native-skill-", dir=cfg.lab_parent))
root.chmod(0o700)
proc = []
hostproc = None
hostlogs = []
checks = []
result = {"package": json.loads((cfg.plugin / "package.json").read_text())["version"], "dshVersion": json.loads((cfg.dsh.parent.parent/"package.json").read_text())["version"], "patched": bool(cfg.patched_dist), "checks": checks, "snapshots": {}, "syntheticLoopbackOnly": True}

def check(name, ok, detail=None):
    item={"name":name,"ok":bool(ok),"detail":detail}
    checks.append(item); print(("PASS" if ok else "FAIL")+" "+name, flush=True)

def eventually(fn, timeout=15, sleep=.1):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        try:
            value=fn()
            if value: return value
        except (OSError,sqlite3.OperationalError,urllib.error.URLError): pass
        time.sleep(sleep)
    raise RuntimeError("wait timed out")

def ports(n):
    sockets = [socket.socket() for _ in range(n)]
    try:
        for s in sockets: s.bind(("127.0.0.1", 0))
        return [s.getsockname()[1] for s in sockets]
    finally:
        for s in sockets:s.close()

hport,vport,mport,aport=ports(4)
base=f"http://127.0.0.1:{hport}"; viewer=f"http://127.0.0.1:{vport}"
token=secrets.token_hex(32)
def write(rel,content):
    p=root/rel; p.parent.mkdir(parents=True,exist_ok=True); p.write_text(content); return p
def cleanenv():
    return {"HOME":str(root/"user-home"),"PATH":str(cfg.node.parent)+":/usr/bin:/bin","LANG":"C.UTF-8","DSH_HOME":str(root/"home"),"DSH_FIXED_LAUNCH_TOKEN":token,"FIXTURE_MAIN_KEY":"synthetic-main-fixture","LLM_API_KEY":"synthetic-aux-fixture","HF_HUB_OFFLINE":"1"}
def launch(argv, name):
    with open(root/name,"wb") as log:
        p=subprocess.Popen([str(x) for x in argv],cwd=root/"workspace",env=cleanenv(),stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True)
    proc.append(p); return p
def stop(p, crash=False):
    if p and p.poll() is None:
        p.kill() if crash else p.terminate()
        try:p.wait(timeout=6)
        except subprocess.TimeoutExpired:p.kill();p.wait(timeout=3)
def assure_ready(p, fn):
    def try_ready():
        if p.poll() is not None: raise RuntimeError("fixture exited code "+str(p.returncode))
        return fn()
    return eventually(try_ready,timeout=25)
def connect(port):
    with socket.create_connection(("127.0.0.1",port),timeout=.3):return True

op=None
def start_host():
    global hostproc,op
    name=f"host-{len(hostlogs)}.log"; hostlogs.append(root/name)
    hostproc=launch([cfg.node,cfg.dsh,"--profile","lab","--patch",root/"overlay.yml","--no-open","--host","127.0.0.1","--port",str(hport)],name)
    assure_ready(hostproc,lambda:("dsh web:" in hostlogs[-1].read_text()) and connect(hport) and connect(vport))
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    eventually(lambda: login_ready(op), timeout=8)
    health=api(viewer+"/api/v1/health")
    assert health["namespace"]["profileId"]=="astra-skill-audit" and health["llm"]["model"]=="synthetic-independent"
    return health

def login_ready(client):
    try:
        with client.open(base+"/?token="+token,timeout=3) as response:return response.status==200
    except urllib.error.HTTPError as e:
        if e.code in (401,403):return False
        raise

def api(url,body=None):
    hd={"Accept":"application/json"}
    if body is not None:hd.update({"Content-Type":"application/json","Origin":base,"Sec-Fetch-Site":"same-origin"})
    req=urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(),headers=hd)
    with op.open(req,timeout=25) as r:return json.load(r)

def turn(marker, duplicate=False):
    prompt=f"[[AUDIT_MAIN:{marker}]] 执行合成任务的读取检查和汇总，按步骤验证合成输出。"
    if duplicate:prompt += " [[AUDIT_DOUBLE_SKILL]]"
    d=api(base+"/memos-audit/session",{"preset":"standard","cwd":str(root/"workspace"),"prompt":prompt,"timeoutMs":18000})
    assert d["ok"]
    session=d["sessionId"]
    rows=eventually(lambda:rows_sql("select id,episode_id,session_id,turn_id,tool_calls_json from traces where session_id=?",(session,)))
    calls=[{"id":x.get("toolCallId"),"name":x.get("toolName")} for x in d["events"] if x["type"]=="tool/call"]
    return {"session":session,"durationMs":d["durationMs"],"calls":calls,"traceRows":[{k:v for k,v in r.items() if k!="tool_calls_json"}|{"traceToolIds":[t.get("toolCallId") or t.get("callId") for t in json.loads(r["tool_calls_json"] or "[]") if t.get("name")=="memos_skill_get"]} for r in rows]}

def rows_sql(q,params=()):
    path=root/"memos-home/data/memos.db"
    with contextlib.closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True)) as conn:
        conn.row_factory=sqlite3.Row; return [dict(x) for x in conn.execute(q,params)]

def snapshot():
    skills=rows_sql("select id,status,version,eta,trials_attempted,trials_passed,usage_count,owner_profile_id,invocation_guide,procedure_json from skills order by id")
    for row in skills:
        row["guideSha256"]=hashlib.sha256(row.pop("invocation_guide").encode()).hexdigest()
        procedure=json.loads(row.pop("procedure_json") or "{}")
        procedure={k:v for k,v in procedure.items() if not k.startswith("_memos")}
        row["procedureSha256"]=hashlib.sha256(json.dumps(procedure,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    trials=rows_sql("select skill_id,episode_id,session_id,turn_id,tool_call_id,status,owner_profile_id,evidence_json from skill_trials order by created_at,id")
    for row in trials:
        evidence=json.loads(row.pop("evidence_json") or "{}")
        row["evidence"]={k:evidence.get(k) for k in ("source","skillVersion","episodeId","rTask")}
    return {"skills":skills,
      "trials":trials,
      "episodes":rows_sql("select id,session_id,status,r_task from episodes order by started_at,id"),
      "policies":rows_sql("select id,status,support,gain from policies order by id"),"worldModels": rows_sql("select count(*) n from world_model")[0]["n"],"traceCount":rows_sql("select count(*) n from traces")[0]["n"]}

def lines(name):
    f=root/name
    return [json.loads(s) for s in f.read_text().splitlines() if s] if f.exists() else []
def recovered_wait():
    return eventually(lambda:"init.background_recovery_finished" in hostlogs[-1].read_text(),timeout=20)
def recover():
    before=len(lines("main.jsonl"))
    stoppid=hostproc.pid
    stop(hostproc, crash=True)
    start_host()
    recovered_wait()
    check("real startup recovery made no host model calls",len(lines("main.jsonl"))==before,{"before":before,"after":len(lines("main.jsonl"))})
    return snapshot()
def unchanged_restart():
    before=snapshot(); main=len(lines("main.jsonl")); aux=len(lines("aux.jsonl"))
    stop(hostproc, crash=True); start_host();time.sleep(1)
    after=snapshot()
    check("restart does not re-resolve closed trial or duplicate learning",after==before and len(lines("main.jsonl"))==main and len(lines("aux.jsonl"))==aux,{"main":[main,len(lines("main.jsonl"))],"aux":[aux,len(lines("aux.jsonl"))],"snapshotEqual":after==before})

try:
    for part in ["user-home","workspace","memos-home","home/profiles/lab/node_modules/@memtensor","fixtures","models-cache"]:
        (root/part).mkdir(parents=True,exist_ok=True)
    dsh_version=result["dshVersion"]; assert dsh_version=="0.3.0-rc.4",dsh_version
    assert result["package"]=="2.0.16-beta.1"
    destination=root/"home/profiles/lab/node_modules/@memtensor/memos-local-plugin"
    shutil.copytree(cfg.plugin,destination,symlinks=True)
    if cfg.patched_dist:shutil.copytree(cfg.patched_dist,destination/"dist",dirs_exist_ok=True,symlinks=True)
    depdir=root/"home/profiles/lab/node_modules"
    for p in cfg.dependency_root.iterdir():
        if p.name.startswith(".") or p.name in ("@memtensor","@deepseek-ai") or p.name.startswith("dsh"):continue
        (depdir/p.name).symlink_to(p.resolve())
    (depdir/"@deepseek-ai").symlink_to(cfg.dsh.parent.parent.parent)
    # Use own copy of only cache model, avoiding external downloads and writes to original.
    shutil.copytree(cfg.model_cache/"Xenova",root/"models-cache/Xenova")
    for name in ("driver.mjs","fullmode-mock-llm.mjs","hostllm-mock-server.mjs"):
        shutil.copyfile(cfg.fixtures/name,root/"fixtures"/name)
    # Add test-only 2 distinct get calls in one model response (same actual native episode).
    f=root/"fixtures/hostllm-mock-server.mjs"; s=f.read_text()
    old="tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: 'memos_skill_get', arguments: JSON.stringify({ id: skillGetId }) } }]"
    new="tool_calls: (messageText.includes('[[AUDIT_DOUBLE_SKILL]]') ? [0, 1] : [0]).map(index => ({ index, id: `call_${Date.now()}_${index}`, type: 'function', function: { name: 'memos_skill_get', arguments: JSON.stringify({ id: skillGetId }) } }))"
    assert old in s
    f.write_text(s.replace(old,new))
    write("home/profiles/lab/package.json",json.dumps({"name":"lab","private":True,"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","@memtensor/memos-local-plugin"]}}}))
    write("home/profiles/lab/cordis.yml","[]\n")
    write("home/profiles/lab/cordis.patch.yml",f"""- id: agent-default-model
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
    profileId: astra-skill-audit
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
    write("overlay.yml",f"- insert:\n    - id: memos-audit-driver\n      name: {root}/fixtures/driver.mjs\n")
    if cfg.zy_bridge:
        bridge=cfg.zy_bridge.resolve(strict=True)
        with (root/"overlay.yml").open("a") as f:
            f.write(f"    - id: dsh-go-bridge\n      name: {bridge}/lib/index.js\n      config:\n        appExecHosts: true\n")
    write("memos-home/config.yaml",f"""version: 1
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
  endpoint: "http://127.0.0.1:{aport}/v1"
  model: "synthetic-independent"
  apiKey: "__memos_secret__"
  fallbackToHost: false
  temperature: 0
  timeoutMs: 3000
  maxRetries: 0
  maxTokens: 2048
algorithm:
  lightweightMemory:
    enabled: false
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
  level: debug
""")
    main=launch([cfg.node,root/"fixtures/hostllm-mock-server.mjs",f"--port={mport}",f"--out={root}/main.jsonl",f"--skill-get-file={root}/skill-id"],"main.log")
    aux=launch([cfg.node,root/"fixtures/fullmode-mock-llm.mjs",f"--port={aport}",f"--out={root}/aux.jsonl","--expected-key=synthetic-aux-fixture"],"aux.log")
    assure_ready(main,lambda:connect(mport)); assure_ready(aux,lambda:connect(aport))
    health=start_host();result["health"]={"agentKind":health["namespace"]["agentKind"],"profileId":health["namespace"]["profileId"],"provider":health["llm"]["provider"],"model":health["llm"]["model"]}
    seed=turn("SKILL_SEED"); result["seed"]=seed
    seeded=recover();result["snapshots"]["seed"]=seeded
    candidate=seeded["skills"][0];skill=candidate["id"]
    check("native full-mode recovery crystallized skill as candidate before trial",candidate["status"]=="candidate" and candidate["trials_attempted"]==0 and candidate["usage_count"]==0,candidate)
    write("skill-id",skill)
    result["firstTurn"]=first=turn("SKILL_TRIAL_ONE",duplicate=True)
    first_trials=rows_sql("select * from skill_trials where skill_id=?",(skill,))
    first_episodes={x["episode_id"] for x in first["traceRows"]}
    # Assert real calls and actual episode/namespace association, not mock assertions.
    matched=[t for t in first_trials if t["episode_id"] in first_episodes and t["session_id"] in {x["session_id"] for x in first["traceRows"]}]
    check("two real native calls in first turn",len(first["calls"])>=2 and all(x["name"]=="memos_skill_get" for x in first["calls"]),first)
    first_ids={x for t in first["traceRows"] for x in t["traceToolIds"]}
    check("first-turn trial bound once to real captured episode",len(matched)==1 and len(first_trials)==1 and matched[0]["owner_profile_id"]=="astra-skill-audit" and matched[0]["tool_call_id"] in first_ids and any(t["episode_id"]==matched[0]["episode_id"] and t["turn_id"]==matched[0]["turn_id"] and matched[0]["tool_call_id"] in t["traceToolIds"] for t in first["traceRows"]),{"firstEpisodes":list(first_episodes),"matchingTrials":len(matched),"trialCount":len(first_trials)})
    closed=recover();result["snapshots"]["firstReward"]=closed
    sk=next(x for x in closed["skills"] if x["id"]==skill)
    check("actual reward resolves first trial and promotes active without content drift",sk["status"]=="active" and sk["trials_attempted"]==1 and sk["trials_passed"]==1 and any(t["status"]=="pass" and t["episode_id"] in first_episodes for t in closed["trials"]),sk)
    first_version=sk["version"]; first_eta=sk["eta"]
    unchanged_restart()
    result["secondTurn"]=second=turn("SKILL_TRIAL_TWO")
    second_episodes={x["episode_id"] for x in second["traceRows"]}
    check("separate native tool turn captures distinct episode",not first_episodes.intersection(second_episodes) and len(second["calls"])==1,second)
    closed2=recover(); result["snapshots"]["secondReward"]=closed2
    sk2=next(x for x in closed2["skills"] if x["id"]==skill)
    check("same-content L2 stats update preserves active/version and counts real second feedback",sk2["status"]=="active" and sk2["version"]==first_version and sk2["trials_attempted"]==2 and sk2["trials_passed"]==2 and sk2["eta"]>=first_eta and len(closed2["trials"])==2 and any(t["episode_id"] in second_episodes and t["status"]=="pass" for t in closed2["trials"]),sk2)
    check("L2 support/gain updated while guide and procedure bytes stayed identical",closed["policies"][0]["support"]>seeded["policies"][0]["support"] and closed2["policies"][0]["support"]>closed["policies"][0]["support"] and closed2["policies"][0]["gain"]!=closed["policies"][0]["gain"] and sk2["guideSha256"]==sk["guideSha256"]==candidate["guideSha256"] and sk2["procedureSha256"]==sk["procedureSha256"]==candidate["procedureSha256"], {"policySnapshots":[seeded["policies"],closed["policies"],closed2["policies"]],"guide":sk2["guideSha256"],"procedure":sk2["procedureSha256"]})
    check("resolved evidence retains exact episode, native trace turn timestamp, skill version, real call and reward",all(t["evidence"]["episodeId"]==t["episode_id"] and t["evidence"]["skillVersion"]==first_version and t["evidence"]["rTask"]>=.5 and any(r["episode_id"]==t["episode_id"] and r["turn_id"]==t["turn_id"] and t["tool_call_id"] in r["traceToolIds"] for r in first["traceRows"]+second["traceRows"]) for t in closed2["trials"]),closed2["trials"])
    unchanged_restart()
    hosts=lines("main.jsonl");auxs=lines("aux.jsonl")
    result["routes"]={"hostCalls":len(hosts),"independentCalls":len(auxs),"hostModels":sorted({x["model"] for x in hosts}),"independentModels":sorted({x["model"] for x in auxs}),"ops":sorted({x["op"] for x in auxs})}
    check("all learning requests stayed on distinct independent fixture provider",all(x["model"]=="deepseek-v4.1-flash-plain" for x in hosts) and all(x["model"]=="synthetic-independent" and x["authOk"] for x in auxs),result["routes"])
    check("three native learning layers have readback rows, no fabricated learning inserts",len(closed2["policies"])>0 and closed2["worldModels"]>0 and len(closed2["skills"])>0,{"policies":len(closed2["policies"]),"worldModels":closed2["worldModels"],"skills":len(closed2["skills"])})
    if cfg.rollback_plugin:
        # This is solely a forward-schema/readability experiment on disposable
        # synthetic records. NEVER use old code for forgotten records.
        stop(hostproc)
        assert rows_sql("select count(*) n from zy_owner_forget")[0]["n"]==0
        snapshot_file=root/"snapshot-before-old-readback.sqlite"
        with contextlib.closing(sqlite3.connect(root/"memos-home/data/memos.db")) as src,contextlib.closing(sqlite3.connect(snapshot_file)) as dst:src.backup(dst)
        before=snapshot()
        (destination/"dist").rename(root/"new-runtime-before-rollback")
        shutil.copytree(cfg.rollback_plugin.resolve(strict=True)/"dist",destination/"dist",symlinks=True)
        # A clean previous runtime legitimately has no stale recovery event.
        # start_host() already checks native HTTP/namespace/independent configuration.
        start_host()
        check("prior runtime can reopen synthetic migrated DB without tombstones, retains immutable aggregate and SQLite integrity",snapshot()==before and rows_sql("pragma integrity_check")[0]["integrity_check"]=="ok" and snapshot_file.is_file())
except Exception as e:
    # Paths contain only synthetic local fixture, but don't expose private path or token.
    result["setupOrRuntimeError"]=type(e).__name__+": "+str(e).replace(str(root),"<isolated-lab>").replace(token,"<redacted>")
    print(result["setupOrRuntimeError"],flush=True)
finally:
    for p in reversed(proc):stop(p)
    result["allPassed"]=bool(checks) and all(x["ok"] for x in checks) and "setupOrRuntimeError" not in result
    log_patterns=("skill.trial","skill.run.done","init.background_recovery","episode.started","reward.done")
    result["nativeLogEvidence"]=[l.replace(str(root),"<isolated-lab>").replace(token,"<redacted>") for f in hostlogs if f.exists() for l in f.read_text().splitlines() if any(x in l for x in log_patterns)]
    result["runtimeFileHashes"]={str(p.relative_to(destination/"dist")):hashlib.sha256(p.read_bytes()).hexdigest() for p in [destination/"dist/adapters/deepseek-harness/tools.js",destination/"dist/adapters/deepseek-harness/bridge.js",destination/"dist/core/skill/skill.js",destination/"dist/core/pipeline/memory-core.js",destination/"dist/core/storage/repos/skills.js",destination/"dist/core/storage/repos/skill_trials.js",destination/"dist/core/skill/subscriber.js",destination/"dist/core/skill/eligibility.js",destination/"dist/core/skill/lifecycle.js",destination/"dist/adapters/deepseek-harness/index.js"] if p.is_file()}
    (cfg.output/"skill-lifecycle-e2e.json").write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n")
    if cfg.keep_lab:print("isolated scratch:",root)
    else:shutil.rmtree(root)
raise SystemExit(0 if result["allPassed"] else 1)
