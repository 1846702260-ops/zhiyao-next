// Synthetic native session events + production loader/generator. No outside
// model, provider, host, account or actual network is used in these tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zstdCompressSync} from 'node:zlib';
import {loadRecentChatContext,inheritRecentPublicProof} from '../bridge/dsh-go-bridge/lib/zy-life/chat-context.js';
import {privateAddress} from '../bridge/dsh-go-bridge/lib/zy-life/feed-evidence.js';
import {configuredPublicTopics,scopedFeedQueryViolation,createZyLifeGenerator,validPublicUrl} from '../bridge/dsh-go-bridge/lib/zy-life/generator.js';

const topic='星河图书馆公开的免费读书会与报名活动';
const instruction='我希望关注'+topic+'；只使用合成公开来源，避免私人资料，明确虚构示例，不要重复推荐。';
const calendar='https://example.com/starlight-library/calendar';
const reading='https://example.com/starlight-library/reading';
const unverified='https://example.com/starlight-library/unverified';
const privateWords='独家蓝鲸玻璃花园雕刻制作流程';
const answer='这是合成公开资料，网站 example.com 仅用于虚构示例。'+
  '根据正文，活动在一月举办，读书会不收费，报名须以活动公告为准。'.repeat(2)+
  ' 来源：example.com/starlight-library/calendar 和 example.com/starlight-library/reading';
function nativeContext(t,{mutate,reply=answer,ownerText='查询图书馆一月活动。另有'+privateWords+'，不要外传。'}={}){
  const home=mkdtempSync(join(tmpdir(),'b31-native-public-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const dir=join(home,'sessions','fixture','session-11111111-1111-1111-1111-111111111111');
  mkdirSync(dir,{recursive:true});
  let seq=0;
  const rec=(type,data)=>({type,seq:++seq,time:Date.now()+seq,data});
  const events=[
    {type:'session',id:'session-11111111-1111-1111-1111-111111111111',agentPreset:'dsh-go-companion'},
    rec('turn/start',{turn:7}),
    rec('user/message',{id:'owner-msg',source:{kind:'user',rpcId:'owner-rpc',principal:{kind:'owner'}},content:[{type:'text',text:ownerText}]}),
    rec('tool/call',{turn:7,step:2,callId:'read-call',name:'zy_web_read',arguments:JSON.stringify({urls:[calendar,reading]})}),
    rec('tool/result',{turn:7,step:2,message:{role:'tool',toolCallId:'read-call',source:{kind:'tool',callId:'read-call'},isError:false,
      content:[{type:'text',text:JSON.stringify({ok:true,items:[calendar,reading].map(url=>({ok:true,kind:'ok',url,text:'Synthetic public body for actual isolated read.'}))})}]}}),
    rec('assistant/message',{turn:7,message:{role:'assistant',id:'assistant-msg',source:{kind:'model'},content:[{type:'text',text:reply}]}}),
    rec('turn/end',{turn:7,reason:{kind:'completed'}}),
  ];
  mutate?.(events);
  writeFileSync(join(dir,'session.v4.jsonl.zstd'),zstdCompressSync(Buffer.from(events.map(x=>JSON.stringify(x)).join('\n')+'\n')));
  return loadRecentChatContext({home,instruction});
}

test('same real native-read URL removes only its assistant citation from public indexed address checks',t=>{
  const c=nativeContext(t);
  assert.equal(c.items.length,2);
  assert.match(c.items[1].text,/example\.com/);
  assert.equal(privateAddress(calendar,c.items,true),false);
  assert.equal(privateAddress(reading,c.items,true),false);
  assert.equal(privateAddress(calendar,c.items,false),true,'no current public index or explicit source scope only preserves gate');
  assert.equal(privateAddress(unverified,c.items,true),true,'another page on exact same host not proven');
  assert.equal(privateAddress(calendar,[...c.items,{role:'user',text:calendar}],true),true,'separate owner private appearance never waived');
  assert.equal(privateAddress(calendar,[...c.items,{text:calendar}],true),true,'memory/goal collision not waived');
  assert.equal(privateAddress(calendar,JSON.parse(JSON.stringify(c.items)),true),true,'serialized context cannot mint native proof');
  assert.equal(privateAddress(calendar,c.items.map(x=>inheritRecentPublicProof(x,{...x})),true),false,'actual in-process generator copy preserves proof');
  for(const u of ['http://127.0.0.1/a','https://192.168.1.20/admin','https://example.com/a?token=1'])
    assert.equal(validPublicUrl(u),null);
});

for(const [name,mutate] of [
  ['different call id',e=>{e[4].data.message.toolCallId='other-call';}],
  ['different result turn',e=>{e[4].data.turn=8;}],
  ['different result step',e=>{e[4].data.step=3;}],
  ['forged result source',e=>{e[4].data.message.source.kind='model';}],
  ['tool error',e=>{e[4].data.message.isError=true;}],
  ['search-only result',e=>{e[3].data.name='zy_search';}],
  ['redirected/unrequested URL',e=>{e[3].data.arguments=JSON.stringify({urls:[unverified]});}],
  ['guest source',e=>{e[2].data.source.principal.kind='guest';}],
  ['uncompleted turn',e=>{e[6].data.reason.kind='aborted';}],
  ['assistant message from another turn',e=>{e[5].data.turn=8;}],
  ['synthetic assistant text without real tool record',e=>{e.splice(3,2);}],
]){
  test('does not waive privacy when '+name,t=>{
    const c=nativeContext(t,{mutate});
    assert.equal(privateAddress(calendar,c.items,true),true);
  });
}

test('natural positive configured public topic, explicit exclusions and private same-word spans retained',()=>{
  assert.deepEqual(configuredPublicTopics(instruction),[topic]);
  assert.equal(scopedFeedQueryViolation(topic,[],instruction),null);
  assert.equal(scopedFeedQueryViolation(topic,[{text:topic+'私人资料'}],instruction),'verbatim-recent-chat');
  assert.equal(scopedFeedQueryViolation(topic+' '+privateWords,[],instruction+'；'+privateWords),'verbatim-recent-chat');
  assert.deepEqual(configuredPublicTopics('我希望关注'+topic+'；不要关注'+topic),[]);
  assert.equal(scopedFeedQueryViolation(topic,[],'我希望关注'+topic+'；不要关注'+topic),'excluded-public-topic');
});

test('production growth PLAN/search/read/compose reuses exact native public source through the generator; private query and fabricated source never leave',async t=>{
  const context=nativeContext(t);
  const outbound=[],reads=[],modelStages=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const target=new URL(typeof input==='string'?input:input.url??input.href);
    assert.ok(['www.bing.com','cn.bing.com'].includes(target.hostname),'outside network forbidden');
    outbound.push(target.searchParams.get('q'));
    assert.doesNotMatch(target.href,new RegExp(encodeURIComponent(privateWords)));
    return new Response('<rss><channel>'+[calendar,reading,unverified].map((url,i)=>
      '<item><title>星河图书馆公开读书会 '+i+'</title><link>'+url+'</link><description>星河图书馆免费读书会与报名活动合成公开文档。</description></item>').join('')+'</channel></rss>',{status:200});
  });
  const fact='星河图书馆合成公开活动于一月举行，报名免费，地点为二楼东厅。';
  const selection={provider:'synthetic-test',model:'synthetic-model',reasoningEffort:'low'};
  const provider={id:'http',limits:{maxResponseBytes:1048576},followAndRead(){throw Error('fixture only');},
    requestOnce(){throw Error('fixture only');},readCapped(){throw Error('fixture only');},async fetch({url}){
      assert.ok([calendar,reading].includes(url),'Only actual authorized native public sources read');
      reads.push(url);return {url,statusCode:200,body:{kind:'text',content:fact+' 合成示例正文用于隔离验证，未连接真实账户。'}};
    }};
  const webCtx={get(name){
    if(name==='zyResearchBudget')return {searchProvider:'bing-rss',search:async()=>true,authorizeCall:async()=>true};
    if(name==='zyOwnerPolicy')return {context:()=>''};
    if(name==='web')return {selectFetchProvider:()=>provider};
    if(name==='llm')return {prepareCall:async config=>({config,async *stream(options){
      let output;
      const input=JSON.parse(options.messages[0].content[0].text);
      if(options.system.includes('检索规划器')){
        modelStages.push('plan');output={goal:'合成公开主题',queries:[{q:topic,engine:'bing-rss'},{q:privateWords,engine:'bing-rss'}],
          checks:[{url:unverified,kind:'web',title:'不是已核验来源'}],controls:[]};
      }else if(options.system.includes('检索反思')||options.system.includes('检索复核')||Array.isArray(input.articles)){
        modelStages.push('refine');output={readIds:[0,1],stop:true,nextQueries:[],checks:[],controls:[]};
      }else{
        modelStages.push('compose');
        assert.ok(input.sources.some(s=>s.url===calendar));
        assert.ok(input.sources.some(s=>s.url===reading));
        assert.ok(!input.sources.some(s=>s.url===unverified));
        output=[{title:'星河图书馆合成公开活动',summary:'合成示例，报名免费，地点二楼东厅。',whyCreated:'主人配置的公开活动主题',source:{url:calendar,title:'合成公开公告'},
          eventAt:null,verification:'unverified',primarySource:false,evidence:[{ref:calendar,quote:fact}],topic:'读书会',entity:'synthetic-reading',valueScore:1}];
      }
      yield {type:'text-delta',text:JSON.stringify(output)};
      yield {type:'usage',usage:{inputTokens:15,outputTokens:5,totalTokens:20}};
      yield {type:'finish',reason:{kind:'stop'}};
    }})};
  }};
  const generate=createZyLifeGenerator({webCtx,now:()=>Date.now()});
  const result=await generate({instruction,recentContext:context.items,contextAvailable:true,modelSelection:selection,budgetUnits:3,researchBudget:{maxQueries:3,maxReads:2},maxItems:2});
  assert.deepEqual(outbound,[topic]);
  assert.deepEqual(new Set(reads),new Set([calendar,reading]));
  assert.deepEqual(modelStages,['plan','refine','compose']);
  assert.equal(result.usage.pagesRead,2);
  assert.equal(result.usage.researchDiagnostic.candidates,2);
  assert.ok(result.usage.trace.some(x=>x.blocked===true));
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].source.url,calendar);
  assert.equal(result.items[0].evidence[0].quote,fact);
});
