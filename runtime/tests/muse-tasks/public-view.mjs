// Opt-in live test only. Read a subscription credential from a private pipe,
// never from the Host profile, command line, child environment or fixture logs.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tlsClient} from '../../browser/test-tls.mjs';

export async function liveViewer(repoRoot) {
  const env=process.env;
  const surfaces=env.ZY_SURFACES==='1';
  if(env.ZY_GO_INCLUDED!=='1'||(!surfaces&&!env.ZY_GTK_CAPTURE)||env.MUSE_BROWSER_TEST||
     env.MUSE_E2E_ROOT||env.MUSE_CONTROL_TEST!=='1'||env.MUSE_PUBLIC_TEST!=='1'||process.stdin.isTTY)
    throw Error('Requires isolated public test, confirmed included Go route and input pipe');
  let key='';
  for await(const part of process.stdin){key+=part;if(key.length>4096)throw Error('invalid input');}
  key=key.trim();
  if(!key||/\s/.test(key))throw Error('missing subscription credential');
  const access=crypto.randomUUID();
  const model='deepseek-v4.1-flash';
  let session=crypto.randomUUID(),calls=0;
  const proxy=createServer(async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+access)
        throw Error();
      let raw='';
      req.setEncoding('utf8');
      for await(const chunk of req){raw+=chunk;if(raw.length>110000)throw Error();}
      const body=JSON.parse(raw);
      if(body.model!==model||++calls>(surfaces?45:18))throw Error();
      delete body.max_completion_tokens;
      body.max_tokens=3600;
      const response=await fetch('https://opencode.ai/inference/go/openai/v1/chat/completions',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
        headers:{'content-type':'application/json','x-opencode-session':session,authorization:'Bearer '+key},
        body:JSON.stringify(body),
      });
      if(!response.ok)throw Error();
      res.setHeader('content-type',response.headers.get('content-type'));
      for await(const part of response.body)res.write(part);
      res.end();
    }catch{
      if(!res.headersSent)res.writeHead(400);
      res.end();
    }
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  const config={root:'/var/lib/zy-browser/profiles',workerUid:997,
    launcher:'/usr/local/libexec/zy-browser-launch',allowedOrigins:['https://unused.invalid'],
    hostId:'isolated-'+crypto.randomUUID(),ownerId:'test',profileId:'temporary'};
  return {
    plugin:surfaces?'':'    - id: public-browser\n      name: '+join(repoRoot,'runtime/browser/plugin.mjs')+
      '\n      config: '+JSON.stringify(config)+'\n',
    overlay:`
- id: agent-default-model
  config: {provider: custom-go, model: ${model}, reasoningEffort: off}
- id: llm-pi-ai
  config:
    providers:
      custom-go:
        displayName: Go
        api: openai-completions
        baseURL: http://127.0.0.1:${proxy.address().port}/v1
        apiKeyEnv: ZY_ISOLATED_ACCESS
        models:
          - id: ${model}
            name: DeepSeek V4.1 Flash 1214
            contextWindow: 1000000
            maxTokens: 3600
            input: [text, image]
            reasoningEfforts: {off: null, low: low, medium: medium, high: high}
`,
    childEnv:{ZY_ISOLATED_ACCESS:access},
    close(){proxy.close();proxy.closeAllConnections();},
    async run({api,host,workRoot,homeDir,dshHome,check,sleep}){
      if(surfaces)return (await import('./surfaces.mjs')).exercise({api,workRoot,homeDir,dshHome,check,sleep,setSession:id=>{session=id;}});
      const path='/dsh-go/v1/owner-policy';
      const cfg=(await api.get(path)).body;
      check('dedicated broker configured',cfg.browserAvailable);
      check('public mode',(await api.post(path,{...cfg,mode:'public'})).status===200);
      const text='请用浏览器打开 Python 官方文档，把实时画面给我看，再告诉我版本选择框当前选中的是哪个版本。';
      const {sessionId}=await api.rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd:join(homeDir,'work')}});
      session=sessionId;
      const startedAt=Date.now();
      const capture=tlsClient({host,workRoot,sessionId,repoRoot}).then(()=>true,()=>false);
      console.log('prompt',startedAt,sessionId);
      await api.rpc('session/prompt',{request:{sessionId,requestId:crypto.randomUUID(),mode:'queue',content:[{type:'text',text}]}});
      let last='',row;
      for(let i=0;i<240;i++){
        await sleep(500);
        const rows=await readFile(join(dshHome,'dsh-go','muse-tasks.json'),'utf8').then(s=>JSON.parse(s).tasks,error=>{
          if(error.code==='ENOENT')return [];
          throw error;
        });
        row=rows.find(r=>r.chat?.sessionId===sessionId);
        if(!row)continue;
        const state=[row.lastStatus,row.browser?.state,row.plan?.stopReason,row.review].join('/');
        if(last!==state)console.log('task',Date.now(),row.taskId,row.browser?.browserId,state);
        last=state;
        if(row.review==='delivered')break;
      }
      check('same originating Chat and completed Work',row?.chat?.sessionId===sessionId&&
        row.lastStatus==='completed'&&row.work?.sessionId&&row.work.sessionId!==sessionId);
      const events=(await api.rpc('session/events',{request:{address:{kind:'session',sessionId},maxMessages:200}})).records.map(r=>r.event);
      const actions=events.filter(e=>e.type==='tool/call').map(e=>JSON.parse(e.data.arguments));
      const work=actions.find(a=>a.action==='standard-work'&&a.url===row?.plan?.urls?.[0]);
      check('search and browser plan',actions.some(a=>a.action==='search')&&work?.steps?.every(s=>s.proof==='browser'));
      check('official page verified',row.plan?.stopReason==='verified'&&row.plan.cursor===row.plan.steps.length&&
        row.plan.browserId===row.browser?.browserId&&row.plan.evidence.some(e=>
        e.kind==='browser'&&URL.canParse(e.url)&&new URL(e.url).hostname==='docs.python.org'));
      const replies=events.filter(e=>e.type==='assistant/message'&&e.data.message.id===row.deliveredMessageId);
      check('original Chat model reply',row.review==='delivered'&&row.reviewMode==='model'&&replies.length===1);
      console.log('reply',row.deliveredAt,replies[0].data.message.content.filter(c=>c.type==='text').map(c=>c.text));
      check('Flutter capture and close',await capture);
      const screenshot=await stat(env.ZY_GTK_CAPTURE);
      check('fresh viewer screenshot',screenshot.size>0&&screenshot.mtimeMs>=startedAt);
    },
  };
}
