# 目标长期自主推进 — 验证摘要与缺口（脱敏）

> 对应任务：#133 GPT 任务书（comment 8145869862）。
> 分支 `d/zy-goal-autonomy`，固定基线 `5c6f5ed44c78455e94502fa04d3d1bcf03157885`（B23）。
> 本分支提交：`2bcbde92b`（纯规划校验/验收/公平调度引擎模块 `goal-engine.js`）、`253e3d53d`（服务接线、可信闭环、撤回/预算/调度、客户端 Goals 接线、测试、契约 §18）、本文件提交（见 `git log`）。
> 本轮**未新增真实模型调用/付费授权**，未启动隔离宿主做真实 E2E，未打包/部署，未触碰 3080/3081。
> 契约细节见 `docs/zy-life-contract-v1.md` §18（与 §4 旧描述冲突处以 §18 为准）。

## 1. 改动范围

| 模块 | 文件 | 内容 |
|---|---|---|
| 纯引擎 | `runtime/bridge/dsh-go-bridge/lib/zy-life/goal-engine.js` | `zy-goal-autonomy/1` 协议、规划器 payload/输出解析与结构校验（step/replan/wait/blocked/done、能力白名单、owner 目标 URL、危险动作审批、replan/步骤上限）、原生步骤结果判定（completed + 非空 summary + 修订绑定才 verified）、确定性目标验收、到期判断/少评估优先公平选择、宿主规划器适配 `createGoalPlanner` |
| 服务接线 | `runtime/bridge/dsh-go-bridge/lib/zy-life/service.js` | `goalView` 透出 `autonomy`；`updateGoalAutonomy`（enable/pause/resume/disable/revoke + expectedPolicyVersion 409 + 撤回取消在途任务）；`dispatchGoalStep`/`reconcileGoalAutonomySteps`/`runGoalAutonomy`/`settleGoalRunInDoc`；`applyGoalNativeOutcomeInDoc` 步骤投影与 provenance；`tick` 单槽公平轮转与无到期不空转；`syncWorkOutcome`/`recoverPendingWork` 对账 |
| 存储 | `runtime/bridge/dsh-go-bridge/lib/zy-life/store.js` | `schedule.goals{enabled,lastGoalId}` 默认关、`kinds.goals`；旧文档归一化兼容 |
| 适配器 | `runtime/bridge/dsh-go-bridge/lib/zy-life/work-adapter.js` | `nativeWorkRequestId` 支持稳定 `stepId`（无 stepId 输出与旧版逐字节一致）；`acceptedScope='owner-confirmed-autonomy-policy'`；`cancelWork` 经 `sessionController.cancel`（查不到会话返回 `cancelled:false`，不伪称） |
| 路由/入口 | `runtime/bridge/dsh-go-bridge/lib/zy-life/routes.js`、`lib/index.js` | `/goals/:id/autonomy`、`/goals/:id/owner-note`；`/work-outcome` 外部一律 400 `zy/owner-note-only`；注入 `goalPlanner` |
| 后端测试 | `runtime/tests/goal-engine.test.mjs`（既有）、`runtime/tests/goal-autonomy.test.mjs`（新增）、`runtime/tests/zy-life.test.mjs`（适配新边界） | 协议校验 5 项；端到端 4 项（多步普通目标、重要目标、跟踪 wait、模糊/失败 replan→needs_owner→改内容暂停→撤回取消+迟到结果）；旧测试对外部 auto/伪结果/非 owner 证据被拒 + owner 手动完成 `owner-manual` |
| 客户端 | `app/lib/zy_life/zy_life_api.dart`、`app/lib/state/zy_life_state.dart`、`app/lib/ui/home/goals_page.dart` | `ZyGoal` 解析 `autonomy{enabled,state,autoComplete,policyVersion,blockedReason}`；`updateGoalAutonomy` API/状态层；Goals 页自主状态标签与“开启自主（可勾选允许普通目标自动完成）/暂停自主/恢复自主/撤回授权”弹窗接线 |
| 客户端测试 | `app/test/home/home_pages_test.dart`、`app/test/zy_life/fake_zy_host.dart` | FakeZyHost 支持 `/goals/:id/autonomy`（含 409 stale）；新增 widget 用例覆盖状态展示、开启（autoComplete/expectedPolicyVersion 载荷）、暂停/恢复/撤回 |

## 2. 关键边界与对应证据

| # | 要求 | 实现与测试证据 |
|---|---|---|
| 1 | 外部不能伪造目标 Work 结果/终态 | `routes.js` `/goals/:id/work-outcome` 固定 400 `zy/owner-note-only`；`service.js recordWorkOutcome` 同样拒绝；`/evidence` 非 `kind=owner` 400；`/owner-note` 以 owner 证据写入 `provenance{verifiedBy:'owner'}`。`zy-life.test.mjs` 外部伪造/非 owner 证据断言 |
| 2 | 自动完成只能内部可信执行 | 外部 `/complete actor=auto` 403 `zy/auto-complete-internal-only`；`completeGoalTrustedAutoInDoc` 仅由 planner `done` + `assessGoalAcceptance` 调用；普通目标写 `completedBy='auto' / mode='auto-verified' / verifiedBy='native-adapter'`；主人手动写 `completedBy='owner' / mode='owner-manual' / verifiedBy='owner'`。`goal-autonomy.test.mjs` 1/2 |
| 3 | 多步目标不被单步提前完成 | 步骤原生 verified 后只回 `idle` + `nextEvaluateAt=now`，等下一次规划；只有 planner 明确 `done` 才验收/收口。测试 1：3 步 + 第 4 次 `done` 才完成；步骤 1 后仍 active |
| 4 | 重要目标永不自动完成 | `assessGoalAcceptance` 检查 `important/requiresOwnerConfirm`；重要目标在 `done` 后进入 `needs_owner / owner-confirm-required` 并停评估；之后 tick 不再派工。测试 2 |
| 5 | 跟踪/等待不消耗 | `wait` 设置 `nextEvaluateAt`（支持 `waitUntil/retryAfterMinutes`）；未到期 tick 不调规划器、不建任务、不写运行/账本；新原生结果才追加真实证据。测试 3 |
| 6 | 失败重规划、受阻、退回主人输入 | 原生 failed → 步骤 failed + `blocked` + 递增失败退避（`autonomyBackoffMs`）；退避前调度槽不调用；到期 `replan` 把旧未完成步骤 `superseded` + `replanReason`，新步骤独立 `nativeRequestId`；planner `blocked(needsOwner)` → `waiting-owner` 且 `nextEvaluateAt=null`；主人 `evidence` 唤醒 idle（不重置政策）。测试 4 |
| 7 | 目标被修改需重新审批 | `goalContentHash` 覆盖 `title/description/category/nextStep/important/requiresOwnerConfirm/proposal` 绑定；`updateGoal` 修改这些字段时策略暂停 `goal-updated-reapproval-required` 且 `policyVersion+1`；`resume` 重新确认。测试 4（描述修改 + important 修改）。避免“重要目标被静默降级” |
| 8 | 撤回与在途任务取消、迟到结果不推进 | `revoke` 标 in-flight 步骤 `policy_revoked`、策略停用，经 `cancelWork` 请求原生取消并写 `cancelResult`；撤回后到达的原生 completed 只记 `lateNativeResult`，目标保持 active/revoked，后续 tick 0 调用。测试 4 |
| 9 | 原生结果单调与 provenance | `applyGoalNativeOutcomeInDoc` 比较修订（旧/同版冲突 `staleIgnored`，严格更新记 `revised + outcomeRevisions`）；每次真实终态证据带 `provenance{verifiedBy:'native-adapter',taskId,status,nativeRevision,nativeUpdatedAt,...}`；`goal-engine.test.mjs` 覆盖；真实回读入口 `syncWorkOutcome`（`zy-life.test.mjs`） |
| 10 | 调度/预算/模型授权 | `schedule.goals.enabled` 默认关；`tick` Feed/Ideas/Goals 同槽轮转与 `lastGoalId` 轮转；每次规划先免费 reconcile；无到期推进 `nextRunAt` 且零调用；规划调用严格 `modelInspector` + `approvals`（paid/unknown），先预留 1 单位再按实际 calls 结算，失败/拒绝有 reason；中途策略/模型/授权变化 discard；测试 1 断言 4 次规划各 1 单位、runsToday 4、workCostNote 不称免费 |
| 11 | 客户端接线 | Goals 页标签 + 开启/暂停/恢复/撤回按钮，请求带 `expectedPolicyVersion`，stale/失败按既有错误提示；`home_pages_test.dart` 新增用例通过 |
| 12 | 旧数据/旧行为兼容 | `store.normalizeDoc` 为 `goals/kinds.goals` 补默认值；`nativeWorkRequestId` 无 stepId 逐字节不变；`zy-life`/`zy-life-public`/`zy-ideas`/`chat-standard-work-ideas` 回归通过 |

## 3. 验证结果（本机，脱敏）

### 3.1 后端单测/回归
- 目标相关 6 文件：`node --test runtime/tests/{goal-engine,goal-autonomy,zy-life,zy-life-public,zy-ideas,chat-standard-work-ideas}.test.mjs` → **96 tests：92 pass / 4 skipped / 0 fail**
  - `goal-engine.test.mjs` 5/5；`goal-autonomy.test.mjs` 4/4；`zy-life.test.mjs` 43/43；`zy-ideas.test.mjs` 20/20；`chat-standard-work-ideas.test.mjs` 8/8；`zy-life-public.test.mjs` 16（12 pass / 4 skip，跳过项均为该文件既有 `ZY_FEED_LIVE` 门控 live 用例）。
- Chat-Control / Muse 定向：`chat-control-{intent,native,review}` + `muse-{check,control,isolation,progress,tasks-bridge}` → **全部通过（64 pass / 1 skip / 0 fail）**；同批命令中的 `schedule-authorization.test.mjs`、`schedule-native-lifecycle.test.mjs` 在加载期因本机未提供 `DSH_PREFIX` 隔离 0.3 运行时直接退出（`DSH_PREFIX must name an isolated 0.3 runtime`），属宿主环境门控，未改动这两个测试/对应宿主 fixture。
- 语法检查：`node --check` 通过（`goal-engine.js`、`service.js` 等）。

### 3.2 客户端
- `flutter test --no-pub test/home/home_pages_test.dart` → **12/12 pass**（含新增“目标自主推进”用例：标签、开启弹窗勾选 autoComplete、请求体 `action/autoComplete/expectedPolicyVersion`、暂停/恢复/撤回确认与状态刷新）。
- `dart analyze` 改动 5 个 Dart 文件 → **0 新增问题**；仅余 2 条既有 `package:flutter/material.dart` deprecation info（`goals_page.dart`、`home_pages_test.dart` 原 import）。
- 环境说明：本机 `flutter pub get --offline` 可用（复用了本地 pub 缓存与既有 `sqlite3` 原生库缓存），测试字体经 `DSH_TEST_FONT_DIR` 指向本机 `tools/test-fonts`；工具自动改写的 `pubspec.lock` 与 windows 生成文件已还原，未纳入提交。

### 3.3 真实模型 / 宿主调用
- **0 次真实模型调用、0 新增付费授权**；本轮所有规划器输出为测试脚本桩（注入 `goalPlanner`），原生 Work 为合成适配器（协议形状与真实 `getWork/createWork/cancelWork` 一致）；未启动 3090/3091/3080/3081，未做真实隔离宿主 E2E。

## 4. 缺口与未验证（如实）

1. **无真实模型/真实原生 Work 端到端实跑**：`createGoalPlanner` 经 `webCtx.llm.prepareCall/stream` 的真实后台模型调用、真实模型输出的 JSON 解析质量、真实原生 Work 派发/完成/取消（含 `sessionController.cancel` 的真实行为）均未在隔离宿主实测；本轮仅由纯引擎单测 + 合成协议适配测试覆盖。真实模型规划费用无法给出实测账单（`growthModel.workCostNote` 已声明 Work 成本独立计量、不称免费）。
2. **验收是状态/结构核验，不是内容 grader**：步骤 `verified=true` 的条件是“原生任务 completed + 非空 summary + 原生修订/更新时间绑定”；`criteria` 会写入步骤并传给原生 Work，但不会自动判定 summary 是否真正满足 criteria。目标自动完成还需要规划器明确 `done` + 全部步骤原生 verified + 有验收标准 + 显式 `autoComplete` + 非重要目标；重要目标永不自动完成。若要更强的内容级验收，需要额外复核/评分环节（本轮未实现）。
3. **未做多日自然运行**：步骤完成后回到 `idle`，下一次规划在后续调度槽（受 `intervalMinutes`/窗口/预算约束）触发，不保证连续即时推进；长期推进、跨日账本、多目标公平轮转、自然节假日/急停组合仅单测覆盖。
4. **客户端/真机未验**：仅 Flutter widget 测试（内存 FakeZyHost），未在真实宿主 App TLS / Android / iOS 真机运行；未打包、未发布、未部署；未改动 3080/3081。新增自主按钮未补英文 l10n（沿用该页中文文案现状）。
5. **其他边界**：单进程内 `goalFlight` 单飞 + 现有 store 单写者假设，多进程并发未覆盖；每目标步骤上限 12（非 superseded）/replan 上限 3；策略重审批覆盖 title/description/category/nextStep/important/requiresOwnerConfirm 与 proposal 绑定（stage 不触发重审批；证据追加不触发）；`cancelWork` 依赖 muse 任务索引查到 `work.sessionId`，查不到时如实返回 `cancelled:false, reason:'task-session-unknown'`。

## 5. 复跑方式

```bash
cd zy-core-d-01/goal-autonomy
node --test runtime/tests/goal-engine.test.mjs runtime/tests/goal-autonomy.test.mjs \
  runtime/tests/zy-life.test.mjs runtime/tests/zy-life-public.test.mjs \
  runtime/tests/zy-ideas.test.mjs runtime/tests/chat-standard-work-ideas.test.mjs
node --test runtime/tests/chat-control-intent.test.mjs runtime/tests/chat-control-native.test.mjs \
  runtime/tests/chat-control-review.test.mjs runtime/tests/muse-check.test.mjs \
  runtime/tests/muse-control.test.mjs runtime/tests/muse-isolation.test.mjs \
  runtime/tests/muse-progress.test.mjs runtime/tests/muse-tasks-bridge.test.mjs

cd app
export PATH=<flutter-sdk>/bin:$PATH
# 首次可离线取依赖（完成后注意还原 pubspec.lock 等自动生成文件）：
flutter pub get --offline
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY NO_PROXY=127.0.0.1,localhost \
  DSH_TEST_FONT_DIR=<本机测试字体目录> flutter test --no-pub test/home/home_pages_test.dart
dart analyze lib/zy_life/zy_life_api.dart lib/state/zy_life_state.dart lib/ui/home/goals_page.dart \
  test/home/home_pages_test.dart test/zy_life/fake_zy_host.dart
```

回滚：本分支为独立提交，`git revert` 即可；旧 `state.json` 无 `autonomy` 字段时目标按无自主策略处理，旧客户端忽略新增字段。
