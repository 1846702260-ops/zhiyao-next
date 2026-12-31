// An entry can contain ordinary page navigation, not credentials, secret-bearing
// opaque values, off-site return URLs or analytics. Never log refused values.
const tracker=/^(utm_.{1,32}|fbclid|gclid|msclkid|mc_[ce]id)$/i;
const sensitive=/(?:pass(?:word|wd)?|secret|token|auth|bearer|api[_-]?key|signature|^sig$|^code$|session|cookie|credential|^jwt$|email|phone|redirect|callback|return[_-]?url|^next$)/i;
const opaque=/(?:[\w.+-]+@[\w-]+\.[\w.-]+|(?:https?:|\/\/|[\x00-\x1f\x7f\\])|[a-z\d_~+\/=-]{36,})/i;
export function safeNavigation(url){
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.href.length>2048)return null;
  const out=new URL(url);
  if([...out.searchParams].length>16)return null;
  for(const [k,v] of [...out.searchParams]){
    if(tracker.test(k)){out.searchParams.delete(k);continue;}
    if(!/^[\p{L}\d_.-]{1,48}$/u.test(k)||sensitive.test(k)||v.length>180||opaque.test(v)||
       /(?:token|secret|password|bearer|private.?key)\s*[:= ]/i.test(v))return null;
  }
  // Fragments are never sent upstream. Permit plain document anchors, not
  // credentials or SPA fragments that encode arbitrary URL/query state.
  let hash;try{hash=decodeURIComponent(out.hash.slice(1));}catch{return null;}
  if(hash&&(!/^[\p{L}\d_.:~-]{1,96}$/u.test(hash)||opaque.test(hash)))return null;
  return out.href;
}

// An owner may navigate more pages than are eligible for an inline background
// screenshot. Free-text search/form values remain fullscreen-only.
export function previewNavigation(url){
  return !!safeNavigation(url)&&[...url.searchParams].every(([k,v])=>
    /^(page|lang|locale|sort|order|tab|view)$/i.test(k)&&/^[a-z0-9_-]{1,24}$/i.test(v));
}

// Public-reading sessions can follow a normal link without giving page scripts
// a click gesture. Non-navigation controls with unclear effects go to the owner.
export function publicLinkDestination(href,base){
  if(typeof href!=='string'||!href.trim())return null;
  let u;try{u=new URL(href,base);}catch{return null;}
  if(u.protocol!=='https:')return null;
  let path;try{path=decodeURIComponent(u.pathname);}catch{return null;}
  if(/(?:^|[\/_-])(?:checkout|purchase|place[-_]?order|refund|pay(?:ment)?|delete|remove|unsubscribe|logout|send|publish|authorize|confirm[-_]?order)(?:[\/_-]|$)/iu.test(path))return null;
  return safeNavigation(u);
}

// Common in-page reading controls stay operable. Opaque transaction buttons
// are not part of an anonymous read grant; credentials and writes are never sent.
export function publicReaderControl(role,expanded,hasPopup,label){
  return ['tab','option','combobox'].includes(role)||['true','false'].includes(expanded)||
    ['true','menu','listbox'].includes(hasPopup)||
    /(?:\b(?:search|next page|previous page|show more|read more|expand|collapse|menu|zoom in|zoom out)\b|搜索|下一页|上一页|展开|收起|更多结果|目录|放大|缩小)/iu.test(label??'');
}
