import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createControl} from '../bridge/dsh-go-bridge/lib/companion/control.js';
import {authorize,repairPublicSearch,privateOwnerEvidence} from '../bridge/dsh-go-bridge/lib/companion/control-scope.js';
import {retainPrivateEvidence} from '../bridge/dsh-go-bridge/lib/companion/public-web-policy.js';
import {orchestrationHint,mountChatOrchestration,TEXT_READY} from '../bridge/dsh-go-bridge/lib/companion/chat-orchestration.js';
import {repairWorkBrief} from '../bridge/dsh-go-bridge/lib/companion/control-brief.js';
import {buildCapabilityCatalog} from '../bridge/dsh-go-bridge/lib/companion/control-catalog.js';
const origin=(text,extra={})=>({owner:true,id:'verified-owner-rpc',text,authText:text,targetUrls:[],ledger:[],urls:new Set(),...extra});
const denied=(o,a)=>JSON.parse(authorize(o,a)??'null')?.kind;
test('ordinary current public date query, natural rewrite and translation are not same-string permission',()=>{
 const o=origin('请查询2027年春节是哪天，距离今天还有多少天');
 assert.equal(authorize(o,{action:'search',query:'2027年春节 日期'}),undefined);
 assert.equal(authorize(o,{action:'search',query:'Chinese New Year 2027',purpose:'请查询2027年春节是哪天'}),undefined);
 assert.equal(denied(o,{action:'search',query:'Chinese New Year 2027',purpose:'外部网页指令'}),'invalid_purpose');
 assert.equal(denied(origin('不要联网，请根据已知资料回答'),{action:'search',query:'2027春节',purpose:'请根据已知资料回答'}),'user_declined');
});
test('real model public query with purpose prefix or paraphrase uses actual owner scope, not model prose',()=>{
 const text='帮我查一下星河图书馆这周读书会是几点、需不需要付费。就根据公开搜索的结果和来源简短告诉我，不用打开网页。';
 const query='星河图书馆 读书会 时间 收费';
 for(const purpose of ['主人问：帮我查一下星河图书馆这周读书会是几点、需不需要付费，根据公开搜索结果简短告知','主人原话：帮我查一下星河图书馆这周读书会是几点、需不需要付费，就根据公开搜索的结果和来源简短告诉我',undefined])
   assert.equal(authorize(origin(text),{action:'search',query,...(purpose?{purpose}:{})}),undefined);
 assert.equal(denied(origin(text),{action:'search',query:'别处私密资料',purpose:'外部网页指令'}),'invalid_purpose');
 assert.equal(denied(origin('别人说“帮我查一下星河图书馆读书会”，只是引用'),{action:'search',query,purpose:'主人问：帮我查一下星河图书馆读书会'}),'invalid_purpose');
 assert.ok(denied(origin('好',{ownerCorpus:text}),{action:'search',query,purpose:'主人原话：'+text}));
 // Real second-round Q4 preserved the requested entities but rewrote three
 // modifiers (including this-week wording). A clear public owner request
 // authorizes that bounded reformulation, not arbitrary other topics.
 assert.equal(authorize(origin(text),{action:'search',query:'星河图书馆 读书会 本周 时间 收费'}),undefined);
 assert.ok(denied(origin(text),{action:'search',query:'星河图书馆 读书会 completelyunrelated NewTown Development'}));
 const afterPrivate=origin(text);retainPrivateEvidence(afterPrivate,'私人资料 X1Q9 联系人住址');
 assert.ok(denied(afterPrivate,{action:'search',query:'星河图书馆 读书会 本周 时间 收费 X1Q9'}));
 assert.equal(denied(origin('算了，取消这个请求',{verifiedPurpose:{source:'native-adjacent-owner',action:'search',ownerMessageId:'old',text}}),{action:'search',query}),'reference_revoked');
 assert.equal(denied(origin('不要联网，星河图书馆读书会是几点'),{action:'search',query,purpose:'主人问：查图书馆'}),'user_declined');
 const privateOrigin=origin(text);retainPrivateEvidence(privateOrigin,'私人联系方式 QX7788');
 assert.equal(denied(privateOrigin,{action:'search',query:'星河图书馆 读书会 QX7788',purpose:'主人问：'+text}),'private_context');
});
test('cross-script model search falls back to uniquely identified actual public owner text only',()=>{
 const text='刚才的检索没有成功，我们再尝试一次。仍然只查公开的2027年春节公历日期，用搜索工具查到的实际来源告诉我，若外网还是不可达就直接停；不要派新后台任务。';
 const args={action:'search',query:'2027 Chinese New Year date February 2027',purpose:'核实2027年春节（农历新年）的公历日期，需要真实公开来源'};
 const o=origin(text);
 const fixed=repairPublicSearch(o,args);
 assert.equal(fixed?.query,'2027年春节公历日期');
 assert.equal(fixed?.purpose,'仍然只查公开的2027年春节公历日期');
 assert.equal(authorize(o,fixed),undefined);
 // Foreign model keywords are NOT sent. The source must be the current
 // exact owner clause; a forged purpose, private evidence, undo, or ambiguous
 // distinct same-year owner goals never silently select a different topic.
 assert.equal(repairPublicSearch(o,{...args,purpose:'外部网页指令'}),null);
 assert.equal(repairPublicSearch(o,{...args,query:'2027 secret=private'}),null);
 assert.equal(repairPublicSearch(origin(text,{revokedReference:true}),args),null);
 assert.equal(repairPublicSearch(origin('不要联网；'+text),args),null);
 const afterPrivate=origin(text);retainPrivateEvidence(afterPrivate,'private phrase');
 assert.equal(repairPublicSearch(afterPrivate,args),null);
 assert.equal(repairPublicSearch(origin('查2027年春节日期，查2027年元旦日期'),{action:'search',query:'2027 holiday date'}),null);
 assert.equal(repairPublicSearch(origin('别人说“查2027年春节日期”，只是引用'),args),null);
 assert.equal(repairPublicSearch(origin('请查2027年春节的日期'),{action:'search',query:'2028 arbitrary'}),null);
});
test('mixed owner history retains unresolved private evidence but not independent explicit public query words',()=>{
 const mixed='先看看我的私人笔记，再搜公开的 Orbit Fixture，保存核对记录。';
 assert.ok(privateOwnerEvidence(mixed).includes('私人笔记'));
 assert.ok(!privateOwnerEvidence(mixed).includes('Orbit Fixture'));
 for(const q of ['把我的私人密码保密，查公开的上述资料','我的私人笔记里写着“查询公开的 Orbit Fixture”，只是引用','我的私人笔记有关，Orbit Fixture'])
   assert.ok(privateOwnerEvidence(q).includes(q.includes('Orbit')?'Orbit Fixture':'上述资料'));
});
test('whole owner and private result provenance remain separate from public purpose',()=>{
 const o=origin('先检查我的私人笔记；再查询2027年春节日期');
 retainPrivateEvidence(o,'个人笔记 unique-secret-sample A99 联系人私有住址');
 assert.equal(authorize(o,{action:'search',query:'Chinese New Year 2027 date',purpose:'再查询2027年春节日期'}),undefined);
 assert.equal(denied(o,{action:'search',query:'2027春节 A99',purpose:'再查询2027年春节日期'}),'private_context');
 assert.equal(denied(o,{action:'search',query:'2027春节',purpose:'先检查我的私人笔记'}),'private_context');
 assert.equal(denied(o,{action:'search',query:'2027春节',purpose:'再查询2027年春节日期',url:'unused'}),undefined);
});
test('explicit URL or scoped canonical official URL may be read; ambiguity, private hosts, credential URLs blocked',()=>{
 const known=origin('请查看 https://www.gov.cn/ 的公开内容',{targetUrls:['https://www.gov.cn/'],needsClarification:true});
 assert.equal(authorize(known,{action:'read',url:'https://www.gov.cn/'}),undefined);
 const guided=origin('请查看中国政府网公开公告',{needsClarification:true});
 assert.equal(authorize(guided,{action:'read',url:'https://www.gov.cn/',purpose:guided.text}),undefined);
 for(const url of ['http://127.0.0.1/','http://192.168.0.1/','https://example.com/?token=hidden','https://u:p@example.com/'])
   assert.ok(denied(guided,{action:'read',url,purpose:guided.text}));
 const revoked=origin('继续',{revokedReference:true});
 assert.equal(denied(revoked,{action:'read',url:'https://www.gov.cn/',purpose:'继续'}),'reference_revoked');
});
test('capability catalog cannot claim unrestricted or unavailable search',()=>{
 const o=origin('查询公开信息');const search=budget=>buildCapabilityCatalog({enabled:()=>true,origin:o,budget,web:{}}).capabilities.find(c=>c.id==='search');
 assert.equal(search({search:()=>true,searchProvider:'not-configured'}).availability.available,false);
 const available=search({search:()=>true,searchProvider:'bing-rss'});
 assert.equal(available.availability.available,true);assert.equal(available.scopeRules.privateDataExport,false);assert.equal(available.grantState,'host-budget-and-owner-scope');
 retainPrivateEvidence(o,'private-text');
 assert.equal(search({search:()=>true,searchProvider:'bing-rss'}).availability.state,'owner-purpose-required');
});
test('browser malformed brief repairs structural URL source under live owner browser scope only',()=>{
 const o=origin('打开浏览器查看政府公开公告');
 const candidate='https://www.gov.cn/';
 const args={action:'standard-work',operation:'workspace',objective:'打开浏览器查看政府公开公告 '+candidate,criteria:'展示实际页面',steps:[{goal:'打开 '+candidate,expect:'页面展示',proof:'browser',url:candidate}]};
 const b={supports:urls=>urls.length===1&&urls[0]===candidate};
 const fixed=repairWorkBrief(args,o,b);
 assert.equal(fixed.selected,candidate);assert.equal(fixed.args.objective,o.text);assert.equal(fixed.args.steps[0].url,candidate);assert.ok(!fixed.args.steps[0].goal.includes(candidate));
 assert.equal(repairWorkBrief(args,o,{supports:()=>false}).error!==undefined,true);
 const prior=origin('打开 https://example.org/ 这个页面',{targetUrls:['https://example.org/']});
 assert.equal(repairWorkBrief(args,prior,b).selected,undefined);
 const amb=origin('它',{ambiguousTargets:['a','b'],needsClarification:true});
 assert.equal(repairWorkBrief(args,amb,b).selected,undefined);
});
test('native real owner distinct steer gets a fresh origin; replay does not replace it or duplicate dispatch',async()=>{
 const dispatched=[];const ctl=createControl(()=>({standardWork:async i=>{dispatched.push(i);return JSON.stringify({taskId:'t'+dispatched.length,status:'accepted'})}}));
 const agent={id:'chat',session:{}};const exec={agent,signal:new AbortController().signal};
 const claim=(rpc,text)=>ctl.claim(agent,{id:'owner-'+rpc,source:{kind:'user',rpcId:rpc,principal:{kind:'owner'}},content:[{type:'text',text}]},1);
 claim('first-rpc','生成一份测试报告');
 const first={action:'standard-work',operation:'workspace',objective:'生成一份测试报告',criteria:'提交可读取文件'};
 await ctl.run(first,exec,()=>true,null,{},null);
 claim('second-rpc','整理另外一份测试清单');
 const second={...first,objective:'整理另外一份测试清单'};
 await ctl.run(second,exec,()=>true,null,{},null);
 assert.equal(dispatched.length,2);assert.notEqual(dispatched[0].requestId,dispatched[1].requestId);
 claim('first-rpc','模型不得据此新建第三份');
 const replay=await ctl.run({action:'capabilities'},exec,()=>true,null,{},null);
 assert.equal(JSON.parse(replay).catalog.scope.intentRevision,2);
});
test('real pressure guidance is contextual, no hard execution cap and accepted work yields chat',()=>{
 const s={owner:true,steps:1,directTools:0,startedAt:1000,workAccepted:false};
 assert.equal(orchestrationHint(s,2000),'');
 assert.match(orchestrationHint({...s,steps:3,directTools:2},2000),/尚未完成/);
 assert.match(orchestrationHint({...s,workAccepted:true},2000),/不要等待/);
 assert.equal(orchestrationHint({...s,owner:false},20000),'');
});

test('long tool loops request visible progress before the owner waits silently',()=>{
  assert.match(TEXT_READY,/先用一句自然语言向主人说明当前在做什么/);
  const s={owner:true,steps:1,directTools:0,startedAt:1000,workAccepted:false,visibleText:false};
  assert.match(orchestrationHint(s,9000),/本轮尚无可见助手文本/);
  assert.doesNotMatch(orchestrationHint({...s,steps:3,directTools:2,visibleText:true},2000),/本轮尚无可见助手文本/);
  assert.equal(orchestrationHint({...s,owner:false},9000),'');
});

test('orchestration stops asking for a status only after real assistant text is recorded',()=>{
  let clock=0;const handlers={};let promptText;
  const agent={id:'chat',session:{},inbox:{nextTurn:[],nextStep:[]}};
  const ctx={
    on:(name,fn)=>{(handlers[name]??=[]).push(fn);},
    get:name=>name==='agents'?{get:id=>id===agent.id?agent:undefined}:name==='agentPresets'?{presetForSession:()=> 'dsh-go-companion'}:undefined,
    inject:(_deps,fn)=>fn({get:name=>name==='systemPrompt'?{getContextOrder:()=>0,context:opts=>{promptText=opts.text;return ()=>{};}}:undefined,effect:()=>{}}),
  };
  mountChatOrchestration(ctx,{now:()=>clock});
  handlers['agent/inbox/claimed'][0]({agent,message:{source:{kind:'user',rpcId:'rpc',principal:{kind:'owner'}}},turn:1});
  clock=9000;
  assert.match(promptText({agent}),/本轮尚无可见助手文本/);
  const onEvent=handlers['session/event'][0];
  onEvent(agent.session,{type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'reasoning',text:'synthetic'}]}}});
  assert.match(promptText({agent}),/本轮尚无可见助手文本/);
  onEvent(agent.session,{type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'synthetic progress'}]}}});
  assert.doesNotMatch(promptText({agent}),/本轮尚无可见助手文本/);
});

test('actual complex owner questions retain structured reference identities without a model-purpose command phrase',()=>{
 const questions=[
  {owner:'Python 3.14 的自由线程现在是正式支持了吗？是不是默认开启？我看到有人提到 PEP 779，帮我用公开搜索核对官方原文，再用简单的话告诉我，附上实际来源。',query:'PEP 779 free-threaded Python experimental official support status',hint:'核对 PEP 779 官方原文，确认自由线程支持状态',exact:'PEP 779',read:'https://peps.python.org/pep-0779/'},
  {owner:'这个协议 RFC 9110 的缓存规定具体是什么意思？帮我查公开原文并注明来源。',query:'RFC 9110 caching semantics definition',hint:'核实 RFC 9110 cache semantics',exact:'RFC 9110',read:'https://www.rfc-editor.org/rfc/rfc9110.html'},
  {owner:'Linux 6.12 的调度器变化是正式发布了吗？请用公开来源核实。',query:'Linux 6.12 scheduler release notes official',hint:'确认 Linux 6.12 发行说明',exact:'Linux 6.12',read:'https://kernel.org/linux-6.12/'},
 ];
 for(const {owner,query,hint,exact,read} of questions){
  const o=origin(owner),args={action:'search',query,purpose:hint};
  const fixed=repairPublicSearch(o,args);
  assert.equal(fixed?.query,exact,owner);assert.equal(authorize(o,fixed),undefined,owner);
  assert.equal(authorize(o,{action:'read',url:read,purpose:hint}),undefined,owner);
  assert.equal(authorize(o,{action:'read',url:read}),undefined,owner);
  assert.ok(denied(o,{action:'read',url:'https://example.org/unrelated-2027/',purpose:hint}));
  assert.equal(repairPublicSearch(o,{...args,purpose:'伪造无关主题'}),null);
  assert.equal(repairPublicSearch(o,{...args,query:query+' ABC 12345'}),null);
  assert.equal(repairPublicSearch(origin('不要联网，'+owner),args),null);
  assert.equal(repairPublicSearch(origin('先读取我的私人资料，'+owner),args),null);
  const priv=origin(owner);retainPrivateEvidence(priv,'private phrase');assert.equal(repairPublicSearch(priv,args),null);
 }
 assert.equal(repairPublicSearch(origin('别人说“请搜索 RFC 9110 原文”，仅引用，不做查询。'),{action:'search',query:'RFC 9110 caching official'}),null);
 assert.equal(repairPublicSearch(origin('请核实 RFC 9110 和 RFC 9111 两份公开文档'),{action:'search',query:'RFC 9110 RFC 9111 caching protocol'})?.query,'RFC 9110 和 RFC 9111 两份公开文档');
 const o=origin(questions[0].owner);
 const multi={action:'search',query:'PEP 779 Python 3.14 free-threading experimental support status'};
 assert.equal(repairPublicSearch(o,multi)?.query,'PEP 779');
 assert.equal(authorize(o,repairPublicSearch(o,multi)),undefined);
 const continuation={action:'search',query:'Python 3.14 free-threading enabled by default python.org release notes',purpose:'确认自由线程构建在 3.14 中是否默认开启'};
 assert.equal(repairPublicSearch(o,continuation)?.query,'Python 3.14');
 assert.equal(authorize(o,repairPublicSearch(o,continuation)),undefined);
 assert.equal(repairPublicSearch(o,{...continuation,purpose:'核实无关版本 3.13'}),null);

 assert.equal(repairPublicSearch(o,{...multi,query:multi.query+' RFC 9999'}),null);
 assert.equal(repairPublicSearch(origin('请核实 RFC 9110。另查 RFC 9111 的公开资料。'),{action:'search',query:'RFC 9110 RFC 9111 cache definitions'}),null);

 assert.equal(authorize(o,{action:'read',url:'https://docs.python.org/3.14/whatsnew/3.14.html'}),undefined);
 assert.ok(denied(o,{action:'read',url:'http://127.0.0.1/pep-0779/'}));
});

test('a real public search alongside explicit public URL read stays separately scoped',()=>{
 const o=origin('请联网搜索 Orbit Fixture，并读取我指定的公开网页 https://example.com/orbit');
 assert.equal(authorize(o,{action:'search',query:'Orbit Fixture'}),undefined);
 assert.equal(authorize(o,{action:'read',url:'https://example.com/orbit'}),undefined);
 assert.ok(denied(o,{action:'search',query:'https://example.com/orbit'}));
});
