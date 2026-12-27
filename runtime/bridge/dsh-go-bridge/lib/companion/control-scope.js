// Only owner text and public search result URLs may supply outbound arguments.
// Keep provenance, not copies of private results, in the per-turn ledger.
export const credential = /(?:bearer\s+\S+|(?:password|secret|token|api[_-]?key|密码|令牌|密钥)\s*[:=：]\s*\S+|sk-[\w-]{12}|-----BEGIN .*PRIVATE KEY)/i;
export const links = text => text.match(/https?:\/\/[^\s，。；、！？<>“”"']+/gi) ?? [];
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
    if (typeof args.url!=='string' || !args.url || credential.test(args.url) ||
        !(links(origin.text).includes(args.url)||origin.urls.has(args.url))) return denied('private_context');
  }
  if (action==='search') {
    const query=args.query?.trim();
    const owner=purpose(origin,args)??origin.hot??origin.text;
    if (!query || credential.test(query) || !(owner.includes(query)||owner.replace(/的/g,'').includes(query)) ||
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
