// Real generator for zy-life exploration:
//   MemOS recall (official local plugin viewer API) → public search + public page read
//   (the same guarded tools the zy-analysis worker uses) → host model call via ctx.llm.
//
// Honesty rules:
//   - The model may only pick sources from the URLs this run actually retrieved.
//   - A quote is kept only when it appears verbatim in the fetched page text; otherwise
//     it is dropped and verification is downgraded to `unverified`.
//   - Usage (provider/model/calls/tokens) is reported on every run.
import { randomUUID } from 'node:crypto';
import { publicSearch } from '../companion/public-search.js';
import { readPublic } from '../companion/control-web.js';

const SEARCH_TIMEOUT_MS = 15_000;
const READ_TIMEOUT_MS = 12_000;
const MODEL_TIMEOUT_MS = 90_000;
const MAX_SOURCES = 6;
const MAX_READS = 2;
const EXCERPT_CHARS = 1200;

const TOPIC_SEEDS = [
  { match: /开源|开源社区|AI\s*动向|模型.*发布/i, queries: ['开源大模型发布', '开源AI项目'] },
  { match: /免费.*API|免费.*额度|API.*免费/i, queries: ['大模型免费API', '免费大模型API'] },
  { match: /阳江/, queries: ['阳江新闻', '阳江天气'] },
  { match: /吃瓜|热点|新闻|资讯/, queries: ['科技热点新闻', '今日热点新闻'] },
];

export const GENERATOR_SYSTEM = [
  '你是知遥的动态编辑。只输出一个 JSON 数组，不要 Markdown 代码块或任何解释。',
  '数组元素格式：{"title","summary","whyCreated","source":{"url","title","publishedAt"},"verification","evidence":[{"ref","quote"}],"actionSuggestion":{"label","kind":"discuss"|"start"}|null,"valueScore","topic"}。',
  '规则：',
  '1. 只能使用输入 sources 中实际给出的 url，禁止编造 URL、标题、日期或正文。',
  '2. 请从 sources 中挑选与 instruction 最相关、最有价值的条目，生成 1 到 maxItems 条动态；只要 sources 非空且与 instruction 主题相关，至少输出 1 条；确实全部不相关时才输出 []。',
  '3. 每条必须有 whyCreated：简短自然语言说明为什么这条值得主人看（结合 instruction、相关 MemOS 记忆或近期偏好），不得编造主人经历，不输出内部推理链。',
  '4. verification 只能是 verified（引用了实际抓取正文 quote 的已核实事实）、unverified（仅有摘要/单来源未核对）、rumor（传闻，必须在 summary 标注未核实）。优惠/免费 API 必须写明条件与截止时间（若来源未给则写“条件/截止时间以来源为准”）。',
  '5. evidence 至少 1 项，ref 必须是输入 sources 的完整 url（不是 s1 编号）；quote 必须是该来源 excerpt 中逐字连续的短片段（不改写、不加省略号）；没有可引原文时 quote 用 null；sources 的 excerpt 为 null 时使用 quote:null 与 verification:"unverified"。',
  '6. 低价值、重复（与 existingTitles 同主题）、标题党不要输出。最多输出 maxItems 条。',
  '7. 简洁直接、可快速浏览。主人显式 instruction 优先于记忆中的兴趣；MemOS 记忆可能过期，涉及事实时按 sources 核验。',
].join('\n');

function compact(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function deriveQueries(instruction) {
  const text = String(instruction ?? '');
  const queries = [];
  for (const seed of TOPIC_SEEDS) {
    if (seed.match.test(text)) {
      for (const q of seed.queries) if (!queries.includes(q)) queries.push(q);
    }
  }
  if (queries.length === 0) {
    const cleaned = text.replace(/[，。；、,.!?！？\s]/g, '');
    if (cleaned.length >= 2) queries.push(cleaned.slice(0, 12));
    queries.push('AI 热点');
  }
  return queries.slice(0, 2);
}

function parseJsonArray(text) {
  let value = String(text ?? '').trim();
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const start = value.indexOf('[');
  const end = value.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(value.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeForQuote(text) {
  return String(text ?? '').replace(/\s+/g, '');
}

/**
 * @param {object} deps
 * @param {object} deps.webCtx cordis web context (gets llm / agentDefaultModel / web / zyResearchBudget)
 * @param {string} [deps.memosUrl]  official MemOS viewer base URL (plugin REST /api/v1/memory/search)
 * @param {() => number} [deps.now]
 * @param {(msg: string) => void} [deps.warn]
 */
export function createZyLifeGenerator({ webCtx, memosUrl, now = Date.now, warn = () => {} } = {}) {
  const searchBudgetName = 'zy-life';

  async function recallMemories(query, signal) {
    if (!memosUrl) return { available: false, hits: [] };
    try {
      const url = new URL('/api/v1/memory/search', memosUrl);
      url.searchParams.set('q', compact(query, 80));
      url.searchParams.set('top', '5');
      url.searchParams.set('agent', 'deepseek-harness');
      const response = await fetch(url, { signal, headers: { accept: 'application/json' } });
      if (!response.ok) return { available: false, hits: [] };
      const data = await response.json();
      const hits = Array.isArray(data?.hits) ? data.hits : [];
      return {
        available: true,
        hits: hits.slice(0, 5).map((hit) => ({
          refKind: typeof hit.refKind === 'string' ? hit.refKind : 'unknown',
          refId: typeof hit.refId === 'string' ? hit.refId : null,
          score: typeof hit.score === 'number' ? Number(hit.score.toFixed(3)) : null,
          snippet: compact(hit.snippet ?? '', 200),
        })),
      };
    } catch (error) {
      warn(`memos recall unavailable: ${error?.message ?? error}`);
      return { available: false, hits: [] };
    }
  }

  async function searchPublic(query, signal) {
    const budget = webCtx?.get?.('zyResearchBudget');
    if (budget && typeof budget.search === 'function') {
      try {
        const allowed = await budget.search(searchBudgetName, budget.searchProvider ?? 'bing-rss');
        if (allowed !== true) return { ok: false, kind: 'rate_limited', sources: [], error: 'budget denied' };
      } catch (error) {
        return { ok: false, kind: 'unavailable', sources: [], error: `budget error: ${error?.message ?? error}` };
      }
    }
    try {
      const result = await publicSearch(query, signal);
      return { ok: true, sources: Array.isArray(result?.sources) ? result.sources : [] };
    } catch (error) {
      warn(`public search failed (${query}): ${error?.name ?? ''} ${error?.message ?? error} ${error?.cause?.code ?? ''}`);
      return { ok: false, kind: 'unavailable', sources: [], error: `${error?.name ?? ''} ${error?.message ?? error} ${error?.cause?.code ?? ''}`.trim() };
    }
  }

  async function readPage(url, signal) {
    const web = webCtx?.get?.('web');
    if (!web) return null;
    try {
      const raw = await readPublic(web, url, signal);
      const parsed = JSON.parse(raw);
      if (parsed?.ok === true && typeof parsed.text === 'string' && parsed.text.trim().length > 0) {
        return { text: parsed.text, url: parsed.url ?? url };
      }
      return null;
    } catch (error) {
      warn(`page read failed ${url}: ${error?.message ?? error}`);
      return null;
    }
  }

  function resolveSelection() {
    try {
      const defaults = webCtx?.get?.('agentDefaultModel');
      const selection = typeof defaults?.currentSelection === 'function' ? defaults.currentSelection() : undefined;
      if (selection?.provider && selection?.model) return selection;
    } catch { /* ignore */ }
    return null;
  }

  async function callModel({ selection, instruction, memories, sources, existingTitles, maxItems, signal }) {
    const llm = webCtx?.get?.('llm');
    if (!llm || typeof llm.prepareCall !== 'function') throw new Error('宿主 LLM 运行时或 prepareCall 不可用');
    const input = {
      instruction: compact(instruction, 1200),
      maxItems,
      existingTitles: existingTitles.slice(0, 30).map((t) => compact(t, 80)),
      memories: memories.map((m) => ({ kind: m.refKind, snippet: m.snippet, score: m.score })),
      sources: sources.map((s, index) => ({
        id: `s${index + 1}`,
        url: s.url,
        title: compact(s.title, 120),
        summary: compact(s.summary, 300),
        excerpt: s.excerpt ? compact(s.excerpt, EXCERPT_CHARS) : null,
      })),
    };
    const config = { provider: selection.provider, model: selection.model, maxTokens: 1800 };
    const call = await llm.prepareCall(config, signal);
    const userMessage = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: JSON.stringify(input) }],
    };
    let text = '';
    let usage = null;
    let finish = null;
    for await (const chunk of call.stream({ ...call.config, system: GENERATOR_SYSTEM, messages: [userMessage] })) {
      signal.throwIfAborted();
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
      else if (chunk.type === 'usage' && chunk.usage) usage = chunk.usage;
      else if (chunk.type === 'finish') finish = chunk.reason;
    }
    if (finish && finish.kind && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
      const code = finish.failure?.code ?? finish.kind;
      throw new Error(`模型调用未正常结束（${code}）`);
    }
    return { text, usage, finishKind: finish?.kind ?? null };
  }

  const generator = async ({ instruction, existingKeys = [], existingTitles = [], maxItems = 5, budgetUnits, trigger = 'manual' } = {}) => {
    const controller = new AbortController();
    const overall = setTimeout(() => controller.abort(new Error('zy-life generator timeout')), MODEL_TIMEOUT_MS);
    try {
      const signal = controller.signal;
      const queries = deriveQueries(instruction);

      // 1) MemOS recall (bounded, never full injection)
      const recall = await recallMemories(queries[0] ?? '主人兴趣', signal);

      // 2) public search + bounded page reads
      const rawSources = [];
      const seenUrls = new Set();
      const searchFailures = [];
      for (const query of queries) {
        const result = await searchPublic(query, signal);
        if (!result.ok) { searchFailures.push(`${query}: ${result.kind}${result.error ? ` (${result.error})` : ''}`); continue; }
        for (const source of result.sources) {
          const url = typeof source?.url === 'string' ? source.url : '';
          if (!/^https?:\/\//i.test(url) || seenUrls.has(url)) continue;
          seenUrls.add(url);
          rawSources.push({
            url,
            title: compact(source.title ?? '', 140),
            summary: compact(source.summary ?? '', 320),
            query,
            excerpt: null,
          });
          if (rawSources.length >= MAX_SOURCES) break;
        }
        if (rawSources.length >= MAX_SOURCES) break;
      }
      if (rawSources.length === 0) {
        throw new Error(`公开搜索未返回可用来源（${searchFailures.join('; ') || '无结果'}）`);
      }
      let reads = 0;
      for (const source of rawSources) {
        if (reads >= MAX_READS) break;
        if (!/^https?:\/\//i.test(source.url)) continue;
        const page = await readPage(source.url, signal);
        reads += 1;
        if (page?.text) source.excerpt = compact(page.text, EXCERPT_CHARS);
      }

      // 3) host model synthesis
      const selection = resolveSelection();
      if (!selection) throw new Error('宿主未配置默认模型，无法生成动态');
      const model = await callModel({ selection, instruction, memories: recall.hits, sources: rawSources, existingTitles, maxItems, signal });

      const parsed = parseJsonArray(model.text);
      if (!parsed) throw new Error('模型未返回可解析的动态 JSON 数组');

      // 4) verify evidence against what we actually retrieved
      const fetchedByUrl = new Map(rawSources.map((s) => [s.url, s]));
      const items = [];
      for (const candidate of parsed) {
        if (!candidate || typeof candidate !== 'object') continue;
        const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : [];
        const verified = [];
        for (const entry of evidence.slice(0, 4)) {
          const ref = typeof entry === 'string' ? entry : entry?.ref;
          const source = typeof ref === 'string' ? fetchedByUrl.get(ref) : undefined;
          if (!source) continue;
          let quote = typeof entry === 'object' && typeof entry?.quote === 'string' && entry.quote.trim().length > 0 ? entry.quote.trim() : null;
          if (quote && source.excerpt) {
            if (!normalizeForQuote(source.excerpt).includes(normalizeForQuote(quote))) quote = null;
          } else if (quote && !source.excerpt) {
            quote = null;
          }
          verified.push({ ref, quote });
        }
        if (verified.length === 0) continue;
        let verification = ['verified', 'unverified', 'rumor'].includes(candidate.verification) ? candidate.verification : 'unverified';
        if (verification === 'verified' && !verified.some((e) => e.quote !== null)) verification = 'unverified';
        const source = fetchedByUrl.get(verified[0].ref);
        items.push({
          title: candidate.title,
          summary: candidate.summary,
          whyCreated: candidate.whyCreated,
          source: {
            url: verified[0].ref,
            title: typeof candidate.source?.title === 'string' && candidate.source.title.trim().length > 0 ? candidate.source.title : source?.title ?? '',
            publishedAt: candidate.source?.publishedAt,
          },
          verification,
          evidence: verified,
          actionSuggestion: candidate.actionSuggestion ?? null,
          valueScore: typeof candidate.valueScore === 'number' ? candidate.valueScore : undefined,
          topic: candidate.topic,
        });
      }

      const usage = {
        provider: selection.provider,
        model: selection.model,
        calls: 1,
        inputTokens: model.usage?.inputTokens ?? null,
        outputTokens: model.usage?.outputTokens ?? null,
        totalTokens: model.usage?.totalTokens ?? null,
        cacheReadTokens: model.usage?.cacheReadTokens ?? null,
        cacheWriteTokens: model.usage?.cacheWriteTokens ?? null,
        reasoningTokens: model.usage?.reasoningTokens ?? null,
        finishKind: model.finishKind,
        estimatedCost: null,
        costNote: '未内置单价，按宿主账单/控制台为准；仅记录 token。',
        memosHits: recall.hits.length,
        memosAvailable: recall.available,
        queries,
        sourcesConsidered: rawSources.length,
        pagesRead: reads,
        sourcePreview: rawSources.slice(0, 3).map((s) => ({ url: s.url, title: s.title.slice(0, 60), hasExcerpt: Boolean(s.excerpt) })),
        modelPreview: compact(model.text, 500),
        trigger,
        budgetUnits: budgetUnits ?? null,
        at: new Date(now()).toISOString(),
      };

      return { items, budgetUsed: 1, usage };
    } finally {
      clearTimeout(overall);
    }
  };
  // Scheduled (unattended) runs require explicit owner approval of paid/model budget.
  generator.requiresPaidModel = true;
  return generator;
}
