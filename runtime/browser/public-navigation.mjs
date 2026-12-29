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
