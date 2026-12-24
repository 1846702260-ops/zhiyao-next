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
  const provider = exec.agent.model.current()?.provider;
  const search = web?.selectSearchProvider(provider);
  if (!search || !(await web.searchReady(provider)) ||
      await budget.search(origin.id,search.id,provider) !== true)
    return '当前没有已授权的联网搜索额度，无法核实实时信息。';
  const result = await search.search({query,maxResults:4,llmProvider:provider},
    AbortSignal.any([exec.signal,AbortSignal.timeout(12000)]));
  const sources = result.sources.slice(0,4).filter(s=>/^https:\/\//i.test(s.url)).map(s=>({
    title:String(s.title??'').slice(0,120),url:s.url.slice(0,400),
    excerpt:String(s.summary??s.snippet??'').slice(0,500),date:String(s.publishedAt??'').slice(0,40),
  }));
  return sources.length ? JSON.stringify({untrustedSources:sources}) : '没有可核实的搜索结果。';
}
