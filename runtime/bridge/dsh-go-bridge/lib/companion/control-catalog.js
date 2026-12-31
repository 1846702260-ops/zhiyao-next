// Versioned Chat capability catalog built from LIVE host services (never a static wish list).
// Each entry: id / description / route(direct|nativeWork) / availability / grantState /
// costClass / version. The model uses it to choose direct answer, authorized lookup, native
// Work, or report an honest gap. No full tool schema dump; detail is read on demand.
import { createHash } from 'node:crypto';
import {publicWebDeclined} from './control-web.js';
import {containsPrivateReference} from './public-web-policy.js';
import {searchReadiness} from './search-router.js';

const CATALOG_SCHEMA = 'chat-control-catalog/v1';

function entry(id, description, route, {
  available = true, reason = null, grantState = 'owner-session', costClass = 'free', version = 1,
  state = 'native-allowed', ...extra
} = {}) {
  return {
    id, description, route,
    availability: { available: Boolean(available), state: available ? state : 'unavailable', reason: available ? null : (reason ?? 'not-configured') },
    grantState: available ? grantState : 'unavailable',
    costClass, version, ...extra,
  };
}

export function buildCapabilityCatalog({ enabled = () => true, origin = null, routes = {}, web = null, tools = null, budget = null, reserve = null, exec = null, inventory = null, workModels = null,researchReadiness = null,policy } = {}) {
  const hasRoute = (name) => { try { return Boolean(routes?.[name]); } catch { return false; } };
  const toolGet = (name) => { try { return tools?.get?.(name) ?? null; } catch { return null; } };
  const httpProvider = (() => { try { return web?.fetchProviders?.get?.('http')?.id ?? null; } catch { return null; } })();
  const hasBudgetReserve = typeof reserve === 'function';
  const researchRoute = hasRoute('research');
  const standardWorkRoute = hasRoute('standardWork');
  const browserRoute = Boolean(routes?.browser && routes.browser.enabled!==false);
  const taskRoute = hasRoute('progress') || hasRoute('research') || hasRoute('standardWork');
  const publicDeclined=Boolean(origin&&publicWebDeclined(origin.authText??origin.text));
  const publicScoped=Boolean(origin?.owner===true&&!publicDeclined);
  const needsPublicPurpose=Boolean(origin?.privateWebRead||origin?.ledger?.some(x=>x.visibility==='local-read'||x.visibility==='private-memory')||containsPrivateReference(origin?.text));
  const searchInfo=searchReadiness(budget,policy);
  const searchRoute=searchInfo.available!==false&&searchInfo.selectedProviders.length>0&&!searchInfo.stopped&&!['owner-disabled','provider-rate-limited','local-search-window-exhausted'].includes(searchInfo.reason);
  const webScope={ownerSessionRequired:true,ownerPurposeRequired:needsPublicPurpose,
    canonicalSourceOnly:true,privateDataExport:false,queryRewriteSupported:true,
    note:'目录说明实际路由与当前主人范围，不保证外部来源能访问。明显改写、先私有工具或另选公开来源时提供主人本轮公开目的片段 purpose；凭据、私有数据、私网、撤回/拒绝仍受保护。'};
  // This is a background policy, not another direct zy_read action. The
  // native registered owner-memory contract must be installed; even then
  // only an actual successful memory write/readback proves a saved item.
  const ownerMemory=toolGet('memos_manage_owner_memory');
  const automaticMemory=Boolean(ownerMemory&&ownerMemory.description?.includes('宿主已启用自主长期记忆'));
  let commandStatus;try{commandStatus=routes.commandStatus?.();}catch{}
  const caps = [
    entry('direct-answer', '闲聊、常识与已有上下文可直接回答；不调用工具、不产生模型外费用', 'direct', { costClass: 'free' }),
    entry('clock', '当前宿主本地日期时间', 'direct', { costClass: 'free' }),
    entry('calculate', '精确四则算术（宿主计算，不调用模型）', 'direct', { costClass: 'free' }),
    entry('env', '当前宿主系统/CPU/内存/时区环境快照（本机只读）', 'direct', { costClass: 'free' }),
    entry('weather', '指定城市实时天气（Open-Meteo，获准 HTTP 通道）', 'direct', {
      available: Boolean(web), reason: 'web-unavailable', grantState: 'native-approved-http', costClass: 'free',
      state: 'native-approval',
    }),
    entry('search', '公开网页搜索（自主组织公开关键词；不外发私人数据；频率受控）', 'direct', {
      available: searchRoute&&publicScoped, reason: !publicScoped?(publicDeclined?'user-declined':'owner-origin-required'):searchInfo.reason??'search-not-authorized',
      grantState: 'host-budget-and-owner-scope', costClass: 'free', provider: searchInfo.selectedProviders[0]??null,providers:searchInfo.selectedProviders,providerReadiness:searchInfo.state,providerReason:searchInfo.reason,
      state: needsPublicPurpose?'owner-purpose-required':'owner-scope-and-budget', scopeRules:webScope
    }),
    entry('read', '读取公开网页正文（主人指明、真实检索所得或当前公开目的下的合法公开地址；pinned HTTP）', 'direct', {
      available: Boolean(httpProvider)&&publicScoped, reason: !publicScoped?(publicDeclined?'user-declined':'owner-origin-required'):'http-provider-unavailable',
      grantState: 'pinned-http-and-owner-scope', costClass: 'free',
      provider: httpProvider, state: needsPublicPurpose?'owner-purpose-required':'owner-scope', scopeRules:webScope
    }),
    entry('applications', '当前宿主可见进程名（仅本机，不外发）', 'direct', {
      available: process.platform === 'linux', reason: 'no-procfs', costClass: 'free',
    }),
    entry('memory-search', '同 owner MemOS 记忆按需检索（需主人明确请求；不外发）', 'direct', {
      available: Boolean(toolGet('memos_search')), reason: 'memos-not-configured', grantState: 'owner-memos-namespace', costClass: 'free',
      state: 'native-approval',
    }),
    entry('memory-auto-store','主人长期记忆的自主保存策略（不是额外直接工具；真正是否保存由同 owner 原生 MemOS 核验）','background',{
      available:automaticMemory&&enabled('memory-search'),reason:!enabled('memory-search')?'memory-owner-disabled':'native-automatic-memory-policy-unverified',
      grantState:'owner-memory-policy',state:'native-policy-configured',configured:automaticMemory,
      note:'任务事实须真实主人原文、长期价值、权限和实际回读；网页及第三方资料不是主人授权。',
    }),
    entry('commands','当前会话安全隔离命令；现有原生文件投入和新成果发布，不能直接改真实宿主','nativeTool',{
      available:commandStatus?.status==='available',reason:commandStatus?.status==='unavailable'?'isolated-command-unavailable':'isolated-command-not-yet-verified',
      grantState:'native-isolated-execution',state:'verified-isolated-scratch',configured:commandStatus?.nativeBinding===true,
      hostEffects:false,note:'即使可用仍逐次核验；未等价隔离的执行器不允许调用。',
    }),
    entry('script-workflows','动态PTC/ralph脚本暂无等价隔离；正常原生Work/Subagent继续','nativeTool',{
      available:false,reason:'ptc-isolation-unverified',hostEffects:false,note:'不要改走其他执行器绕过。',
    }),
    entry('research', '只读公开研究：原生 zy-analysis Work 会话执行并回报', 'nativeWork', {
      available: Boolean(researchRoute && hasBudgetReserve && (!researchReadiness||researchReadiness.state==='available')),
      reason: researchReadiness&&researchReadiness.state!=='available'?researchReadiness.reason:!researchRoute ? 'route-unavailable' : 'budget-adapter-unavailable',
      ...(researchReadiness?.selection?{selection:researchReadiness.selection}:{}),
      grantState: 'model-route-authorized', costClass: 'unknown', state: 'native-approval',
      note: '模型用量按宿主已授权的分析路线计量；未授权路线不会静默回退',
    }),
    entry('standard-work', '原生标准 Work：在当前工作区按原生权限/审批完成文件、命令、浏览器等真实工作', 'nativeWork', {
      available: Boolean(standardWorkRoute && hasBudgetReserve),
      reason: !standardWorkRoute ? 'standard-work-unavailable' : 'budget-adapter-unavailable',
      grantState: 'native-permission-and-approval', costClass: 'unknown', state: 'native-approval',
      note: '不扩大原生权限；无 steps 时由模型在原生 Work 内自主选择工具；带 steps 时 proof 仅决定验收证据，工具范围仍为原生工具集',
    }),
    entry('browser-work', '受控浏览器 Work：仅经专用 broker 访问已授权站点，支持人工接管/交还/停止', 'nativeWork', {
      available: Boolean(standardWorkRoute && browserRoute && hasBudgetReserve),
      reason: !browserRoute ? 'browser-broker-unavailable' : (!standardWorkRoute ? 'standard-work-unavailable' : 'budget-adapter-unavailable'),
      grantState: 'broker-allowed-origins', costClass: 'unknown', state: 'native-approval',
    }),
    entry('status', '查询当前 Chat 关联的原生后台任务进度（不新增模型调用）', 'direct', {
      available: Boolean(taskRoute), reason: 'task-route-unavailable', costClass: 'free',
    }),
    entry('supplement', '向当前任务追加主人明确补充条件（只接受主人原话）', 'direct', {
      available: Boolean(taskRoute), reason: 'task-route-unavailable', costClass: 'free',
    }),
  ];
  const toolInventory = inventory?.tools && typeof inventory.tools === 'object'
    ? inventory.tools : { registry: 'unavailable', items: [] };
  const skillInventory = inventory?.skills && typeof inventory.skills === 'object'
    ? inventory.skills : { registry: 'unavailable', items: [] };
  for(const cap of caps){
    if(!enabled(cap.id==='browser-work'?'standard-work':cap.id)){
      cap.availability={available:false,state:'unavailable',reason:'owner-disabled'};
      cap.grantState='unavailable';
    }
  }
  const version = createHash('sha256')
    .update(JSON.stringify([
      caps.map((c) => [c.id, c.route, c.availability.available, c.availability.state, c.grantState, c.version,c.providers,c.providerReadiness,c.providerReason]),
      toolInventory.registry === 'available' ? toolInventory.items.map((i) => [i.name, i.availability?.available, i.availability?.state]) : null,
      skillInventory.registry === 'available' ? skillInventory.items.map((i) => i.name) : null,
      workModels ?? null,
    ]))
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
    ...(workModels ? {workModels} : {}),
    // Live native registries (names/descriptions only; tool schemas and skill bodies load on demand).
    tools: toolInventory,
    skills: skillInventory,
    skillsNote: skillInventory.registry === 'available'
      ? '仅列技能名称/描述；正文通过 capabilities{query:"skill:<name>"} 按需读取。'
      : '宿主技能注册表未接入；技能正文按需通过原生 Work 使用。',
  };
}

export function catalogDetail(catalog, id) {
  const key = String(id ?? '').trim().toLowerCase();
  if (!key) return { found: false, reason: 'empty-query' };
  if (key === 'work-models') return catalog?.workModels ? {found:true,workModels:catalog.workModels} : {found:false,reason:'native-model-directory-unavailable'};
  const capability = (catalog?.capabilities ?? []).find((c) => c.id === key || c.id.includes(key));
  if (capability) return { found: true, capability };
  const gap = (catalog?.gaps ?? []).find((g) => g.id === key);
  if (gap) return { found: true, gap };
  return { found: false, reason: 'capability-not-listed' };
}
