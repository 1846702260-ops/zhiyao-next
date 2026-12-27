# Chat 主控专项 A — 现场诊断与客户端修复（2026-12-28）

分支：`e/chat-experience-recovery`（独立工作树 `/home/zhiyao/AI工作区/dshzhiyao/chat-experience-recovery`）
基线：`95ecf1a5c703d630e849a9cc361c77173f247b59`（D 最新 Ideas 开发提交；未改其分支/规则）
范围：仅客户端 Chat 会话恢复、任务展示/锚点、发送路径缓存、设置页订阅与对应测试；未打包、未部署、未改 3081。

## 1. 3081 只读诊断（2026-12-28 01:00–02:44 现场）

读取范围：`~/.local/share/zy-ec012/dsh-home/dsh-go/muse-tasks.json`、`budget-live/budget.jsonl`、`sessions/.../session-e8b167bc-*.jsonl.zstd`（仅事件类型/模型/来源/时间戳，未读取无关聊天正文），以及本地 B22 同源源码与现有 probe 接口。未改任何 token/配置/会话，未重启 3081。

### 1.1 任务/回报状态
- 原 Chat 会话：`session-e8b167bc-dd44-40d8-87c2-7b3ab4b68f3a`。
- 01:15:48 `muse-iN5H28b6ehQbbPpmm893yG`（work `session-167192af-…`）：`completed`，browser `completed` `/links/5/1`，`review=blocked`。
- 01:29:08 `muse-_s-mVN9lGrzcVyIsW0WBdk`（work `session-2949c511-…`）：`completed`，browser `completed` `/links/5/1`，`review=blocked`。
- 01:43:57 `muse-gRZVW2ejWaDFkBZFb-aEOw`（work `session-c648a376-…`，task 记录 `browser.state=completed`、`seq=3`、`url=/forms/post`）：`completed`，`review=blocked`。
- 01:44–01:50 之后未产生任何新任务：两条“续说 / 中文链接”请求连 **task 记录都没有**（属于控制层/模型层拒绝或未派活，不是任务运行失败）。
- 三条任务均 `review=blocked`、`deliveredAt=null`，因此原 Chat 只收到“本轮已核实的只读结果：已接下任务，完成后会在这里汇报。”，后面没有最终回报。

### 1.2 review blocked 的直接原因（预算审计可证）
`~/.local/share/zy-ec012/budget-live/budget.jsonl`：
- 01:16:00.756 `review ok=false why=unauthorized_model`
- 01:29:19.365 `review ok=false why=unauthorized_model`
- 01:44:06.846 `review ok=false why=unauthorized_model`
- 对应 3 次 `reserve ok=true`。

任务记录的 `selection` 是授权路由 `antdigital-maas / deepseek-v4.1-flash-1214 / off`，但 `control-review.js` 在 Work 结束时取 `agent.model.current()`（**原 Chat 会话当前模型**）再过 `zyResearchBudget.review()`。会话事件显示原 Chat 在 12-27 晚被切到过：
- `custom-amd / DeepSeek-V4.1-Flash`（turn 18–23）
- `custom-go / deepseek-v4.1-flash`（turn 24、25、29、32…，01:15/01:43 时仍是它）
预算插件 `isAuthorizedSelection` 只认 `antdigital-maas / deepseek-v4.1-flash-1214`，于是 `review` 判 `unauthorized_model` → `blocked`。这是**服务端 bridge 的 review 闸门与 Chat 模型切换不一致**，客户端无法伪造回报。

### 1.3 与用户现象的对应
- “已接下但无实时打开浏览器”：任务确实执行（browser completed），但卡片只有在 `browser.active`（`agent/human/waiting_user`）时才给“打开浏览器”按钮；任务快速完成后 active=false，只剩已完成卡。且客户端只在 `running || 已有非终态 link` 时轮询，`已接下` 后 Chat turn 已结束、link 尚未建立时不再刷新 → 卡片/active 态到不了客户端，需再发消息触发。
- “续说网址/中文链接被拒”：01:44 之后无新 task 记录，属 (a) 未派活/控制层拒绝（未再查模型原始输出细节，无法进一步归因到具体拒绝分支）。
- “冷启历史消失，发一条消息才恢复”：客户端 `restore()` 读 prefs 后 `_restoreDshChat` 在连接为空/探测瞬态失败时直接 return 且不再重试；`ensureMuseChatSession` 在 projections 读取报错时会直接新建会话并覆盖旧 id。
- “Chat 主控能力退化”：至少部分由 Chat 会话被切到非授权 custom 模型后，任务回报 review 被 `blocked` 导致 Chat 只剩受理句；不排除该模型自身能力差异。
- “设置卡顿 / 首字延迟”：本轮仅做客户端代码级优化（会话/模型校验缓存、设置页全量 watch 收窄为 select），**未**在真机或 profile 模式实测帧时间/首字延迟，属未验项。

## 2. 本轮客户端修改

### 2.1 冷启动真正恢复（`muse_chat_session.dart` / `muse_chat.dart`）
- 新增 `restoreMuseChatSession()`：返回 `none/restored/transient/invalid/absent`；只读查询，不建会话。
- `ensureMuseChatSession()`：保存 id 存在时，探测失败/读取异常一律抛错，不再创建新 Chat 覆盖；`preserveSaved` 下永久失配也保留旧 id。仅在 Host 明确回答缺会话/非 Chat preset 后才允许（非 preserve 时）创建。
- `muse_chat.dart`：
  - 保存 id 存 `_pendingChatRestore`，连接就绪后才查；新建会话与恢复分离。
  - `_restorePendingChat` 单飞 + 连接/代际校验（`mux.generation` 变化即丢弃旧结果）；瞬态失败按 0.8s 起步、指数退避、最多 6 次重试；重连/回到前台重置计数。恢复成功后挂回同一 Chat 并刷新任务，不发送任何隐藏消息、不额外调用模型。
  - 永久失效（`invalid`）保留 prefs 原 id，页面提示用户自行点左上角新聊天。
  - 页面 dispose 取消 restore 定时器并清空缓存。

### 2.2 任务发现、锚点与展示（`muse_chat.dart` / `muse_tasks.dart`）
- 发送成功后进入 20s 有界的任务发现窗口；`_pollControl` 在 `running / 非终态任务 / 发现窗口 / 刚挂载或回前台的追赶窗口` 内刷新，不再等用户再发消息。
- 任务→Chat 锚点改为**持久化的真实用户消息 id**（`muse.work.anchors.v1.<hostKey>|<chatId>`，仅本端可靠映射）；不再用 `display.length` 当锚点，也不使用 Work `anchorSeq` 充当 Chat 位置。
- 无有效锚点的任务：活动/未完成任务固定在底部；已完成旧任务进顶部“任务记录”区（默认展开可折叠），不堆在对话末尾，不删除/伪造任务。
- 任务卡保持稳定 key=`T<taskId>`（含 host/chat scope），已完成卡保持原有不显示状态行行为不变（既有测试约定）。
- 未改 Work/Feed/Ideas/Goals 数据流与服务端接口。

### 2.3 发送路径与设置页性能（`muse_chat.dart` / `settings_screen.dart`）
- `_sendToChat`：同一连接代际 + 已确认的 Chat 会话下，跳过每次发送的 `ensureMuseChatSession`（不再重复 prefs+projections）；显式模型仅在代际/会话/模型偏好变化时重新 select；换连接、换会话、切 Host 即失效，不缓存权限/授权结果。
- `SettingsScreen`：`ref.watch(settingsProvider)` 全量监听改为 `select((s) => s.foldCompletedTurns)`；`SettingsOverview` 改为只 select `(hasApiKey, apiKey)`；未删除任何功能/主题/网络请求。

### 2.4 新增测试
`app/test/companion/chat_recovery_test.dart`：
1. 瞬态失败：`restore` 返回 transient 且在 `ensure` 报错后不创建新 Chat、prefs 保留原 id；
2. 永久失配：`invalid` 且 `preserveSaved` 不覆盖；
3. 冷启重试：projections 首次失败后经定时重试挂回同一 `persisted-chat`，无多余新建，能显示恢复的历史消息；
4. 状态枚举回归。

## 3. 验证结果
- `dart analyze`（改动 4 源文件 + 新测试）：No issues found。
- `flutter test --no-pub test/companion/muse_chat_session_test.dart`：6/6 通过。
- `muse_test.dart` + `muse_core_b_dispatch_test.dart` + `muse_chat_session_test.dart`：26/26 通过。
- `chat_recovery_test.dart`：4/4 通过。
- 环境说明：需清除代理环境变量（`http_proxy/https_proxy...`）、`DSH_TEST_FONT_DIR=/home/zhiyao/AI工作区/dshzhiyao/tools/test-fonts`、`PUB_CACHE=/home/zhiyao/AI工作区/dshzhiyao/tools/pub-cache`；独立工作树已离线 `flutter pub get`。
- **未验项**：iPhone 真机/公网 3081 实测、真实模型调用下的首字延迟与 Chat/Work 20 组配对、profile 模式帧时间、真实受控浏览器长任务接管/停止/恢复复验（3081 allowedOrigins/权限未动，需后续集中验收）。

## 4. 需要 D 侧的最小契约缺口
1. `muse/tasks` DTO 增加可选 `originChatMessageId`（原生 Chat 消息 id；versioned 字段）与 `createdAtMs`，用于新任务锚定原消息，替代客户端本地近似映射；缺此字段时客户端不会猜 raw index / 用 Work anchorSeq。
2. 受理事件推送或包含 `taskId` 的受理 notice（当前 notice 文案无 taskId），或在 `GET /dsh-go/v1/chat/events` 提供任务关联事件，避免依赖 2s 轮询。
3. `review=blocked` 建议带版本化 `reviewBlockedReason`（如 `unauthorized_model` / `session_chat_model_mismatch`），并明确是否允许在 Chat 模型非授权时改用任务原授权模型生成 review；当前 `unauthorized_model` 只落预算审计，客户端/用户看不到原因。
4. `control-review` 取 `agent.model.current()` 与任务 `selection` 的一致性：Chat 模型被切到 custom 后 review 永远 blocked，需要 D 侧产品/协议决策（拒绝时给 Chat 一条可读的系统说明，而不是静默缺失回报）。

## 5. 安全检查
- 未修改 3081 任何配置/token/权限/模型/会话/MemOS/域名/allowedOrigins；未重启、未打包、未部署；仅只读文件与只读查询。
- 诊断输出未记录 token/cookie/密码/无关聊天正文；文档仅保留 taskId/sessionId 前缀/时间/状态码。

## 6. 二轮评审后修正（2026-12-28 03:3x，回应 GPT #8128399125）
1. **正常发送/引用路径也传 `preserveSaved: true`**：`_sendToChat` 与 `_chatReference` 调用 `ensureMuseChatSession` 均保留旧 id，只有显式“新聊天”（drawer）会清 prefs 并递增 `_chatEpoch`；恢复结果回来时校验 `_chatEpoch`、`_pendingChatRestore` 与 `result.sessionId`，过期即丢弃；单飞期间重连/换代际标记 queued，旧结果结束后用新连接立即再恢复。新增真实发送入口测试：已保存 id 为非 Chat 会话时正常发送不创建新会话、prefs 不变。
2. **删除猜测式锚点**：移除 `_pendingAnchorId` 与“取最后气泡”的 `_latestUserAnchorId`；只接受服务端 `originChatMessageId` 且必须与当前对话真实消息 id 精确相等（`u:<id>`/`<id>`）才绑定，否则停在活动区/顶部“任务记录”；新增 D 侧可选字段解析：`originChatMessageId/stateSeq/controlState/reviewState/deliveredMessageId/reviewBlockedReason`（均为可选、旧 Host 兼容）。
3. **任务刷新单飞与单调合并**：`_refreshControlTasks` 单飞，期间请求排队并在结束后补一轮；`_mergeControlTask` 增加终态不可回退、`review=delivered` 不可回退、有 `stateSeq` 时按服务端序号单调；browser seq 保护仍保留。任务卡在 `review=blocked` 时显示“Chat 未收到最终回报（reason）”。
4. **busy 不丢后续消息**：`send()` 在 `busy/_probing` 时记录 `_sendQueued`，当前发送 `_finishSend()` 后自动重入同一发送路径；附件/普通/控制三条路径共用，不引入第二 Agent/队列。
5. **模型缓存**：显式模型与默认偏好分别缓存；偏好为空（跟随默认）时在同一代际首次使用会读取默认选择并校正会话旧显式选择，元数据读取失败不缓存；切代际/会话/偏好即失效。该场景的真实路由单测尚未补（属未验项）。
6. 回归：`dart analyze` 改动 4 文件 No issues；`chat_recovery_test`（5 项）+ `muse_chat_session_test` + `muse_core_b_dispatch_test` + `muse_test` 共 31 项全部通过。

## 7. 三轮联调接入（2026-12-28 03:5x，回应 GPT #8129027553）
按 D `529e86601d58a7d6787ee976d6f8cfaa8284d8c7` 的 `docs/chat-control-native-contract.md`（可选字段向后兼容）接入：
1. **执行回执 DTO 与原生事件合并**：
   - `MuseTaskReceipt` + 解析 DTO `receipt{state,verified,summary,message,stopReason}`、`reviewMode/reviewBlockedReason/reviewBlockedMessage/receiptEventSeq/createdAtMs`。
   - 读取 Chat 会话事件里 `plugin:dsh-go-bridge/task-receipt`（`UnknownEvent.rawData`，`v=1 kind=task-receipt`），按 `taskId`/`reviewId` 与任务 DTO 合并为同一张卡；`withReceiptEvent` 幂等，旧 `eventSeq` 不覆盖新回执，旧事件不会盖掉带 receiptEventSeq 的现有回执。
   - 任务终态后若 `receiptEventSeq == null && reviewState != 'delivered'`，保留 45s 有界回执/复核观察窗口（`_settleDeadlines`），期间继续 2s 刷新；收到回执或 delivered 即停。
2. **回执展示（不伪造 assistant 消息）**：
   - 控制任务卡展示 `receipt.summary/message` 实际结果文本与核实级别：`已核验执行回执（原生回传，非模型复核）`；`failed` 明确“执行失败回执（失败不是成功）”；`incomplete` 标“回执不完整，未完成核验”；`reviewMode=model` 且 `reviewState=delivered` 才显示“已模型复核并送达原对话”；有 `reviewBlockedReason` 时附“未做模型复核（reason）”。不向对话列表注入 assistant 气泡。
3. **模型路由校验函数与测试**：
   - 抽出 `reconcileMuseChatModel(client, sessionId, explicit, {selectModel})`：显式选模直接应用；跟随默认时读取 Host 默认选择并校正会话旧显式 pin；元数据读取失败返回 false（不缓存，下次重试）。
   - 单测覆盖：显式选择、切回默认校正旧显式、已在默认不重复请求、同代际 Host 外部变化时遵循用户显式偏好、元数据失败不缓存不抛出。
4. **测试结果**：
   - `dart analyze` 改动 4 文件：No issues found。
   - `chat_recovery_test`（7 项，新增模型路由 + 回执解析幂等 + 回执/失败卡展示）+ `muse_chat_session_test` + `muse_core_b_dispatch_test` + `muse_test` + `ux_polish_chat_model_test`：**36/36 通过**。
   - 既有旧端 legacy 路径测试随 `muse_test`/`muse_core_b_dispatch_test` 通过。
5. **仍未验/未补（如实）**：
   - 连续发送排队/附件跨 Host/Chat 隔离的专门 widget 测试、断线恢复专项测试、`reconcileMuseChatModel` 通过真实 DshGo 路由（非注入 selectModel）的集成测试未补；
   - 真实隔离 TLS / 真实原生 `task-receipt` 事件端到端（需 D 定稿部署或隔离宿主）未执行，本轮 3081 未改、无真实模型调用；D accepted 事件推送仍未提供，继续用列表轮询 + 有界观察兜底。

## 8. 最终客户端联调闭环（2026-12-28 04:4x，回应 #8129660789）
- **E 最终提交**：`c858566fe`（前序 `b686845b9`）。
- **D 基准**：`ae2990b2e3ce628b69fe1aba79c70b685eb4252c`；临时联测分支 `tmp/chat-e2e-merge` 合入 E，合并 SHA `d87b23d3196f7362db5cea551eb90101924ab6de`（无冲突，未推送、未部署、未改 D/Codex/main/3081）。
- **真实隔离宿主**（端口 3092，独立 DSH_HOME/overlay，真实 rc.4）：`model` 探针生成真实 `plugin:dsh-go-bridge/task-receipt`，`seq=3`，含 verification/plan/resultRef；实际 `DshConnection.login` + `DshClient.watch` 经 WebSocket 订阅收到该事件。
- **真实隔离 API 模型路由**：`reconcileMuseChatModel` 经真实 `/models`、`chat/model`、projections 验证 显式→默认→外部变更纠正→重连后有效默认 全为 true（`model-route-result.json`）。
- **Chat UI**：用真实 WS 捕获事件驱动 `MuseChat` 实际控件树，卡片按 `originChatMessageId` 锚定在用户消息后，显示真实摘要/已核验回执/Work 详情；不伪造 assistant 消息（截图 `chat-real-receipt-ui.png`）。
- **代码增量**：解析 `verification/plan.steps/resultRef/recoveredFromNativeLog`；`plugin:dsh-go-bridge/task-receipt` 到达触发 ChatState 发布并即时刷新任务/回执；DTO 旧读数不抹掉已收到回执；模型复核 delivered 不被后到确定性回执覆盖；队列改为 `_QueuedSend` 发件快照（跨 Host/Chat/代际不转发、不自动重发）。
- **回归**：`dart analyze` 改动文件无问题；9 个测试文件 **61 passed / 1 skipped**。
- **未验**：真机/真实模型 20 组配对、设置页 profile 帧级定量对照、真实隔离 Chromium 长任务接管全流程；详见证据目录 `/home/zhiyao/AI工作区/dshzhiyao/chat-e2e-evidence/REPORT.md`。
