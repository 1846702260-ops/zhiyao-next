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
| `lib/index.js` | 插件入口（`name = "zy-host-admin"`）；注册前缀路由 `/zy-admin`；owner 检查、CSRF/媒体类型校验、静态资源与 API 分发 |
| `lib/sections.js` | 六个分区的只读适配：宿主/系统、settings describe、bridge 只读路由、MemOS 状态/列表；解析 schemastery 表单 schema |
| `lib/actions.js` | 动作 allowlist、`requestId` 幂等、条件校验、原生调用、读回与审计 |
| `lib/backup.js` + `lib/tar.js` | 安全备份（白名单/排除凭据）、manifest、SHA256SUMS、校验、恢复预检、隔离恢复实测、tar.gz 下载 |
| `lib/transport.js` | 同源 loopback bridge 客户端（转发 Host/Cookie 保持 owner）与 MemOS 客户端 |
| `public/index.html` `admin.css` `admin.js` | 管理页（六个分区、桌面/390px 窄屏、加载/空/错误态、确认弹窗、移动端无横向溢出） |
| `cordis.patch.yml` + `package.json` | 作为插件包安装时的 bundle patch 与 DSH 版本范围声明 |
| `wiring/zy-host-admin.overlay.example.yml` | 独立接线示例（overlay `- insert:`） |
| `test/unit.test.mjs` | 单测（8 项） |
| `e2e/acceptance.mjs` + `e2e/screenshots/` + `e2e/evidence/` | 真实 rc.4 隔离宿主 + 真实 Chromium 验收脚本、截图与回执 |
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
```

3. 重启该宿主进程（不要改正式 3081/3080；先在隔离宿主验证）。浏览器用现有 DSH Web 登录后打开同源 `/zy-admin/`。

也可作为包安装：`dsh plugin --profile <profile> add /绝对路径/runtime/plugins/zy-host-admin`（读取 `cordis.patch.yml`，用 profile 配置覆盖 `memosUrl`）。

### 卸载与回滚

- 去掉 `- insert:` 里的 `zy-host-admin` 项（或 `dsh plugin remove zy-host-admin`），重启宿主即可回滚；没有数据库迁移、没有改其他插件配置。
- 插件数据只在 `<DSH_HOME>/zy-host-admin/`（`audit.jsonl`、`backups/`、`restore/`），可保留或手动删除。
- 本后台触发过的原生设置/授权变更（例如 `permission.defaultPreset`、schedule 模式/授权）会留在宿主原生配置中；回滚本插件不会自动撤销它们，请用原生设置或页面改回。

## API 契约（同源，均要求 owner）

- `GET /zy-admin/api/overview`：聚合版本/运行环境、CPU/内存/磁盘、WebServer/bridge/MemOS/浏览器/后台成长/隧道健康（各项独立超时、`errors[]`、采样时间与 `source`）；桥接与 MemOS 调用失败只标 `unavailable/degraded`，不把整页判死。
- `GET /zy-admin/api/{models,tasks,growth,memory,permissions,backup}?cursor=...`
  - `tasks`：`limit`(1..50, 默认 10)、`cursor` 偏移；`?detail=<taskId>` 返回单任务 + 原生 `sessionController.events` 最近 40 条事件摘要。
  - `growth`：schedule + feed/ideas/goals/work-links/runs + idea preferences，各列表最近条数有上限。
  - `memory`：默认只回状态/计数（`listLoaded:false`，不读词条）；`?list=1&limit&offset&q` 才分页读取，按 `ownerAgentKind/ownerProfileId` 过滤；元数据带乐观并发 `version`。
  - `permissions`：`schemaVersion:1` 可扩展 view schema；`settings` 分组只发 allowlist 命名空间的脱敏值和解码后的可编辑字段；`background` 展示/修改 approvals；`capabilities` 只读；`unified-policy` 明确标注待 C 接入。
  - `backup`：类别摘要、最近备份、最近审计与说明。
- `POST /zy-admin/api/actions`：`{action, requestId, ...}`；动作 allowlist：
  - `growth.set-mode`、`growth.set-approvals`、`growth.emergency-stop`、`growth.resume`
  - `task.cancel`（原生 `sessionController.cancel`）
  - `memory.update`、`memory.delete`
  - `settings.update`（原生 `settings.update`，仅 allowlist ns）
  - `backup.create`、`backup.verify`、`backup.restore-preflight`、`backup.restore-isolated`
- `GET /zy-admin/api/backups/<id>/download`：tar.gz 备份下载（仅 owner 显式点击）。
- `GET /zy-admin/api/audit`：最近 30 条操作审计（只有 actor/action/time/result/code，无正文/凭据）。

校验与幂等：POST 要求 `Content-Type: application/json`、同源 `Origin`、非 `cross-site`，再由 Connection 的源检查兜底；`requestId` 必须为 8–128 位 `[A-Za-z0-9_-]`，同键同体重放返回缓存结果 `idempotent:true` 不重复副作用，同键异体 409；`settings.update`/`memory.update` 用原生 revision 或内容版本做 409 冲突；删除/隔离恢复必须 `confirm=true`；每个动作结果回读校验（`readback.verified`）。

## 六区支持矩阵（真实/未支持如实）

| 分区 | 已实现并实测 | 未支持 / 边界 |
|---|---|---|
| 运行总览 | DSH/Node/bridge/插件版本、PID/启动/运行时长/平台/`DSH_HOME`；CPU/负载/内存/进程 RSS/磁盘；WebServer、bridge、MemOS、浏览器、后台成长、隧道状态；采样时间+source+局部 `errors[]` | 隧道默认 `unknown`（不读 cloudflared 配置，需 `tunnelUrl` 才探测）；CPU 用负载而非百分比；磁盘为 `DSH_HOME` 所在挂载点 |
| 模型与用量 | Chat 默认模型来自 settings `agent-default-model`；Work 实际模型聚合自最近任务 `control.selection`；后台成长模型/可用性/费用分类/授权；用量来自最近 30 条 zy-life `runs[].usage`（真实 token、调用数、失败数、按模型汇总）；账本 `runsToday`/预算 | 不展示供应商订阅余额；`estimatedCost` 只透传，无内置单价推算是未知；无实时逐请求用量/跨配置账单；后台模型选择与 `budget` 编辑 UI 未做，仍走 zy-life 原生接口 |
| 任务与成长 | 原生任务分页（最近 50 个内切片）、状态/outcome/复核/模型/浏览器摘要、单任务详情 + 原生会话事件尾部；取消任务动作；后台急停/恢复/调度模式/5 项授权修改与回读；Feed/Ideas/Goals/Work Links/Runs 最近列表与关联任务 ID 展示 | 后台创建任务/点子/目标、手动触发生成、预算编辑未开放（避免顺手触发模型费用）；`task.cancel` 只在不存在/非运行任务与代码路径验证，未在真实运行中任务上验到取消终态，需后续复验 |
| 记忆中心 | 状态/版本/全局计数；点击后分页列表；按关键词过滤；条目编辑（summary/tags/userText/agentText 白名单）与删除，带版本冲突、确认、读回，真实 MemOS 读写；按主体过滤 | MemOS 启用密码保护时宿主侧无会话 → 显示 degraded（不假装有数据）；搜索是 traces 文本过滤而非语义检索；不新建/提炼记忆；不编辑 skill/policy；硬删除即原生删除，无回收站；计数来自 `/overview` 全局，列表按主体过滤（页面已标明口径） |
| 权限与配置 | 原生 `settings.describe(redactSecrets)` 解码后编辑 allowlist 命名空间（默认 `permission`、`agent-default-model`、`ui-settings-general`），走 `settings.update` + revision + 回读 + 重启持久；后台 approvals 修改；桥接/zy-life 能力只读展示；`unified-policy` 占位 | 不新建政策库、不绕过敏感确认；`allowedOrigins`/浏览器网络策略/Work 开关不是原生可编辑设置，仅状态展示；C 的统一主人开关/策略版本未合并，接入前在该占位组说明 |
| 数据与备份 | 类别统计（config 白名单、sessions、zy-life、MemOS 导出、attachments 说明、手机本地说明）；显式生成备份到宿主本地；manifest+逐文件 SHA-256+SHA256SUMS；校验/篡改拒绝；恢复预检差异；隔离目录解包并逐文件校验；tar.gz 下载；审计 | 不回写正式宿主数据（需主人按原生流程）；不包含 `.credentials.yaml`/`launch.env`/MemOS `config.yaml`/`.auth.json`；不包含 attachments；不做手机 AES 加密备份/换机/`.enc` 密钥；不上传 NAS/公网 |

## 安全与反例（已在真实验收中覆盖）

- 未认证访问 `/zy-admin/` 与任意 API → 401。
- 非 owner（`share-viewer`/guest）在处理器层直接 403（单测覆盖）；隔离宿主未配置 share-viewer 凭据，因此没有可对 HTTP 实测的 guest cookie，这是配置限制而非声明已实测。
- 无 `Origin`、跨站 `Origin`、非 JSON `Content-Type` 的 POST → 403；未知动作/非 allowlist 动作 → 400；无 `requestId` → 400。
- 重复同一 `requestId` 同体只产生一次副作用且不重复审计；同键异体 409；旧 revision/旧版本 409。
- 备份篡改（改 1 个字节）→ verify 409 `checksum-mismatch`；回滚原件后校验通过。
- MemOS 不可达：状态标 `unavailable` 并保留错误原因，列表为空但 `listLoaded` 区分，不把空列表当“已清空”；备份请求 memory 类别时直接失败不生成假备份。
- 凭据：备份与审计不包含凭据；浏览器拿不到 MemOS 内部凭据；bridge 调用复用浏览器自身 Cookie（不新发/不记录 token）；页面 CSP 限制脚本/样式/连接为同源。

## 测试与可重复命令

```bash
cd runtime/plugins/zy-host-admin
for f in lib/*.js public/admin.js e2e/acceptance.mjs; do node --check "$f" || exit 1; done
node --test test/*.test.mjs        # 8/8
```

真实浏览器验收（隔离 rc.4 宿主，不碰 3081/3080）：

1. 准备独立目录 `<base>/run`：独立 `DSH_HOME`（从现有 profile 复制 `node_modules` 符号链接，profile `cordis.patch.yml` 改 `profileId/home/viewerPort` 为隔离值）、独立 MemOS home（`config.yaml` 指向只读模型缓存）、独立 overlay（插入 `dsh-go-bridge` + `zy-host-admin`，`memosUrl` 指向隔离 MemOS 端口）、独立 launch token；端口示例 3098/18998。
2. 用已安装的 rc.4 `lib/bin.js` 启动：`DSH_HOME=... DSH_FIXED_LAUNCH_TOKEN=... ZY_LIFE_MEMOS_URL=... node .../bin.js --profile zyadmin --patch overlay.yml --no-open --host 127.0.0.1 --port 3098`。
3. 准备合成隔离数据（脚本会自动重置合成 MemOS 词条）：MemOS 导入 5 条 lab 合成记忆；zy-life 写入合成 Feed/Runs 与 1 个点子/目标。
4. 运行：

```bash
cd runtime/plugins/zy-host-admin
ZY_ADMIN_BACKUP_ROOT=<base>/run/dsh-home/zy-host-admin/backups \
node e2e/acceptance.mjs --step=main --base=http://127.0.0.1:3098 --memos-url=http://127.0.0.1:18998 \
  --token-file=<base>/run/.launch_token --out-dir=<base>/run/evidence
# 重启隔离宿主
node e2e/acceptance.mjs --step=verify-restart --base=http://127.0.0.1:3098 --out-dir=<base>/run/evidence
```

Chromium 需要可写 `HOME`/`XDG_CONFIG_HOME`/`XDG_CACHE_HOME`（脚本会在临时目录创建）；Playwright 从 `runtime/browser/node_modules/playwright-core` 加载，也可用 `--playwright=<path/to/playwright-core/index.js>` 或 `--chrome=/path/to/chromium` 指定。脚本使用真实 Chromium 完成桌面 1440×1000 与手机 390×844 全部分区、真实 MemOS 编辑/删除、后台急停/恢复、原生 settings 变更与回读、备份生成/校验/预检/隔离恢复/下载、隐藏标签暂停轮询。

本次隔离验收结果（证据与截图在本包 `e2e/`）：
- `main`：74/74 通过（见 `e2e/evidence/e2e-main.json`；另有备份 tar 与完整检查项）。
- `verify-restart`：8/8 通过（见 `e2e/evidence/e2e-verify-restart.json`：权限 `defaultPreset` 重启后仍保留、记忆编辑/删除保留、备份清单仍可校验）。
- 截图：`e2e/screenshots/desktop-*.png`（7 张）与 `mobile-*.png`（6 张，390px 全部分区无横向溢出）；全部为隔离合成数据，无真实用户内容。

## 性能与轮询

- 总览只并行 4 个轻量读：bridge capabilities(3s)、schedule(3s)、runs(3s)、MemOS health(2s)+browser 探测(2s)，单项超时独立；某区失败只加 `errors[]`。
- 列表类数据不做后台轮询；仅总览在页面可见且停留在总览时每 20s 轮询，失败退避到最多 60s；标签隐藏时暂停，返回后恢复。
- 分页/上限：tasks 最近 50 内切片（默认 10）、memory 默认 10 最大 30、growth feed/ideas/goals/runs 各 10、work-links 20、runs 采样 30、会话事件 40 条且每条摘要截断 280 字；不一次吐全量历史。

## C / D 后续接口整合

- 权限组 schema 已留 `unified-policy` 分组（当前 `available:false` + 说明），C 提供统一主人开关/策略版本后，只需在 `sections.js#buildPermissions` 填入该组 `value` 与一个 allowlist 动作（`settings.update` 同模式：expected revision + 原生调用 + 回读）；不新建政策库、不在前端写死权限。
- 后台/任务接口按 `GET /dsh-go/v1/zy/catalog` 的 `capabilities` 动态展示；D 自主步骤接口合并后如出现在 catalog/bridge capabilities，会在能力区自动出现；未合并时不显示假开关。新动作接入 `lib/actions.js` 的 `ACTIONS` allowlist + 校验/幂等/回读即可。
- 本包不修改共享 `runtime/bridge` 逻辑；若后续需要额外 host adapter，独立文件 + 最后接线单独提交。

## 本次未验证 / 风险

- `task.cancel` 的真实运行中任务取消终态未实测（隔离宿主无可用真实模型运行任务）。
- share-viewer/guest 的真实 HTTP cookie 反例未实测（隔离宿主只配置了 owner token；处理器层单测已覆盖 403）。
- MemOS 启用密码保护、MemOS/浏览器崩溃恢复、真实大备份（>数百 MB）、多日运行/长期轮询、iPhone Safari 真机不在本轮验证范围。
- 隧道健康默认 unknown（未配置探测）；若需展示需在插件配置 `tunnelUrl`。
- 备份默认最大 5000 文件 / 256 MiB，超过会明确报 `backup-too-large` 而非截断。
