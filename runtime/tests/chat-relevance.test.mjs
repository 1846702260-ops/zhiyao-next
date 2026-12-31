import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chatSearch} from '../bridge/dsh-go-bridge/lib/companion/chat-search.js';
import {lookup} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';
import {focusedText,relevant} from '../bridge/dsh-go-bridge/lib/companion/search-relevance.js';

const signal=new AbortController().signal;
const source=(title,url='https://example.org/a')=>({url,title});
test('a city alone is not a transit answer; fragments deduplicate',()=>{
  const ranked=relevant('广州地铁乘车码',[source('广州市政府','https://example.org/'),
    source('广州地铁乘车码开通方式'),source('广州地铁乘车码开通方式','https://example.org/a#mark')]);
  assert.equal(ranked.sources.length,1);
  assert.match(ranked.sources[0].title,/开通/);
});
test('long document excerpts retain the requested identifier within the cap',()=>{
  const text=focusedText('介绍'.repeat(30000)+' Path.read_text(encoding=None) ','Path.read_text 文档',14000);
  assert.ok(text.length<=14000);
  assert.match(text,/Path.read_text/);
});
test('weak results trigger a new authorized query; denied fallback makes no request',async t=>{
  const old=process.env.ZY_SEARXNG_URL;
  process.env.ZY_SEARXNG_URL='http://127.0.0.1:8899';
  t.after(()=>{if (old===undefined) delete process.env.ZY_SEARXNG_URL;else process.env.ZY_SEARXNG_URL=old;});
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'error');
    requests.push([url.hostname,url.searchParams.get('q')]);
    if (url.hostname==='127.0.0.1') return Response.json({results:[source('Python 首页')]});
    return new Response('<rss><item><title>Python pathlib read_text</title><link>https://docs.python.org/3/library/pathlib.html</link></item></rss>');
  });
  const query='Python pathlib read_text';
  for (const allow of [false,true]) {
    requests.length=0;
    const grants=[];
    const budget={searchProvider:'searxng',search:(_,id)=>{grants.push(id);return id==='searxng'||allow;}};
    const r=JSON.parse(await lookup(null,budget,query,{id:'r',text:query},{signal},{chat:true}));
    assert.deepEqual(grants,['searxng','bing-rss']);
    assert.equal(requests.length,allow?2:1);
    assert.equal(r.kind,allow?'ok':'rate_limited');
    if (allow) {
      assert.equal(r.engine,'bing-rss-public');
      assert.notEqual(requests[0][1],requests[1][1]);
    }
  }
});
test('platform time and explicit positions are mandatory; reject stale, duplicate and missing ranks',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('<rss><item><title>抖音热点</title><link>https://example.org</link></item></rss>'));
  const stamp=new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ');
  for (const [time,ranks,ok] of [[stamp,[2,1],true],['2021-01-01 00:00:00',[1],false],[stamp,[1,1],false],[stamp,[2],false]]) {
    const content=JSON.stringify({status_code:0,data:{active_time:time,word_list:ranks.map(position=>({word:'话题'+position,position}))}});
    const web={selectFetchProvider:()=>({id:'http',fetch:async({url})=>({url,statusCode:200,body:{kind:'text',content}})})};
    const result=JSON.parse(await chatSearch(web,{searchProvider:'bing-rss',search:()=>true},'抖音热点',{text:'查询一下抖音热点'},{signal}));
    assert.equal(result.boards[0].verified,ok);
    if (ok) assert.equal(result.boards[0].rows[0].title,'话题1');
  }
});
