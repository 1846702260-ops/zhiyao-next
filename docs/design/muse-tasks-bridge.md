# Muse Chat→Work 任务桥接（D 侧契约 · ZY-MUSE-MVP-01）

任务：知遥对标本 Meta Muse“聊天→代办→后台执行→回执”。本文是 **D 侧（宿主/执行层）** 交付的最小真实接口契约：在 `dsh-go-bridge` 上做一层很薄的桥，复用既有 DSH 会话能力（`sessionController.create / prompt / state / events`），让 Chat 确认后的代办变成宿主上一条**真实 Work 会话里的真实任务**，并能按 Chat 会话找回、查看其真实状态与回执。

实现：`runtime/bridge/dsh-go-bridge/lib/muse-tasks.js`，挂载于 `lib/index.js` 的 `/dsh-go` 路由内（沿用既有 owner 鉴权）。单元测试 `runtime/tests/muse-tasks-bridge.test.mjs`；隔离宿主端到端验收 `runtime/tests/muse-tasks/e2e.mjs`（配合同目录 `mock-model.mjs` 合成模型）。

## 1. 边界（做了什么、不做什么）

做：

- 提交：`requestId` + 原 Chat 引用 + 目标文本 → 宿主 `sessionController.create()` 新建（或附带既有）Work 会话 → `sessionController.prompt()` 投递为一条真实用户请求，任务由 DSH 原生 Agent 循环在宿主上继续运行。
- 查询：实时读 DSH 原生 `sessionController.state()` 与会话事件（`turn/start`、`turn/end`、`assistant/message`），得出任务状态与回执摘要。
- 幂等：同一 `(chat 作用域, requestId)` 永远映射到同一 `taskId`、同一 Work 会话、同一原生 `promptRequestId`，重复/并发提交不重复执行。
- 一个**极小**的本机索引文件 `$DSH_HOME/dsh-go/muse-tasks.json`（或 `~/.dsh/dsh-go/muse-tasks.json`），仅用于去重与 Chat 重开后的找回。

不做：

- 不执行工具、不重写 Agent 循环、不重写审批：需要授权的操作仍由 DSH 原生审批（`pendingInput: ['approval']`）卡住，桥只如实显示 `waiting_approval`，**不代批、不放行**。
- 不新增第二套任务系统/队列/调度器/定时巡查；不写 MemOS 或任何长期记忆（MemOS 仍是唯一长期记忆）。
- 不自动拆解任务、不做无授权外发、支付、复杂多代理。
- 不在桥里存聊天正文；索引只留标题/目标与关联 ID（见 §8）。

## 2. 能力协商

`GET /dsh-go/v1/capabilities` 的 `capabilities` 数组新增 `"muse-tasks"`。旧宿主没有该名字时，E 侧应把“代办”入口视为不可用而不是报错。

与既有 `/dsh-go/v1/muse/progress`（`lib/muse-progress.js`，固定项目进展快照）互不依赖，可共存。

## 3. 关联 ID 与数据模型

| 字段 | 含义 |
|---|---|
| `requestId` | **客户端幂等键**。Chat 侧为一次“确认提交”生成的 `8–128` 位 `[A-Za-z0-9_-]`，同一提交的所有重试/重放必须用同一个值。 |
| `chat.sessionId` | 原 Chat 会话引用（`1–200` 位可见 ASCII），用于“Chat 重开→找回我的代办”。 |
| `chat.scope` | 可选。原 Chat 作用域（如宿主+会话的稳定标识）。缺省时用 `chat.sessionId` 作作用域。两个字段合起来构成幂等键：`scope \u0000 requestId`。 |
| `taskId` | 宿主生成：`muse-` + `base64url(sha256(幂等键))` 前 22 位。同一幂等键永远同一 `taskId`。 |
| `work.sessionId` | 真实 DSH Work 会话 ID（`session-…`）。任务就在这条会话里跑。 |
| `work.promptRequestId` | 投递给原生 `session/prompt` 的 `requestId`（`${taskId}-p`）。原生对同一 `requestId` 幂等，是“绝不重复执行”的第二道闸。 |
| `work.created` | `true` 表示本任务新建了 Work 会话；`false` 表示附带到 `work.sessionId` 指定的既有会话。 |
| `work.link` | `dsh-work://session/<sessionId>`，客户端用来跳到 Work 视图。 |
| `chat.scope` 缺省 | 幂等键中 `scope` 取 `chat.sessionId`。 |

Chat 与 Work 是两条独立会话：Chat 的陪伴/对话历史留在原 Chat 会话，不进入 Work；Work 的提示只有本任务的 `goal` 与被授权的原生审批提示。数据权限各自独立。

## 4. 接口

统一前缀 `/dsh-go/v1/muse/tasks`，认证与其它 `/dsh-go/v1/*` 相同（宿主 HTTP RPC 登录 cookie + `Origin`）。请求/响应均为 JSON，成功体带 `v: 1`。

### 4.1 `POST /dsh-go/v1/muse/tasks` —— 提交（幂等）

请求体：

```json
{
  "v": 1,
  "requestId": "chatreq-A-0001",
  "chat": { "sessionId": "chat-demo", "scope": "e2e-host" },
  "goal": "帮我调研 zhiyao-next 的开源项目并整理三条结论",
  "title": "调研开源项目",
  "work": {}
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `v` | 否 | 只支持 `1`。 |
| `requestId` | 是 | 8–128 位 `[A-Za-z0-9_-]`。 |
| `chat` | 是 | `{ sessionId, scope? }`，见 §3。 |
| `goal` | 是 | 1–8000 字符，非全空白。作为一条真实用户消息交给 Work 会话的 Agent。 |
| `title` | 否 | 1–80 字符；缺省取 `goal` 前 24 字。新建 Work 会话时会尽力用它 `rename` 会话（失败不影响执行）。 |
| `work` | 否 | 省略或 `{}`：宿主新建一条 Work 会话（推荐，Chat/Work 隔离最彻底）。`{ sessionId }`：**附带**到一条既有 Work 会话（必须先存在，否则 404）；`{ workspaceId }` 或 `{ cwd }`：指定新会话落在哪个工作区/目录（都给不出时落到宿主默认工作区/默认 cwd）。`sessionId` 与 `workspaceId/cwd` 不能同给；`workspaceId` 与 `cwd` 只能给一个。 |

行为：

1. 校验 → 查索引。命中且 `goal`/`chat.sessionId` 相同 → 不再创建、不再 prompt，直接返回该任务（`200`）。
2. 命中但 `goal` 或 `chat.sessionId` 不同 → `409 muse/request-conflict`。
3. 未命中 → `sessionController.create()` → **先把任务行以 `phase: "submitting"` 落盘**（write-ahead）→ 新会话 `rename` → `sessionController.prompt({ requestId: promptRequestId, sessionId, mode: "queue", content: [{ type: "text", text: goal }] })` → 成功后记 `anchorSeq/turn`，`phase: "submitted"`。
4. 同一幂等键的并发提交共享同一个进行中的 Promise：只有 1 个请求得到 `201`，其余等它完成后得到 `200` 与同一任务；只 `create` 一次、只 `prompt` 一次。
5. `prompt` 被拒（例如无可用模型 `session/model-unavailable`）→ 索引行标 `submit_failed` 并如实返回错误（`409 muse/model-unavailable` 等）；用同一 `requestId` 重试会用同一 Work 会话、同一 `promptRequestId` 再次投递，不会新建会话。
6. 进程若在 `create` 之后、`prompt` 完成之前崩溃：索引里留有 `submitting` 行；重放同键会走同一行继续（同一 `promptRequestId`），不会新建第二条任务。

响应：

- `201 { v: 1, task }`：本次调用创建了新任务（`task.work.created` 通常为 `true`）。
- `200 { v: 1, task }`：幂等重放 / 并发跟随，返回既有任务。

`task` 视图 ⊆ 见 §5。

### 4.2 `GET /dsh-go/v1/muse/tasks/<taskId>` —— 读取单个任务

- `200 { v: 1, task }`：**实时**从 DSH 原生 state/events 推导（不是缓存快照；索引里只记上次观察值）。
- `404 muse/task-not-found`：未知 `taskId`。

### 4.3 `GET /dsh-go/v1/muse/tasks` —— 列表

查询参数：

| 参数 | 说明 |
|---|---|
| `chatSessionId` | 只返回 `chat.sessionId` 等于它的任务（Chat 重开找回）。 |
| `scope` | 只返回 `chat.scope ?? chat.sessionId` 等于它的任务。 |
| `limit` | 1–50，缺省 20；按 `createdAt` 倒序。 |

- `200 { v: 1, tasks: [task, …] }`。列表里某一项状态读取失败时，该项为 `status:"failed", outcome:"unavailable"`，不影响其余项。

### 4.4 错误体

```json
{ "v": 1, "error": { "code": "muse/request-conflict", "message": "…", "field": "…" } }
```

`field` 只在请求校验类错误出现。

| HTTP | code | 何时 |
|---|---|---|
| 400 | `muse/invalid-request` | 字段缺失/非法（附 `field`） |
| 400 | `muse/invalid-json` | 请求体不是合法 JSON |
| 409 | `muse/request-conflict` | 同 `requestId` 被用于不同 `goal`/`chat.sessionId` |
| 409 | `muse/model-unavailable` | Work 会话没有可用模型（`prompt` 被原生拒绝） |
| 404 | `muse/work-session-not-found` | `work.sessionId` 不存在 |
| 404 | `muse/task-not-found` | 未知 `taskId` |
| 405 | `method-not-allowed` | 方法不对 |
| 413 | `muse/too-large` | POST 体 > 64 KB |
| 415 | `muse/unsupported-media-type` | POST 非 `application/json` |
| 502 | `muse/work-create-failed` / `muse/prompt-failed` | 宿主 create/prompt 失败 |
| 503 | `muse/unavailable` | 宿主 `sessionController` 未就绪 |
| 503 | `muse/index-corrupt` | 本机索引损坏（拒绝当空文件重置，避免重复执行） |

其它透传的 `controllerFailure` 错误为 502/503，`message` 带原生错误码。

## 5. 任务视图 `task`

```json
{
  "taskId": "muse-gp6Uh51c8ebTBZjbtP9DEk",
  "requestId": "chatreq-A-0001",
  "chat": { "sessionId": "chat-demo", "scope": "e2e-host" },
  "work": {
    "sessionId": "session-b91daed2-…",
    "promptRequestId": "muse-gp6Uh51c8ebTBZjbtP9DEk-p",
    "created": true,
    "link": "dsh-work://session/session-b91daed2-…"
  },
  "title": "调研开源项目",
  "goal": "帮我调研 zhiyao-next 的开源项目并整理三条结论",
  "createdAt": "2026-12-19T16:57:17.000Z",
  "updatedAt": "2026-12-19T16:57:17.000Z",
  "status": "completed",
  "outcome": "completed",
  "detail": null,
  "pendingInput": [],
  "native": { "active": false, "running": false, "queued": false, "cursor": 17, "turn": 1, "endSeq": 17, "anchorSeq": 4 },
  "receipt": {
    "summary": "任务已完成（合成回执）：已读取目标并整理结论，隔离宿主记录见本会话。",
    "seq": 15,
    "at": 1797670637273,
    "sessionId": "session-b91daed2-…",
    "link": "dsh-work://session/session-b91daed2-…"
  }
}
```

- `status`（5 个稳定值）：`pending`（待开始）、`running`（执行中）、`waiting_approval`（待确认：原生审批/提问）、`completed`（已完成）、`failed`（失败/中断）。
- `outcome`：更细的原因。`completed` / `max_tokens`（status=completed）；`waiting_approval` 时 `outcome` 为 `null`（看 `status`/`pendingInput`）；`error` / `blocked` / `aborted` / `interrupted` / `forked` / `unknown`（status=failed）；`submitting`（尚未确认受理，status=pending）；`submit_failed` / `session_missing` / `unavailable`（status=failed）。
- `detail`：给人看的一句话（如 `宿主在执行中停机，任务未完成`、`已中止（user）`、原生错误消息）；无则 `null`。
- `pendingInput`：原生 `state.pendingInput`（`["approval"]` 等）。只要非空，`status` 就是 `waiting_approval`（DSH 等待审批时 `running` 仍为 `true`）。
- `native`：原生诊断面：`active`（会话是否有活跃 Agent）、`running`、`queued`（本提示是否还在原生队列）、`cursor`、`turn`、`endSeq`、`anchorSeq`。客户端不应依赖这些字段做业务判断。
- `receipt`：仅 `status === "completed"` 时非空：`summary`（本任务这一轮最后一条非空助手文本，≤2000 字）、`seq`（该 `assistant/message` 的事件序号）、`at`（事件时间，epoch ms）、`sessionId`、`link`。

### 5.1 推导规则（只按 DSH 原生，不伪造进度）

1. 找锚点：会话事件里 `agent/inbox/spliced` 的 `inserted[].source.rpcId === promptRequestId` 的事件序号（找不到时退回索引保存的 `anchorSeq`）。
2. 找该锚点之后的第一个 `turn/start` 得 `turn`；找该 `turn` 的第一个 `turn/end` 得 `end`。
3. 判定顺序：
   - 还没锚点（尚未被引擎收进收件箱）→ `pending`。
   - `pendingInput` 非空 → `waiting_approval`。
   - 本 `promptRequestId` 仍在 `state.queue` → `pending`（同一会话上一条还在跑，还没轮到它）。
   - 有 `turn/end` → 按 `reason.kind` 映射：
     - `completed` → `completed/completed`
     - `max-tokens` → `completed/max_tokens`
     - `error` → `failed/error`（`detail` 为原生错误消息，如无 API Key 时的提示）
     - `blocked` → `failed/blocked`
     - `aborted` + `reason.reason.kind === "disposed"` → `failed/interrupted`，`detail: "宿主在执行中停机，任务未完成"`（宿主正常停机/`SIGTERM` 时引擎这样收口执行中的轮次）
     - `aborted`（其它原因，如 `user`）→ `failed/aborted`，`detail: "已中止（user）"`
     - `interrupted` → `failed/interrupted`，同一 `detail`（宿主异常退出后重开时引擎的修复结果）
     - `forked` → `failed/forked`
   - 否则 `state.running === true` → `running`；再否则 `pending`。
4. 回执只取 `completed` 轮次里、锚点之后、该 `turn` 的最后一条非空助手文本块；摘要截断到 2000 字。失败的轮次不给回执，只给 `detail`。

## 6. 客户端（E 侧）接入要点

- **提交时机**：只在用户于确认卡点“确认”后，生成一次 `requestId` 并 POST；重试/重放/网络抖动一律复用同一个 `requestId`（不要用时间戳或随机重造）。
- **存储**：客户端只需持久化 `taskId`（以及可选的 `work.sessionId`）+ 原 Chat 的 `(sessionId, scope)`。即使本地全丢，`GET /dsh-go/v1/muse/tasks?chatSessionId=<chat>` 也能找回该 Chat 的全部代办。E 侧现有的本地 `W/R/P` 链接可保留用于展示，但**以本接口返回的 `taskId`/`status` 为准**。
- **两种用法**：
  - 推荐：`work` 省略或 `{}`，由宿主新建独立 Work 会话 → Chat/Work 数据完全隔离，任务在 Work 列表可见（新建会话以标题命名）。
  - 兼容现状：`work: { sessionId: <当前选中 Work 会话> }`，把代办附到既有会话里（`work.created:false`）；返回的 `promptRequestId` 可用来在该会话事件里找准对应轮次。
- **状态展示**：直接用 `status` 五值；`outcome/detail` 作次级说明。`waiting_approval` 时提示用户回 Work 会话的原生审批卡处理（桥不提供审批接口）。
- **App 关闭 / 重开**：App 关闭只是客户端离开；只要宿主在线，任务在 Work 会话里继续跑。重开 App → 对本地 `taskId` 或按 `chatSessionId` 列表再 GET。
- **宿主不在线**：请求本身失败（连接拒绝/超时/401）时，客户端必须如实显示“宿主未连接/等待宿主上线”，**不得**把本地缓存的 `running` 当成真实进度，也不得显示“已完成”。宿主重启后：进展到 `turn/end` 的任务照常 `completed`；停机时被打断的任务会显示 `failed / outcome="interrupted" / detail="宿主在执行中停机，任务未完成"`——如实告知未完成，由用户决定是否重新提交（同一 `requestId` 重放不会让已中断任务重跑，需新的 `requestId`）。
- **提示词**：`goal` 就写用户确认卡上展示的那句待办内容，不加桥专用前缀（桥不加“工作：”之类前缀；前缀解析是 Chat 侧的事）。

## 7. 权限与安全

- 路由在桥的 `/dsh-go` handler 内，沿用既有 owner 鉴权（宿主登录 cookie + 同源 `Origin`）；不新增公开端口。
- 工具执行/越权审批一律走 DSH 原生审批流与策略；桥里没有任何“批准/拒绝/自动放行”的接口。
- 索引文件 `0600`（目录 `0700`），tmp + fsync + rename 原子写；最多保留 200 条（按 `createdAt` 淘汰最旧）。索引损坏时返回 `503 muse/index-corrupt`，绝不当作空文件重建（那会导致同 `requestId` 重复执行）。
- 索引内容仅：`taskId, key, requestId, chat, goal, title, work{sessionId, promptRequestId, created}, phase, anchorSeq, lastStatus, lastOutcome, lastError, createdAtMs, updatedAtMs`。不存聊天正文、不存凭证；`key` 是幂等键原串（`scope \0 requestId`）。

## 8. 本机索引文件

路径：`$DSH_HOME/dsh-go/muse-tasks.json`（`DSH_HOME` 未设时为 `~/.dsh/dsh-go/muse-tasks.json`）。

```json
{ "v": 1, "tasks": [ { "taskId": "muse-…", "key": "e2e-host\u0000chatreq-A-0001", "requestId": "chatreq-A-0001", "chat": {"sessionId":"chat-demo","scope":"e2e-host"}, "goal": "…", "title": "调研开源项目", "work": {"sessionId":"session-…","promptRequestId":"muse-…-p","created":true}, "phase": "submitted", "anchorSeq": 4, "lastStatus": "completed", "lastOutcome": "completed", "lastError": null, "createdAtMs": 1797670637000, "updatedAtMs": 1797670637100 } ] }
```

`phase`：`submitting`（已落盘、尚未确认 prompt 受理）→ `submitted`；或 `submit_failed`。`lastStatus/lastOutcome` 只是上次 GET 观察值的缓存，读接口永远实时推导。

## 9. 验证

- 单元测试（无需宿主/无需密钥）：`node --test runtime/tests/muse-tasks-bridge.test.mjs`，9 项：请求校验、ID 派生、状态推导（含 aborted/disposed→interrupted）、提交/重放/冲突、并发同键只创建一次且只 1 个 201、prompt 拒绝后同键重试不新建会话、附带既有 Work 会话与不存在会话 404、GET 单个/列表过滤/索引损坏 503、HTTP 层 415/400/405/503。
- 隔离宿主 E2E：需已按仓库补丁链打好的 DSH 0.3.0-rc.x 前缀（`DSH_PREFIX`），自动起合成模型与临时 HOME 下的隔离宿主（随机回环端口），跑：提交→观察到 `running`→`completed`+回执 → 重放 200 同任务 → 6 路并发同键（1×201 + 5×200，只多 1 个会话）→ 冲突 409 → 原生审批 `waiting_approval` → 列表按 Chat 找回/隔离 → 停宿主（接口不可达）→ 重启后冷读（A 仍 `completed` 且回执在；B 如实 `failed/interrupted`）→ 重放不新增会话。用法见脚本头部注释：`DSH_PREFIX=… node runtime/tests/muse-tasks/e2e.mjs`。

### 未验范围（截至本交付）

- 未在手机真机上验收（隔离宿主在 Linux VM 上以 Node 24 运行 DSH 0.3.0-rc.2，合成模型代替真实大模型）。
- 未连接 Windows 日用宿主（日用为 0.3.0-rc.3）；未跑 Flutter/Dart 侧测试或客户端改动。
- 真实模型长任务、工具审批后继续执行、多轮队列交错等仅由单测/手工探针覆盖，未在真机 App 全链路走通。