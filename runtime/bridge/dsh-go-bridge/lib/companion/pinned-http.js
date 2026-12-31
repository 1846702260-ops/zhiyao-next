import {lookup} from 'node:dns/promises';
import {BlockList,isIPv4} from 'node:net';
import {get as https} from 'node:https';
import {get as http} from 'node:http';
import {Readable} from 'node:stream';
const reserved=new BlockList();
for(const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
  ['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],
  ['168.63.129.16',32],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]])
  reserved.addSubnet(ip,bits);
function deny(){throw Object.assign(Error('public address required'),{code:'WEB_BLOCKED_URL'});}

// Per-call adapter for DSH HttpFetchProvider. Keep its URL, redirect, deadline,
// MIME, decoder and streaming caps. No shared dispatcher or global mutation.
export function pinnedHttp(provider,allow,{feedDocument=false,allowQuery=false,allowTruncated=false}={}){
  if(provider?.id!=='http'||!provider.limits||typeof provider.followAndRead!=='function'||
    typeof provider.requestOnce!=='function'||typeof provider.readCapped!=='function')deny();
  const adapter=Object.create(provider);
  const cap = feedDocument ? 1048576 : 524288;
  adapter.limits = {...provider.limits, maxResponseBytes:Math.min(provider.limits.maxResponseBytes,cap)};
  if (feedDocument) adapter.limits.maxBodyChars = adapter.limits.maxResponseBytes;
  adapter.fetch=async(request,signal)=>{
    let result;
    try {result=await provider.fetch.call(adapter,request,signal);} catch(error) {
      // A real HTTP refusal/limit can omit MIME or carry a binary challenge.
      // The status is evidence; never decode the body or retry the challenge.
      if(error?.code!=='PUBLIC_HTTP_REFUSAL')throw error;
      return {url:error.publicUrl,statusCode:error.status,body:{kind:'text',content:''},truncated:false};
    }
    if(result.truncated&&!allowTruncated)throw Object.assign(Error('incomplete public response'),{code:'WEB_FETCH_TOO_LARGE'});
    return result;
  };
  adapter.requestOnce=async(url,signal)=>{
    signal.throwIfAborted();
    if(!allow(url.href)||!allowQuery&&url.search||url.hash||url.username||url.password||url.port||
       !['http:','https:'].includes(url.protocol)||url.hostname.startsWith('['))deny();
    const addresses=await lookup(url.hostname,{all:true,family:4,signal});
    signal.throwIfAborted();
    // Owner capability can change while DNS was pending. Recheck before
    // creating a socket, not just before starting resolver work.
    if(!allow(url.href)||!addresses.length||addresses.some(a=>!isIPv4(a.address)||reserved.check(a.address)))deny();
    return new Promise((resolve,reject)=>{
      const get=url.protocol==='https:'?https:http;
      get(url,{agent:false,family:4,signal,lookup:(_name,_opts,cb)=>cb(null,addresses[0].address,4),
        headers:{'user-agent':provider.limits.userAgent,'accept-encoding':'identity'}},res=>{
        if([401,403,429].includes(res.statusCode)){
          const status=res.statusCode;res.destroy();
          reject(Object.assign(Error('public HTTP refusal'),{code:'PUBLIC_HTTP_REFUSAL',status,publicUrl:url.href}));return;
        }
        if(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){
          res.destroy();reject(Error('unsupported encoding'));return;
        }
        try{
          const empty=[204,205,304].includes(res.statusCode);
          if(empty)res.resume();
          resolve(new Response(empty?null:Readable.toWeb(res),{status:res.statusCode,headers:res.headers}));
        }catch(e){res.destroy();reject(e);}
      }).on('error',reject);
    });
  };
  return adapter;
}
