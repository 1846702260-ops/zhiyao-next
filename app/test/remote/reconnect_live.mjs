// Run from the repo root. The test proxy and Host only listen on loopback.
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:https';
import {request} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const root=resolve(process.env.DSH_PREFIX,'node_modules/@deepseek-ai');
const {createAfterScheduleRecord}=await import(pathToFileURL(join(root,'dsh-schedule/lib/index.js')));
const home=mkdtempSync(join(tmpdir(),'reconnect-'));
const local='127.0.0.1';
const file=name=>join(home,name);
const sockets=new Set();
let host, proxy, runner;
try {
  mkdirSync(file('dsh/storages'),{recursive:true});
  const id='probe-task';
  const task={record:createAfterScheduleRecord(id,'isolated',86400,Date.now(),id),
    target:{kind:'new',create:{}},involvedSessionIds:[],status:'paused',
    deliveryHistory:{records:[],earlierRecordsUnavailable:false,earlierRecordsPruned:false}};
  writeFileSync(file('dsh/storages/schedule.json'),JSON.stringify({
    unit:{name:'schedule',version:2},global:null,tables:{tasks:{[id]:task}}}));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',file('key'),'-out',file('cert')],{stdio:'ignore'});
  host=spawn(process.execPath,[join(root,'dsh/lib/bin.js'),'web','--host',local,'--port','0','--no-open'],{
    cwd:home,env:{HOME:home,DSH_HOME:file('dsh'),PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
  const launch=await new Promise((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error('Host startup timeout')),30000);
    let output='';
    function consume(chunk){
      output+=chunk;
      const hit=output.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/);
      if(hit){clearTimeout(timer);ok(hit);}
    }
    host.stdout.on('data',consume);
    host.stderr.on('data',consume);
    host.once('exit',()=>{clearTimeout(timer);fail(Error('Host stopped'));});
  });
  const port=Number(launch[1]);
  const calls=new Map();
  let attempts=0, accepted=0;
  const handshakes=[];
  proxy=createServer({key:readFileSync(file('key')),cert:readFileSync(file('cert'))}, (req,res)=>{
    const path=req.url.split('?')[0];
    calls.set(path,(calls.get(path)??0)+1);
    const upstream=request({host:local,port,path:req.url,headers:req.headers,method:req.method},r=>{
      if(path==='/api/session/rename' && existsSync(file('lose-receipt'))){
        assert.equal(r.statusCode,200);
        rmSync(file('lose-receipt'));
        r.on('end',()=>res.destroy());
        r.resume();
        return;
      }
      res.writeHead(r.statusCode,r.headers);r.pipe(res);
    });
    upstream.on('error',()=>res.destroy());
    req.pipe(upstream);
  });
  proxy.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
  proxy.on('upgrade',(req,s,head)=>{
    attempts++;
    s.on('error',()=>s.destroy());
    if(existsSync(file('expired'))){
      handshakes.push('401');
      rmSync(file('expired'));
      s.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if(existsSync(file('stall'))){handshakes.push('stall');rmSync(file('stall'));return;}
    handshakes.push('upgrade');
    const sequence=++accepted;
    const dest=connect(port,local);
    dest.on('error',()=>s.destroy());
    dest.on('close',()=>s.destroy());
    s.on('close',()=>dest.destroy());
    dest.write('GET /api/remote.mux HTTP/1.1\r\n'+Object.entries(req.headers).map(([k,v])=>k+': '+v+'\r\n').join('')+'\r\n');
    dest.write(head);
    s.pipe(dest);
    dest.on('data',chunk=>{
      if(sequence===1 && existsSync(file('freeze'))) return;
      s.write(chunk);
    });
  });
  proxy.listen(0,local);await once(proxy,'listening');
  runner=spawn('flutter',['test','--no-pub','-r','expanded','test/remote/reconnect_live_test.dart'],{
    cwd:'app',env:{...process.env,ZY_ISOLATED:home,ZY_TLS_PORT:String(proxy.address().port),
      ZY_AUTHORITY:local+':'+port,ZY_LOGIN:launch[2]},stdio:['ignore','pipe','pipe'],timeout:150000});
  const show=chunk=>process.stdout.write(String(chunk).replaceAll(launch[2],'[redacted]'));
  runner.stdout.on('data',show);runner.stderr.on('data',show);
  const [code]=await once(runner,'exit');
  assert.equal(code,0);
  assert.equal(calls.get('/api/session/create'),2);
  assert.deepEqual(handshakes,['upgrade','upgrade','stall','upgrade','401','upgrade']);
  assert.equal(calls.get('/api/session/rename'),4);
  for(const path of calls.keys())assert(!/prompt|schedule\/create|approval|events\/result/i.test(path));
  console.log({attempts,accepted,handshakes,initialSessions:2,unexpectedWrites:0});
}finally{
  for(const socket of sockets)socket.destroy();
  proxy?.close();
  for(const p of [runner,host])if(p && p.exitCode===null && !p.signalCode){
    p.kill();
    const timer=setTimeout(()=>p.kill('SIGKILL'),3000);
    await once(p,'exit');clearTimeout(timer);
  }
  rmSync(home,{recursive:true,force:true});
}
