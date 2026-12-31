import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {Session} from './session.mjs';

// The document is fulfilled locally; this test does not visit a real merchant,
// recipient, login or challenge. Exercise the actual Chromium accessibility
// tree and native Session click/handoff, not just a keyword helper.
test('offline Chromium: owner-only and ambiguous actions yield, ordinary reading operates', {timeout:24000},async t=>{
 const browser=await chromium.launch({executablePath:process.env.ZY_CHROME||'/usr/bin/chromium',headless:true,chromiumSandbox:true});
 t.after(()=>browser.close());
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
 const origin='https://reader.invalid', url=origin+'/';
 const scope={origin,urls:[url],hostId:'test',ownerId:'owner',profileId:'test',taskId:'test',browserId:'test'};
 const labels=['付款','下单','退款','发帖','发送','神秘操作','展开'];
 const html='<meta charset="utf-8"><main><h1>样例文章</h1>'+
  labels.map(x=>'<button onclick="document.body.dataset.click=(Number(document.body.dataset.click||0)+1)">'+x+'</button>').join('')+'</main>';
 await ctx.route('**/*',route=>route.request().url()===url?route.fulfill({contentType:'text/html; charset=utf-8',body:html}):route.abort());
 const page=await ctx.newPage();await page.goto(url);
 const make=publicRead=>{
  const s=new Session({root:tmpdir(),publicRead},scope);
  s.runtime={context:ctx};s.page=page;s.state='agent';return s;
 };
 for(const publicRead of [true,false]){
  await page.setContent(html);
  for(const label of labels){
   const s=make(publicRead);
   const observed=await s.act(scope,0,{action:'snapshot'});
   assert.equal(observed.status,'observed',label);
   const line=observed.tree.split('\n').find(l=>l.includes('"'+label+'"'));
   assert.ok(line,label);const ref=line.match(/\[(\d+-(?:f\d+)?e\d+)\]/)[1];
   const actual=await s.act(scope,0,{action:'click',ref});
   const clicks=await page.evaluate(()=>Number(document.body.dataset.click||0));
   if(label==='展开'){assert.equal(actual.status,'observed');assert.equal(clicks,1);}
   else {assert.equal(actual.status,'waiting_user',label);assert.equal(clicks,0,label);}
  }
  await page.setContent('<h1>请完成验证</h1><p>模拟提示，不包含实际验证码。</p>');
  const s=make(publicRead);
  assert.equal((await s.act(scope,0,{action:'snapshot'})).status,'waiting_user');
 }
});
