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

// Only explicit side-effect verbs require owner approval. Read-only phrasings like
// "查询账号状态" / "查看登录说明" carry a hint instead of being rejected.
const HIGH_RISK_ACTION_RE = /(?:发送给|发送到|发给|外发|群发|提交表单|提交订单|下单|购买|支付|付款|转账|汇款|删除|清空|格式化|卸载|发布到|修改权限|提权|重置密码|注销账号|撤销授权|install\b|uninstall\b|chmod\b|chown\b|rm\s+-rf|sudo\b)/i;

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
  return HIGH_RISK_ACTION_RE.test(String(text ?? ''));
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
