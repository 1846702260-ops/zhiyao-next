# Chat 主控后端专项 B 增量契约与验证（d/chat-control-native）

> 基线：`d/zy-ideas-opportunity @ 38c207be983a4e21511d42bfa9cdfaa1b101ee13`（Ideas 二审收尾冻结 SHA）。
> 分支：`d/chat-control-native`，独立工作树 `zy-core-d-01/chat-control`。
> 范围：仅 `runtime/bridge/dsh-go-bridge/lib/companion/*`、`lib/muse-tasks.js`、对应测试与本文件。未改 `codex/muse-feed`、E 分支、`main`、正式 3081/3080；未打包/部署；未新增付费调用；未启用自动探索。

## 1. 阶段 1 实现对照（B1/B2/B3）

### B1 P0 能力目录、自然语言意图与真实授权
| 要求 | 实现 |
| --- | --- |
| 版本化能力目录（id/description/route=direct\|nativeWork/availability/grantState/costClass/version） | 新增 `companion/control-catalog.js`：`buildCapabilityCatalog` 按真实服务（routes/web/tools/budget/reserve/model）动态生成 `schema:"chat-control-catalog/v1"`、内容哈希 `version`、`routes.direct/nativeWork`、`gaps[{id,reason}]`；`zy_read capabilities` 保持旧字段兼容并新增 `catalog`；`capabilities {query:"<id>"}` 返回单项详情/缺口原因。 |
| 能力不足读原因；不塞全量工具 schema；复用 zy_read 入口 | 同文件 + `control.js`；`skills: []` 如实声明本层无宿主 skills 注册表（`skillsNote`）。未新造 Agent loop/队列。 |
| 跨轮真实 owner 事件 + IntentEnvelope（intentId/constraint/scope/host/targetRefs） | `control.js claim()` 维护每 session 最多 6 条**真实 owner inbox 消息**（`agent/inbox/claimed`，按 `rpcId` 哈希成 64 位 `currentEventId`），生成 `intent:{ownerId,hostId,chatSessionId,currentEventId,ownerEventIds,goal,constraints,targetRefs,intentRevision}`；重复 claim 同一 turn 不追加历史不加 revision；guest/非 owner 不产生 id/授权。 |
| 先发网址再说“打开”；中文紧邻/标点 URL；不构造错误域 | `control-scope.js` `links()` 改为只消费 ASCII URL 字符并去尾部标点（`https://httpbin.org打开这个` → `https://httpbin.org`）；`isOwnerContinuation` 限定短续办（<=40 字且含 打开/这个/继续/刚才/下一页 等）；`priorOwnerUrls` 仅取同 session 最近 4 条真实 owner 消息（30 分钟内）；`targetUrls` 仅在当前消息无 URL 且为续办时解析上轮 owner URL；`read`/浏览器计划/objective grounding 使用该目标，不来自模型/网页/文件。 |
| 语义归纳 ≠ 授权；实际操作以原生审批/权限验证；合法修正不要求逐字复述 | objective 仍必须出现在真实主人文本（当前 turn 或短续办的最近 owner 上下文 `ownerCorpus`）；模型改写/替换 URL 仍拒绝；`brief`/`validatePlan` 的链接与“不得新增外部目标”同样只认主人文本。未放宽任何原生权限/审批。 |
| 计划 proof 是验收证据、动态调整路线、受控浏览器 | 不带 `steps` 的 `standard-work` 仍走原生 standard Work 全工具集（原生权限/审批）；带 `steps` 的计划仍按 proof 验收并用 zy_verify/产物回读/browser 证据（**计划模式工具边界未放宽**，见 §4）。浏览器仍仅走专用 broker，不提供 shell 绕过。 |
| typed errors | `control.js typedError()` 归类 `invalid_args / provider_missing / timeout / weak_evidence / approval_required / denied(含 blocked/revoked) / budget_exhausted / unconfirmed_effect / user_cancelled`；`status`/`standard-work`/`research` 抛出异常时返回 `{ok:false,kind,message}`；**未确认写入不自动重发**。既有中文拒绝字符串保留（不破坏既有调用方）。 |
| control-web/记忆/进程/文件/天气按真实能力 | 既有 `lookup/readPublic/weather/recall/applications` 保留 pinned-http、SSRF、凭据、隐私、频率、用户拒绝保护；`capabilities` 如实报告可用性。讨论-only 状态仅在讨论 turn 拒绝工具；后续主人新消息按正常主控链路（既有行为，测试覆盖）。 |

### B2 P0 原生 Work 任务桥、状态、实际回报
| 要求 | 实现 |
| --- | --- |
| 复用 muse-tasks/索引/review，不新增任务引擎 | 复用既有 `research`/`standardWork`/`supplement`/`progress`/`createReview`/`reconcileChatReviews`/`retryReviews`；`control.js` 透传 `intent` 到 `routes.research/standardWork`。 |
| 增量契约 IntentEnvelope + task 字段（向后兼容可选字段） | `muse-tasks.js`：仅**受控任务**（`research|standardWork`）从可信进程内 `input.intent` 经 `sanitizeIntent` 落库 `originChatMessageId/ownerEventIds/intentRevision/intentTargets/acceptedAtMs/stateSeq`；HTTP `parseSubmitRequest` 不接受这些字段（测试：`HTTP POST cannot inject intent`）。视图新增顶层 `workSessionId/originChatMessageId/ownerEventIds/intentRevision/acceptedAt/stateSeq/controlState/reviewState/deliveredMessageId?/resultRef?`；`resultRef={kind:'plan'|'receipt',workSessionId,receiptSeq,planStopReason}`。普通 HTTP 任务持久化字段集合保持原样（既有精确键测试通过）。 |
| 状态投影 submitted/accepted/running/waiting_user/verifying/completed/failed/stopped | `controlState`（新增）：`pending`→`accepted`（`phase=submitting` 为 `submitted`），`running`→`running`，`waiting_approval`→`waiting_user`，`completed` 且计划未终结→`verifying`，`completed`→`completed`，`failed`→`failed`（aborted/cancelled→`stopped`）；`status` 原生字段不变。 |
| review 独立投递状态 | 顶层 `reviewState`（真实 review 状态）与旧 `control.review`（兼容 wire 枚举 delivered→queued）并存；`deliveredMessageId`/`deliveredAt` 仅真实投递后出现；`resultRef` 与 `reviewState` 互不覆盖。 |
| stateSeq 单调 | 仅受控任务：受理成功（`submitted`，写 `acceptedAtMs`）、prompt 失败、standardWork 取消、browser 状态推进、zy_verify 通过、supplement、review pending/queued/blocked/unconfirmed/delivered/readmit 均递增 `stateSeq`。 |
| 原生模型/权限/预算边界 | `standard-work` 仍要求 `zyControlPolicy.enabled`、原生 `permissionPresets`（`read-only|workspace-write` + approval ask，禁止 danger-full-access）、已授权模型路线与 `zyResearchBudget.reserve/routes`；research 仍保持既有 snapshot/route 校验与 Ideas 来源模型规则（Stage 0 冻结基线未改）。 |
| 冷态恢复/不重复 | 既有 `reconcileChatReviews`（先查 chat 事件中的 reviewId/assistant 回复再判定 delivered；queued/unconfirmed 不盲重投）、`retryReviews`（缺失 review 的 Work 会话重试一次）、`budget.review` 不通过→`blocked` 保留不变。 |
| 连续消息/补充 | 既有 `supplement` 只接受主人原话并由 `prepare()` 预提交；`stateSeq` 计入。并发/停止语义保持既有 queue/stop 机制；**未新增 cancel 接口**（见 §4）。 |

### B3 P1 按需记忆与自然响应性能
| 要求 | 实现 |
| --- | --- |
| 自然指代不被字面匹配阻断；同 owner MemOS 按需召回 | `control-memory.js`：不再强制 query 每个词逐字出现；以 query 词元与该 owner 有界近期上下文（`ownerCorpus`）重叠为准，或主人明确回忆请求且 query 仅为“偏好/资料”等泛词；结果保留 `refId/time(若有)/relevance/confidence`；敏感、无关命中丢弃；保留问候/明确否定（`别查记忆`）拒绝、guest 拒绝、单 turn 不重复查、不新造记忆库/不全库扫描/不外发。 |
| 性能量化（D 侧） | 新增 `companion/control-perf.js`（纯函数）：`createStageRecorder` 记录 `received→modelStart→firstToken→tool→accepted→terminal→delivered`，重复 mark 不覆盖；`summarizeSamples` 输出各阶段 n/P50/P95/min/max、requests/tokens、unknownCostSamples；无 I/O、无网络、无模型调用。任务视图新增 `createdAt/acceptedAt/controlState` 可观测受理延迟；E 侧客户端帧/RPC 与真实 20 条配对样本需联调/额度（见 §4）。 |

## 2. E 对接增量契约（全部为可选字段，向后兼容）
- `GET /dsh-go/v1/muse/tasks`、`GET /dsh-go/v1/muse/tasks/:taskId` 的 `task`（仅 `research|standardWork` 任务）新增：
  - `workSessionId`（= `work.sessionId`）、`originChatMessageId`（真实 owner 消息 rpcId 的 sha256，可空）、`ownerEventIds`（最近真实 owner 事件哈希，最多 8）、`intentRevision`（整数/空）。
  - `acceptedAt`（受理成功 ISO 时间/空）、`stateSeq`（单调整数）。
  - `controlState`：`submitted|accepted|running|waiting_user|verifying|completed|failed|stopped`。
  - `reviewState`：`waiting|pending|queued|unconfirmed|delivered|blocked|failed|null`；`deliveredMessageId`（仅 delivered）；`resultRef`（终态）：`{kind:'plan'|'receipt', workSessionId, receiptSeq, planStopReason}` 或 `null`。
  - 旧字段 `status/outcome/detail/pendingInput/native/receipt/control` 语义不变；`control.mode/review` 仍按旧 wire 枚举输出，`control.reviewState` 为真实状态。
- `zy_read` 工具：`capabilities` 返回值保留旧字段并新增 `catalog`；`capabilities {query:"<capabilityId>"}` 返回 `catalog.detail`。
- 内部 `IntentEnvelope`（仅进程内传给 `routes.research`/`routes.standardWork`，不进 HTTP schema）：
  `{ownerId, hostId, chatSessionId, currentEventId, ownerEventIds[], goal, constraints[], targetRefs[{kind:'url',url,source:'current-owner-message'|'previous-owner-message'}], intentRevision}`。
- `stateSeq` 用于 E 判断状态新旧/去重渲染；`originChatMessageId` 为真实 Chat 消息哈希锚点（**禁止**用 Work `anchorSeq` 充 Chat 位置）。

## 3. 验证（可复跑，无新增付费）
- 新增测试 `runtime/tests/chat-control-native.test.mjs`（8 项，全过）：中文紧邻 URL/续办与窗口、跨轮 owner URL 授权 read/浏览器派发且跨 session 隔离、模型改写 URL 被拒、guest/伪 source 无权限、重复 claim 不涨 revision、能力目录/缺口/详情/版本、自然记忆召回与拒绝、typedError、native Work 增量字段与 `stateSeq` 单调（受理→补充→（视图）review）、HTTP 不能注入 intent、性能汇总 P50/P95。
- 后端相关回归（未含需外部依赖的测试）：
  `node --test runtime/tests/muse-tasks-bridge.test.mjs runtime/tests/muse-control.test.mjs runtime/tests/muse-check.test.mjs runtime/tests/muse-isolation.test.mjs runtime/tests/muse-progress.test.mjs runtime/tests/chat-dispatch.test.mjs runtime/tests/chat-followup.test.mjs runtime/tests/chat-search.test.mjs runtime/tests/chat-relevance.test.mjs runtime/tests/chat-control-native.test.mjs runtime/tests/zy-ideas.test.mjs runtime/tests/zy-life.test.mjs runtime/tests/companion-tool-boundary.test.mjs runtime/tests/companion-full-host-tools.test.mjs runtime/tests/companion-session-tools.test.mjs`
  → **163 tests：151 pass / 0 fail / 12 skipped**（跳过均为既有环境条件项）。`companion-task-approval-engine.test.mjs` 因本工作树无 `node_modules`（缺 `zod`）无法运行，属环境依赖，未计入；`plan-*.test.mjs` 需 `DSH_PREFIX` 隔离运行时，未计入。
- 本阶段**未执行**任何真实模型调用（未新增付费授权、未动用正式资源）；Stage 0 隔离测试账本 4 单位已用尽。

## 4. 仍未实现 / 限制（如实）
1. **真实模型配对/真机/E 联调未验**：目标 20 条配对速度样本、6 类真实未知任务、Chat vs 手动 Work 首 token/受理/回报时延、App TLS/真机与客户端渲染均未在本阶段执行（无可用测试额度，且 E 负责客户端）。`control-perf.js` 只提供度量与汇总，不代表已跑出真实数字。
2. **带 steps 的 standard Work 计划工具边界未放宽**：`planTools` 仍按 proof 限制为 `read/glob/zy_verify/(write|edit if artifact)/(web_fetch if web)/browser+zy_verify`，测试断言 `bash`/越界写入被拒；完整动态工具使用目前只能经不带 steps 的 `standard-work`（原生 Work 全工具集）。未用危险权限放宽规避。
3. **skills 注册表未接入**：能力目录 `skills:[]` 并注明；本 bridge 层未获得宿主技能枚举接口。技能使用仍由原生 Work 执行。
4. **取消/补充的 taskId 绑定**：`supplement` 仍按最近任务绑定（既有语义）；未新增按 `taskId` 取消的接口（客户端/原生 stop 通道保留）。
5. **短确定结果直接回原 Chat**：仍使用既有 review 复核管道（模型复核→reviewState delivered 判定），未做“receipt 直出”。
6. **IntentEnvelope 完整性**：`constraints` 目前为空数组（未自动抽取否定约束）；`hostId` 为 `current-host`，`ownerId` 在单 owner 路由下为 `owner`（多 owner 部署需集成层注入真实标识）；`targetRefs` 仅 `kind:'url'`。
7. **typed error 覆盖**：`routes.research/standardWork` 的既有中文拒绝字符串仍为文本（部分路径非 JSON），仅异常路径统一为 typed JSON；不是所有历史分支都已改写（避免破坏既有测试/调用方）。
8. **`controlState` 的 `verifying`** 仅在带 plan 且未终结时出现；无 plan 任务直接 `completed/failed`。

## 5. 复跑方式
```bash
cd zy-core-d-01/chat-control
node --test runtime/tests/chat-control-native.test.mjs \
  runtime/tests/muse-tasks-bridge.test.mjs runtime/tests/muse-control.test.mjs \
  runtime/tests/muse-check.test.mjs runtime/tests/muse-isolation.test.mjs runtime/tests/muse-progress.test.mjs \
  runtime/tests/chat-dispatch.test.mjs runtime/tests/chat-followup.test.mjs
```
- 需外部运行时的测试：`DSH_PREFIX=<隔离运行时前缀> node --test runtime/tests/plan-*.test.mjs`；`zod` 依赖测试需在带依赖安装的环境运行。
- 性能配对（有额度时，由 E/集成层执行）：用 `control-perf.js` 记录同一宿主/模型 provider+model+effort 下 Chat 与手动 Work 的 `receivedAt/modelStartAt/firstTokenAt/toolAt/acceptedAt/terminalAt/deliveredAt` 与 `requests/totalTokens/cost`，`summarizeSamples` 输出 P50/P95；未知成本单独计数；不得新增未授权付费。
- 回滚：本分支单一提交，revert 即可；新增字段均为可选增量；旧 `muse-tasks.json` 行缺新字段时视图按空值/0 兼容。
