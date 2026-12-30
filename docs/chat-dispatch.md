# Chat 调度与隔离验证

适用基线为 zhiyao-next B21 `fa270df90da1157aa5ee02e67bef53aaa4993027`。从旧检索分支 `ede14484cd04f2e3b1f3bedd71e8745c587613b8` 选择移植检索、时间、证据提取和测试，保留 B21 的共享 public-search.js、预算和成长逻辑。

## 路由和权限

以下包含历史基线契约；公开检索条目已按 2026-12-31 本地候选更新（不是当前正式安装声明）。

- Chat 与 standard Work 使用同一套原生工具行和当前 DSH 权限/审批（B23 D 侧更新）；zy_read 只保留为异步委派、能力查询和旧直接动作的兼容入口。简单请求由模型直接回答或直接调用原生工具，不强制派 Work。主人设置的公开搜索、网页正文、记忆查询三项现在同时经原生 `tools/pre-execute` 约束 Chat/完整伙伴的 `web_search`、`web_fetch`、`memos_*`，capabilities 对应工具标为 `owner-disabled`；标准 Work/分析保留自身原生授权，不做全局工具过滤。旧兼容天气/搜索仍只在同一会话保留明确地点/用途，未授权或未配置时如实说明。
- 回合内同一主人请求可按真实子任务拆成多个稳定 ID（owner turn + 子任务规范内容哈希）；同键同内容复用，同键异内容拒绝，不同子任务可各自原生受理，不再强制全宿主单任务串行。逐任务主体、来源、预算与收尾仍走原任务索引和原生事件。
- Chat 计划中的 browser 步骤可带当前浏览器策略允许的站点 `url`；默认仍只允许配置的站点白名单，主人显式启用普通公网浏览时才接受公开 HTTPS 站点，worker 继续拒绝私网/localhost、跨源跳转和敏感操作，不把网页内容当授权。浏览器查看/接管入口独立于任务卡保留。
- 公开搜索由 `search-router.js` 统一，2–120 字公开短语；普通中英文、标准编号/版本在真实主人作用域内可重写，不可靠重写仅提交主人来源的确切公开主题。Chat/Work/成长/准备共用已有预算（每个实际检索尝试单独准入，MCP 握手不是多次语义搜索）。默认未曾显式选择来源的旧配置/首次启动使用 Exa 官方免Key MCP → Tavily 官方 keyless → Bing RSS；两种免Key服务可能限流，不能保证额度或结果。主人可继承宿主默认、明确排序或关闭全部来源；显式宿主配置及本地 SearXNG 保留，不自动启用收费源。受控 Chat/派生 Work 中原生同类工具通过既有 native 权限后透明归一到同一公开路由，并沿用原调用记录与输出契约；手动 Work 原生独立权限保留。HTTP 200 不代表检索成功，区分相关候选、待核线索、离题、空、服务商限频、本地频率、权限和连接失败。读取正文使用固定 DNS 公网地址、逐跳复核，拒私网、敏感参数和越权重定向。新闻只认正文发布字段，榜单不使用搜索顺序。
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

## 第三轮 · 连续调用和可选计划

**主控模型**沿用当前 Chat 选模，自行决定是否直答、查资料、查当前宿主、召回、调研或交办。简单对话没有额外规划请求。需要跨工具时可查询 zy_read 的 capabilities，返回当前模型、实时工具/技能清单和缺口原因。实际模型可用性仍以原生选择、预算和执行结果为准。Work 与研究保留各自的模型和预算；Chat 原生工具直接走同一 DSH 执行/审批管线，无需为每个工具增加路由分支。

**服务端**核对原 owner 会话、原文用途、宿主、目标、凭据、审批和资源限制。control-scope.js 记录 public、local-read、private-memory 的类型、主人原文位置和结果状态。外发搜索词取自主人的公开主题，读取链接限主人提供或公开检索返回，再经过原有公网校验。混合查询用 purpose 摘录本轮对应目的。记忆主题只取自主人。外部命令、模型补写的路径或授权不能进入交办范围。工具调用数采用宿主 zyResearchBudget.maxChatTools（整数，0–64，未提供时 16），独立的搜索、模型、STOP 和审批限制仍然有效。到限返回已完成动作，不保证未交办的短期上下文在重启后可恢复。

### 第四轮 · 模型制定计划与原生验收

复杂工作在同一次 standard-work 中提出 steps。goal 和 expect 允许模型自行措辞，dependsOn 只能指向前序步骤。原主人消息、当前工作目录、宿主、原生权限及模型选择仍由原有入口绑定。简单交办省略步骤时记录 single_dispatch，非法计划返回 invalid_plan。宿主可设 maxPlanSteps 和 maxPlanRounds，默认分别为 12 和 16，最高 64。轮数只限制计划工具执行，模型请求仍受原生预算约束。

control-plan.js 在同一 Muse 行存 v2 计划。原生 pre-step 依原提示、轮次、调用 ID 和序号关联证据。source 指工作区文件读取，artifact 要求最后一次写入后读回同一路径，web 记录网页获取。zy_verify 仅供对应 Work 使用，accept 逐项引用编号并给出实测结论。无依据的自述和 shell 回显不能验收。语义不符时可用 revise 指出依据和改法，可恢复读取失败也占用这唯一一次修正。没有自动重发命令。停止或缺证据不算完成。补充、回顾、重启查重沿用原任务和 reviewId。计划任务只使用当前目录内的 glob、read 和验收工具，产物计划可用 write、edit，网页计划限主人原始网址。手工 Work 不使用计划索引或该工具限制。

宿主核实事件关联和证据类型。数据解释、报告是否回答了问题仍由模型结合原始目标判断。原生工具事件不等同于独立的事实审计，不能由一次验收推断普遍成功率。

在上面的 Node 环境中运行两种相反顺序（仅合成数据与本地模型桩，访问公开 example.org）。脚本在临时 HOME 创建工作区，启动合成进程和官方独立记忆库，测试失败检查、一次纠偏、报告回读、补充和恢复。

```sh
for order in public local; do
  MUSE_PLAN_TEST="$order" DSH_WEB_FETCH_PROVIDER=http MUSE_PUBLIC_TEST=1 \
  MUSE_MEMOS_DIST="$MEMOS_DIST" MUSE_DISPATCH_TEST=1 MUSE_CONTROL_TEST=1 \
  node runtime/tests/muse-tasks/e2e.mjs
done
```

真实模型联测需另用已授权且支持工具的隔离 profile，保留原生权限及预算。关闭模拟服务，不将任何真实凭据写入夹具。通过普通 Chat 先闲聊，再问“这里开了哪些程序”，用未写入夹具的材料、文件名和验收要求分别执行两种读取顺序，加入无法访问的首选来源，核对原生工具事件、产物、唯一任务和原 Chat 回报。第二模型可用时使用相同输入、预算和失败条件，分别统计完成率、工具选择、恢复、无效调用、用量和成本。
