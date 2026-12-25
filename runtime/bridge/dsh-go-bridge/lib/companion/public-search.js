// No account, model configuration, cookies or arbitrary destination.
// Public Bing RSS. The host owns the budget. Ordinary Chat can use the
// existing retry slot for a second fixed Bing endpoint without following redirects.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
function field(item,tag) {
  const raw=item.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>','i'))?.[1]??'';
  return raw.replace(/&(amp|quot|apos|lt|gt|#39);/g,(_,k)=>({
    amp:'&',quot:'"',apos:"'",lt:'<',gt:'>','#39':"'"
  })[k]).trim();
}
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); }, { once: true });
});

function normalizeQuery(query) {
  const collapsed = String(query).replace(/\s+/g, ' ').trim();
  // Bing RSS degrades space-separated Chinese keywords into single-character matches;
  // compact CJK queries retrieve far better. General query hygiene, no site specifics.
  const compact = /[\u3400-\u9fff]/.test(collapsed) ? collapsed.replace(/\s+/g, '') : collapsed;
  return compact.slice(0, 32);
}

async function fetchOnce(query, signal, request) {
  const url=new URL('https://cn.bing.com/search');
  url.searchParams.set('format','rss');
  url.searchParams.set('q',normalizeQuery(query));
  // Bing geolocates this host to Japan and returns unrelated Japanese pages
  // for Chinese queries; pin the app's Chinese market.
  url.searchParams.set('mkt','zh-CN');
  url.searchParams.set('setlang','zh-hans');
  url.searchParams.set('count','10');
  const response=await request(url,{signal,redirect:'error',credentials:'omit',
    headers:{'User-Agent':UA,'Accept-Language':'zh-CN,zh;q=0.9'}});
  if (!response.ok) throw Error('search unavailable');
  let xml='',size=0;
  const decoder=new TextDecoder();
  for await (const chunk of response.body) {
    if ((size+=chunk.byteLength)>512*1024) throw Error('search response too large');
    xml+=decoder.decode(chunk,{stream:true});
  }
  xml+=decoder.decode();
  if (!/<rss\b/i.test(xml)) throw Error('invalid search response');
  return parseFeed(xml);
}

export function parseFeed(xml) {
  const sources=[];
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/gi)) {
    const link=URL.parse(field(item,'link'));
    if (!link || link.protocol!=='https:' || link.username || link.password || link.href.length>400) continue;
    const pubDate=field(item,'pubDate');
    sources.push({url:link.href,title:field(item,'title'),summary:field(item,'description'),
      ...(pubDate ? {feedDate:pubDate.slice(0,64)} : {})});
    if (sources.length===6) break;
  }
  return {sources};
}

export async function publicSearch(query,signal,request=fetch,{retryDelayMs=1500}={}) {
  let result;
  try {
    result = await fetchOnce(query,signal,request);
  } catch (first) {
    if (String(first?.message).includes('too large')) throw first;
    if (signal?.aborted) throw first;
    await sleep(retryDelayMs, signal);
    return await fetchOnce(query,signal,request);
  }
  // Bing RSS transient throttling returns a valid RSS document with zero items.
  if (result.sources.length === 0) {
    await sleep(retryDelayMs, signal);
    return await fetchOnce(query,signal,request);
  }
  return result;
}
