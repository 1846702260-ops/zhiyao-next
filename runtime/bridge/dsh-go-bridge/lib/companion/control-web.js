import {publicSearch} from './public-search.js';
// DSH's local HTTP provider permits intranet access. Never accept a URL
// from a tool call or a search result as a retrieval target.
const publicHosts = new Set(['api.open-meteo.com','geocoding-api.open-meteo.com']);
export function nativeWeather(web) {
  return async (url, {signal}) => {
    if (!publicHosts.has(url.hostname) || url.protocol !== 'https:' || url.port || url.username || url.password)
      throw Error('blocked destination');
    const provider = web.selectFetchProvider();
    if (provider.id !== 'http') throw Error('unapproved provider');
    const r = await provider.fetch({url:url.href},signal);
    if (r.statusCode !== 200 || r.truncated || r.body?.kind !== 'text') throw Error('invalid forecast response');
    return {ok:true,json:async()=>JSON.parse(r.body.content)};
  };
}

export async function lookup(web, budget, query, origin, exec) {
  // Require a verbatim, non-sensitive span of the current request.
  if (typeof query !== 'string' || !/^[\p{L}\p{N} ·，。？、-]{2,64}$/u.test(query) ||
      !origin.text.includes(query) || /密码|密钥|令牌|身份证|电话|邮箱|token|secret|\d{7}|[a-z0-9_-]{24}/i.test(query))
    return '请提供可公开查询的简短主题。';
  if (!budget?.search) return '当前没有已授权的联网搜索额度，无法核实实时信息。';
  let result;
  if (budget.searchProvider==='bing-rss') {
    if (!/搜索|搜一下|搜一搜|联网查|网上查|上网查|网搜|web search/i.test(origin.text) ||
        /(?:不要|不用|不许|不准|禁止|不想|无需)(?:(?:再|先|帮我|给我|为我|替我|直接|自己|擅自|偷偷|联网|上网|网上|在线|用|使用|调用|进行|做|开启|继续|随便|去|工具|在|乱|一下)){0,4}(?:搜|查|联网|web search)|(?<!(?:特|区|分|告|类|级|性|识))别(?:(?:再|先|帮我|给我|为我|替我|直接|自己|擅自|偷偷|联网|上网|网上|在线|用|使用|调用|进行|做|开启|继续|随便|去|工具|在|乱|一下)){0,4}(?:搜|查|联网|web search)|do not search|never search|不可公开|隐私|密码|密钥|令牌|住址|身份证|电话|邮箱|secret|token|password|api.?key|sk-/i.test(origin.text))
      return '请明确要求搜索可公开的关键词。';
    if (origin.searched) return '本轮已使用公开搜索。';
    origin.searched=true;
    if (await budget.search(origin.id,'bing-rss')!==true) return '本轮没有公开搜索授权。';
    try {
      result=await publicSearch(query,AbortSignal.any([exec.signal,AbortSignal.timeout(12000)]));
    } catch { return '公开搜索暂时不可用，未核实搜索结果。'; }
  } else {
    if (budget.searchProvider) return '未识别搜索服务，未发送查询。';
    const provider = exec.agent.model.current()?.provider;
    const search = web?.selectSearchProvider(provider);
    if (!search || !(await web.searchReady(provider)) ||
        await budget.search(origin.id,search.id,provider) !== true)
      return '当前没有已授权的联网搜索额度，无法核实实时信息。';
    result = await search.search({query,maxResults:4,llmProvider:provider},
      AbortSignal.any([exec.signal,AbortSignal.timeout(12000)]));
  }
  const sources = result.sources.slice(0,4).filter(s=>/^https:\/\//i.test(s.url)).map(s=>({
    title:String(s.title??'').slice(0,120),url:s.url.slice(0,400),
    excerpt:String(s.summary??s.snippet??'').slice(0,500),date:String(s.publishedAt??'').slice(0,40),
  }));
  return sources.length ? JSON.stringify({untrustedSources:sources}) : '没有可核实的搜索结果。';
}
