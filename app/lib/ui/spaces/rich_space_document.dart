// Pure document builder shared by Flutter and actual desktop WebKit/Chromium
// harness. No host URL, cookies, owner keys, auth or filesystem in the HTML.
import 'dart:convert';

const richSpaceChildCsp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: blob:; font-src data:; media-src data: blob:; "
    "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; "
    "object-src 'none'; base-uri 'none'; form-action 'none'; manifest-src 'none'; "
    "navigate-to 'none'";

const richSpaceOuterCsp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "frame-src 'self' about:; connect-src 'none'; object-src 'none'; "
    "base-uri 'none'; form-action 'none'; worker-src 'none'; img-src data:; "
    "navigate-to 'none'";

/// A JSON value as one JavaScript expression, safe against script termination.
String richSpaceJs(Object? value) =>
    jsonEncode(value)
        .replaceAll('<', r'\u003c')
        .replaceAll('>', r'\u003e')
        .replaceAll('&', r'\u0026')
        .replaceAll('\u2028', r'\u2028')
        .replaceAll('\u2029', r'\u2029');

const _childPrelude = r'''
(() => {
  'use strict';
  const tag = '__zy_private_space_v1__';
  const nonce = __NONCE__;
  const parentRef = window.parent;
  const serialize = JSON.stringify.bind(JSON);
  const deserialize = JSON.parse.bind(JSON);
  const post = parentRef.postMessage.bind(parentRef);
  const add = window.addEventListener.bind(window);
  const define = Object.defineProperty;
  const own = Object.prototype.hasOwnProperty;
  const freeze = Object.freeze;
  const deny = () => { throw new Error('External access is disabled in a private Space'); };
  function disable(target, name, replacement) {
    for(let p=target;p;p=Object.getPrototypeOf(p)){
      if(!own.call(p,name)&&p!==target)continue;
      try{ if(name in target)define(p,name,{value:replacement,configurable:false,writable:false}); }
      catch(_){ try{p[name]=replacement;}catch(_){} }
    }
  }
  // Defense in depth: native resource isolation denies network loads; opaque
  // origin and CSP remove frame/worker/storage authority. RTC/data channels
  // and similar network APIs are also neutralized before untrusted code.
  const disabled = [
    'fetch','XMLHttpRequest','WebSocket','EventSource','WebTransport',
    'RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection',
    'RTCIceTransport','RTCDtlsTransport','RTCSctpTransport',
    'Worker','SharedWorker','BroadcastChannel','Notification',
    'PaymentRequest','PresentationRequest','WebSocketStream','TCPSocket','UDPSocket',
    'open','showOpenFilePicker','showSaveFilePicker','showDirectoryPicker',
    'alert','confirm','prompt','print'
  ];
  for (const name of disabled) disable(window,name,deny);
  for(const name of ['sendBeacon','share','registerProtocolHandler','getUserMedia',
    'webkitGetUserMedia','requestMIDIAccess','getInstalledRelatedApps']) disable(navigator,name,deny);
  for(const name of ['serviceWorker','mediaDevices','usb','serial','hid','bluetooth','clipboard','credentials','storage','geolocation']) {
    try { define(navigator,name,{value:undefined,configurable:false,writable:false}); } catch (_) {}
  }
  for(const name of ['localStorage','sessionStorage','indexedDB','caches','openDatabase']) {
    try { define(window,name,{value:undefined,configurable:false,writable:false}); } catch (_) {}
  }
  // No nested browsing contexts, including a same-origin initial blank frame.
  // Prevent dynamically creating/inserting active realm elements. CSP remains
  // independently enforced for parser-created or overlooked resource markup.
  const nativeApply=Reflect.apply;
  const nativeTest=RegExp.prototype.test;
  const test=(r,s)=>nativeApply(nativeTest,r,[s]);
  const nativeEvery=Array.prototype.every;
  const every=(a,fn)=>nativeApply(nativeEvery,a,[fn]);
  const nodeType=Object.getOwnPropertyDescriptor(Node.prototype,'nodeType').get;
  const tagName=Object.getOwnPropertyDescriptor(Element.prototype,'tagName').get;
  const elementQuery=Element.prototype.querySelector;
  const fragmentQuery=DocumentFragment.prototype.querySelector;
  const documentQuery=Document.prototype.querySelector;
  const selector='iframe,frame,object,embed,portal,fencedframe';
  const activeNode=n=>{
    if(n===null||n===undefined||typeof n!=='object')return false;
    try{
      const kind=nativeApply(nodeType,n,[]);
      if(kind===1){
        return test(/^(IFRAME|FRAME|OBJECT|EMBED|PORTAL|FENCEDFRAME)$/i,nativeApply(tagName,n,[]))||
          !!nativeApply(elementQuery,n,[selector]);
      }
      if(kind===11)return !!nativeApply(fragmentQuery,n,[selector]);
      if(kind===9)return !!nativeApply(documentQuery,n,[selector]);
      return false;
    }catch(_){return true;}
  };
  function wrap(proto,name,guard){
    try{
      const old=proto[name]; if(typeof old!=='function')return;
      define(proto,name,{value:function(...args){if(!guard(args))return deny();return nativeApply(old,this,args);},writable:false,configurable:false});
    }catch(_){}
  }
  const safeTag=t=>typeof t==='string'&&!test(/(?:^|:)(iframe|frame|object|embed|portal|fencedframe)$/i,t);
  const safeMarkup=t=>typeof t==='string'&&!test(/<[s/]*(?:iframe|frame|object|embed|portal|fencedframe)(?:[s/>]|$)/i,t);
  wrap(Document.prototype,'createElement',a=>safeTag(a[0]));
  wrap(Document.prototype,'createElementNS',a=>safeTag(a[1]));
  for(const n of ['appendChild','insertBefore','replaceChild'])wrap(Node.prototype,n,a=>!activeNode(a[0]));
  for(const proto of [Element.prototype,Document.prototype,DocumentFragment.prototype])
    for(const n of ['append','prepend','replaceChildren','before','after','replaceWith'])wrap(proto,n,a=>every(a,x=>!activeNode(x)));
  wrap(Element.prototype,'insertAdjacentElement',a=>!activeNode(a[1]));
  wrap(Element.prototype,'insertAdjacentHTML',a=>safeMarkup(a[1]));
  wrap(Range.prototype,'createContextualFragment',a=>safeMarkup(a[0]));
  wrap(DOMParser.prototype,'parseFromString',a=>safeMarkup(a[0]));
  for(const n of ['open','write','writeln','close','execCommand'])disable(Document.prototype,n,deny);
  wrap(Range.prototype,'insertNode',a=>!activeNode(a[0]));
  wrap(Range.prototype,'surroundContents',a=>!activeNode(a[0]));
  for(const proto of [Element.prototype,ShadowRoot.prototype])
    for(const n of ['setHTML','setHTMLUnsafe'])wrap(proto,n,a=>safeMarkup(a[0]));
  for(const proto of [Element.prototype,ShadowRoot.prototype])
    for(const name of ['innerHTML','outerHTML']){
      try{
        const d=Object.getOwnPropertyDescriptor(proto,name);
        if(d&&d.set)define(proto,name,{get:d.get,set:function(s){if(!safeMarkup(s))return deny();return nativeApply(d.set,this,[s]);},configurable:false});
      }catch(_){}
    }
  // HTML source may itself contain an iframe; block content-window access and
  // remove such elements before the first event-loop turn. Direct navigation
  // and network loads are additionally blocked by the native view.
  for(const proto of [window.HTMLIFrameElement?.prototype,window.HTMLFrameElement?.prototype,window.HTMLObjectElement?.prototype]){
    if(!proto)continue;
    for(const name of ['contentWindow','contentDocument','getSVGDocument']){
      try{define(proto,name,{get:()=>null,configurable:false});}catch(_){}
    }
  }
  const removeActive = () => document.querySelectorAll('iframe,frame,object,embed,portal,fencedframe').forEach(n=>n.remove());
  new MutationObserver(removeActive).observe(document,{subtree:true,childList:true});
  let sequence=0, current=null;
  const pending=new Map(), listeners=new Set();
  let closed=false;
  function clean(x) { return deserialize(serialize(x)); }
  function publish(s) {
    current=clean(s);
    for(const fn of Array.from(listeners)) { try { fn(clean(current)); } catch (_) {} }
  }
  function request(action, operations) {
    if(closed) return Promise.reject(new Error('Space renderer closed'));
    if(pending.size>=8) return Promise.reject(new Error('Too many pending Space actions'));
    const id='r'+(++sequence);
    let message;
    try {
      message=clean({tag,nonce,id,action,...(operations===undefined?{}:{operations,expectedAppRevision:current.appRevision,expectedDataRevision:current.dataRevision})});
      if(serialize(message).length>65536) throw new Error('Request too large');
    } catch(err) { return Promise.reject(err); }
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{pending.delete(id); reject(new Error('Space request timed out'));},30000);
      pending.set(id,{resolve,reject,timeout});
      post(message,'*');
    });
  }
  add('message',event=>{
    if(event.source!==parentRef) return;
    const m=event.data;
    if(!m||m.tag!==tag||m.nonce!==nonce||m.kind!=='response') return;
    if(m.snapshot) publish(m.snapshot);
    if(m.id) {
      const p=pending.get(m.id);
      if(!p)return;
      clearTimeout(p.timeout);pending.delete(m.id);
      if(m.ok===true)p.resolve(current===null?null:clean(current));
      else p.reject(new Error(typeof m.error==='string'?m.error:'Space action rejected'));
    }
  });
  add('pagehide',()=>{
    closed=true; for(const p of pending.values()){clearTimeout(p.timeout);p.reject(new Error('Space renderer closed'));}
    pending.clear();listeners.clear();
  });
  const api={
    getSnapshot:()=>request('snapshot'),
    subscribe:fn=>{
      if(typeof fn!=='function')throw new TypeError('subscriber must be a function');
      listeners.add(fn);
      if(current!==null)try{fn(clean(current));}catch(_){}
      else request('snapshot').catch(()=>{});
      return ()=>listeners.delete(fn);
    },
    mutate:ops=>current===null?request('snapshot').then(()=>request('mutate',ops)):request('mutate',ops)
  };
  define(window,'Space',{value:freeze(api),configurable:false,writable:false});
  add('error',()=>post({tag,nonce,id:'error',action:'renderer-error'},'*'));
  add('unhandledrejection',()=>post({tag,nonce,id:'error',action:'renderer-error'},'*'));
  add('DOMContentLoaded',()=>post({tag,nonce,id:'ready',action:'ready'},'*'));
})();
''';

const _outerScript = r'''
(() => {
  'use strict';
  const tag='__zy_private_space_v1__', nonce=__NONCE__;
  const frame=document.getElementById('space-frame');
  const decode=base64=>new TextDecoder('utf-8').decode(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)));
  const child=decode(__CHILD__);
  const relay = message => {
    try { window.SpaceBridge.postMessage(JSON.stringify(message)); }
    catch (_) { /* no bridge: no access */ }
  };
  let retired=false, loaded=0;
  frame.addEventListener('load',()=>{
    loaded++;
    if(loaded>1){
      retired=true;
      frame.remove();
      relay({tag,nonce,id:'nav',action:'renderer-error'});
    }
  });
  window.addEventListener('message',event=>{
    if(retired||event.source!==frame.contentWindow||event.origin!=='null')return;
    const m=event.data;
    if(!m||m.tag!==tag||m.nonce!==nonce||typeof m.id!=='string'||typeof m.action!=='string')return;
    if(!['snapshot','mutate','ready','renderer-error'].includes(m.action))return;
    let encoded;
    try{encoded=JSON.stringify(m);}catch(_){return;}
    if(encoded.length>65536)return;
    relay(m);
  });
  Object.defineProperty(window,'__zyReceive',{
    value:response=>{
      if(retired||!response||response.tag!==tag||response.nonce!==nonce)return;
      frame.contentWindow.postMessage(response,'*');
    },writable:false,configurable:false
  });
  frame.srcdoc=child;
  document.body.appendChild(frame);
})();
''';

/// [baseCss] is produced by the trusted native dsh-app theme; never source data.
String richSpaceDocument({required String source, required String nonce, String baseCss = ''}) {
  if (!RegExp(r'^[a-zA-Z0-9_-]{8,100}$').hasMatch(nonce)) throw const FormatException('invalid renderer nonce');
  if (utf8.encode(source).length > 256 * 1024) throw const FormatException('rich source too large');
  // CSP may permit a parser-created initial about:blank browsing context before
  // its navigation is evaluated. Refuse active realm markup before execution;
  // free HTML/CSS/JS, SVG, canvas and in-document page navigation remain valid.
  if (RegExp(
    r'<[\s/]*(?:iframe|frame|object|embed|portal|fencedframe)(?:[\s/>]|$)',
    caseSensitive: false,
  ).hasMatch(source)) {
    throw const FormatException('nested browsing contexts are not allowed in a rich Space');
  }
  final prelude = _childPrelude.replaceFirst('__NONCE__', richSpaceJs(nonce));
  final child =
      '<!doctype html><html><head><meta charset="utf-8">'
      '<meta http-equiv="Content-Security-Policy" content="$richSpaceChildCsp">'
      '<meta http-equiv="x-dns-prefetch-control" content="off">'
      '<meta name="referrer" content="no-referrer">'
      '<meta name="viewport" content="width=device-width,initial-scale=1">'
      '<style>$baseCss</style><script>$prelude</script></head><body>$source</body></html>';
  final outer = _outerScript
      .replaceFirst('__NONCE__', richSpaceJs(nonce))
      .replaceFirst('__CHILD__', richSpaceJs(base64Encode(utf8.encode(child))));
  // Frame is initially detached: avoids an extra about:blank document load.
  return '<!doctype html><html><head><meta charset="utf-8">'
      '<meta http-equiv="Content-Security-Policy" content="$richSpaceOuterCsp">'
      '<meta name="referrer" content="no-referrer">'
      '<meta name="viewport" content="width=device-width,initial-scale=1">'
      '<style>html,body{width:100%;height:100%;margin:0;overflow:hidden}'
      'iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style></head>'
      '<body><script>const frame=document.createElement("iframe");'
      'frame.id="space-frame";frame.setAttribute("sandbox","allow-scripts");'
      'frame.setAttribute("referrerpolicy","no-referrer");'
      'frame.setAttribute("allow","camera \'none\'; microphone \'none\'; geolocation \'none\'; clipboard-read \'none\'; clipboard-write \'none\'; payment \'none\'");'
      // Use a detached iframe unlike a raw document-in-document insertion.
      'const lookup=document.getElementById.bind(document);'
      'document.getElementById=id=>id==="space-frame"?frame:lookup(id);'
      '$outer</script></body></html>';
}

const richSpaceBridgeTag = '__zy_private_space_v1__';
String richSpaceResponseScript(String nonce, {String? id, bool ok = true, Object? snapshot, String? error}) =>
    'window.__zyReceive(${richSpaceJs({'tag': richSpaceBridgeTag, 'nonce': nonce, 'kind': 'response', if (id != null) 'id': id, 'ok': ok, if (snapshot != null) 'snapshot': snapshot, if (error != null) 'error': error})});';
