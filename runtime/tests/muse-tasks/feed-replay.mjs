// Import from a disposable native Host harness only. The caller owns the
// model route, bounded relay, isolation, process lifetime and optional TLS.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

export async function replayFeed({host, cwd, selection, text, calls, work=false}) {
  const url = new URL(host.url);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.protocol,'http:');
  assert.ok(Number(url.port)>1024 && !['3080','3081'].includes(url.port));
  assert.ok(host.child?.pid && host.child.exitCode===null);
  assert.ok(host.child.spawnargs.includes('--patch') && host.child.spawnargs.includes('0'));
  const auth = await fetch(url,{redirect:'manual'});
  const cookie = auth.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  assert.ok(cookie);
  const request = async (method,path,body,expected) => {
    const res = await fetch(url.origin+path,{method,redirect:'error',
      headers:{cookie,origin:url.origin,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});
    const result=await res.json();
    assert.ok(expected ? expected===res.status : res.ok,result.error?.code ?? String(res.status));
    return result;
  };
  const zy=(path,body,method=body?'POST':'GET',expected)=>request(method,'/dsh-go/v1/zy'+path,body,expected);
  const rpc=async(method,args)=>{
    const {result}=await request('POST','/api/'+method,{type:'client-request',method,rpcId:randomUUID(),payload:{args}});
    assert.equal(result.ok,true,method);
    return result.value;
  };
  const until=async fn=>{
    const deadline=Date.now()+300000;
    do {
      const value=await fn();
      if(value)return value;
      await delay(1000);
    } while(Date.now()<deadline);
    throw Error('native event deadline');
  };
  const {schedule}=await zy('/schedule');
  assert.equal(schedule.mode,'off');
  assert.equal(schedule.growthModelSelection,null);
  assert.equal((await zy('/feed/items')).items.length,0);
  const {schedule:configured}=await zy('/schedule',{growthModelSelection:selection,mode:'off',
    budget:{maxModelUnitsPerDay:3,maxQueries:5,maxReads:3}},'PUT');
  assert.equal(configured.growthModelStatus.costClass,'paid');
  await zy('/feed/instruction',{text},'PUT');
  const req={requestId:randomUUID(),budgetUnits:3,maxItems:3};
  const denied=await zy('/feed/explore',req,'POST',409);
  assert.equal(denied.error.code,'zy/model-authorization-required');
  assert.equal(calls(),0);
  const approved={...req,authorizePaidModel:true,approvalScope:{...selection,costClass:'paid',budgetUnits:3}};
  const {run}=await zy('/feed/explore',approved);
  const n=calls();
  assert.ok(n>=2 && n<=3);
  const receipt=await zy('/feed/explore?requestId='+req.requestId);
  assert.equal(receipt.state,'done');
  assert.equal(receipt.run.id,run.id);
  assert.equal((await zy('/feed/explore',approved)).run.id,run.id);
  assert.equal(calls(),n);
  if(!work)return {run,items:receipt.items};
  const item=receipt.items.find(i=>i.verification==='verified');
  assert.ok(item,'no verified article');
  const {sessionId}=await rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd}});
  const events=async()=> (await rpc('session/events',{request:{address:{kind:'session',sessionId},maxMessages:180}}))
    .records.map(r=>r.event).filter(e=>e.type==='turn/end'&&e.data.reason.kind==='completed');
  const chat={chatSessionId:sessionId};
  const feedback=await zy('/feed/items/'+item.id+'/feedback',{...chat,action:'discuss'});
  const key=feedback.item.discuss.key;
  assert.ok(key);
  await rpc('session/prompt',{request:{sessionId,requestId:randomUUID(),mode:'queue',
    content:[{type:'text',text:'【动态讨论 '+key+'】请根据原文解释这条动态的日期和影响。'}]}});
  await until(async()=> (await events()).length===1);
  const {idea}=await zy('/feed/items/'+item.id+'/to-idea',{...chat,requestId:randomUUID()});
  const {goal}=await zy('/ideas/'+idea.id+'/to-goal',{...chat,requestId:randomUUID()});
  assert.equal(goal.chatSessionId,sessionId);
  await zy('/schedule',{mode:'off',approvals:{paidModel:true,unattendedRun:false}},'PUT');
  const {work:task}=await zy('/goals/'+goal.id+'/to-work',{...chat,requestId:'goal-work-'+goal.id});
  const updated=await until(async()=>{
    const {item:card}=await zy('/feed/items/'+item.id);
    const {goal:g}=await zy('/goals/'+goal.id);
    if(g.stage==='blocked')throw Error('real Work failed');
    if(g.evidence?.length && card.updates?.[0]?.taskId===task.taskId &&
       card.eventVersion>item.eventVersion && (await events()).length>=2)return card;
  });
  return {sessionId,run,updated};
}
