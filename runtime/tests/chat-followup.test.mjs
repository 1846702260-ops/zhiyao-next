import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hostClock} from '../bridge/dsh-go-bridge/lib/companion/env-info.js';
import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';
import {chatSearch,hotIntent,hotReply} from '../bridge/dsh-go-bridge/lib/companion/chat-search.js';
import {transformFor} from '../bridge/dsh-go-bridge/lib/companion/control-check.js';

const agent={session:{},id:'test'};
const signal=new AbortController().signal;
const decision={kind:'enter',messages:[]};
function claim(c,text,turn,a=agent) {
  c.claim(a,{source:{kind:'user',rpcId:'rpc'+turn},content:[{type:'text',text}]},turn);
}
test('clock uses Shanghai midnight and trusted date question takes no model inference',async()=>{
  assert.match(hostClock(new Date('2026-12-25T16:00:01Z')).local,/2026年12月26日 星期六 00:00:01/);
  const c=createControl();
  claim(c,'今天几号？',1);
  assert.match(transformFor((await c.prepare(agent,decision)).messages),/北京时间/);
  c.end(agent.session);
  claim(c,'今天几号去开会',2);
  assert.equal(await c.prepare(agent,decision),decision);
});
test('host sampling time only follows a real env call on the same session',async()=>{
  const c=createControl();
  claim(c,'看一下电脑状态',1);
  const s=JSON.parse(await c.run({action:'env'},{agent,signal}));
  c.end(agent.session);
  const other={session:{}};
  claim(c,'什么时候看的',2,other);
  assert.equal(await c.prepare(other,decision),decision);
  claim(c,'什么时候看的',2);
  assert.ok(transformFor((await c.prepare(agent,decision)).messages).includes(s.sampledAt.local));
  c.end(agent.session);
  claim(c,'什么时候看的',3);
  assert.equal(await c.prepare(agent,decision),decision);
});
test('short confirmation only accepts the offered non-ranking news fallback',()=>{
  assert.equal(hotIntent('好'),undefined);
  const origin={hot:hotIntent('查询一下抖音热点')};
  const answer=hotReply({boards:[{platform:'抖音',kind:'no_results',url:'https://www.douyin.com/hot',verified:false}]},origin);
  assert.match(answer,/无法确认名次/);
  assert.equal(hotIntent('好',origin),'全网热点');
  assert.equal(hotIntent('今日头条',origin),'今日头条实时热榜');
  assert.equal(hotIntent('不要搜索抖音热点',origin),undefined);
  assert.equal(hotIntent('今日头条'),undefined);
  const general=hotReply({engine:'bing-rss-public',articles:[{kind:'ok',publication:{date:'2026-12-26'},title:'新闻',url:'https://www.chinanews.com.cn/a'}]},{});
  assert.match(general,/不代表全网热榜/);
  assert.match(general,/2026-12-26/);
});
test('only a complete leading ten from the native truncated board can be ranked',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('<rss><item><link>https://example.org/a</link></item></rss>'));
  const rows=Array.from({length:11},(_,i)=>({Title:'含有 }, " 和 ] 的标题'+i,Url:'https://www.toutiao.com/trending/'+i+'/',sub:[1,2]}));
  let content=JSON.stringify({data:rows}).slice(0,-20);
  const web={selectFetchProvider:()=>({id:'http',fetch:async({url})=>({url,statusCode:200,truncated:true,body:{kind:'text',content}})})};
  const get=async()=>JSON.parse(await chatSearch(web,{searchProvider:'bing-rss',search:()=>true},'今日头条热榜',{text:'今日头条',hot:'今日头条实时热榜'},{signal})).boards[0];
  const board=await get();
  assert.equal(board.rows.length,10);
  assert.equal(board.rows[9].rank,10);
  content=JSON.stringify({data:rows.slice(0,10)}).slice(0,-20);
  assert.equal((await get()).verified,false);
  content=JSON.stringify({data:[null,...rows]}).slice(0,-20);
  assert.equal((await get()).verified,false);
});
test('one brief clarification preserves platform context but not an authorization to search',async()=>{
  const c=createControl();
  claim(c,'查询一下抖音热点',1);
  c.end(agent.session);
  claim(c,'再查想',2);
  assert.equal(await c.prepare(agent,decision),decision);
  c.end(agent.session);
  claim(c,'今日头条',3);
  assert.match((await c.prepare(agent,decision)).messages.at(-1).content[0].text,/今日头条实时热榜/);
});
