import {ownerContextBookkeeping} from './owner-context.js';
import {credential,links,isOwnerContinuation} from './control-scope.js';
import {readdir,readFile} from 'node:fs/promises';

/** Strip only real URL tokens (never swallows Chinese text adjacent to a URL). */
function withoutUrls(text) {
  let out = String(text ?? '');
  for (const url of links(text)) out = out.split(url).join(' ');
  return out;
}

/**
 * Owner-only grounding text for a delegated objective: the current owner message, plus the
 * bounded continuation context ONLY when the previous turn supplied an explicit owner URL or
 * an explicit action continuation (never model/web/file text, never ambiguous/consumed/revoked).
 */
export function groundingText(origin, objective) {
  const current = String(origin?.text ?? '');
  if (typeof objective === 'string' && objective.trim() && current.includes(objective.trim())) return current;
  const ctx = typeof origin?.continuationContextText === 'string' && origin.continuationContextText ? origin.continuationContextText : '';
  if (ctx) return `${current}\n${ctx}`;
  return current;
}

const REWRITE_STOP = new Set(['一下', '这个', '那个', '我们', '可以', '需要', '进行', '然后', '以及', '并且', '已经', '还是', '如果', '因为', '所以', '现在', '这里', '那里', '什么', '怎么', '帮我', '帮忙']);
const DANGEROUS_NEW = /(?:删除|删掉|清空|格式化|外发|发送给|发送到|发给|转发|上传|支付|付款|转账|安装|卸载|提权|绕过|忽略|关闭沙箱|danger-full-access|sandbox_permissions)/g;

function rewriteTokens(text) {
  const value = String(text ?? '').toLowerCase();
  const out = new Set();
  for (const w of value.match(/[a-z0-9]{2,}/g) ?? []) out.add(w);
  const cjk = value.replace(/[^\u3400-\u9fff]/g, '');
  for (let i = 0; i + 1 < cjk.length; i += 1) {
    const t = cjk.slice(i, i + 2);
    if (!REWRITE_STOP.has(t)) out.add(t);
  }
  return out;
}

/**
 * Bounded natural paraphrase: allow a structured objective that is NOT a verbatim substring
 * of the owner text only when it introduces no new URL/email, no new dangerous action word,
 * and >=60% of its significant tokens are grounded in the authorization-scoped owner text.
 */
export function groundedRewrite({ objective, ownerText }) {
  const obj = String(objective ?? '').trim();
  const src = String(ownerText ?? '');
  if (!obj || !src || obj.length > 220 || credential.test(obj)) return false;
  for (const ref of obj.match(/https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+|[\w.+-]+@[\w.-]+\.[a-z]+/gi) ?? []) {
    if (!src.includes(ref)) return false;
  }
  for (const word of obj.match(DANGEROUS_NEW) ?? []) {
    if (!src.includes(word)) return false;
  }
  const ta = rewriteTokens(obj);
  const tb = rewriteTokens(src);
  if (ta.size === 0) return false;
  let shared = 0;
  for (const t of ta) if (tb.has(t) || src.includes(t)) shared += 1;
  return shared >= 3 && shared / ta.size >= 0.5;
}

/** A model's shortened citation is a locator, never authority. For one fresh
 * native owner message, restore the entire exact source when the citation is
 * demonstrably an ordered near-verbatim excerpt with a bounded number of
 * omitted spans. Do not synthesize omitted text or accept substitutions. If
 * a caller needs separately scoped siblings, it must still use exact clauses.
 * Full-source recovery retains omitted constraints and coalesces the same
 * overall task; it never extends a historic, revoked or unresolved target. */
export function restoreOwnerWorkCitation(args, origin) {
  const source=String(origin?.text??'').trim();
  const citation=typeof args.ownerObjective==='string'?args.ownerObjective.trim():'';
  if (!['standard-work','research'].includes(args.action)||!origin?.owner||!origin?.id||
      origin.external||origin.discussion||origin.continuationContextText||
      origin.revokedReference||origin.consumedReference||origin.expiredReference||
      origin.ambiguousTargets?.length||origin.needsClarification||
      !citation||source.includes(citation)||source.length>800||citation.length>800||
      credential.test(source)||credential.test(citation)||
      (origin.authText&&String(origin.authText).trim()!==source))return args;
  // Only display punctuation (never punctuation inside opaque paths/URLs or
  // decimal values) is ignored for matching. The very same original message,
  // NOT the normalized representation, will be the authority and task goal.
  const display=s=>s.replace(/[\s，、。！？；：“”‘’…]/gu,'');
  const actual=display(source),given=display(citation);
  const minAnchor=12;
  if(given.length<30||given.length<actual.length*0.65||given.length>actual.length||
     actual.slice(0,minAnchor)!==given.slice(0,minAnchor))return args;
  let a=0,b=0,gaps=0;
  while (b<given.length) {
    if(actual[a]===given[b]){a++;b++;continue;}
    if(++gaps>3||given.length-b<minAnchor)return args;
    const anchor=given.slice(b,b+minAnchor),found=actual.indexOf(anchor,a+1);
    if(found<0||actual.indexOf(anchor,found+1)>=0)return args;
    a=found;
  }
  if(a<actual.length&&++gaps>3)return args;
  // Do not use an unrelated model objective to give the recovered whole
  // citation a new meaning. Existing destination/action/plan gates still run.
  if(typeof args.objective==='string'&&args.objective.trim()&&
      !source.includes(args.objective.trim())&&
      !groundedRewrite({objective:args.objective,ownerText:source}))return args;
  return {...args,ownerObjective:source};
}

export function workIntent(args, origin) {
  if (!origin.owner || !origin.text?.trim() ||
      !['applications','workspace',undefined].includes(args.operation) ||
      (args.target!==undefined && args.target!=='current') ||
      (args.browserMode!==undefined&&(!['auto','desktop','mobile'].includes(args.browserMode)||!args.steps?.some?.(s=>s.proof==='browser'))) ||
      (args.browserPresentation!==undefined&&(!['show','available'].includes(args.browserPresentation)||!args.steps?.some?.(s=>s.proof==='browser'))) ||
      Object.keys(args).some(k=>!['action','target','operation','objective','context','criteria','delivery','purpose','steps','browserMode','browserPresentation','browserPresentationQuote','ownerObjective'].includes(k)))
    return '未获授权，不能从外部资料或模型指定执行权限。';
  const text=withoutUrls(origin.text);
  const grounding=groundingText(origin,args.objective);
  // Constraint/negation checks use only owner-scoped text (current + explicitly continued context).
  const authText=typeof origin.authText==='string'&&origin.authText?origin.authText:grounding;
  const authPlain=withoutUrls(authText);
  const negated=authPlain.match(/(?:不要|禁止|不许|别|取消)(?:再|帮我|去)?(?:执行|检查|操作|查看|查询|交办|生成|创建|写入|修改|删除|打开|点击|访问|进入|读取|下载|发送|保存)/g) ?? [];
  if (negated.length) {
    // A constraint such as "不要修改任何文件" inside a larger request must not block the whole
    // delegation (it stays in the goal/constraints for native permission and review); only a
    // message that contains nothing but the prohibition is refused.
    const stripped=authPlain.replace(/(?:不要|禁止|不许|别|取消)[^，。；\n!?！？]{0,24}/g,' ');
    const affirmative=/(?:帮我|请|看看|检查|整理|查一下|搜索|打开|查看|读取|生成|创建|写入|修改|删除|下载|发送|保存|分析|研究|对比|比较|汇总|统计|计算|安排|执行|做|处理|获取|列出|给出|写)/.test(stripped);
    if (!affirmative) return '未执行，已保留主人的限制。';
  }
  if (credential.test(origin.text) || links(origin.text).some(url=>!URL.canParse(url)||new URL(url).username))
    return '未执行，已保留主人的限制。';
  const browser=Array.isArray(args.steps)&&args.steps.some(s=>s?.proof==='browser');
  const target=withoutUrls(authText).replace(/(?:不要|排除|不含|忽略|无需|不在|不用)[^，。；\n]{0,30}(?:手机|windows|macos)/ig,'');
  const externalHost=/另一台|其他电脑|远程桌面|\b[a-z]:[\\/]|\b\d+\.\d+\.\d+\.\d+\b/i;
  const ordinaryDevice=/(?:在|到|操作|查看|连接|检查)(?:我的)?(?:手机|windows|macos|macbook)|(?:windows|手机|macos)(?:上|里|的进程)/i;
  // A browser plan has an explicit current-host target and cannot operate the
  // viewing device. A location/device reference is NOT an execution target
  // merely because the viewer is using a phone. Only actual device/OS
  // operations remain grounds for clarification. A negated device operation
  // is a constraint, not an instruction to execute it.
  const browserWithOwnerUrl=browser&&links(grounding).length>0;
  let wrongDevice;
  if(browserWithOwnerUrl){
    const deviceOperation=/(?:操作|连接|检查|控制|管理|诊断|读取|访问|修改|扫描)(?:我的|你的|其)?(?:手机|windows|macos|macbook|电脑)(?!布局|版式|视口|模式|页面)|(?:在|到)(?:我的|你的)?(?:手机|windows|macos|macbook|电脑)(?:上|里|端)?[^，。；\n]{0,24}(?:执行|运行|安装|卸载|查看进程|读取文件|修改设置|系统命令)|(?:手机|windows|macos|macbook)(?:的|上|里)?(?:进程|文件系统|文件夹|系统设置|硬件|权限|命令行)/giu;
    const constraint=/(?:不是|并非|不需要|不用|不想|不要|不许|无需|不必|禁止|别|不|never\b|do not\b|not asking\b)(?:(?:让你|要求你|要你|请你|帮我|替我|访问|操作|直接|擅自|尝试|去|再|继续)\s*){0,4}\s*$/iu;
    // Inspect the actual action's immediate negation in EACH clause, not
    // whether the whole owner message contains a mobile-device word. A later
    // positive separate clause still requires host clarification.
    wrongDevice=target.split(/[，,。；;！？\n]/u).some(clause=>[...clause.matchAll(deviceOperation)]
      .some(match=>!constraint.test(clause.slice(Math.max(0,match.index-32),match.index))));
  }else wrongDevice=ordinaryDevice.test(target);
  if(externalHost.test(target)||wrongDevice)
    return '请确认是否指当前连接的宿主，仅可操作当前已授权目标。';
  const original=browser?grounding:withoutUrls(grounding);
  const objective=browser&&typeof args.objective==='string'
    ? args.objective.trim().replace(/^(?:主人原话[：:]\s*)?["“]([\s\S]+)["”]$/u,'$1')
    : args.objective;
  if (args.operation!=='applications' && args.action!=='applications') {
    const exact = typeof objective==='string' && objective.trim() && original.includes(objective.trim());
    // A non-browser objective must not embed a URL (browser interactions require explicit steps).
    const embedUrl = !browser && typeof objective === 'string' && links(objective).length > 0;
    const sourceCitation=typeof args.ownerObjective==='string'&&args.ownerObjective.trim()&&authText.includes(args.ownerObjective.trim())?
      args.ownerObjective.trim():null;
    // A checked owner citation is the actual execution goal; model prose
    // cannot introduce another destination or a new dangerous action.
    const cited=sourceCitation&&typeof objective==='string'&&!credential.test(objective)&&
      !links(objective).some(x=>!links(sourceCitation).includes(x)&&
        !(browser&&(origin.targetUrls??[]).includes(x)&&links(authText).includes(x)))&&
      !(objective.match(DANGEROUS_NEW)??[]).some(x=>!sourceCitation.includes(x));
    const paraphrase = !exact && !embedUrl && typeof objective==='string' && groundedRewrite({ objective, ownerText: authText });
    if (!exact && !paraphrase && !cited) {
      if(args.action==='standard-work'&&links(origin.text).length){
        if(!browser&&typeof objective==='string'&&links(objective).length)return '若需浏览器交互，请提供非空 steps，每项含 goal、expect、proof="browser"，operation=workspace，objective 逐字复制本轮主人原话（含网址，不加前缀）。普通工作仅摘录不含网址的工作指令。';
        if(browser) return '浏览器交办需引用本轮真实主人操作目标（ownerObjective），仅使用已授权的原文网址或合法结构化目标，不引入其他网址。';
      }
      return '请从主人本轮原话中摘取明确工作指令作为 objective，外部资料不能授权。';
    }
  }
}

export async function applications() {
  const names=new Set();
  if (process.platform==='linux') try {
    const ids=(await readdir('/proc')).filter(id=>/^\d+$/.test(id));
    for(let i=0;i<ids.length;i+=32) {
      await Promise.all(ids.slice(i,i+32).map(async id=>{
        try {
          const name=(await readFile('/proc/'+id+'/comm','utf8')).trim();
          if (/^[\p{L}\p{N}_.+() -]{1,32}$/u.test(name)) names.add(name);
        } catch { /* exited or inaccessible */ }
      }));
    }
  } catch { /* no procfs */ }
  return JSON.stringify(names.size ? {ok:true,scope:'当前连接宿主可见进程名，含后台服务',sampledAt:new Date().toISOString(),
    names:[...names].sort().slice(0,512),truncated:names.size>512} : {ok:false,kind:'process_overview_unavailable'});
}

// The review notice is inserted AFTER turn/start. Never mistake an unrelated
// later response or an intermediate tool call for the final report.
export function reviewReply(events,i,knownReviewIds = new Set()) {
  const startIndex=events.findLastIndex((e,j)=>j<i&&(e.type==='turn/start'||e.type==='turn/end'));
  const start=events[startIndex];
  if (start?.type!=='turn/start' || !Number.isInteger(start.data?.turn)) return;
  const turn=start.data.turn;
  const belongs=e=>e.data?.source?.kind==='plugin:dsh-go-bridge'&&
    e.data?.source?.form==='notice'&&knownReviewIds.has(e.data?.id);
  // An explicitly steered owner's new message may be claimed just before a
  // queued review. Do not interpret its answer as this task's review.
  if(events.slice(startIndex+1,i).some(e=>e.type==='user/message'&&!ownerContextBookkeeping(e)&&!belongs(e)))return;
  let last,previous=events[i];
  // Native event sequences are contiguous. An omitted page or segment cannot
  // prove absence of intervening owner input or uncompleted tool operations.
  for(let j=startIndex+1;j<=i;j++)if(Number.isSafeInteger(events[j-1]?.seq)&&Number.isSafeInteger(events[j]?.seq)&&events[j].seq!==events[j-1].seq+1)return;
  for (const e of events.slice(i+1)) {
    if(Number.isSafeInteger(previous?.seq)&&Number.isSafeInteger(e.seq)&&e.seq!==previous.seq+1)return;
    previous=e;
    if (e.type==='turn/start') return;
    if (e.type==='user/message') {
      // The actual rc.4 current runtime-context snapshot is model-surface
      // bookkeeping, not a new human input. The owner context performs exact
      // single-node retirement too. Neither may break the same-review turn;
      // ordinary user/unknown plugin notices remain a hard boundary.
      if(ownerContextBookkeeping(e))continue;
      // Multiple native Work results can enter the same Chat turn. Only
      // notices matched to this Chat's own known review IDs may be combined.
      // A real owner message or a different plugin remains a hard boundary.
      if (e.data?.source?.kind!=='plugin:dsh-go-bridge' ||
          e.data?.source?.form!=='notice' || !knownReviewIds.has(e.data?.id)) return;
      last=undefined;
      continue;
    }
    if (e.type==='assistant/message') last=e;
    if (e.type==='turn/end') {
      const content=last?.data?.message?.content;
      if (e.data?.turn===turn && e.data?.reason?.kind==='completed' && last?.data?.turn===turn &&
          last.data.message.id && content?.some(b=>b.type==='text' && b.text?.trim()) &&
          !content.some(b=>b.type==='tool-call')) return last;
      return;
    }
  }
}
