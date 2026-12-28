# B23 后续候选验收记录

基线 `5c6f5ed44c78455e94502fa04d3d1bcf03157885`。只在独立分支验证，正式入口未切换。回滚可直接沿用 B23，未引入新数据库或设置迁移。浏览器资源与客户端哈希必须一起更新，部署前在 runtime/browser 执行 node build.mjs。

## 当前权限路径与缺口

|能力|已有设置及执行判定|边界和本轮范围|
|---|---|---|
|原生命令和文件|app/lib/ui/features/permission_page.dart、permission/defaultPreset、muse-tasks.js 中的任务预设|保留工作区、当前会话和新会话默认权限。未新增全局覆盖|
|搜索与正文|engine_settings/web_search_page.dart、engine_settings_state.dart、control-catalog.js、control-web.js|保留供应商、读取额度和地址校验。未把网页内容用作授权|
|浏览器|runtime/browser/plugin.mjs、broker.mjs、network.mjs、viewer.mjs|仍依赖宿主站点名单与同源策略。支持一次性票据、接管与交还。明确要求观看且成功时最多留 45 秒只读窗口，新任务可替换。尚无全局四档模式、在线改站点与策略版本撤销|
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

尚缺真实 Flutter 客户端画面截图、真实订阅模型 Chat 与 Work 首字对照、权限完整矩阵、无网址自主浏览和主人十条规则的逐项闭环。不能据此验收整个 #133。
