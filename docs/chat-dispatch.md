# Chat 调度与隔离验证

适用基线为 zhiyao-next B21 `fa270df90da1157aa5ee02e67bef53aaa4993027`。从旧检索分支 `ede14484cd04f2e3b1f3bedd71e8745c587613b8` 选择移植检索、时间、证据提取和测试，保留 B21 的共享 public-search.js、预算和成长逻辑。

## 路由和权限

- Chat 仅暴露 zy_read。直接计算、环境、时钟、天气、网页与搜索不创建 Work。天气只在同一会话保留明确地点，无地点且无法消歧时询问。HTTP 从 DSH 已注册的 http provider 获取，保留其 DNS、IP 和跳转策略，不改全局默认。
- 公开搜索按宿主预算，默认关键词 2–32 字。配置 ZY_SEARXNG_URL 且准入策略明确授权 searxng 时优先使用，每次请求和 Bing 回退分别准入。未运行或未授权的服务不计作已部署。新闻只认读到的原文日期，榜单不使用搜索顺序。
- memory-search 只调用官方 memos_search，沿用 Agent 的 profile、工作区和会话。只返回相关证据，最多三条，每条 300 字。官方硬删除无墓碑，查无结果不推断是否曾删除。没有独立存储，不更改自动召回。
- applications 直接列出已连接 Linux 宿主 /proc 可见的进程名称，包含后台服务。最多 512 个去重名称，不读命令参数、环境或用户文件。其他平台或无法读取时明确报告不可用。旧 applications 交办也在这里直查。
- research 继续使用 zy-analysis 和独立模型。standard-work 仅接受原 owner 本轮指令，目标摘录须出自原文，交给原生执行器的内容只取主人原话，不接受外部工具返回值或模型补写的授权。由宿主创建 standard 会话，核对 agent.id、sessionId、工作区、原生模型与预算。在创建后和提交前核对只读或工作区写入沙箱及 ask 审批。没有为 Chat 增加命令工具。手工 Work 执行工具无需查询 Muse 索引。
- 保留任务索引和原生提示 ID，未知受理不重发。回报必须匹配原 Chat 通知 ID 与同一轮完成的最终助手消息。B21 HTTP v1 的 control.mode 和 review 为封闭枚举，保留原格式，真实执行类型、投递状态读取 control.executionMode 与 control.reviewState。未放开 HTTP 提交或 Chat peer 工具。

## 验证

Node 24，DSH_PREFIX 指向补丁版 DSH 安装前缀。MUSE_MEMOS_DIST 仅指向官方插件的 dist 代码目录。不要指向用户记忆数据。隔离脚本创建独立 HOME、回环临时端口和合成模型。MUSE_PUBLIC_TEST 会访问公开网站，结果随网络和时间变化。

```sh
node --test --test-concurrency=2 runtime/tests/{chat-dispatch,chat-search,chat-relevance,chat-followup,muse-*,zy-life,bridge-package}.test.mjs
node runtime/tests/muse-tasks/e2e.mjs
MUSE_CONTROL_TEST=1 node runtime/tests/muse-tasks/e2e.mjs
for provider in http deepseek-fetch-api; do
  DSH_WEB_FETCH_PROVIDER="$provider" MUSE_MEMOS_DIST="$MEMOS_DIST" MUSE_DISPATCH_TEST=1 MUSE_PUBLIC_TEST=1 MUSE_CONTROL_TEST=1 node runtime/tests/muse-tasks/e2e.mjs
done
```

这些测试验证认证 session/prompt、真实工具与去重回报。合成模型的选路不能代替真实模型自由对话验收，未覆盖 iPhone 真机。没有对正式 3080、3081 部署或修改。

隔离测试启动 zyScopeTest 进程，并在任务索引路径临时创建目录，验证手工会话仍可执行。手工和交办各自在合成工作区通过 bash 读写文件，调用官方 memos_search，收到越权请求时通过原生事件流拒绝。仅默认 http 组调用 standard 的 web_fetch，以免调用付费 provider。两组均通过 Chat 和研究的受控 HTTP 通道读取公开网页。
