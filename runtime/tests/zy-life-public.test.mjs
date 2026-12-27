import test from 'node:test';
import assert from 'node:assert/strict';
import {strictPublicHttp,readPublic} from '../bridge/dsh-go-bridge/lib/companion/control-web.js';
import {queryLeakViolation} from '../bridge/dsh-go-bridge/lib/zy-life/chat-context.js';
import {validPublicUrl,parseFeedXml} from '../bridge/dsh-go-bridge/lib/zy-life/generator.js';

test('feed blocks encoded identifiers and separated private excerpts',()=>{
  for(const s of ['１３８ ００１３ ８０００','test%2540example.org','api-key','我-家-的_隐.私.资.料.不.可.转.发']){
    assert.ok(queryLeakViolation(s,[{text:'我家的隐私资料不可转发'}]));
  }
  for(const suffix of ['?q=abc','#secret',':8080/'])assert.equal(validPublicUrl('https://example.org'+suffix),null);
  assert.equal(queryLeakViolation('大气光谱 观测报告'),null);
});

test('strict transport rechecks every hop without altering the installed provider',async()=>{
  let calls=0;
  const p={id:'http',limits:{maxResponseBytes:1e6},fetch(){},followAndRead(){},readCapped(){},requestOnce(){calls++;}};
  const web={selectFetchProvider:()=>p};
  const adapter=strictPublicHttp(web,href=>!href.includes('blocked'));
  for(const href of ['http://127.1/','http://169.254.169.254/','http://[::ffff:7f00:1]/',
    'https://example.org/?token=x','https://example.org/blocked','http://10.0.0.1/']){
    await assert.rejects(adapter.requestOnce(new URL(href),AbortSignal.timeout(1000)),{code:'WEB_BLOCKED_URL'});
  }
  assert.equal(calls,0);
  assert.equal(p.limits.maxResponseBytes,1e6);
  assert.equal(adapter.limits.maxResponseBytes,524288);
  assert.throws(()=>strictPublicHttp({selectFetchProvider:()=>({id:'http',fetch(){}})},()=>true));
});

test('live DSH HTTP reads public HTML and RSS with a streaming limit',{skip:!process.env.ZY_FEED_LIVE},async()=>{
  const {HttpFetchProvider}=await import(process.env.DSH_PREFIX+'/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js');
  const provider=new HttpFetchProvider({maxResponseBytes:1e6,maxBodyChars:524288,timeoutMs:12000,maxRedirects:3,userAgent:'zy-life-test'});
  const http=strictPublicHttp({selectFetchProvider:()=>provider},validPublicUrl);
  const r=await http.fetch({url:'https://www.w3.org/blog/feed/'},AbortSignal.timeout(14000));
  assert.equal(r.statusCode,200);
  assert(!r.truncated&&parseFeedXml(r.body.content).length);
  const page=JSON.parse(await readPublic({selectFetchProvider:()=>http},'https://example.org/',AbortSignal.timeout(14000)));
  assert.match(page.text,/Example Domain/);
  http.limits.maxResponseBytes=100;
  await assert.rejects(http.fetch({url:'https://example.org/'},AbortSignal.timeout(14000)),{code:'WEB_FETCH_TOO_LARGE'});
});
