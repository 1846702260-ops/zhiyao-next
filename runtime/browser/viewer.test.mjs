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

import {trustedPath} from './isolation.mjs';
import {realpathSync} from 'node:fs';
test('isolation checks the entire path before launching',()=>{
  const binary=realpathSync('/usr/bin/true');
  trustedPath(binary);
  assert.throws(()=>trustedPath('/usr/bin/../bin/true'),/trusted launcher/);
  assert.throws(()=>trustedPath('/proc/self/exe'),/trusted launcher/);
  assert.throws(()=>trustedPath('/tmp/missing/launcher'),/trusted launcher/);
  assert.throws(()=>trustedPath('/usr/bin'),/trusted launcher/);
  assert.throws(()=>trustedPath('/tmp/missing/profile',process.getuid()),/private profile/);
});

test('the manager keeps the original site grant when caller config changes',()=>{
  const fixture='http://127.0.0.1:50123';
  const config={root:'/tmp/test',hostId:'h',ownerId:'o',profileId:'p',fixture,allowedOrigins:[fixture]};
  const service=manager(config);
  config.fixture='http://127.0.0.1:50124';
  config.allowedOrigins.splice(0,1,config.fixture);
  assert.equal(service.supports([fixture]),true);
  assert.equal(service.supports([config.fixture]),false);
});

test('a revoked browser plan cannot reopen after owner re-enables browsing',async()=>{
  const fixture='http://127.0.0.1:50123';
  const service=manager({root:'/tmp/test',hostId:'h',ownerId:'o',profileId:'p',fixture,allowedOrigins:[fixture]});
  service.setPolicy({mode:'off',revision:1,sites:[]});
  assert.equal(service.supports([fixture]),false);
  service.setPolicy({mode:'public',revision:2,sites:[]});
  assert.equal(service.supports([fixture]),true);
  assert.equal(service.supports(['https://example.org']),false);
  await assert.rejects(service.open({plan:{urls:[fixture],browserRevision:0}}),/denied/);
});


test('owner revision zero overrides legacy public default; later stale/equal revisions cannot widen it',()=>{
  // Only construct/check grants; no real browser launch or external traffic.
  const launcher=realpathSync('/usr/bin/true');
  const service=manager({root:'/tmp/test',hostId:'h',ownerId:'o',profileId:'p',
    allowedOrigins:['https://example.org'],allowPublicWeb:true,
    workerUid:process.getuid()===1000?1001:1000,launcher});
  assert.equal(service.supports(['https://www.python.org/downloads/']),true);
  service.setPolicy({mode:'configured',revision:0,sites:[]});
  assert.equal(service.supports(['https://example.org/']),true);
  assert.equal(service.supports(['https://www.python.org/downloads/']),false);
  service.setPolicy({mode:'public',revision:0,sites:[]});
  assert.equal(service.supports(['https://www.python.org/downloads/']),false);
  service.setPolicy({mode:'public',revision:1,sites:[]});
  assert.equal(service.supports(['https://www.python.org/downloads/']),true);
  service.setPolicy({mode:'off',revision:2,sites:[]});
  service.setPolicy({mode:'public',revision:1,sites:[]});
  assert.equal(service.enabled,false);
  assert.equal(service.supports(['https://example.org/']),false);
});
