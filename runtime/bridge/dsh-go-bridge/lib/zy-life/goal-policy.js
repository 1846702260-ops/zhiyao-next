// Goal autonomy policy adapter (pluggable boundary).
//
// Splits two concerns that must not be conflated:
//  - high-risk side-effect actions (send/purchase/delete/...) still require explicit owner
//    approval (native confirmation boundary);
//  - semantic keywords (login/account/upload/...) are only RISK HINTS for the owner and never
//    block read-only work.
// Capabilities & target URLs come from the host's actual capability catalog and the owner's
// confirmed scope. A later unified owner policy (C) can replace this adapter through the same
// interface without copying another policy engine into zy-life.
import { normalizeIdeaTargetUrls } from './idea-engine.js';

export const DEFAULT_GOAL_LIMITS = Object.freeze({ maxSteps: 12, maxReplans: 3 });
export const MAX_GOAL_LIMITS = Object.freeze({ maxSteps: 50, maxReplans: 10 });

// This is a conservative *preflight*, not an authorization source. Preserve
// the native tool/Work approval boundary even for a plan with no risk words.
// A literal prohibition is a constraint, not an affirmative action, but only
// disregard a whole, syntactically narrow prohibition clause. Never remove
// a risk token just because a preceding substring happens to contain “不”.
const APPROVAL_ACTION_RULES = [
  ['outbound', /(?:发送给|发送到|发给|外发|群发|提交表单|发布到|发布(?:这条|该条|此条)?(?:帖子|动态|评论)|发帖|回帖|回复(?:这封|该封|此封)?邮件|发送(?:邮件|消息|文件|报告|结果|附件)|上传(?:个人信息|个人资料|文件|数据)|\bsend\s+(?:to|(?:the\s+)?(?:email|message|file))\b|\bpublish\s+to\b)/i],
  ['purchase', /(?:提交订单|下单|购买|支付|付款|付费|(?:(?:申请|办理|提交|发起|确认|执行|马上|直接|立即|自动|进行|帮我|替我|给我)(?:一笔|这笔|该笔)?退款|^退款(?:[。！.!]?|给.+)$)|(?:直接|自动|实际|立即)(?:消费|花费)|消费\s*\d+(?:元|美元)|转账|汇款|\b(?:purchase|pay|payment|buy|(?:request|issue|submit|process)\s+(?:a\s+)?refund)\b)/i],
  ['destructive', /(?:删除|清空|格式化|卸载|覆盖(?:原|现有|已有)?(?:文件|数据)|\b(?:delete|deletion|uninstall)\b|\brm\s+-rf)/i],
  ['permissions', /(?:修改(?:任何|现有|已有|系统|用户)?权限|权限修改|改权限|提权|重置密码|注销账号|撤销授权|(?:修改|更改|变更|重设|重置|切换)(?:账号|账户|登录|登陆|网络|代理|DNS|路由器)(?:的)?(?:设置|配置|方式|参数|密码|验证|地址|服务器)?|\b(?:install|chmod|chown|sudo)\b|\bchange\s+(?:the\s+)?permissions\b)/i],
  ['owner-challenge', /(?:输入|填写|提交|代填|代输|读取)(?:短信|邮件|安全|一次性)?(?:验证码|动态口令)|(?:遇到|触发|出现|通过|解决|处理)(?:验证码|滑块|风控挑战|人机验证)|\b(?:solve|submit|enter)\s+(?:the\s+|a\s+)?(?:captcha|otp|verification code)\b/i],
  ['personal-submission', /(?:提交(?:个人信息|个人资料|报名|申请)|个人信息提交|(?:代为|直接|自动|实际|立即)报名|替(?:主人|用户)报名|报名(?:参加|参赛)|确认报名提交|进行报名|\bsubmit\s+(?:personal\s+(?:information|data)|an?\s+application)\b|\bregister\s+(?:for|an?\s+account)\b)/i],
];

// Deliberately finite lexical grammar for *constraint-only* clauses, not an
// attempt to infer arbitrary intent from keyword absence. Any extra verb,
// alternative, conditional, quotation, double negation or imperative after
// the operation falls outside the grammar and keeps approval required.
const DENIED_ZH_OPERATION = /^(?:发送给|发送到|发送|发给|外发|数据外发|信息外发|群发|提交个人信息|个人信息提交|提交个人资料|提交表单|提交订单|提交报名|提交申请|提交|改设置|删文件|下单|购买|退款|申请退款|发布帖子|发帖|输入验证码|更改网络设置|修改账号设置|支付|付款|付费|消费|费用支付|转账|汇款|删除|文件删除|数据删除|清空|格式化|卸载|安装|覆盖|发布到|发布|修改(?:任何|现有|已有|系统|用户)?权限|权限修改|改权限|提权|重置密码|注销账号|撤销授权|报名参加|报名|注册账号|上传|分享)(?:(?:任何|一切|全部|现有|已有|原有|原始|原|旧|本地|外部|外界|对外|个人|敏感|用户|主人|系统|正式|目标|指定|相关|真实|测试|其他|的)\s*)*(?:邮件|消息|文件|资料|数据|内容|信息|记录|目录|路径|文档|日志|报告|清单|附件|配置|设备|账号|账户|权限|密码|授权|费用|款项|资金|金额|钱|订单|表单|申请|报名|活动|业务|产品|商品|套餐|个人信息|个人资料|第三方|外部平台|外部邮箱|操作|行为|动作)?(?:(?:的|等)?(?:操作|行为|动作|限制|约束|要求|原则))?$/u;
const DENIED_EN_OPERATION = /^(?:send(?:\s+to)?|external\s+sending|publish(?:\s+to)?|upload|submit|register(?:\s+for)?|sign\s*up|purchase|pay|payment|buy|delete|deletion|uninstall|install|change\s+permissions|chmod|chown|sudo)(?:\s+(?:(?:any|all|existing|original|local|external|private|personal|user|owner|the|a|an)\s+)*(?:files?|data|records?|documents?|messages?|emails?|information|forms?|applications?|accounts?|orders?|items?|fees?|money|permissions?|operations?|actions?))?$/i;
const DENIAL_PREFIX_ZH = /^(?:(?:安全约束|验收标准|验收|约束|边界|限制|要求)\s*[:：]\s*)?(?:(?:全程|全过程|始终|本次|本步骤|确保|保证|确认|过程|明确|注明|说明|保留|且|并且|并|同时|(?:清单|报告|内容|验收(?:标准)?)(?:中)?(?:须|应)?(?:明确|注明|说明|保留))\s*)*(严禁|禁止|不得|切勿|不要|不允许|不可以|不进行|不执行|不涉及|不发生|未执行|未进行|未发生|没有发生|没有进行|没有执行|没有|不存在|未|无|零|不)\s*(?:(?:任何|一切|实际)(?:的)?\s*)?/u;
const DENIAL_PREFIX_EN = /^(?:(?:constraint|restrictions?|acceptance)\s*:\s*)?(do\s+not|don't|must\s+not|never|prohibited\s*:\s*|no|without)\s+/i;
const STRONG_LIST_ZH = /^(?:严禁|禁止|不得|切勿|不允许|不可以|不进行|不执行|不涉及|不发生|未执行|未进行|未发生|没有发生|没有进行|没有执行|不存在|无|零)$/u;
function denialItem(part) {
  const zh = part.match(DENIAL_PREFIX_ZH);
  if (zh && DENIED_ZH_OPERATION.test(part.slice(zh[0].length).trim()))
    return { syntax: 'zh', shared: STRONG_LIST_ZH.test(zh[1]) };
  const en = part.match(DENIAL_PREFIX_EN);
  if (en && DENIED_EN_OPERATION.test(part.slice(en[0].length).trim()))
    return { syntax: 'en', shared: true };
  return null;
}
function denialSequence(part) {
  // Colloquial concatenation is only safe when every part is its own exact
  // prohibition; “不要不删除” fails because the first part is not complete.
  const markers = [...part.matchAll(/不|严禁|禁止|切勿/gu)];
  if (markers.length < 2) return null;
  const offsets = [0, ...markers.slice(1).map((match) => match.index), part.length];
  const pieces = offsets.slice(0, -1).map((start, index) => part.slice(start, offsets[index + 1]).trim());
  return pieces.length > 1 && pieces.every((piece) => denialItem(piece))
    ? { syntax: 'zh', shared: false } : null;
}
const READ_ONLY_RISK_TOPIC=/^(?:(?:只|仅)?(?:查询|查看|阅读|了解|搜索|研究|解释|核对)|(?:read|search|explain|look up)\s+)(?:(?:公开|官方|网站|现有|当前|平台|商品|订单|账户|账号)(?:的)?)?(?:付款|支付|下单|购买|退款|删除|验证码|登录|网络设置|发帖|payment|purchase|refund|captcha)(?:的|\s+)?(?:流程|条件|政策|说明|文档|规则|帮助|状态|记录|资格|渠道|要求|步骤|policy|help|status|instructions|requirements)[。.!！]?$/iu;
const DRAFT_ONLY=/^(?:(?:只|仅|先)?(?:起草|草拟|拟写|拟定|准备|写)(?:一份|一封|一条|一段|个)?(?:要)?(?:(?:给|发送给|发给)(?:(?:团队|同事|客户|家人|朋友|甲方|项目组|负责人|客服|主人|我)(?:的)?))?(?:消息|邮件|回复|帖子|通知|公告)(?:的)?(?:草稿|初稿|内容)?|(?:draft|prepare)\s+(?:an?\s+)?(?:email|message|post)(?:\s+draft)?)$/iu;
export function goalApprovalRiskCategories(text) {
  const categories = new Set();
  for (const clause of String(text ?? '').normalize('NFKC').split(/[，,；;。！？!?\n\r]+/u)) {
    // Chinese enumerations support a strong common prohibition. A mixed
    // positive list can still include separately explicit negative items.
    // Slashes inside URLs/paths are not interpreted as constraint syntax.
    const parts = clause.split(clause.includes('://') ? /、/u : /[、/]/u);
    let shared = null;
    for (const part of parts) {
      const value = part.trim();
      if (!value) { shared = null; continue; }
      if (READ_ONLY_RISK_TOPIC.test(value)||DRAFT_ONLY.test(value)) {shared=null;continue;}
      const denial = denialItem(value) ?? denialSequence(value);
      if (denial) { shared = denial.shared ? denial.syntax : null; continue; }
      if (shared && (shared === 'zh' ? DENIED_ZH_OPERATION : DENIED_EN_OPERATION).test(value)) continue;
      shared = null;
      for (const [kind, re] of APPROVAL_ACTION_RULES) if (re.test(value)) categories.add(kind);
    }
  }
  return [...categories];
}

// Host-side routing information only. No affirmative result returned here
// grants capability or authority. The matching action remains blocked before
// a native step is admitted; a previous generic permission is not a receipt.
export function ownerEffectDisposition(categories) {
 const kinds=new Set(categories??[]);
 if(kinds.has('owner-challenge')) return {mode:'owner-handoff',reason:'owner-verification-required',note:'已停在验证环节。请主人亲自处理，不自动尝试。'};
 if(kinds.has('purchase')) return {mode:'owner-performs',reason:'owner-personal-action-required',note:'可准备或核对资料；付款、下单、退款由主人亲自确认并操作。'};
 if(kinds.has('outbound')||kinds.has('personal-submission')) return {mode:'preview-before-confirmation',reason:'owner-preview-required',note:'先向主人显示接收方和完整草稿；未确认不发送或提交。'};
 if(kinds.has('destructive')||kinds.has('permissions')) return {mode:'impact-before-confirmation',reason:'owner-impact-required',note:'先向主人说明对象及影响；未确认不删除或改变账号、登录、网络设置。'};
 return null;
}

const RISK_HINT_RULES = [
  ['outbound', /(?:发送|外发|群发|发给|提交表单|回复邮件|发布到)/],
  ['purchase', /(?:购买|下单|支付|付款|转账|汇款|订阅|充值)/],
  ['destructive', /(?:删除|清空|格式化|卸载|覆盖|重置)/],
  ['auth', /(?:登录|登陆|账号|账户|密码|凭据|令牌|token)/i],
  ['upload', /(?:上传|发布|分享链接)/],
];

/** Informational risk hints extracted from objective/criteria text (never a hard gate). */
export function goalRiskHints(text) {
  const value = String(text ?? '');
  const hints = [];
  for (const [kind, re] of RISK_HINT_RULES) if (re.test(value)) hints.push(kind);
  return hints;
}

/** True only for explicit side-effect intent that requires owner approval. */
export function goalRequiresOwnerApproval(text) {
  return goalApprovalRiskCategories(text).length > 0;
}

/** Normalize owner-configured goal budget limits; throws on invalid explicit values. */
export function normalizeGoalLimits(input, base = DEFAULT_GOAL_LIMITS) {
  const out = {
    maxSteps: Number.isInteger(base?.maxSteps) ? base.maxSteps : DEFAULT_GOAL_LIMITS.maxSteps,
    maxReplans: Number.isInteger(base?.maxReplans) ? base.maxReplans : DEFAULT_GOAL_LIMITS.maxReplans,
  };
  if (input === undefined || input === null) return out;
  if (typeof input !== 'object' || Array.isArray(input)) {
    const error = new Error('limits 必须是 {maxSteps?, maxReplans?}'); error.code = 'invalid-limits'; throw error;
  }
  for (const key of Object.keys(input)) {
    if (!['maxSteps', 'maxReplans'].includes(key)) {
      const error = new Error(`limits 不支持字段 ${key}`); error.code = 'invalid-limits'; throw error;
    }
  }
  if (input.maxSteps !== undefined) {
    if (!Number.isInteger(input.maxSteps) || input.maxSteps < 1 || input.maxSteps > MAX_GOAL_LIMITS.maxSteps) {
      const error = new Error(`limits.maxSteps 必须是 1..${MAX_GOAL_LIMITS.maxSteps} 的整数`); error.code = 'invalid-limits'; throw error;
    }
    out.maxSteps = input.maxSteps;
  }
  if (input.maxReplans !== undefined) {
    if (!Number.isInteger(input.maxReplans) || input.maxReplans < 0 || input.maxReplans > MAX_GOAL_LIMITS.maxReplans) {
      const error = new Error(`limits.maxReplans 必须是 0..${MAX_GOAL_LIMITS.maxReplans} 的整数`); error.code = 'invalid-limits'; throw error;
    }
    out.maxReplans = input.maxReplans;
  }
  return out;
}

/** Exact URL or explicit site-prefix authorization (`https://host/*`). */
export function goalTargetAllowed(url, allowed = []) {
  if (typeof url !== 'string' || !url) return false;
  for (const entry of Array.isArray(allowed) ? allowed : []) {
    if (typeof entry !== 'string' || !entry) continue;
    if (url === entry) return true;
    if (entry.endsWith('/*')) {
      const prefix = entry.slice(0, -1); // keep trailing '/'
      if (url.startsWith(prefix) && !url.includes('/../')) return true;
    }
  }
  return false;
}

/**
 * Authorize requested browser target URLs against the owner scope.
 * - Exact allowed URLs match directly; `https://site/*` authorizes pages under that site prefix.
 * - When the browser capability is requested without explicit targets, exact owner targets are
 *   used (never a wildcard expansion on the planner's behalf).
 */
export function authorizeGoalTargets({ requested = [], allowed = [], requiredCapabilities = [] } = {}) {
  const asked = normalizeIdeaTargetUrls(Array.isArray(requested) ? requested : []);
  const scope = normalizeIdeaTargetUrls(Array.isArray(allowed) ? allowed : []);
  let targetUrls = [];
  if (asked.length) {
    if (asked.some((u) => !goalTargetAllowed(u, scope))) return { ok: false, reason: 'target-url-not-authorized' };
    targetUrls = asked;
  } else if (requiredCapabilities.includes('browser')) {
    targetUrls = scope.filter((u) => !u.endsWith('/*')).slice(0, 4);
  }
  if (requiredCapabilities.includes('browser') && targetUrls.length === 0) return { ok: false, reason: 'browser-target-required' };
  // Non-browser steps never carry executable target URLs.
  if (!requiredCapabilities.includes('browser')) targetUrls = [];
  return { ok: true, targetUrls };
}

/**
 * Default policy adapter. Callers may pass overrides to plug a future unified owner policy:
 *   { riskHints(text), requiresOwnerApproval({text, decision}), authorizeTargets(args) }
 */
export function createGoalPolicyAdapter({ overrides = {} } = {}) {
  const custom = overrides && typeof overrides === 'object' ? overrides : {};
  return {
    kind: typeof custom.kind === 'string' ? custom.kind : 'default-goal-policy',
    riskHints: typeof custom.riskHints === 'function' ? custom.riskHints : (text) => goalRiskHints(text),
    requiresOwnerApproval: typeof custom.requiresOwnerApproval === 'function'
      ? custom.requiresOwnerApproval
      : ({ text }) => goalRequiresOwnerApproval(text),
    authorizeTargets: typeof custom.authorizeTargets === 'function'
      ? custom.authorizeTargets
      : (args) => authorizeGoalTargets(args),
  };
}
