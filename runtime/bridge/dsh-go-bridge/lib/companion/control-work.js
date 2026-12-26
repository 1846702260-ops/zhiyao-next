// Chat never receives a shell. This policy can only further restrict a
// dedicated native Work session, and always delegates approval to DSH.
export const appNames = 'ps -e -o comm=';
export function workIntent(args, origin) {
  if (!origin.owner || origin.external || !['applications','workspace'].includes(args.operation) ||
      args.target !== 'current' || Object.keys(args).some(k=>!['action','target','operation','objective','context','criteria'].includes(k)))
    return '未获授权，不能从外部资料或模型指定执行权限。';
  const text=origin.text;
  if (/不要|禁止|不许|别执行|取消|凭据|密码|令牌|密钥|环境变量|命令行参数|secret|token/i.test(text))
    return '未执行，已保留主人的限制。';
  if (/windows|微软|另一台|手机|macbook|macos|远程桌面|其他电脑|[a-z]:[\\/]|\b\d+\.\d+\.\d+\.\d+\b/i.test(text) ||
      !/当前|本机|这台|已连接|mint|小主机|current host/i.test(text) ||
      (/mint|小主机/i.test(text) && process.platform!=='linux'))
    return '请确认是否指当前连接的宿主，仅可操作当前已授权目标。';
  if (args.operation==='applications' && !/进程|应用|程序|软件|process|apps/i.test(text))
    return '请确认是否要查看当前宿主运行中的应用。';
  if (args.operation==='workspace' && !/文件|代码|项目|工作区|目录|命令|运行测试|仓库|workspace|project/i.test(text))
    return '请确认当前工作区需要执行的任务。';
  if (/https?:|[\r\n]|[\w-]{32}/i.test(text) || text.length>800) return '请单独说明本机任务，不含外部资料或敏感内容。';
}
export function workToolAllowed(row,exec) {
  if (!row) return true;
  const args=exec.arguments;
  if (exec.host!==undefined || !args || (args.sandbox_permissions && args.sandbox_permissions!=='read-only') || args?.workdir ||
      args?.host || args?.hostId || args?.targetHost) return false;
  if (row.operation==='applications')
    return exec.name==='bash' && args?.command===appNames &&
      Object.keys(args).every(k=>['description','command','timeout_ms'].includes(k));
  return ['read','glob','grep','edit','write','apply_patch','bash'].includes(exec.name);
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
