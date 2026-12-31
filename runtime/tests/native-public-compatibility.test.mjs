import test from 'node:test';
import assert from 'node:assert/strict';
import {nativePublicCompatibility} from '../bridge/dsh-go-bridge/lib/companion/native-public-tools.js';
import {nativePublicRouteRequired} from '../bridge/dsh-go-bridge/lib/companion/owner-policy.js';
const signal=new AbortController().signal;
test('raw native names use true same public route or preserve independently authorized manual Work',()=>{
 const check=(name,preset,managed,controlled=true)=>nativePublicRouteRequired({name,preset,managed,controlled,chatPreset:'chat',fullPreset:'full'});
 for(const name of ['web_search','web_fetch']){
  assert.ok(check(name,'chat'));assert.ok(check(name,'full'));assert.ok(check(name,'standard',true));assert.ok(check(name,'standard',undefined));
  assert.ok(!check(name,'standard',false));assert.ok(!check(name,'chat',true,false));
 }
 assert.ok(!check('bash','chat'));
});
test('native queries preserve exact args and shared receipts with partial failure, no invented sources',async()=>{
 const calls=[];
 const output=await nativePublicCompatibility({name:'web_search',arguments:{queries:['public A','public B','public A']},signal},async(name,args)=>{
  calls.push({name,args});return JSON.stringify(args.query.endsWith('A')?{ok:true,kind:'ok',engine:'exa-mcp',untrustedSources:[{title:'Real source',url:'https://example.org',excerpt:'Synthetic excerpt'}]}:{ok:false,kind:'provider_rate_limited',message:'actual provider limit'});
 });
 assert.equal(output.isError,false);assert.deepEqual(calls,[{name:'zy_search',args:{query:'public A'}},{name:'zy_search',args:{query:'public B'}}]);
 assert.equal(output.value.sources.length,1);assert.match(output.value.content,/exa-mcp/);assert.match(output.value.content,/provider_rate_limited/);
 const failure=await nativePublicCompatibility({name:'web_search',arguments:{queries:['private']},signal},async()=>JSON.stringify({ok:false,kind:'user_declined'}));
 assert.equal(failure.isError,true);assert.match(failure.error.message,/user_declined/);assert.equal(failure.value,undefined);
});
test('native fetch output preserves measured status; unsupported or denied never become successful raw result',async()=>{
 const actual=await nativePublicCompatibility({name:'web_fetch',arguments:{url:'https://example.org'},signal},async(name,args)=>{
  assert.equal(name,'zy_web_read');assert.equal(args.url,'https://example.org');return JSON.stringify({ok:true,kind:'ok',statusCode:206,url:args.url,text:'actual partial body',truncated:true});
 });
 assert.deepEqual(actual.value,{url:'https://example.org',statusCode:206,body:{kind:'text',content:'actual partial body'},truncated:true});
 const denied=await nativePublicCompatibility({name:'web_fetch',arguments:{url:'http://127.0.0.1'},signal},async()=>JSON.stringify({ok:false,kind:'blocked_target'}));
 assert.equal(denied.isError,true);assert.match(denied.error.message,/blocked_target/);
});
