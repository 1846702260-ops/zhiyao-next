# 目标长期自主推进 — 复审修正与真实隔离验证摘要（脱敏）

> 对应：GPT 复审 [8148421735](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8148421735)、补充验收增量 [8149891755](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8149891755)。
> 分支 `d/zy-goal-autonomy`，固定基线 B23 `5c6f5ed44c78455e94502fa04d3d1bcf03157885`。
> 提交：`2bcbde92b`（纯引擎）、`253e3d53d`（服务/客户端接线与测试）、`c319310d2`（首版验证文档）、**`e55014512`（本轮复审修正：交付核验/政策适配/可配置预算/S10 幂等/S12 分页/l10n，20 文件 +1949/-181）**、本文件提交（见 `git log`）。
> 本轮 0 新增真实模型调用/付费授权；未改动正式 3080/3081、未发包部署、未触碰 C/E 分支；真实宿主验证全部使用隔离前缀副本、独立 DSH_HOME、端口 3095 与**免费合成回环模型**（非真实模型质量实测）。

## 1. 复审修正（对应 GPT 5 条）

| GPT 要求 | 实现 | 测试/证据 |
|---|---|---|
| 1) 真实 rc.4 原生闭环（真实 HTTP + native Work 2–3 步、重放同 ID、不同步不同 ID、取消/迟到、真实 `createGoalPlanner prepareCall/stream`） | 独立前缀副本 `run/goal-autonomy/prefix`（复制自已装 B23 rc.4）、独立 `dsh-home`/`budget-dir`/overlay、端口 3095；合成回环 OpenAI provider `zy-loopback/scripted-goal`（免费路由，`zy-budget-synth.mjs`）；真实宿主各槽真实重启 + 模拟时钟偏移；`routes.js serviceFor` 修复漏转发 `goalPlanner/goalVerifier/goalPolicy/deliverableReader` | `run/goal-autonomy/e2e-real-evidence-final.json`（10/10 断言通过）、`e2e-real-evidence.json`、`host-p2-feed.log`..`host-p3-done.log`、`host-p4-verify.log`..`host-p6-after-revoke.log`、`mock-llm.log`；§2 |
| 2) 三日加速 + 三次真实服务重启（未知受理对账、不重复派发、跨午夜账本、wait/pause/resume/revoke、Feed/Ideas 公平） | 编排器每槽真实启停宿主进程（本轮 ≥12 次真实宿主启动/重启，跨 2026-12-28→12-30/31 三个本地日）；每槽前按持久 `schedule.nextRunAt` 计算偏移；每次重启用持久 `state.json` 校验 taskIds/links/runs 不重复；`reconcileGoalAutonomySteps` 对账 `submitting` 链路并挂靠既有原生任务不重派 | 真实：`run-0001..0009` 主流程（4 次 planner run + 1 次 verify run + Feed 槽轮转失败），`runsToday` 跨日滚账（`2026-12-28`→`2026-12-30`→`2026-12-31`）；重启前后 completed goal/taskIds/3 links/file sha 不变；单测 `goal-autonomy.test.mjs`「reconcile unknown admission」`attached=1` 且 adapter.creates 仍为 1 |
| 3) 成果验证不能只有非空摘要（机械只读证据 / 语义审验、反例、不要求简单任务额外调用） | `nativeVerification` 与 `deliverableVerification` 分离；file-* / summary-citations 机械检查（真实只读文件字节/内容/sha 与 citation 计数）；`files` 步骤强制 file-* checks；非 files 可选语义 verifier（同一后台模型，独立 `trigger='verify'` 计费 1 单位），pass 必须逐项 pass + `evidenceQuote` 为真实摘要字面子串，否则 `verdict-ungrounded`→unknown；伪造/错误文件/空文件/非空但失败摘要反例 | 真实：step1 机械 `summary-citations`、step2 语义（`run-0005 trigger=verify verify-passed`，grounded）、step3 文件机械（真实文件 `workspace/report/ocr-compare.md` 152 bytes，sha256 `c8666dc8…`，含「结论 A」「结论 B」）；单测 `goal-engine.test.mjs` 机械反例/语义 grounding、`goal-autonomy.test.mjs` 交付反例（缺失/错误/正确文件、伪造引文 unknown、无额外调用） |
| 4) 避免过度限制（关键词只提示、站点前缀授权、可插拔 policy、预算上限可配置、不宣称完成、l10n） | `goal-policy.js` 可插拔 adapter：`登录/账号/上传` 仅 `riskHints`，只读「查询账号状态」可执行；真正副作用动词仍需 `needsOwnerApproval`；`https://host/*` 站点前缀授权（仍拒绝越界）；能力由适配器 `supportedCapabilities` 动态形成；`limits{maxSteps,maxReplans}` 经 `/autonomy` 配置，达限 `needs_owner`（`step-budget-reached`/`replan-budget-reached`），`resume` 可调高继续，不完成目标；新增文案进入 `parts/growth_{zh,en}.arb` + gen 产物 + 刷新 `tooling/ios/ec09-l10n.sha256` | 单测：policy adapter 关键词/副作用/前缀/limits 校验；`goal-autonomy.test.mjs` 预算达限→owner 调高→完成；`home_pages_test.dart` 12/12 与 `zy_life_api_test.dart`（合计 25/25）；`dart analyze` 0 新增问题（仅 2 条既有 material deprecation info） |
| 5) 一次真实回执（SHA、协议/日志证据、回归、兼容/C 冲突、未验项） | 本文件 + 回执；兼容：原有 `work-outcome` 外部拒绝、重放同 ID、owner-manual、旧 `o:` 游标解码；与 C 边界：未改 C 分支/权限真源，前瞻 policy adapter 接口 `/autonomy` 可后续接入 C 统一策略 | 见 §2/§3/§4 |

## 2. 真实 rc.4 隔离宿主 E2E（合成模型选择，非质量实测）

环境：`run/goal-autonomy/`（独立目录，不入库；`prefix/` 为已装 `~/.local/dsh-app-b23-5c6f5ed44` 的隔离副本；`dsh-home/profiles/zy-core-b` 独立 profile：默认模型 `zy-loopback/scripted-goal`、默认权限 `workspace-write`；`overlay-goal.yml` 指向本分支 bridge；Node `24.22.3`；端口 3095；MemOS 独立 `memos-goal`；budget 插件仅授权合成路由为 free；`mock-llm.mjs` 本地回环实现 OpenAI chat-completions SSE：目标规划/语义验收/原生 research/standard Work 文件写入/companion）。

主流程（目标 `goal-0001`「整理 OCR 工具对照并交付报告」）：

| 步骤 | 原生任务 ID / requestId / native revision | 原生结果与交付核验 | 证据/运行 |
|---|---|---|---|
| step-0001 research | `muse-ksYRssPK2AMRrpGDLwmxtQ` / `zylife-goal-goal-0001-df3ad332-s1e3cf952` / rev 18 | completed；`summary-citations` mechanical passed；`verification.source=native-adapter+mechanical` | evidence `ev-1` provenance `native-adapter`；run-0002 planner 1 单位；work-sync 重放 `deduplicated:true` 证据仍 1 条 |
| step-0002 research + 语义验收 | `muse-72K82DPFiKf-KLsqlUCmmg` / `…-s3bd4a1be` / rev 18 | completed；semantic verifier `pass` 且引文逐字来自真实摘要；`source=native-adapter+semantic-verifier` | `run-0005 goals/verify ok verify-passed` 独立预留/结算 1 模型单位；evidence `ev-2` |
| step-0003 standard Work 文件交付 | `muse-phTwm_Pn-5rpwRMvq3_zZC` / `…-s2cff0aaa` / rev 25 | completed；真实工作区文件 `workspace/report/ocr-compare.md`（152 bytes，sha256 `c8666dc86adbc089e2f4cf7c61ffc41dcad0cea880135d7f80b3f3dd1b7e577e`，含「结论 A」「结论 B」）；`file-exists` + `file-contains` mechanical passed | `run-0007` planner；evidence `ev-3` provenance `native-adapter`；`work-standard` 模型两次调用（tool_calls write → 完成摘要） |
| done | — | 第 4 次 planner `done` 后确定性验收：3/3 verified + criteria + autoComplete + 非重要 + active → 内部完成 `completedBy=auto`, `completion.mode=auto-verified`, `verifiedBy=native-adapter` | `run-0009 goals/schedule ok completed-auto`；3 步 taskId/requestId 互不相同；3 条 work evidence 均 `native-adapter` |

调度/重启/跨日：`p1-feed`（Feed 槽轮转失败不饿死 Goals）→ `p1-step1` → `p2-feed`（跨到新模拟日）→ `p2-step2`（语义验收+跨日账本 `runsToday` 重置计数/累计模型单位）→ `p3-feed` → `p3-step3` → `p3-feed2` → `p3-done`；**每个调度槽均真实重启宿主进程**，共保留 8 个主流程宿主进程日志 + 收尾 4 次重启（`e2e-real-evidence-final.json.restartsInScript=4`），跨 2026-12-28/12-30/12-31（Asia/Shanghai）三个本地日。每次重启后 `goal.phase=completed`、3 个 taskId、3 条 work-link、3 条 evidence、文件 sha 均保持不变（`p4RestartVerify` 断言通过）；无重复派发。

收尾（`finish-rest.mjs` / `finish-p6.mjs`，10/10 断言通过）：
- **公平轮转**：开启 `ideas.enabled=true` 后 `rotation` = `ideas(generator-error, run-0012)` → `goals(step goal-0002, run-0013)` → `feed(generator-error, run-0014)`；Feed/Ideas/Goals 均获得槽位且 Goals 未被饿死。
- **撤回取消 + 迟到结果**：goal-0002 在途步骤 `muse-D5KxiHjvQPj-gNDWzBBxqU` 被 `POST /autonomy {action:"revoke"}` 撤回：`cancellations=[{taskId,cancelled:true,sessionId:session-a12e9647-e4f5-4a34-9bf6-ac341090bc63}]`；步骤 `status=policy_revoked`、`verification.verified=false`；原生任务实际被中止，迟到结果仅记 `lateNativeResult={status:"failed",summary:"已中止（user）",nativeRevision:11}`；goal-0002 保持 `phase=active, autonomy.state=revoked`、evidence 1 条、1 个 link；后续槽位不再重评/重派。

可复跑：`run/goal-autonomy/{phase0-setup.mjs,orchestrate-e2e.mjs,finish-rest.mjs,finish-p6.mjs}`（仅读取本机隔离副本与本目录；不含任何 token/私钥入仓；`prefix` 副本 862M 不入库）。

## 3. 自动化回归（本机）

- 后端目标相关 6 文件：`goal-engine(8) + goal-autonomy(9) + zy-life(43) + zy-life-public(16, 其中4个既有 ZY_FEED_LIVE skip) + zy-ideas(20) + chat-standard-work-ideas(8)` → **104 tests：100 pass / 4 skipped / 0 fail**。
  - 新增/更新：`goal-engine.test.mjs`（政策/checks/机械/语义 grounding/wildcard/预算 3 项新增）；`goal-autonomy.test.mjs` 9 项（原 4 项 + 交付机械反例 + 语义反例/metering + 可配置预算 + S10 幂等/S12 锚点 + 未知受理对账）；`zy-ideas.test.mjs` frozen replay 断言按 S10 更新（同参重放去重、异 Chat 同键 409）。
- Chat-Control / Muse 定向 8 文件：**65 tests：64 pass / 1 skip / 0 fail**（`schedule-authorization`/`schedule-native-lifecycle` 两项环境门控 live 仍未在本机跑，需 `DSH_PREFIX` 隔离 0.3 运行时；与本轮无关）。
- 客户端：`flutter test --no-pub test/home/home_pages_test.dart test/zy_life/zy_life_api_test.dart` → **25/25 pass**；`dart analyze` 改动 5 个 Dart 文件 → **0 新增问题**（仅 2 条既有 `package:flutter/material.dart` deprecation info）。`tool/l10n_merge.py` 生成 114 parts/11557 keys，`tooling/ios/ec09-l10n.sha256` 已按 5 个生成文件刷新。
- 语法：`node --check` 通过 `index.js`/`goal-engine.js`/`goal-policy.js`/`deliverable-reader.js`/`routes.js`/`service.js`。

## 4. S05 / S10 / S12 边界与未验项（如实）

- **S10（本分支已做）**：Goals/Ideas 主要 `requestId` 入口统一 `claimIdem`（kind+canonical hash+resource），同键跨操作/实体/参数 409 `zy/idempotency-conflict`，同体复用；`retry` 控制位不纳入哈希保留未确认重试；反例覆盖 `createIdea→createGoal`、`feedback(more→not-interested)`、`ideaToGoal` 不同 idea/不同 title、同参重放、`to-work` 异 Chat 同键 409。`work-outcome`/`idea-owner-note` 也做 kind/参数冲突校验；保留旧 `o:` 游标解码。
- **S12（本分支已做）**：服务端锚点游标（动态前插不重复、删除锚点回退 offset）+ 列表 `pageVersion`；客户端 `_generation`/API 身份/游标一致性校验 + 按 ID 合并去重（Feed/Ideas/Goals）；`zy_life_state.dart` 分析 0 issue。延迟 A→B 主机、刷新并发分页等端到端 UI 反例未全部新增 Flutter 用例（现有 home/api 测试通过），列为待补测试项。
- **S05（不在本分支）**：多子任务 identity 属 Chat P0 分支 `d/b23-chat-receipt-fix`（`muse-tasks.js`/`control.js` 等）；本分支按 GPT“保持各已授权分支独立”未抢改，也未修改 C 分支/共享权限真源。
- **真实模型/真机/部署**：E2E 使用本地合成回环模型（`zy-loopback/scripted-goal`）验证真实宿主协议、真实原生任务与真实文件/取消路径，**不是真实模型质量/费用实测**；未调用 `antdigital-maas` 等付费模型、未新增付费授权；未打包/未部署/未改 3080/3081；真机 App TLS/多日自然运行仍为主人后验。
- **验证边界**：隔离前缀为已装 B23 rc.4 副本，未按锁重新构建/未重跑 `verify_candidate.py`；主流程证据来自持久化 `state.json`、`runs run-0001..0009`、保留的 p2/p3 宿主日志与最终证据 JSON（一次重跑覆盖了 p1 阶段日志，但 state/最终证据为同一真实流程产物）；语义验收只在无机械 checks 的非 files 步骤触发，`files` 步骤强制 file-* 机械核验；语义判定基于原生摘要/复核状态，不读取未声明的任意文件内容；内容级语义 grader 仍为后续增强项。
- **其它限制**：单进程 `goalFlight` 单飞；语义验收/规划共用后台 `growthModelSelection`（独立 verify run 记账）；达限等待主人调高 `limits`；`mock-llm.mjs`/隔离配置仅存本机 `run/goal-autonomy`，不入库。

## 5. A 统一候选的实际合并与回归（2026-12-29，独立候选，未部署）

- 以 D 主线 87f41f4e3 和 Goals 69151627 为双父，保留主线原生策略、浏览器、MemOS、单一幂等/分页。Goals 的分步 dispatch、只读交付核验、可信 native outcome、普通目标内部自动完成及主体撤回机制不回退；外部结果伪造拒绝、主人标注与可信结果分开。单一 requestId 绑定操作、实体、Chat、已确认目标和步骤，不因重放重派；保留具体 409 idempotency-conflict。
- 语义 pass 每个子项都必须有真实非空（至少4字符）引文，不能让一条真引文替另一条伪造引文背书；添加混合/缺失/全真引文测试。保留 D 的排序键+id keyset，补已删除锚点反例；Flutter 添加旧宿主延迟分页与刷新中旧响应竞态，真实断言新列表、不重复追加、loadingMore 不被旧请求清除。主人明确暂停目标后，普通标注不会自动恢复。
- 独立候选本地 Node（合成适配器）五套目标/生命系统/点子/原生任务相关测试、Flutter 三套（含新增分页竞态）均通过。Flutter 使用本地缓存依赖、关闭代理仅针对 loopback 测试；不提交 pub get 自动修改的版本锁与插件注册器。真实 rc.4 多日/Work E2E 仍引用上文原固定证据，本轮不假称重跑原流程。没有真实模型调用、正式部署、改 3081 或付费。
