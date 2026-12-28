// Real compiled native adapter/summarizer scope contracts plus bridge source
// guards. Fixtures exercise held-out scenarios; product contains no markers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {readOwnerNeeds,verifyProactivePreparationSource} from '../../../bridge/dsh-go-bridge/lib/zy-life/owner-memory.js';
import {createIdeaEngine,validateIdeaProposals} from '../../../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';
const packageDir=process.env.MEMOS_NEEDS_PACKAGE;
if(!packageDir)throw Error('MEMOS_NEEDS_PACKAGE must point to verified isolated full native package');
const mod=n=>import(pathToFileURL(join(packageDir,'dist',n)).href);
const {classifyNativeTurn,nativeNeedSource}=await mod('adapters/deepseek-harness/provenance.js');
const {createSummarizer}=await mod('core/capture/summarizer.js');
const owner={ownerAgentKind:'deepseek-harness',ownerProfileId:'fixture'};
const session={id:'native-chat-1',header:{agentPreset:'dsh-go-companion',delegationDepth:0}};
const nativeMsg=(id,text)=>({id,role:'user',source:{kind:'user',rpcId:'rpc-'+id},content:[{type:'text',text}]});
test('same summary invocation separates preference from natural unresolved need with exact owner message offset',async()=>{
 const texts=['I prefer direct summaries.','Waiting for archived files keeps interrupting my work.'];
 const classification=await classifyNativeTurn(session,texts.map((v,i)=>nativeMsg('message-'+i,v)),async()=>[]);
 assert.equal(classification.provenance.surface,'chat');
 const step={userText:classification.userText,agentText:'Different assistant text',toolCalls:[],meta:{contextHints:{zyProvenance:classification.provenance}}};
 let calls=0;
 const summarizer=createSummarizer({llm:{completeJson:async()=>{calls++;return {value:{summary:'fixture',owner_scope:'durable-owner',owner_evidence:texts[0],owner_need:{state:'open',evidence:texts[1]}}}}}});
 const summary=await summarizer.summarize(step),tags=summarizer.provenanceTags(step,summary);
 assert.equal(calls,1);assert.equal(summary,texts[0]);assert(tags.includes('zy:scope:durable'));
 const need=nativeNeedSource({id:'trace-a',ts:123,tags,userText:step.userText});
 assert.equal(need.evidence,texts[1]);assert.equal(need.messageId,'message-1');assert.equal(need.sessionId,session.id);assert.equal(need.state,'open');
});
test('real rc.4 UUID source is losslessly encoded below native persisted tag length cap',async()=>{
 const sid='session-11111111-2222-4333-8444-555555555555',mid='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
 const exact='My pending documents are very difficult to find.';
 const resolved=await classifyNativeTurn({...session,id:sid},[nativeMsg(mid,exact)]);
 const step={userText:exact,agentText:'',toolCalls:[],meta:{contextHints:{zyProvenance:resolved.provenance}}};
 const summ=createSummarizer({llm:{completeJson:async()=>({value:{summary:'fixture',owner_scope:'task',owner_need:{state:'open',evidence:exact}}})}});
 const tags=summ.provenanceTags(step,await summ.summarize(step));
 assert(tags.every(t=>t.length<=48));
 const decoded=nativeNeedSource({id:'trace-real-shape',ts:1,userText:exact,tags});
 assert.deepEqual([decoded.sessionId,decoded.messageId],[sid,mid]);
});
test('work, synthetic child, altered original and invented or ambiguous quote cannot produce direct Chat need',async()=>{
 const direct='A recurring obstacle interrupts my work.';
 const base=await classifyNativeTurn(session,[nativeMsg('owner',direct)]);
 const mock=async (provenance,userText,evidence)=>{
  const s=createSummarizer({llm:{completeJson:async()=>({value:{summary:'fixture',owner_scope:'task',owner_need:{state:'open',evidence}}})}});
  const step={userText,agentText:'not original owner',toolCalls:[],meta:{contextHints:{zyProvenance:provenance}}};
  return s.provenanceTags(step,await s.summarize(step));
 };
 assert((await mock(base.provenance,direct,direct)).includes('zy:need:state:open'));
 for(const [p,t,e] of [[{...base.provenance,surface:'work'},direct,direct],
  [{...base.provenance,source:'delegated'},direct,direct],
  [base.provenance,direct+' added',direct],
  [base.provenance,direct,'not original owner']]){
  assert(!(await mock(p,t,e)).some(t=>t.startsWith('zy:need:')));
 }
 const twice=await classifyNativeTurn(session,[nativeMsg('one',direct),nativeMsg('two',direct)]);
 assert(!(await mock(twice.provenance,twice.userText,direct)).some(t=>t.startsWith('zy:need:')));
});
test('closed/rejected linkage accepts only previously supplied source; no extra model or invented relation',async()=>{
 const orig='I resolved the archive issue; no follow-up needed.';
 const base=await classifyNativeTurn(session,[nativeMsg('close',orig)]);
 const step={userText:orig,agentText:'',toolCalls:[],meta:{contextHints:{zyProvenance:base.provenance,
  zyRecentOwnerNeeds:[{sourceId:'real-prior',state:'open',evidence:'Archive problem',at:10}]}}};
 for(const target of ['real-prior','forged-prior']){
  const s=createSummarizer({llm:{completeJson:async()=>({value:{summary:'fixture',owner_scope:'task',owner_need:{state:'resolved',evidence:orig,relatedSourceId:target}}})}});
  const summary=await s.summarize(step),tags=s.provenanceTags(step,summary);
  assert(tags.includes('zy:need:state:resolved'));
  assert.equal(tags.includes('zy:need:related:'+target),target==='real-prior');
 }
});
const row=(id,ts,state,evidence,related=null,ownerFields=owner)=>({id,ts,userText:evidence,summary:evidence,...ownerFields,tags:[
 'zy:src:owner','zy:surface:chat','zy:c:native-'+id,'zy:msg:msg-'+id,'zy:nm:msg-'+id,'zy:need:state:'+state,
 'zy:need:q:0:'+evidence.length,...(related?['zy:need:related:'+related]:[])]});
async function viewer(t,rows){
 let modelSearches=0;
 const state={rows};
 const srv=createServer((req,res)=>{
  const u=new URL(req.url,'http://local');let value;
  if(u.pathname==='/api/v1/health')value={namespace:{agentKind:'deepseek-harness',profileId:'fixture'}};
  else if(u.pathname==='/api/v1/traces'){
   const filtered=state.rows.filter(r=>r.ownerAgentKind===u.searchParams.get('ownerAgentKind')&&r.ownerProfileId===u.searchParams.get('ownerProfileId')).sort((a,b)=>b.ts-a.ts);
   const offset=Number(u.searchParams.get('offset')||0),limit=Number(u.searchParams.get('limit')||24);
   value={traces:filtered.slice(offset,offset+limit),total:filtered.length,nextOffset:offset+limit<filtered.length?offset+limit:undefined};
  }else if(u.pathname.startsWith('/api/v1/traces/')){value=state.rows.find(r=>r.id===u.pathname.split('/').at(-1));if(!value)res.statusCode=404;}
  else if(u.pathname==='/api/v1/memory/search'){modelSearches++;value={hits:[]};}
  else{res.statusCode=404;}
  res.setHeader('content-type','application/json');res.end(JSON.stringify(value??{}));
 });
 await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>srv.close(resolve)));
 return {url:'http://127.0.0.1:'+srv.address().port,state,searches:()=>modelSearches};
}
test('open, restatement, closure and exact deletion source guard, never foreign or unlinked fabricated source',async t=>{
 const {url,state}=await viewer(t,[
  row('a',10,'open','First issue'),row('b',20,'open','Restated issue','a'),row('other',30,'open','Another issue'),
  row('closed',40,'declined','No more help','other'),row('foreign',50,'open','Not owner',null,{...owner,ownerProfileId:'different'}),
  row('bad',60,'open','Dangling source','nonexistent')]);
 const got=await readOwnerNeeds({memosUrl:url});
 assert.deepEqual(got.open.map(n=>n.sourceId),['b']);assert.equal(got.open[0].rootSourceId,'a');
 const valid=await verifyProactivePreparationSource({memosUrl:url,origin:got.open[0].origin});assert(valid.ok);
 assert.equal((await verifyProactivePreparationSource({memosUrl:url,origin:{...valid.origin,messageId:'forged'}})).ok,false);
 state.rows.push(row('new-close',70,'resolved','Resolved now','b'));
 assert.equal((await verifyProactivePreparationSource({memosUrl:url,origin:valid.origin})).ok,false);
 state.rows=state.rows.filter(r=>r.id!=='b');
 assert.equal((await verifyProactivePreparationSource({memosUrl:url,origin:valid.origin})).ok,false);
});
test('proactiveOnly no source/disabled/already handled gives entirely zero semantic and main model calls',async t=>{
 const {url,state,searches}=await viewer(t,[]);
 let calls=0;
 const engine=createIdeaEngine({memosUrl:url,callModel:()=>{calls++;throw Error('should not call')}});
 const input={modelSelection:{provider:'fixture',model:'synthetic'},trigger:'schedule',proactiveOnly:true,proactivePreparationEnabled:true};
 const a=await engine(input);assert.equal(a.calls,0);assert.equal(a.budgetUsed,0);
 state.rows.push(row('open',10,'open','A real problem'));
 const b=await engine({...input,proactivePreparationEnabled:false});assert.equal(b.calls,0);
 const c=await engine({...input,proactiveExistingRoots:['open']});assert.equal(c.calls,0);
 assert.equal(calls,0);assert.equal(searches(),0);
});
const caps=['work','files','search','web-read'].map(id=>({id,available:true,mode:'research+standard-native'}));
const proposal=origin=>({title:'Prepare a real solution',description:'Prepare a verified bounded plan and isolated draft, without implementing it.',proposalType:'work',category:'productivity',topic:'work',deliverable:'Verified plan',firstStep:'Read publicly available docs',whyNow:'Owner stated a real ongoing problem',whyRelevant:'Owner can save time',requiredCapabilities:['work','files'],targetUrls:[],evidenceRefs:[{kind:'memory',id:'mem-trace-open'}],feasibility:'ready',proactivePreparation:{sourceId:origin.sourceId,decision:'prepare',rationale:'Real owner concern with clear low-risk preparation'},scores:{personalRelevance:.95,expectedBenefit:.95,timeliness:.8,novelty:.8,goalAlignment:.5,uncertainty:.1,attentionCost:.15}});
test('host validates real evidence, root dedup, scores and low-risk capabilities, no forged IDs or normal idea in only mode',async t=>{
 const {url}=await viewer(t,[row('open',10,'open','A real problem')]);
 const origin=(await readOwnerNeeds({memosUrl:url})).open[0].origin;
 const valid=proposal(origin);
 const allowedRefs={'mem-trace-open':{id:'mem-trace-open',kind:'memory',version:'fixed-version',proactiveNeed:{origin,state:'open'}}};
 const evaluate=p=>validateIdeaProposals(p,{allowedRefs,capabilities:caps});
 const v=evaluate([valid,{...valid,title:'Another wording, same source'}]);assert.equal(v.accepted.length,1);assert.equal(v.accepted[0].proactivePreparation.origin.rootSourceId,'open');
 for(const bad of [
  {...valid,proactivePreparation:{...valid.proactivePreparation,sourceId:'unknown'}},
  {...valid,requiredCapabilities:['work','browser']},
  {...valid,scores:{personalRelevance:.2,expectedBenefit:.1,uncertainty:.9,attentionCost:.9}},
  {...valid,proactivePreparation:{...valid.proactivePreparation,decision:'execute'}},
 ])assert.equal(evaluate([bad]).accepted.length,0);
});
test('concurrent owner closure while same model call is running suppresses actual proposal without retry',async t=>{
 const {url,state}=await viewer(t,[row('open',10,'open','A real problem')]);
 let calls=0;
 const e=createIdeaEngine({memosUrl:url,callModel:async({input,state:usage})=>{
  calls++;usage.calls++;
  const item=input.ownerNeedSources.open[0];state.rows.push(row('closed',20,'resolved','Already solved','open'));
  return JSON.stringify({proposals:[proposal(item.origin)]});
 }});
 const result=await e({modelSelection:{provider:'fixture',model:'synthetic'},trigger:'schedule',proactiveOnly:true,proactivePreparationEnabled:true,capabilities:caps});
 assert.equal(calls,1);assert.equal(result.proposals.length,0);assert.equal(result.calls,1);
});
