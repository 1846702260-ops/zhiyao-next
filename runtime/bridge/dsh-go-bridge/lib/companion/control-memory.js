// Use the installed MemOS adapter's namespace, deadlines and deletion semantics.
// No transcript scan, result cache, writable tool or caller-supplied scope.
import {verifiedPurpose} from './control-scope.js';
const sensitive = /密码|令牌|私钥|密钥|身份证|bearer\s|api[_-]?key|sk-[\w-]+|\d{11}/i;
const EXPLICIT_MEMORY = /(?:记得|记忆|回忆|回想|上次|之前|以前|说过|提过|聊过|我喜欢|我爱|我的偏好|我的习惯|了解我|知道我|我的(?:偏好|习惯|情况|资料))/;
const NEGATED_MEMORY = /(?:不要|禁止|不许|别|无需|不用|不准)(?:再|先|帮我|给我|为我|替我|直接|自己|擅自|用|使用|调用|进行|做|开启|继续|去|在|随便|翻|查|回忆|记住|检索|搜索){1,4}(?:记忆|回忆|检索|搜索|查)|(?:不要|别|禁止)(?:提及|调用|使用)?记忆/;
const GENERIC_MEMORY_TOKENS = new Set([
  '偏好', '习惯', '喜欢', '爱好', '情况', '资料', '信息', '之前', '上次', '最近', '记忆', '关于', '什么', '哪些', '相关', '个人', '设置', '设定',
]);

/** Significant topical tokens: latin words (>=2) + CJK bigrams, excluding generic memory words. */
function queryTokens(text) {
  const value = String(text ?? '').toLowerCase();
  const out = new Set();
  for (const w of value.match(/[a-z0-9]{2,}/g) ?? []) out.add(w);
  const cjk = value.replace(/[^\u3400-\u9fff]/g, '');
  for (let i = 0; i + 1 < cjk.length; i += 1) out.add(cjk.slice(i, i + 2));
  for (const stop of ['记得', '记忆', '上次', '之前', '以前', '什么', '怎么', '我们', '可以', '一下']) out.delete(stop);
  return out;
}

export async function recall(tools, origin, query, exec) {
  const deny = kind => JSON.stringify({ ok: false, kind });
  const ownerText = String(origin.text ?? '');
  const verified=verifiedPurpose(origin,'memory-search');
  // Prior ordinary conversation is a semantic hint only, not authority.
  // For an authenticated adjacent continuation use just its proven topic,
  // never unrelated ownerCorpus. Opt-out in either scope still wins.
  const corpus=verified?[ownerText,verified.text].join('\n'):
    // When the current owner expressly asks private recall, bounded actual
    // owner history may provide topical clues (e.g. earlier preference and
    // now asking what one likes). This is private MemOS lookup, not egress.
    (EXPLICIT_MEMORY.test(ownerText)&&typeof origin.ownerCorpus==='string'?origin.ownerCorpus:
      (origin.continuation===true&&typeof origin.authText==='string'&&origin.authText?origin.authText:ownerText));
  if (!origin.owner || origin.memoryUsed || origin.revokedReference ||
      /^(你好|嗨|谢谢)[！!。]*$/.test(ownerText) || NEGATED_MEMORY.test(ownerText)||NEGATED_MEMORY.test(verified?.text??'')) return deny('memory_not_requested');
  if (typeof query !== 'string' || query.trim().length < 2 || query.length > 64 ||
      sensitive.test(query + ownerText)) return deny('invalid_query');
  const q = query.trim();
  const qTokens = queryTokens(q);
  const corpusTokens = queryTokens(corpus);
  const overlap = [...qTokens].some((t) => corpusTokens.has(t) || corpus.includes(t));
  // Natural on-demand recall: the query shares real topical tokens with this owner's bounded
  // recent context, OR the owner explicitly asked to recall and the query only uses generic
  // memory descriptors ("偏好"/"资料"/...). No full-library scan; arbitrary probes are refused.
  const explicit = EXPLICIT_MEMORY.test(ownerText) || (verified&&EXPLICIT_MEMORY.test(verified.text)) || (origin.continuation === true && EXPLICIT_MEMORY.test(corpus));
  const meaningful = [...qTokens].filter((t) => !GENERIC_MEMORY_TOKENS.has(t));
  if (!overlap && !(explicit && meaningful.length === 0)) return deny('clarify_memory_subject');
  const tool = tools?.get('memos_search');
  if (!tool) return deny('memory_disabled');
  origin.memoryUsed = true;
  try {
    const result = await tool.execute({ query: q, maxResults: 3 }, exec);
    if (result.timedOut) return deny('memory_timeout');
    const hits = [];
    for (const h of result.hits) {
      const snippet = String(h.snippet ?? '').split('→ call `memos_get')[0].trim().slice(0, 300);
      if (!h.refId || sensitive.test(snippet)) continue;
      const relevant = (qTokens.size > 0 && [...qTokens].some((t) => snippet.toLowerCase().includes(t)))
        || (qTokens.size === 0 && q.length >= 2 && snippet.includes(q));
      if (!relevant) continue;
      hits.push({
        source: 'MemOS',
        refId: String(h.refId).slice(0, 80),
        snippet,
        ...(h.time !== undefined ? { time: h.time } : (h.createdAt !== undefined ? { time: h.createdAt } : {})),
        relevance: Number.isFinite(h.score) ? h.score : null,
        confidence: '检索线索，非已确认事实',
      });
      if (hits.length === 3) break;
    }
    return JSON.stringify({ ok: true, kind: hits.length ? 'memory_hits' : 'memory_no_match', hits });
  } catch { return deny('memory_unavailable'); }
}
