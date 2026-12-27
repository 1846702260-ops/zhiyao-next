# Ideas 自主机会发现与行动闭环 — 审查修正验证摘要（脱敏）

> 对应任务：#133 GPT 原任务书（comment 8124141060）与首轮源码审查（comment 8126876313）。
> 分支 `d/zy-ideas-opportunity`，固定基线 `codex/muse-feed@6eeb1a4a2aea8a22306ff0653fe697ab73dc9d15`。
> 本文件仅含脱敏结果与复跑方式，不含启动令牌、凭据、真实个人账号、私人对话；合成 Chat 仅含测试句子。
> 隔离环境在本机 `zy-core-d-01/run/ideas/`（独立 DSH_HOME、预算目录、端口 3090，未触碰 3081/3080）；原始证据在本机 `run/ideas/{evidence-ideas.json,e2e-results-ideas.json,evidence-ideas-fixes.json,e2e-active.log}`。

## 1. 提交与范围
- 首轮交付：`c81e65c747f7337ef1f18f7f57bf7bed3d4acb89`（12 文件）
- 审查修正：见本分支后续提交（仅 Ideas 范围；未改 `codex/muse-feed`、E 候选、`main`、3081，未发行/部署）。
- 生产环境零变更；所有验证使用隔离 3090 与既有已授权测试模型路由（`antdigital-maas/deepseek-v4.1-flash-1214`，budget 由隔离宿主测试插件记录）。

## 2. 审查缺口 → 代码修正对照

| # | 审查缺口 | 修正（代码位置） | 测试/证据 |
|---|---|---|---|
| 1 | 客户端可伪造 `work-outcome` completed/delivered | `routes.js` `/ideas/:id/work-outcome` 仅接受主人标注；传 outcome/review 返回 400 `zy/owner-note-only`；新增 `/ideas/:id/work-sync` 只走原生 `workAdapter.getWork`；`service.js` 外部 `recordWorkOutcome({ideaId})` 同样拒绝；`applyIdeaNativeOutcomeInDoc` 只认原生状态枚举、状态/送达单调（终态不回退、delivered 不回退、未知状态 502）；`work-adapter.js` 回读 `reviewState/reviewId/deliveredAt/deliveredMessageId` | `zy-ideas.test.mjs` trusted outcomes；真实宿主 400 拒绝且状态不变（`evidence-ideas-fixes.json` forged check） |
| 2 | terminal link 不再 autoSync；同 requestId 幂等提前返回；same outcome 不更新 chatWriteback；Work 结果与 Chat 投递未分离 | `applyIdeaNativeOutcomeInDoc` 拆分 `idea.result` 与 `idea.chatWriteback`；`autoSyncForSession` 覆盖“Work 会话完成 + 原 Chat 重开/活跃”两类会话，终态 link 在投递未完成时继续可对账；幂等重放仍单调推进 `reviewState/deliveredAt/deliveredMessageId`；`recoverPendingWork` 覆盖 pending delivery；回写会话以真实 `workLink.chatSessionId` 为准 | 单测 trusted outcomes / Chat delivery reconciliation / 跨会话回写；真实隔离宿主：离线→重开 Chat `reviewState=delivered`、`chatWriteback` 自动 delivered、对话仅 1 次复核通知（messages=10, notice=1）；活跃 Chat 新任务自动 delivered（messages=7, notice=1，重放消息数不变） |
| 3 | 自动 Idea→Goal→Work 丢模型快照/错取 Feed 旧 run；goal-adjustment 覆盖原规则；UI 吞 growthChat 失败并冒称回原会话 | `resolveGrowthSnapshotForDoc`：后台 Idea 与其创建/派生 Goal 固定继承生成 run 的 snapshot（缺/撤销/不可用/费用分类变化 409），绝不回退默认模型或其它 run；`goal-adjustment` 只记录 `goal.adjustments[]`，保留原 `goal.source` 模型规则；手工/旧 Feed Goal 行为不变；`ideas_page.dart` 派发前要求验证过的当前 Chat，否则取消派发并明确提示；`to-goal` 透传/保留真实来源 Chat | 单测 Idea→Goal→Work 快照/撤销/缺失/手工目标对照；客户端 33 项测试；真实 Work 任务 `growthSnapshot=gws-e828bbf3fef3fa06` |
| 4 | 转换中可被生成/反馈/PATCH 改写版本与内容；`ideaToWork` 在 mutate 外预读 title/desc | `updateIdea`/feedback/discuss 在 `conversionState=converting` 一律 409 `zy/idea-converting`（仅 read 允许）；生成遇到 converting 只计 suppressed，不改写；`ideaToWork` 不再预读；`submitWork` 原子预检内冻结 `conversion.snapshot/contentSnapshot`（版本、标题、描述、交付、证据），重试沿用该快照 | 单测 conversion freeze（并发归档 vs 派发、未确认窗口篡改状态后重试仍执行原批准的方案A）；真实 `to-work` 重放同 requestId 200 去重、workLinks 不增 |
| 5 | 客户端每次新 requestId、付费/未知成本只弹提示、无后台 Ideas 开关 | `zy_life_state.dart`：`generateIdeas` 以 host+意图/种子持久化 requestId，先 `lookupIdeaGenerate` 恢复再决定是否发起；持久化 `more-like` 先写偏好一次再按同 seed 意图恢复；`ideaFeedback/discuss/ideaToWork/ideaToGoal` 持久同 requestId/version；付费/未知模型使用一次性确认弹窗（`home-idea-model-approve/decline`），确认后同 ID 携带 `approvalScope(budgetUnits=1)` 重发，拒绝不发第二次，不追加额度；`to-work` 未确认提供“稍后复查 / 确认未受理并用同请求编号重试”；`feed_settings.dart` 增加独立 Ideas 总开关（默认关）与 runKind 状态展示 | `zy_ideas_api_test.dart`：审批同 ID/拒绝零二次调用/丢失响应 lookup 恢复无二次 POST/more-like 偏好只记录一次/转换重试同 ID 只创建 1 个任务（共 7 项）；`dart analyze` 改动文件 0 问题 |
| 6 | ideas 启用后挤占 Feed，缺公平调度 | 同一 `tick` 单槽位共享：`schedule.lastRunKind` + `schedule.kinds.{feed,ideas}`；两者开启时按槽位轮转（默认 Feed 先，之后交替），Ideas 无有效信号时让位 Feed；仅 Feed 时完全保持原行为；关闭 Ideas 不影响 Feed；`scheduleView.runKinds` 分开展示开关/最近状态 | 单测：both enabled 轮转 Feed→Ideas→Feed；Ideas 无信号 0 调用且不饿死 Feed；Ideas-only 无新信号 0 调用；关闭 Ideas 恢复原 Feed 行为 |
| 7 | 指纹缺 Chat/MemOS；运行后全量 doc 哈希吞掉运行期间事件；360min 过期无条件调用；opportunityKey 词面绕过；缺主题别名 | `idea-engine.js`：`buildIdeaSignalFingerprint(doc,{chatFingerprint,memoryFingerprint})` 仅含输入、不含自己产生的点子/运行；`createIdeaSignalProbe` 只读 bounded 读取近期 companion Chat 片段 + MemOS 召回生成指纹；运行前快照作为已消费指纹存储（`ideaSignal.fingerprint/lastRunAt/triggerReason/chatFingerprint/memoryFingerprint`），运行期间到达的 Chat 变化保持未消费；`refreshMinutes` 为显式独立唤醒条件（默认 360，30..1440），未变且未到期 0 调用；`ideaEquivalent/findEquivalentIdea` 基于稳定实体+类型+交付/标题/描述显著 token 包含度去重（同一任务换措辞合并更新、同主题不同任务保留）；`topicAliases` + `topicAliasesOf/matchesTopicRejection` 支持主题别名/子串拒绝 | 单测 input signals（Chat/MemOS 变化触发、自身输出不触发假信号、运行前快照不被运行后事件吞掉、0 调用跳过）；语义去重（同任务改写合并 proposalVersion+1、同主题不同任务新建、别名拒绝变体） |
| 8 | 证据/复跑脚本本地不可读；静态分析未完成；缺少定向回归 | 本文件 + `deploy/zy-life/ideas-replay.mjs`（仅读环境变量令牌，无本地路径/私密数据）；`dart analyze` 用 Flutter 自带 Dart SDK 可运行（改动文件 0 issue）；定向后端 121 项（120 pass/1 skip/0 fail）、客户端定向与新增测试；真实证据区分测试预算与实账（见 §3） | 见 §3/§4 |

## 3. 验证结果（脱敏）

### 3.1 自动化
- 后端单测：`node --test runtime/tests/zy-ideas.test.mjs runtime/tests/zy-life.test.mjs runtime/tests/chat-dispatch.test.mjs` → **75/75**（`zy-ideas` 16 项，覆盖审查 1–7 修复点）。
- 后端定向回归：加 `chat-followup/muse-check/muse-control/muse-isolation/muse-tasks-bridge` → **120 pass / 0 fail / 1 skip**（skip 为该测试自身既有跳过项，非本轮改动）。
- 客户端：`flutter test` 定向（`zy_life_api_test`, `zy_ideas_api_test`, `feed_host_test`, `home_pages_test`, `growth_message_test`, `zy_growth_flow_test`, `browser_host_test`, `muse_worklink_widget_test`, `muse_tasks_bridge_test`）→ **49 pass / 2 skip / 0 fail**；`dart analyze`（使用 Flutter 自带 Dart SDK 运行，analysis server 环境已恢复可用）改动文件 **0 issue**（仅既有测试工具 `fake_zy_host.dart` 4 条既有风格 info）。
- 隔离真实宿主（3090，独立 DSH_HOME/预算目录，模型 `antdigital-maas/deepseek-v4.1-flash-1214`）：
  - 首轮真实运行 `run/ideas/e2e-ideas.mjs`：**21/21**。真实机会发现 2 次调用共 **6226 tokens**（`run-0001` 2995 tokens 产出 1 张；`run-0002` 3231 tokens 产出 2 张），证据引用命中真实 Chat `ctx-01-6b7eb254` 与 `goal-0001`；预算 0 拒绝零调用；重放同 requestId 200 且 runs/调用不增；`more` 偏好、主题拒绝/撤销、`expectedVersion` 过期 409；`work-0001` 真实任务 `muse-uas7lT_0kPMqh6JZuv1dME` 自动回写。
  - 审查修复验证 `run/ideas/e2e-active.mjs`：**10/10**。
    - 伪造 `work-outcome` → `400 zy/owner-note-only`，结果/送达状态不变；`owner-note` 仅记录 `ownerNotes`，不改真实结果。
    - 离线→重开原 Chat（`session-6b7eb254-78e3-45a4-951e-e118b9807107`）：原任务 `muse-uas7lT_0kPMqh6JZuv1dME` 原生 `reviewState=delivered`、`reviewId=c3e78eb3-01e8-4e0e-98ff-8394b43ef60d`、`deliveredMessageId=262f55c1-a048-4052-ad99-3fdeff18e197`；点子 `chatWriteback` 自动 pending→delivered；对话仅 1 条复核通知 + 1 条最终答复（messages=10, notice=1），重放 `work-sync` 不再投递。
    - 活跃 Chat 新任务：新建 companion Chat `session-6cf4d9e4-4d0e-455b-8fc6-acf6daabd8d8`；`idea-0003` 经确认 `to-work`（`expectedVersion=1`，快照 `gws-e828bbf3fef3fa06`，同生成模型）→ 真实任务 `muse-lVEY2ayezFNQyq5nbA_h4X` 完成；`reviewState=delivered`、`reviewId=6661e934-9221-4f30-a078-47c0db224cac`、`deliveredMessageId=9913a905-e96d-4956-96e4-7e902ce282da`；`idea.result=completed`、`conversionState=converted`、`chatWriteback.delivered` 自动写入；活跃 Chat messages=7、notice=1，重放 `work-sync` 消息数不变；同 requestId `to-work` 重放 200 去重且 workLinks 仅 +1。
    - 验证中发现并修正：`chatWriteback.sessionId` 曾取点子继承的旧 Chat，而不是本次绑定 WorkLink 的真实 Chat；修正为以 `workLink.chatSessionId` 为准并修复历史投影（`session-6cf4...`，活跃 Chat messages 保持 7）。单测 `explicit delegation chat overrides inherited idea chat` 覆盖。
  - 清理：隔离配置 `mode=off / growthModelSelection=null / budget=0 / approvals=false / ideas.enabled=false`，3090 与自带 18826 已停；3080/3081 未动。

### 3.2 测试预算 vs 实账（如实区分）
- Ideas 后台模型账本（本机隔离）：当日预算上限 `maxModelUnitsPerDay=4`（仅测试宿主配置，**未新增正式付费授权/额度**）；实耗 `modelUnits=4`（首轮 `run-0001` 2995 + `run-0002` 3231 = 6226 tokens；二审收尾 `run-0003` 5203 + `run-0004` 4235 = 9438 tokens；合计 4 次调用/15664 tokens），`reservedUnits=0`，`additions=[]`；4 单位测试预算已用尽。
- 原生 Work 测试预算（`zyResearchBudget` 隔离插件）：`tasksTotal=2`、`reviewsTotal=2`、`budget.jsonl` 有审计；Work 会话实际消耗由模型提供商计量，本隔离插件不按 token 记账——**Work 模型费用按实为付费/未知，不声称免费**；Work 的 search 在隔离宿主出现 rate_limit/bing-rss 不可用，任务按真实情况未编造来源。

### 3.3 二审收尾（2026-12-28，GPT #133 comment 8127819567 阶段 0）
在既有隔离测试账本（`maxModelUnitsPerDay=4`，此前已用 2 单位；**未新增付费授权**）剩余的 2 单位内，补做了 2 次不同主题的真实生成（`run/ideas/e2e-stage0.mjs`，**11/11 通过**，证据 `run/ideas/evidence-stage0.json`）：
1. **服务端 Chat 绑定强制（P0）**：`service.js submitWork` 对自动来源（`source.kind=assistant` 或有 `generationRunId` 的点子；来自自动点子的 Goal）新派 Work 要求已验证的同 owner companion Chat——缺 Chat → `409 zy/chat-ref-required`；显式非法/非 companion/其它 owner → `409 zy/chat-ref-rejected`（不回退到其它会话，也不回落 synthetic scope）；格式非法 400。冻结 WorkLink 重试/重放不重新绑定 Chat（保留原 `chatSessionId`/`nativeRequestId`/内容快照）。旧手工/动态无 Chat 项保持 legacy，`link.chatDelivery='none'`，终态明确写 `chatWriteback={state:'none',reason:'no-original-chat'}` 无回报。`work-adapter` 同步声明 `requireChatSession` 防御性拒绝 synthetic scope。真实 3090：无 Chat 409、非 companion/未知会话 409（`session-not-found-in-owner-scope`）、格式非法 400，均未产生 WorkLink 占位、未调用原生 Work。
2. **投递/终态投影单调（P0）**：`work-adapter.getWork` 透出真实 `nativeRevision`（`native.endSeq`/`receipt.seq`）与 `nativeUpdatedAt`；`applyIdeaNativeOutcomeInDoc` 以原生修订比较：旧终态/同版本冲突终态/旧摘要不覆盖已记录终态与摘要；`delivered` 及 `reviewState/review` 为不可逆确认（迟到 queued/waiting 均不回退，保留 `deliveredAt/deliveredMessageId`）；只有严格更新的原生修订才允许合规终态修正。单测覆盖乱序终态、旧摘要、delivered 后 queued/waiting、新修订修正；真实 3090 `work-sync` 重放保持 `completed`+`delivered/reviewState=delivered`。
3. **research-only 能力对齐（P0）**：`defaultIdeaCapabilities` 的 `work` 标注 `mode:'research-only'` 并在系统提示/能力目录告知模型（只读公开研究可交付文本结论；写文件/浏览器/MemOS 必须如实列 `files/browser/memory` 并降级，不得只写 work 就宣称可执行）；`validateIdeaProposals` 将 `proposalType='work'` 自动补齐 `requiredCapabilities` 的 `work`，且 `work(research-only)`+`files/browser/memory` 写入 `capabilityGaps` 并降级 `needs-permission`；`work-adapter` 声明 `workMode:'research-only'`/`supportedCapabilities`/`unsupportedCapabilities=['files','browser','memory']`，服务端 `ideaToWork` 预检与适配器双层拒绝 `409 zy/work-capability-unavailable`（不建占位、不发起原生请求）。真实补跑的 4 张新卡均为 `requiredCapabilities=['work','search','web-read']`、`feasibility=ready`、无越权能力声明。
4. **真实质量样本与缺口（P0，如实）**：补跑 `run-0003`（1 call / 5203 tokens，2 张：笔记复盘/笔记转写）与 `run-0004`（1 call / 4235 tokens，2 张：家庭预算/预算方法）。累计真实模型 **4 次生成（4 单位 / 9,438 tokens 新增，连同首轮共 4 次/7 张卡）**，类别覆盖 **7 类**（升级验收模板/执行/异常排查、笔记复盘、笔记转写、家庭预算、预算方法）——**6 类覆盖达成**；但 **10 条卡数未凑满（7/10）**，既有 4 单位测试预算已用尽（`runsToday.modelUnits=4, reserved=0, additions=[]`），按门禁**未新增付费授权、未再请求**，保留准确缺口。真实 App TLS / iPhone 真机 / 多日自然运行 / 系统级推送 / 真实个人账号仍未验证，不伪报通过。
5. 隔离宿主已恢复 `mode=off / growthModelSelection=null / budget=0 / approvals=false / ideas.enabled=false`（`run/ideas/cleanup-state-stage0.json`），3090 与自带 18826 已停止；3081 保持运行未动。

### 3.4 仍未验证 / 限制
- 原任务要求 6 类/10 条真实质量样本：当前真实模型 4 次生成 / 7 张卡 / 7 个类别（6 类覆盖达成，10 条未满）；测试预算已耗尽，**未新增付费授权**；其余场景由静态/桩/真实已有证据覆盖，待有可用额度时按 `docs/zy-ideas-verification.md` 与 `deploy/zy-life/ideas-replay.mjs` 补跑，不把桩冒充真实样本。
- 真实 App TLS / iPhone 真机 / 多日自然运行 / 系统级主动推送 / 真实个人账号仍待验；本文件不声称已完成。
- 0 新信号零调用的真实定时 slot 未在 3090 实测（避免等待/触发额外付费）；该路径由单测（定时 tick 0 调用）与代码证据覆盖。

## 4. 复跑方式
1. 准备全新隔离环境（勿用 3081/3080）：独立 `DSH_HOME`（含自有 `.credentials.yaml`，不入库/不打印）、独立 `ZY_BUDGET_DIR`、端口 3090、`overlay` 指向本分支 bridge；临时路线可用 `zy-core-d-01/run/ideas/overlay-ideas.yml` 作为模板（本机路径需按环境替换）。
2. 启动隔离宿主（示例）：
   ```bash
   DSH_HOME=$PWD/dsh-home ZY_BUDGET_DIR=$PWD/budget-dir \
   node ~/.local/dsh-app/node_modules/@deepseek-ai/dsh/lib/bin.js zy-core-b \
     --patch $PWD/overlay-ideas.yml --no-open --host 127.0.0.1 --port 3090
   ```
   启动后从日志取本次一次性启动令牌（勿写入文档/提交）。
3. 运行脱敏复验脚本（无凭据、无本地路径依赖）：
   ```bash
   DSH_ZY_URL=http://127.0.0.1:3090 DSH_ZY_TOKEN=<本次启动令牌> \
   node deploy/zy-life/ideas-replay.mjs
   ```
   完整生成/派发/复核需要额外开关与隔离测试预算，见脚本头部说明（默认只做只读/无副作用核验；写操作需 `DSH_REPLAY_ALLOW_WRITES=1`、`DSH_REPLAY_ALLOW_PAID=1` 等显式开关；合成 Chat 需要宿主加载 `zy-test-harness` 插件或提供 `DSH_REPLAY_CHAT_ID`）。
4. 只读/回归：
   ```bash
   node --test runtime/tests/zy-ideas.test.mjs runtime/tests/zy-life.test.mjs runtime/tests/chat-dispatch.test.mjs
   cd app && DSH_TEST_FONT_DIR=<test-fonts> PUB_CACHE=<pub-cache> flutter test --no-pub \
     test/zy_life/zy_life_api_test.dart test/zy_life/zy_ideas_api_test.dart test/home/home_pages_test.dart test/home/zy_growth_flow_test.dart
   dart analyze lib/zy_life/zy_life_api.dart lib/state/zy_life_state.dart lib/ui/home/ideas_page.dart lib/ui/home/feed_settings.dart
   ```
5. 回滚：本分支为独立提交，revert 即可；`store.js` `normalizeDoc` 为新字段提供默认值，旧 `state.json` 可读；旧客户端忽略可选字段。
