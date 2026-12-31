// Natural-language Work offer detection for the Chat tab.
//
// This is intentionally a conservative *suggestion*, not an authority: the
// UI always asks for confirmation before anything is dispatched, so a false
// positive can be kept in Chat and a false negative simply stays a chat.
// It never parses a task, calls a model, or creates a task itself.

/// Whether [raw] looks like a request to hand work to a Work session.
///
/// Explicit `工作：` / `work:` prefixes and the fixed progress query are
/// handled by the caller and do not need this helper.
bool museNaturalWorkIntent(String raw) {
  final text = raw.trim();
  if (text.isEmpty || text.startsWith('/')) return false;
  if (RegExp(
    r'^(你好|嗨|hi|hello|在吗|晚安|早上好|晚上好|谢谢|好的|嗯|哦|哈哈)[!！。.~～]*$',
    caseSensitive: false,
  ).hasMatch(text)) {
    return false;
  }
  // "帮我查一下…", "麻烦整理…", "可以修复…吗"
  final asked = RegExp(
    r'(帮我|请|麻烦|替我|给我|需要你|能不能|可以).{0,12}'
    r'(查|查一下|检查|核对|整理|调研|研究|修复|修一下|实现|写|生成|做|处理|跟进|确认|验证|测试|部署|发布|运行|执行|提交|汇总|分析|对比|比较|找|收集|准备|更新|改|优化|清理|安装|配置|同步|导出|导入|看)',
    caseSensitive: false,
  );
  if (asked.hasMatch(text)) return true;
  // Imperative at the start: "查一下…", "整理…", "修复…"
  final imperative = RegExp(
    r'^(查|查一下|检查|核对|整理|调研|研究|修复|实现|写|生成|做|处理|跟进|确认|验证|测试|部署|发布|运行|执行|提交|汇总|分析|对比|比较|找|收集|准备|更新|改|优化|清理|安装|配置|同步|导出|导入)'
    r'(一下|下|一个|一份|这个|那个|项目|代码|文件|数据|任务|问题|bug|进展)?',
    caseSensitive: false,
  );
  if (imperative.hasMatch(text)) return true;
  // English imperatives: "please check…", "can you fix…"
  final english = RegExp(
    r'^(please\s+)?(can you|could you|would you)?\s*'
    r'(check|fix|implement|write|create|research|investigate|review|test|deploy|run|execute|submit|summarize|analyze|compare|find|collect|prepare|update|optimize|clean|install|configure|sync|export|import)\b',
    caseSensitive: false,
  );
  return english.hasMatch(text);
}
