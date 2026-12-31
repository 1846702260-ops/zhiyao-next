import {safeNavigation,previewNavigation} from './public-navigation.mjs';
export {safeNavigation,previewNavigation} from './public-navigation.mjs';
import {request} from 'node:https';
import {request as local} from 'node:http';
import {lookup} from 'node:dns/promises';
import {isIP,BlockList} from 'node:net';
const blocked=new BlockList();
for(const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
  ['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['198.51.100.0',24],['203.0.113.0',24],['168.63.129.16',32],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]])
  blocked.addSubnet(ip,bits);

// No browser-direct network. Each upstream connection pins its vetted IPv4 address.
// Synthetic loopback is enabled only by a test harness that owns the ephemeral origin.
export function publicTarget(url){
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)&&!/(?:^|\.)(?:localhost|internal|local|home|lan|onion)$/i.test(url.hostname);
}

async function publicAddress(url){
  if(!publicTarget(url))throw Error('site_denied');
  const addresses=await lookup(url.hostname,{family:4,all:true});
  if(!addresses.length||addresses.some(a=>blocked.check(a.address)))throw Error('site_denied');
  return addresses[0].address;
}

export async function network(context,origin,human,fixture,publicRead=false){
  const u=new URL(origin);
  const test=fixture===origin && u.hostname==='127.0.0.1' && u.protocol==='http:';
  if(!test && (u.protocol!=='https:'||isIP(u.hostname)||u.port))throw Error('site_denied');
  if(!test)await publicAddress(u);
  const uncredentialedDocuments=new Map();
  // Evidence from the actual mediated network response (never a second fetch).
  // This is a conservative prerequisite for an owner-only thumbnail, not a
  // claim that any site without credentials can never contain personal data.
  function recordDocument(url,ok){
    uncredentialedDocuments.delete(url);
    if(ok)uncredentialedDocuments.set(url,Date.now());
    while(uncredentialedDocuments.size>32)uncredentialedDocuments.delete(uncredentialedDocuments.keys().next().value);
  }
  await context.routeWebSocket('**/*',s=>s.close());
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    try{
      const external=url.origin!==origin;
      const resource=req.resourceType();
      const allowedExternal=publicRead&&!test&&['document','image','stylesheet','script','font','media'].includes(resource);
      if((external&&!allowedExternal)||url.username||url.password||!['GET','HEAD',...(!external&&human()?['POST']:[])].includes(req.method()))
        throw Error();
      const headers=await req.allHeaders();
      // Revalidate document navigation on each hop; don't attach original query values
      // to a redirect. Human control is separately authenticated and scoped.
      if(resource==='document'&&!human() && !safeNavigation(url))throw Error();
      const target=resource==='document'&&!human()?new URL(safeNavigation(url)):url;
      const cleanDocument=resource==='document'&&req.method()==='GET'&&!external&&
        !headers.cookie&&!headers.authorization&&!human()&&previewNavigation(url);
      if(resource==='document')recordDocument(url.href,false);
      for(const h of ['connection','proxy-authorization','authorization','accept-encoding','transfer-encoding'])delete headers[h];
      if(publicRead&&!human())delete headers.cookie;
      if(external)for(const key of Object.keys(headers))if(!['accept','accept-language','user-agent'].includes(key))delete headers[key];
      headers.host=url.host;
      const address=test?'127.0.0.1':await publicAddress(url);
      const body=req.postDataBuffer();
      if(body && (external||body.length>65536)) throw Error();
      const response=await new Promise((ok,fail)=>{
        const upstream=(test?local:request)(target,{method:req.method(),headers,agent:false,
          signal:AbortSignal.timeout(12000),family:4,lookup:(_h,_o,cb)=>cb(null,address,4)},res=>{
          const data=[];let size=0;
          res.on('error',fail);
          res.on('data',b=>{size+=b.length;if(size>5e6)res.destroy(Error());else data.push(b);});
          res.on('end',()=>ok({status:res.statusCode,headers:res.headers,body:Buffer.concat(data)}));
        });
        upstream.on('error',fail);
        upstream.end(body);
      });
      if(response.headers.location){
        const next=new URL(response.headers.location,url);
        if(resource==='document'&&!human()){const safe=safeNavigation(next);if(!safe)throw Error();response.headers.location=safe;}
        if(next.origin!==origin){
          if(!publicRead || test || req.method()==='POST')throw Error();
          await publicAddress(next);
        }
      }
      if(resource==='document'){
        const cache=String(response.headers['cache-control']??'');
        const type=String(response.headers['content-type']??'');
        recordDocument(url.href,cleanDocument&&response.status>=200&&response.status<300&&
          !response.headers['set-cookie']&&(test||!/(?:private|no-store)/i.test(cache))&&
          /^text\/html(?:;|$)/i.test(type));
      }
      if(external)delete response.headers['set-cookie'];
      for(const h of ['connection','transfer-encoding','alt-svc','upgrade','keep-alive','content-length'])delete response.headers[h];
      if(response.headers['set-cookie'])response.headers['set-cookie']=response.headers['set-cookie'].join('\n');
      await route.fulfill(response);
    }catch{await route.abort('blockedbyclient').catch(()=>{});}
  });
  return {publicDocument(url){
    const target=new URL(url);target.hash='';
    const at=uncredentialedDocuments.get(target.href);
    return at!==undefined&&Date.now()-at<15*60*1000;
  }};
}
