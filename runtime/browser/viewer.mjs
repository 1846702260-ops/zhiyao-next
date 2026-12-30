import {randomBytes} from 'node:crypto';
import {FirstFramebuffer} from './frame-wire.mjs';
import {WebSocketServer} from 'ws';

export const channel='/dsh-go/v1/browser/live';
export const control='/dsh-go/v1/browser/control';

// Only RFB 3.8 shared sessions, no clipboard, file transfer or desktop resizing.
// Reassemble messages before forwarding. A read-only client cannot smuggle input
// into a buffer with a framebuffer request.
export class ClientFilter{
  constructor(input){this.input=input;this.buffer=Buffer.alloc(0);this.phase=0;}
  feed(chunk,write){
    this.buffer=Buffer.concat([this.buffer,chunk]);
    while(this.buffer.length){
      const b=this.buffer;
      let n;
      if(this.phase===0){
        if(b.length<12)return;
        if(b.subarray(0,12).toString()!=='RFB 003.008\n')throw Error();
        n=12;
      }else if(this.phase<3){
        if(b[0]!==1)throw Error();
        n=1;
      }else switch(b[0]){
        case 0:n=20;break;
        case 2:if(b.length<4)return;n=4+4*b.readUInt16BE(2);break;
        case 3:n=10;break;
        case 6:if(b.length<8)return;n=8+Math.abs(b.readInt32BE(4));break;
        case 150:n=10;break;
        case 248:if(b.length<9)return;n=9+b[8];break;
        case 4:case 5:case 255:
          if(!this.input||b[0]===255&&b.length>=2&&b[1]!==0)throw Error();
          n=b[0]===4?8:b[0]===5?6:12;break;
        default:throw Error();
      }
      if(n>8192)throw Error();
      if(b.length<n)return;
      if(this.phase<3||b[0]!==6)write(b.subarray(0,n));
      this.phase=Math.min(3,this.phase+1);
      this.buffer=b.subarray(n);
    }
  }
}
const key=()=>randomBytes(24).toString('base64url');
export function viewer(service,cancel){
  const wss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});
  const tickets=new Map();
  const clients=new Set();
  const generations=new Map();
  let busy=false;
  function revoke(){
    tickets.clear();
    for(const c of clients)c.close();
  }
  const valid=(b,q)=>b&&q?.taskId===b.scope.taskId&&q.browserId===b.scope.browserId&&
    q.epoch===b.view.controlEpoch&&['agent','human','waiting_user'].includes(b.view.state);
  async function handle(q){
    const b=service.get();
    if(!valid(b,q)||busy)throw Error('stale');
    busy=true;
    try{
      if(q.action==='ticket'){
        const input=b.view.state==='human'&&(!b.viewTimer||b.ownerOnlyControl);
        if(input&&(!b.lease||q.lease!==b.lease))throw Error();
        if(tickets.size>=32)throw Error();
        const ticket=key(),viewGeneration=key(),frameSeq=b.view.frameSeq??0;
        tickets.set(ticket,{b,epoch:q.epoch,input,viewGeneration,frameSeq,acked:false,until:Date.now()+15000});
        setTimeout(()=>tickets.delete(ticket),15000).unref();
        return {ticket,input,viewGeneration,frameSeq};
      }
      if(q.action==='frame_ack'){
        const g=generations.get(q.viewGeneration);
        if(!g||g.b!==b||g.epoch!==q.epoch||g.frameSeq!==q.frameSeq||(!g.wire?.sent||!g.requested))throw Error('stale_frame');
        if(b.presentation.seen(g))b.displayChanged();
        return {ok:true,ack:'rendered',presentation:b.presentation.snapshot()};
      }
      if(q.action==='take'&&(!b.viewTimer||b.ownerOnlyControl)&&b.view.state!=='human'){
        revoke();
        b.lease=await b.request('take',null,q.epoch);
        return {lease:b.lease,state:b.view};
      }
      if(q.action==='recover'&&(!b.viewTimer||b.ownerOnlyControl)&&b.view.state==='human'){
        // The peer may already have received our close frame while TCP teardown
        // is pending. Retire that input path before rotating its lease.
        for(const client of clients)if(client.closing())client.close();
        if(clients.size)throw Error('control_busy');
        revoke();
        b.lease=await b.request('recover',null,q.epoch);
        return {lease:b.lease,state:b.view};
      }
      if(q.action==='give'&&!b.scope.manual&&b.lease&&q.lease===b.lease){
        if(b.viewTimer&&!b.ownerOnlyControl)throw Error('work_finished');
        revoke();
        const lease=b.lease;b.lease=null;
        // Returning an owner-only retained session retires input to VIEWING,
        // not to the completed Work model. Broker.act still rejects.
        if(b.viewTimer)await b.request('freeze',null,q.epoch);
        else await b.request('give',lease,q.epoch);
        return {state:b.view};
      }
      if(q.action==='mode'&&(!b.viewTimer||b.ownerOnlyControl)&&['auto','mobile','desktop'].includes(q.mode)){
        if(b.view.state==='human'&&(!b.lease||q.lease!==b.lease))throw Error();
        revoke();
        const prior=b.lease;
        b.lease=null;
        const result=await b.request('mode',{mode:q.mode,lease:prior},q.epoch);
        b.lease=result.lease??null;
        return {state:b.view,...(b.lease?{lease:b.lease}:{})};
      }
      if(q.action==='stop'){
        revoke();
        if(b.viewTimer){
          await service.close(b.scope.taskId,b.presentation.verification==='verified'?'completed':'failed');
          return {state:b.view};
        }
        const done=b.end('stopped');
        if(!b.scope.manual)await cancel(b.scope.workSessionId);
        await done;
        return {state:b.view,submitted:'unknown'};
      }
      throw Error();
    }finally{busy=false;}
  }
  function upgrade(req,socket,head,peer){
    if(peer?.principal?.kind!=='owner'||peer.signal.aborted){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      const timer=setTimeout(()=>ws.terminate(),5000);
      ws.on('error',()=>ws.terminate());
      ws.once('close',()=>clearTimeout(timer));
      ws.once('message',async(raw,binary)=>{
        clearTimeout(timer);
        const token=raw.toString();
        const grant=tickets.get(token);tickets.delete(token);
        const b=service.get();
        if(binary||!grant||b!==grant.b||grant.until<Date.now()||!b||grant.epoch!==b.view.controlEpoch||
          peer.signal.aborted||busy||clients.size>=3||grant.input&&clients.size)return ws.terminate();
        const rfb=await b.request('stream',null,grant.epoch).catch(()=>null);
        if(!rfb?.write||ws.readyState!==1||b!==service.get()||busy||grant.epoch!==b.view.controlEpoch||
            peer.signal.aborted||clients.size>=3||grant.input&&clients.size){
          rfb?.destroy();return ws.terminate();
        }
        const filter=new ClientFilter(grant.input);
        grant.wire=new FirstFramebuffer();
        const client={closing:()=>ws.readyState!==ws.OPEN,close(){
          if(!clients.delete(client))return;
          b.off('change',check);
          peer.signal.removeEventListener('abort',client.close);
          generations.delete(grant.viewGeneration);
          b.presentation.leave(grant);b.displayChanged();
          rfb.destroy();ws.terminate();
        }};
        function check(){
          if(b.view.controlEpoch!==grant.epoch||grant.input&&b.viewTimer&&!b.ownerOnlyControl||!['agent','waiting_user','human'].includes(b.view.state))client.close();
        }
        b.on('change',check);clients.add(client);
        generations.set(grant.viewGeneration,grant);b.presentation.join(grant);b.displayChanged();
        peer.signal.addEventListener('abort',client.close,{once:true});
        ws.once('close',client.close);
        rfb.once('error',client.close);rfb.once('close',client.close);
        rfb.on('data',data=>{
          if(ws.bufferedAmount>4e6)return client.close();
          // A renderer ACK is an owner's client observation, not evidence that
          // the workflow succeeded. Require a transmitted framebuffer response
          // after a genuine shared RFB request, never a ticket/HTTP handshake.
          grant.wire.observe(data);
          ws.send(data,{binary:true});
        });
        rfb.resume();
        ws.on('message',(data,bin)=>{
          if(!bin||rfb.writableLength>65536||!clients.has(client))return client.close();
          try{filter.feed(data,m=>{if(filter.phase>=3&&m[0]===3)grant.requested=true;rfb.write(m);});}catch{client.close();}
        });
      });
    });
  }
  async function preview(q){
    const b=service.get();
    if(!valid(b,q)||busy)throw Error('stale');
    if(!b.view.previewAvailable||b.view.state==='human')return null;
    const shot=await b.request('preview',null,q.epoch);
    if(!valid(b,q)||service.get()!==b||shot&&shot.seq!==b.wireSeq)throw Error('stale');
    return shot?{...shot,seq:b.view.seq}:null;
  }
  return {handle,preview,upgrade,dispose(){revoke();wss.close();}};
}
