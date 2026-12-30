// Shared public web search for Chat zy_search, Work zy_search and zy-life feed generator.
// Provider priority: local SearXNG JSON API (when ZY_SEARXNG_URL is configured and reachable)
//   → public Bing RSS (cn.bing.com; avoids the 302 redirect of www.bing.com).
// No account, model configuration, cookies or arbitrary destination. Rate limiting lives in
// the host budget; SearXNG is only expected on loopback / private network, never exposed.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Windows NT 10.0; x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
function field(item, tag) {
  const raw = item.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>','i'))?.[1]??'';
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
  return compact.slice(0, 64);
}

function stripTags(text) {
  return String(text ?? '').replace(/<[^>]+>/g, ' ').replace(/&(amp|quot|apos|lt|gt|#39);/g, (_, k) => ({
    amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', '#39': "'",
  })[k]).replace(/\s+/g, ' ').trim();
}

function looksPrivateHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || host.endsWith('.localhost') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

export function searxngBaseUrl() {
  const raw = String(process.env.ZY_SEARXNG_URL ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch { return null; }
}

/**
 * Query the local/isolated SearXNG instance's JSON API.
 * Returns null when unavailable (caller falls back to Bing RSS).
 */
export async function searxngSearch(query, signal, request = fetch, { baseUrl = searxngBaseUrl(), timeoutMs = 9000 } = {}) {
  if (!baseUrl) return null;
  const url = new URL('/search', baseUrl);
  url.searchParams.set('q', String(query).replace(/\s+/g, ' ').trim().slice(0, 120));
  url.searchParams.set('format', 'json');
  url.searchParams.set('language', 'zh-CN');
  const timeout = AbortSignal.timeout(Math.max(1_000, timeoutMs));
  const callSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await request(url, {
      signal: callSignal, redirect: 'error', credentials: 'omit',
      headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'zh-CN,zh;q=0.9' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    const sources = [];
    for (const item of Array.isArray(data?.results) ? data.results : []) {
      let link;
      try { link = new URL(String(item?.url ?? '')); } catch { continue; }
      if ((link.protocol !== 'http:' && link.protocol !== 'https:') || link.username || link.password) continue;
      if (looksPrivateHost(link.hostname)) continue;
      if (link.href.length > 400) continue;
      const title = stripTags(item?.title ?? item?.pretty_url ?? '');
      if (!title) continue;
      sources.push({
        url: link.href,
        title,
        summary: stripTags(item?.content ?? item?.snippet ?? ''),
        engines: Array.isArray(item?.engines) ? item.engines.slice(0, 3) : undefined,
        publishedDate: typeof item?.publishedDate === 'string' ? item.publishedDate : undefined,
      });
      if (sources.length >= 6) break;
    }
    return {
      sources,
      provider: 'searxng',
      enginesUsed: [...new Set(sources.flatMap((s) => s.engines ?? []))].slice(0, 6),
      unresponsive: Array.isArray(data?.unresponsive_engines) ? data.unresponsive_engines.slice(0, 6) : [],
    };
  } catch {
    return null;
  }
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
    if (!link || (link.protocol!=='https:' && link.protocol!=='http:') || link.username || link.password || link.href.length>400) continue;
    if (looksPrivateHost(link.hostname)) continue;
    const pubDate=field(item,'pubDate');
    sources.push({url:link.href,title:field(item,'title'),summary:field(item,'description'),
      ...(pubDate ? {feedDate:pubDate.slice(0,64)} : {})});
    if (sources.length===6) break;
  }
  return {sources, provider: 'bing-rss'};
}

export async function publicSearch(query,signal,request=fetch,{retryDelayMs=1500, provider, searxngUrl, searxngTimeoutMs, admit}={}) {
  async function authorize(id) {
    signal?.throwIfAborted();
    if (admit && await admit(id)!==true)
      throw Object.assign(Error('host search budget denied'),{code:'SEARCH_DENIED',provider:id});
  }
  const bing=async()=>{
    await authorize('bing-rss');
    return fetchOnce(query,signal,request);
  };
  // Shared provider chain: SearXNG → Bing RSS. `provider: 'bing-rss'` forces the legacy path.
  const wantSearx = provider !== 'bing-rss' && (provider === 'searxng' || searxngBaseUrl() || searxngUrl);
  if (wantSearx) {
    const baseUrl = searxngUrl ?? searxngBaseUrl();
    if (baseUrl) await authorize('searxng');
    const sx = await searxngSearch(query, signal, request, { baseUrl: baseUrl ?? undefined, timeoutMs: searxngTimeoutMs });
    if (sx && sx.sources.length > 0) return sx;
  }
  let result;
  try {
    result = await bing();
  } catch (first) {
    if (first?.code==='SEARCH_DENIED' || String(first?.message).includes('too large')) throw first;
    if (signal?.aborted) throw first;
    await sleep(retryDelayMs, signal);
    return await bing();
  }
  // Bing RSS transient throttling returns a valid RSS document with zero items.
  if (result.sources.length === 0) {
    await sleep(retryDelayMs, signal);
    try { return await bing(); }
    catch (retry) {
      // A valid first RSS response contained no source. A failed optional
      // retry must not erase that observation or turn it into a connection
      // failure. Cancellation and actual budget rejection remain distinct.
      if(signal?.aborted||retry?.code==='SEARCH_DENIED'||retry?.message==='retry not authorized')throw retry;
      return {...result,retryOutcome:{kind:retry?.name==='TimeoutError'||retry?.name==='AbortError'?'timeout':'unavailable',firstResponse:'valid-empty'}};
    }
  }
  return result;
}
