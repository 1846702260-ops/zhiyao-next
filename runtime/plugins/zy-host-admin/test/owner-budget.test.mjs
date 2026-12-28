import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runAction } from '../lib/actions.js';
import { createIdempotencyStore } from '../lib/idempotency.js';
import { buildModels } from '../lib/sections.js';
import { createHandler } from '../lib/index.js';
import { json, readJson } from '../lib/util.js';
import { ownerBudgetRoute } from '../../../bridge/dsh-go-bridge/lib/companion/owner-budget-route.js';
import { createBudget } from '../../zy-research-budget/index.mjs';

const secret='synthetic-private-credential-do-not-display';
const day=86400000;
const defaults={provider:'fixture',model:'legacy-model'};
const listed={provider:'fixture',model:'metered-alternative'};
const effort={...listed,reasoningEffort:'off'};
const legacy={...defaults,efforts:['off','default'],costClass:'legacy-metered'};
const reqGrant=(id,extra={})=>({action:'owner-budget.grant',requestId:id,expectedRevision:0,
  selection:listed,purpose:'work-fallback',maxCallsPerDay:5,expiresInDays:3,confirmProviderCap:true,confirm:true,...extra});
const reqRevoke=(id,grantId,expectedRevision=1,extra={})=>({action:'owner-budget.revoke',requestId:id,expectedRevision,grantId,confirm:true,...extra});
function fixture(t,{nativeAuthority=false}={}){
  const home=mkdtempSync(join(tmpdir(),'zy-admin-owner-budget-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  let snapshot={v:1,revision:0,legacy,grants:[],stopped:false,available:true,private:secret};
  let unavailable=false,dropReply=false,postCalls=0,resolveCalls=0,modelUnavailable=false;
  const llm={
    async listProviders(){return [{id:'fixture',name:secret,private:secret},{id:'sk-fixture-secret',name:secret}]},
    async listModels(provider){assert.equal(provider,'fixture');return [
      {provider:'fixture',id:'legacy-model',name:secret,inputModalities:['text']},
      {provider:'fixture',id:'metered-alternative',name:secret,inputModalities:['text']},
      {provider:'fixture',id:'image-only',name:secret,inputModalities:['image']},
      {provider:'other',id:'foreign-model',name:secret},
    ];},
    async resolveModelInfo(provider,model){assert.equal(provider,'fixture');assert.equal(model,listed.model);return {reasoning:{efforts:[{id:'off',name:secret}]}};},
    async resolveCallConfig(){resolveCalls++;if(modelUnavailable)throw Error(secret);return {private:secret};},
    generate(){throw Error('no model generation may occur');},
  };
  const native=nativeAuthority?createBudget({env:{ZY_BUDGET_PROVIDER:'fixture',ZY_BUDGET_MODEL:'legacy-model'},dir:join(home,'budget-live')}):null;
  const authority={
    snapshot:()=>native?native.snapshot():structuredClone(snapshot),
    async update(body,validate){
      postCalls++;
      if(native){const value=await native.update(body,validate);if(dropReply)throw Error(secret);return value;}
      if(body.revision!==snapshot.revision)throw Object.assign(Error('stale'),{code:'stale'});
      assert.ok(['grant','revoke'].includes(body.action));
      if(body.action==='grant'){
        assert.equal(body.confirmProviderCap,true);
        if(!await validate(body.selection))throw Object.assign(Error(secret),{code:'model-unavailable'});
        const id='grant-'+createHash('sha256').update(JSON.stringify([body.selection,body.purpose])).digest('hex').slice(0,16);
        const existing=snapshot.grants.find(g=>g.id===id);
        const saved={id,selection:body.selection,purpose:body.purpose,status:'approved',
          expiresAt:Date.now()+body.expiresInDays*day,maxCallsPerDay:body.maxCallsPerDay,
          callsToday:existing?.callsToday??0,costClass:'owner-approved-metered',verifiedProviderBalance:false,private:secret};
        snapshot={...snapshot,grants:[...snapshot.grants.filter(g=>g.id!==id),saved],revision:snapshot.revision+1};
      }else{
        snapshot={...snapshot,grants:snapshot.grants.map(g=>g.id===body.grantId?{...g,status:'revoked'}:g),revision:snapshot.revision+1};
      }
      if(dropReply)throw Error(secret);
      return authority.snapshot();
    },
  };
  const webCtx={get:name=>name==='llm'?llm:name==='settings'?{describe:()=>[{ns:'agent-default-model',revision:7,value:defaults}]}:name==='zyResearchBudget'&&!unavailable?authority:null,
    webServer:{getOrigin:()=>origin}};
  let origin;
  const directBridge={
    async get(path){
      if(path==='/v1/owner-budget')return unavailable?{status:503,data:{v:1,available:false}}:{status:200,data:authority.snapshot()};
      if(path.includes('/v1/muse/tasks'))return {status:200,data:{tasks:[]}};
      if(path.includes('/v1/zy/schedule/runs'))return {status:200,data:{items:[]}};
      if(path.includes('/v1/zy/schedule'))return {status:200,data:{schedule:{mode:'off'}}};
      return {status:404,data:null};
    },
    async post(path,body){
      assert.equal(path,'/v1/owner-budget');
      if(unavailable)return {status:503,data:{available:false}};
      try{return {status:200,data:await authority.update(body,async s=>{
        await llm.resolveCallConfig(s);
        return true;
      })};}catch(error){if(error.code==='stale')return {status:409,data:{error:'stale'}};throw error;}
    },
  };
  const file=join(home,'zy-host-admin','idempotency.json');
  const context=()=>({bridge:directBridge,webCtx,dshHome:home,req:{headers:{}},ownerId:'owner',config:{settingsNamespaces:['agent-default-model']},idempotency:createIdempotencyStore({file}),inflight:new Map()});
  const result={
    home,context,snapshot:()=>authority.snapshot(),postCalls:()=>postCalls,resolveCalls:()=>resolveCalls,
    unavailable:()=>{unavailable=true;},dropReply:()=>{dropReply=true;},
    modelUnavailable:()=>{modelUnavailable=true;},changeRevision:()=>{snapshot={...snapshot,revision:snapshot.revision+1};},
    ledger:()=>readFileSync(file,'utf8'),
    async http(){
      const handler=createHandler(webCtx,{dshHome:home,bridgePrefix:'/dsh-go',memosUrl:'http://127.0.0.1:1',settingsNamespaces:['agent-default-model']});
      const server=createServer(async(req,res)=>{
        const url=new URL(req.url,'http://localhost');
        const isOwner=req.headers.cookie==='fixture-owner=1';
        if(url.pathname==='/dsh-go/v1/owner-budget')return ownerBudgetRoute({webCtx,req,res,isOwner,send:json,
          readBody:async()=>Buffer.from(JSON.stringify(await readJson(req)))});
        if(url.pathname.startsWith('/dsh-go/')){
          if(!isOwner)return json(res,403,{error:'denied'});
          const x=await directBridge.get(url.pathname.slice('/dsh-go'.length)+url.search);
          return json(res,x.status,x.data);
        }
        return handler(req,res,{principal:{kind:isOwner?'owner':'guest',id:'fixture'}});
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      origin='http://127.0.0.1:'+server.address().port;
      t.after(()=>new Promise(resolve=>server.close(resolve)));
      const call=async(path,body=null,owner=true)=>{
        const response=await fetch(origin+path,{method:body?'POST':'GET',headers:{
          ...(owner?{cookie:'fixture-owner=1'}:{}),...(body?{'content-type':'application/json',origin}:{})},
          ...(body?{body:JSON.stringify(body)}:{})});
        return {status:response.status,body:await response.json()};
      };
      return {origin,call};
    },
  };
  return result;
}

test('owner budget and native catalog expose only sanitized model identities, never free/balance/credentials',async t=>{
  const f=fixture(t);
  const response=await buildModels(f.context()),budget=response.data.ownerBudget;
  assert.equal(budget.available,true);assert.equal(budget.legacy.costClass,'legacy-metered');
  assert.deepEqual(budget.catalog.providers,[{provider:'fixture',models:['legacy-model','metered-alternative']}]);
  assert.deepEqual(budget.grants,[]);assert.ok(!JSON.stringify(response).includes(secret));
  assert.deepEqual(response.data.defaults.chat.value,defaults);
  assert.equal(f.postCalls(),0);
});

test('grant CAS, stable same-ID renewal, distinct purposes, revoke, readback and replay are native only',async t=>{
  const f=fixture(t);
  const firstBody=reqGrant('budget-grant-fixture-1',{selection:effort});
  const first=await runAction(f.context(),firstBody);
  assert.equal(first.status,200);assert.equal(first.body.readback.verified,true);
  const id=first.body.readback.grantId;
  assert.equal(f.snapshot().grants[0].id,id);assert.equal(first.body.readback.value.grants[0].costClass,'owner-approved-metered');
  assert.equal(first.body.readback.value.grants[0].verifiedProviderBalance,false);
  assert.ok(!JSON.stringify(first).includes(secret));assert.ok(!f.ledger().includes(secret));
  assert.equal((await runAction(f.context(),firstBody)).body.idempotent,true);
  assert.equal(f.postCalls(),1);
  const renewal=await runAction(f.context(),reqGrant('budget-renew-fixture-1',{expectedRevision:1,selection:effort,maxCallsPerDay:9}));
  assert.equal(renewal.status,200);assert.equal(renewal.body.readback.grantId,id);
  assert.equal(f.snapshot().grants.length,1);assert.equal(f.snapshot().grants[0].maxCallsPerDay,9);
  const growth=await runAction(f.context(),reqGrant('budget-growth-fixture-1',{expectedRevision:2,selection:effort,purpose:'growth'}));
  assert.equal(growth.status,200);assert.notEqual(growth.body.readback.grantId,id);
  const revoke=await runAction(f.context(),reqRevoke('budget-revoke-fixture-1',id,3));
  assert.equal(revoke.status,200);assert.equal(revoke.body.readback.status,'revoked');
  assert.equal(f.snapshot().grants.find(g=>g.id===id).status,'revoked');
  assert.equal(f.snapshot().grants.find(g=>g.purpose==='growth').status,'approved');
  assert.equal((await runAction(f.context(),reqRevoke('budget-revoke-fixture-1',id,3))).body.idempotent,true);
  assert.equal(f.postCalls(),4);
});

test('unknown/free-text models, unconfirmed provider caps, invalid purpose and unsafe fields do not write',async t=>{
  const f=fixture(t);
  for(const [i,patch] of [
    {confirm:false},{confirmProviderCap:false},{maxCallsPerDay:0},{maxCallsPerDay:101},
    {expiresInDays:0},{expiresInDays:31},{purpose:'all'},{selection:{provider:'fixture',model:'unlisted'}},
    {selection:{provider:'fixture',model:'image-only'}},{selection:defaults},{selection:{provider:'other',model:'metered-alternative'}},
    {selection:{...listed,reasoningEffort:'ultra'}},{selection:{...listed,apiKey:secret}},
    {verifiedProviderBalance:true},{apiKey:secret},
  ].entries()){
    const result=await runAction(f.context(),reqGrant('budget-invalid-fixture-'+i,patch));
    assert.equal(result.status,400,JSON.stringify(patch));
  }
  assert.equal(f.postCalls(),0);
});

test('stale revision and old host refuse mutation; old models page remains usable',async t=>{
  const f=fixture(t);f.changeRevision();
  assert.equal((await runAction(f.context(),reqGrant('budget-stale-fixture'))).status,409);
  assert.equal(f.postCalls(),0);
  f.unavailable();
  const page=await buildModels(f.context());
  assert.equal(page.data.ownerBudget.available,false);assert.deepEqual(page.data.defaults.chat.value,defaults);
  assert.equal((await runAction(f.context(),reqGrant('budget-old-host'))).status,503);
  assert.equal(f.postCalls(),0);
});

test('unknown native response reconciles grant and stable renewal, no duplicate native write',async t=>{
  const f=fixture(t);f.dropReply();
  const a=reqGrant('budget-unknown-grant');
  assert.equal((await runAction(f.context(),a)).status,502);
  assert.equal(f.snapshot().revision,1);
  const recovered=await runAction(f.context(),a);
  assert.equal(recovered.status,200);assert.equal(recovered.body.idempotent,true);
  const id=recovered.body.readback.grantId;
  assert.equal(f.postCalls(),1);
  const renewal=reqGrant('budget-unknown-renew',{expectedRevision:1,maxCallsPerDay:8});
  assert.equal((await runAction(f.context(),renewal)).status,502);
  assert.equal((await runAction(f.context(),renewal)).body.readback.grantId,id);
  assert.equal(f.postCalls(),2);
  const revoke=reqRevoke('budget-unknown-revoke',id,2);
  assert.equal((await runAction(f.context(),revoke)).status,502);
  const reconciled=await runAction(f.context(),revoke);
  assert.equal(reconciled.status,200);assert.equal(reconciled.body.readback.status,'revoked');
  assert.equal(f.postCalls(),3);assert.ok(!f.ledger().includes(secret));
});

test('real HTTP same-origin owner endpoint + native route, guest denied and resolve config secret omitted',async t=>{
  const f=fixture(t,{nativeAuthority:true}),http=await f.http();
  const denied=await http.call('/zy-admin/api/models',null,false);assert.equal(denied.status,403);
  assert.equal((await http.call('/zy-admin/api/actions',reqGrant('guest-denied'),false)).status,403);
  const before=await http.call('/zy-admin/api/models');
  assert.equal(before.body.data.ownerBudget.available,true);
  const granted=await http.call('/zy-admin/api/actions',reqGrant('http-native-grant'));
  assert.equal(granted.status,200);assert.equal(granted.body.readback.verified,true);
  assert.equal(f.resolveCalls(),1);assert.equal(f.postCalls(),1);
  assert.ok(!JSON.stringify(granted).includes(secret));
  const details=await http.call('/zy-admin/api/models?budgetDetails=1&provider=fixture&model=metered-alternative');
  assert.deepEqual(details.body.data.ownerBudgetModelDetails,{available:true,...listed,efforts:['off']});
  assert.ok(!JSON.stringify(details).includes(secret));
  f.dropReply();
  const renewal=reqGrant('http-native-renew',{expectedRevision:1,maxCallsPerDay:7});
  assert.equal((await http.call('/zy-admin/api/actions',renewal)).status,502);
  assert.equal(f.snapshot().revision,2);
  const reconciled=await http.call('/zy-admin/api/actions',renewal);
  assert.equal(reconciled.status,200);assert.equal(reconciled.body.idempotent,true);
  assert.equal(reconciled.body.readback.grantId,granted.body.readback.grantId);
  assert.equal(f.postCalls(),2);
  f.modelUnavailable();
  const deniedModel=await http.call('/zy-admin/api/actions',reqGrant('http-unavailable-model',{expectedRevision:2,purpose:'growth'}));
  assert.equal(deniedModel.status,409);assert.equal(deniedModel.body.error.code,'model-unavailable');
  assert.ok(!JSON.stringify(deniedModel).includes(secret));
  assert.equal(f.snapshot().grants.length,1);
});

test('Chromium owner model controls: dropdown, explicit fee confirmation, native grant and revoke', {skip:!process.env.ZY_ADMIN_PLAYWRIGHT}, async t=>{
  const f=fixture(t,{nativeAuthority:true}),http=await f.http();
  const require=createRequire(import.meta.url);
  const {chromium}=require(process.env.ZY_ADMIN_PLAYWRIGHT);
  const browser=await chromium.launch({executablePath:process.env.ZY_ADMIN_CHROME||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.addCookies([{name:'fixture-owner',value:'1',url:http.origin}]);
  const page=await context.newPage();
  await page.goto(http.origin+'/zy-admin/#models');
  await page.locator('#owner-budget-provider').waitFor();
  const provider=page.locator('#owner-budget-provider'),model=page.locator('#owner-budget-model');
  await provider.selectOption('fixture');
  assert.deepEqual(await model.locator('option').evaluateAll(options=>options.map(o=>o.value)),['','metered-alternative']);
  await model.selectOption('metered-alternative');
  await page.locator('#owner-budget-reasoning option[value=off]').waitFor({state:'attached'});
  await page.locator('#owner-budget-reasoning').selectOption('off');
  assert.match(await page.locator('#owner-budget-purpose option[value=work]').innerText(),/原 Chat 结果回报/);
  assert.match(await page.locator('#owner-budget-purpose option[value=growth]').innerText(),/原 Chat 结果回报/);
  await page.locator('#owner-budget-purpose').selectOption('work-fallback');
  await page.locator('#owner-budget-calls').fill('5');
  await page.locator('#owner-budget-days').fill('3');
  await page.locator('#owner-budget-grant').click();
  assert.equal(f.postCalls(),0,'fee confirmation checkbox is required before native POST');
  assert.equal(await page.locator('#modal').evaluate(e=>e.open),false);
  await page.locator('#owner-budget-provider-cap').check();
  await page.locator('#owner-budget-grant').click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(f.postCalls(),0,'cancelled explicit owner confirmation is not authorization');
  await page.locator('#owner-budget-grant').click();
  const confirmation=await page.locator('#modal-body').innerText();
  assert.match(confirmation,/知遥未核实服务商余额/);
  assert.match(confirmation,/仅用于备选执行，不用于 Chat 回报/);
  assert.match(confirmation,/其他档位独立授权/);
  await page.getByRole('button',{name:'授权（可能产生费用）',exact:true}).click();
  const revoke=page.locator('[data-owner-budget-revoke]');
  await revoke.waitFor();
  assert.equal(f.postCalls(),1);assert.equal(f.snapshot().grants[0].purpose,'work-fallback');
  assert.equal(f.snapshot().grants[0].status,'approved');
  assert.deepEqual(f.snapshot().grants[0].selection,effort);
  assert.match(await page.locator('body').innerText(),/主人已批准的计费模型（非免费；服务商余额未核实）/);
  await revoke.click();
  await page.locator('#modal-body').getByRole('button',{name:'撤销授权',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('[data-owner-budget-revoke]'));
  assert.equal(f.postCalls(),2);assert.equal(f.snapshot().grants[0].status,'revoked');
  assert.ok(!(await page.locator('body').innerText()).includes(secret));
  f.unavailable();
  await page.reload();
  await page.getByText('宿主未提供此原生授权服务，不显示或保存虚构额度。').waitFor();
  assert.equal(await page.locator('#owner-budget-grant').count(),0);
  assert.equal(f.postCalls(),2);
  await context.close();
});
