# Chat 接入 DSH 底座（ZY-CORE-AUDIT-01 · 方案 B，E 侧）

日期：2026-12-22（北京时间）｜任务：[#132 · comment 7917144008](https://github.com/1846702260-ops/zhiyao-workspace/issues/132#issuecomment-7917144008)

## 1. 范围与边界

本候选只做 E 侧：保留三页 UI，把 Chat 的普通对话接到与 Work 相同的 DSH 核心会话底座；交办仍由 D 侧 `muse-tasks` 薄桥落到 DSH 原生 Work 会话，复用原生任务/审批/回执，不新增第二套任务引擎、队列或调度器。

不包含：D 侧隔离 profile 的 MemOS 接线、MemOS 迁移、生产部署、付费构建、发行、真机验收。Hermes/旧记忆服务和数据不动。

## 2. 实现

### 2.1 Chat 普通对话

- 新增 `app/lib/ui/companion/muse_chat_session.dart`：
  - 通过 `agentPresets/list` 探测 `dsh-go-companion`（DSH 桥自带的“只有人设、没有工具”预设）；预设存在且未 broken 才启用。
  - 每个 Host 持久化一个 Chat 会话 ID（`muse.chat.session.v1.<hostKey>`）。恢复时用 `session/projections` 确认会话仍在且仍是 `dsh-go-companion`，绝不把 Work 会话误当 Chat。
  - 新建时 `session/create(agentPreset: 'dsh-go-companion')`，并尝试用 `Chat · <UTC ISO>` 固定标题，便于 Work 会话列表过滤。
  - 旧 Host 没有该预设时，保留原 `companion/auxiliary` 路径作为基线回退；有预设时走新路径，失败不静默切回旧架构。
- `muse_chat.dart`：
  - Chat 会话由 `chatProvider(chatSessionId)` 跟随（`session/prompt` + `session/follow` 事件），显示用户/助手文本；流式、错误、停止沿用现有 `ChatController`。
  - 发送时如设置了 Chat 独立模型偏好，只对 Chat 会话 `session/selectModel`；不碰 Work 会话的模型。
  - Chat 显示前用 `companionWithoutMarks` 去掉人设表情/动作标记（三页 Chat 没有舞台）。
  - 新建聊天只解绑并清除本地 Chat 会话 ID；旧会话仍留在 DSH Host，不删除。
- 会话列表：`SessionsController` 过滤 `dsh-go-companion` / `dsh-go-companion-full` 以及 `Chat · ` 标题前缀，避免 Chat 会话混进 Work 列表。Host 的 `session/list` 若既无 `agentPreset` 又无标题，仍可能暂时显示；见未验项。

### 2.2 交办与自然语言确认

- 交办路径仍是 D 侧 `muse-tasks` 桥：`POST /dsh-go/v1/muse/tasks` → DSH 原生 `sessionController.create/prompt/state/events`。E 侧不创建任务存储、不调度、不自动审批。
- `muse_intent.dart` 的 `museNaturalWorkIntent` 只是“看起来像交办”的保守建议（动作词/祈使句/英文祈使句；问候、短句、斜杠命令不命中）。它不调用模型、不解析任务、不直接发单。
- 显式 `工作：` / `work:` 前缀和固定进展查询保持原路径；自然语言命中时先弹确认框：
  - 「交给工作」→ 走 `muse-tasks` 桥；`chat.sessionId` 优先使用 Chat 的 DSH 会话 ID，`chat.scope` 在 DSH Chat 下省略（由桥以 sessionId 作 scope）。旧 Host 才沿用原 Work 会话引用与 `widget.scope`。
  - 「留在 Chat」→ 作为普通 Chat 发送，不创建任务。
- 确认后的 `requestId` 现在会随目标文本一起持久化（`muse.work.pending.v1.<hostKey>`）；同一目标重试（含 App 重启后）复用同一 `requestId`，成功或回退到旧 Work 路径成功后清除。桥仍负责幂等、冲突与真实回执。
- `MuseTaskCard` 仍只读桥的实时 `status`/`pendingApproval`/`receipt`，不代批、不伪造进度；「查看工作」跳到桥返回的真实 Work 会话。

## 3. 可逆迁移方案（E 侧）

1. **候选隔离**：只在 `zhiyao-next` 的 `e/zy-core-audit-b-01` 分支提交；不改 main、不发行、不触发付费构建。
2. **功能开关**：新 Chat 路径由 Host 的 `dsh-go-companion` 预设存在性自动启用；旧 Host 自动回退到现有 `companion/auxiliary`。没有数据库 schema 变更。
3. **本地状态**：只新增/读取三个 SharedPreferences 键（Chat 会话 ID、待确认 requestId+目标、原有 work links）；清掉这些键即可让客户端回到“无 Chat 会话绑定”的状态。Chat 会话本身留在 Host，不删除用户历史。
4. **回滚**：回退本候选提交即可恢复原 Chat 辅助通道；Host 上的 Chat 会话可用 DSH 原生归档/删除处理，不影响 Work 会话、MemOS 或旧记忆数据。
5. **MemOS 侧**：E 不迁移、不切换、不修改 MemOS。D 的隔离 profile 应先复制配置/数据、在副本验证官方 MemOS 本地插件、再决定是否可逆切换；未经授权不动生产。
6. **切换前置**：先在隔离 Host 确认 `dsh-go-companion` 预设存在、Chat 会话实际经过 MemOS 钩子、Work 任务审批/回执仍为原生；再考虑默认启用或发行。

## 4. nanoMuse 参考（仅阅读，不复制代码）

固定参考：[nano-muse/nanoMuse @ 85b5b789224bc308ec37446fdecffdcc2afab07e](https://github.com/nano-muse/nanoMuse/tree/85b5b789224bc308ec37446fdecffdcc2afab07e)。重点阅读 `harness/dsh-nanomuse/src/goal-follow-up.ts`、`feed-preparation.ts`、`rooms.ts`、`hub.ts`、`docs/desktop-muse.md`。

### 4.1 与 DSH 原生重叠

- 会话/Agent 循环/工具/审批：nanoMuse 自身就是 DSH 插件，复用 DSH session、agent、tool、approval；不是第二 runtime。
- 定时与主动提醒：`schedule_create` / DSH Schedule；目标检查、提醒、Feed routine 都落在 DSH 会话。
- 交付物：`present` 与 Library 复用 DSH 的交付/文件能力。
- 目标：DSH 已有 goals API / goal projection；nanoMuse 另建了 Goals 房间和 `rooms.json`。
- 会话事件、Host webserver、profile/preset、模型目录、设备/Remote：均为 DSH 原生；nanoMuse 的 hub/relay 是它自己的跨设备方案。

### 4.2 可借鉴机制（先列清单，本轮不扩大范围）

1. **目标跟进里程碑**（`goal-follow-up.ts`）：按 due date 的 tomorrow/today/overdue 里程碑去重，另有 attention；每个目标每天/每里程碑最多一次，可单独 mute；无需模型。可映射到 DSH goals + 原生 schedule/通知，不新增目标库。
2. **低打扰提醒策略**（`nudges.ts`/文档）：每天最多一次、限定本地白天时段（09:00–20:00）、安静时段、按目标 mute、账本去重。可复用为 DSH schedule 的投递策略；不新增第二调度器。
3. **承诺/聊天 check-in**（`chat-commitments.ts`/文档）：从对话记下带日期的承诺，用户更正时撤回/保留，已交付草稿不再重复生成；到期在原会话提醒。可借鉴到“自然语言交办确认”的承诺状态机，但本轮只做确认发单。
4. **Feed 准备与来源可追溯**（`feed-preparation.ts`）：从 goal/memory/file/conversation 收集来源，`terms`/`contextKey`/指纹去重，引用校验，准备调用不带工具。若以后做主动简报，应复用 DSH 会话 + MemOS 唯一记忆源，不复制 nanoMuse 的 memory 结构。
5. **隐藏工作会话模式**（`rooms.ts`）：后台批量写入使用独立 DSH 会话，运行期间从用户聊天列表隐藏，解析后归档。DSH 已有 session 归档/列表能力，可借鉴为后台简报/批处理的展示策略。
6. **结构化 fence/card**（`fences.ts`/`rooms.ts`）：模型写 `nanomuse-goal`/`nanomuse-goal-update`/`nanomuse-feed` 等 fence，Host 解析为卡片。可借鉴为未来 Chat 模型主动提出“交办卡”的协议；本轮用确定性启发式 + 人工确认，未引入模型 fence。
7. **跨设备回执/设备 hub**（`hub.ts`/文档）：出站 WebSocket、设备列表、working 帧、审批转发、重连退避。与 DSH Remote/Device Hub 重叠；**不引入 nanoMuse relay/hub**，只用 DSH 原生授权与远程机制；若 DSH 原生缺口明确，再单独评估“working 帧/回执”的表达。
8. **导出脱敏/有界导出**（`rooms.ts`）：导出跳过敏感项、代理 userinfo 脱敏、文件数/字节上限。可作为 DSH 备份/导出的参考，不在本轮范围。

### 4.3 明确不引入

- 不整包引入 nanoMuse 插件、不引入独立 Python agent、relay、第二记忆系统、独立 `rooms.json` 目标/Feed/Library 存储、独立任务调度器。
- 不复制其代码、样式或文案。本轮 E 侧实现只使用 DSH 原生能力与现有 D 侧 `muse-tasks` 桥。

### 4.4 许可核实

- nanoMuse `harness/dsh-nanomuse/package.json`：`"license": "GPL-3.0-or-later"`；仓库根 `LICENSE` 为 GPLv3 全文。
- `zhiyao-next` 自身为 AGPL-3.0（`LICENSE`、README）。AGPLv3 §13 允许与 GPLv3 作品组合；但**若以后复制代码**，仍需：保留 nanoMuse 的 GPL-3.0-or-later 许可与版权声明、标明修改、为组合作品提供对应源码、更新 `THIRD_PARTY_NOTICES.md` 与 App 内开源许可页，并核对分发渠道（尤其 iOS/App Store 的 DRM/安装信息条款）是否满足 GPLv3/AGPLv3。**本候选未复制 nanoMuse 代码，因此不产生新的代码分发义务**；清单仅作为机制参考。

## 4.5 与 D 侧回执的衔接（重要）

D 的隔离回执 `7918591367` 用 `dsh-go-companion-full` 验证了 MemOS Chat 捕获/召回，并指出：`dsh-go-bridge` 仍暴露旧 companion memory 端点（会读写 `$DSH_HOME/companion/state.json`），`dsh-go-companion-full` 的人设提示仍让模型使用未注册的 `companion_remember`。E 侧本轮的处理与剩余缺口：

- **新 Chat tab 路径**：使用 `dsh-go-companion`（只有人设、没有工具），不调用 `/dsh-go/v1/companion` 旧记忆端点，也不走 `callCompanionAgent` 辅助通道（该通道仅在旧 Host 无新预设时回退）。因此 Plan B Host 上 Chat tab 的普通对话不写旧 companion 记忆。
- **未验**：D 的 MemOS 证据基于 `dsh-go-companion-full`，不是 E 实际使用的 `dsh-go-companion`。官方 MemOS 插件是否对 `dsh-go-companion` 同样自动捕获/召回，需 D 在隔离 profile 用该预设复验，或确认插件对所有 Agent 会话全局生效。
- **仍存在的旧路径**：`CompanionPage`（伙伴小屋完整房间）、旧 `dsh-go-companion-full` 人设与旧 companion memory 端点仍保留在桥/旧房间中；若在 Plan B 中继续使用，会与“唯一记忆真源=MemOS”冲突。E 不擅自删除旧房间或改桥（会扩大本轮范围）；需 D/知遥决定在 Plan B profile 中禁用/改道旧 companion memory 并清理 `companion_remember` 人设提示，完成前不能对外宣称全应用唯一记忆真源。

## 5. 验证与未验

- 已跑（本机 Flutter 3.47.7 / Dart 3.13.5，隔离测试字体）：
  - `flutter test test/companion/muse_test.dart test/companion/muse_tasks_bridge_test.dart test/companion/muse_worklink_widget_test.dart test/companion/muse_chat_session_test.dart test/companion/muse_core_b_dispatch_test.dart`：**22/22 通过**。
  - `flutter test test/state/session_deletion_test.dart test/state/session_ready_refresh_test.dart test/state/session_titles_test.dart test/state/session_titles_reconnect_test.dart`：全部通过。
  - `flutter analyze` 变更文件：**No issues found**。
- 未验：
  - 真实 DSH Host（尤其 D 的隔离 MemOS profile）上 `dsh-go-companion` 预设、Chat 会话实际经过 MemOS 捕获/召回钩子。
  - 真机/模拟器 Chat 流式、键盘、横竖屏、弱网重连；本轮只做 widget/单元测试。
  - `session/selectModel` 是否会把 Chat 的模型选择同时写入 Host 的下一会话默认（若会，需改用不改默认的路径）。
  - Work 会话列表在 Host 的 `session/list` 不返回 `agentPreset` 且冷会话无标题时，Chat 会话可能短暂出现。
  - 自然语言启发式的覆盖率/误报率；它只做建议，所有发单都需人工确认。
  - 跨设备回执、主动简报、nanoMuse 相关机制均未实现。
  - 未构建、未发行、未改生产、未付费。
