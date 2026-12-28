# 补充只读定位：MemOS host-LLM 辅助调用 MissingSessionID（2026-12-28 晚）

范围：只读复核正式 3081/18816 与日志；在隔离 rc.4 + 同版本
`@memtensor/memos-local-plugin@2.0.16-beta.1` 中复现、验证最小修正方向。
**未改正式配置/安装/DB/模型路由/代码，未升级 MemOS，未追加真实付费调用，未部署。**
本文件补充上一份 `REPORT.md`；证据为 `evidence/hostllm-*`。

## 1. 正式现场与真实故障差额（快照 2026-12-28T15:04:20Z）

只读来源：正式已装模块 `~/AI工作区/dshzhiyao/zy-core-b-01/dsh-home/profiles/zy-core-b/node_modules/@memtensor/memos-local-plugin`、
正式 profile `zy-core-b/cordis.patch.yml`、`~/.local/share/zy-ec012/service.log`、18816 health、
`~/.local/share/zy-ec012/dsh-home/storages/session_projcache/sessions/*.json`（只读聚合，
不输出对话正文/凭据/会话 ID）。

### 1.1 已确认的实际现状

- 正式 `hostLlmEnabled=true`、MemOS `llm.provider=host`；默认 DSH 路由是
  `antdigital-maas / deepseek-v4.1-flash-1214`，profile 还配置了
  `custom-go / deepseek-v4.1-flash`，baseURL=`https://opencode.ai/inference/go/openai/v1`。
- 正式 18816 health 当前 `llm.available=true, provider=host, model=""`，`lastError` 为
  `llm_unavailable: 400 MissingSessionID`（请求缺 `x-opencode-session`）；检查期间此前也出现过
  `llm_timeout: MEMOS_DSH_HOST_LLM_TIMEOUT after 2000ms`。
- MemOS 警告行这不是仅“网络慢”：`service.log` 中 `llm_filter.failed` 行在快照为 **230 行 /
  115 个去重时间戳事件**（同一事件固定写两行；GPT 读到的 228 是更早快照，日志仍在增长）。
  行内只有 `err` 与 `candidateCount`，**没有 provider/model/session/op 字段**；这是生产
  可观测性缺口，不能从现有 MemOS 日志逐条直接读实际路由。

| 错误类别（白名单关键字归并，仅基于日志 err 字段） | 去重事件 | 日志行 |
|---|---:|---:|
| `MEMOS_DSH_HOST_LLM_TIMEOUT`（含 `after 2000ms` 等） | 58 | 116 |
| `400 MissingSessionID`（`x-opencode-session`） | 32 | 64 |
| `MAX_TOKENS`（token cap before completing） | 9 | 18 |
| `429` / rpm rate limit | 5 | 10 |
| `workbuddy` provider 未配置 | 4 | 8 |
| `NO_ACTIVE_ROUTE`（无当前 turn 路由） | 4 | 8 |
| 网络 `ETIMEDOUT` | 2 | 4 |
| `[object Object]` 未知错误 | 1 | 2 |

- 时间范围（仅日志自身 HH:MM:SS，不含日期）`01:19:49.786–18:23:02.119`；去重事件按小时分布：
  01:5、02:13、05:4、07:8、08:2、09:1、11:16、12:13、13:4、14:1、15:14、16:9、17:24、18:1。
- `candidateCount`（日志行）：1:8、2:16、3:6、4:4、5:186、8:2、10:8（以 5 为主）。
- 会话投影缓存中 `modelSelection.lastUsed` 记录：`antdigital-maas/deepseek-v4.1-flash-1214` 65 个、
  `custom-go/deepseek-v4.1-flash` 4 个、无记录 29 个（共 98 个缓存文件；仅计 provider/model，不读正文）。
  因此 `custom-go` 路由确实被使用过，但**既有 MemOS 警告没有 provider 字段**；具体每一次
  MissingSessionID 归到哪条会话只能由错误语义、配置与隔离复现交叉确认，不能从日志逐条证明。

### 1.2 与 2000ms 超时、凭据/路由、延迟的区分

- 正式 `llm_filter.failed` 都发生在 **retrieval filter** 阶段（logger `core.retrieval`）；
  `MissingSessionID` 与 `HOST_LLM_TIMEOUT` 是两类不同故障：前者是路由/身份 header 缺失导致
  请求被上游直接 400 拒绝，后者是请求到达模型路由后真实延迟或本地 deadline 触发。
- 其他类别各自独立：`429` 是上游限流，`MAX_TOKENS` 是辅助 JSON 输出额度耗尽，
  `workbuddy` 是 provider 未配置/凭据或路由未就绪，`NO_ACTIVE_ROUTE` 是后台操作没有当前
  turn 路由（例如自动恢复/无 turn ownership），`ETIMEDOUT` 是网络连接超时。
  本轮只针对 MissingSessionID 做定位与隔离验证，**没有扩大硬超时、没有加无限重试、
  没有修改任何 provider/凭据/模型配置**。

### 1.3 根因（源码与隔离复现）

- MemOS 官方适配器在 `bridge.ts` 的 `beforeStep` 与 `turn/end` 路径都能捕获
  `{provider, model, reasoningEffort, sessionId}`（pre-step 用 `{...modelSelection, sessionId: session.id}`，
  persisted 用 `extractDeepSeekHarnessLlmRoute` 带 `agent.session.id`）；recall、capture、tools 都在
  `routes.run(route, operation)` 的 AsyncLocalStorage 中执行，所以 **原会话的可信 sessionId 已经在 route context 里**。
- 但已装 `dist/adapters/deepseek-harness/host-llm.js` 的 `createGenerateOptions()`（源文件
  `adapters/deepseek-harness/host-llm.ts` 的 `createGenerateOptions`）明确注释并**故意不把
  DSH sessionId 放进 `GenerateOptions`**；`prepareCall(config)` 只拿 provider/model/temperature/maxTokens，
  `prepared.stream(request)` 拿到的 request 没有 `sessionId`。
- DSH rc.4 的 `@deepseek-ai/dsh-llm` 公开接口把 `GenerateOptions.sessionId` 定义为传输元数据，
  `dsh-llm-pi-ai` 在 `requestHeaders()` 把 `options.sessionId` 放入 `llm-pi-ai/request-headers`
  waterfall 的 `request`；B23 `dsh-go-bridge` 的 `lib/companion/control-policy.js` 只有在该
  provider 为 `custom-go`/`custom-opencode-go`、`request.sessionId` 存在且 baseURL 匹配
  opencode.ai go URL（或本地 `localGoEndpoint`）时才设置 `x-opencode-session`。
- 因此：主 DSH 会话请求带 `sessionId`，header 有值、200；MemOS recall/背景 capture 的 aux 请求
  走同一 `custom-go` 路由但缺 `sessionId`，bridge 不会加 header，OpenCode 路由返回
  400 `MissingSessionID`。默认 `antdigital-maas` 路由不依赖该 header，所以生产不是所有路由都报；
  4 个 `custom-go` 会话投影与配置解释了故障只在特定路由/会话出现。
- 上游这个版本已有测试明确断言 request 没有 `sessionId`
  （`tests/unit/adapters/deepseek-harness-host-llm.test.ts` 第 197、248、491 行），
  所以这是**有意的旧设计约束**，不是简单漏传；补丁必须同时更新该契约和测试，并由主人授权。

## 2. 隔离复现与最小修正验证

隔离：同一 rc.4 app、同一 MemOS `2.0.16-beta.1` 物理包；独立 `profileId=memos-hostllm-audit`；
`3094` host + `18997` MemOS viewer + `18995` loopback mock HTTP；只有合成数据、测试用假 key，
无外网/无真实模型/无费用。`hostllm-test-hook.mjs` 复刻 B23 bridge 的 header gate；
`hostllm-mock-server.mjs` 对 `custom-go` 模型要求真实 `x-opencode-session`，缺则返回
400 `MissingSessionID`，有则返回 200；`plain-test` 路由不要求 header。driver 通过原生
`sessionController.create/selectModel/prompt` 运行；测试只在隔离 profile/临时副本上打补丁。

### 2.1 未修改适配器（正式同文件）

两会话并发（`B2A/B2B`，custom-go，均有召回候选）：
- 主请求与会话标题 aux：有 `x-opencode-session` 且等于各自会话 → 200；
- MemOS **retrieval-filter aux 与 capture aux**：无 `x-opencode-session` → mock 返回
  400 `MissingSessionID`；日志出现 `llm_filter.failed err="400 MissingSessionID" candidateCount=5`；
- 失败后 recall 走安全 fallback 仍注入（`kept=4`），普通回合完成（并未崩溃）；
- MemOS health `lastError` 为 400 `MissingSessionID`。
- 另一次基线（`BASE1`）也显示 capture aux 缺 header 400，health 同样记录 MissingSessionID。

### 2.2 最小补丁（只在隔离副本）

只在 `host-llm.ts` 的 `createGenerateOptions()` 把可信 route 的 sessionId 带入
`GenerateOptions`（生成环境为 `dist/.../host-llm.js`）：

```diff
-        // Deliberately omit DSH sessionId. ...
+        // Carry the owning turn's trusted DSH session id as transport metadata.
+        ...(route.sessionId === undefined ? {} : { sessionId: route.sessionId }),
```

隔离副本文件 SHA-256 `cc5ff5552a1d69fd5a8d8550f3d11d7453315ac366210930e99bf0e057a33e35`；
正式原文件 SHA-256 `72b3b38fe83722aed8f70b84e932b53e9226329cfa6fd8c86dcbb903fbf724f9` 未改；
补丁与来源见 `evidence/hostllm-sessionid.patch`、`evidence/hostllm-summary.json`。

验证结果（全部在隔离）：
1. 两并发 custom-go 会话（`CG3/CG4`）：retrieval-filter、capture、title aux 全部带各自
   sessionId header → 200；两个会话 header 均等于自己的 sessionId，无互换/串身份；
   recall 正常注入（`kept=2`），capture trace 正常写入；host log 无 MissingSessionID。
2. 两并发不同路由（`PG1` custom-go + `PL1` plain-test）：custom-go aux header 等于 `PG1`
   session；plain-test aux 无 header、200（该路由不要求，也不带 custom-go header）；
   两会话均正常召回/完成，无跨会话 header。
3. 重启（`RST1`）：同 profile 重启后 recall 命中、检索/捕获 aux 全部带该新会话 header → 200，
   无 MissingSessionID。
4. 超时回退（`TMO1`，仅隔离 profile `recallTimeoutMs=1000`，mock aux 延迟 2500ms）：
   retrieval aux 已带正确 header 发出但真实等待超时；host log 出现
   `llm_filter.failed err="request deadline exceeded"` 与 `turn.recall.deadline_exceeded`，
   **不是** MissingSessionID；回合 1275ms 完成并走真实候选 fallback，未绕过时间界/权限/费用；
   capture aux 仍带正确 header。说明修复 header 不会取消原有有界超时。
5. 副作用检查：DSH rc.4 的 `dsh-session-checkpoint-policy` 对任何带 `sessionId` 的
   `llm/stream` 会先 `ctx.sessions.flush(session)`（`src/index.ts` 64–68 行），所以补丁后
   aux 调用会触发所属会话 checkpoint flush；隔离回合可见事件没有新增 helper 对话内容，
   但没有做旧设计的长期性能/生命周期评估。若要彻底避免该 flush，需要额外 DSH 侧
   `purpose` 豁免（更大改动，不应在本次擅改），或接受/评估该 flush。
6. 测试用 mock 的 capture JSON 形状并非全部合法，因此 host log 有 `llm.json malformed`
   警告（recall 过滤 JSON 合法、capture 仍完成 lightweight 写入）；这属于 mock 内容限制，
   不影响 header/status/超时/并发绑定结论；不宣称真实模型语义质量。

## 3. 最小修正方向、文件与回滚（待主人决定，未部署）

- **建议改动点（仅 MemOS 适配器）**：
  - `~/AI工作区/dshzhiyao/upstreams/memos-src/apps/memos-local-plugin/adapters/deepseek-harness/host-llm.ts`：
    `createGenerateOptions()` 在 `route.sessionId` 存在时附加可信 `sessionId`；如需要可在同处
    声明/附加辅助 `purpose`（便于 timeline 等排除，但 checkpoint-policy 仍按 sessionId flush）。
  - 重建并替换正式安装树中
    `dist/adapters/deepseek-harness/host-llm.js`（实际路径在正式 profile 的 `@memtensor/memos-local-plugin` 真实模块）；
  - `tests/unit/adapters/deepseek-harness-host-llm.test.ts` 更新三条“无 sessionId”断言并新增
    custom-go/header 绑定测试（隔离已验证行为，但这些正式源码/测试未修改）。
  - 可选、非必需：在 `dsh-session-checkpoint-policy` 为已声明 aux `purpose` 跳过 flush（涉及
    DSH 安装包，未做；如需请单独授权/评审；不是本轮 MissingSessionID 的必要前置）。
- **兼容性/风险**：DSH rc.4 已公开接受 `GenerateOptions.sessionId`，pi-ai 已传入 header hook；
  不改 provider/baseURL/凭据/模型选择，不改 MemOS DB/存储/配置，成本不新增模型路由；
  修复后原本 400 的 aux 调用会成功，可能执行原本未完成的辅助工作（note：之前也已发出请求并计费/失败，
  修复主要是让结果可用，不绕过费用/权限）。`sessionId` 只来自可信 adapter route，
  不来自用户文本/记忆/工具结果；隔离并发/跨路由/重启未发现串身份。
- **回滚**：正式当前未改。若授权后部署，仅需把 `dist/.../host-llm.js` 还原到当前 SHA-256
  `72b3b38f...`（并同步回滚测试），不涉及数据库迁移或配置回滚；正式 profile/3081/30816/18816
  无需变动即可回滚。
- **不建议**：手工造 UUID/静态 header、删除 `x-opencode-session` 需求、无限重试、
  单纯扩大 2000ms/recall 硬超时、升级 MemOS；这些会掩盖身份/路由或超时根因，且无法证明安全。

## 4. 缺失 tarball 与可重现交付提醒

- 锁声明的 `~/AI工作区/Dsh ZhiYao/memtensor-memos-local-plugin-2.0.16-beta.1.tgz` 当前不存在；
  在 `~/AI工作区`、`~/.local/share/zy-ec012`、`~/.dsh`、`~/.cache` 未找到同名 tarball；
  lock 的 `sha512-/1A2VzOj7qk7ctIzcY1eaaT8vTnQ+hn2H+su+YTaYqD8DMhULCkU/Ih+Yrqmt7NQybNmcHwoUAUgtKHYuFmUFA==`
  无法从现存 tarball 复算验证。
- 可确认的现存源/快照：
  - 已安装真实模块 `~/AI工作区/dshzhiyao/zy-core-b-01/dsh-home/profiles/zy-core-b/node_modules/@memtensor/memos-local-plugin`（`2.0.16-beta.1`）；
  - 本地源码 `~/AI工作区/dshzhiyao/upstreams/memos-src/apps/memos-local-plugin`（同版本，非 git 仓库）；
    其 `dist/adapters/deepseek-harness/index.js` 与 `host-llm.js` 的 SHA-256 均与已安装一一相等
    （`70be22e4...`、`72b3b38f...`）。因此可用本地源码/已安装树重建同版本工作副本/快照；
  - 但重新打包产生的 tgz 对 lock 的 `sha512-/1A2...` **不保证匹配**，不能假装恢复了原 tarball。
- 交付建议（未执行）：今后任何升级/重装前，先把当前已安装模块目录打包成带 manifest 的受控快照，
  保留上述 SHA-256/版本；若要重新 `pnpm install` 或更新 lock，必须先由主人确认是找回原 tarball
  并校验同一 integrity，还是接受新打包+更新 lock（属于依赖变更，需独立授权/回滚）。不擅升级/重装。

## 5. 证据与复跑

- `evidence/hostllm-summary.json`：正式白名单聚合、源码事实、隔离检查、tarball 恢复事实。
- `evidence/hostllm-sessionid.patch`：隔离验证用的最小 diff。
- `evidence/hostllm-server-baseline2.jsonl`、`hostllm-server-patched.jsonl`、`hostllm-server-timeout.jsonl`：
  本地 mock 收到的实际请求元数据（mode/模型/合成 marker/header 是否存在/状态；不含正文/真实凭据）。
- `evidence/hostllm-session-results-*.json`、`hostllm-host-baseline1-excerpt.txt`、`hostllm-host-baseline2-excerpt.txt`、
  `hostllm-host-patched-excerpt.txt`：会话结果与白名单日志摘录。
- 测试夹具：`hostllm-mock-server.mjs`、`hostllm-test-hook.mjs`、`driver.mjs`（可选 provider/model）。
  本轮临时目录已清理；正式 3081/3080/18816 未触碰、安装树 SHA 未变。
