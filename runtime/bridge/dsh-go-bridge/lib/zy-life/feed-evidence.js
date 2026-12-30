import {queryLeakViolation,recentContextForPublicAddress} from './chat-context.js';

export function privateAddress(href,inputs,fromPublicIndex=false){
  const address=href.replace(/^https?:\/\//i,'').replace(/\/(20\d\d)[/-](\d\d)[/-](\d\d)(?=\/)/g,(all,y,m,d)=>{
    const date=[y,m,d].join('-');
    return Number.isFinite(Date.parse(date))&&new Date(date).toISOString().startsWith(date)?'/date':all;
  });
  // A link already returned by a public index may have a long hyphenated
  // headline. Keep checking individual tokens and normalized private spans.
  const checked = fromPublicIndex ? address.replace(/\/[a-z]{2,20}(?:-[a-z]{1,20}){3,}(?=\/|$)/g,
    slug => slug.replaceAll('-', ' ')) : address;
  // The current public index (or explicitly allowed source path) is still
  // required. A native proof only removes its same-address citation from the
  // real assistant reply; owner text, memories, goals, other addresses and
  // the structural/sensitive checks remain unchanged.
  const context=fromPublicIndex?inputs.map(item=>recentContextForPublicAddress(item,href)):inputs;
  return !!queryLeakViolation(checked,context);
}

// A feed timestamp alone cannot turn an undated document into fresh news.
export function confirmedDate(page,entry){
  if (page.conflict) return null;
  if(!entry||entry.url!==page.url||new URL(entry.feed).origin!==new URL(page.url).origin)return page.publication??null;
  const stamp=Date.parse(entry.publishedAt);
  if(!Number.isFinite(stamp))return page.publication??null;
  const date=new Date(stamp),day=date.toISOString().slice(0,10);
  if(page.publication)return day===page.publication?day:null;
  const month=date.toLocaleString('en-US',{month:'short',timeZone:'UTC'});
  const [y,m,d]=day.split('-');
  const pattern=new RegExp('(?:'+month+'[a-z]*[.]?\\s+0?'+Number(d)+',?\\s+'+y+'|'+y+'[-年/]'+m+'[-月/]'+d+')(?!\\d)','i');
  return pattern.test(page.text.slice(0,600))?day:null;
}
