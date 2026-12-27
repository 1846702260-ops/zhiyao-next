import {request} from 'node:https';
import {request as local} from 'node:http';
import {lookup} from 'node:dns/promises';
import {isIP,BlockList} from 'node:net';
const blocked=new BlockList();
for(const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
  ['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]])
  blocked.addSubnet(ip,bits);

// No browser-direct network. Each upstream connection pins its vetted IPv4 address.
// Synthetic loopback is enabled only by a test harness that owns the ephemeral origin.
export async function network(context,origin,human,fixture){
  const u=new URL(origin);
  const test=fixture===origin && u.hostname==='127.0.0.1' && u.protocol==='http:';
  if(!test && (u.protocol!=='https:'||isIP(u.hostname)||u.port))throw Error('site_denied');
  const address=test?'127.0.0.1':(await lookup(u.hostname,{family:4})).address;
  if(!test && blocked.check(address))throw Error('site_denied');
  await context.routeWebSocket('**/*',s=>s.close());
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    try{
      if(url.origin!==origin||url.username||url.password||!['GET','HEAD',...(human()?['POST']:[])].includes(req.method()))
        throw Error();
      const headers=await req.allHeaders();
      for(const h of ['connection','proxy-authorization','authorization','accept-encoding','transfer-encoding'])delete headers[h];
      headers.host=u.host;
      const body=req.postDataBuffer();
      if(body && body.length>65536) throw Error();
      const response=await new Promise((ok,fail)=>{
        const upstream=(test?local:request)(url,{method:req.method(),headers,agent:false,
          signal:AbortSignal.timeout(12000),family:4,lookup:(_h,_o,cb)=>cb(null,address,4)},res=>{
          const data=[];let size=0;
          res.on('error',fail);
          res.on('data',b=>{size+=b.length;if(size>5e6)res.destroy(Error());else data.push(b);});
          res.on('end',()=>ok({status:res.statusCode,headers:res.headers,body:Buffer.concat(data)}));
        });
        upstream.on('error',fail);
        upstream.end(body);
      });
      if(response.headers.location && new URL(response.headers.location,url).origin!==origin)throw Error();
      for(const h of ['connection','transfer-encoding','alt-svc','upgrade','keep-alive','content-length'])delete response.headers[h];
      if(response.headers['set-cookie'])response.headers['set-cookie']=response.headers['set-cookie'].join('\n');
      await route.fulfill(response);
    }catch{await route.abort('blockedbyclient').catch(()=>{});}
  });
}
