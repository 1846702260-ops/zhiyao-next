import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apply} from '../bridge/dsh-go-bridge/lib/muse-progress.js';

const config = {session:'s', cwd:'/isolated/a', project:'A',
  snapshot:{project:'A', revision:'rev1', status:'active'}};

test('fixed progress grants fail closed and never run twice', async () => {
  let route, count = 0, jobs = [], output, cwd = config.cwd;
  const ctx = {
    effect: bind => bind(),
    agents: {get: () => ({session:{header:{cwd}}})},
    webServer: {getOrigin: () => 'http://127.0.0.1:1234', register: r => { route = r; }},
    jobs: {
      start(spec) {
        count++;
        spec.run({append: s => {output = s;}});
        jobs.push({...spec,id:'original'});
      },
      list: () => jobs, wait: async () => ({status:'completed'}),
      readAt: () => ({chunks:[{text:output}]}),
    },
  };
  apply(ctx);
  apply(ctx, {...config, project:'B'});
  assert.equal(route, undefined);
  apply(ctx, config);
  assert.equal(route.auth, 'required');
  const call = async (args, kind = 'owner') => {
    const req = {method:'POST', url:route.path, socket:{remoteAddress:'127.0.0.1'},
      headers:{'content-type':'application/json'}, async *[Symbol.asyncIterator]() {yield Buffer.from(JSON.stringify(args));}};
    let status, body;
    await route.handler(req, {writeHead: s => {status = s;}, end: data => {body = JSON.parse(data);}},
      {principal:{kind}, signal:new AbortController().signal});
    return {status,body};
  };
  assert.equal((await call(['s'], 'guest')).status, 403);
  const {grant} = (await call(['s'])).body;
  const args = ['s','A',grant,'start'];
  cwd = '/isolated/b';
  assert.equal((await call(args)).status, 403);
  cwd = config.cwd;
  for (const invalid of [['b','A',grant,'start'], ['s','B',grant,'start'], [...args,'file'], ['s','A',grant,'exec']])
    assert.equal((await call(invalid)).status, 403);
  assert.equal(count, 0);
  const [first, second] = await Promise.all([call(args), call(args)]);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.source, config.snapshot);
  assert.deepEqual(first,second);
  assert.equal(count,1);
  jobs = [];
  assert.equal((await call(args)).status,404);
  assert.equal(count,1);
});
