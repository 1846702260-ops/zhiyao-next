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
