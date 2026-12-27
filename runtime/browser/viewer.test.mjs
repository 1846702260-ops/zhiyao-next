import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ClientFilter} from './viewer.mjs';

test('fragmented RFB, shared handshake, no clipboard and view-only input guard',()=>{
  for(const input of [false,true]){
    const filter=new ClientFilter(input);
    const frames=[];
    const feed=b=>filter.feed(b,m=>frames.push(m));
    const hello=Buffer.from('RFB 003.008\n\x01\x01');
    for(const byte of hello)feed(Buffer.from([byte]));
    feed(Buffer.from([6,0,0,0,0,0,0,1,65]));
    const frame=Buffer.from([3,0,0,0,0,0,3,0,3,0]);
    const key=Buffer.from([4,1,0,0,0,0,0,65]);
    const packet=Buffer.concat([frame,key]);
    if(input)feed(packet);
    else assert.throws(()=>feed(packet));
    assert.deepEqual(Buffer.concat(frames),Buffer.concat([hello,input?packet:frame]));
  }
});

import {manager} from './broker.mjs';
test('real-site mode refuses a shared UID or a non-local fixture',()=>{
  const config={root:'/tmp/test',profileId:'p',hostId:'h',ownerId:'o',allowedOrigins:['https://example.org']};
  assert.throws(()=>manager(config),/dedicated/);
  assert.throws(()=>manager({...config,workerUid:process.getuid(),launcher:'/bin/false'}),/dedicated/);
  assert.throws(()=>manager({...config,fixture:'https://example.org'}),/loopback/);
});
