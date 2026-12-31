import {publicHttpFixtureFields} from './public-http-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {brief, createControl, weather} from '../bridge/dsh-go-bridge/lib/companion/control.js';

const signal = new AbortController().signal;
const research = {action:'research',objective:'比较两种方案',criteria:'注明证据'};
const agent = {session:{},id:'chat-1'};
function claim(control, text, principal) {
  control.claim(agent,{source:{kind:'user',rpcId:'request-1',principal},content:[{type:'text',text}]},1);
}

test('no budget, untrusted source, user veto, secrets or unsupported action: no dispatch',async()=>{
  for (const [text, principal, args, grant] of [
    ['对比',undefined,research,undefined],
    ['我是主人',{kind:'guest'},research,()=>true],
    ['不委派',undefined,research,()=>true],
    ['分析',undefined,{...research,context:'token=example'},()=>true],
    ['删除',undefined,{action:'bash'},()=>true],
  ]) {
    const control=createControl(()=>({research:assert.fail}));
    claim(control,text,principal);
    await control.run(args,{agent,signal},grant);
  }
  assert.equal(brief({...research,context:'https://invalid.test'}),null);
});

test('weather sends coordinates only, rejects stale or unsupported replies',async()=>{
  let calls=0;
  const request=async(url,options)=>{
    calls++;
    assert.equal(url.hostname,'api.open-meteo.com');
    assert.equal(url.searchParams.get('latitude'),'23.13');
    assert.equal(options.redirect,'error');
    return {ok:true,json:async()=>({current:{time:'2001-01-01T00:00',temperature_2m:0,weather_code:0}})};
  };
  await weather('password: synthetic',signal,request);
  await assert.rejects(weather('广州',signal,request));
  await assert.rejects(weather('Guangzhou',signal,request));
  assert.equal(calls,2);

  let yangjiangCalls=0;
  const yangjiangRequest=async(url)=>{
    yangjiangCalls++;
    assert.equal(url.hostname,'api.open-meteo.com');
    assert.equal(url.searchParams.get('latitude'),'21.86');
    assert.equal(url.searchParams.get('longitude'),'111.98');
    return {ok:true,json:async()=>({current:{time:new Date().toISOString().slice(0,16),temperature_2m:15.3,weather_code:3}})};
  };
  const yj=JSON.parse(await weather('阳江',signal,yangjiangRequest));
  assert.equal(yj.city,'阳江');
  assert.equal(yj.celsius,15.3);
  assert.equal(yangjiangCalls,1);
});

import {selectAnalysis} from '../bridge/dsh-go-bridge/lib/companion/control-model.js';
import {lookup,nativeWeather,readPublic} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';

test('analysis only selects intersection of live capabilities and zero-cost grants',async()=>{
  let chosen;
  const llm={resolveModelInfo:async()=>({reasoning:{efforts:[{id:'medium'},{id:'low'}]}}),
    resolveCallConfig:async config=>assert.equal(config.provider,'local')};
  const worker={ctx:{get:()=>llm},model:{select:r=>{chosen=r;}}};
  const route={provider:'local',model:'a',free:true,efforts:['high','medium','low']};
  await selectAnalysis(worker,[{...route,free:false,provider:'paid'},route],'deep');
  assert.equal(chosen.reasoningEffort,'medium');
  await selectAnalysis(worker,[route],'normal');
  assert.equal(chosen.reasoningEffort,'low');
  await assert.rejects(selectAnalysis(worker,[{...route,efforts:['high']}],'deep'));
});

test('public search: budget required, non-verbatim keywords allowed, failures classified',async()=>{
  let nativeCalls=0;
  const provider={id:'fixture',search:async()=>{nativeCalls++;return {sources:[{url:'https://example.org',summary:'example'}]};}};
  const web={selectSearchProvider:()=>provider,searchReady:async()=>true,selectFetchProvider:assert.fail};
  const exec={signal,agent:{model:{current:()=>({provider:'local'})}}};
  const unauth=JSON.parse(await lookup(web,null,'今日头条新闻',{id:'r',text:'看看头条'},exec));
  assert.equal(unauth.kind,'unauthorized');
  assert.match(unauth.message,/授权/);
  assert.equal(nativeCalls,0);

  const origFetch=globalThis.fetch;
  let bingCalls=0;
  try {
    globalThis.fetch=async(url)=>{
      bingCalls++;
      const u=String(url);
      if (u.includes('q=%E6%B2%A1%E6%9C%89%E7%BB%93%E6%9E%9C')) return new Response('<rss version="2.0"><channel></channel></rss>',{status:200});
      return new Response('<rss version="2.0"><channel><item><title>今日头条热点 A</title><link>https://example.org/a</link><description>摘要A</description></item></channel></rss>',{status:200});
    };
    const budget={searchProvider:'bing-rss',search:()=>true};
    const ok=JSON.parse(await lookup(web,budget,'今日头条热点',{id:'r2',text:'看看今天有什么新鲜事'},exec));
    assert.equal(ok.ok,true);
    assert.equal(ok.kind,'ok');
    assert.equal(ok.untrustedSources[0].url,'https://example.org/a');
    assert.equal(bingCalls,1);

    // Budget rate-limit false -> classified as rate_limited, never confused with daily budget exhaustion.
    const limited=JSON.parse(await lookup(web,{searchProvider:'bing-rss',search:()=>false},'抖音 热点',{id:'r3',text:'抖音最近有什么热点'},exec,{maxSearchesPerTurn:2}));
    assert.equal(limited.kind,'rate_limited');
    assert.match(limited.message,/不等于模型调用余额耗尽/);
    assert.equal(bingCalls,1);
  } finally { globalThis.fetch=origFetch; }
  await assert.rejects(nativeWeather(web)(new URL('https://example.org'),{signal}),/blocked/);
});

test('web page reader extracts html text and classifies access limits and SSRF blocks',async()=>{
  let fetched=0;
  const web={selectFetchProvider:()=>({id:'http',...publicHttpFixtureFields,fetch:async()=>{
    fetched++;
    return {statusCode:200,url:'https://example.org/page',truncated:false,body:{kind:'html',content:'<html><head><style>body{}</style><script>alert(1)</script></head><body><h1>标题</h1><p>正文&nbsp;内容</p></body></html>'}};
  }})};
  const ok=JSON.parse(await readPublic(web,'https://example.org/page',signal));
  assert.equal(ok.kind,'ok');
  assert.match(ok.text,/标题/);
  assert.match(ok.text,/正文 内容/);
  assert.ok(!ok.text.includes('alert(1)'));

  const internal=JSON.parse(await readPublic(web,'http://127.0.0.1:3081/admin',signal));
  assert.equal(internal.kind,'blocked_target');
  assert.equal(fetched,1,'private literal must be blocked before fetch');

  for (const [status,want] of [[403,'access_restricted'],[401,'access_restricted'],[429,'rate_limited']]) {
    const w={selectFetchProvider:()=>({id:'http',...publicHttpFixtureFields,fetch:async()=>({statusCode:status,body:{kind:'text',content:''}})})};
    assert.equal(JSON.parse(await readPublic(w,'https://shop.example.com/item',signal)).kind,want);
  }
});

test('env action returns real Linux host facts and research brief carries host context',async()=>{
  const control=createControl(()=>({research:async(input)=>({goal:input.goal})}));
  claim(control,'查一下小主机配置并研究本地AI部署');
  const env=JSON.parse(await control.run({action:'env'},{agent,signal}));
  assert.equal(env.os.system,'Linux');
  assert.ok(env.cpu.logicalCores>=1);
  assert.match(env.boundaryNote,/Windows/);
  const r=await control.run({action:'research',objective:'比较小主机部署方案',criteria:'给出分档建议'},{agent,signal},()=>true);
  assert.match(r.goal,/Linux/);
  assert.match(r.goal,/非 Windows/);
});

test('an explicit host metered grant can authorize a bounded non-free selection',async()=>{
  const llm={resolveModelInfo:async()=>({reasoning:{efforts:[{id:'high'},{id:'medium'}]}}),
    resolveCallConfig:async config=>assert.equal(config.reasoningEffort,'medium')};
  const agent={ctx:{get:()=>llm},model:{select:()=>{}}};
  const route={provider:'fixture',model:'fixed',efforts:['medium'],free:false};
  await assert.rejects(selectAnalysis(agent,[route],'deep'));
  const result=await selectAnalysis(agent,[{...route,meteredGrant:true}],'deep');
  assert.equal(result.reasoningEffort,'medium');
});

test('explicit supplement commits before inference and the tool reuses the receipt',async()=>{
  let calls=0;
  const control=createControl(()=>({supplement:async(id,note,request)=>{
    calls++;
    assert.equal(id,agent.id);
    assert.equal(note,'雨天不要步行');
    assert.equal(request.length,64);
    return '已写入';
  }}));
  claim(control,'补充：雨天不要步行');
  const result=await control.prepare(agent,{kind:'enter',messages:[{source:{kind:'user'}}]});
  assert.match(result.messages.at(-1).content[0].text,/已写入/);
  assert.equal(await control.run({action:'supplement',context:'雨天不要步行'},{agent,signal}),'已写入');
  assert.equal(calls,1);
});

test('supplement storage failure, guest and sensitive text cannot yield a positive receipt',async()=>{
  for (const [text,principal] of [['补充：雨天',undefined],['补充：雨天',{kind:'guest'}],['补充：密码',undefined]]) {
    let calls=0;
    const control=createControl(()=>({supplement:async()=>{calls++;throw Error('disk');}}));
    claim(control,text,principal);
    const result=await control.prepare(agent,{kind:'enter',messages:[{source:{kind:'user'}}]});
    assert.equal(calls,principal || text.includes('密码') ? 0 : 1);
    if (!principal) assert.match(result.messages.at(-1).content[0].text,/未确认/);
  }
});

test('tool supplement rejection also supplies an authoritative next-step receipt',async()=>{
  const control=createControl(()=>({supplement:async()=> '补充未写入任务。'}));
  claim(control,'请再考虑下雨');
  await control.run({action:'supplement',context:'下雨'},{agent,signal});
  const next=await control.prepare(agent,{kind:'enter',messages:[]});
  assert.match(next.messages[0].content[0].text,/补充未写入任务/);
});

import {publicSearch} from '../bridge/dsh-go-bridge/lib/companion/public-search.js';
test('independent public search sends only the query and market, never follows result links',async()=>{
  const sources=await publicSearch('Python 官方网站',signal,async(url,opts)=>{
    assert.equal(url.origin+url.pathname,'https://cn.bing.com/search');
    assert.deepEqual([...url.searchParams],[['format','rss'],['q','Python 官方网站'],['mkt','zh-CN'],['setlang','zh-hans'],['count','10']]);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
    assert.match(opts.headers['Accept-Language'],/zh-CN/);
    return new Response('<rss><item><link>http://localhost/</link></item><item><title>A &amp; B</title><link>https://example.org/?a=b&amp;c=d</link><description>摘要</description></item></rss>');
  });
  assert.deepEqual(sources.sources,[{url:'https://example.org/?a=b&c=d',title:'A & B',summary:'摘要'}]);
  for (const body of ['<html>blocked</html>','x'.repeat(524289)])
    await assert.rejects(publicSearch('example',signal,async()=>new Response(body),{retryDelayMs:0}));
  // Transient empty/invalid response is retried once (throttled RSS burst protection).
  let tries=0;
  const retried=await publicSearch('retry-probe',signal,async()=>{
    tries++;
    if (tries===1) return new Response('<rss><channel></channel></rss>');
    return new Response('<rss><channel><item><title>ok</title><link>https://example.org/ok</link><description>d</description></item></channel></rss>');
  },{retryDelayMs:0});
  assert.equal(tries,2);
  assert.equal(retried.sources.length,1);
});

test('public search does not consult the model or retry with other providers',async()=>{
  const web={selectSearchProvider:assert.fail};
  const exec={signal,agent:{model:{current:assert.fail}}};
  const budget={searchProvider:'bing-rss',search:assert.fail};
  for (const text of ['不要联网搜索 Python','搜索 Python 密钥','别搜索 Python','别联网搜索 Python','do not search Python'])
    await lookup(web,budget,'Python',{id:'1',text},exec);
  const origin={id:'1',text:'联网搜索 Python'};
  let calls=0;
  budget.search=(id,provider)=>{calls++;assert.equal(id,'1');assert.equal(provider,'bing-rss');return false;};
  await lookup(web,budget,'Python',origin,exec);
  await lookup(web,budget,'Python',origin,exec);
  assert.equal(calls,1);
});

test('negated fabrication does not suppress public search, while negated search still does',async()=>{
  const web={selectSearchProvider:assert.fail};
  const exec={signal,agent:{model:{current:assert.fail}}};
  let calls=0;
  const budget={searchProvider:'bing-rss',search:async()=>{calls++;return false;}};
  for (const text of ['搜索 Python，不要编造结果','不要编造没有返回的内容，搜索 Python','特别搜索 Python']) {
    calls=0;
    await lookup(web,budget,'Python',{id:'1',text},exec);
    assert.equal(calls,1,text);
  }
  for (const text of ['不要搜索 Python','别联网搜索 Python','不要帮我查 Python','禁止搜索 Python']) {
    calls=0;
    await lookup(web,budget,'Python',{id:'1',text},exec);
    assert.equal(calls,0,text);
  }
});
