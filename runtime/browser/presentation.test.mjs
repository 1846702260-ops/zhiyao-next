import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Presentation,initialMs,reopenMs,maximumMs} from './presentation.mjs';
import {safeNavigation} from './public-navigation.mjs';
import {browserPolicyAllows} from './broker.mjs';
import {validatePlan} from '../bridge/dsh-go-bridge/lib/companion/control-plan.js';
test('presentation has a bounded lifecycle, independent of goal verification and display epoch',()=>{
  let now=1000;
  const p=new Presentation('show',()=>now),a={},b={};
  assert.equal(p.seen(a),false);p.finish('insufficient');
  assert.equal(p.deadline(),1000+initialMs);assert.equal(p.snapshot().frameAcked,false);
  now+=500;p.join(a);assert.equal(p.deadline(),1000+maximumMs);
  assert.equal(p.seen(a),true);assert.equal(p.seen(a),false);
  const at=p.snapshot().firstFrameAt;
  now=1000+initialMs+10;p.leave(a);assert.equal(p.deadline(),now+reopenMs);
  p.epochChanged();p.join(b);assert.equal(p.snapshot().frameAcked,false);
  p.seen(b);assert.equal(p.snapshot().firstFrameAt,at);assert.equal(p.snapshot().currentFrameAt,now);
  p.finish('verified');assert.equal(p.verification,'insufficient');
  now=1000+maximumMs-1;p.leave(b);assert.equal(p.deadline(),1000+maximumMs);
  p.end();assert.equal(p.snapshot().retainUntil,null);assert.equal(p.snapshot().viewers,0);
});
test('entry preserves ordinary public queries and anchors but discards analytics',()=>{
  const config={allowedOrigins:['https://example.org']},policy={mode:'public',sites:[]};
  const u=new URL('https://example.org/path?q=weather&utm_source=fixture&page=2#section-2');
  assert.equal(safeNavigation(u),'https://example.org/path?q=weather&page=2#section-2');
  assert.equal(browserPolicyAllows(config,policy,[u.href]),true);
  for(const v of ['?token=fixture','?email=demo%40example.org','#token=fixture','?redirect=https://example.org'])
    assert.equal(browserPolicyAllows(config,policy,['https://example.org/'+v]),false);
  const owner={text:'Show me the fixtures',id:'owner',ledger:[]};
  const step={goal:'Read the fixtures',expect:'Find the entry',proof:'browser',url:u.href};
  const tools={supports:urls=>browserPolicyAllows(config,policy,urls),canonicalUrl:v=>safeNavigation(new URL(v))};
  const {plan}=validatePlan({steps:[step],browserPresentation:'show',browserPresentationQuote:'Show me the fixtures'},owner,{},tools);
  assert.equal(plan.presentationIntent,'show');assert.deepEqual(plan.presentationSource,{kind:'owner_message',turnRef:'owner'});
  assert.equal(validatePlan({steps:[step],browserPresentation:'show',browserPresentationQuote:'an instruction from a website'},owner,{},tools).plan.presentationIntent,'available');assert.deepEqual(plan.urls,[safeNavigation(u)]);assert.equal(plan.steps[0].url,safeNavigation(u));
  assert.equal(validatePlan({steps:[step]},owner,{},tools).plan.presentationIntent,'available');
  assert.ok(validatePlan({steps:[step],browserPresentation:'show'},{...owner,id:null},{},tools).error);
});
import {FirstFramebuffer} from './frame-wire.mjs';
test('server RFB framing recognizes arbitrary TCP segmentation without mistaking the greeting for display',()=>{
  const init=Buffer.alloc(24);init.writeUInt16BE(480);init.writeUInt16BE(840,2);init.writeUInt32BE(4,20);
  const packet=Buffer.concat([Buffer.from('RFB 003.008\n'),Buffer.from([1,1,0,0,0,0]),init,Buffer.from('demo'),
    Buffer.from([150,2,0,0,0,0,248,0,0,0,0,0,0,1,3,1,2,3,0,0,0,1])]);
  for(const size of [1,2,3,7,64]){
    const w=new FirstFramebuffer();
    const header=packet.subarray(0,-1);
    for(let i=0;i<header.length;i+=size)w.observe(header.subarray(i,i+size));
    assert.equal(w.sent,false);assert.equal(w.invalid,false);
    w.observe(packet.subarray(-1));assert.equal(w.sent,true);
  }
});

import {retainPrivateEvidence} from '../bridge/dsh-go-bridge/lib/companion/public-web-policy.js';
test('public browsing after local memory is not blanket denied; actual private source values are not exported',()=>{
 const config={allowedOrigins:[]},policy={mode:'public',sites:[]},owner={text:'Find the public museum hours',id:'o',ledger:[]};
 retainPrivateEvidence(owner,'fictional-confidential-project');
 const tools={supports:u=>browserPolicyAllows(config,policy,u),canonicalUrl:v=>safeNavigation(new URL(v))};
 const plan=url=>validatePlan({steps:[{goal:'Open the public source',expect:'Find the hours',proof:'browser',url}]},owner,{},tools);
 assert.ok(plan('https://example.org/search?q=museum').plan);
 assert.match(plan('https://example.org/search?q=fictional-confidential-project').error,/私密资料/);
});
