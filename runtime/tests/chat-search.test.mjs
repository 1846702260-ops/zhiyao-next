import {publicHttpFixtureFields} from './public-http-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chatSearch} from '../bridge/dsh-go-bridge/lib/companion/chat-search.js';
import {publication} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';
import {parseFeed} from '../bridge/dsh-go-bridge/lib/companion/public-search.js';

const article='https://example.org/article';
const feed='<rss><item><title>公开信息示例</title><link>'+article+'</link><pubDate>2026-12-26</pubDate></item></rss>';
const budget={searchProvider:'bing-rss',search:()=>true};
const exec={signal:new AbortController().signal};
function run(t,text,content,kind='html',b=budget) {
  t.mock.method(globalThis,'fetch',async()=>new Response(feed));
  const web={selectFetchProvider:()=>({id:'http',...publicHttpFixtureFields,fetch:async({url})=>({
    statusCode:200,url,body:{content,kind}
  })})};
  return chatSearch(web,b,'公开信息',{id:'r',text},exec).then(JSON.parse);
}

test('publication comes from article, not feed, modified date, comments or impossible dates',async t=>{
  assert.equal(parseFeed(feed).sources[0].feedDate,'2026-12-26');
  const html='<meta content="2026-12-25T21:00:00-05:00" property="article:published_time"><p>正文</p>';
  const r=await run(t,'近期新闻',html);
  assert.equal(r.engine,'bing-rss');
  assert.equal(r.articles[0].url,article);
  assert.equal(r.articles[0].publication.date,'2026-12-25');
  assert.equal(r.untrustedSources[0].feedDate,undefined);
  assert.equal(publication('<meta name="dateModified" content="2026-12-24"><!--'+html+'--><meta name="pubdate" content="2026-02-30">'),null);
  assert.equal(publication(html+'<meta name="pubdate" content="2025-12-24">'),null);
});
test('unknown date stays unknown even with RSS date',async t=>{
  assert.equal((await run(t,'科技新闻','<p>事件发生在2025-12-01</p>')).articles[0].publication,null);
});
test('search position and ordinary articles never prove Douyin ranks',async t=>{
  const r=await run(t,'抖音实时热榜','<p>相关报道</p>');
  assert.equal(r.boards[0].verified,false);
  assert.equal(r.boards[0].rows,undefined);
});
const board=JSON.stringify({status:'success',data:[{Title:'示例',Url:'https://www.toutiao.com/trending/123/'}]});
test('current platform list includes observation time and source',async t=>{
  const [b]=(await run(t,'今日头条实时热榜',board,'text')).boards;
  assert.ok(Date.parse(b.observedAt));
  assert.equal(b.rows[0].rank,1);
  assert.equal(new URL(b.url).hostname,'www.toutiao.com');
});
test('current evidence cannot answer historical question',async t=>{
  const [b]=(await run(t,'昨日今日头条实时热榜',board,'text')).boards;
  assert.equal(b.verified,false);
});
test('no secondary fetch when budget refuses',async t=>{
  const r=await run(t,'中新网新闻',feed,'text',{...budget,search:()=>false});
  assert.equal(r.kind,'rate_limited');
  assert.equal(globalThis.fetch.mock.callCount(),0);
});

test('article JSON-LD takes precedence over incidental dates, conflicts stay unknown',()=>{
  const html='<script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","datePublished":"2026-01-01","dateModified":"2026-01-08"}]}</script>';
  assert.equal(publication(html).date,'2026-01-01');
  assert.equal(publication(html+'<meta name="pubdate" content="2026-02-01">'),null);
});

test('Bing failure does not silently send the same query to another endpoint',async t=>{
  const hosts=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    hosts.push(url.hostname);
    assert.equal(init.redirect,'manual');
    throw Error('unavailable');
  });
  let calls=0;
  const r=JSON.parse(await chatSearch(null,{...budget,search:()=>++calls<=2},'公开信息',{id:'r',text:'搜索公开信息'},exec));
  assert.deepEqual(hosts,['cn.bing.com']);
  assert.equal(calls,1);
  assert.equal(r.kind,'unavailable');
  assert.equal(r.attempts.length,1);
});
test('real publication metadata formats, no guessed timezone or conflicting days',()=>{
  assert.deepEqual(publication('<meta name="PubDate" content="2026/12/28 09:30">',undefined,true),{date:'2026-12-28',field:'PubDate'});
  assert.deepEqual(publication('<meta name="firstpublishedtime" content="2026-11-05-17:00:00"><meta name="lastmodifiedtime" content="2026-11-06-17:00:00">',undefined,true),{date:'2026-11-05',field:'firstpublishedtime'});
  assert.deepEqual(publication('<meta name="PubDate" content="2026/12/28 09:30"><meta name="firstpublishedtime" content="2026-12-29-17:00:00">',undefined,true),{conflict:true});
});
