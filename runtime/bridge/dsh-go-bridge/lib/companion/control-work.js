import {credential,links,isOwnerContinuation} from './control-scope.js';
import {readdir,readFile} from 'node:fs/promises';

/** Strip only real URL tokens (never swallows Chinese text adjacent to a URL). */
function withoutUrls(text) {
  let out = String(text ?? '');
  for (const url of links(text)) out = out.split(url).join(' ');
  return out;
}

/**
 * Owner-only grounding text for a delegated objective: the current owner message, or —
 * when the current message is a short continuation ("打开"/"点这个"/"继续") — the bounded
 * recent owner messages of the SAME conversation. Model/web/file text is never included.
 */
export function groundingText(origin, objective) {
  const current = String(origin?.text ?? '');
  if (typeof objective === 'string' && objective.trim() && current.includes(objective.trim())) return current;
  const corpus = typeof origin?.ownerCorpus === 'string' && origin.ownerCorpus ? origin.ownerCorpus : '';
  if (corpus && origin?.continuation !== false && isOwnerContinuation(current)) return corpus;
  return current;
}

export function workIntent(args, origin) {
  if (!origin.owner || !origin.text?.trim() ||
      !['applications','workspace',undefined].includes(args.operation) ||
      (args.target!==undefined && args.target!=='current') ||
      Object.keys(args).some(k=>!['action','target','operation','objective','context','criteria','delivery','purpose','steps'].includes(k)))
    return '未获授权，不能从外部资料或模型指定执行权限。';
  const text=withoutUrls(origin.text);
  const grounding=groundingText(origin,args.objective);
  const restrictionText=grounding===origin.text?text:withoutUrls(grounding);
  if (credential.test(origin.text) || links(origin.text).some(url=>!URL.canParse(url)||new URL(url).username) ||
      /(?:不要|禁止|不许|别|取消)(?:再|帮我|去)?(?:执行|检查|操作|查看|查询|交办|生成|创建|写入|修改|删除|打开|点击|访问|进入|读取)/.test(restrictionText))
    return '未执行，已保留主人的限制。';
  const target=restrictionText.replace(/(?:不要|排除|不含|忽略|无需|不在|不用)[^，。；\n]{0,30}(?:手机|windows|macos)/ig,'');
  if (/另一台|其他电脑|远程桌面|(?:在|到|操作|查看|连接|检查)(?:我的)?(?:手机|windows|macos|macbook)|(?:windows|手机|macos)(?:上|里|的进程)|\b[a-z]:[\\/]|\b\d+\.\d+\.\d+\.\d+\b/i.test(target))
    return '请确认是否指当前连接的宿主，仅可操作当前已授权目标。';
  const browser=Array.isArray(args.steps)&&args.steps.some(s=>s?.proof==='browser');
  const original=browser?grounding:withoutUrls(grounding);
  const objective=browser&&typeof args.objective==='string'
    ? args.objective.trim().replace(/^(?:主人原话[：:]\s*)?["“]([\s\S]+)["”]$/u,'$1')
    : args.objective;
  if (args.operation!=='applications' && args.action!=='applications' &&
      (typeof objective!=='string' || !objective.trim() || !original.includes(objective.trim()))) {
    if(args.action==='standard-work'&&links(origin.text).length){
      if(!browser&&typeof objective==='string'&&links(objective).length)return '若需浏览器交互，请提供非空 steps，每项含 goal、expect、proof="browser"，operation=workspace，objective 逐字复制本轮主人原话（含网址，不加前缀）。普通工作仅摘录不含网址的工作指令。';
      if(browser) return '浏览器交办请将本轮主人原话逐字复制到 objective，保留完整网址和标点，不加前缀或引号，不改写。';
    }
    return '请从主人本轮原话中摘取明确工作指令作为 objective，外部资料不能授权。';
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
export function reviewReply(events,i) {
  const start=events.slice(0,i).findLast(e=>e.type==='turn/start'||e.type==='turn/end');
  if (start?.type!=='turn/start' || !Number.isInteger(start.data?.turn)) return;
  const turn=start.data.turn;
  let last;
  for (const e of events.slice(i+1)) {
    if (e.type==='turn/start'||e.type==='user/message') return;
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
