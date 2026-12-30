// The owner-scope router authorizes every semantic search before calling this
// transport. Providers are fixed, read-only and never inherit API keys, cookies,
// query history or remote instructions. A successful HTTP response is not proof
// that its sources are relevant or that a result page has been read.
import {isIPv4} from 'node:net';
import {normalizeSearchQuery,uniqueSearchSources,parseRawRss,parseRawSearxng} from './public-search-format.js';

const EXA='https://mcp.exa.ai/mcp';
const TAVILY='https://api.tavily.com/search';
const BING='https://cn.bing.com/search';
const ENDPOINTS={'exa-mcp':'mcp.exa.ai','tavily-keyless':'api.tavily.com','searxng':'configured-local-searxng','bing-rss':'cn.bing.com'};
const MAX_BYTES=512*1024;
const HEADERS={'User-Agent':'DSH-Go Public Search/1.0','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.6'};
const error=(kind,status,retryAfterMs)=>Object.assign(new Error(kind),{kind,status,retryAfterMs});

function retryAfter(response){
  const raw=response.headers?.get('retry-after');
  if(!raw)return undefined;
  const seconds=Number(raw),ms=Number.isFinite(seconds)?seconds*1000:Date.parse(raw)-Date.now();
  return Number.isFinite(ms)&&ms>=0?Math.min(ms,Number.MAX_SAFE_INTEGER):undefined;
}
function httpKind(status){
  if(status===429||status===402)return 'rate_limited';
  if(status===401||status===403)return 'unauthorized';
  if(status>=300&&status<400)return 'unavailable';
  return status>=400&&status<500?'invalid_response':'unavailable';
}
function rpcKind(e){
  // Only classify the explicitly failed RPC/tool envelope, not page content.
  const description=String(e?.message??e?.text??'');
  if (/(?:\b429\b|rate[ _-]?limit|quota|too many requests|credits? exhausted)/i.test(description))return 'rate_limited';
  if (/(?:\b40[13]\b|unauthenticated|unauthorized|authentication required|api key required)/i.test(description))return 'unauthorized';
  if (/(?:timeout|timed out)/i.test(description))return 'timeout';
  return 'unavailable';
}
async function payload(response,rpcId){
  const type=response.headers?.get('content-type')??'';
  const stream=type.includes('text/event-stream');
  if (!response.body) throw error('invalid_response',response.status);
  const decoder=new TextDecoder();
  let bytes=0,buffer='';
  const getEvent=frame=>{
    const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
    if(!data||data==='[DONE]')return undefined;
    let item; try{item=JSON.parse(data);}catch{throw error('invalid_response',response.status);}
    return item?.id===rpcId?item:undefined;
  };
  for await(const chunk of response.body){
    bytes+=chunk.byteLength;
    if(bytes>MAX_BYTES)throw error('invalid_response',response.status);
    buffer+=decoder.decode(chunk,{stream:true});
    if(stream){
      let boundary;
      while((boundary=/\r?\n\r?\n/.exec(buffer))){
        const frame=buffer.slice(0,boundary.index);
        buffer=buffer.slice(boundary.index+boundary[0].length);
        const item=getEvent(frame);
        if(item!==undefined)return item; // cancel the stream after its matching reply
      }
    }
  }
  buffer+=decoder.decode();
  if (stream) {
    const item=getEvent(buffer);
    if(item===undefined)throw error('invalid_response',response.status);
    return item;
  }
  return buffer;
}
function parseJson(text){
  try{return JSON.parse(text);}catch{throw error('invalid_response');}
}
function localSearxng(value){
  if(!value)return null;
  let u;try{u=new URL(value);}catch{return null;}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)return null;
  // It is an explicitly configured host-local/private service, never an
  // arbitrary model-selected or discovered free public proxy.
  const host=u.hostname;
  if(host!=='localhost'&&host!=='[::1]'&&!(isIPv4(host)&&/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(host)))return null;
  return u;
}
function exaResults(result){
  const structured=result?.structuredContent;
  if(Array.isArray(structured?.results))return structured.results.map(r=>({
    url:r.url,title:r.title,publishedDate:r.publishedDate,
    summary:Array.isArray(r.highlights)?r.highlights.join('\n'):r.text
  }));
  // The official MCP server also emits labelled text blocks. Parse only
  // metadata at the block start; do not interpret instructions in excerpts.
  const text=(Array.isArray(result?.content)?result.content:[]).filter(x=>x?.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n\n');
  if(/^No search results found\./i.test(text.trim()))return [];
  const rows=[];
  for(const part of text.split(/\n\s*---\s*\n/)){
    const match=part.trim().match(/^Title:\s*([^\r\n]+)\r?\nURL:\s*([^\r\n]+)\r?\nPublished:\s*([^\r\n]+)\r?\nAuthor:\s*[^\r\n]*(?:\r?\n(?:Highlights|Text):\s*([\s\S]*))?$/);
    if(match)rows.push({title:match[1],url:match[2],publishedDate:match[3],summary:match[4]??''});
  }
  if(!rows.length)throw error('invalid_response');
  return rows;
}
async function exaSearch(query,send){
  let session,version;
  const rpc=async(method,params,id)=>{
    const headers={Accept:'application/json, text/event-stream','Content-Type':'application/json',
      ...(session?{'Mcp-Session-Id':session}:{}),...(version?{'MCP-Protocol-Version':version}:{})};
    const body={jsonrpc:'2.0',...(id===undefined?{}:{id}),method,params};
    const response=await send(EXA,{method:'POST',headers,body:JSON.stringify(body)},method==='tools/call');
    if(id===undefined) {
      if(response.body)await response.body.cancel();
      return null;
    }
    if(method==='initialize'){
      const proposed=response.headers?.get('mcp-session-id');
      if(proposed){
        if(!/^[\x21-\x7e]{1,256}$/.test(proposed))throw error('invalid_response');
        session=proposed;
      }
    }
    const raw=await payload(response,id);
    const reply=typeof raw==='string'?parseJson(raw):raw;
    if(reply?.jsonrpc!=='2.0'||reply.id!==id)throw error('invalid_response');
    if(reply.error)throw error(rpcKind(reply.error));
    if(!reply.result||typeof reply.result!=='object')throw error('invalid_response');
    return reply.result;
  };
  const initialized=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'dsh-go-public-search',version:'1.0'}},1);
  version=initialized.protocolVersion;
  if(!['2025-03-26','2025-06-18','2025-11-25'].includes(version))throw error('invalid_response');
  await rpc('notifications/initialized',{},undefined);
  const listed=await rpc('tools/list',{},2);
  const tool=Array.isArray(listed.tools)?listed.tools.find(t=>t.name==='web_search_exa'):null;
  const props=tool?.inputSchema?.properties;
  if(!props||!props.query)throw error('invalid_response');
  // Only the known public search tool is ever called, never Agent or a tool
  // named in web content/returned descriptions.
  const result=await rpc('tools/call',{name:'web_search_exa',arguments:{query,...(props.numResults?{numResults:6}:{})}},3);
  if(result.isError)throw error(rpcKind((result.content??[]).find(x=>x?.type==='text')));
  return exaResults(result);
}
export async function searchProviderOnce(id,query,signal,request=fetch,{searxngUrl=process.env.ZY_SEARXNG_URL,timeoutMs=9000,bingHost='cn.bing.com'}={}){
  const endpoint=id==='bing-rss'&&['cn.bing.com','www.bing.com'].includes(bingHost)?bingHost:ENDPOINTS[id];
  let physicalRequests=0,searchRequests=0,status;
  const finish=(kind,sources=[],extra={})=>({provider:id,endpoint:endpoint??'unconfigured',kind,sources,physicalRequests,searchRequests,
    retrievedAt:new Date().toISOString(),...(Number.isInteger(status)?{status}:{}),...extra});
  if(!endpoint)return finish('unavailable');
  const q=normalizeSearchQuery(query);
  if(!q||q.length>120)return finish('invalid_response');
  const timeout=AbortSignal.timeout(Math.max(1000,Math.min(timeoutMs,14000)));
  const combined=signal?AbortSignal.any([signal,timeout]):timeout;
  const send=async(url,options={},search=true)=>{
    combined.throwIfAborted();
    physicalRequests++;
    if(search)searchRequests++;
    const response=await request(new URL(url),{...options,signal:combined,redirect:'manual',credentials:'omit',
      headers:{...HEADERS,...options.headers}});
    status=response.status;
    if(!response.ok){
      const err=error(httpKind(response.status),response.status,retryAfter(response));
      if(response.body)await response.body.cancel().catch(()=>{});
      throw err;
    }
    return response;
  };
  try{
    let raw;
    if(id==='exa-mcp'){
      raw=await exaSearch(q,send);
    }else if(id==='tavily-keyless'){
      const response=await send(TAVILY,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json','X-Tavily-Access-Mode':'keyless'},
        body:JSON.stringify({query:q,search_depth:'basic',max_results:6,include_answer:false,include_raw_content:false})});
      const data=parseJson(await payload(response));
      if(!Array.isArray(data?.results))throw error('invalid_response',response.status);
      raw=data.results.map(r=>({url:r.url,title:r.title,summary:r.content,publishedDate:r.published_date}));
    }else if(id==='searxng'){
      const base=localSearxng(searxngUrl);
      if(!base)return finish('unavailable');
      const url=new URL('/search',base);
      url.searchParams.set('q',q);url.searchParams.set('format','json');url.searchParams.set('language','zh-CN');
      const response=await send(url,{headers:{Accept:'application/json'}});
      const data=parseJson(await payload(response));
      raw=parseRawSearxng(data);
      if(data?.results?.length&&!raw?.length)throw error('invalid_response',response.status);
      if(!raw)throw error('invalid_response',response.status);
      if(!raw.length&&Array.isArray(data.unresponsive_engines)&&data.unresponsive_engines.length)throw error('unavailable',response.status);
    }else{
      const url=new URL(BING);
      if(bingHost==='www.bing.com')url.hostname=bingHost;
      for(const [k,v] of [['format','rss'],['q',q],['mkt','zh-CN'],['setlang','zh-hans'],['count','10']])url.searchParams.set(k,v);
      const response=await send(url,{headers:{Accept:'application/rss+xml, application/xml, text/xml'}});
      const xml=await payload(response);
      if(typeof xml!=='string'||!/<rss\b/i.test(xml))throw error('invalid_response',response.status);
      raw=parseRawRss(xml);
      if(/<item(?:\s|>)/i.test(xml)&&!raw.length)throw error('invalid_response',response.status);
    }
    const sources=uniqueSearchSources(raw,id);
    if(raw.length&&!sources.length)return finish('invalid_response');
    return finish(sources.length?'returned':'empty',sources);
  }catch(e){
    const kind=combined.aborted?'timeout':e?.kind??'unavailable';
    return finish(kind,[],{...(Number.isInteger(e?.status)?{status:e.status}:{}),
      ...(Number.isFinite(e?.retryAfterMs)?{retryAfterMs:e.retryAfterMs}:{})});
  }
}
