# Chat 主控后端专项 B 增量契约与验证（d/chat-control-native）

> 基线：`d/zy-ideas-opportunity @ 38c207be983a4e21511d42bfa9cdfaa1b101ee13`（Ideas 二审收尾冻结 SHA；保持冻结未改）。
> 分支：`d/chat-control-native`（独立工作树 `zy-core-d-01/chat-control`），本文件对应 GPT 首轮联合源码审查（#133 comment 8128399125）后的集中修复。
> 范围：仅 `runtime/bridge/dsh-go-bridge/lib/companion/*`、`lib/muse-tasks.js`、`lib/zy-life/{service,work-adapter}.js`、`lib/index.js`、测试与本文件。未改 Codex/E/`main`/正式 3081/3080；未打包/部署；**未新增真实模型调用/付费授权**；未启用自动探索。

## 1. 本轮审查修正（D 侧 4 项）

### 1.1 现场 P0：复核回报被 Chat/Work 模型路线不一致阻断
根因：`createReview` 总用 Chat 当前模型 `agent.model.current()` 申请 `budget.review(taskId, selection)`；实际任务用的是另一条已授权路线（如 custom-go vs AMD/Muse），`budget.review` 返回 unauthorized → `blocked`，原 Chat 无送达。现改为**确定性原生执行回执优先**：
1. **确定性回执（不额外发模型）**：`appliedIdea…` 无关；`control-review.js deriveReceiptState` 对**已验证计划**（plan.stopReason=verified → state `verified`）、**短完整回执**（≤600 字且未截断 → state `completed`）、**失败**（state `failed`）、**无回执**（state `incomplete`）直接生成回执。通过宿主原生 `appendPluginRecord(agent.session, 'plugin:dsh-go-bridge/task-receipt', data)`（驱动 `profileContext.installAnchor` + `createRequire` 解析 `@deepseek-ai/dsh-session(-store)`，与 recall-engine 同一宿主包解析方式；测试可注入 `zyTaskReceiptWriter`）**追加到原 Chat 会话日志**——真实、持久、同 owner/同 Chat 的执行回执事件，**不是模型回答、不伪装成 assistant 消息、不触发模型 turn**。
2. **复杂结果**（长回执/截断/含数值计算 `calculationHint` 等）：仅当 **Chat 当前模型**被该任务的已授权预算允许（`budget.review(taskId, chatSelection)===true`）且模型未变、Chat 仍活跃时，才走既有原生复核（notice + assistant reply 确认送达）。若被拒/异常/模型变化：**不切换用户模型、不借用任务路线**（宿主不支持每次请求路由；记 `reviewBlockedReason`）→ 仍投递确定性回执 + 说明“未做模型复核”，state=`unverified`。
3. **稳定枚举 `reviewBlockedReason`**（`REVIEW_BLOCKED_REASONS`）：`chat_model_not_in_task_budget`、`review_budget_unavailable`、`model_changed_during_review`、`model_route_switch_unsupported`、`chat_inactive`、`native_receipt_unavailable`、`evidence_insufficient`；配套脱敏 `reviewBlockedMessage`。`delivered` 只在原生记录 append 成功（返回真实 seq）或既有复核的 assistant 回复事件确认后成立；**notice/pending 不算送达**。
4. **旧 blocked 行幂等对账**：`retryReviews/pendingReviewWorkSessions` 纳入 `review='blocked' && !receiptDelivered` 的行；Chat 重新可用时只补投确定性回执（不自动再发模型复核），已 delivered/已 receipt 行永不重复 append/不涨 stateSeq。Chat 离线、原生写入不可用时保留 blocked/pending（如实不伪称送达），待下次重试。
5. 测试 `runtime/tests/chat-control-review.test.mjs`（6 项）：简单 verified 零模型调用/零 budget.review、native record 数据与同 Chat 会话、幂等重放；现场模型不一致 complex → receipt + blockedReason、无 followup；模型允许时既有 review 仅一次且 notice≠delivered（assistant 事件才 delivered）；模型中途变化/预算异常/失败/plan 状态/incomplete/计算触发 complex/离线→重开/写入不可用→恢复对账/旧 blocked 行；stateSeq 覆盖 live/终态/投递与 timing/perf。

### 1.2 真实原生消息 ID、IntentEnvelope 与 stateSeq
- `control.js claim()`：`originChatMessageId` 取**真实 owner inbox `message.id`**（宿主 `MessageId` UUID；缺失时为 `null`，**不再用 hash 冒充**）；`rpcId` 的 SHA-256 单独保留为 `ownerEventRef / intent.ownerEventRef`（幂等/关联锚点）；`intent.currentEventId` = 原生 message id，`intent.ownerEventIds` = 最近真实原生消息 id（最多 8）。`origin.id`（rpc 摘要）继续仅用于内部 requestId/幂等/通知关联。
- `muse-tasks.js`：`sanitizeIntent` 接受消息 UUID（`[A-Za-z0-9_-]{8,80}`）+ `ownerEventRef`（hex 16-64）；仅受控任务（research/standardWork）落库 `originChatMessageId/ownerEventIds/ownerEventRef/intentRevision/intentTargets/createdAtMs/acceptedAtMs/stateSeq`；HTTP `parseSubmitRequest` 仍不可注入。
- `standardWork` 受理/重复回执 JSON 增：`taskId/sessionId/workSessionId/status/originChatMessageId/originEventRef/createdAtMs/acceptedAt/stateSeq`。
- 视图 `controlledViewExtras` 增：`originEventRef/createdAtMs/timing{receivedAt,acceptedAt,terminalAt,deliveredAt,createdToAcceptedMs,createdToTerminalMs,createdToDeliveredMs}`、`reviewMode/reviewBlockedReason/reviewBlockedMessage/receipt{state,verified,summary,stopReason,message}/receiptEventSeq/receiptEventType`、`terminalAt`；`deliveredMessageId` 仅在模型复核 assistant 事件确认后出现（确定性回执为 `null` + `receiptEventSeq`）。
- **`stateSeq` 覆盖真实 native 状态**：受理 accepted（写 acceptedAtMs）、prompt 失败、取消、browser 状态推进、zy_verify 通过、supplement、review pending/queued/blocked/unconfirmed/delivered/readmit，以及 **liveView 首次观察到的 native live 状态变化（running）与终态（completed/failed，写 terminalAtMs）**；观察写回改为 await 以保证本次 GET 返回一致序号；重复观察不涨。测试覆盖 accepted→running→completed→receipt delivered 及重放不涨。

### 1.3 引用 vs 授权（多网址/歧义/撤销/已结束/自然改写/第三方注入）
- `control-scope.js` 新增纯函数 `resolveOwnerTargets`：**只取最近的、30 分钟内**含 URL 的主人消息（不再从最近 4 条任意继承）；同轮多 URL 必须由主人序号明确（第一个/第2个/最后一个/倒数第二个），否则 `ambiguous`（不猜测）；**显式撤销**（算了/取消/撤销/不要了…）清空会话目标链并保留 `revokedAt`，后续短续办返回 `revoked`，直到主人给出新 URL；**已消费目标**（standardWork/research 派发即标记 consumed + `lastDispatchedAt`）不能被裸“打开/看看/继续”复活，需明确的重复动词（重新/再…/再来一次）；**裸代词/“继续”等没有动作动词**一律 `needsClarification`（不自动读/派活）；`read` 拒绝时返回 `reference_revoked / ambiguous_reference / reference_consumed / reference_expired / clarify_reference / private_context` 机器可读 kind。
- `control.js claim()`：组装 `authText`（当前 + 仅当明确续办允许时的近期 owner 上下文）、`ownerCorpus`（仅 TTL 内近期 owner 文本，用于记忆/搜索，不等于目标授权）、`continuationContextText`（仅 `allowPriorGrounding` 时）、`constraints`（从授权范围主人文本提取的“不要/只能/仅/限制…”句子，最多 5 条）；`intent.targetRefs` 带 `source/ownerMessageId`。
- `control-work.js`：`groundingText` 仅用 `authText/continuationContextText`；**自然改写**允许非逐字 `objective`，但须 `groundedRewrite`：不含主人文本外的新 URL/邮箱、不含主人未说过的危险动作词（删除/发送/支付/安装/提权/绕过…）、显著词元 ≥50% 且 ≥3 个落在授权范围主人文本；非浏览器 objective 内嵌 URL 仍要求 browser steps；约束句（如“不要修改任何文件”）不再阻断整次交办，仅当整段只有禁止而无肯定请求时才拒绝。`validatePlan` 的 URL/新目标校验改用 `targetUrls/authText`。
- 测试 `runtime/tests/chat-control-intent.test.mjs`（6 项）：序号选多网址/无序号歧义/越界序号；跨 session 隔离；跨轮撤销不复活、新 URL 重新授权；已消费目标（已派发/完成）不自动复活、重复动词可用；TTL 过期；自然改写成功、外部注入（工具文本/新 URL/危险动作）拒绝、约束提取；真实 tools/skills 库存测试另见 1.4。

### 1.4 plan proof 与 action scope 分离、真实能力目录/性能接线、Ideas/Goal standard Work
- **plan 工具范围**：`planTools(plan)` 仅对**浏览器计划**返回 `[zy_browser, zy_verify]`（继续专用 broker 隔离）；非浏览器计划返回 `null` → `submitPrompt` 不再调用 `tools.restrict`，**原生工具集（bash/技能/命令等）在原生 preset/权限/审批下保留**；`inScope` 转为边界校验：拒绝 `host/sandbox_permissions` 显式覆盖、非浏览器计划中的任何 browser 工具、非 owner URL 的 `web_fetch`、越出 cwd 或符号链接的 file_path/glob 路径；浏览器计划只允许 zy_browser + zy_verify 且 open 仅限 `plan.urls`。`control-plan` 的 proof 仅决定验收证据（zy_verify 的 refs 类型），不再是工具白名单。测试更新 `chat-dispatch.test.mjs`（bash 在非浏览器计划可用，越界/覆盖/browser 仍拒；浏览器计划同前）。
- **真实工具/技能注册表**：`control.js` 通过 `getService('tools'|'skills')`（`index.js` 注入 `ctx.get`）调用宿主 rc.4 接口：`tools.getAll(agent)` 得 ToolDefinition 名称/描述/host；`skills.list({scope:agent,cwd})` 得技能名称/描述/whenToUse；目录 `catalog.tools/skills = {registry:'available'|'unavailable', items[]}`，不倾倒全量 schema/正文；每个 inventory 项标 `availability.state='native-approval'`, `grantState:'native-policy'`, `costClass:'unknown'`（**不把服务/名称存在当已授权**）。按需详情：`capabilities{query:'skill:<name>'}` 经 `skills.get` 返回正文（≤4000 字，标记截断）；`query:'tool:<name>'` 经 `tools.get` 返回描述/参数（≤2000 字）。核心能力条目增加 `availability.state`：`native-allowed`（本地直接）/`native-approval`（天气/读页/记忆/原生 Work）/`budget-gated`（搜索/研究/标准 Work 预算路线）/`unavailable`；`search/read/research/standard-work/browser-work` 的 `costClass` 为 `unknown`（本地免费项为 `free`）。目录 `version` 随 live inventory 变化。
- **性能接真实事件**：`control-perf.js` 增 `sampleTaskRow(row)`/`summarizeTaskRows(rows)`，仅用真实行 `createdAtMs/acceptedAtMs/terminalAtMs/receiptDeliveredAtMs|deliveredAt`（后端不可观测 firstToken 时该阶段 n=0，不编造）；任务视图 `timing` 同源输出。允许现有无费用 fixture 验证（测试用真实标准 Work 流程生成行并汇总）。
- **Ideas/Goal native standard Work 路径**：`work-adapter.js` 依据真实路由声明能力：有 `standardWork` 时 `workMode='research+standard-native'`、支持 `files`，有 `browser.supports` 时支持 `browser`，`memory` 仍不支持；`preflightCapabilities({requiredCapabilities,targetUrls,description,title})` 在服务 `submitWork` **预检**调用（无占位/无原生请求）：不支持能力 `unsupported-capability`、浏览器缺主人目标 URL `browser-target-missing`、站点不在授权名单 `browser-site-not-allowed`、无标准路由 `standard-work-unavailable`，统一 `409 zy/work-capability-unavailable`（准确降级，不伪造结果）。
  - 路由：`requiredCapabilities` 含 `files`/`browser` → 调 `museTaskRoutes.standardWork`（`chat.sessionId`=已验证原 Chat、`scope='zy-life'`、`operation='workspace'`、目标含原生权限/审批提示；files 为原生 single-dispatch；browser 用 `validatePlan` 生成 `proof=browser` 计划且 urls 必须是主人/引用动态里的 http(s) URL）；其余仍 research。**继承 growthSnapshot**：`taskModel:{snapshot}` 传给 standardWork；`muse-tasks.submitNew/standardWork` 对 standardWork 也做 `routes` 覆盖、`maxTasks` 容量校验（先于 reserve/创建/prompt）、`applyApprovedSelection` 仅作用于该 standard Work 会话（不改变宿主默认或原 Chat 选模）；standardWork 拒绝返回结构化 `{ok:false,code}`（`muse/model-*` → 适配器 `zy/work-model-unavailable`；能力/预算/忙/取消/未确认分别映射 `zy/work-capability-unavailable|zy/work-budget-unavailable|zy/work-busy|zy/work-cancelled|zy/work-unconfirmed`），绝不静默改走 research/宿主默认模型。
  - `zy-life/service.js`：`workTargetUrlsForEntity` 汇总点子描述与引用动态的 source/evidence URL（≤6，存 `workLink.targetUrls` 并随派发/重试透传）；预检优先用适配器 `preflightCapabilities`，旧适配器退回 `unsupportedCapabilities`。
  - 测试 `runtime/tests/chat-standard-work-ideas.test.mjs`（5 项）：能力/preflight 降级、files/browser/research 路由与 growthSnapshot 继承、所有拒绝→typed error 不回退、服务端预检 409 无占位 + 允许站点真实派发、standardWork 快照应用到本会话/容量与路线在 reserve 前拒绝。

## 2. E 对接增量契约（可选字段，向后兼容）
- `GET /dsh-go/v1/muse/tasks[/:taskId]` 的受控任务（`research|standardWork`）新增：
  - 身份/顺序：`workSessionId`、`originChatMessageId`（**原生 owner 消息 UUID，可空**）、`ownerEventIds`（原生消息 id ≤8）、`originEventRef`（rpcId 的 SHA-256，仅关联锚点）、`intentRevision`、`createdAtMs`、`acceptedAt`、`stateSeq`（覆盖 accepted/live/terminal/review/delivery 的真实单调整数）、`terminalAt?`、`timing{...}`。
  - 状态：`controlState`（`submitted|accepted|running|waiting_user|verifying|completed|failed|stopped`）、`reviewState`（`waiting|pending|queued|unconfirmed|delivered|blocked|failed|null`）、`reviewMode`（`receipt|model|null`）、`reviewBlockedReason`（§1.1 枚举|null）、`reviewBlockedMessage?`、`receipt{state:'verified'|'completed'|'failed'|'unverified'|'incomplete',verified,summary,stopReason,message}?`、`receiptEventSeq?`、`receiptEventType?`、`deliveredMessageId?`（仅模型复核确认后）、`resultRef?{kind,workSessionId,receiptSeq,planStopReason}`。
  - 旧 `status/outcome/detail/pendingInput/native/receipt/control` 保持兼容；`control.mode` 仍按旧 wire 枚举 `analysis`，`control.executionMode` 为 `standard-work|analysis`，`control.review` 仍把 delivered 映射 queued，`control.reviewState` 为真实值。
- **原生回执事件（E 渲染依据）**：Chat 会话日志新增可忽略 plugin record：
  `type: 'plugin:dsh-go-bridge/task-receipt'`，`ignorable:true`，`seq` 为原生有序位置；`data`：
  `{v:1, kind:'task-receipt', reviewId:'rcpt-<taskId>', taskId, requestId, chatSessionId, originChatMessageId, reviewMode:'receipt', state:'verified|completed|failed|unverified|incomplete', verified:boolean, outcome, controlState, stopReason, summary, message, reviewBlockedReason?, reviewBlockedMessage?, reviewNote?, originStateSeq, at}`。
  E 可按 `reviewId`/`taskId` 幂等去重渲染为“执行回执”卡片（挂在 `originChatMessageId` 对应主人消息/活动区），**不得当作模型回答**；该事件不进入模型上下文。回执记录成功 append 即“原生已落盘送达”，`receiptEventSeq` 为真实 seq；复杂模型复核路径的送达仍以 notice 后 assistant 文本事件的 `deliveredMessageId` 确认。
- `POST /ideas/:id/to-work`／服务 `submitWork` 的 `workLink` 新增 `requiredCapabilities/proposalType/targetUrls/chatRequirement/chatDelivery`；目标视图/错误 `details.reason` 指示降级原因。
- `zy_read capabilities`：`catalog.tools/skills` 新结构、`catalog.capabilities[].availability.state`、`query` 支持 `skill:<name>`/`tool:<name>` 及能力 id；旧字段（model/scopeHost/browser/direct/applications/memory/http/search/work/research/remainingCalls/scope/catalog）保留。
- `standardWork` 受理/重复回执 JSON 新字段见 §1.2。

## 3. 验证（可复跑，无新增付费）
- 本轮新增/更新测试：`chat-control-native` **8/8**、`chat-control-intent` **6/6**、`chat-control-review` **6/6**、`chat-standard-work-ideas` **5/5**（共 25 项）。
- 全量相关回归（18 文件）：
  `node --test runtime/tests/chat-control-native.test.mjs runtime/tests/chat-control-intent.test.mjs runtime/tests/chat-control-review.test.mjs runtime/tests/chat-standard-work-ideas.test.mjs runtime/tests/muse-control.test.mjs runtime/tests/muse-check.test.mjs runtime/tests/muse-tasks-bridge.test.mjs runtime/tests/muse-isolation.test.mjs runtime/tests/muse-progress.test.mjs runtime/tests/chat-dispatch.test.mjs runtime/tests/chat-followup.test.mjs runtime/tests/chat-search.test.mjs runtime/tests/chat-relevance.test.mjs runtime/tests/zy-ideas.test.mjs runtime/tests/zy-life.test.mjs runtime/tests/companion-tool-boundary.test.mjs runtime/tests/companion-full-host-tools.test.mjs runtime/tests/companion-session-tools.test.mjs`
  → **180 tests：168 pass / 0 fail / 12 skipped**（跳过均为既有环境条件项；`companion-task-approval-engine` 因工作树无 `node_modules` 缺 `zod`、`plan-*` 需 `DSH_PREFIX` 未计入）。
- **0 真实模型调用、0 新增付费授权**；未启动/修改正式 3081/3080。
- 宿主 rc.4 接口以安装包源码核对：`ToolDefinition`/`ToolsService.getAll(scope)`、`SkillRegistry.list/get({scope,cwd})`、`appendPluginRecord(session, type, data)` 类型语法 `^plugin:[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$` 均匹配；未在真实付费任务上执行 `appendPluginRecord`（见 §4）。

## 4. 仍未验证 / 限制（如实）
1. **真实宿主/真机端到端未验**：未用真实 Work 任务验证 `appendPluginRecord` 写入与 E 渲染；未跑 20 条配对速度样本、6 类真实未知任务、App TLS/iPhone；`control-perf` 只验证了 fixture 真实行与纯函数，不含真实模型首 token（后端不可观测，n=0 不编造）。
2. **模型复核仍不能用任务冻结路线**：宿主无“不改变 Chat 选模的每次请求路由”接口；复杂结果在 Chat 模型不在任务授权预算时只回执 + `chat_model_not_in_task_budget`，不自动切用户模型/路线（符合要求但模型复核能力受限）。`model_route_switch_unsupported` 枚举保留未实际触发。
3. **标准 Work 的 Ideas 路径依赖原 Chat 活跃**：`standardWork` 需 `agents.get(chatSessionId)` 取得 owner cwd/native policy；原 Chat 离线时 files/browser 卡在派发阶段明确 409 `zy/work-capability-unavailable`（不伪造结果）。
4. **plan 工具范围放宽的安全含义**：非浏览器计划现在保留原生工具集（bash/技能等）在原生权限与审批下运行；`inScope` 仍拦 host/sandbox 覆盖、browser 工具、非主人 web_fetch、越界路径，但这是行为变化，需 GPT/联合复审确认安全边界；浏览器计划仍仅 broker。
5. **引用解析启发式**：动作动词/撤销/序号正则与自然改写 token 阈值为启发式；跨轮窗口 30 分钟/TTL 固定常量；已消费以“本会话曾派发”为准（不感知任务实际完成事件）。`constraints` 为句子级否定抽取，`targetRefs` 仅 url。
6. **工具/技能按需详情依赖宿主服务**：无 `getService`（如单测）时为 `registry:'unavailable'`；技能正文截断 4000 字、工具参数 2000 字；未列举全量 tool schema。
7. **未新增取消接口**；`supplement` 仍绑定该 Chat 最近任务；部分既有路由拒绝文本仍为中文串而非 typed JSON（未破坏旧调用方）。
8. **老任务行兼容**：历史行缺 `stateSeq/reviewMode/receiptEventSeq/originChatMessageId` 时按 null/0 输出；旧 `blocked` 行恢复只投确定性回执。

## 5. 复跑方式
```bash
cd zy-core-d-01/chat-control
node --test runtime/tests/chat-control-native.test.mjs runtime/tests/chat-control-intent.test.mjs \
  runtime/tests/chat-control-review.test.mjs runtime/tests/chat-standard-work-ideas.test.mjs \
  runtime/tests/muse-tasks-bridge.test.mjs runtime/tests/muse-control.test.mjs \
  runtime/tests/chat-dispatch.test.mjs runtime/tests/zy-ideas.test.mjs runtime/tests/zy-life.test.mjs
```
- 需外部运行时：`DSH_PREFIX=<隔离运行时> node --test runtime/tests/plan-*.test.mjs`；缺 `zod` 依赖测试需在安装依赖的环境运行。
- 性能配对（有额度时）：用真实 Chat/Work 事件时间戳或 `control-perf.js` 的 `createStageRecorder/summarizeSamples`（客户端首 token 由 E 采集）；`sampleTaskRow/summarizeTaskRows` 仅汇总本机真实任务行；未知成本单独计数；不得新增未授权付费。
- 回滚：本分支单一追加提交，revert 即可；新增字段全部可选增量。
