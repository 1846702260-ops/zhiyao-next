import RFB from './node_modules/@novnc/novnc/core/rfb.js';

// The WebView has no credentials, navigation or network. Native owns the authenticated socket.
const port=window.ZyScreen;
const channel={
  readyState:1,protocol:'binary',binaryType:'arraybuffer',onopen:null,onerror:null,onmessage:null,onclose:null,
  close(){this.readyState=3;},
  send(bytes){
    const data=new Uint8Array(bytes);
    let s='';
    for(let i=0;i<data.length;i+=4096)s+=String.fromCharCode(...data.subarray(i,i+4096));
    port.postMessage(btoa(s));
  }
};
let rfb;
window.start=(input,generation=0)=>{
  if(rfb){
    rfb.disconnect();
    document.getElementById('screen').replaceChildren();
    channel.readyState=1;
  }
  rfb=new RFB(document.getElementById('screen'),channel,{shared:true});
  rfb.scaleViewport=true;
  rfb.viewOnly=!input;
  rfb.resizeSession=false;
  // noVNC connects before receiving pixels. Observe the first decoded
  // rectangle copied to the visible canvas, after the handshake and resize.
  const current=rfb;
  current.addEventListener('connect',()=>{
    const display=current._display;
    const target=display._targetCtx;
    const draw=target.drawImage;
    const rect=current._handleRect;
    let pixels=false;
    current._handleRect=function(){
      const data=this._FBU.encoding>=0 && this._FBU.width>0 && this._FBU.height>0;
      const done=rect.call(this);
      if(done && data)pixels=true;
      return done;
    };
    target.drawImage=function(...args){
      draw.apply(this,args);
      if(!pixels || current!==rfb)return;
      target.drawImage=draw;
      current._handleRect=rect;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(current===rfb && target.canvas.isConnected && target.canvas.width && target.canvas.height)
          port.postMessage('frame:'+generation);
      }));
    };
  });
  rfb.addEventListener('disconnect',()=>port.postMessage('closed'));
};
window.receive=data=>{
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  channel.onmessage?.({data:bytes.buffer});
};
window.typeKeys=text=>{
  if(!rfb||rfb.viewOnly)return;
  for(const char of text){
    const c=char.codePointAt(0);
    rfb.sendKey(c===8?0xff08:c===13?0xff0d:c>255?(0x1000000|c):c);
  }
};
port.postMessage('loaded');
