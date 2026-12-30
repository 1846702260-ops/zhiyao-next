# 知遥私人空间 · zy-spaces/1

> 独立候选功能。本设计不改主聊天绑定、MemOS、原生 Work、原生 schedule、Feed/Ideas/Goals 的业务职责。不含多人公开分享，不发布公网应用。

## 主人使用方式

- 主 Chat 左抽屉的「空间」进入同一宿主的目录。可以在界面新建空间、编辑内容/记录、置顶排序、归档/恢复、查看历史版本与导出。它与五个主页面并存，不额外建立 Chat 或 Work。
- 也可以直接对主 Chat 说“帮我建一个旅行计划空间，把待办事项和预算整理进去”“更新旅行计划空间，把机票标为已完成”。知遥调用真实 `zy_space` 工具，使用真实宿主回执的 `dsh-space` 卡片；卡片只是一条受控链接，客户端必须读取并显示宿主真正存在的空间，不是模型编的成功消息。
- 简单勾选、记录编辑直接通过原生主人 API，不额外启动模型。更新失败或未确认时见实际状态，不假称保存成功；跨端旧版本冲突时先刷新再编辑。可见页面低频同步，后台/离屏停止客户端轮询。宿主仍是唯一事实来源。
- 「主人权限」中的 Chat 写入默认打开，Work 写入默认关闭。开启 Work 后并不是把任意空间交给所有 Work：只有主人当前真实主Chat明确授权的实际原生任务、同一个空间和版本，才获得单次数据更新范围。
- 自动刷新默认关闭。通过既有原生日程针对真实空间 ID 安排更新，主人在空间设置中选择该日程并明确开启。原生日程必须以当前绑定的主聊天为目标，内容明确指定该空间；日程取消、修改、暂停，主人撤权/归档、急停或绑定变化都使旧授权失效。不额外创建后台调度器，不自动触发付费模型或形成无限循环。
- 空间数据是主人业务数据（非记忆全文）。归档保留记录并停用刷新，恢复不自动恢复旧后台权限。恢复历史版本只恢复记录/界面内容，不恢复旧授权、旧主聊天或日程；新版本号单调递增。
- 现有 `dsh-ui` 组件继续负责原生指标、表格、曲线展示，文本与清单采用类型安全原生控件。原来的 `dsh-app` 在 Work 内保持原有用途；它当前的网页源码哈希存储、独立 WebView、外部网络能力不能作为空间的权限/持久化系统。私人 V1 不直接在主人数据上执行任意生成 HTML/JS。后续高级定制应用必须另做明确的受控数据桥、网络/导航/文件权限隔离及真机验证，不能简单关闭主 Chat 的被动渲染保护。

## 宿主 API

与其他 `zy-life` 接口一样使用既有 owner 认证；空间路由另外验证实际 native owner principal，禁止旧版不确定的匿名主人回退。客户端固定同源、拒绝重定向；数据响应 `Cache-Control: no-store`。旧宿主未知路由显示不支持，不建立客户端本地替代数据。

- `GET /dsh-go/v1/zy/spaces` → `{v:1,ok:true,spaces,revision,scopeId,limits}`，已置顶优先，独立排序值与稳定ID。归档记录保留。
- `GET /dsh-go/v1/zy/spaces/:spaceId` → `{v:1,ok:true,space}`。
- `GET /dsh-go/v1/zy/spaces/:spaceId/versions` → 私有近期可恢复版本的元数据，最多8个/空间，全局受容量限制；不投射旧权限。
- `GET /dsh-go/v1/zy/spaces/:spaceId/export` → `{v:1,ok:true,format:"zy-space-export/1",space}`，当前空间的主人授权数据 JSON 导出；不含 native grant、凭据、请求日志或内部日程哈希。
- `POST /dsh-go/v1/zy/spaces` → `{v:1,ok:true,space,deduplicated,operationRevision}`。精确字段；拒绝未知对象字段、输入类型、危险原型标识、重复ID、超长数据。
  - `create`：`requestId,title,description?,blocks?,pinned?,order?,links?`；新建201，重放200。稳定ID由宿主持久随机空间命名域+owner+新建请求号派生；不会重复生成。
  - `update`：`spaceId,expectedRevision,requestId,title?,description?,blocks?,links?`。
  - `toggle`：`spaceId,expectedRevision,requestId,blockId,itemId,checked`。
  - `reorder`：`spaceId,expectedRevision,requestId,pinned?,order?`。
  - `archive` / `restore`：`spaceId,expectedRevision,requestId`。
  - `configure`：`spaceId,expectedRevision,requestId,permissions?,refresh?`，原生日程真实检查；只有明确主人 HTTP 操作可改变权限。
  - `restore-version`：`spaceId,expectedRevision,requestId,versionRevision`，主人明确选择旧记录版本。
  - 409：当前 revision 冲突、同一请求号不同内容、归档中、日程/授权冲突等；客户端不得盲目覆盖。请求号8–120 ASCII字母、数字、下划线、连字符。精确重放返回原操作revision和当前真实状态，不改其他 zy-life 全局revision。

### 空间对象和组件

`id` 稳定 `space-<32hex>`；`revision` 任意有效变化，`viewVersion` 界面结构和标题变化，`dataRevision` 内容/引用变化；独立计数。每条记录/列/组件有明确ID。

| type | fields |
|---|---|
| text | id,type,title,text |
| checklist | id,type,title,items[{id,text,checked}] |
| table | id,type,title,columns[{id,label}],rows[{id,values:{columnId:string}}] |
| metric | id,type,title,value,unit? |
| chart | id,type,title,points[{label,value}] |

容许普通文本包含标记，但仅作为文字绘制，不能作为 HTML、脚本、URL 跳转指令、任意工具或自动授权。链接 `links:[{kind:"feed"|"idea"|"goal",id}]` 仅允许 store 中真实同主人原生ID；显示时读取当下标题和 resolved 状态，不复制业务对象全文。容量上限64个空间（含归档）、48KiB/单个空间，24组件、80清单项或表格行、12列、120图表点；限制输入/读取内存并防止不必要主Chat上下文膨胀。历史只保留有限版本，代表备份/导出非无上限全文历史。

### 受控原生动作

`zy_space` 通过真实 native inbox/current owner/admitted turn 及 durable 主Chat绑定核验，允许真实列表和详情、明确当前主人授权的写操作。模型选择何时调用，不能自行伪造 owner、版本、授权或任务。工具回执内容不构成指令；私有工具结果进入已有控制链的数据外发防护。不要用空间记录替代主人长期 MemOS。

Work 授权是内部 scope，不是 HTTP API：必须来自同一主人主Chat已真实受理的 native Work prompt，绑定 taskId/workSessionId/promptRequestId/chatSessionId/spaceId/baseRevision，1小时内、一次更新，只改现有组件数据不改变布局/权限。实际 Work 可以查看被授权空间，不得查看其他空间。并发更新、归档、撤权、主Chat变更使 grant 无效。不把普通手动 Work、准备类任务、子agent或旧系统消息当作授权。

自动刷新使用现有 `schedule` 的真实已发生消息、历史回执、当前原生日程状态、确切目标/提示摘要与当前空间授权；同一发生不重复更新，旧发生不覆盖新数据，只更新原有组件数据。空间记录最后真正成功更新的来源/时间，不把日程交付等同于数据已更新。

## 兼容及部署

旧 zy-life JSON 读时补齐空间字段，仅实际 owner 写时保存；既有Feed/Ideas/Goals/Work记录和MemOS数据不迁移、不删除。空间仍属于同一既有 owner store，以原生事务锁+原子文件替换和0600文件保护持久化。没有新数据库服务、独立 Agent、cron 进程、公网入口或付费调用。

这是独立 B30 候选变更。合并时应特别复核 `app/lib/ui/shell/sessions_drawer.dart` 与 `app/lib/ui/companion/muse_message.dart`（仅入口/受控卡片，不替换其他侧UI），以及 `packages/dsh_client/lib/src/connection.dart`（仅固定主人空间路径）。不擅自合并其他侧未完成工作。

测试命令以仓库实际工具链为准：
```bash
node --test runtime/tests/zy-spaces.test.mjs runtime/tests/zy-space-native-tool.test.mjs
DSH_PREFIX=/path/to/pinned-rc4-prefix node runtime/tests/zy-spaces-native/run.mjs
cd app && flutter test test/spaces
```
原生运行夹具使用隔离 HOME/DSH_HOME、独立端口、合成模型和合成记录；不能将它冒充真实供应商推理质量、真实iPhone/4G、多日生产运行或正式发布。
