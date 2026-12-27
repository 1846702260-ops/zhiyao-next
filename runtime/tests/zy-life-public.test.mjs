import test from 'node:test';
import assert from 'node:assert/strict';
import {strictPublicHttp,readPublic} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';
import {queryLeakViolation} from '../bridge/dsh-go-bridge/lib/zy-life/chat-context.js';
import {validPublicUrl,parseFeedXml} from '../bridge/dsh-go-bridge/lib/zy-life/generator.js';

test('feed blocks encoded identifiers and separated private excerpts',()=>{
  for(const s of ['１３８ ００１３ ８０００','test%2540example.org','api-key','我-家-的_隐.私.资.料.不.可.转.发']){
    assert.ok(queryLeakViolation(s,[{text:'我家的隐私资料不可转发'}]));
  }
  for(const suffix of ['?q=abc','#secret',':8080/'])assert.equal(validPublicUrl('https://example.org'+suffix),null);
  assert.equal(queryLeakViolation('大气光谱 观测报告'),null);
});

test('strict transport rechecks every hop without altering the installed provider',async()=>{
  let calls=0;
  const p={id:'http',limits:{maxResponseBytes:1e6},fetch(){},followAndRead(){},readCapped(){},requestOnce(){calls++;}};
  const web={selectFetchProvider:()=>p};
  const adapter=strictPublicHttp(web,href=>!href.includes('blocked'));
  for(const href of ['http://127.1/','http://169.254.169.254/','http://[::ffff:7f00:1]/',
    'https://example.org/?token=x','https://example.org/blocked','http://10.0.0.1/']){
    await assert.rejects(adapter.requestOnce(new URL(href),AbortSignal.timeout(1000)),{code:'WEB_BLOCKED_URL'});
  }
  assert.equal(calls,0);
  assert.equal(p.limits.maxResponseBytes,1e6);
  assert.equal(adapter.limits.maxResponseBytes,524288);
  assert.throws(()=>strictPublicHttp({selectFetchProvider:()=>({id:'http',fetch(){}})},()=>true));
});

test('live DSH HTTP reads public HTML and RSS with a streaming limit',{skip:!process.env.ZY_FEED_LIVE},async()=>{
  const {HttpFetchProvider}=await import(process.env.DSH_PREFIX+'/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js');
  const provider=new HttpFetchProvider({maxResponseBytes:1e6,maxBodyChars:524288,timeoutMs:12000,maxRedirects:3,userAgent:'zy-life-test'});
  const http=strictPublicHttp({selectFetchProvider:()=>provider},validPublicUrl);
  const r=await http.fetch({url:'https://www.w3.org/blog/feed/'},AbortSignal.timeout(14000));
  assert.equal(r.statusCode,200);
  assert(!r.truncated&&parseFeedXml(r.body.content).length);
  const page=JSON.parse(await readPublic({selectFetchProvider:()=>http},'https://example.org/',AbortSignal.timeout(14000)));
  assert.match(page.text,/Example Domain/);
  http.limits.maxResponseBytes=100;
  await assert.rejects(http.fetch({url:'https://example.org/'},AbortSignal.timeout(14000)),{code:'WEB_FETCH_TOO_LARGE'});
});

import {privateAddress,confirmedDate} from '../bridge/dsh-go-bridge/lib/zy-life/feed-evidence.js';
test('public date paths pass, but private numbers and conflicting feed dates do not',()=>{
  const url='https://example.org/2026/12/24/version-1.2/';
  assert.equal(privateAddress(url,[]),false);
  assert.equal(privateAddress(url+'138-0013-8000',[]),true);
  const entry={url,feed:'https://example.org/feed',publishedAt:'2026-12-24T00:00:00Z'};
  const page={url,text:'News Dec. 24, 2026'};
  assert.equal(confirmedDate(page,entry),'2026-12-24');
  assert.equal(confirmedDate({...page,publication:'2025-12-24'},entry),null);
  assert.equal(confirmedDate({...page,text:'no date'},entry),null);
  assert.equal(confirmedDate(page,{...entry,feed:'https://other.org/rss'}),null);
});

test('live unchanged subscription skips the model, changed direction reopens planning',{skip:!process.env.ZY_FEED_LIVE},async()=>{
  const {HttpFetchProvider}=await import(process.env.DSH_PREFIX+'/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js');
  const {createHash}=await import('node:crypto');
  const {createZyLifeGenerator}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const provider=new HttpFetchProvider({maxResponseBytes:1e6,maxBodyChars:524288,timeoutMs:12000,maxRedirects:3,userAgent:'zy-life-test'});
  const web={selectFetchProvider:()=>provider};
  const url='https://blog.rust-lang.org/feed.xml';
  const http=strictPublicHttp(web,validPublicUrl);
  const data=await http.fetch({url},AbortSignal.timeout(14000));
  const digest=x=>createHash('sha256').update(x).digest('hex');
  const selection={provider:'test',model:'offline'};
  const feedback={liked:[],disliked:[]};
  const args={instruction:'研究编译器',modelSelection:selection,trigger:'schedule',feedback,
    sources:[{url,kind:'rss',fingerprint:digest(data.body.content)}],
    previousDiscovery:{at:Date.now(),signal:digest(JSON.stringify(['研究编译器',[],feedback,[],[],selection]))}};
  const generate=createZyLifeGenerator({webCtx:{get:key=>key==='web'?web:null}});
  const result=await generate(args);
  assert.equal(result.usage.calls,0);
  assert.equal(result.budgetUsed,0);
  assert.equal(result.sourceOps.checks[0].changed,false);
  for(const patch of [{instruction:'改查数据库'},{feedback:{liked:['语法'],disliked:[]}},{trigger:'manual'}])
    await assert.rejects(generate({...args,...patch}),/prepareCall/);
});

test('accelerated schedule reopens durable store, crosses midnight and settles unchanged live checks at zero', {skip:!process.env.ZY_FEED_LIVE}, async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createHash}=await import('node:crypto');
  const {createZyStore}=await import('../bridge/dsh-go-bridge/lib/zy-life/store.js');
  const {createZyLife}=await import('../bridge/dsh-go-bridge/lib/zy-life/service.js');
  const {createZyLifeGenerator}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const {HttpFetchProvider}=await import(process.env.DSH_PREFIX+'/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js');
  const home=await mkdtemp(join(tmpdir(),'feed-tick-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  let clock=Date.parse('2026-12-26T15:49Z');
  const now=()=>clock;
  const provider=new HttpFetchProvider({maxResponseBytes:1e6,maxBodyChars:524288,timeoutMs:12000,maxRedirects:3,userAgent:'zy-life-test'});
  const web={selectFetchProvider:()=>provider};
  const url='https://blog.rust-lang.org/feed.xml';
  const response=await strictPublicHttp(web,validPublicUrl).fetch({url},AbortSignal.timeout(14000));
  const hash=s=>createHash('sha256').update(s).digest('hex');
  const fingerprint=hash(response.body.content);
  const selection={provider:'isolated',model:'no-model'};
  const direction='跟踪工具链正式公告';
  const generator=createZyLifeGenerator({now,webCtx:{get:k=>k==='web'?web:null}});
  const reopen=()=>createZyLife({store:createZyStore({home,owner:'owner'}),now,generator});
  const life=reopen();
  await life.setFeedInstruction({text:direction});
  await life.updateSchedule({mode:'custom',custom:{intervalMinutes:5,maxRunsPerDay:6},
    growthModelSelection:selection,approvals:{paidModel:true,unattendedRun:true},
    timeWindow:{startHour:0,endHour:24},budget:{maxRunsPerDay:6,maxModelUnitsPerDay:12}});
  const store=createZyStore({home,owner:'owner'});
  await store.mutate(doc=>{
    doc.sources=[{id:'src-test',url,title:'Rust',kind:'rss',status:'active',fingerprint,successCount:1,failureCount:0}];
    doc.lastFeedDiscovery={at:now(),signal:hash(JSON.stringify([direction,[],{discussed:[],read:[],liked:[],disliked:[]},[],[],selection]))};
  });
  for(let i=0;i<4;i++){
    clock+=301000;
    const result=await reopen().tick();
    assert.equal(result.ran,true,result.reason);
    const doc=await store.read();
    const run=doc.runs[0];
    assert.equal(run.result,'ok',JSON.stringify(run.error));
    assert.equal(run.actualUnits,0);
    assert.equal(run.usage.sourceChecks,1);
    assert.equal(doc.schedule.runsToday.modelUnits,0);
    assert.equal(doc.feedItems.length,0);
    assert.equal((await reopen().tick()).ran,false);
  }
  await reopen().emergencyStop('test');
  clock+=301000;
  assert.equal((await reopen().tick()).ran,false);
  assert.equal((await store.read()).runs.length,4);
});

test('only public index headlines receive the slug exception, private spans still fail',()=>{
  const url='https://example.org/news/first-observations-of-distant-planets-by-telescope/';
  assert.equal(privateAddress(url,[]),true);
  assert.equal(privateAddress(url,[],true),false);
  assert.equal(privateAddress(url,[{text:'distant planets'}],true),true);
  assert.equal(privateAddress(url+'a'.repeat(42),[],true),true);
});
