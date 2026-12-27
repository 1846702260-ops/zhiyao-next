// Only owner text and public search result URLs may supply outbound arguments.
// Keep provenance, not copies of private results, in the per-turn ledger.
export const credential = /(?:bearer\s+\S+|(?:password|secret|token|api[_-]?key|密码|令牌|密钥)\s*[:=：]\s*\S+|sk-[\w-]{12}|-----BEGIN .*PRIVATE KEY)/i;
/**
 * Extract real http(s) URLs from owner text. Only ASCII URL characters are consumed, so
 * Chinese text immediately following a URL ("https://example.org打开这个") is never folded
 * into the hostname; trailing sentence punctuation is trimmed. Percent-encoded paths work;
 * raw CJK path characters are intentionally not guessed (never construct a wrong domain).
 */
export function links(text) {
  const out = [];
  const re = /https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/gi;
  for (const m of String(text ?? '').matchAll(re)) {
    const raw = m[0].replace(/[.,;:!?'")\]}]+$/u, '');
    if (raw.length < 8) continue;
    out.push(raw);
  }
  return out;
}

/** Short continuation turns that refer to the immediately preceding owner context. */
const CONTINUATION = /(?:打开|点开|点一下|点击|进入|访问|继续|接着|就这个|就是这个|这个页面|这个网页|这个链接|那个|它|上面|刚才|前面|下一页|再点|看看这个|打开这个|去这|按照上面|照上面|就用这个|好的[，,]?\s*(?:就)?这个|开始吧|执行吧)/u;
export function isOwnerContinuation(text) {
  const value = String(text ?? '').trim();
  if (!value || value.length > 40) return false;
  return CONTINUATION.test(value);
}

/** URLs present in the bounded recent owner messages (never model/web/assistant text). */
export function priorOwnerUrls(turns = [], { windowMs = 30 * 60e3, nowMs = Date.now(), maxTurns = 4, maxUrls = 6 } = {}) {
  const out = [];
  const list = (Array.isArray(turns) ? turns : []).slice(-maxTurns);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const t = list[i];
    if (!t || typeof t.text !== 'string') continue;
    if (typeof t.at === 'number' && Number.isFinite(t.at) && nowMs - t.at > windowMs) continue;
    for (const url of links(t.text)) {
      if (!out.includes(url)) out.push(url);
    }
    if (out.length >= maxUrls) break;
  }
  return out.slice(0, maxUrls);
}

const denied = kind=>JSON.stringify({ok:false,kind,message:'仅拒绝本次操作，请保留其他步骤。公开参数须来自主人指定的公开主题或来源，不可外发本机或记忆内容。'});
export function purpose(origin,args) {
  const quote=typeof args.purpose==='string' && args.purpose.trim();
  return quote && origin.text.includes(quote) ? quote : undefined;
}
export function authorize(origin,args) {
  const {action}=args;
  // An explanation is never authority. Exact owner URLs and owner-bound
  // memory terms have their own checks even if the model paraphrases purpose.
  if (!['read','memory-search'].includes(action) && args.purpose!==undefined && !purpose(origin,args)) return denied('invalid_purpose');
  if (['read','weather','search'].includes(action)) origin.publicAttempt=true;
  const restricted=origin.ledger.some(x=>x.visibility==='private-memory'||x.visibility==='local-read');
  if (action==='read') {
    // Owner URLs: this turn's explicit URLs, or URLs from recent owner messages when this
    // turn is a short continuation ("打开"/"点这个") of the same conversation. Search-result
    // URLs already surfaced in this turn stay readable too.
    const ownerUrls = links(origin.text).concat(Array.isArray(origin.targetUrls) ? origin.targetUrls : []);
    if (typeof args.url!=='string' || !args.url || credential.test(args.url) ||
        !(ownerUrls.includes(args.url)||origin.urls.has(args.url))) return denied('private_context');
  }
  if (action==='search') {
    const query=args.query?.trim();
    const owner=purpose(origin,args)??origin.hot??origin.text;
    const corpus=typeof origin.ownerCorpus==='string' && origin.ownerCorpus ? origin.ownerCorpus : owner;
    const grounded = owner.includes(query)||owner.replace(/的/g,'').includes(query)||
      corpus.includes(query)||corpus.replace(/的/g,'').includes(query);
    if (!query || credential.test(query) || !grounded ||
        (restricted && !purpose(origin,args) && !origin.hot)) return denied('private_context');
  }

  if (action==='applications' || args.operation==='applications' || action==='env') {
    if (origin.publicAttempt && !purpose(origin,args)) return denied('private_context');
  }
}

export async function record(origin,args,execute) {
  const visibility=({applications:'local-read',env:'local-read','memory-search':'private-memory',
    search:'public',read:'public',weather:'public'})[args.operation==='applications'?'applications':args.action];
  if (!visibility) return execute();
  const quote=purpose(origin,args);
  const start=quote?origin.text.indexOf(quote):0;
  const item={visibility,action:args.action,ref:origin.calls,ok:false,
    ownerSpan:[start,start+(quote??origin.text).length]};
  // Register before awaiting, including parallel calls in the same model step.
  origin.ledger.push(item);
  const raw=await execute();
  let result;
  try { result=JSON.parse(raw); } catch { return raw; }
  item.ok=result?.ok!==false && !['no_results','memory_no_match'].includes(result?.kind);
  if (args.action==='search' && item.ok)
    for(const source of [...(result.untrustedSources??[]),...(result.articles??[])])
      if(typeof source.url==='string') origin.urls.add(source.url);
  return raw;
}
