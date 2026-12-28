# 同主机后台恢复复验

对应 [#133 任务](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8129568994)。开发验证与主人现场后验分开。独立分支 `codex/reconnect-lifecycle` 基于 `5ee4d208f9c28bdbe0befca182d21c489801f3c4`，其祖先 B22 为 `4e3bd35e3d6241828e28cb693da13a23ab9fb7dc`。两者在本次涉及的既有连接文件上无差异。

## 复现与修复

- 在原始 mux 上注入首个 open 不返回，随后调用 reconnect。最初的手动和定时二次打开用例都在 350 ms 后仍未收到新 socket，原 7 项通过。旧 _connecting 只有 Future 完成才清锁，ready 计时在打开后才开始。现在 open 有独立 25 秒默认上限，收到首个 ready 的默认上限另计 15 秒。新尝试令旧代次失效，晚到链接只关闭，不改变当前代次、拒绝状态或退避。DSH Remote 的共享 session opener 同步隔离迟到结果。WebRTC 的 6 秒凭据测试验证了两种期限必须分开。
- 聊天、抽屉和远程页的重试均到 RemoteConnectionController.retry。以前重试只跳过等待，连接中 I/O 未被替换。现在正在登录或转发时按同一 HostRef 重建 provider，旧订阅取消，晚到客户端关闭。连续点击 600 ms 内合并。reconnect_provider_test 覆盖冻结登录、三连点只多拨一次、换主机后旧登录晚到。不会自动重发业务请求。
- 代理连接失效时 SSH ping 和新通道探测可能仍成功。复用旧 DSH 时等待新 ready。已有 generation 的 SSH、云及 Computer 在 8 秒内未恢复就退出旧客户端并以原配置重连，重登本身最多等 35 秒，另有原有握手、转发和退避时限。8 秒是升级条件，并非断网时恢复保证。保留 attach-only 禁止运行命令的约束以及 managed 原有检查，不传递强制重启授权。Relay 保留健康探测，显式重试可刷新连接。
- 云连接旧逻辑 _lost 清空客户端，重登后仅当 existing 非空才发布替换。现在保留被替换对象的归属，使用原授权重新登录并发布新客户端。401 登录失败、403 拒绝和 TLS 握手失败停止自动重试，不跳过证书验证。SSH 主机密钥变化沿用拒绝策略。
- 原始基线单独运行 a short trip away keeps the stream as it is，10 秒后台时额外打开 session/follow 1 次，1938.8 KB。相同流量脚本修复后 0 次，1146.0 KB。小于 15 秒的健康返回保留同步中的有效代次与订阅。超过阈值、真实切网或断流触发复核。覆盖 4 秒、30 分钟、3 小时，模拟 Wi-Fi、移动网络、VPN、断网恢复与过期重试。没有改变 Chat 页面、会话选择、审批或消息发送逻辑。
- 指定 D ae2990b2 与 E 206a3648 未改这些连接文件。E 后续 a43004e60 在 app/lib/state/chat_state.dart 的 1034 行后加入任务回执刷新。本候选只在该共享文件 747–778 行附近加前台触发判断。整合时保留两处，复跑 session_resume_recovery 和 remote_traffic。没有合并 D/E。

## 真实协议证据

Linux Mint 本机，Node 24.22.3、Dart 3.13.5、Flutter 3.47.7、DSH 0.3.0-rc.4。测试启动临时 HOME 和 DSH_HOME 的独立原生 dsh web，随机回环端口。代理先验证不受信证书失败，仅在测试进程信任临时证书。登录使用原 Host 头和真实 Cookie，HTTPS/WSS 回环代理只注入故障。未接入正式 3081、未调用模型。

| UTC 2026-12-28 | 触发和代次 | 可观察结果 | 单次耗时 |
|---|---|---|---|
| 00:09:11.700 | 云 1，冻结旧下行，连续 kick 和 retry | 第二次 ready，两个原始 session/follow 的 cursor 均 3 → 4 | 124 ms |
| 00:09:19.894 | 云 2，手动重试时阻塞 WS 升级 | 8 秒后重登并发布新客户端 | 8185 ms |
| 00:09:20.156 | 云 3，升级返回一次 401 | 重登、重开两条订阅，冷读 ID 和游标一致 | 260 ms |
| 00:09:28.451 | SSH 2，心跳正常但转发无下行 | attempt 1 重新建转发，ready 后读回原会话及任务 | 8141 ms |

云端六次升级顺序为初连、恢复、阻塞、替换、401、重登。只有四次成功升级。两条会话只在准备阶段创建。模拟第一次写入已提交但丢回执，另一会话由独立客户端推进。恢复后 session/page 各找到一条对应新记录，代理只收到四次预期改名（含两次初始化），没有重发。核验 session/list、模型目录、权限、工作区、同一暂停任务 ID。SSH 是模拟验钥和心跳控制面，使用真实 LocalForwarder、TCP、HTTP、WS 和同一原生 Host。没有使用真实 SSH 服务器。

## 回归和复跑

两套 Dart 包全量回归在开发期间分别通过 3157 项和 832 项，各跳过 34 和 4 项。其后对最终握手相关范围分别复跑 87 和 100 项。App 主回归 191 项，另跑 15 项含未知结果刷新，部分重叠，不相加。独立原生协议测试通过，改动 Dart 文件静态分析通过。任务运行与审批事件用既有模拟 Host 和流量测试，含后台运行、断线后只恢复一次 follow、旧主机回调隔离和审批不重发。真实协议使用两条隔离原生会话与暂停的任务记录，未执行真实模型任务。

在一次性检出中准备项目 Flutter 工具链及缓存、Node 24、OpenSSL 和包含 @deepseek-ai/dsh 的本地 DSH_PREFIX。测试会自动清理临时 Host。无需提供正式令牌。以下命令使用 Bash。

```bash
export PATH="$HOME/.local/node24/bin:$(realpath ../tools/flutter-3.47.7/bin):$PATH"
export DSH_PREFIX="$HOME/.local/dsh-app"
export DSH_TEST_FONT_DIR="$(realpath ../tools/test-fonts)"
unset DSH_LIVE_URL
(cd packages/dsh_client && dart pub get --offline && dart test -j 2 -r expanded test/{mux_generation_history,watch_generation_recovery,mux_pending_order,websocket_ownership,client,watch_history_fill,companion_signal_gate}_test.dart)
(cd packages/dsh_remote && dart pub get --offline && dart test -j 2 -r expanded test/{reconnect_policy,connect_host_ownership,remote_client,webrtc_transport}_test.dart)
(cd app && flutter pub get --offline)
(cd app && flutter test --no-pub -r expanded --concurrency=2 test/remote/{network_resume_path,reconnect_provider,ssh_cancellation,ssh_auth_abort,ssh_recovery_ownership,ssh_key_callback_lifetime,ssh_probe_timeout,ssh_forward_deadline,ssh_link,cloud_host,local_connection,relay_backend,relay_host_switch_ownership,relay_cancellation,traffic/remote_traffic}_test.dart test/desktop/computer_link_test.dart test/chat/{session_resume_recovery,stop_reconnect,stop_screen_reconnect,voice_reconnect_owner}_test.dart test/state/{panels_team_control_reconnect,session_titles_reconnect,usage_control_reconnect}_test.dart test/runtime/remote_background_test.dart)
(cd app && flutter test --no-pub -r expanded --concurrency=2 test/remote/{cloud_host,reconnect_provider,network_resume_path}_test.dart test/chat/unknown_results_refresh_test.dart)
node app/test/remote/reconnect_live.mjs
```

全量包回归可在各 Dart 包目录执行 `dart test -j 2 -r expanded`。原始短后台对照在基线 app 中执行 `flutter test --no-pub test/remote/traffic/remote_traffic_test.dart --plain-name 'a short trip away'`。

## 主人后验清单（不阻塞开发交付）

| 场景 | 操作 | 通过条件 |
|---|---|---|
| 10 秒，同一 Wi-Fi | 正在输出时离开再返回 | 持续显示原会话，不重复消息或闪断 |
| 30 分钟、数小时，同网锁屏 | 回到原 Chat，再看 Work | 自动恢复，核对历史、进行中任务 ID 与完成结果 |
| 4G ↔ Wi-Fi、VPN 切换、实际 Cloudflare 域名 | 切网后返回，必要时连按重连 | 不用切 Host 或重启 App，审批、消息、任务不重复 |
| 短时飞行模式 | 观察失败提示，恢复网络后手动重连 | 状态随真实连接恢复，原工作区、权限和模型可读 |
| 多日重复 | 记录时间、入口类型与恢复耗时 | 没有持续重连，切换主机后不出现旧数据 |

以上真机与多日项目未验。若现场复现，记录脱敏时间、网络类型及操作顺序即可，不记录凭据或聊天正文。回退使用独立基线 5ee4d208，无数据迁移。
