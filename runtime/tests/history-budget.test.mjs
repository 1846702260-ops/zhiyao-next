import {test} from 'node:test';
import assert from 'node:assert/strict';
import {capRecords} from '../bridge/dsh-go-bridge/lib/companion/history-budget.js';

test('capRecords trims oldest records to byte budget while keeping newest and order',()=>{
  const recs=Array.from({length:10},(_,i)=>({type:'event',event:{seq:i,pad:'x'.repeat(100)}}));
  const r=capRecords(recs,{maxBytes:450,maxRecords:100});
  assert.equal(r.trimmed,true);
  assert.equal(r.records.length,3);
  assert.deepEqual(r.records.map(x=>x.event.seq),[7,8,9]);
  assert.equal(capRecords(recs,{maxBytes:100000,maxRecords:100}).trimmed,false);
  const capped=capRecords(recs,{maxBytes:100000,maxRecords:3});
  assert.equal(capped.trimmed,true);
  assert.deepEqual(capped.records.map(x=>x.event.seq),[7,8,9]);
  // A single oversized newest record is still returned for forward progress.
  const huge=[{type:'event',event:{seq:1,pad:'y'.repeat(5000)}}];
  assert.equal(capRecords(huge,{maxBytes:100,maxRecords:10}).records.length,1);
  assert.equal(capRecords([],{maxBytes:100,maxRecords:10}).records.length,0);
});

test('optional wire stream stripping keeps message content and removes only replay stream', async()=>{
  const {capRecords: cap} = await import('../bridge/dsh-go-bridge/lib/companion/history-budget.js');
  const rec = {type:'event',event:{type:'assistant/message',seq:5,data:{turn:1,step:1,message:{role:'assistant',content:[{type:'text',text:'hello'}]},stream:[{type:'chunk'}]}}};
  const stripped = cap([rec],{maxBytes:100000,maxRecords:10,stripStreamHistory:true});
  assert.equal('stream' in stripped.records[0].event.data,false);
  assert.equal(stripped.records[0].event.data.message.content[0].text,'hello');
  assert.equal('stream' in rec.event.data,true,'source record must not be mutated');
  const kept = cap([rec],{maxBytes:100000,maxRecords:10,stripStreamHistory:false});
  assert.equal('stream' in kept.records[0].event.data,true);
});
