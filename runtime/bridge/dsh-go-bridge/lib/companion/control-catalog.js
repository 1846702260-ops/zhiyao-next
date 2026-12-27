// Versioned Chat capability catalog built from LIVE host services (never a static wish list).
// Each entry: id / description / route(direct|nativeWork) / availability / grantState /
// costClass / version. The model uses it to choose direct answer, authorized lookup, native
// Work, or report an honest gap. No full tool schema dump; detail is read on demand.
import { createHash } from 'node:crypto';

const CATALOG_SCHEMA = 'chat-control-catalog/v1';

function entry(id, description, route, {
  available = true, reason = null, grantState = 'owner-session', costClass = 'free', version = 1, ...extra
} = {}) {
  return {
    id, description, route,
    availability: { available: Boolean(available), reason: available ? null : (reason ?? 'not-configured') },
    grantState: available ? grantState : 'unavailable',
    costClass, version, ...extra,
  };
}

export function buildCapabilityCatalog({ origin = null, routes = {}, web = null, tools = null, budget = null, reserve = null, exec = null } = {}) {
  const hasRoute = (name) => { try { return Boolean(routes?.[name]); } catch { return false; } };
  const toolGet = (name) => { try { return tools?.get?.(name) ?? null; } catch { return null; } };
  const httpProvider = (() => { try { return web?.fetchProviders?.get?.('http')?.id ?? null; } catch { return null; } })();
  const hasBudgetReserve = typeof reserve === 'function';
  const researchRoute = hasRoute('research');
  const standardWorkRoute = hasRoute('standardWork');
  const browserRoute = Boolean(routes?.browser);
  const taskRoute = hasRoute('progress') || hasRoute('research') || hasRoute('standardWork');
  const caps = [
    entry('direct-answer', '闲聊、常识与已有上下文可直接回答；不调用工具、不产生模型外费用', 'direct', { costClass: 'free' }),
    entry('clock', '当前宿主本地日期时间', 'direct', { costClass: 'free' }),
    entry('calculate', '精确四则算术（宿主计算，不调用模型）', 'direct', { costClass: 'free' }),
    entry('env', '当前宿主系统/CPU/内存/时区环境快照（本机只读）', 'direct', { costClass: 'free' }),
    entry('weather', '指定城市实时天气（Open-Meteo，获准 HTTP 通道）', 'direct', {
      available: Boolean(web), reason: 'web-unavailable', grantState: 'native-approved-http', costClass: 'free',
    }),
    entry('search', '公开网页搜索（仅公开关键词，不含隐私/凭据，受频率保护）', 'direct', {
      available: Boolean(budget?.search), reason: 'search-not-authorized', grantState: 'host-budget-authorized',
      costClass: 'free', provider: budget?.searchProvider ?? null,
    }),
    entry('read', '读取公开网页正文（主人提供或搜索结果链接；pinned HTTP，拦截内网地址）', 'direct', {
      available: Boolean(httpProvider), reason: 'http-provider-unavailable', grantState: 'pinned-http', costClass: 'free',
      provider: httpProvider,
    }),
    entry('applications', '当前宿主可见进程名（仅本机，不外发）', 'direct', {
      available: process.platform === 'linux', reason: 'no-procfs', costClass: 'free',
    }),
    entry('memory-search', '同 owner MemOS 记忆按需检索（需主人明确请求；不外发）', 'direct', {
      available: Boolean(toolGet('memos_search')), reason: 'memos-not-configured', grantState: 'owner-memos-namespace', costClass: 'free',
    }),
    entry('research', '只读公开研究：原生 zy-analysis Work 会话执行并回报', 'nativeWork', {
      available: Boolean(researchRoute && hasBudgetReserve),
      reason: !researchRoute ? 'route-unavailable' : 'budget-adapter-unavailable',
      grantState: 'model-route-authorized', costClass: 'unknown',
      note: '模型用量按宿主已授权的分析路线计量；未授权路线不会静默回退',
    }),
    entry('standard-work', '原生标准 Work：在当前工作区按原生权限/审批完成文件、命令、浏览器等真实工作', 'nativeWork', {
      available: Boolean(standardWorkRoute && hasBudgetReserve),
      reason: !standardWorkRoute ? 'standard-work-unavailable' : 'budget-adapter-unavailable',
      grantState: 'native-permission-and-approval', costClass: 'unknown',
      note: '不扩大原生权限；无 steps 时由模型在原生 Work 内自主选择工具；带 steps 时按验收证据模板校验',
    }),
    entry('browser-work', '受控浏览器 Work：仅经专用 broker 访问已授权站点，支持人工接管/交还/停止', 'nativeWork', {
      available: Boolean(standardWorkRoute && browserRoute && hasBudgetReserve),
      reason: !browserRoute ? 'browser-broker-unavailable' : (!standardWorkRoute ? 'standard-work-unavailable' : 'budget-adapter-unavailable'),
      grantState: 'broker-allowed-origins', costClass: 'unknown',
    }),
    entry('status', '查询当前 Chat 关联的原生后台任务进度（不新增模型调用）', 'direct', {
      available: Boolean(taskRoute), reason: 'task-route-unavailable', costClass: 'free',
    }),
    entry('supplement', '向当前任务追加主人明确补充条件（只接受主人原话）', 'direct', {
      available: Boolean(taskRoute), reason: 'task-route-unavailable', costClass: 'free',
    }),
  ];
  const version = createHash('sha256')
    .update(JSON.stringify(caps.map((c) => [c.id, c.route, c.availability.available, c.grantState, c.version])))
    .digest('hex').slice(0, 12);
  const available = (route) => caps.filter((c) => c.route === route && c.availability.available).map((c) => c.id);
  return {
    v: 1,
    schema: CATALOG_SCHEMA,
    version,
    generatedAt: new Date().toISOString(),
    scope: {
      hostId: 'current-host',
      ownerId: origin?.owner === true ? 'owner' : 'unauthenticated',
      chatSessionId: origin?.intent?.chatSessionId ?? null,
      intentRevision: origin?.intent?.intentRevision ?? null,
    },
    routes: { direct: available('direct'), nativeWork: available('nativeWork') },
    capabilities: caps,
    gaps: caps.filter((c) => !c.availability.available).map((c) => ({ id: c.id, reason: c.availability.reason })),
    model: (() => { try { return exec?.agent?.model?.current?.() ?? null; } catch { return null; } })(),
    // No host skill registry is exposed to this bridge layer; never pretend to enumerate one.
    skills: [],
    skillsNote: '宿主技能正文未在本层暴露；按需通过原生 Work 使用。',
  };
}

export function catalogDetail(catalog, id) {
  const key = String(id ?? '').trim().toLowerCase();
  if (!key) return { found: false, reason: 'empty-query' };
  const capability = (catalog?.capabilities ?? []).find((c) => c.id === key || c.id.includes(key));
  if (capability) return { found: true, capability };
  const gap = (catalog?.gaps ?? []).find((g) => g.id === key);
  if (gap) return { found: true, gap };
  return { found: false, reason: 'capability-not-listed' };
}
