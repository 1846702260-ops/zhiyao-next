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
window.start=input=>{
  if(rfb){
    rfb.disconnect();
    document.getElementById('screen').replaceChildren();
    channel.readyState=1;
  }
  rfb=new RFB(document.getElementById('screen'),channel,{shared:true});
  rfb.scaleViewport=true;
  rfb.viewOnly=!input;
  rfb.resizeSession=false;
  rfb.addEventListener('connect',()=>port.postMessage('ready'));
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
