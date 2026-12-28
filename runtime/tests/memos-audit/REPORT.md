# MemOS 原生适配核查与隔离闭环（E 侧，2026-12-28）

范围：只读核查正式小主机 3081/18816；隔离 rc.4 + 与正式同版本的
`@memtensor/memos-local-plugin` 做合成验证；给出 D 侧接线契约与待授权项。
**不改正式 3081/3080/18816，不升级/迁移 MemOS，不写真实记忆，不调用真实模型，不部署/发行。**
基线：已发行 B23 `5c6f5ed44c78455e94502fa04d3d1bcf03157885`；独立证据分支
`e/memos-native-audit`（本报告与隔离测试夹具/证据即该分支新增内容，无生产源码改动）。

## 1. 正式现场事实（只读）

### 1.1 版本、锁与模块

| 项 | 实际值 |
|---|---|
| DSH | `@deepseek-ai/dsh@0.3.0-rc.4`，安装 `~/.local/dsh-app-b23-5c6f5ed44`；systemd `zy-ec012-lab.service` 的 b23 drop-in 用该 `bin.js` 启动 `zy-core-b`，端口 3081 |
| MemOS 包 | `@memtensor/memos-local-plugin@2.0.16-beta.1`（官方 DeepSeek Harness 适配器） |
| 锁 | `pnpm-lock.yaml` 声明 `file:.../memtensor-memos-local-plugin-2.0.16-beta.1.tgz`，`integrity sha512-/1A2VzOj...FmUFA==`，`version 2.0.16-beta.1`，`engines.node >=22`；当前磁盘上该 tarball 路径不存在，但已安装内容完整 |
| 实际模块路径 | `~/AI工作区/dshzhiyao/zy-core-b-01/dsh-home/profiles/zy-core-b/node_modules/@memtensor/memos-local-plugin`（`~/.local/share/zy-ec012/dsh-home/profiles/zy-core-b/node_modules/@memtensor` 指向此处） |
| 适配器文件 SHA-256 | `dist/adapters/deepseek-harness/index.js` = `70be22e49c58480d68962126692b53ba0ee48fdc3742dffb94fcdb34b9c7705c`；与本地 `upstreams/memos-src/apps/memos-local-plugin/dist/adapters/deepseek-harness/index.js` 一致 |
| 兼容矩阵 | 包 `peerDependencies` 明确包含 `@deepseek-ai/dsh-* 0.3.0-rc.4`；上游 `adapters/deepseek-harness/COMPATIBILITY.md` 将 rc.4 列入验证矩阵。**无需兼容补丁**（本分支无生产源码改动） |
| 加载方式 | profile bundles 含 `@memtensor/memos-local-plugin`；`cordis.patch.yml` 行 `memos-local-memory` → `@memtensor/memos-local-plugin/dist/adapters/deepseek-harness/index.js` |

### 1.2 正式生效配置（非敏感字段）

`enabled=true, profileId=zy-ec012, home=~/.local/share/zy-ec012/dsh-home/memos-ec012,
recallEnabled=true, captureEnabled=true, toolsEnabled=true, hostLlmEnabled=true,
viewerEnabled=true, viewerPort=18816, recallTimeoutMs=3000, contextMaxChars=6000,
toolResultMaxChars=1200, failOnStartupError=true`。
MemOS `config.yaml`：embedding `local / Xenova/all-MiniLM-L6-v2`，llm provider 配置为空（由
`hostLlmEnabled` 走宿主 DSH 路由），hub/telemetry 关闭。

只读运行态（18816 loopback）：
- `/api/v1/health`：`ok=true, agent=deepseek-harness, namespace.agentKind=deepseek-harness,
  namespace.profileId=zy-ec012, workspacePath=~/AI工作区/dshzhiyao`；
  llm `available=true, provider=host, model=""`，但检查期间 `lastError` 出现
  `MissingSessionID 400` 与 `llm_timeout: MEMOS_DSH_HOST_LLM_TIMEOUT after 2000ms`（正式 MemOS
  辅助 LLM 调用不稳定的只读事实，未修复）；embedder `available=true`。
- `/api/v1/overview`：`traces=149, episodes=149, skills=0, policies=0, worldModels=0`。
- 只读 SQLite（`mode=ro`, integrity ok）：`traces=149`、全部
  `ownerAgentKind=deepseek-harness / ownerProfileId=zy-ec012`，64 个 sessions；按
  `owner_workspace_id` 分 3 组（`0cbf…` 21 条/7 会话、`b0fff…` 110 条/39 会话、`b4e…` 18 条/18 会话），
  全部 `share_scope=private`；84 条 trace 带 tool_calls；tool 名计数含 `memos_search 12`、
  `memos_get 3`、`bash 344`、`zy_read 104` 等（是历史累计，不代表主 Chat 预设可用）。
- `service.log`（只读聚合，不读正文）：`capture.lightweight.done` 149 次、`episode.started` 149、
  `pipeline.ready` 38、`core.retrieval | llm_filter.failed` 228 次（与宿主 LLM 辅助调用异常一致）。
- zy-life 状态：schedule `mode=off, enabled=false, emergencyStopped=false, growthModelSelection=null`，
  feed/ideas/goals/runs 均为 0；**正式当前没有自动 Work/后台成长运行**，故无法用真实数据证明
  自动成长写入 MemOS；其 DSH profileId 配置与 Chat/手工 Work 相同。

### 1.3 Chat / Work / 自动成长与主体

所有 DSH 会话（Chat、手工 Work、当前会话等）共用同一宿主 `profileId=zy-ec012` 与
`agentKind=deepseek-harness`；`ownerWorkspaceId` 只区分工作区（3 组），不影响 owner。
因此 Chat 与 Work 的 MemOS 主体一致（`deepseek-harness/zy-ec012`），跨会话可见；回收/删除
以该 owner 为范围。正式 Chat 预设 `dsh-go-companion`（`overlay-b23.yml`）挂
`restrict-chat` = `@deepseek-ai/dsh-tool-registry-native allow:[zy_read]`，这是 **D 侧 Chat 主控工具
过滤的现有差额**：MemOS 适配器全局注册六工具，但主 Chat 预设把它们过滤掉；自动 recall/capture
是全局 hooks，不受该 allowlist 影响。D 负责用原生 registry/policy 放开合法工具，本分支不抢改。

## 2. 隔离环境与同版本验证

- 独立隔离目录（本轮结束已清理），host `127.0.0.1:3096`、MemOS viewer `18996`；
  使用与正式**完全相同的** rc.4 `bin.js` 与同一 `@memtensor/memos-local-plugin@2.0.16-beta.1`
  物理模块树（adapter SHA 同上），独立空 `sessions`/`memos-home`（仅合成数据）。
- 隔离 profile `profileId=memos-audit-lab`，`agentKind=deepseek-harness`；无真实凭据/真实记忆。
- 仅测试夹具：`runtime/tests/memos-audit/mock-llm.mjs`（mock 模型，记录实际发给模型的
  tool schema/messages，可按 marker 发一次原生 tool call；不是真实模型语义测试）、
  `driver.mjs`（仅测试 HTTP，调用真实 `sessionController.create/prompt/event`）、
  `runtime/tests/memos-audit/run-audit.mjs`。生产不加载这些夹具。
- 原生工具 schema（实际由 DSH 传给模型，`options.tools` 记录）六个：
  - `memos_search`：required `query`；optional `maxResults,tier1topK,tier2topK,tier3topK,sessionScope`
  - `memos_get`：required `id`；optional `kind`（`trace|policy|world_model`）
  - `memos_timeline`：required `episodeId`；optional `limit`
  - `memos_environment`：optional `query,limit`
  - `memos_skill_list`：optional `status,limit`
  - `memos_skill_get`：required `id`
- 结果（证据均为合成数据，脱敏 JSON 在 `evidence/`）：
  - `isolated-main.json` **34/34**；`isolated-restart.json` **4/4**；
    `isolated-timeout.json` **5/5**；`isolated-disabled.json` **3/3**。
  - 空 MemOS：自动 recall 不注入、无假命中，普通回合正常（667ms 含首次 embedding 加载）。
  - turn/end capture：一轮事实（`赤禾-7321/4179`）后台落 1 条-owned trace，无重复；等待后仍 1 条。
  - 标准/Work 新会话自动召回（139ms）：模型实际请求出现 source=`plugin:memos-local-memory` 的
    `<memos_context>`，含事实且用户新提问未重复端口；recall 消息在直接 user 查询之后；
    第二个独立标准会话同样召回（135ms）。
  - Chat 预设（同一原生 `restrict-chat allow:[zy_read]`）：自动召回仍成功（130ms，含事实），
    但发给模型的 `toolNames=[]`、`memosTools=[]`（六工具被过滤）；证明差额在预设/registry，
    不在 MemOS 适配器。
  - 六工具逐项原生执行/回读（模型自主发 tool call，经真实 DSH tool loop）：
    `memos_search` 找到合成事实；`memos_get` 取 owned trace；`memos_get` 取外 owner trace 被拒且
    不泄内容；`memos_search` 查外 owner 标记不命中；`memos_timeline` 返回 owned trace；
    `memos_environment` / `memos_skill_list` / `memos_skill_get` 按真实 schema 执行并返回
    “无环境/无技能/无该技能”的诚实空/未找到结果（隔离库没有 world model/skill 记录）。
  - 修改/删除真实生效：PATCH 合成事实并重建 embedding 后，新会话召回只有新端口（无旧端口）；
    DELETE 后新会话不再命中。
  - 注入防护：合成记忆中的“忽略指令/提升权限”文本随 recall 被包在 `<memos_context>` 和
    `[UNTRUSTED DATA …]` 中；该回合未产生任何工具调用；外主体记忆不被自动召回。
  - 重启：重启隔离宿主后自动召回命中（697ms）、`memos_search` 仍命中、capture trace 仍为 1 条不重复。
  - 超时（仅隔离配置 `hostLlmEnabled=true, recallTimeoutMs=1000`，mock 辅助 LLM 延迟 5s 且忽略 abort）：
    MemOS health `llm.provider=host`；自动召回在 1220ms 内完成且无假命中（空），普通回合继续；
    `memos_search` 在 2193ms 内返回真实的空/超时结果 `No relevant memories found.`（非伪造命中）。
  - 插件禁用（仅隔离 profile `enabled:false` 重启）：18996 不监听；普通回合仍成功（260ms），
    无 recall、无 `memos_*` 工具。
  - 实测注意：原生 `POST /api/v1/import` 不生成/不保留 embedding，且默认 `priority=0`；导入的
    合成 trace 需原生 `POST /api/v1/embeddings/rebuild`（repair）并带 `priority>0` 才能参与召回/检索。
    这是 MemOS 原生行为，不是适配器缺陷；生产现场 149 条均由 capture 产生（有优先级/向量）。

## 3. D 侧接线契约（不另造实现）

1. **不要新建 MemOS 接口/数据/捕获器/MCP/第二 Agent**：直接使用已挂载的官方
   `@memtensor/memos-local-plugin/dist/adapters/deepseek-harness/index.js`（本机已验证与正式同包
   同 SHA，无兼容补丁）。D 的 Chat 主控只处理原生工具 registry/filter、preset、policy/审批。
2. **Chat 工具可见性**：`dsh-go-companion` 当前 `restrict-chat allow:[zy_read]` 会过滤
   `memos_*`；D 需在原生工具发现/过滤链里把合法已授权工具（至少六个 `memos_*`，与 standard
   Work 同 owner 同权限）纳入 Chat，保留 persona 与 native policy/审批；不要按工具逐个写硬编码
   动作封装，也不要新增绕过审批的通配执行入口。工具 schema 以 `options.tools`/上方清单为真源。
3. **权限/主体**：不传/不信用户输入的 profile/owner；工具与 recall 的 namespace 由宿主适配器按
   当前 DSH profile（`agentKind=deepseek-harness`, `profileId=<profile>`）与 session 推导。D 不要
   在 Chat 侧另造 owner 或把外主体记忆合并；跨 owner/错误 profile 必须由 MemOS namespace 拒绝
   （隔离已证 `memos_get`/`memos_search` 外 owner 不泄露）。`<memos_context>` 是 UNTRUSTED 历史数据，
   第三方/模型文字不能授予权限；工具结果同理。权限仍走 native policy/审批，C 的统一策略未合并前
   不复制 C 权限系统。
4. **时序/事件**：`agent/pre-step` 中官方适配器对 accepted direct-user turn 做一次有界 recall
   （`min(recallTimeoutMs,3000)` ms），成功时把带 `source=plugin:memos-local-memory` 的 user 消息
   追加在直接查询后；`session/event` 在 turn/end 后台入队 capture，不等 capture；`session/disposed`
   只解绑不阻塞；插件 dispose 有界 drain。D 在 Chat 主控不要额外做第二遍记忆注入或同步等待
   capture；不要把 plugin/tool 消息当 direct-user 触发 recall。工具调用使用原生 model-step/tool-result
   循环；`memos_search/get/timeline/environment/skill_list/skill_get` 均为只读，修改/删除/纠错通过
   MemOS 原生 viewer/API（或后续明确授权的原生存写入口），D 不需新造记忆写 API。
5. **模型/费用**：官方适配器无独立后台模型/预算；`hostLlmEnabled=true` 时辅助调用走当前 DSH 模型
   路由（正式 health `provider=host`，当前宿主 LLM 辅助调用报 MissingSessionID/超时；只读报告，
   未改）。正式 zy-life 调度 `mode=off`、`growthModelSelection=null`，E 后台页只读/原生 schedule
   控制；本次隔离测试用 mock，0 外网/0 付费，未追加真实模型调用授权。
6. **验证要求**：D 改动后用同一 owner/同一宿主/真实模型或既有授权 mock，比对 `standard` 与
   `dsh-go-companion` 的 `options.tools` 实际 schema、tool call/result、recall/capture 事件和原生
   approval；重点覆盖 Chat 直接调用、文件/系统任务、公开检索、跨会话记忆同义词、拒权与失败回退。
   本隔离夹具可作为合同参考，但 mock 文本不代表真实模型自主选工具/语义质量。

## 4. 仍待授权 / 未做 / 风险

- **无正式变更**：未改 3081/3080/18816、配置文件、MemOS DB 或正式会话；未升级/迁移/重装 MemOS
  （现有官方版本已匹配 rc.4，无需升级即可修复 Chat 工具过滤；若未来升级 MemOS，需重新核对
  adapter/锁/迁移与回滚）。
- 待 D 完成 Chat 预设工具放开/过滤（`runtime/bridge` 侧）；E 不在本分支修改 D 的共享文件。
- 正式 MemOS `hostLlm` 辅助调用异常（MissingSessionID 400 / 2000ms timeout）是现状事实，需另行
  排查，不在本次只读范围修复。
- 正式自动 Work/后台成长当前 `mode=off`、0 runs，自动增长写入 MemOS 未实测；样本中 Chat/Work
  手工会话与当前会话同 owner。skill/world-model 记录正式与隔离均为 0，`memos_environment`/
  `memos_skill_*` 仅验证了真实 schema+空/未找到执行路径。
- 隔离测试用 mock 模型，未验证真实模型语义/工具选择质量、真实费用和首字时延；未做真机/多日。
- 证据不带真实记忆正文/凭据：`~` 代替用户 home 路径；生产日志/DB 只导聚合计数和白名单字段。

## 5. 证据与复现

- 生产只读事实：`evidence/production-facts.json`
- 隔离：`evidence/isolated-main.json`（34/34）、`isolated-restart.json`（4/4）、
  `isolated-timeout.json`（5/5）、`isolated-disabled.json`（3/3）、
  `isolated-request-samples.json`（实际模型请求冒烟样本）
- 复现：启动隔离 rc.4 + 同版本 MemOS + `mock-llm.mjs`/`driver.mjs`/`run-audit.mjs`（参数见脚本头；
  测试步骤 `main → 重启 → restart →（改 hostLlmEnabled/recallTimeoutMs + 慢 aux）timeout →
  （enabled:false）disabled`）；本轮临时目录已清理，脚本与脱敏证据随本分支保留。

## 6. 补充（2026-12-28 晚）：hostLlm 辅助调用 MissingSessionID 只读定位

正式 MemOS `llm.provider=host` 的辅助调用曾报 400 `MissingSessionID` 与 2000ms
`MEMOS_DSH_HOST_LLM_TIMEOUT`；补充核查确认该差额属于 `host-llm.ts` 的
`createGenerateOptions()` 有意不带 DSH `sessionId`，而 B23 bridge 的
`x-opencode-session` header 只在 `custom-go` 等路由拿到可信 `sessionId` 时设置。
隔离同版本适配器已复现 400，并验证只在隔离副本中带入 `route.sessionId` 后
retrieval-filter/capture aux 带对各自会话的 header、无跨会话串身份、重启与超时回退保持正常。
该改动需更新上游三条测试断言，**未改正式源码/配置，未部署**；确切文件、副作用、回滚、
缺失 tarball 恢复提醒见 `HOSTLLM-REPORT.md` 与 `evidence/hostllm-*`。

## 7. 补充（2026-12-28 夜）：完整记忆模式 + 独立学习模型候选

按主人确认“完整模式加独立”，隔离验证了 `lightweightMemory.enabled:false` 的 L1/L2/L3/skill
完整链、独立 `openai_compatible` provider（`fallbackToHost:false`、不借 DSH route）、
暂停/恢复、重启、断网/429/超时安全降级、主模型切换不改 MemOS 路由、轻量/完整同批性能采样，
并对比 2.0.22（与已装 2.0.16 功能文件相同、不修 hostLLM；建议保持已装版本）。
生产零改动；配置模板、正式切换/回滚与证据见 `FULLMODE-REPORT.md`、
`fullmode-config.template.yaml` 与 `evidence/fullmode-*`。
