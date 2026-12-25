// No account, model configuration, cookies or arbitrary destination.
function field(item,tag) {
  const raw=item.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>','i'))?.[1]??'';
  return raw.replace(/&(amp|quot|apos|lt|gt|#39);/g,(_,k)=>({
    amp:'&',quot:'"',apos:"'",lt:'<',gt:'>','#39':"'"
  })[k]).trim();
}

export async function publicSearch(query,signal,request=fetch) {
  const url=new URL('https://www.bing.com/search');
  url.searchParams.set('format','rss');
  url.searchParams.set('q',query);
  // Bing geolocates this host to Japan and returns unrelated Japanese pages
  // for Chinese queries; pin the app's Chinese market.
  url.searchParams.set('mkt','zh-CN');
  url.searchParams.set('setlang','zh-hans');
  const response=await request(url,{signal,redirect:'error',credentials:'omit'});
  if (!response.ok) throw Error('search unavailable');
  let xml='',size=0;
  const decoder=new TextDecoder();
  for await (const chunk of response.body) {
    if ((size+=chunk.byteLength)>512*1024) throw Error('search response too large');
    xml+=decoder.decode(chunk,{stream:true});
  }
  xml+=decoder.decode();
  if (!/<rss\b/i.test(xml)) throw Error('invalid search response');
  const sources=[];
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/gi)) {
    const link=URL.parse(field(item,'link'));
    if (!link || link.protocol!=='https:' || link.username || link.password || link.href.length>400) continue;
    sources.push({url:link.href,title:field(item,'title'),summary:field(item,'description')});
    if (sources.length===4) break;
  }
  return {sources};
}
