import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchProviderOnce} from '../bridge/dsh-go-bridge/lib/companion/public-search.js';
import {normalizeSearchQuery,uniqueSearchSources} from '../bridge/dsh-go-bridge/lib/companion/public-search-format.js';

const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json',...headers}});
const sse=(body,headers={})=>new Response('event: message\ndata: '+JSON.stringify(body)+'\n\n',{headers:{'content-type':'text/event-stream',...headers}});
const rpc=(id,result)=>({jsonrpc:'2.0',id,result});
const source={title:'正式节假日安排',url:'https://www.gov.cn/2026/zf.htm',highlights:['国务院办公厅通知'],publishedDate:'2026-11-01T00:00:00Z'};
function exaFixture({result={structuredContent:{results:[source]}},errorStatus,preferred='sse',unauthorized=false}={}){
  let seen=[]; const request=async(url,init)=>{
    assert.equal(url.href,'https://mcp.exa.ai/mcp');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'manual');
    assert.equal(init.headers.Authorization,undefined);assert.equal(init.headers.Cookie,undefined);
    const body=JSON.parse(init.body);seen.push(body);
    const respond=(id,obj,headers={})=>preferred==='sse'?sse(rpc(id,obj),headers):json(rpc(id,obj),200,headers);
    if(body.method==='initialize')return errorStatus===401?json({},401):respond(body.id,{protocolVersion:'2025-03-26',capabilities:{tools:{}}},{'mcp-session-id':'safe-session'});
    assert.equal(init.headers['Mcp-Session-Id'],'safe-session');assert.equal(init.headers['MCP-Protocol-Version'],'2025-03-26');
    if(body.method==='notifications/initialized')return new Response(null,{status:202});
    if(body.method==='tools/list')return respond(body.id,{tools:unauthorized?[{name:'agent_run'}]:[{name:'web_search_exa',inputSchema:{properties:{query:{type:'string'},numResults:{type:'number'}}}},{name:'agent_run'}]});
    assert.equal(body.method,'tools/call');assert.equal(body.params.name,'web_search_exa');
    assert.equal(body.params.arguments.numResults,6);
    if(errorStatus===429)return json({},429,{'retry-after':'120'});
    return respond(body.id,result);
  };return {request,seen};
}
test('search normalizes whitespace without destroying language, site operator, and quotes',()=>{
  assert.equal(normalizeSearchQuery(' site:gov.cn  国务院  "工作报告" '),'site:gov.cn 国务院 "工作报告"');
});
test('Exa exact official MCP SSE lifecycle, once search, only known tool, structured source evidence',async()=>{
  const {request,seen}=exaFixture();
  const r=await searchProviderOnce('exa-mcp','国务院 假日 2027',undefined,request);
  assert.equal(r.kind,'returned');assert.equal(r.provider,'exa-mcp');assert.equal(r.endpoint,'mcp.exa.ai');assert.equal(r.sources[0].url,source.url);assert.equal(r.sources[0].summary,'国务院办公厅通知');
  assert.equal(r.sources[0].publishedDate,new Date(source.publishedDate).toISOString());assert.equal(r.sources[0].contentKind,'search_excerpt');assert.equal(r.physicalRequests,4);assert.equal(r.searchRequests,1);assert.equal(r.status,200);
  assert.deepEqual(seen.map(x=>x.method),['initialize','notifications/initialized','tools/list','tools/call']);assert.equal(seen[3].params.arguments.query,'国务院 假日 2027');
});
test('official Exa text response headers, no invented dates, JSON transport accepted',async()=>{
 const {request}=exaFixture({preferred:'json',result:{content:[{type:'text',text:'Title: Python docs\nURL: https://docs.python.org/3/\nPublished: N/A\nAuthor: N/A\nHighlights:\nPython 3.14\n\n---\n\nTitle: Official release\nURL: https://python.org/release/\nPublished: 2026-10-01\nAuthor: PSF\nText: Release notes'}]}});
 const r=await searchProviderOnce('exa-mcp','Python docs',undefined,request);
 assert.equal(r.kind,'returned');assert.equal(r.sources.length,2);assert.equal(r.sources[0].publishedDate,undefined);assert.equal(r.sources[1].publishedDate,'2026-10-01T00:00:00.000Z');
});
test('Exa SSE matches the RPC id instead of mistaking another event for the reply',async()=>{
 const {request}=exaFixture(); const r=await searchProviderOnce('exa-mcp','公开天气',undefined,async(...args)=>{
  const response=await request(...args);const body=JSON.parse(args[1].body);
  if(body.method!=='tools/call')return response;
  const matching=await response.text();
  return new Response('event: message\ndata: '+JSON.stringify(rpc(999,{structuredContent:{results:[{...source,url:'https://unrelated.example/'}]}}))+'\n\n'+matching,{headers:{'content-type':'text/event-stream'}});
 });assert.equal(r.sources[0].url,source.url);
});
test('Exa missing known tool does not run agent or other arbitrary advertised tool',async()=>{
 const {request,seen}=exaFixture({unauthorized:true});
 const r=await searchProviderOnce('exa-mcp','公开天气',undefined,request);
 assert.equal(r.kind,'invalid_response');assert.equal(r.searchRequests,0);assert.equal(seen.length,3);
});
test('Exa rate limit and Retry-After surfaced, no extra request',async()=>{
 const {request}=exaFixture({errorStatus:429});
 const r=await searchProviderOnce('exa-mcp','公开天气',undefined,request);
 assert.equal(r.kind,'rate_limited');assert.equal(r.status,429);assert.equal(r.retryAfterMs,120000);assert.equal(r.searchRequests,1);assert.equal(r.physicalRequests,4);assert.deepEqual(r.sources,[]);
});
test('Exa 200 tool error not results, empty structured response exact',async()=>{
 for(const [result,kind] of [[{isError:true,content:[{type:'text',text:'429 rate limit'}]},'rate_limited'],[{structuredContent:{results:[]}},'empty'],[{content:[{type:'text',text:'Unrelated text no result schema'}]},'invalid_response'],[{content:[{type:'text',text:'No search results found. Please try a different query.'}]},'empty']]){
  const {request}=exaFixture({result});const r=await searchProviderOnce('exa-mcp','公开天气',undefined,request);
  assert.equal(r.kind,kind);assert.deepEqual(r.sources,[]);
 }
});
test('Tavily fixed keyless only, no answer/model/secret/cookie, preserve query and citations',async()=>{
 const r=await searchProviderOnce('tavily-keyless','site:gov.cn 国务院 2027',undefined,async(url,init)=>{
  assert.equal(url.href,'https://api.tavily.com/search');assert.equal(init.headers['X-Tavily-Access-Mode'],'keyless');assert.equal(init.headers.Authorization,undefined);assert.equal(init.headers.Cookie,undefined);
  assert.equal(init.redirect,'manual');assert.equal(init.credentials,'omit');const args=JSON.parse(init.body);
  assert.deepEqual(args,{query:'site:gov.cn 国务院 2027',search_depth:'basic',max_results:6,include_answer:false,include_raw_content:false});
  return json({results:[{url:source.url,title:source.title,content:'公开原文摘要',published_date:'2026-11-01'}]});
 });
 assert.equal(r.kind,'returned');assert.equal(r.searchRequests,1);assert.equal(r.physicalRequests,1);assert.equal(r.sources[0].summary,'公开原文摘要');assert.equal(r.sources[0].contentKind,'search_excerpt');
});
test('HTTP errors, invalid JSON, exact empty separately and no fallback from adapter',async()=>{
 for(const [response,kind] of [[json({},401),'unauthorized'],[json({},403),'unauthorized'],[json({},429,{'retry-after':'60'}),'rate_limited'],[json({},502),'unavailable'],[new Response('moved',{status:302,headers:{Location:'https://other.example/'}}),'unavailable'],[new Response('<html>blocked</html>'),'invalid_response'],[json({error:'not results'}),'invalid_response'],[json({results:[]}),'empty']]){
   let calls=0;const r=await searchProviderOnce('tavily-keyless','公开资料',undefined,async()=>{calls++;return response});
   assert.equal(r.kind,kind);assert.equal(calls,1);assert.deepEqual(r.sources,[]);
 }
});
test('large responses refuse, abort before network, unknown source never network',async()=>{
 const r=await searchProviderOnce('tavily-keyless','公开资料',undefined,async()=>new Response('x'.repeat(524289)));
 assert.equal(r.kind,'invalid_response');
 const controller=new AbortController();controller.abort();
 const a=await searchProviderOnce('exa-mcp','公开资料',controller.signal,assert.fail);
 assert.equal(a.kind,'timeout');assert.equal(a.physicalRequests,0);
 const b=await searchProviderOnce('random-service','公开资料',undefined,assert.fail);
 assert.equal(b.kind,'unavailable');assert.equal(b.physicalRequests,0);
});
test('citations deduplicate tracking variants, reject private/IP/credential/secret and malformed URLs',()=>{
 const common={title:'真实公开标题',summary:'来源摘录'};
 const urls=['https://example.org/a?utm_source=q#x','https://example.org/a?utm_campaign=p','https://example.org/a?id=2','https://127.0.0.1/x','http://localhost/a','https://foo.internal/x','https://192.168.0.4/x','https://user:pass@example.org/a','https://example.org/a?token=bad','https://[::1]/','ftp://example.org/a','https://example.org:444/a'];
 const rows=uniqueSearchSources(urls.map(url=>({...common,url})),'exa-mcp');
 assert.equal(rows.length,2);assert.equal(rows[0].url,urls[0]);assert.equal(rows[1].url,urls[2]);
});
test('SearXNG only explicitly configured local private service; no leak of config URL in DTO',async()=>{
 for(const url of ['https://random.example.com','http://10.0.0.1.evil.example/foo','http://user:pass@localhost:8899','http://localhost:8899/?token=x']){
  const r=await searchProviderOnce('searxng','公开新闻',undefined,assert.fail,{searxngUrl:url});assert.equal(r.kind,'unavailable');assert.equal(r.physicalRequests,0);
 }
 const r=await searchProviderOnce('searxng','公开新闻',undefined,async(url)=>{assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/search');return json({results:[{url:source.url,title:source.title,content:'公开摘要'}]})},{searxngUrl:'http://127.0.0.1:8899'});
 assert.equal(r.kind,'returned');assert.equal(r.endpoint,'configured-local-searxng');assert.equal(JSON.stringify(r).includes('127.0.0.1'),false);
});
test('Bing diagnostic once preserves legacy cn endpoint and intact query; ignores private entries',async()=>{
 const r=await searchProviderOnce('bing-rss','site:gov.cn 政府工作报告',undefined,async(url,init)=>{
  assert.equal(url.hostname,'cn.bing.com');assert.equal(url.searchParams.get('q'),'site:gov.cn 政府工作报告');assert.equal(init.redirect,'manual');
  return new Response('<rss><channel><item><title>内部</title><link>http://127.0.0.1/x</link></item><item><title>政府报告</title><link>https://gov.cn/report.html</link><description>公开原文摘录</description></item></channel></rss>',{headers:{'content-type':'text/xml'}});
 });
 assert.equal(r.kind,'returned');assert.equal(r.sources.length,1);assert.equal(r.sources[0].url,'https://gov.cn/report.html');assert.equal(r.physicalRequests,1);
});
test('same-domain exact excerpts deduplicate aliases, preserve independent domains and functional query',()=>{
 const summary='国务院办公厅关于2027年部分节假日的公开通知。'.repeat(8);
 const items=[{url:'https://www.gov.cn/policy',title:'正式通知',summary},{url:'https://www.gov.cn/repost',title:'重复转载',summary},{url:'https://moe.gov.cn/other',title:'另一官方域',summary}];
 assert.deepEqual(uniqueSearchSources(items,'exa-mcp').map(s=>s.url),[items[0].url,items[2].url]);
});
test('provider results with only structurally invalid addresses are not a real zero-item response',async()=>{
 const t=await searchProviderOnce('tavily-keyless','公开资料',undefined,async()=>json({results:[{url:'http://127.0.0.1/',title:'不应显示'}]}));
 assert.equal(t.kind,'invalid_response');
 const s=await searchProviderOnce('searxng','公开资料',undefined,async()=>json({results:[{url:'http://127.0.0.1/',title:'不应显示'}]}),{searxngUrl:'http://localhost:8899'});
 assert.equal(s.kind,'invalid_response');
 const b=await searchProviderOnce('bing-rss','公开资料',undefined,async()=>new Response('<rss><channel><item><title>bad</title><link>http://127.0.0.1/</link></item></channel></rss>'));
 assert.equal(b.kind,'invalid_response');
});

test('Bing alternate hostname must be explicitly selected and never arbitrary or automatically followed',async()=>{
 for(const [bingHost,expected] of [['www.bing.com','www.bing.com'],['bad.example','cn.bing.com']]){
  let count=0;const r=await searchProviderOnce('bing-rss','公开资料',undefined,async(url,init)=>{count++;assert.equal(url.hostname,expected);assert.equal(init.redirect,'manual');return new Response('',{status:301,headers:{location:'https://other.example/'}})},{bingHost});
  assert.equal(r.endpoint,expected);assert.equal(r.kind,'unavailable');assert.equal(r.status,301);assert.equal(count,1);
 }
});
