// Public context is chosen by the model, under the current authentic owner
// scope. A query is not required to be an exact substring of the prompt, but
// public permission is not permission to export private data. Keep only
// bounded ephemeral fingerprints of local/private tool output, never new
// persistent memory, secrets in logs, or external model/classifier calls.
import {createHash} from 'node:crypto';
const MAX=6000;
const normal=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const hash=v=>createHash('sha256').update(v).digest('hex').slice(0,16);
const PRIVATE_REF=/(?:我的|我家|我住|我们家|主人(?:的)?|私人|私有|私密|秘密|个人资料|本机文件|记忆库)(?:[^，。！？\n]{0,24})(?:地址|笔记|记忆|文件|账号|资料|密码|证件|信息|电话|设备|偏好)|(?:私人|私密|隐私|保密|不可公开|内部资料)|\b(?:private|personal|confidential|secret)\b/i;
const SENSITIVE=/(?:(?:\b(?:otp|verification code|one-time (?:code|password))\b|验证码|动态口令|口令码)[\s:=：#-]{0,8}\d(?:[ -]?\d){3,7}(?!\d)|bearer\s+\S+|(?:password|secret|token|api[_-]?key|密码|令牌|密钥)\s*[:=：]\s*\S+|sk-[\w-]{12}|-----BEGIN .*PRIVATE KEY|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)\d{7,}(?!\d)|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[A-Za-z]:[\\/]|\/(?:home|root|Users|etc)\/)|[a-z0-9_-]{32,})/i;
export const containsPrivateReference=v=>PRIVATE_REF.test(String(v??''));
export const safePublicValue=v=>typeof v==='string'&&v.trim().length>0&&!SENSITIVE.test(v)&&!/[\u0000-\u001f]/.test(v);
function pieces(input){
  const text=String(input??'').normalize('NFKC').toLowerCase().slice(0,48_000),tokens=new Set();
  for(const w of text.match(/[a-z0-9][a-z0-9_.-]{2,}/g)??[])tokens.add(w);
  for(const run of text.match(/[\p{Script=Han}]{4,}/gu)??[]){
    for(let i=0;i+4<=run.length&&tokens.size<MAX;i++)tokens.add(run.slice(i,i+4));
  }
  return tokens;
}
export function retainPrivateEvidence(origin,value){
  if(!origin||!value)return;
  const keys=origin.privateWebEvidence??=new Set();
  // Only the bounded payload already observed by the owning native agent is
  // fingerprinted. Preserve no raw result or arbitrary external instructions.
  for(const token of pieces(typeof value==='string'?value:JSON.stringify(value))){
    if(keys.size>=MAX)break;
    keys.add(hash(token));
  }
  origin.privateWebRead=true;
}
export function usesPrivateEvidence(origin,value,scope=''){
  const keys=origin?.privateWebEvidence;
  if(!keys?.size)return false;
  const ownerProvided=pieces(scope);
  for(const token of pieces(value))if(keys.has(hash(token))&&!ownerProvided.has(token))return true;
  return false;
}
export function hasPublicTopicAnchor(query,owner,{allowPublicModifiers=false}={}){
  const q=normal(query),src=normal(owner);
  if(!q||!src)return false;
  if(src.includes(q))return true;
  // Generic overlap, not a catalogue of topics. Date-like numerals plus a
  // distinct topic anchor may survive rephrasing; another-language rewrite
  // can use an exact owner purpose instead. This is a convenience only.
  const years=String(query).match(/\b\d{4}\b/g)??String(query).match(/\d{4}/g)??[];
  const han=String(query).match(/[\p{Script=Han}]{2,}/gu)??[];
  const hanPairs=new Set();
  for(const run of han)for(let i=0;i+2<=run.length;i++)hanPairs.add(run.slice(i,i+2));
  const sharedHan=[...hanPairs].filter(x=>src.includes(x));
  if(years.some(y=>src.includes(y))&&sharedHan.length>=2)return true;
  // Natural queries often retain a multiword topic but replace generic
  // modifiers (e.g. time/cost) with shorter search phrases. Require multiple
  // distinct actual-owner clusters and substantial coverage; a bare year,
  // isolated short word, or model-supplied purpose is not an anchor.
  const clusters=[...new Set(String(query).normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]{2,}|[a-z0-9]{3,}/gu)??[])];
  const anchored=clusters.filter(x=>src.includes(x));
  const total=clusters.reduce((n,x)=>n+x.length,0),matched=anchored.reduce((n,x)=>n+x.length,0);
  const solidTopic=anchored.length>=2&&matched>=6&&anchored.some(x=>x.length>=4);
  if(solidTopic&&matched/Math.max(1,total)>=0.65)return true;
  // For an independently established, entirely public owner question, the
  // model can rewrite the *modifiers* around the stable multi-cluster topic.
  // Do not impose the stricter whole-phrase threshold on ordinary synonyms.
  // The anchor itself must still dominate the bounded query. Never use this
  // relaxation on mixed/private context, a model citation, or a single word.
  if(allowPublicModifiers&&solidTopic&&matched>=total-matched)return true;
  const words=new Set((String(query).toLowerCase().match(/[a-z0-9]{2,}/g)??[]).concat([...hanPairs]));
  const shared=[...words].filter(w=>src.includes(w)).length;
  return words.size>=3&&shared>=3&&shared/words.size>=0.8;
}
export function canonicalPublicDestination(value){
  if(typeof value!=='string'||!value.trim()||/[\u0000-\u001f]/.test(value)||!URL.canParse(value))return false;
  const u=new URL(value);
  // Assess the host and path, not the protocol delimiter ("s:/" is
  // not a Windows drive). Decode path once; unknown encoding is denied.
  let pathname;try{pathname=decodeURIComponent(u.pathname);}catch{return false;}
  if(!safePublicValue(u.hostname)||!safePublicValue(pathname))return false;
  // Owner-provided URLs and actual search evidence are still handled
  // separately. Model-inferred public addresses must be canonical and
  // never carry query/form secrets or local/private path identifiers.
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port||u.search||u.hash||value.includes('?')||value.includes('#'))return false;
  if(!u.hostname.includes('.')||/\.(?:local|internal|localhost)$/i.test(u.hostname)||/^(?:localhost|\[|\d+(?:\.\d+){3}$)/i.test(u.hostname))return false;
  return true;
}

// Model-selected public reads may need ordinary presentation query
// parameters (for example a weather page's ?format=3). Keep the strict
// canonical rule for browser/search-source discovery, and allow a query only
// for an already authenticated owner public-read scope. Session/credential
// style keys and private evidence remain outside the public boundary.
const SENSITIVE_QUERY_KEY=/(?:^|[_-])(?:session(?:id)?|sid|token|auth(?:orization)?|access[_-]?token|refresh[_-]?token|api[_-]?key|key|secret|password|passwd|pwd|signature|sig|code|otp|cookie|jwt|bearer|credential)(?:$|[_-])/iu;
export function canonicalPublicReadDestination(value){
  if(canonicalPublicDestination(value))return true;
  if(typeof value!=='string'||!value.trim()||/[\u0000-\u001f]/.test(value)||!URL.canParse(value))return false;
  let u;try{u=new URL(value);}catch{return false;}
  if(!u.search||u.username||u.password||u.port||u.hash||value.includes('#'))return false;
  if(!canonicalPublicDestination(u.origin+u.pathname))return false;
  let decoded;try{decoded=decodeURIComponent(u.search.slice(1));}catch{return false;}
  if(!safePublicValue(decoded)||containsPrivateReference(decoded))return false;
  for(const [key,val] of u.searchParams){
    if(!safePublicValue(key)||!safePublicValue(val)||SENSITIVE_QUERY_KEY.test(key)||
       containsPrivateReference(key+' '+val))return false;
  }
  return true;
}
