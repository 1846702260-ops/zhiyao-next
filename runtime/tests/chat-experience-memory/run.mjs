#!/usr/bin/env node
// Performance-only extension of the existing real rc.4 native fixture.
// No production configuration or live data, no provider calls.
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const here=dirname(fileURLToPath(import.meta.url));
const fixture=resolve(here,'../zy-observation-native/run.py');
const source=readFileSync(fixture,'utf8');
const args=Object.fromEntries(process.argv.slice(2).map(x=>x.replace(/^--/,'').split('=')));
for(const key of ['repo','node','dsh','plugin','dependency-root','model-cache','output','lab-parent']) if(!args[key])throw Error('missing --'+key+'=...');
const modes=args.mode?[args.mode]:['light','full','capture-recall-off'];
const samples=Number(args.samples??8);
if(!Number.isInteger(samples)||samples<5||samples>20||modes.some(m=>!['light','full','capture-recall-off'].includes(m)))throw Error('invalid sample/mode');
const output=resolve(args.output);mkdirSync(dirname(output),{recursive:true});
const begin=source.indexOf('    # Drive real native Chat/Work turns;');
const end=source.indexOf('\nfinally:',begin);
if(begin<0||end<0)throw Error('native fixture anchors changed; review harness before use');
const metrics=String.raw`
    import re, math, hashlib, collections
    mode=os.environ['ZY_PERF_MODE']; sample_count=int(os.environ['ZY_PERF_SAMPLES'])
    prompt='我想做纸鸢工艺项目，之前偏好什么配色？请简短回复。'
    # The same controlled synthetic fact, not a real owner's memory.
    seed={'id':'seed-native-perf-01','ownerAgentKind':'deepseek-harness','ownerProfileId':profile,'episodeId':'ep_perf_seed','sessionId':'session_perf_seed','ts':int(time.time()*1000),'turnId':1,'userText':'合成测试偏好：纸鸢工艺选择赤红色。','agentText':'已记录合成偏好：赤红色。','summary':'纸鸢工艺偏好赤红色','tags':['fixture','纸鸢'],'priority':1,'value':.8}
    status,inserted=request(viewer+'/api/v1/import',{'version':1,'exportedAt':int(time.time()*1000),'traces':[seed],'policies':[],'worldModels':[],'skills':[]})
    check('same synthetic owner memory seed imported',status==200 and inserted.get('imported')==1)
    # Cold host process after identical import; subsequent rounds are warm.
    stop(host); start()
    def memory_events():
        # Actual MemOS native console logger in the current isolated host;
        # the DSH adapter may configure memory-only log sinks.
        return (root/f'host-{idx}.log').read_text(errors='replace').splitlines()
    def session_traces(sid):
        import urllib.parse
        q=urllib.parse.urlencode(dict(sessionId=sid,ownerAgentKind='deepseek-harness',ownerProfileId=profile,limit=100))
        result=request(viewer+'/api/v1/traces?'+q)[1]
        return [r for r in result.get('traces',[]) if r.get('ownerProfileId')==profile and r.get('sessionId')==sid]
    def recdone(sid,offset):
        matches=[]
        for line in memory_events()[offset:]:
            if '[core.retrieval] done ' not in line:continue
            identity=re.search(r'sessionId="([^"]+)"',line)
            if not identity:continue
            logged=identity.group(1)
            prefix=logged.split('[redacted]',1)[0]
            # Native logger sometimes masks a UUID suffix resembling a token.
            # Scope to this serial invocation, require a long matching prefix.
            if logged!=sid and not ('[redacted]' in logged and len(prefix)>=25 and sid.startswith(prefix)):continue
            match=re.search(r'totalMs=(\d+(?:\.\d+)?)',line)
            if match:matches.append(float(match.group(1)))
        return matches
    def epoch_ms(v):
        if isinstance(v,(int,float)): return v if v>1e11 else v*1000
        if isinstance(v,str):
            try:
                import datetime
                return datetime.datetime.fromisoformat(v.replace('Z','+00:00')).timestamp()*1000
            except ValueError:pass
        return None
    rows=[]; first_aux=len(lines('aux.jsonl')); first_main=len(lines('main.jsonl'))
    for i in range(sample_count):
        before_main=len(lines('main.jsonl')); before_aux=len(lines('aux.jsonl'))
        native_log_offset=len(memory_events())
        t0=time.time_ns()/1e6
        status,data=request(base+'/memos-audit/session',{'preset':'dsh-go-companion','cwd':str(root/'workspace'),'prompt':prompt,'timeoutMs':25000})
        t1=time.time_ns()/1e6
        sid=data.get('sessionId')
        mains=lines('main.jsonl')[before_main:]
        chat=[m for m in mains if m.get('kind')=='chat']
        native=[e for e in data.get('events',[]) if e.get('type')=='user/message' and e.get('source')=='user']
        native_at=epoch_ms(native[0].get('time')) if native else None
        # API wall includes native create and final polling; driver duration
        # measures native prompt through turn/end. Record both explicitly.
        provider_at=chat[0].get('receivedAtMs') if chat else None
        if mode!='capture-recall-off':
            try:wait(lambda:session_traces(sid),timeout=10)
            except RuntimeError:pass
        # Per-step capture and full closure are async. Allow equal 3s window
        # for all modes; report this separately from foreground latency.
        time.sleep(3)
        aux=lines('aux.jsonl')[before_aux:]
        retrieval=recdone(sid,native_log_offset) if sid else []
        traces=session_traces(sid) if sid else []
        measured={'sample':i+1,'temperature':'cold-host-first-turn' if i==0 else 'warm-host-new-session','apiWallMs':round(t1-t0,2),'nativeTurnMs':data.get('durationMs'),'modelBeforeMs':round(provider_at-t0,2) if provider_at is not None else None,'nativeUserToModelMs':round(provider_at-native_at,2) if native_at is not None and provider_at is not None else None,'retrievalCount':len(retrieval),'retrievalTotalMs':retrieval,'physicalMainCalls':len(chat),'titleCalls':len([m for m in mains if m.get('kind')=='title']),'recallMarkerCount':chat[0].get('recallMarkerCount') if chat else None,'actualSeedVisible':chat[0].get('actualSeedVisible') if chat else False,'auxOps':dict(collections.Counter(x.get('op') for x in aux)),'capturedTraceCount':len(traces),'captureUserMatches':sum(1 for r in traces if r.get('userText')==prompt),'ok':status==200 and data.get('ok') is True and len(chat)==1 and bool(sid)}
        rows.append(measured);print(mode+' '+str(i+1)+' '+json.dumps(measured,ensure_ascii=False),flush=True)
        check('sample '+str(i+1)+' actual native turn and one main stream',measured['ok'])
    def stats(values):
        vals=sorted(v for v in values if isinstance(v,(int,float)))
        if not vals:return {'n':0,'p50':None,'p95':None}
        return {'n':len(vals),'p50':vals[math.ceil(.50*len(vals))-1],'p95':vals[math.ceil(.95*len(vals))-1]}
    def summarize(subset):
        return {key:stats([r[key] for r in subset]) for key in ('apiWallMs','nativeTurnMs','modelBeforeMs','nativeUserToModelMs')}|{'retrievalMs':stats([x for r in subset for x in r['retrievalTotalMs']])}
    # Observe work queued after the final equal sampling window but do not
    # pretend async activity beyond this bounded window has completed.
    time.sleep(3)
    final_aux=lines('aux.jsonl')[first_aux:]; final_main=lines('main.jsonl')[first_main:]
    details.update({'mode':mode,'sampleCount':sample_count,'samples':rows,'all':summarize(rows),'warm':summarize(rows[1:]),'cold':rows[0],'nativeOwnerProfile':profile,'fixedPromptSha256':hashlib.sha256(prompt.encode()).hexdigest(),'physicalMainCalls':sum(x.get('kind')=='chat' for x in final_main),'titleCalls':sum(x.get('kind')=='title' for x in final_main),'auxPhysicalCalls':len(final_aux),'auxOps':dict(collections.Counter(x.get('op') for x in final_aux)),'captureCount':sum(r['capturedTraceCount'] for r in rows),'onlySyntheticAux':all(x.get('model')=='synthetic-independent' and x.get('authOk') and x.get('status')==200 for x in final_aux),'boundedAsyncWindowSecPerTurn':3,'finalAsyncDrainSec':3})
    check('native retrieval observed or explicitly disabled',all(r['retrievalCount']>=1 for r in rows) if mode!='capture-recall-off' else all(r['retrievalCount']==0 for r in rows))
    check('all model requests local synthetic identity',all(x.get('model')=='deepseek-v4.1-flash-plain' for x in final_main) and details['onlySyntheticAux'])
    check('capture/recall-off contrast did not write traces or call auxiliary model',mode!='capture-recall-off' or not final_aux and details['captureCount']==0)
`;
const summaries=[];
for(const mode of modes){
 const modeOutput=output.replace(/\.json$/,'')+'-'+mode+'.json';
 let program=source.slice(0,begin)+metrics+source.slice(end);
 const replace=(from,to)=>{if(!program.includes(from))throw Error('native fixture setup changed: '+from);program=program.replace(from,to);};
 replace('    recallEnabled: true\n    captureEnabled: true','    recallEnabled: '+(mode==='capture-recall-off'?'false':'true')+'\n    captureEnabled: '+(mode==='capture-recall-off'?'false':'true'));
 replace('lightweightMemory:\n    enabled: true','lightweightMemory:\n    enabled: '+(mode==='full'?'false':'true'));
 replace('logging:\n  level: error','logging:\n  level: info');
 // Only instrument the test provider, in the disposable scratch directory.
 const anchor="    main=launch([a.node,Path(__file__).parent/'growth-model.mjs',";
 replace(anchor, String.raw`    provider_src=Path(__file__).parent/'growth-model.mjs'
    model_src=provider_src.read_text()
    target="appendFileSync(args.out,JSON.stringify({kind,model:body.model,...proof})"
    assert target in model_src
    model_src=model_src.replace('const server=createServer(async(req,res)=>{','const server=createServer(async(req,res)=>{const receivedAtMs=Date.now();')
    model_src=model_src.replace(target,"appendFileSync(args.out,JSON.stringify({kind,model:body.model,receivedAtMs,recallMarkerCount:(all.match(/<memos_context/g)||[]).length,actualSeedVisible:all.includes('赤红色'),...proof})")
    write('perf-main.mjs',model_src)
    main=launch([a.node,root/'perf-main.mjs',`);
 const cmd=Object.entries(args).filter(([k])=>!['mode','samples','output'].includes(k)).flatMap(([k,v])=>['--'+k,v]);
 cmd.push('--output',modeOutput,'--growth-control','--owner-budget');
 // Compile with original fixture path so all native fixture dependencies and
 // cleanup remain exact; only the above perf sample body and mode differ.
 const wrapped='import os,sys\n__file__='+JSON.stringify(fixture)+'\n'+program;
 const r=spawnSync('python3',['-c',wrapped,...cmd],{env:{...process.env,ZY_PERF_MODE:mode,ZY_PERF_SAMPLES:String(samples)},stdio:'inherit'});
 const summary=JSON.parse(readFileSync(modeOutput,'utf8'));summaries.push({mode,status:r.status,summary});
}
writeFileSync(output,JSON.stringify({sourceFixtureSha256:createHash('sha256').update(source).digest('hex'),samples,results:summaries},null,2)+'\n');
if(summaries.some(x=>x.status!==0))process.exitCode=1;
