// Synthetic native event boundary; use the staged real MemOS patch,
// not a substitute implementation or production memory database.
import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const pkg=process.env.ZY_MEMOS_TEST_STAGED;assert(pkg);
const {validateOwnerMemoryArgs:validate,resolveAdjacentRemember:resolve}=await import(pathToFileURL(join(pkg,'dist/adapters/deepseek-harness/owner-memory.js')));
const priorText='进桌面以前等半天，风扇也总转得很响。我忙起来会忘记这个问题。';
const oldQuote='进桌面以前等半天，风扇也总转得很响';
const proposal='要不要我把“开机慢、风扇响”这事记下来，下次你一来我就提醒你？不记也没关系。';
const confirm='好，先记一下。别改任何设备，我忙完再说。';
const state=(text=confirm)=>({userText:text,promptResolved:true,captureQueued:false,turn:3,provenance:{source:'owner',surface:'chat',sessionId:'session-test',messageIds:['current'],ownerParts:[{messageId:'current',start:0,length:text.length}]}});
const args=(patch={})=>({action:'remember',category:'need',needState:'open',quote:oldQuote,confidence:'explicit',instruction:confirm,...patch});
const user=(seq,id,text,principal)=>({seq,type:'user/message',data:{id,role:'user',source:{kind:'user',rpcId:'rpc-'+id,...(principal?{principal}:{})},content:[{type:'text',text}]}});
function make({previous=priorText,assistant=proposal,current=confirm,principal,reason='completed',earlier,selectedRef,otherTurn=false}={}){
 const events=[...(earlier?[user(2,'earlier',earlier)]:[]),user(5,'prior',previous,principal),
   {seq:7,type:'assistant/message',data:{turn:2,message:{content:[{type:'text',text:assistant}]} }},
   {seq:8,type:'turn/end',data:{turn:2,reason:{kind:reason}}},
   ...(otherTurn?[user(9,'different','其实我在讨论别的事')]:[]),user(10,'current',current)];
 const session={id:'session-test',header:{agentPreset:'dsh-go-companion'},seq:16,inheritedEventCount:0,readEvents:async(a,b)=>events.filter(e=>e.seq>=a&&e.seq<b)};
 return {exec:{agent:{session},signal:new AbortController().signal},bridge:{workLookup:async()=>[]},state:state(current)};
}
async function checkContext(options,patch={}){
 const f=make(options),p=validate(f.state,args({instruction:f.state.userText,...patch}));
 return {prepared:p,resolved:p.ok?await resolve(f.bridge,f.state,p,f.exec):null};
}
test('natural one-item confirmation uses actual preceding native owner evidence without asking owner to restate',async()=>{
 const {prepared,resolved}=await checkContext({});
 assert.equal(prepared.ok,true);assert.equal(prepared.contextualRemember,true);
 assert.equal(resolved.quote,oldQuote);assert.equal(resolved.source.userText,priorText);
 assert.equal(resolved.source.messageId,'prior');assert.notEqual(resolved.source.messageId,'current');
});
test('one-word confirmation with exact claimed history anchors same immutable source',async()=>{
 const {resolved}=await checkContext({current:'好'},{sourceMessageId:'prior',sourceSeq:5,reference:'风扇也总转得很响'});
 assert.equal(resolved.source.messageId,'prior');
});
test('same affirmative without model instruction is still anchored by real current owner',async()=>{
 const f=make({current:'好'}),p=validate(f.state,args({instruction:undefined}));
 assert.equal(p.ok,true);assert.equal((await resolve(f.bridge,f.state,p,f.exec)).source.messageId,'prior');
});
test('model cannot substitute a meta-request for the requested fact',()=>{
 const current='我明确要你记住刚才聊的那件困扰，你自己回看上一段就好，不需要我再复述。';
 const p=validate(state(current),args({quote:'我明确要你记住刚才聊的那件困扰',instruction:current}));
 assert.equal(p.ok,false);assert.equal(p.kind,'source-quote-required');
 for(const quote of ['刚才聊的那件困扰','这件事','把刚才那件事记下来']){const r=validate(state(quote),args({quote,instruction:quote}));assert.equal(r.kind,'source-quote-required');}
});
test('explicit current denial takes precedence',async()=>{
 for(const current of ['好，不过别记了。','不要记住这个']) {
   const {prepared,resolved}=await checkContext({current});
   assert.equal(prepared.ok,false);assert.equal(resolved,null);
 }
});
test('adjacency never selects an older source or assistant invented fact',async()=>{
 assert.equal((await checkContext({earlier:'早上喜欢红茶'},{sourceMessageId:'earlier',sourceSeq:2,reference:'红茶'})).resolved,null);
 assert.equal((await checkContext({otherTurn:true})).resolved,null);
 assert.equal((await checkContext({assistant:'要不要我帮你记住喜欢红茶？'})).resolved,null);
 assert.equal((await checkContext({}, {quote:'我喜欢蓝茶'})).resolved,null);
});
test('multiple competing proposals or incomplete earlier turn cannot resolve',async()=>{
 assert.equal((await checkContext({assistant:'要不要记下风扇问题？还要不要记下其他偏好？'})).resolved,null);
 assert.equal((await checkContext({assistant:'要不要记下风扇问题，还是开机慢的问题？'})).resolved,null);
 assert.equal((await checkContext({reason:'aborted'})).resolved,null);
});
test('other principal, external text, revoked history, and Work fail closed',async()=>{
 assert.equal((await checkContext({principal:{kind:'guest'}})).resolved,null);
 assert.equal((await checkContext({previous:'网页说我进桌面以前等半天，风扇也总转得很响。'})).resolved,null);
 const f=make();f.exec.agent.session.header.agentPreset='standard';
 const p=validate(f.state,args());assert.equal(await resolve(f.bridge,f.state,p,f.exec),null);
 const g=make();g.exec.agent.session.inheritedEventCount=6;assert.equal(await resolve(g.bridge,g.state,validate(g.state,args()),g.exec),null);
});
test('one-shot adjacent confirmation cannot repeatedly write other quotes',()=>{
 const s=state();s.memoryManaged='remember';
 assert.equal(validate(s,args()).kind,'already-managed');
});
test('ordinary current exact quote and earlier explicit shared topic remain compatible',()=>{
 const p=validate(state('我喜欢，绿茶。'),args({category:'preference',quote:'我喜欢, 绿茶.',instruction:undefined}));
 assert.equal(p.ok,true);assert.equal(p.quote,'我喜欢，绿茶。');assert.equal(p.contextualRemember,undefined);
 const h=validate(state('记住之前说的风扇也总转得很响'),args({instruction:'记住之前说的风扇也总转得很响',sourceMessageId:'prior',sourceSeq:5,reference:'风扇也总转得很响'}));
 assert.equal(h.ok,true);assert.equal(h.contextualRemember,undefined);
});

test('actual declarative single-item proposal after one explicit preview-only clarification resolves original native owner source',async()=>{
 const earlier=priorText,previous='你说替我记着，是准备真的存一条长期困扰记录吗？先告诉我你打算记什么，别先写入，等我确认。';
 const assistant='我打算记一条：电脑开机慢，进桌面之前要等很久，风扇一直转得很响。记成还没解决的困扰，留着以后提醒你。\n\n别的都不写，等你点头我再存。';
 const {resolved}=await checkContext({earlier,previous,assistant,current:'好，记吧。'},{sourceMessageId:'earlier',sourceSeq:2,reference:'风扇也总转得很响'});
 assert.equal(resolved.source.messageId,'earlier');assert.equal(resolved.quote,oldQuote);
 const direct=await checkContext({assistant,current:'好，记吧。'});assert.equal(direct.resolved.source.messageId,'prior');
 const u=await checkContext({earlier,previous:'不要记住这件事，先聊别的。',assistant,current:'好，记吧。'},{sourceMessageId:'earlier',sourceSeq:2});assert.equal(u.resolved,null);
 const vague=await checkContext({assistant:'我帮你记着。',current:'好。'});assert.equal(vague.resolved,null);
});

test('actual natural Q4 preview-before-save equivalent binds original quote even without a recopy of owner instruction',async()=>{
 const earlier='我最近想坚持每周整理一次读书笔记，但一忙就总会忘记，挺苦恼的。先聊聊这个，不用替我定目标或者做计划。';
 const previous='这个困扰我怕以后说过就忘。你觉得有必要帮我记下来吗？先只把你打算记的那一条告诉我，等我确认了再保存。不要建目标。';
 const assistant='[表情:平静]好，我只打算记一条：“想坚持每周整理一次读书笔记，但一忙就总会忘记，为此有点苦恼。”不建目标。你确认我就存。';
 const current='好，就记这条吧。不用再帮我生成目标。';
 const quote='我最近想坚持每周整理一次读书笔记，但一忙就总会忘记，挺苦恼的';
 for(const patch of [{quote},{quote,instruction:undefined},{quote,sourceMessageId:'earlier',sourceSeq:2,reference:'读书笔记'}]){
   const {resolved}=await checkContext({earlier,previous,assistant,current},patch);
   assert.equal(resolved?.source.messageId,'earlier');
   assert.equal(resolved?.quote,quote);
 }
 for(const invalid of [
   '先只把你打算记的那一条告诉我，暂时不要保存。', // no later permission
   '先只把你打算记的那一条告诉我，等我确认了再保存。永远不要记这条。',
   '先分别把你打算记的两条告诉我，等我确认了再保存。',
   '等我确认了再保存。先继续聊吧。',
 ]){
   assert.equal((await checkContext({earlier,previous:invalid,assistant,current},{quote})).resolved,null);
 }
 assert.equal((await checkContext({earlier,previous,assistant,current:'不记了。'},{quote})).resolved,null);
 assert.equal((await checkContext({earlier,previous,assistant,current},{quote:'主人明确保证每周完成所有阅读'})).resolved,null);
});

test('actual Q4 declaration with optional demonstrative "这一条" remains single-item and cold-readable',async()=>{
 const earlier='说另一件事吧。我想坚持每周打一通电话给合成故事里的家人，但工作一忙总会拖后，心里过意不去。今天先聊，不要替我安排任何通话或目标。';
 const previous='不展开家人具体资料了。我怕这件事过几天又忘了，你先只把你打算记的那一条告诉我，等我确认了再保存。不要安排任务。';
 const assistant='[表情:平静]我打算只记这一条：“想坚持每周打一通电话给合成故事里的家人，但工作一忙总会拖后，心里过意不去。”不安排任何通话或目标。你确认后我再存；到时候麻烦你把这句话亲口说一遍，上次就是差这一步没存进去。';
 const current='好，就记这条吧。'; const quote='我想坚持每周打一通电话给合成故事里的家人，但工作一忙总会拖后，心里过意不去。';
 const {resolved}=await checkContext({earlier,previous,assistant,current},{quote});
 assert.equal(resolved?.source.messageId,'earlier');assert.equal(resolved?.quote,quote);
 assert.equal((await checkContext({earlier,previous,assistant:assistant+'另外一条也要记。',current},{quote})).resolved,null);
});
