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

test('official index produces only same-scope article leads without inheriting publication or quote', async()=>{
  const {indexArticles}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const base='https://example.org/news/';
  const anchor=path=>`<a href="${path}"><h3>A new observatory has opened</h3></a>`;
  const html=['/news/one/','/news/one/','https://elsewhere.org/news/one/','../escape/page/',
    '/news/private/?token=secret','/news/link.pdf'].map(anchor).join('')+'<script>'+anchor('fake/')+'</script>';
  assert.deepEqual(indexArticles(html,base,[]),[]);
  const links=indexArticles(html,base,[base]);
  assert.deepEqual(links.map(x=>x.url),[base+'one/']);
  assert.equal(links[0].publishedAt,undefined);
  assert.equal(links[0].quote,undefined);
});

test('topic-specific late discoveries compete with earlier generic results and explicit read order wins',async()=>{
  const {rankArticles}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const officialPaths=['https://example.org/'];
  const articles=['Supply transfer','Weather update','Council budget','Ocean circulation measurements']
    .map((title,i)=>({title,url:officialPaths[0]+'news/'+i,origin:'source-check'}));
  const options={queries:['ocean circulation','underwater research'],preferred:new Set(),officialPaths};
  assert.equal(rankArticles(articles,options)[0],articles[3]);
  options.preferred.add(articles[2].url).add(articles[0].url);
  assert.deepEqual(rankArticles(articles,options).slice(0,2),[articles[2],articles[0]]);
});

test('article excerpt starts with the discovery even after a long site menu',async()=>{
  const {articleText}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const html='<nav>'+'menu '.repeat(45000)+'</nav><main><article><h1>Title</h1><p>Direct evidence of a new observation.</p></article></main>';
  assert.equal(articleText(html,15),'Direct evidence');
});

test('titles and non-article text cannot supply the quote',async()=>{
  const {articleText}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const html='<head><title>claim</title></head><script><article>claim</article></script>'+
    '<main><h1>claim</h1><aside>claim</aside><p>Actual paragraph.</p></main>';
  assert.equal(articleText(html),'Actual paragraph.');
});

test('Feed distinguishes same-day publication instants and fails closed on conflicting metadata', async()=>{
  const {publication}=await import('../bridge/dsh-go-bridge/lib/companion/control-web.js');
  const stamp='2026-12-27T12:21:42Z';
  const meta='<meta name="parsely-pub-date" content="'+stamp+'">';
  const other='<meta property="og:updated_time" content="2026-12-28">';
  assert.equal(publication(meta+other,'example.org'),null);
  assert.equal(publication(other,'example.org',true),null);
  assert.deepEqual(publication(meta+other,'example.org',true),
    {date:'2026-12-27',field:'parsely-pub-date',instant:'2026-12-27T12:21:42.000Z'});
  const conflict=publication(meta+'<meta property="article:published_time" content="2026-12-28">','example.org',true);
  const url='https://example.org/article';
  assert.equal(confirmedDate({...conflict,url,text:'December 27, 2026'},{
    url,feed:'https://example.org/feed/',publishedAt:stamp}),null);
});

test('larger isolated Feed document cap never raises the native byte ceiling or changes Chat',()=>{
  for(const nativeLimit of [100000,5000000]){
    const http={id:'http',limits:{maxResponseBytes:nativeLimit,maxBodyChars:60000},requestOnce(){},followAndRead(){},readCapped(){},fetch(){}};
    const web={selectFetchProvider:()=>http};
    assert.equal(strictPublicHttp(web,validPublicUrl,{feedDocument:true}).limits.maxResponseBytes,Math.min(nativeLimit,1048576));
    assert.equal(strictPublicHttp(web,validPublicUrl).limits.maxResponseBytes,Math.min(nativeLimit,524288));
    assert.equal(http.limits.maxBodyChars,60000);
  }
});

test('explicit owner source scope never exempts memory, private paths, query strings or another origin',async()=>{
  const {sourceScope}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const base='https://example.org/official/';
  const url=base+'2026/12/27/second-spacewalk-begins-to-replace-failed-pump-module/';
  const scope=(u,ctx=[])=>sourceScope('仅根据这篇原文 '+u,[base],ctx);
  assert.deepEqual([...scope(url).supplied],[url]);
  assert.equal(scope(url).exclusive,true);
  for(const u of [url+'?token=x',url+'13800138000/',base+'../other',url.replace('example.org','elsewhere.org')]){
    assert.equal(scope(u).supplied.size,0);
  }
  assert.equal(scope(url,[{text:'second spacewalk begins'}]).supplied.size,0);
  assert.equal(sourceScope('关注这类内容 '+url,[base],[]).exclusive,false);
});

test('live official articles retain body evidence and order two same-day releases', {skip:!process.env.ZY_FEED_LIVE},async()=>{
  const {HttpFetchProvider}=await import(process.env.DSH_PREFIX+'/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js');
  const {articleText}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const provider=new HttpFetchProvider({maxResponseBytes:5e6,maxBodyChars:100000,timeoutMs:15000,maxRedirects:3,userAgent:'zy-life-test'});
  const http=strictPublicHttp({selectFetchProvider:()=>provider},url=>validPublicUrl(url)&&!privateAddress(url,[],true),{feedDocument:true});
  const read=async url=>{
    const result=JSON.parse(await readPublic({selectFetchProvider:()=>http},url,AbortSignal.timeout(16000),14000,undefined,articleText));
    assert.equal(result.ok,true,result.kind);
    assert.equal(result.url,url);
    return result;
  };
  const science=await read('https://science.nasa.gov/missions/webb/evidence-stacks-up-nasas-webb-details-some-of-first-stars-to-form/');
  assert.equal(science.publication.date,'2026-12-18');
  assert.match(science.text.slice(0,1400),/Hebe/);
  const archive='https://www.nasa.gov/blogs/spacestation/2026/12/27/';
  const first=await read(archive+'second-spacewalk-begins-to-replace-failed-pump-module/');
  const last=await read(archive+'spacewalkers-successfully-install-spare-pump-module/');
  assert.equal(first.publication.date,'2026-12-27');
  assert.equal(last.publication.date,first.publication.date);
  assert.ok(Date.parse(first.publication.instant)<Date.parse(last.publication.instant));
  assert.match(first.text,/began a spacewalk/i);
  assert.match(last.text,/concluded their spacewalk/i);
});

test('subscription changes ignore script noise but retain headlines, late corrections, dates and index links',async()=>{
  const {documentFingerprint}=await import('../bridge/dsh-go-bridge/lib/zy-life/generator.js');
  const url='https://example.org/press/';
  const body='<main><h1>Headline</h1><p>'+'Long article '.repeat(2000)+'</p><p>Last line</p></main>';
  const hash=(html,links=[])=>documentFingerprint(html,url,links);
  const initial=hash(body);
  assert.equal(hash('<script>version=2</script>'+body.replace('<p>','<p class="v2">')),initial);
  assert.notEqual(hash(body.replace('Headline','Correction')),initial);
  assert.notEqual(hash(body.replace('Last line','Corrected')),initial);
  assert.notEqual(hash('<meta name="parsely-pub-date" content="2026-12-27">'+body),initial);
  assert.notEqual(hash(body,[{url:url+'new/',title:'New item'}]),initial);
});
