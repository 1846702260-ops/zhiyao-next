# MemOS 完整记忆模式 + 独立学习模型：隔离候选与切换方案（2026-12-28 夜）

范围：接续原 `REPORT.md` / `HOSTLLM-REPORT.md`；同一分支 `e/memos-native-audit`。
**未改正式 B23 / 3081 / 3080 / 18816，未部署、未升级、未迁移、未打开 zy-life 自动成长，
未新增真实付费学习调用。** 隔离用本地 mock，仅合成数据。
正式事实沿用：`lightweightMemory.enabled` 当前生效、38 次 lightweight 启动 / 149 次轻量 capture；
149 条私有 trace、64 sessions、owner `deepseek-harness/zy-ec012`；本轮全部只读核对，未动历史 DB。

## 1. 版本选择

| 项 | 2.0.16-beta.1（已装） | 2.0.22（官方 2026-12-19 发行） |
|---|---|---|
| npm tarball | 原 `file:...2.0.16-beta.1.tgz` 已缺失，见 §5 | 已下载校验：`sha512-Bkc8IEwNUpHbHrxD3g1GLDU7GPG57etpvocF+HGtdP1CRImpxjPBfuj8vZJXJ79gG+JKLTYWzOOIXVpAIT61Tg==`，shasum `0ec621a83bce88c174da84c0cf0640c1e524ef1f` |
| 固定 tag | 现装树/本地源码同版本 | `memos-local-plugin-v2.0.22` → commit `6ad3d6f3f057fe78e0824fa0782667a02900439d` |
| Node/peer | engine `>=22`；DSH peer 含 `0.3.0-rc.1..rc.4` | 同样 `>=22`、peer 同样含 rc.4；宿主使用的是 Node 24，满足 |
| 文件差异 | — | 2.0.22 共 879 文件，已装 878；**core/viewer/DS adapter 全部同 SHA**。仅多 `telemetry.credentials.json`，改 `package.json` 版本、`adapters/hermes/plugin.yaml` 版本 |
| host-llm 缺陷 | `createGenerateOptions` 故意不带 sessionId | **同 SHA，仍未修**（`72b3b38f…`） |

隔离 2.0.22 实测：在同 rc.4 上启动、读取复制 DB（既有 L1/L2/L3/skill）、运行会话与 capture hooks、
原生 import + rebuild、重启 readback、full 模式负向样本均成功；`tr_v2022_probe` 在重启后仍可见。
未重跑完整 2.0.22 正向 L1→L2→L3→skill 链（代码与 2.0.16 同文件）；复制轻量配置下自动召回未观测注入，
不据此声称 2.0.22 正向召回已验。B23 桥/协议兼容性由四个 adapter 文件与 2.0.16 完全同 SHA 支撑。

**选择建议：保持已装 `2.0.16-beta.1`。** 2.0.22 没有新增功能代码，也不修 hostLLM；换版本徒增锁/快照
变动。若主人想用 2.0.22：使用已校验新 tarball，新 integrity 如实记录，不假称原锁；按 §4 相同切换/回滚。

## 2. 隔离完整模式候选（2.0.16-beta.1，独立 openai_compatible）

配置模板：`fullmode-config.template.yaml`（占位符，生产不直接照抄测试阈值）。
隔离生效值：`llm.provider=openai_compatible`、endpoint 本地 mock、model `synthetic-independent`、
`apiKey="__memos_secret__"`（从环境 `LLM_API_KEY` 读取）、`fallbackToHost=false`、
`hostLlmEnabled=false`、`lightweightMemory.enabled=false`；`l3Llm`/`skillEvolver` 留空继承主独立 provider；
Viewer 只绑 `127.0.0.1`；测试用阈值（`feedbackWindowSec=2`、L2 `minSimilarity` 等）仅隔离调参，
生产模板保留原生默认；所有 MemOS 调用必须去独立 endpoint（`fullmode-independent-ops.jsonl`），
DSH 主模型调用留在另一个 mock（`fullmode-host-main-requests.jsonl`）。

### 2.1 完整链结果（同一 owner `memos-full-audit`）

- L1：每次 turn/end 写 trace；关闭完整 episode 后产生 reward；L2 2 条 active policy
  （`合成策略 synthetic_full_policy`、`Ops backup runbook`）；L3 1 条 world model
  （`合成世界模型 synthetic_full_world`）；skill 1 条 active（`synthetic_full_skill`）。
- 成功样本链：多轮合成任务→L2/L3 触发；`fullmode-summary.json` 的 `full16.db` 为最终计数。
- 失败样本（2.0.22 复制 DB full 模式）：`SAT_FAIL` trace `value=-0.39, priority=0`，reward 返回负值，
  L2 `eligibleCount=0`、没有为失败样本新建 policy/world/skill；只留下真实负向 L1 trace（不写假成功经验）。
  已有 policy 的 support 由此前成功样本更新，非失败样本贡献。
- 技能：结晶先写入 `candidate`，隔离 `candidateTrials=1` 触发 `skill.auto_promoted` 变 active；
  `trialsAttempted=0`（没有走真实 trial/feedback 循环）。真实技能试用与长期质量仍需后验。
- 重启 readback：停止/重启隔离宿主后计数保持；新未见样本请求（`FRESH1`）的 main 请求
  实际带 `<memos_context>` 且出现 `synthetic_full_world`，`POLICY_B5` 前次已观测 `synthetic_full_skill`；
  recall 消息 source=`plugin:memos-local-memory`。自动召回只注入数据，不授予权限。
- 模型切换：主会话改走 `plain-test/deepseek-v4.1-flash-plain` 时，DSH 主请求去 host mock；
  MemOS 的 `retrieval.filter`/`session.intent.classify`/`capture.summarize` 仍全部去独立 mock，
  provider=`openai_compatible`、model=`synthetic-independent`、带 dummy Bearer，未回退 host。
- 暂停/恢复：通过原生 `PATCH /api/v1/config` 写
  `algorithm.lightweightMemory.enabled=true` → 重启宿主后只做 lightweight capture（无 reward/L2/L3/skill），
  `traces/episodes` 仍增长、普通记忆保留；再 PATCH 为 `false` → 重启后 reward/L2/skill 重新运行并触发 L3。
  普通自动记忆/检索开关未被学习模式切换破坏；原始 L1 保留待恢复。
- 故障：独立 provider 关闭（断网）时 turn 正常（129ms），仅 L1 增加、L2/L3/skill 计数不变，
  health 记录 `fetch failed`；恢复 provider 后 intent/capture 调用恢复。返回 429 时 turn 正常，
  日志显示上游 429 重试后降级，无新 policy/world/skill，无 host 回退。慢响应/超时：
  recallTimeout=1000ms + aux 延迟 2500ms 时 turn 451ms 返回、capture 后台 3.3s 完成；
  provider timeout=1000ms 时 turn 1191ms 返回，后台 reward/L2/L3 超时/abort、无假记录、无 host 回退。

### 2.2 轻量 vs 完整性能（同 4 条合成任务，本地 mock，n=4）

| 指标 | 完整模式 | 轻量模式 |
|---|---:|---:|
| turn 完成延迟 p50 / p95 | 260 / 673 ms | 328 / 1188 ms |
| retrieval `totalMs` p50 / p95 | 48 / 65 ms | 99 / 610 ms |
| 后台模型调用 / 任务 | 8.0 | 2.0 |
| 后台估算 Token / 任务 | 8,583 | 1,723 |
| 宿主进程峰值 RSS | ~489.7 MiB | ~537.6 MiB |
| CPU 时间 / 平均占用 | 4.65 s / 26.8% | 5.50 s / 30.2% |
| memos-home 磁盘增量 | 28 KiB | 131 KiB |
| 任务完成/关闭 | 4/4 | 4/4 |

说明：n=4、短时间、缓存冷热与 ONNX/DSH 基础进程影响大；延迟反而完整略低是采样波动，不拿来
证明完整更快；RSS 是 Node+DSH+ONNX 整体而非 MemOS 单独，磁盘增量含 WAL/压缩噪声，不是容量上限。
未触发“可用内存低于 200MiB 才停”（运行期间进程峰值约 0.5 GiB量级，真实系统可用内存未达到停止线）；
未对真实模型做 Token/费用实测。完整模式的背景模型调用与 Token 显著高于轻量（本样本约 4× 调用、
5× 估算 Token），这是完整学习的预期成本；生产默认阈值更高/长时运行开销需后验。

## 3. 设置与控制契约（不新建后台/不新建 Agent）

- 模式/学习暂停：原生 `algorithm.lightweightMemory.enabled`（Viewer 的“memory self-evolution”反向开关），
  通过原生 Viewer 或 `PATCH /api/v1/config` 写入，**生效需重启 DSH 宿主的 MemOS 插件**（隔离实测）；
  `GET /api/v1/config` 可回读且密钥被 mask。二者共用同一 config.yaml，不要求改代码或新后端。
- 独立模型：`llm.provider=openai_compatible`、`llm.endpoint`、`llm.model`、`llm.fallbackToHost=false`；
  `apiKey: "__memos_secret__"` 从 `LLM_API_KEY` 读取，或文件 `0600`；密钥不上 Git/日志/聊天。
  可选 `l3Llm`/`skillEvolver` 独立槽位；不填则继承主独立模型（本次 L3/skill 实际都打到同一独立 provider）。
- 权限/边界：Viewer 仅绑 loopback；不改 MemOS owner/namespace；不把独立 provider 联系人信息写入记忆；
  D 的 Chat 工具/开发与 C 客户端不在本轮改动；原 Chat `allow:[zy_read]` 差额仍由 D 负责。
- **原生无“每日 Token/费用预算”字段**：只能靠 `llm.timeoutMs/maxRetries/maxTokens`、provider 的额度/配额、
  以及手动暂停/恢复学习控制成本；不能假设自动“预算耗尽即暂停”。`fallbackToHost=false` 保证不会
  悄悄转用主模型/付费路由。原始经验保留在 L1，恢复后可按原生机制继续。
- 自动成长总开关：zy-life `schedule` 仍保持 off，未改 Feed/Ideas/Goals/approvals/budget；
  MemOS 完整模式只影响 MemOS 记忆学习，不等同于打开 zy-life 自动 Work。C 额度暂停期间不派新任务。
- 给 C/D 未来整合的最薄契约：只暴露上述原生 config 字段与 Viewer/config API 的读写，不需要新接口；
  切换前先备份 DB/config，切换后重启宿主，按 `GET /api/v1/overview`/`traces`/`policies`/`skills` 回读；
  无真实模型/新密钥时不要启用独立 provider。

## 4. 正式切换与回滚方案（未执行，待主人批准）

1. **只读备份**（由主人/后续授权执行）：冻结或短暂停 3081 前，备份正式 MemOS home
   `~/.local/share/zy-ec012/dsh-home/memos-ec012`（DB/WAL/config）与 MemOS profile 行/config；
   记录 DB integrity、owner=`deepseek-harness/zy-ec012`、149 traces/64 sessions 基线。
2. **配置切换**（保持 2.0.16-beta.1；保持 `profileId=zy-ec012`、原 home、原 owner）：
   - `algorithm.lightweightMemory.enabled: false`（完整模式）；
   - `llm.provider: openai_compatible`、独立 endpoint/model、`fallbackToHost:false`、apiKey 占位/env；
   - MemOS profile 行改 `hostLlmEnabled:false`（单独明确不借 DSH 会话 route），保留
     recall/capture/tools true、viewerPort 18816、recallTimeoutMs 3000、viewer loopback；
     `tools`/hooks/Chat 工具权限不动（D 负责）。
   - 保留既有 149 条私有 trace/64 sessions；不批量导入/不触发历史全量再学习；旧 lightweight
     episode 带 lightweight 标记，不会自动进入完整 reward/L2/L3；只对新回合完整学习。
   - 独立凭据用主人已批准的低成本/免费 V4.1 Flash（或显式 HY4）API；先用无隐私合成/公开任务
     小样本验证真实配额、路由与费用；真实长期学习与语义质量为后验，不在本轮宣称。
3. **重启/验收**：重启 3081 插件后 `GET /api/v1/health` 确认 provider=`openai_compatible`、
   model=独立模型、lastError 无 MissingSessionID；跑一条无隐私合成/公开任务确认 L1、reward、L2、
   预算/暂停、回退；确认 Viewer 仅 loopback；确认 owner/历史计数不变。
4. **回滚**：恢复备份的 MemOS config/profile 行（`lightweightMemory.enabled=true` 或原值、
   `llm.provider` 原值/`hostLlmEnabled` 原值、恢复原 apiKey/endpoint），重启宿主；
   若配置切换未迁移 DB（当前同版本，不需要迁移），直接回退配置即可；新生成 L2/L3/skill 行可保留或
   从备份 DB 还原（二选一，操作前记录）。回滚不需要 DSH/Chat 改动，不影响 D 的 Chat 工具接线。
5. **正式升级 2.0.22（可选、暂不推荐）**：使用已验证 tarball `sha512-Bkc8…` 更新锁，独立快照
   当前 2.0.16 包与 DB；锁的旧 tarball 缺失问题见 §5；任何锁变更属依赖变更，需主人单独授权。

## 5. 原 tarball 缺失/恢复交付提醒（沿用 HOSTLLM-REPORT）

- 锁所指 `~/AI工作区/Dsh ZhiYao/memtensor-memos-local-plugin-2.0.16-beta.1.tgz` 仍不存在；
  常见目录无同名 tarball；正式已装树与本地源码 `~/AI工作区/dshzhiyao/upstreams/memos-src/apps/memos-local-plugin`
  同为 `2.0.16-beta.1`，`dist/adapters/deepseek-harness/{index,host-llm}.js` SHA 与正式一致；
  可据此制作同版本快照/重建包，但不能假装匹配原 lock 的 `sha512-/1A2V…`。
- 2.0.22 已验证的 npm tarball 是新来源，新 integrity 如上，不含原锁来源；下载包已在本轮临时目录，
  已记录 SHA/integrity/tag，不留在正式环境。任何重装/升级/锁更新需主人确认与受控快照。

## 6. 证据

- `fullmode-summary.json`（版本差异/2.0.22 验证/完整链/故障/性能/暂停恢复数据）
- `fullmode-perf-full.json`、`fullmode-perf-light.json`、`fullmode-perf-prompts.json`
- `fullmode-independent-*.jsonl`、`fullmode-host-main-requests.jsonl`（本地 mock 请求元数据）
- `fullmode-session-*.json`、`fullmode-restart-readback.json`、`fullmode-route-switch-turn.json`、
  `fullmode-offline-turn.json`、`fullmode-quota-turn.json`、`fullmode-timeout*.json`、
  `fullmode-pause-turn.json`、`fullmode-resume-turn.json`、`fullmode-compat-2022-*.json`
- 测试夹具：`fullmode-mock-llm.mjs`、`hostllm-test-hook.mjs`、`driver.mjs`（新增 `/memos-audit/stats`）。
- 本轮隔离目录已清理；正式 3081/3080/18816、MemOS 已装树/DB/config 未触碰；正式 `hostLlmEnabled`
  旧路线行为仍保留（见 HOSTLLM-REPORT），本轮不因旧 route 问题阻塞独立 provider 候选。

## 7. 复审差额补充（2026-12-29 凌晨）

按 comment `8156091743` 补了无活跃回合的原生 stale/dirty 后台恢复、在途/暂停契约、技能 trial 与同/跨 owner 反例：
见 `FULLMODE-REVIEW2-REPORT.md` 与 `evidence/review2-*`。新增前置条件：正式学习启用前必须由主人确认
独立 provider 的额度/硬限额；原生无每日预算。技能实测 trial 反馈写入但后续重建把 candidate 重置回来，
未稳定 active，不能作为正式技能启用依据。
