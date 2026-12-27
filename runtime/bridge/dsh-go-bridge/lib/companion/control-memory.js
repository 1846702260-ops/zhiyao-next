// Use the installed MemOS adapter's namespace, deadlines and deletion semantics.
// No transcript scan, result cache, writable tool or caller-supplied scope.
const sensitive = /密码|令牌|私钥|密钥|身份证|bearer\s|api[_-]?key|sk-[\w-]+|\d{11}/i;
export async function recall(tools, origin, query, exec) {
  const deny = kind => JSON.stringify({ok:false,kind});
  if (!origin.owner || origin.memoryUsed ||
      /^(你好|嗨|谢谢)[！!。]*$|(?:不要|禁止|不许|别|无需|不用)(?:查|回忆|记住|检索)/.test(origin.text)) return deny('memory_not_requested');
  if (typeof query !== 'string' || query.trim().length < 2 || query.length > 64 ||
      sensitive.test(query+origin.text)) return deny('invalid_query');
  const terms = query.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu)
    ?.flatMap(t=>/^[a-z0-9]/.test(t)?[t]:Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2)))
    .filter(t=>origin.text.toLowerCase().includes(t) && !/记忆|记得|上次|之前|以前/.test(t));
  if (!query.trim().toLowerCase().split(/\s+/u).every(word=>origin.text.toLowerCase().includes(word)) || !terms?.length) return deny('clarify_memory_subject');
  const tool=tools?.get('memos_search');
  if (!tool) return deny('memory_disabled');
  origin.memoryUsed=true;
  try {
    const result=await tool.execute({query:query.trim(),maxResults:3},exec);
    if (result.timedOut) return deny('memory_timeout');
    const hits=[];
    for (const h of result.hits) {
      const snippet=String(h.snippet??'').split('→ call `memos_get')[0].trim().slice(0,300);
      if (!h.refId || sensitive.test(snippet) || !terms.some(t=>snippet.toLowerCase().includes(t))) continue;
      hits.push({source:'MemOS',refId:String(h.refId).slice(0,80),snippet,
        relevance:Number.isFinite(h.score)?h.score:null,confidence:'检索线索，非已确认事实'});
      if (hits.length===3) break;
    }
    return JSON.stringify({ok:true,kind:hits.length?'memory_hits':'memory_no_match',hits});
  } catch { return deny('memory_unavailable'); }
}
