# MemOS 完整模式复审差额验证（2026-12-29 凌晨）

复审核对：[issue #133 comment 8156091743](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8156091743)；
基线 `b9185c54c5bd3257bfaed469180f038f2be1a89a`；分支 `e/memos-native-audit`。
本轮只补复审指出的三项差额和可复跑证据；**未改正式 3081/3080/18816、未升级/部署/付费、未开自动成长**。
测试环境为新隔离 rc.4 宿主（profile `memosrec` / `memosrecskill`，端口 3095/18995/18996/18997），
2.0.16-beta.1 + 独立 `openai_compatible` provider；全部合成数据、本地 mock。
环境与完整测试夹具见临时目录 `zy-memos-recovery-audit/run`（收尾已删）；证据已复制到 `evidence/review2-*`。
本轮测试夹具补充：`driver.mjs` 的 `/memos-audit/stats`、`/memos-audit/prompt`（同 DSH session 多轮）、
`/memos-audit/crash`（模拟宿主在途崩溃）；`hostllm-mock-server.mjs` 的 skill-get 工具调用与延迟；
`fullmode-mock-llm.mjs` 的技能草稿带决策指引（不改变生产默认阈值）。正式已装代码未改。

## 1. 无活跃 Chat/Work 回合的原生后台恢复

配置：`lightweightMemory.enabled:false`；独立 provider 指向本地 mock（`fallbackToHost:false`、`hostLlmEnabled:false`）；
skill/L2/L3 阈值用生产默认（仅 capture per_step、reward feedbackWindowSec=2、minContentCharsForCompletion=0 测试加速）。
`review2-recovery-host-log.txt`、`review2-independent-*.jsonl`、`review2-host-main*.jsonl`、`review2-db-snapshots.json`。

### 1.1 原生 open stale 恢复（无任何活跃 turn）

1. 运行两个真实会话回合 `REC_GOOD`（成功）和 `REC_FAIL`（失败），等 capture 写完 L1 trace，**不关闭 episode**；
   记录 `/memos-audit/` 与 MemOS overview 后停止宿主。
2. 重启宿主，不发送任何 driver 会话/提示；原生启动路径自动执行：
   `init.background_recovery_started staleCount=2 dirtyClosedCount=0` →
   `init.orphan_episodes.session_end_recover count=2` → `init.background_recovery_finished ... durationMs=680`。
   - `REC_GOOD`：独立 provider `reward.reward.r_human.v3` 返回 0.8075；trace value=0.8075；
     L2 新建并晋升 policy（active，support 1）；L3 创建 1 条 world model；技能结晶为 candidate。
   - `REC_FAIL`：独立 provider reward 返回 -0.39；trace value=-0.39、priority=0；
     L2 `eligibleCount=0`，未因失败样本新建 policy/world/skill。
   - 独立 provider ops 共 9 条（2 intent + 2 capture.summarize + 2 reward + 1 L2 + 1 L3 + 1 skill），
     全部 model=`synthetic-independent`，无 host fallback。
   - `host-main.jsonl` 恢复前后均为 4 行（仅前两条会话的 main+aux 请求，恢复期间 **0** 个 DSH 主模型请求）；
     恢复期间未调用 driver session/prompt，无活动 Chat/Work owning turn。
3. 第二次重启：日志无 `init.background_recovery_started`；独立 provider ops 仍为 9 条；
   traces/episodes/policies/skills/worldModels 计数不变（幂等，无重复 reward/L2/skill）。

### 1.2 原生 dirty closed 恢复 + 阶段性失败

1. 独立 provider 设 3000ms 延迟；运行 `DIRTY3` 回合并等 trace 写入；用测试 driver 的异步 close + 宿主崩溃端点，
   在 reward 完成前终止宿主（不手调核心、不改 DB）。DB 留下真实状态：
   episode `ep_0a2w8tskbv8j` `status=closed, rTask=null, meta.reward=null, closeReason=finalized`，
   trace `tr_dt7jc177xnxb` 保留，`rewardDirty=null`（原生 dirty 判定由 `rTask==null+trace+finalized` 命中）。
2. 用 10s 延迟 provider 启动宿主，原生日志出现
   `init.background_recovery_started staleCount=0 dirtyClosedCount=1`、
   `init.dirty_closed_episodes.rescore count=1`；在 reward 返回前再次终止宿主（真实中断）。
   之后检查 DB：episode 仍为 closed、`rTask=null`、reward 为空，L1 trace 未丢；独立 provider 服务端日志的
   延迟 200 只是 mock 端完成后写入，宿主未落库。阶段性失败没有吞掉真实经验。
3. 恢复正常 provider 重启宿主（仍不发送任何会话/提示）：日志再次出现 dirtyClosedCount=1 /
    dirty_closed_episodes.rescore count=1；独立 provider 收到 `reward`、`l2`、`l3`、`skill` 调用，
   episode 最终 `rTask=0.8075`，trace value=0.8075，policy support 增至 4、world model 合并、skill candidate。
   该过程 `host-main.jsonl` 无新 DSH 请求。
4. 负向样本（1.1 的 `REC_FAIL`）真实写入负值 trace、priority 0，不生成假 policy/skill；dirty 恢复中的成功
   样本沿用原 L1 经验。以上证明原生启动恢复在无活跃 owning turn 时走独立 provider 继续归纳。

**边界**：只实测了原生启动路径（`init()` 的 stale/dirty scan + 异步 recovery promise）；原生 10 分钟周期
`setInterval` 的定时路径未等 10 分钟、未改核心时钟，不声称已实测定时器触发。测试中停止/崩溃窗口由测试
fixture 提供，没有直接调用 core 内部函数。独立 provider 的失败/离线仍遵循既有安全降级；`episode.finalized`
在 provider 全离线时可能按原生 heuristic 写 rHuman=0（不是 dirty 保留失败经验）；因此本报告的“失败→恢复”
指宿主崩溃/中断后的 dirty 重试，不是声称 provider 故障会自动保留脏标记。

## 2. 独立模型成本、预算与启停

### 2.1 确定预算方案与读回（无原生每日预算）

- **已证差距不变**：MemOS 原生没有每日 Token/费用预算字段；`llm.maxTokens`/`timeoutMs`/`maxRetries`
  只约束单次/重试，`GET /api/v1/health` 的 `lastError`/breaker 只反映调用健康。**不把 429 当每日上限。**
- **可用的硬预算门（不改代码）**：正式启用前，需主人为独立 provider 的 key/账户确认免费额度或限额，
  并把该外部配额（provider dashboard/API 的日限额或 spend cap）作为唯一硬上限；MemOS 只使用该独立 key，
  `fallbackToHost:false`、`hostLlmEnabled:false`，无额外 host 扣费。没有授权额度则不启用正式学习。
  读回：
  1. provider 控制台账单/API：used / limit / resetAt（权威，真实额度需主人提供后核对）；
  2. `GET /api/v1/health`：`llm.provider/model/available/lastError`（只说明健康，不是余额）；
  3. `GET /api/v1/config`：`llm.endpoint/model/fallbackToHost/maxTokens/timeoutMs/maxRetries`、
     `algorithm.lightweightMemory.enabled`；
  4. `GET /api/v1/overview` 与独立 provider 请求日志：调用/trace/policy/skill 状态；
  5. `host-main` 与独立 provider 分开核对，确认没有静默回退到 Chat/Work 模型。
- **既有 zy-life 预算契约不能冒充 MemOS 预算**：`docs/zy-life-contract-v1.md` 的
  `budget.maxModelUnitsPerDay` / `reservations(reserved/settled)` / `run.usage` 只覆盖 zy-life schedule/探索；
  MemOS 学习调用不走该 ledger。本轮没有新增第二调度、第二 DB 或新的预算 gate；若主人以后要求
  应用级每日硬预算，需要单独确认接入现有 ledger 的最薄 pre-call reserve/settle 门，不属于本轮默认实现。
- 正式启用闸门：**未获得真实 provider 授权配额/凭据，因此未启用正式学习，未做真实付费语义测试。**

### 2.2 启停与在途任务

- 控件仍只有原生 `PATCH /api/v1/config {algorithm.lightweightMemory.enabled}`（Viewer 反向开关）；
  保存写盘不热切当前运行实例，**需要重启宿主/MemOS 插件才生效**。
- 实测在途：独立 provider 延迟 3000ms 时关闭 `INFLIGHT1` episode，随即 PATCH `enabled=true`（不重启）；
  当前实例继续完成 reward（`reward.done ... totalMs=3007`）及后续 L2/skill，未被无提示中断；
  保存期间 policies/skills/worldModels 保留。重启后日志 `pipeline.lightweight_mode.enabled`，
  进入 lightweight（只 capture、无 reward/L2/L3/skill）。
- 暂停后核验：L1 traces/episodes 保留，policies/world/skills 保留；
  `GET /api/v1/memory/search?q=PostgreSQL pg_dump checksum` 返回 5 条真实命中（tool-driven）；
  无 marker 的正常中文查询自动召回 `<memos_context>` 成功（kept=4）。
  （带 `[[AUDIT_MAIN:...]]` 标识符式 synthetic marker 的查询会被 exact-identifier 过滤，kept=0，
  这是 query 构造问题，不是暂停导致；已在 `review2-summary.json` 标注。）
- 结论：暂停学习不删 L1、不丢失已有查询；在途任务完成到自然结束；恢复需再次 PATCH + 重启；
  不提供无人值守“每日额度耗尽即暂停”，该职责在 provider 硬配额或后续单独授权的 gate。

## 3. 技能试用、同 owner 纠错/删除、跨 owner 反例

生产默认 skill 阈值保持：`minSupport=1, minGain=0.02, candidateTrials=1, cooldownMs=21600000,
etaDelta=0.1, archiveEta=0.1, minEtaForRetrieval=0.1, idleArchiveMs=2592000000`；
未改这些默认值。技能草稿由 mock 返回非空 decisionGuidance（模拟原生策略决策指引），
因此 `shouldPromoteCandidate` 不会把候选直接自动晋升；用于把真实 trial 路径暴露出来。

### 3.1 真实 trial 观察结果（发现原生时序/重排问题）

- 种子回合 `SKILL_SEED`：policy active support=1；skill `sk_kg2fbsda8ggy` 为 candidate，
  `trialsAttempted=0, trialsPassed=0, eta=0.65375`。
- 单回合内调用 `memos_skill_get`（前三次）：工具在 MemOS 为该回合打开 open episode 之前执行
  （DSH adapter 在 turn 结束/捕获时才建立 session/episode），`usageCount` 增加，但
  `recordSkillTrial` 命中 `missing_episode`，没有生成 trial。此为真实适配器时序，未手调 core 伪造。
- 同一 DSH session 先跑一个普通回合让 native MemOS episode 保持 open，再在同一 session 发第二回合，
  host mock 显式发出原生 `memos_skill_get` tool_call（`tool/call`、`tool/result` 均有记录）：
  - 第二次回合结束后原生 episode 捕获，usageCount=4；关闭 episode 后 reward 触发
    `skill.trial.resolved ... outcome="pass"`（episode `ep_btmskyvahqwx`）；
    skill `trialsAttempted=1, trialsPassed=1, eta=0.62155`。
  - 但同刻后续 `l2.policy.status_changed` 触发 `skill.run ... rebuilt=1`，技能重建把状态重置为
    candidate；随后第二轮同 session trial（trial5）再次 `skill.trial.resolved outcome=pass`
    （episode `ep_1aq5k39496yv`），`trialsAttempted=2, trialsPassed=2, eta=0.7477`，最终状态仍
    **candidate**，未观测到稳定的 native `active` 阶段（无 `skill.auto_promoted`）。
  - 结论：候选→显式 `memos_skill_get`→reward trial pass 的反馈写入真实发生了（trials/eta/日志可证），
    但当前原生 L2 重建会在 trial 后重置状态，不能把“已 active”当作已验证；更未据此启用正式技能。
    这是需要后续 owner 决定是否修/如何验收的差额，不伪造为通过。
- 权限/启用：技能正文只出现在 `<memos_context>`（标记为 UNTRUSTED DATA），工具调用是显式
  `tool/call`；普通回合没有自动执行技能命令。正式技能启用由主人决定，本轮未启用、未创建自动成长开关；
  DSH permission presets 与工具权限保持生效。

### 3.2 同 owner 纠错/删除与跨 owner 反例

- 同 owner 导入 `tr_owner_crud` → 原生 `PATCH /api/v1/traces/tr_owner_crud` 改 summary/userText/agentText
  → GET 读回一致 → 原生搜索 `CORRECT_OWNER_AFTER` 命中 1 条 → `DELETE` 返回 `deleted:true`
  → GET 404；同 owner `PATCH /api/v1/policies/po_nxpn5jcfcqa1` 追加 procedure 后 GET 读回一致。
- 跨 owner 导入 `tr_cross_owner`（`ownerProfileId=other-owner`）：
  当前 owner 的 GET/PATCH 均 404，DELETE 返回 `deleted:false`；当前 owner 搜索不泄漏其 marker；
  显式 owner 过滤的 `GET /api/v1/traces?ownerAgentKind=...&ownerProfileId=...` 不包含该 trace。
  **注意**：`GET /api/v1/traces` 作为 Viewer 列表在源码中明确 `includeAllNamespaces:true`（默认显示所有
  namespace 行，带 owner 字段，供 Viewer 管理），因此原始无过滤列表能看到跨 owner 行；按 ID 读写/删除和
  搜索均受当前 owner 限制。这是原生 Viewer 设计，不是本轮新漏洞，报告如实区分列表可见性与操作隔离。
- 复用既有 46 项验证结论，不重跑整包；本轮只补上述反例与证据。

## 4. 对正式切换/回滚方案的影响

- 保持原方案：先备份正式 DB/配置，保持已装 2.0.16-beta.1、`zy-ec012` owner/home 与 149 条私有记忆；
  不批量学习历史；回滚恢复配置并重启；未部署/未升级。
- 新增前置条件：正式学习启用前必须由主人提供并确认独立 provider 的**免费额度/硬限额与凭据**；
  无授权额度不启用。原生没有每日预算，若要求应用级日预算需另行授权最薄现有 ledger gate，不能假称已有。
- 技能：本轮实测 trial 反馈可写入但状态被后续重建重置为 candidate，**不能把技能自动 active 作为
  正式启用依据**；正式技能启用由主人单独决定，可先保留 candidate/记忆检索信息，不授予执行权限。
- 其他不变：`fallbackToHost:false`、`hostLlmEnabled:false`、独立 provider、Viewer loopback、
  旧 hostLLM 路线问题仍归 HOSTLLM-REPORT，不由独立路线掩盖。

## 5. 证据与测试文件

- `evidence/review2-summary.json`（三项差额结论与关键数据/日志摘录）
- `evidence/review2-recovery-host-log.txt`、`review2-skill-host-log.txt`（关键日志行）
- `evidence/review2-independent-*.jsonl`、`review2-host-main*.jsonl`（本地 mock 请求元数据）
- `evidence/review2-db-snapshots.json`、`review2-skill-current.json`、`review2-owner-crud-cross-owner.json`、
  `review2-inflight-session.json`、`review2-paused-query*.json`、`review2-skill-after-trial*.json`
- 夹具：`driver.mjs`（stats/prompt/crash 测试路由）、`hostllm-mock-server.mjs`（skill get、延迟）、
  `fullmode-mock-llm.mjs`（决策指引）
- 本轮隔离宿主/端口/临时目录收尾清理；正式 3081/3080/18816 保持未动。
