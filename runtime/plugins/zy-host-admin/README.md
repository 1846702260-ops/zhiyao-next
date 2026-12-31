# zy-host-admin · 知遥统一 Web 管理后台

DSH Web 同源插件，固定在 B23 `0.3.0-rc.4` 的独立包，入口是 `http://<宿主同源>/zy-admin/`。
一个后台聚合六区：运行总览、模型与用量、任务与成长、记忆中心、权限与配置、数据与备份。

- 不新增 Agent、数据库、第二模型服务、反代、端口或登录系统；复用 DSH WebServer 的 `auth: required` 同源会话与 `owner` 主体，非 owner 在插件内再判 403。
- 不修改现有 `runtime/bridge` 服务逻辑、正式 3081/3080、App 主 UI 或 shared store；本包只新增文件。
- 数据全部来自现有事实源：宿主进程/系统 API、`dsh-settings` 原生服务、`/dsh-go/v1/*` 现有路由（宿主侧 loopback 转发浏览器自己的 Host/Cookie）、MemOS 官方 viewer REST（宿主侧调用，凭据不下发浏览器）。
- 前端为轻量原生 HTML/CSS/JS，DOM 只写文本（不拼接 innerHTML），无外部资源；启用 CSP。

## 文件与接线

| 文件 | 作用 |
|---|---|
| `lib/index.js` | 插件入口（`name = "zy-host-admin"`）；注册前缀路由 `/zy-admin`；owner 检查、CSRF/媒体类型校验、静态资源、API 分发、请求取消信号、流式下载 |
| `lib/sections.js` | 六个分区的只读适配：宿主/系统（含 RSS/maxRSS）、settings describe、bridge 只读路由、MemOS 状态/列表/按 ID 详情、原生会话读取；解析 schemastery 表单 schema |
| `lib/subject.js` | 从 MemOS `/api/v1/health` 的可信宿主 namespace 解析当前主体；按主体校验轨迹并读取；主体未知/认证缺失明确拒绝 |
| `lib/actions.js` | 动作 allowlist、持久幂等 + 并发 singleflight + 前端状态核对（reconcile）、条件校验、原生调用、读回与审计 |
| `lib/idempotency.js` | `<DSH_HOME>/zy-host-admin/idempotency.json` 持久幂等记录（只存指纹/安全计划/安全结果；原子写；损坏/不可读明确 degraded，写/rename 失败显式报错；in-flight 不因 TTL/容量清除，满时拒绝新副作用） |
| `lib/backup.js` + `lib/tar.js` | 异步流式备份（白名单/排除凭据/脱敏/限额/取消/原子提交）、主体范围 MemOS 分页导出、manifest+SHA256SUMS、校验、预检、隔离恢复实测、流式 tar.gz 下载 |
| `lib/redact.js` | 备份文本的尽力脱敏（键值/Bearer/token 前缀/PEM；不破坏 JSON 数值与 usage 计数字段；二进制原样透传） |
| `lib/transport.js` | 同源 loopback bridge 客户端（转发 Host/Cookie 保持 owner）与 MemOS 客户端 |
| `public/index.html` `admin.css` `admin.js` | 管理页（六个分区、桌面/390px 窄屏、加载/空/错误态、确认弹窗、后台模型/预算编辑、移动端无横向溢出） |
| `cordis.patch.yml` + `package.json` | 作为插件包安装时的 bundle patch 与 DSH 版本范围声明 |
| `wiring/zy-host-admin.overlay.example.yml` | 独立接线示例（overlay `- insert:`） |
| `test/sections.test.mjs` `test/actions-backup.test.mjs` | 单测（共 20 项：主体范围、认证/未知主体、持久幂等、reconcile、并发 singleflight、账本损坏/写/rename 失败、in-flight TTL/容量、脱敏与 opaque 标记、限额/取消、恢复目录与回执） |
| `e2e/acceptance.mjs` + `e2e/review-checks.mjs` + `e2e/store-failure-checks.mjs` + `e2e/fixtures/` + `e2e/screenshots/` + `e2e/evidence/` | 真实 rc.4 隔离宿主 + 真实 Chromium 验收、复审项证据脚本、损坏账本负例脚本、仅测试用 mock LLM/guest 认证 fixture、截图与脱敏证据 |
| `README.md` | 本文件：安装/卸载/回滚、支持矩阵、测试与 C/D 整合说明 |

### 安装（独立接线，不手改既有源码）

1. 把本目录放在宿主可读路径（仓库内 `runtime/plugins/zy-host-admin` 即可）。
2. 在目标 profile 的 `cordis.patch.yml` 的 `- insert:` 列表里追加，或用 `--patch` overlay（示例见 `wiring/zy-host-admin.overlay.example.yml`）：

```yaml
- insert:
    - id: zy-host-admin
      name: /绝对路径/runtime/plugins/zy-host-admin/lib/index.js
      config:
        memosUrl: http://127.0.0.1:18816   # 实际 MemOS viewer 端口
        # tunnelUrl: ''                    # 可选，配置后总览会探测；不配显示 unknown
        # settingsNamespaces: [permission, agent-default-model, ui-settings-general]
        # bridgePrefix: /dsh-go
        # backupMinFreeMemoryBytes: 209715200  # 默认 200 MiB；可用内存低于该值暂停备份
        # backupMinFreeDiskBytes: 67108864      # 默认 64 MiB 保留空间
```

3. 重启该宿主进程（不要改正式 3081/3080；先在隔离宿主验证）。浏览器用现有 DSH Web 登录后打开同源 `/zy-admin/`。

也可作为包安装：`dsh plugin --profile <profile> add /绝对路径/runtime/plugins/zy-host-admin`（读取 `cordis.patch.yml`，用 profile 配置覆盖 `memosUrl`）。

### 卸载与回滚

- 去掉 `- insert:` 里的 `zy-host-admin` 项（或 `dsh plugin remove zy-host-admin`），重启宿主即可回滚；没有数据库迁移、没有改其他插件配置。
- 插件数据只在 `<DSH_HOME>/zy-host-admin/`（`audit.jsonl`、`idempotency.json`、`backups/`、`restore/`），可保留或手动删除。
- 本后台触发过的原生设置/授权变更（例如 `permission.defaultPreset`、schedule 模式/授权/模型/预算）会留在宿主原生配置中；回滚本插件不会自动撤销它们，请用原生设置或页面改回。

## API 契约（同源，均要求 owner）

- `GET /zy-admin/api/overview`：聚合版本/运行环境（含 `runtime.rssBytes/maxRssBytes`）、CPU/内存/磁盘、WebServer/bridge/MemOS/浏览器/后台成长/隧道健康（各项独立超时、`errors[]`、采样时间与 `source`）；桥接与 MemOS 调用失败只标 `unavailable/degraded`，不把整页判死。
- `GET /zy-admin/api/{models,tasks,growth,memory,permissions,backup}?cursor=...`
  - `tasks`：`limit`(1..50, 默认 10)、`cursor` 偏移；`?detail=<taskId>` 返回单任务 + 原生 `sessionController.events` 最近 40 条事件摘要；`?session=<sessionId>` 读取原生 `sessionController.state/events`，供恢复后核对会话。
  - `growth`：schedule + feed/ideas/goals/work-links/runs + idea preferences，各列表最近条数有上限。
  - `memory`：默认只回状态/计数；`?list=1&limit&offset&q` 才分页读取，按可信主体 `ownerAgentKind/ownerProfileId` 过滤；`?detail=<id>` 读取单条，外主体/不存在统一 404；元数据带乐观并发 `version`。全局计数来自 `/overview` 并在响应标明口径。
  - `models`：Chat 默认模型、Work 实际模型、后台成长模型/状态/预算/授权、用量与账本。
  - `permissions`：`schemaVersion:1`；`settings` 分组只发 allowlist 命名空间的脱敏值和解码后的可编辑字段；`background` 展示/修改 approvals；`capabilities` 只读；`unified-policy` 展示原生主人策略版本与真实能力开关/浏览器模式（原生接口缺失时诚实显示不可用）。
  - `backup`：类别摘要、最近备份、最近审计与说明；记忆类别只展示当前可信主体状态。
- `POST /zy-admin/api/actions`：`{action, requestId, ...}`；动作 allowlist：
  - `growth.set-mode`、`growth.set-approvals`、`growth.set-model`、`growth.set-budget`、`growth.emergency-stop`、`growth.resume`（均走原生 `/dsh-go/v1/zy/schedule` + 回读；模型切换沿用原生清除付费/未知费用授权的语义）
  - `task.cancel`（原生 `sessionController.cancel`，轮询原生任务至终态；未到终态返回 502 并保留可核对记录）
  - `memory.update`、`memory.delete`（先按可信主体读取并校验版本，再写/删和读回；外主体/无主体拒绝）
  - `settings.update`（原生 `settings.update` + revision + 回读，仅 allowlist ns）
  - `policy.update`（同一原生主人策略 `GET/POST /dsh-go/v1/owner-policy`、expectedRevision CAS、明确确认 + 原生回读；仅编辑能力开关、浏览器模式和 HTTPS origin，私有规则在宿主保留，不下发管理后台或写入审计账本）
  - `backup.create`、`backup.verify`、`backup.restore-preflight`、`backup.restore-isolated`
- `GET /zy-admin/api/backups/<id>/download`：流式 tar.gz 下载（先流式校验；仅 owner 显式点击）。
- `GET /zy-admin/api/audit`：最近 30 条操作审计（只有 actor/action/time/result/code，无正文/凭据）。

校验、幂等与并发：POST 要求 `Content-Type: application/json`、同源 `Origin`、非 `cross-site`；`requestId` 必须 8–128 位 `[A-Za-z0-9_-]`。同一 owner+requestId 的并发请求 singleflight 只执行一次；完成结果持久化（只存指纹/安全计划/安全结果，不存正文），同键同体重放返回 `idempotent:true`，同键异体 409。进程重启后若存在 in-flight 计划，会先按动作读取真实状态核对（记忆字段哈希/版本、settings revision+字段哈希、schedule 模式/选择/预算/授权、任务终态、备份 manifest、恢复回执）：已达成则补记为完成，未变则继续，状态不明/已变化则 `409 outcome-unknown`/冲突，不盲目重放；无 plan 的未确认记录说明副作用尚未开始，可安全重试。审计只在实际执行流程记录，重放不重复。`memory.update/delete` 与 `/settings.update` 用原生版本做 409 冲突；删除/隔离恢复必须 `confirm=true`。

**持久受理账本故障边界**：`idempotency.json` 不存在才是正常空账本；文件损坏/格式异常/不可读时账本标 `degraded`（overview 的 `health.idempotency` 可见原因），所有可能产生副作用的动作返回 `503 idempotency-store-degraded` 且在任何副作用之前拒绝；只读分区与 `backup.verify`/`backup.restore-preflight` 不受影响。`begin`/`setPlan` 写或 rename 失败会回滚内存并返回 `503 idempotency-persist-failed`（`setPlan` 失败发生在副作用前）；执行完成后 `finish` 持久失败返回 `503 idempotency-finish-failed`（`reconcileRequired:true`），保留 in-flight plan，重试时按真实状态核对后补记，不重复副作用。TTL/容量只清理 `done` 记录；未确认 `in-flight` 永不因 TTL 或容量驱逐，若记录达到上限（默认 1000）仍全部是 in-flight，则以 `idempotency-capacity` 明确拒绝新副作用并写明 in-flight 数量。修复/删除损坏文件后可自动恢复，无需重启。

## 六区支持矩阵（真实/未支持如实）

| 分区 | 已实现并实测 | 未支持 / 边界 |
|---|---|---|
| 运行总览 | DSH/Node/bridge/插件版本、PID/启动/运行时长/平台/`DSH_HOME`、RSS/maxRSS；CPU/负载/内存/磁盘；WebServer、bridge、MemOS、浏览器、后台成长、隧道状态；采样时间+source+局部 `errors[]` | 隧道默认 `unknown`（不读 cloudflared 配置，需 `tunnelUrl` 才探测）；CPU 用负载而非百分比；磁盘为 `DSH_HOME` 所在挂载点 |
| 模型与用量 | Chat 默认模型；Work 实际模型；后台成长模型/可用性/费用分类/授权；页面内编辑后台模型（provider/model/reasoningEffort，支持清空）与预算 6 字段（原生校验 + 回读 + 变更即回读 `growthModelStatus`）；用量来自 zy-life `runs[].usage`；账本 `runsToday`/预算 | 不展示供应商订阅余额；`estimatedCost` 只透传；无实时逐请求用量/跨配置账单；后台运行/手动触发生成不在此页面开放（避免顺手触发模型费用） |
| 任务与成长 | 原生任务分页/状态/outcome/复核/模型/浏览器摘要、单任务详情+原生会话事件尾部；`?session` 读原生会话状态/事件；真实运行任务经现有取消入口到终态（隔离宿主用 test-only mock 模型验证，0 外部/0 付费）；后台急停/恢复/调度模式/授权/模型/预算修改与回读；Feed/Ideas/Goals/Work Links/Runs 展示 | 后台创建任务/点子/目标、手动触发生成未开放；真实付费模型取消未验证（仅隔离 mock 模型） |
| 记忆中心 | 状态/版本/全局计数；原生记忆学习保存设置、独立模型、实际插件桥接及配额提示；点击后分页列表；按可信主体严格过滤与按 ID 详情校验；编辑（summary/tags/userText/agentText 白名单）/删除带版本冲突、确认、回读与主体校验；真实 MemOS 读写 | MemOS 启用密码保护时宿主侧无会话 → 状态/列表 `degraded`/`authRequired`，按 ID 与写/删/含记忆备份一律拒绝（503），不假装空列表；搜索是 traces 文本过滤而非语义检索；不新建/提炼记忆；不编辑 skill/policy；硬删除无回收站 |
| 权限与配置 | 原生 `settings.describe(redactSecrets)` 解码后编辑 allowlist 命名空间（默认 `permission`、`agent-default-model`、`ui-settings-general`），走 `settings.update` + revision + 回读 + 重启持久；后台 approvals/模型/预算修改；桥接/zy-life 能力只读展示；`unified-policy` 通过已有原生主人策略读写、CAS与回读 | 不新建政策库、不绕过敏感确认；私人主人规则仍在原生设置，不下发后台；浏览器与Chat开关按实际原生策略生效 |
| 数据与备份 | 异步流式备份（不整包入内存）：先查可用内存（默认 ≥200 MiB）与磁盘、文件数/字节上限；配置白名单、排除 `.credentials.yaml`/`launch.env`/MemOS 凭据/锁文件/其他主体；文本尽力脱敏（合成密钥实测不落盘，JSON 保持有效）、二进制原样透传并在 manifest 明确标 `scan:"opaque-binary", redacted:false`（顶层 `redaction.bestEffort/opaqueBinaryUnscanned` 如实计数）；MemOS 按当前可信主体分页导出；staging+原子提交+取消清理；流式校验/SHA256SUMS、流式下载；预检差异；隔离恢复目录逐文件校验+`.complete.json` 回执+`restore-plan.json`；隔离 rc.4 启动后真实读取恢复的 zy-life 数据/原生会话，并用 MemOS 原生 `/api/v1/import` 导入恢复内存后读回 | 不支持完整敏感凭据备份（脱敏为尽力规则，不伪称完整恢复；二进制 opaque 未扫描、不构成无秘密证明；完整敏感备份需另行明确选择+加密设计）；恢复目录需按 `restore-plan.json` 补运行环境（node_modules 等）；记忆恢复需在隔离实例调用原生 import（插件不在正式实例自动写入）；不含 attachments、手机本地 AES/`.enc` 密钥、NAS/公网 |

## 安全与反例（已在真实验收/单测覆盖）

- 未认证访问 `/zy-admin/` 与任意 API → 401。
- 隔离宿主通过 test-only `x-zy-lab-guest` 认证 fixture 分出 `share-viewer` peer：真实 HTTP 访问 `/zy-admin/`、overview、POST action 均 403（生产不加载该 fixture）。
- 无 `Origin`、跨站 `Origin`、非 JSON `Content-Type` 的 POST → 403；未知动作/非 allowlist → 400；无 `requestId` → 400。
- 同 requestId 并发 3 个 `backup.create` 只生成 1 个备份目录；重启后同键重放返回 `idempotent:true` 且不新建、不重复审计；同键异体 409；未知结果先核对真实状态。
- 主体边界：列表过滤外主体；直接 ID GET/PATCH/DELETE 外 profile/外 agent 轨迹均 404 且内容不变；主体未知/无 owner 轨迹拒绝（单测）；MemOS 密码保护下列表/详情/写/删/含记忆备份全部诚实拒绝。
- 备份篡改（改 1 字节）→ verify 409 `checksum-mismatch`；回滚后通过；恢复目录逐文件核对；脱敏后的文件与原始 live 文件 `changed` 差异已提示，不得把脱敏备份直接覆盖正式宿主配置。
- 取消大文件备份后无 `.tmp-*`、无新 final 目录，同 requestId 可重试；大文件期间 native schedule/tasks/admin 请求保持可响应；RSS 峰值增量远小于文件体积（实测见下）。
- 凭据：备份与审计不包含凭据/正文；浏览器拿不到 MemOS 内部凭据；bridge 调用复用浏览器自身 Cookie；页面 CSP 仅同源。

## 测试与可重复命令

```bash
cd runtime/plugins/zy-host-admin
for f in lib/*.js public/admin.js e2e/acceptance.mjs e2e/review-checks.mjs e2e/fixtures/*.mjs; do node --check "$f" || exit 1; done
node --test test/*.test.mjs        # 包含原20项及统一主人策略新增回归
```

真实浏览器验收（隔离 rc.4 宿主，不碰 3081/3080）：

1. 准备独立目录 `<base>/run`：独立 `DSH_HOME`（从现有 profile 复制 `node_modules` 符号链接，profile `cordis.patch.yml` 改 `profileId/home/viewerPort` 为隔离值）、独立 MemOS home（`config.yaml` 指向只读模型缓存）、独立 overlay、独立 launch token；端口示例 3098/18998。
2. 验收 overlay：`- insert:` 增加 `dsh-go-bridge`、`zy-host-admin`；复审脚本另加载仅测试用 `e2e/fixtures/lab-mock-llm.mjs`（provider `lab`、慢速合成流，支持 abort，0 外网/0 付费）与 `e2e/fixtures/lab-guest-auth.mjs`（`x-zy-lab-guest: 1` → `share-viewer` peer）。生产接线不要加载 fixtures。
3. 用已安装的 rc.4 `lib/bin.js` 启动：`DSH_HOME=... DSH_FIXED_LAUNCH_TOKEN=... ZY_LIFE_MEMOS_URL=... node .../bin.js --profile zyadmin --patch overlay.yml --no-open --host 127.0.0.1 --port 3098`。
4. 准备合成隔离数据：MemOS 导入 lab 合成记忆；zy-life 写入合成 Feed/Runs 与 1 个点子/目标（脚本自动重置 MemOS lab 词条）。

```bash
cd runtime/plugins/zy-host-admin
# 74 项主验收 + 13 张真实浏览器截图
ZY_ADMIN_BACKUP_ROOT=<base>/run/dsh-home/zy-host-admin/backups \
node e2e/acceptance.mjs --step=main --base=http://127.0.0.1:3098 --memos-url=http://127.0.0.1:18998 \
  --token-file=<base>/run/.launch_token --out-dir=<base>/run/evidence
# 重启隔离宿主
node e2e/acceptance.mjs --step=verify-restart --base=http://127.0.0.1:3098 --out-dir=<base>/run/evidence
```

复审 5 项证据（需加载上述测试 fixtures；步骤间按注释重启/启动隔离宿主）：

```bash
node e2e/review-checks.mjs --step=main --base=http://127.0.0.1:3098 \
  --memos-url=http://127.0.0.1:18998 --dsh-home=<base>/run/dsh-home --memos-home=<base>/run/memos-home
# 重启隔离宿主
node e2e/review-checks.mjs --step=verify-restart --base=http://127.0.0.1:3098 --dsh-home=<base>/run/dsh-home --memos-url=http://127.0.0.1:18998
# 从恢复目录启动第二个隔离宿主（3099/18999），原生读取并导入 MemOS（脚本自动清理）
node e2e/review-checks.mjs --step=restore-boot --base=http://127.0.0.1:3098 --dsh-home=<base>/run/dsh-home \
  --out-dir=<base>/run/evidence/review --dsh-bin=/absolute/path/to/dsh/lib/bin.js
```

受理账本损坏负例（先停隔离宿主，把 `<base>/run/dsh-home/zy-host-admin/idempotency.json` 改成非法 JSON，再启动宿主）：

```bash
node e2e/store-failure-checks.mjs --base=http://127.0.0.1:3098 \
  --token-file=<base>/run/.launch_token --dsh-home=<base>/run/dsh-home \
  --memos-url=http://127.0.0.1:18998 --out-dir=<base>/run/evidence/review
```

Chromium 需要可写 `HOME`/`XDG_CONFIG_HOME`/`XDG_CACHE_HOME`（脚本在临时目录创建）；Playwright 从 `runtime/browser/node_modules/playwright-core` 加载，也可用 `--playwright=<path>` 或 `--chrome=<path>` 指定。

本次隔离验收结果（脱敏证据与截图在本包 `e2e/`）：
- 回归：`acceptance main` 74/74、`acceptance verify-restart` 8/8（`e2e/evidence/e2e-main.json`、`e2e-verify-restart.json`）。
- 复审：`review main` 53/53、`verify-restart` 7/7、`restore-boot` 7/7（`e2e/evidence/review-main.json`、`review-verify-restart.json`、`review-restore-boot.json`）。
- 受理账本负例：损坏 `idempotency.json` 后重启隔离宿主，overview 标 degraded、带副作用动作 503 且无新备份/无删除、只读分区与纯校验动作可用、修复文件后自动恢复（`e2e/evidence/store-failure.json`；写/rename/finish 失败由单测注入覆盖）。
- 备份样本仅保留脱敏 manifest：`e2e/evidence/backup-manifest-sample.json`；仓库不再提交完整备份 tar.gz。
- 截图：`e2e/screenshots/desktop-*.png`（7 张）与 `mobile-*.png`（6 张，390px 无横向溢出）；全部为隔离合成数据，无真实用户内容。

## 性能与轮询

- 备份走异步流/逐块 SHA-256/staging 原子 rename；先查限额与主体，取消信号在块间检查并清理 staging；下载先流式校验再流式 tar.gz。
- 实测（隔离 rc.4，96 MiB 合成二进制会话文件，备份期间并发请求 25 轮）：native schedule p95 26 ms / max 57 ms，native tasks p95 23.2 ms / max 29.7 ms，admin overview p95 140.1 ms / max 160.6 ms；宿主 RSS 高水位增量 47.6 MiB（文件 96 MiB，未整包读入内存）；取消后无临时目录/无 final 目录，同 requestId 重试成功。
- 总览只并行轻量读；仅总览在页面可见且停留时每 20s 轮询，失败退避最多 60s；标签隐藏暂停。
- 分页/上限：tasks 最近 50 内切片（默认 10）、memory 默认 10 最大 30、growth 各列表 10、work-links 20、runs 采样 30、会话事件 40 条且摘要截断 280 字；备份默认最多 5000 文件 / 256 MiB，超限明确报 `backup-too-large`。

## C / D 后续接口整合

- 统合集成后，权限组 `unified-policy` 复用 C/D 的真实原生 owner-policy API；关闭、宿主预设、自定义 HTTPS 站点、普通公网 mode 及原生返回的 Chat 能力开关都经 `policy.update` 的明确确认、expected revision、原生调用和回读。现有持久账本仅保存摘要和安全回执；不读写第二政策库、不在前端写死权限、不展示或修改私有主人规则。原生规则通过实际已有主人设置管理。
- 后台模型与预算已直接接 `PUT /dsh-go/v1/zy/schedule`（原生校验/状态回读，不新增授权机制）；D 的自主步骤接口如进入 bridge capabilities，会在能力区动态展示；未合并时不显示假开关。新动作接入 `lib/actions.js` 的 `ACTIONS` allowlist + 校验/幂等/回读即可。
- 管理后台的数据操作仍复用原生接口，不另造 host adapter。Linux 平台原生插件所有权验证例外仅修复 rc.4 已在可信安装锁明确声明为非本平台可选包、安装补丁明确禁用的 CUA 项；缺少证明或出现实际外部条目仍严格拒绝。

## 本次未验证 / 风险

- 完整敏感凭据备份不支持：脱敏是已知模式+键名的尽力规则（文本可能漏检或误伤；二进制文件原样透传、manifest 标为 `opaque-binary` 未扫描）；若需完整凭据恢复，必须另行设计明确选择+加密方案，本版不伪称支持。
- 恢复目录是隔离数据目录，不含运行时 `node_modules`/引擎；需按 `restore-plan.json` 补运行环境后启动；MemOS 记忆需在隔离实例用原生 import 导入，插件不向正式实例自动写入。
- 真实付费/外部模型调用、3080/3081 部署、打包发行未做；真实模型取消未验证（隔离仅用 test-only mock 模型与 guest auth fixture）。
- 大备份仅验证单个 96 MiB 合成文件；数百 MB 级、磁盘写满、断电中断恢复未压测；并发 singleflight 与重启核对在隔离单进程验证，不含多进程同时写同一 `DSH_HOME` 的场景。
- MemOS/浏览器崩溃恢复、多日长期轮询、iPhone Safari 真机未验证。
- 隧道健康默认 unknown（未配置探测）；若需展示在插件配置 `tunnelUrl`。

### 记忆学习给主人可见控制

记忆中心首屏只读可信主体的原生 `GET /api/v1/config` 与原生插件条目 `GET /dsh-go/v1/plugin-config[/memos-local-memory]`；配置值、运行中插件的 `hostLlmEnabled`、凭据存在/引用状态、独立端点来源和真实可用性分别展示。原生健康接口可能在重启前显示保存的新模型名称，因此不把健康名称当作已生效。只接受已经存在且来源可信/同一 profile 的原生插件；认证不可用、主体或来源不匹配时，不写任何学习设置。

`memory.learning.update` 复用当前主人认证、同源POST、同请求幂等、持久计划与回读，严格只允许模式、同可信端点的独立模型，以及符合条件的首次HTTPS端点准备。比对可验证的设置指纹并序列化后台自身的并发写；原生 Viewer 的 PATCH 没有事务版本，不能宣称与直接原生 Viewer 并发写入绝对原子，若观察到变化拒绝或返回待核状态。已有凭据/headers/专用槽时不替换端点，避免旧密钥发往其他服务；本后台不收取、不显示、不保存或记录凭据和原生完整 config。专用L3/技能槽必须继承独立主模型才会在本简化设置中启用完整学习；独立路线未就绪的详细原因会显示。首次端点准备保持轻量、禁止回退宿主且仅保存，不能冒充凭据已就绪。若需改宿主桥接，复用 App 的原生 MemOS 插件配置 `hostLlmEnabled`，不新增另一套插件配置。

保存完整模式或改变模型/端点需要主人明确确认该服务商已有免费额度或实际硬配额；后端不会检验、猜测或把 zy-life 的每日预算当成 MemOS 的真实费用限制。保存后须由主人安排原生宿主安全重启，不自动重启/发测试请求/正式启用；轻量表示暂停 reward/L2/L3/技能演化，而基础摘要、召回与普通记忆仍工作，不能承诺零模型消耗。原生配置密钥掩码仅说明存在配置或引用，并非实际服务可用。
