# B23 后续候选验收记录

基线 `5c6f5ed44c78455e94502fa04d3d1bcf03157885`。只在独立分支验证，正式入口未切换。回滚可直接沿用 B23，未引入新数据库或设置迁移。浏览器资源与客户端哈希必须一起更新，部署前在 runtime/browser 执行 node build.mjs。

## 当前权限路径与缺口

|能力|已有设置及执行判定|边界和本轮范围|
|---|---|---|
|原生命令和文件|app/lib/ui/features/permission_page.dart、permission/defaultPreset、muse-tasks.js 中的任务预设|保留工作区、当前会话和新会话默认权限。未新增全局覆盖|
|搜索与正文|engine_settings/web_search_page.dart、engine_settings_state.dart、control-catalog.js、control-web.js|保留供应商、读取额度和地址校验。未把网页内容用作授权|
|浏览器|runtime/browser/plugin.mjs、broker.mjs、network.mjs、viewer.mjs|仍依赖宿主站点名单与同源策略。支持一次性票据、接管与交还。明确要求观看且成功时最多留 45 秒只读窗口，新任务可替换。新增四档模式与版本撤销，范围见下文|
|任务汇报|control-review.js、zyResearchBudget、muse-tasks.js|短结果在当前模型符合任务路线且获得复核额度时走原会话。无额度保留原生回执。记录与助手消息分开核对。未打通所有失败重试|
|记忆和调度|work_session_source_state.dart、private_memory_page.dart、zy-life/routes.js、service.js、store.js|按主机读取来源。交办会话从抽屉移至宠物页，沿用现有数据。保留独立模型、后台额度和急停。未做跨天真机验收|
|照片与通知|muse_plus.dart、companion_notices_page.dart、操作系统权限|仅已授权的相册预热前 8 张，最近页限 40 张。回前台重查授权。第五个入口复用通知管理，尚未完整实现参考图消息收件箱|

## 隔离复跑

按 docs/rc4-review.md 准备离线前缀和环境。所有命令使用各自的临时宿主。模型为本地合成模型，真实 Chromium、原生 DSH、WebSocket 与模型服务分别验收。

~~~bash
runner=runtime/tests/muse-tasks/e2e.mjs
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1 MUSE_TLS_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_HOLD_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1 MUSE_BROWSER_STOP=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_UNIFIED_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_DISPATCH_TEST=1 MUSE_MEMOS_DIST="$MUSE_MEMOS_DIST" node "$runner"
~~~

- WSS 路径 22 项通过。Flutter 测试连接真实宿主并验证票据。独立 Chromium 加载打包后的 noVNC 页面，观察首个像素矩形写入画布和两次动画帧回调。该信号无法证明手机合成器已显示画面。
- 观看窗口 8 项通过。完成后可读、不可接管、关闭后状态仍为完成。停止 8 项通过，旧票据失效。
- 无复核额度的重启恢复 18 项通过，验证原生回执去重、设置持久化与任务不重派。
- Flutter 选择和滚动测试统计请求次数，不测 iPhone 解码耗时。设置页通过减少订阅字段和取消手机整屏遮罩降低滚动负担，尚无设备帧耗时对照。

## 增量验证与迁移

- 设置 → 权限 → 主人设置。只在当前宿主的主人通道读写，旧宿主需升级。私有文件为 DSH_HOME 下的 zy-owner-policy.json，权限 0600。新配置默认沿用宿主站点，工具不额外禁用。保存使用版本校验，冲突返回 409。回滚前先在新版本关闭浏览器并备份配置，旧版不执行新增限制，必要时从宿主禁用插件。
- 搜索、正文、天气、进程、环境、记忆、研究与标准派活按当前 Chat 调用判定。浏览器可选关闭、宿主名单、自定义 HTTPS 站点、普通公网。仍需宿主安装隔离服务。保存后旧浏览器连接和未经执行的旧版浏览器计划失效。公网模式逐请求验证地址，跨站限公开资源与文档，仍有无法加载的动态站点。无网址时允许模型使用本轮公开搜索返回的无查询参数链接，真实公网自动选站未验。
- 有部署授权后由主人在当前主机粘贴私仓十条原文，保存并重新打开核对，改写或清空保存可纠正或撤回。只影响后续上下文，不清除既有模型历史。已在临时目录导入十条，重载后核对 Chat、标准 Work、Full 的主人及访客上下文，再清空重载。成长和点子模型接入同一来源。未向正式服务写入原文，未逐条测试模型遵循情况。
- 共享请求号绑定操作、目标和动作。回归覆盖跨操作冲突、持久化重放、并发创建与派活去重。使用独立数据目录回放，避免旧版继续向新版账本写入。

### 真实模型记录

隔离 rc.4 宿主，临时 HOME，Go deepseek-v4.1-flash，关闭思考。以回环适配转发到订阅模型，固定单一路线和测试预算。未连接正式会话。以下仅为单次记录。

1. 分别在普通 Chat 和标准 Work 要求调用工具核实北京时间，给出日期、时分和依据。两者均有原生工具调用和结果，均答北京时间 2026-12-28 18:47。提交到完成分别为 4294 ms、6596 ms。并行标题请求可能混入首字统计，未作为首字指标。
2. 在空目录写入无换行的 10 字节测试文件 source.txt。请 Chat 交给标准 Work 复制成 result.txt，回读核对后告诉我内容，仅操作这两个文件。早期复现了二次寻找调度入口、文本写入增加尾换行、核验引用不被接受和测试输出不足。调整交办说明、原生比对证据及测试输出上限后，最终模型自主走普通派活，调用原生命令复制并比对，read 回读、检查尾字节，原 Chat 收到内容 north-8751，正确说明无末尾换行。独立 cmp 一致。此轮没有结构化 steps。结构化计划仅对可识别的简单文件对及原生命令链验证比对和回读，其他命令仍可能缺证。

### 回归与未验

追加 MUSE_POLICY_TEST=1 到上面的 MUSE_HOLD_TEST 命令，隔离宿主共 14 项通过。TLS 和画面链路 22 项通过，使用合成模型。Flutter 定向 142 通过，1 跳过。后端复跑可用以下命令，需设置离线前缀和 MemOS 路径，公开新闻站点可随时间变化。

~~~bash
ZY_FEED_LIVE=1 node --test --test-concurrency=2 runtime/browser/*.test.mjs runtime/tests/{chat-*,muse-*,zy-life*,zy-ideas,bridge-package,owner-policy}.test.mjs
~~~

仍缺真实 Flutter 内嵌画面截图、首字对照、全局权限全矩阵、主人十条逐项行为、真实公网无网址自主选择和完整宠物收件箱。Linux 验证机未找到 Android SDK 模拟器或 iOS 运行环境。此候选不作为发布验收。
