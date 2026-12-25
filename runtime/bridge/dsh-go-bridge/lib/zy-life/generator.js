// Real generator for zy-life exploration:
//   MemOS recall (official local plugin viewer API) → public search + public page read
//   (the same guarded tools the zy-analysis worker uses) → host model call via ctx.llm.
//
// Honesty rules:
//   - The model may only pick sources from the URLs this run actually retrieved.
//   - A quote is kept only when it appears verbatim in the fetched page text; otherwise
//     it is dropped.
//   - Event/publish dates must be distinct from fetch/generation time; stale items are
//     marked as background by the service layer (never presented as fresh).
//   - Usage (provider/model/calls/tokens) is reported on every run, including failures.
import { randomUUID } from 'node:crypto';
import { publicSearch } from '../companion/public-search.js';
import { readPublic } from '../companion/control-web.js';

const MODEL_TIMEOUT_MS = 90_000;
const MAX_SOURCES = 6;
const MAX_READS = 2;
const EXCERPT_CHARS = 1400;

const TOPIC_SEEDS = [
  { match: /开源|开源社区|AI\s*动向|模型.*发布/i, queries: ['开源大模型发布', '开源AI项目'] },
  { match: /免费.*API|免费.*额度|API.*免费/i, queries: ['大模型免费API', '免费大模型API'] },
  { match: /阳江/, queries: ['阳江新闻', '阳江天气'] },
  { match: /吃瓜|热点|新闻|资讯/, queries: ['科技热点新闻', '今日热点新闻'] },
];

export const GENERATOR_SYSTEM = [
  '你是知遥的动态编辑。只输出一个 JSON 数组，不要 Markdown 代码块或任何解释。',
  '数组元素格式：{"title","summary","whyCreated","source":{"url","title","publishedAt"},"eventAt","verification","primarySource","evidence":[{"ref","quote"}],"terms","topic","entity","newProgress","actionSuggestion":{"label","kind":"discuss"|"start"}|null,"valueScore"}。',
  '规则：',
  '1. 只能使用输入 sources 中实际给出的 url，禁止编造 URL、标题、日期或正文。优先官方一手来源（官方博客/仓库/公告/论文）；自媒体、聚合站仅作线索或明确降级。',
  '2. 从 sources 中挑选与 instruction/目标相关、近期、有价值的内容，生成 1 到 maxItems 条；确实都不相关或没有时效价值时输出 []，不要为凑数输出。',
  '3. 时间必须分开：eventAt 是事件发生/发布/更新的日期（YYYY-MM-DD，只有确定时填写，否则 null）；source.publishedAt 是文章发布日期（未知填 null）。绝不能用抓取/生成时间或“今天看到”替代事件时间。旧事件（距 now 超过约 30 天）不要当作新发布推荐；只有对 instruction/目标确有背景价值时才输出，且必须在 summary 开头明确写出日期（如“2025-08 发布的…，非近期新闻”）并将 valueScore 降低。标题/摘要含“最新/今日/刚刚”等词时必须确保 eventAt 确为近期。',
  '4. verification 只能是 verified/unverified/rumor。verified 必须同时满足：引用 excerpt 逐字原文（quote）且 primarySource=true（来源本身是官方一手发布）或 evidence 含 ≥2 个不同域名的交叉来源；否则用 unverified（正文引文命中不等于事实已核实）。传闻用 rumor 且 summary 必须包含“未核实”。',
  '5. evidence 至少 1 项，ref 必须是输入 sources 的完整 url（不是 s1 编号）；quote 必须是该来源 excerpt 中逐字连续的短片段（不改写、不加省略号）；excerpt 为 null 或无合适原文时 quote 用 null。',
  '6. 凡涉及免费 API/免费额度/优惠/折扣，必须提供 terms 字段：写明资格条件、有效期/截止时间、限制（额度/速率/是否商用）；无法从来源确认时不要输出该条，或降级为 unverified 并在 summary 写“条件/截止时间以官方为准”。',
  '7. entity 用简短的小写拉丁 slug 标识核心实体/事件（如 openai-gpt-oss-release、kimi-k3、free-llm-api-list），用于跨轮去重；newProgress 只有在同一 entity 出现更晚 eventAt 的实质性新进展时才为 true，否则 false。',
  '8. 与 existingTitles 重复（同事件/同主题）不要输出；低价值、标题党、目录导航页不要输出。',
  '9. feedback.disliked 中的主题/实体不要推荐；feedback.liked 可适当提高相关主题相关性。goals 为活跃目标，可把与下一步（nextStep）相关的信息作为 whyCreated 依据之一，但不要强行关联。',
  '10. 每条必须有 whyCreated：简短自然语言说明为什么值得主人看（引用 instruction/记忆/目标/反馈等真实依据），不得编造主人经历，不输出内部推理链；不泄露凭据或私密信息。',
  '11. 简洁直接、可快速浏览。主人显式 instruction 优先于记忆中的兴趣；MemOS 记忆可能过期，涉及事实时按 sources 核验。',
].join('\n');

function compact(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// Heuristic: does this search hit look like a dated article/page rather than a dictionary,
// portal homepage, or generic host? Generic heuristics only (no single-site whitelist).
const GENERIC_PAGE_RE = /(汉语|词典|百科|官网|首页|导航|大全|登录|注册|下载站|排行榜|榜单\b)/;
export function looksLikeArticle(source) {
  if (!source || typeof source.url !== 'string') return false;
  let url;
  try { url = new URL(source.url); } catch { return false; }
  const path = url.pathname.replace(/\/+$/, '');
  if (!path || path === '') return false; // root homepage
  const segments = path.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? '';
  const articleLikePath = segments.length >= 2 || /(\.html?|\.shtml|\.php|\d{4,}|\/item\/)/i.test(last);
  if (!articleLikePath) return false;
  const title = String(source.title ?? '');
  const summary = String(source.summary ?? source.excerpt ?? '');
  if (summary.trim().length < 16) return false;
  if (GENERIC_PAGE_RE.test(title)) return false;
  return true;
}

export function deriveQueries(instruction, { goals = [], feedback = {} } = {}) {
  const text = String(instruction ?? '');
  const queries = [];
  const matchedSeeds = TOPIC_SEEDS.filter((seed) => seed.match.test(text));
  // Round-robin across every matched theme in the instruction so a multi-topic
  // instruction (e.g. 开源 + 阳江 + 免费API) covers more than its first theme.
  for (let slot = 0; slot < 2; slot += 1) {
    for (const seed of matchedSeeds) {
      const q = seed.queries[slot];
      if (q && !queries.includes(q)) queries.push(q);
    }
  }
  if (queries.length === 0) {
    const cleaned = text.replace(/[，。；、,.!?！？\s]/g, '');
    if (cleaned.length >= 2) queries.push(cleaned.slice(0, 12));
    queries.push('AI 热点');
  }
  const base = queries.slice(0, 2);
  // One small autonomous-discovery query per round, derived from goals / liked topics.
  const liked = Array.isArray(feedback.liked) ? feedback.liked.filter((v) => typeof v === 'string' && v.trim() !== '') : [];
  const goalHint = Array.isArray(goals) && goals.length > 0
    ? (String(goals[0].nextStep || '').replace(/[，。；、,.!?！？\s]/g, '').slice(0, 10) || String(goals[0].title || '').replace(/[，。；、,.!?！？\s]/g, '').slice(0, 10))
    : '';
  const discovery = liked[0] || goalHint || '近期科技重要进展';
  if (discovery && !base.includes(discovery)) base.push(discovery);
  return base.slice(0, 3);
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

  async function nativeSearchPublic(query, signal, selection, budget) {
    const web = webCtx?.get?.('web');
    if (!web || typeof web.selectSearchProvider !== 'function' || typeof web.searchReady !== 'function') {
      return { ok: false, kind: 'unavailable', sources: [] };
    }
    try {
      const provider = selection?.provider;
      const search = web.selectSearchProvider(provider);
      if (!search || !(await web.searchReady(provider))) return { ok: false, kind: 'not-ready', sources: [] };
      if (budget && typeof budget.search === 'function') {
        const allowed = await budget.search(searchBudgetName, search.id ?? 'native', provider);
        if (allowed !== true) return { ok: false, kind: 'rate_limited', sources: [] };
      }
      const result = await search.search({ query, maxResults: 4, llmProvider: provider }, signal);
      const sources = (result?.sources ?? []).slice(0, 4)
        .filter((s) => typeof s?.url === 'string' && /^https?:\/\//i.test(s.url))
        .map((s) => ({
          url: s.url.slice(0, 400),
          title: compact(s.title ?? '', 140),
          summary: compact(s.summary ?? s.snippet ?? '', 320),
        }));
      return { ok: true, sources };
    } catch (error) {
      warn(`native search failed (${query}): ${error?.message ?? error}`);
      return { ok: false, kind: 'unavailable', sources: [] };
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

  async function callModel({ selection, instruction, memories, sources, existingTitles, goals, feedback, maxItems, nowIso, signal }) {
    const llm = webCtx?.get?.('llm');
    if (!llm || typeof llm.prepareCall !== 'function') throw new Error('宿主 LLM 运行时或 prepareCall 不可用');
    const input = {
      now: nowIso,
      instruction: compact(instruction, 1200),
      maxItems,
      existingTitles: existingTitles.slice(0, 30).map((t) => compact(t, 80)),
      goals: (goals ?? []).slice(0, 6),
      feedback: feedback ?? { liked: [], disliked: [] },
      memories: memories.map((m) => ({ kind: m.refKind, snippet: m.snippet, score: m.score })),
      sources: sources.map((s, index) => ({
        id: `s${index + 1}`,
        url: s.url,
        title: compact(s.title, 120),
        summary: compact(s.summary, 300),
        excerpt: s.excerpt ? compact(s.excerpt, EXCERPT_CHARS) : null,
      })),
    };
    const config = { provider: selection.provider, model: selection.model, maxTokens: 2200 };
    let usage = null;
    let finish = null;
    try {
      const call = await llm.prepareCall(config, signal);
      const userMessage = {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: JSON.stringify(input) }],
      };
      let text = '';
      for await (const chunk of call.stream({ ...call.config, system: GENERATOR_SYSTEM, messages: [userMessage] })) {
        signal.throwIfAborted();
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
        else if (chunk.type === 'usage' && chunk.usage) usage = chunk.usage;
        else if (chunk.type === 'finish') finish = chunk.reason;
      }
      if (finish && finish.kind && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
        const code = finish.failure?.code ?? finish.kind;
        const err = new Error(`模型调用未正常结束（${code}）`);
        err.zyUsage = { provider: selection.provider, model: selection.model, calls: 1, ...(usage ?? {}), failed: true, finishKind: finish?.kind ?? null };
        throw err;
      }
      return { text, usage, finishKind: finish?.kind ?? null };
    } catch (error) {
      if (!error?.zyUsage) {
        error.zyUsage = { provider: selection.provider, model: selection.model, calls: 1, ...(usage ?? {}), failed: true, finishKind: finish?.kind ?? null };
      }
      throw error;
    }
  }

  const generator = async ({ instruction, existingKeys = [], existingTitles = [], goals = [], feedback = { liked: [], disliked: [] }, maxItems = 5, budgetUnits, trigger = 'manual', nowIso } = {}) => {
    const controller = new AbortController();
    const overall = setTimeout(() => controller.abort(new Error('zy-life generator timeout')), MODEL_TIMEOUT_MS);
    const signal = controller.signal;
    try {
      const queries = deriveQueries(instruction, { goals, feedback });
      const selection = resolveSelection();
      if (!selection) {
        const err = new Error('宿主未配置默认模型，无法生成动态');
        err.zyUsage = { calls: 0, stage: 'pre-call' };
        throw err;
      }

      // 1) MemOS recall (bounded, never full injection)
      const recall = await recallMemories(queries[0] ?? '主人兴趣', signal);

      // 2) public search (Bing RSS via budget guard) + native provider fallback + quality filter
      const rawSources = [];
      const seenUrls = new Set();
      const searchFailures = [];
      let nativeUsed = 0;
      const pushSource = (source, query) => {
        if (rawSources.length >= MAX_SOURCES * 2) return;
        const url = typeof source?.url === 'string' ? source.url : '';
        if (!/^https?:\/\//i.test(url) || seenUrls.has(url)) return;
        seenUrls.add(url);
        rawSources.push({
          url,
          title: compact(source.title ?? '', 140),
          summary: compact(source.summary ?? '', 320),
          query,
          excerpt: null,
        });
      };
      for (const query of queries) {
        const result = await searchPublic(query, signal);
        if (!result.ok) { searchFailures.push(`${query}: ${result.kind}${result.error ? ` (${result.error})` : ''}`); continue; }
        for (const source of result.sources) pushSource(source, query);
        if (rawSources.filter(looksLikeArticle).length >= MAX_SOURCES) break;
      }
      let articleSources = rawSources.filter(looksLikeArticle);
      // Fallback: when Bing RSS yields dictionaries/portals only, ask the host's native search.
      if (articleSources.length < 2) {
        const budget = webCtx?.get?.('zyResearchBudget');
        for (const query of queries.slice(0, 2)) {
          const r = await nativeSearchPublic(query, signal, selection, budget);
          if (!r.ok) { if (r.kind && r.kind !== 'not-ready') searchFailures.push(`native ${query}: ${r.kind}`); continue; }
          nativeUsed += 1;
          for (const source of r.sources) pushSource(source, query);
          articleSources = rawSources.filter(looksLikeArticle);
          if (articleSources.length >= MAX_SOURCES) break;
        }
      }
      const sourcesForModel = (articleSources.length > 0 ? articleSources : rawSources).slice(0, MAX_SOURCES);
      if (sourcesForModel.length === 0) {
        const err = new Error(`公开搜索未返回可用来源（${searchFailures.join('; ') || '无结果'}）`);
        err.zyUsage = { calls: 0, stage: 'pre-call' };
        throw err;
      }
      let reads = 0;
      for (const source of sourcesForModel) {
        if (reads >= MAX_READS) break;
        if (!/^https?:\/\//i.test(source.url)) continue;
        const page = await readPage(source.url, signal);
        reads += 1;
        if (page?.text) source.excerpt = compact(page.text, EXCERPT_CHARS);
      }

      // 3) host model synthesis
      const model = await callModel({
        selection, instruction, memories: recall.hits, sources: sourcesForModel, existingTitles,
        goals, feedback, maxItems, nowIso: nowIso ?? new Date(now()).toISOString(), signal,
      });

      const parsed = parseJsonArray(model.text);
      if (!parsed) {
        const err = new Error('模型未返回可解析的动态 JSON 数组');
        err.zyUsage = { provider: selection.provider, model: selection.model, calls: 1, ...(model.usage ?? {}), failed: true, finishKind: model.finishKind };
        throw err;
      }

      // 4) verify evidence against what we actually retrieved (never trust model URLs)
      const fetchedByUrl = new Map(sourcesForModel.map((s) => [s.url, s]));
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
        const source = fetchedByUrl.get(verified[0].ref);
        items.push({
          title: candidate.title,
          summary: candidate.summary,
          whyCreated: candidate.whyCreated,
          source: {
            url: verified[0].ref,
            title: typeof candidate.source?.title === 'string' && candidate.source.title.trim().length > 0 ? candidate.source.title : source?.title ?? '',
            publishedAt: candidate.source?.publishedAt ?? null,
          },
          eventAt: candidate.eventAt ?? null,
          verification: typeof candidate.verification === 'string' ? candidate.verification : 'unverified',
          primarySource: candidate.primarySource === true,
          evidence: verified,
          terms: candidate.terms ?? null,
          topic: candidate.topic,
          entity: candidate.entity,
          newProgress: candidate.newProgress === true,
          actionSuggestion: candidate.actionSuggestion ?? null,
          valueScore: typeof candidate.valueScore === 'number' ? candidate.valueScore : undefined,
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
        sourcesConsidered: sourcesForModel.length,
        articleSources: articleSources.length,
        nativeSearchQueries: nativeUsed,
        pagesRead: reads,
        sourcePreview: sourcesForModel.slice(0, 3).map((s) => ({ url: s.url, title: s.title.slice(0, 60), hasExcerpt: Boolean(s.excerpt) })),
        modelPreview: compact(model.text, 500),
        trigger,
        budgetUnits: budgetUnits ?? null,
        at: new Date(now()).toISOString(),
      };

      return { items, budgetUsed: 1, usage };
    } catch (error) {
      if (!error?.zyUsage) error.zyUsage = { calls: 0, stage: 'pre-call', failed: true };
      throw error;
    } finally {
      clearTimeout(overall);
    }
  };
  // Scheduled (unattended) runs require explicit owner approval of paid/model budget.
  generator.requiresPaidModel = true;
  return generator;
}
