# 本地交互成果

普通 Work 可选交付工作区根目录单文件，文件名用 1–80 个字母、数字、短横线或下划线，加 `.zysurface`。完整最小格式和两类数据结构见 [Work 格式说明](../../bridge/dsh-go-bridge/lib/companion/surface-format.js)。本地 `zy/1` 封包只接受三个 v0.9 消息，依次创建 main、声明一个根组件、设置根数据。仅接受 `urn:zhiyao:local:1`。固定来源绑定 /source。组件没有子节点，不能构造循环或悬空树，没有事件、外部资源、脚本和模型出口。文件最多 128 KiB，1–50 项，比较至少两项、最多 12 维。价格使用整数分，最大 10 亿分，数量为 0–99999，求和无浮点舍入。

原 Chat 的文件链接取自当前会话原生提交和最终写入的完整证据，通过实际回复事件序号定位。客户端用原 Work 会话调用既有文件接口并验 SHA。普通 Work 文件页仍支持原件操作。缓存目录按宿主和会话分区，摘要键再包含任务、路径与 SHA。个人草稿只含数量或选择，重置回原始数据。工作会话文件区离线可打开该会话已缓存版本。没有离线同步，系统清理缓存后须重新联网。明确拒绝访问会清理对应路径快照。完全离线时无法感知远端刚发生的撤权。

## 依赖

Flutter 3.47.7。锁文件新增 12 包，未升级既有依赖。a2ui_flutter 0.8.0 的 pub 包 SHA256 为 d8dae6dbcd40d8dc5e8a051017e96a09d80b8abe40c8fffb6167044fca507997。a2ui_core 0.12.0、a2ui_flutter、decimal、rational、preact_signals 使用 Apache-2.0，email_validator 使用 MIT，json_schema_builder 与 video_player 及其 Android、AVFoundation、platform_interface、web 包采用 Flutter BSD 条款。已检查各包根 LICENSE，沿用 Flutter 许可收集。12 包解压目录共 22,570,794 字节，含测试和示例。未测 IPA 增量。视频包为上游依赖，本目录不注册视频组件。

## 本地复跑

仓库根目录使用已安装的 Flutter、Node 24、测试字体和打过项目补丁的 DSH_PREFIX。只在已确认订阅内且有授权时运行第一段。GO_SECRET_READER 为本机私有凭据读取程序，禁止将凭据写入日志、命令行或仓库。只向 Go 路由提交虚构任务。只在测试宿主启用预算夹具，三份 Work 各一次委派及复核，回环代理上限 45 次请求。可用 ZY_CASE=1、2 或 3 限定单个样例。

~~~bash
export ZY_GO_INCLUDED=1 MUSE_PUBLIC_TEST=1 MUSE_CONTROL_TEST=1 ZY_PUBLIC_VIEW=1 ZY_SURFACES=1
"$GO_SECRET_READER" | timeout 350 node runtime/tests/muse-tasks/e2e.mjs
~~~

使用输出的 isolated 目录设置 ZY_SURFACE_EXPORT。只用本机刚生成的可信测试目录。复跑程序重启该临时宿主，无推理凭据。Flutter 读取任务列表、回复序号与原始文件，核对导出字节，再关闭客户端。用导出的真实回复及生产链接组件在测试容器中点开缓存，验证筛选、修改、重开和重置。在目录中输出截图。不要发布整个隔离目录。

~~~bash
node runtime/tests/muse-tasks/replay-surfaces.mjs
node --test runtime/tests/{chat-work-evidence,muse-tasks-bridge}.test.mjs
(cd app && flutter pub get --enforce-lockfile && flutter test --no-pub -j 2 test/{surface_preview,surface_snapshot,interactive_deliverable}_test.dart test/chat/{artifacts,artifact_preview_geometry,artifact_card,issue35_preview_contract,office_cache_publish}_test.dart test/companion/{muse_tasks_scope,muse_receipt_projection,muse_control_widget}_test.dart)
(cd app && flutter test --no-pub test/surface_benchmark_test.dart -r expanded)
~~~

|虚构请求与实测值|任务 ID / 原件 SHA256|Flutter 截图|
|---|---|---|
|两份报价按月费、容量、支持方式比较，取消第一方案|muse-K6S-HIAAjZX7Iv72Pg8_AG / c0012eba5bc2b43ce54272e3e744ddd3e26cd991a56d87ea55d86eb8c78fd98c|[回复](../../../docs/assets/surfaces/1-chat.png) · [打开](../../../docs/assets/surfaces/1-open.png) · [筛选](../../../docs/assets/surfaces/1-changed.png)|
|台灯与灯泡，数量 2 改 3，300.70 → 421.20|muse-iJUL-mNqvGRiZzlK0yKxRe / 8797f3a82db2ded65c82c839fc0dfd69ed98dce50ff9610042214bbb56ba231c|[回复](../../../docs/assets/surfaces/2-chat.png) · [打开](../../../docs/assets/surfaces/2-open.png) · [修改](../../../docs/assets/surfaces/2-changed.png)|
|新数据运费和保温袋，7 箱改 3 箱，127.05 → 101.65|muse-dEUu7D9kqdy-6HLLVtw65c / 7e7802f7ba7ca7c60c7066088e432a87fe7b201e5968e913676b42f8d6f08852|[回复](../../../docs/assets/surfaces/3-chat.png) · [打开](../../../docs/assets/surfaces/3-open.png) · [修改](../../../docs/assets/surfaces/3-changed.png)|

Linux Mint i5-4590T，Flutter test debug，50 行，首次独立计时，随后 20 次按最近秩取 p50 / p95。计时到测试帧完成。组件冷开 1664 ms，重复新建 363 / 627 ms，改值 14.2 / 42.6 ms。原先整表刷新改值 p95 约 180 ms。2551 字节样本含索引平均 2650.5 字节，落盘 3.05 / 7.39 ms，回读 1.36 / 3.72 ms，不含网络。没有测整机启动、iOS 光栅或 4G。首次措辞含“在手机上”触发既有跨设备确认，改为明确交给当前宿主工作区。初始单次预算夹具阻止第二条，已仅调整隔离夹具。实模可能在回报里额外复述文件名或过程，未强行裁剪模型原话。

关闭「设置 → 外观 → 原生交互成果预览」保留原件与草稿。需要回滚时从本分支交付提交新建临时分支，执行 git revert --no-edit HEAD，再用 git diff --exit-code 55cac616c379c04b71fe6d34d2b5db141449fe21 HEAD 确认树相同。不要在稳定分支操作。
