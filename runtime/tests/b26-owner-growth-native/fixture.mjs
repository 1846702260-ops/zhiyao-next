// Test-only fixture: actual production header policy's existing loopback
// admission field is set to our private mock endpoint. Every web source is a
// fixed synthetic response; no external inference or web fetch is permitted.
export function apply(ctx){
 ctx.inject(['zyResearchBudget'],scope=>{const endpoint=process.env.ZY_B26_LOCAL_GO_ENDPOINT;if(!/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(endpoint??''))throw Error('loopback-only');scope.get('zyResearchBudget').localGoEndpoint=endpoint;});
 ctx.inject(['web'],scope=>{const web=scope.get('web'),old=web.fetchProviders.get('http');if(!old)throw Error('native HTTP provider unavailable');const mock=Object.create(old);mock.fetch=async({url})=>{if(url!=='https://example.com/news/orbit-2026')throw Error('synthetic source only');return {url,statusCode:200,body:{kind:'text',content:'Synthetic orbital observatory released an AI calibration file for the isolated fixture. It contains a measurable test result and a repeatable workflow.'}};};web.fetchProviders.set('http',mock);});
 const original=globalThis.fetch;globalThis.fetch=(input,options)=>{const target=new URL(typeof input==='string'?input:input.url??input.href);if(process.env.SYNTH_GROWTH_DEFAULTS==='1'&&target.hostname==='mcp.exa.ai'&&target.pathname==='/mcp'){
 const b=JSON.parse(options.body);const rpc=result=>Promise.resolve(new Response(JSON.stringify({jsonrpc:'2.0',id:b.id,result}),{headers:{'content-type':'application/json'}}));
 if(b.method==='initialize')return rpc({protocolVersion:'2025-03-26',capabilities:{tools:{}}});
 if(b.method==='notifications/initialized')return Promise.resolve(new Response(null,{status:202}));
 if(b.method==='tools/list')return rpc({tools:[{name:'web_search_exa',inputSchema:{properties:{query:{type:'string'}}}}]});
 if(b.method==='tools/call'&&b.params?.name==='web_search_exa')return rpc({isError:true,content:[{type:'text',text:'429 rate limit'}]});
 throw Error('unexpected MCP fixture route');
}
if(process.env.SYNTH_GROWTH_DEFAULTS==='1'&&target.hostname==='api.tavily.com'&&target.pathname==='/search'){
 const p=JSON.parse(options.body);if(!p.query)throw Error('no synthetic query');
 return Promise.resolve(new Response(JSON.stringify({results:[{title:'Orbital Calibration Research Observatory',url:'https://example.com/news/orbit-2026',content:'Synthetic orbital observatory released an AI calibration file for orbital calibration research.'}]}),{headers:{'content-type':'application/json'}}));
}if(['cn.bing.com','www.bing.com'].includes(target.hostname))return Promise.resolve(new Response('<rss><channel><item><title>Synthetic AI Observatory Research</title><link>https://example.com/news/orbit-2026</link><description>Synthetic orbital observatory released an AI calibration file with a measurable test result.</description></item></channel></rss>',{status:200}));if(!['127.0.0.1','localhost'].includes(target.hostname))throw Error('external request forbidden in B26 fixture');return original(input,options);};
}
