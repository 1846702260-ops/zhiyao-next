// Test-only loopback fixture. Production registration/readiness remains real.
// The only mocked network boundary is public search and HTTP response data.
import {appendFileSync} from 'node:fs';
export function apply(ctx,config){
 const endpoint=process.env.SYNTH_MODEL_ENDPOINT;
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint))throw Error('isolated fixture only');
 const log=(kind,detail)=>appendFileSync(config.log,JSON.stringify({kind,detail,at:Date.now()})+'\n');
 let installed=false;
 function ensureHttp(web){
  if(installed)return;
  const old=web.fetchProviders.get('http');
  if(!old)throw Error('actual HTTP provider absent');
  const mocked=Object.create(old); mocked.fetch=async function({url}){
    log('read',url);
    if(!['https://example.com/orbit','https://example.org/orbit','https://peps.python.org/pep-0779/'].includes(url))throw Error('unexpected fixture url');
    await new Promise(r=>setTimeout(r,80));
    return {url,statusCode:200,truncated:false,body:{kind:'text',content:'Orbit Fixture public evidence '+(url.includes('.com')?'ALPHA':'BETA')}};
  }; web.fetchProviders.set('http',mocked);
  installed=true;
 }
 const beforeAdmission=async id=>{const web=ctx.get('web');ensureHttp(web);log('readiness',{search:await web.searchReady('custom-go'),fetch:await web.fetchReady('custom-go'),searchId:web.selectSearchProvider('custom-go').id,fetchId:web.selectFetchProvider().id});log('admit',id);};
 if(process.env.SYNTH_REAL_SEARCH_LEDGER==='1'){
  ctx.inject(['zyResearchBudget','web'],scope=>{
   const budget=scope.get('zyResearchBudget'),original=budget.searchAdmission;
   budget.searchAdmission=async(req,id)=>{await beforeAdmission(id);return original(req,id);};
  });
 }else ctx.provide('zyResearchBudget',{available:true,searchProvider:'bing-rss',search:async(_,id)=>{await beforeAdmission(id);return id==='bing-rss';},
  chatRoutes:[{provider:'custom-go',model:'synthetic-public',free:true,efforts:['default']}],allowChat:()=>true,
  routes:()=>[{provider:'custom-go',model:'synthetic-public',free:true,efforts:['default']}]});
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(input,opts)=>{
   const url=new URL(typeof input==='string'?input:input.url??input.href);
   if(url.hostname==='mcp.exa.ai'&&url.pathname==='/mcp'){
     const b=JSON.parse(opts.body);log('provider-physical',{provider:'exa-mcp',method:b.method});
     const rpc=result=>new Response(JSON.stringify({jsonrpc:'2.0',id:b.id,result}),{headers:{'content-type':'application/json'}});
     if(b.method==='initialize')return rpc({protocolVersion:'2025-03-26',capabilities:{tools:{}}});
     if(b.method==='notifications/initialized')return new Response(null,{status:202});
     if(b.method==='tools/list')return rpc({tools:[{name:'web_search_exa',inputSchema:{properties:{query:{type:'string'},numResults:{type:'number'}}}}]});
     if(b.method==='tools/call'&&b.params?.name==='web_search_exa'){log('search',b.params.arguments.query);return rpc({isError:true,content:[{type:'text',text:'429 rate limit'}]});}
     throw Error('unexpected MCP fixture route');
   }
   if(url.hostname==='api.tavily.com'&&url.pathname==='/search'){
     const b=JSON.parse(opts.body);log('provider-physical',{provider:'tavily-keyless'});log('search',b.query);
     return new Response(JSON.stringify({results:[{url:'https://example.com/orbit',title:'Orbit Fixture Observatory',content:'Orbit Fixture Observatory current public source synthetic evidence'}]}),{headers:{'content-type':'application/json'}});
   }
   if(['cn.bing.com','www.bing.com'].includes(url.hostname)){
     const q=url.searchParams.get('q')??'';log('search',q);
     if(q.includes('EmptyThenRedirect'))return url.hostname==='cn.bing.com'?new Response('<rss><channel></channel></rss>',{status:200}):new Response('',{status:302,headers:{location:'https://not-authorized.invalid/'}});
     if(q.includes('EmptyFixture'))return new Response('<rss><channel></channel></rss>',{status:200});
     if(/星河|图书馆|读书会/.test(q))return new Response('<rss><channel><item><title>星河图书馆读书会时间收费</title><link>https://example.com/orbit</link><description>星河图书馆周四19:40免费，synthetic fixture</description></item></channel></rss>',{status:200});
     if(['PEP 779','Python 3.14'].includes(q))return new Response('<rss><channel><item><title>PEP 779 Python 3.14 free-threaded official source</title><link>https://peps.python.org/pep-0779/</link><description>PEP 779 Python 3.14 free-threaded synthetic fixture</description></item></channel></rss>',{status:200});
     if(/2027/.test(q))return new Response('<rss><channel><item><title>2027年春节日期 Chinese New Year 2027</title><link>https://example.com/orbit</link><description>2027年春节 日期 Chinese New Year 2027 calendar synthetic fixture</description></item></channel></rss>',{status:200});
     return new Response('<rss><channel><item><title>Orbit Fixture Observatory</title><link>https://example.com/orbit</link><description>Orbit Fixture Observatory reference</description></item><item><title>Orbit Fixture Instrument</title><link>https://example.org/orbit</link><description>Orbit Fixture Instrument reference</description></item></channel></rss>',{status:200});
   }
   if(url.hostname==='127.0.0.1'||url.hostname==='localhost')return originalFetch(input,opts);
   log('unexpected',url.hostname);throw Error('fixture attempted external network');
 };
}
