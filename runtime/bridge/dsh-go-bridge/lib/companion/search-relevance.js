// Preserve technical terms; use overlapping pairs for Chinese without requiring
// a language model or sending the rest of the conversation to a search service.
function terms(text) {
  const tokens=text.toLowerCase().match(/[a-z0-9]+|\p{Script=Han}+/gu)??[];
  return [...new Set(tokens.flatMap(t=>/^[a-z0-9]/.test(t)||t.length<3 ? [t] :
    Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2))))];
}

export function relevant(query,sources) {
  const words=terms(query.replace(/官方文档|官方网站|官网|安装指南|使用方法/g,' ').trim()||query);
  const scored=[];
  const seen=new Set();
  for (const source of sources) {
    const url=URL.parse(source.url);
    if (url?.protocol!=='https:' || url.username || url.password || url.href.length>400) continue;
    url.hash='';
    if (seen.has(url.href)) continue;
    const title=String(source.title??'').toLowerCase();
    const text=title+' '+url.href.toLowerCase()+' '+String(source.summary??'').toLowerCase();
    const hits=words.filter(w=>text.includes(w));
    const coverage=hits.length/Math.max(1,words.length);
    if (coverage<0.45) continue;
    seen.add(url.href);
    // A matching documentation domain is a ranking signal, never proof of ownership.
    const docMatch=/官方|官网|指南|文档/.test(query) && /^(docs?|developer|help)\./.test(url.hostname)
      && words.some(w=>w.length>2 && url.hostname.split('.').includes(w));
    const score=coverage+(docMatch?0.65:0)+0.4*hits.filter(w=>title.includes(w)).length/words.length+
      (title.includes(query.toLowerCase().trim())?0.4:0);
    scored.push({source,score,coverage});
  }
  scored.sort((a,b)=>b.score-a.score);
  return {sources:scored.slice(0,4).map(s=>s.source),weak:!scored.some(s=>s.coverage>=0.7)};
}

export function alternate(query) {
  const parts=query.trim().split(/\s+/);
  if (parts.length>1) return [...parts.slice(1),parts[0]].join(' ');
  const split=query.match(/^(.{2,}?)([a-zA-Z]{3,}|[\p{Script=Han}]{3,4})$/u);
  if (split) return split[2]+' '+split[1];
  return query;
}

// Only the isolated host configuration can select this local JSON endpoint.
export async function metaSearch(query,signal) {
  const base=URL.parse(process.env.ZY_SEARXNG_URL??'');
  if (!base || base.protocol!=='http:' || base.hostname!=='127.0.0.1' || base.username || base.password)
    throw Error('local search unavailable');
  const url=new URL('/search',base);
  url.search=new URLSearchParams({q:query,language:'zh-CN',format:'json',engines:'bing,yandex',safesearch:'1'});
  const res=await fetch(url,{signal,credentials:'omit',redirect:'error'});
  if (!res.ok) throw Error('local search unavailable');
  const data=await res.json();
  if (!Array.isArray(data.results)) throw Error('invalid local search response');
  return data.results.slice(0,30).map(s=>({
    url:s.url,title:String(s.title??'').slice(0,160),summary:String(s.content??'').slice(0,500),
    engine:s.engine,
  }));
}

// For long pages keep the heading and matching paragraphs inside the same
// character limit. The query is used locally only, never added to the URL.
export function focusedText(body,query,limit) {
  if (!query || body.length<=limit || limit<3000) return body.slice(0,limit);
  const tokens=[...terms(query),...query.toLowerCase().match(/[a-z]+[._][a-z_]+/g)??[]];
  const chunks=[];
  for (let start=1000;start<body.length;start+=900) {
    const text=body.slice(start,start+900).toLowerCase();
    const score=tokens.reduce((n,w)=>n+(text.includes(w)?w.length:0),0);
    chunks.push({start,score});
  }
  const selected=chunks.sort((a,b)=>b.score-a.score).slice(0,Math.floor((limit-1000)/910));
  let out=body.slice(0,1000),end=1000;
  for (const {start} of selected.sort((a,b)=>a.start-b.start)) {
    if (start!==end) out+='\n[…]\n';
    out+=body.slice(start,start+900);
    end=start+900;
  }
  return out;
}
