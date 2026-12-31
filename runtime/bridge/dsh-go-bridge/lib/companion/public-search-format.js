// Search results are only untrusted citations, not permission to fetch a destination.
import {isIP} from 'node:net';

export function normalizeSearchQuery(query) {
  // Removing all spaces from mixed CJK queries destroys site: filters and
  // quoted phrases. The caller validates owner scope and bounds the query.
  return String(query).replace(/\s+/g,' ').trim();
}
export function searchText(value,max=1500) {
  return String(value??'').replace(/<[^>]+>/g,' ').replace(/&(amp|quot|apos|lt|gt|#39|nbsp);/g,(_,k)=>({
    amp:'&',quot:'"',apos:"'",lt:'<',gt:'>','#39':"'",nbsp:' '
  })[k]).replace(/\s+/g,' ').trim().slice(0,max);
}
function rssField(item,tag) {
  const raw=item.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>','i'))?.[1]??'';
  return raw.replace(/&(amp|quot|apos|lt|gt|#39);/g,(_,k)=>({
    amp:'&',quot:'"',apos:"'",lt:'<',gt:'>','#39':"'"
  })[k]).trim();
}
function publicCitationUrl(value) {
  let url;
  try {url=new URL(String(value??''));} catch {return null;}
  const host=url.hostname.toLowerCase().replace(/\.$/,'').replace(/^\[|\]$/g,'');
  if (!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port||url.href.length>400||
      !host.includes('.')||isIP(host)||/\.(?:localhost|local|internal|lan|home|localdomain)$/i.test(host)) return null;
  // Do not surface signed/private URL parameters returned by a remote service.
  if ([...url.searchParams.keys()].some(k=>/^(?:access[_-]?token|token|api[_-]?key|password|secret|authorization|session[_-]?id|signature|x-amz-.*|x-goog-.*)$/i.test(k))) return null;
  return url;
}
function identity(url) {
  const key=new URL(url);
  key.hash='';
  for (const name of [...key.searchParams.keys()])
    if (/^(utm_.*|gclid|fbclid|msclkid)$/i.test(name)) key.searchParams.delete(name);
  key.searchParams.sort();
  return key.href;
}
export function uniqueSearchSources(items,provider) {
  const out=[],seen=new Set(),excerpts=new Set();
  for (const item of items) {
    const url=publicCitationUrl(item?.url);
    const title=searchText(item?.title,200);
    if (!url||!title||title==='N/A') continue;
    const key=identity(url);
    const summary=searchText(item.summary??item.content??item.snippet);
    const excerptKey=summary.length>=100?url.hostname+'\n'+summary:null;
    if (seen.has(key)||(excerptKey&&excerpts.has(excerptKey))) continue;
    seen.add(key);
    if(excerptKey)excerpts.add(excerptKey);
    const published=item.publishedDate??item.feedDate??item.published_date;
    const parsed=typeof published==='string'&&published.length<=80?Date.parse(published):NaN;
    out.push({url:url.href,title,summary,
      engine:provider,contentKind:'search_excerpt',
      ...(Number.isFinite(parsed)?{publishedDate:new Date(parsed).toISOString()}:{}),
      ...(typeof item.feedDate==='string'?{feedDate:item.feedDate.slice(0,64)}:{})});
    if(out.length===6)break;
  }
  return out;
}
export function parseRawRss(xml) {
  const sources=[];
  for(const [item] of xml.matchAll(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi)){
    const url=publicCitationUrl(rssField(item,'link'));
    if(!url)continue;
    const feedDate=rssField(item,'pubDate');
    sources.push({url:url.href,title:rssField(item,'title'),summary:rssField(item,'description'),
      ...(feedDate?{feedDate:feedDate.slice(0,64)}:{})});
    if(sources.length===24)break;
  }
  return sources;
}
export function parseRawSearxng(data) {
  if (!Array.isArray(data?.results))return null;
  const sources=[];
  for(const item of data.results){
    const url=publicCitationUrl(item?.url);
    const title=searchText(item?.title??item?.pretty_url,200);
    if(!url||!title)continue;
    sources.push({url:url.href,title,summary:searchText(item?.content??item?.snippet),
      engines:Array.isArray(item?.engines)?item.engines.slice(0,3):undefined,
      publishedDate:typeof item?.publishedDate==='string'?item.publishedDate:undefined});
    if(sources.length===24)break;
  }
  return sources;
}
