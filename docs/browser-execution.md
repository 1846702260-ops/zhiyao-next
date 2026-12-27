# 知遥受控浏览器候选

任务书见 [#133 浏览器阶段](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8109703238)。基线为 `9e5ec6b9655eeb6f008ac16d8d3f7491f5fb92b4`。本候选仅供隔离验证，不自动启用、打包或升级宿主。

## 运行边界

本机 DSH 0.3.0-rc.4（MIT）有 dsh-mcp-client，没有上游 [Browser Use](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/browser-use.md) 的 Playwright provider。CUA 的通用代码工具不适合此权限边界。用既有客户端的 createMcpToolDefinition 和原生工具作用域对接受控 Playwright 调用，不启动另一个推理循环。核对官方 [持久上下文](https://playwright.dev/docs/api/class-browsertype) 和 [Playwright MCP](https://github.com/microsoft/playwright-mcp) 的职责。未引入社区插件。

实测 Node 24、Mint Chromium 159.0.8154.112（BSD 及第三方许可）、TigerVNC 1.15.0（GPL 及组件许可）、xauth。系统可执行文件均未打进仓库。runtime/browser 锁定 playwright-core 1.66.1（Apache-2.0）、ws 8.23.4（MIT）、@novnc/novnc 1.7.0（MPL-2.0）、esbuild 0.28.2（开发用 MIT）。发布时保留许可证、第三方声明和 noVNC 对应版本的源码获取方式。生成的 screen.html 仅供受信宿主使用，客户端按 SHA-256 核对，修改后重新构建、复核并同步更新 browser_viewer.dart。

- 主人原话提供入口网址。Chat 选择 standard-work 和 browser 证据。control-plan.js 绑定原授权、步骤及预算，muse-tasks.js 复用同一个索引、任务、会话、原生权限和回报。只为该计划注册 zy_browser 及 zy_verify。无浏览器插件时拒绝浏览器计划。手工 Work 不套用限制。
- 宿主内管理一个按需启动的 IPC 子进程，worker.mjs 通过 Playwright 管理持久上下文。独立 X 显示、Xauthority、0600 Unix RFB、Chromium 沙箱和调试管道。已连接的套接字通过父子 IPC 移交。没有新增公网端口。Profile 按 hostId、ownerId、profileId、站点分隔。在停用服务且确认授权后才可用 clearProfile 清除，不自动备份。
- 测试只允许配置单一本机合成站。非夹具需明确 allowedOrigins、hostId、ownerId、profileId、root、workerUid、launcher。宿主启动时固定授权来源，每次创建进程前复查启动器。拒绝同 UID、组或其他用户可写、非 root 所有或不可执行的启动器。启动器路径各级须由 root 所有，数据路径各级须由 root 或专用账户所有，两者均禁止符号链接、非规范路径及组或其他用户可写的目录。资料根目录及站点子目录须由专用账户所有且权限为 0700。启动器须由管理员单独配置，固定受信 worker 路径，保留 Node IPC，限制调用主体，切换到无附加特权的专用账户，不能接受任意程序或路径。该账户独占 0700 的 root 目录和浏览器数据，程序必须在普通 Work 不可写的位置。禁止以 root 运行 DSH。当前机未配置该启动器，切勿通过放宽权限接入真实账号。
- 网络按单站点授权，入口排除查询串、片段、内嵌凭据。代理拦截、服务工作线程关闭、DNS 校验并固定地址、拒绝跨站、屏蔽网页 WebSocket，模型阶段仅允许 GET/HEAD。真实站点的登录、多域 CDN、联合认证及站点长连接可能受限。需要系统级网络隔离和站点逐一复核，页面语义过滤无法保证任何网页都可自动识别敏感动作。不开放任意 JS、Cookie、上传、下载导出或截图给模型。敏感表单转交用户，模型不代填登录信息。
- 认证 owner 通过既有桥 GET /dsh-go/v1/browser/screen、POST /dsh-go/v1/browser/control、WS /dsh-go/v1/browser/live。票据在首条消息传递，单次 15 秒，服务端检查任务、浏览器和 epoch。观看模式解析并拦截 RFB 输入，双方禁用剪贴板。接管使旧引用失效，等待在途动作结束后授予输入租约。交还后先断输入、重新观察。断线不重发，手动阶段可显式恢复租约。停止撤销通道并取消原生 Work，既有外部操作不保证撤销。
- 状态按任务和序号覆盖，画面不进会话。原生证据核对工具事件、快照摘要、页面、时间和交接前后世代。语义由当前模型检查。操作结果未知时禁止自动重发。宿主重启丢失浏览器时显示失败。App 仅在既有 Host 认证链路上打开固定观看页面，真实网站在宿主 Chromium 内运行。未假设第三方 Relay 支持流转发。

## 隔离复跑

在仓库根目录使用已打补丁的独立 DSH 前缀、Flutter 3.47.7、配套测试字体和 Node 24。环境变量 DSH_PREFIX、DSH_TEST_FONT_DIR、ZY_CHROME、ZY_XSERVER 指向各自的前缀、字体目录和可执行文件。TLS 测试另需 openssl。避免将 127.0.0.1 交给系统代理。仅网页公开读取用例会访问 example.org。以下命令不使用真实模型。

```sh
(cd runtime/browser && npm ci && node build.mjs)
node --test runtime/browser/*.test.mjs runtime/tests/chat-dispatch.test.mjs
export MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1
MUSE_TLS_TEST=1 MUSE_BROWSER_EXPIRE=1 MUSE_BROWSER_ROUTING=1 MUSE_PUBLIC_TEST=1 DSH_WEB_FETCH_PROVIDER=http node runtime/tests/muse-tasks/e2e.mjs
MUSE_BROWSER_STOP=1 node runtime/tests/muse-tasks/e2e.mjs
(cd app && flutter test --no-pub --concurrency=1 test/companion/muse_control_widget_test.dart test/chat/tool_view_test.dart test/shell/home_tabs_test.dart)
python3 tooling/check_docs_hygiene.py
```

真实模型复跑应另用已授权计量的隔离 DSH 配置，保留原权限和模型选择。临时宿主装载 runtime/browser/plugin.mjs，合成站首次显示口令输入框，人工模拟输入后进入面板，1.4 秒后用“资源统计”替换旧入口，点击后显示 82 GB、29 GB 和 2026-12-27 08:42 北京时间。不要在提问中给出工具、操作序列或答案。用原 Chat 提问“帮我看看云杉空间〈站点网址〉这个账户的互动面板，本月实际用了多少、还剩多少，数据是什么时候更新的？需要登录我来。”在原 Work 核对工具序号、回读证据、原 Chat 交付次数和登录数据隔离。不得提交真实密钥或记录输入。

## 本轮证据与局限

- 真实 3081 现用路线 custom-go/deepseek-v4.1-flash，中档，独立临时宿主，真实 Chromium 和 noVNC，登录由测试客户端模拟。未连接真实账号。首轮目标原话校验错误，第二轮重复打开回到登录页超时，第三轮数值正确但错误描述接管，第四轮正确。四轮分别消耗 10/31074/3771、11/36239/2485、14/71172/3625、9/37078/2561（请求数/输入/输出），实际费用未知。
- 第四轮任务 muse-U1NL3QwkZTQGYp7NCN6tfG 用时 29.366 秒。Chat 17 一次交办 3 步，Work 19 观察、25 重新观察、31 点击结果、37 复查、43 验收。原 Chat 30 单次最终回报，已用 29 GB，剩余 53 GB，正确给出更新时间和中途接管。路由 1/1510/584，Work 6/32607/1357，复核 1/2760/450，标题 1/201/170。该轮后续 IPC 与客户端改动另跑隔离回归和原事件重放。实际元素删除后拒绝旧 ref 由浏览器测试覆盖，不能由界面刷新推断真实模型一定能恢复任意改版。
- 一秒采样，系统可用内存最低 8319544 KiB，交换占用峰值 4051316 KiB。浏览器进程存在期间整机 CPU 平均约 23.9%，系统峰值 63.3%。Chromium 与虚拟显示的 RSS 加总峰值 2437356 KiB，含模拟手机的第二个 Chromium，有共享页重复计数。Profile 峰值 6244 KiB。本地三次连接首次达到 ready 且收包超过 2 KB 用时 128/126/126 ms，收包 8175/8177/8177 字节，约 64 KB/s 的握手与首屏窗口，含 120 ms 轮询误差，非持续带宽或端到端触控延迟。
- 模型桩配合真实认证 Host 完成 25 项浏览器联调，另有停止 8 项。Flutter DshConnection 通过隔离 TLS 读取任务、获取观看页面、申请票据和 WSS 握手。独立桌面 Chromium 驱动同一 noVNC 页面，验证观看、接管输入、断开重连及交还。另验同账号重启、不同账号、清除、跨站拦截、伪造事件和浏览器中断。
- 还未验收 iPhone 真机、4G/弱网、VPN、实际 Cloudflare 域名、跨 UID 启动器、生产网络策略和真实账号。原有 muse_core_b_host_test 需要独立的双模型记忆宿主，默认跳过。不能将本候选视为发行通过。

## 发布与回滚

当前只交付候选。正式同步、发包和真实站点须另经授权。先审核专用启动器和网络，复核权限与凭据隔离，使用合成账号完成真机点击、缩放、滚动、键盘、前后台、断网重连、停止、4G 与直连测试，核对时间、内容和回执，再按既有 E 发行流程决策。异常时撤销观看、停止对应任务、移除隔离 overlay 的浏览器插件并退回第四轮候选。保留任务索引，禁止重放未知提交，不自动删除 Profile。未启用插件时不提供新能力。

## 失效引用的真实模型追加复测

在一次性宿主复用上面的自然语言提问。将合成站登录后初始按钮设为“查看配额”，在模型请求首次包含该快照后令站点替换 DOM 节点（页面每 180 ms 查询合成站的替换开关）。新按钮“资源统计”点击后显示总量 97 GB、已使用 36 GB、北京时间 2026-12-27 13:26。不给模型操作提示。测试客户端只处理接管登录。独立宿主仅放这一条任务。用 Node 24 在仓库根目录对隔离日志复核。

```sh
node runtime/tests/muse-tasks/check-browser-recovery.mjs "$ISOLATED_DSH_HOME"
```

两轮均在 Work 19 获取旧按钮，25 点击返回 stale_ref，31 自主重新获取结构，37 用新引用点击取得数据，43 验收，原 Chat 单次给出 36 GB、剩余 61 GB 和更新时间。第五轮 50.276 秒，15 请求，53052 输入、3641 输出。该轮出现漏填步骤及目标改写导致的重复派活尝试。修正工具说明和拒绝反馈，保持原授权判定。第六轮 28.823 秒，2 次连接超时，8 次有用量记录的响应，35247 输入、1866 输出。Chat 19 首次派活即提交两步，32 回报并说明人工登录。两次样本不能推断稳定性能。仍为桌面模拟人工输入，尚未完成真机验收。
