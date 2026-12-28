import {createServer} from 'node:tls';
import {connect} from 'node:net';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
export async function tlsClient({host,workRoot,sessionId,repoRoot,feed=false,phase}){
  const url=new URL(host.url);
  const key=join(workRoot,'tls-key'),cert=join(workRoot,'tls-cert');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  const proxy=createServer({key:await readFile(key),cert:await readFile(cert)},client=>{
    const upstream=connect(Number(url.port),'127.0.0.1');
    client.on('error',()=>upstream.destroy());
    upstream.on('error',()=>client.destroy());
    client.pipe(upstream).pipe(client);
  });
  await rm(key);
  await new Promise(ok=>proxy.listen(0,'127.0.0.1',ok));
  try{
    const proc=spawn('flutter',['test','--no-pub','-r','expanded',phase?'test/companion/unified_host_test.dart':feed?'test/zy_life/feed_host_test.dart':'test/companion/browser_host_test.dart'],{
      cwd:join(repoRoot,'app'),stdio:['ignore','inherit','inherit'],env:{...process.env,
        ZY_UNIFIED_PHASE:phase??'',ZY_FEED_CLIENT:feed?'1':'0',ZY_TEST_TLS:'https://127.0.0.1:'+proxy.address().port,ZY_TEST_HOST:url.host,ZY_TEST_CERT:cert,
        ZY_TEST_LOGIN:url.searchParams.get('token'),ZY_TEST_CHAT:sessionId}});
    const [code]=await once(proc,'exit');
    if(code!==0)throw Error('Flutter TLS client failed');
  }finally{proxy.close();await rm(cert);}
}
