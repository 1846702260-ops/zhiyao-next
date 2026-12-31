// Private IPC from the host only. No listener for model tools or CDP.
import {createConnection} from 'node:net';
import {once} from 'node:events';
import {trustedPath} from './isolation.mjs';
import {Session} from './session.mjs';
let session;
async function run({method,scope,epoch,args}){
  if(method==='start'&&!session){
    if(!args.fixture){
      if(process.getuid()!==args.workerUid)throw Error();
      trustedPath(args.root,args.workerUid);
    }
    session=new Session(args,scope,state=>process.send?.({state}));
    await session.start();
    return true;
  }
  if(method==='stop')return session?.stop(args);
  if(method==='act')return session.act(scope,epoch,args);
  if(method==='freeze')return session.freeze(scope,epoch);
  if(method==='recover')return session.recover(scope,epoch);
  if(method==='take')return session.take(scope,epoch);
  if(method==='give')return session.give(scope,epoch,args);
  if(method==='mode')return session.changeMode(scope,epoch,args);
  if(method==='preview')return session.preview(scope,epoch);
  throw Error();
}
process.on('message',async msg=>{
  try{
    if(msg.method==='stream'){
      session.match(msg.scope,msg.epoch);
      const stream=createConnection(session.runtime.socket);
      try{
        await once(stream,'connect');
        const signal=AbortSignal.timeout(5000);
        let banner='';
        while(banner.length<12){
          const [chunk]=await once(stream,'data',{signal});
          stream.pause();
          banner+=chunk.toString('latin1');
          if(banner.length<12)stream.resume();
        }
        if(banner!=='RFB 003.008\n')throw Error('invalid handshake');
        session.match(msg.scope,msg.epoch);
        process.send({id:msg.id,banner},stream);
      }catch(error){stream.destroy();throw error;}
      return;
    }
    const value=await run(msg);
    process.send?.({id:msg.id,value});
  }catch{
    process.send?.({id:msg.id,error:'browser_unavailable'});
  }
});
process.once('disconnect',async()=>{await session?.stop();process.exit();});
