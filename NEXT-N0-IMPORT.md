# 知遥 Next｜NEXT-N0-IMPORT-01 导入与净化清单

- 执行侧：D｜日期：2026-12-10（北京）
- 依据：路线裁决 `#7559916252`、任务书 `#7559963314`、规划 `09-decisions/2026-12-10-知遥Next二创路线与启动规划.md`
- 新仓：`1846702260-ops/zhiyao-next`（Private，default `main`）

## 1. 基线坐标

| 项 | 值 |
| --- | --- |
| 来源镜像 | `1846702260-ops/dshgo-2k` |
| 冻结提交 | `afae67b0ac115786e08e03bdcc4f385b0f3431a3` |
| 源 tree | `15e788ffeea0…` |
| 取得方式 | GitHub tarball（固定 SHA），`gzip -t` 通过 |
| 文件数 | **11244 regular + 1 符号链接（`CLAUDE.md`）= 11245 blob**，与 API tree 完全吻合 |
| 目录数 | 1113 |
| 无 `.gitmodules`、无 LFS 规则、无 LFS 未取对象 | 已核 |

## 2. 工作流隔离（任务书硬要求）

源镜像 `.github/workflows/` 共 **13 个**，已**全部移出**至 `docs/upstream-workflows-frozen/`（原文完整保留），`.github/workflows/` 现为空：

```
ci.yml  goldens.yml  ios-compile.yml  ios-guest.yml  ios-ui-tour.yml
ohos-compile.yml  ohos-release-dispatch.yml  phone-delay-benchmark.yml
pr-gate.yml  release-apk.yml  runtime.yml  sync-upstream.yml
tawcroot-compat.yml
```

其中 **`sync-upstream.yml` 是每日同步机制**（源提交信息 `ci: 同步时间改为北京时间每日 05:00 [skip ci]`），按规划 §2 **严禁带入可运行目录**，仅作研究资产保留。
新仓 **Actions 已禁用**（`actions/permissions` → `enabled=false`，API 已回读确认）。

## 3. 隐私净化入口清单（N1 可直接实施）

### 3.1 强制遥测（高优先级）

| 入口 | 文件 | 现状 | 建议处理 |
| --- | --- | --- | --- |
| usage v1 上报 | `app/lib/usage/usage_net.dart:21` | `https://go.chimneys.ai/api/usage/v1` | 默认端点置空/改主人自托管；未配置时**显式不可用**，不假成功 |
| usage v4 上报 | `app/lib/usage/usage_net.dart:26-30` | 由 v1 路径派生出 `/v4` | 同上，一并关断 |
| **强制上报开关** | `app/lib/usage/usage_net.dart:45` | **`active = kReleaseMode`——发布版无条件启用**（用户关闭统计仍上报） | **必须改为显式授权开关**；这是规划 §3 点名项 |

### 3.2 在线状态/社区

| 入口 | 文件 | 建议 |
| --- | --- | --- |
| ocean pulse 心跳 | `app/lib/companion/social/social_client.dart:113`（`/api/ocean/v1/pulse`） | 默认不连；保留机制，需显式授权或自托管 |
| social/邀请码 | `app/lib/companion/social/social_invite_code.dart`（`go.chimneys.ai`） | 默认不连上游 |
| 论坛/emoji CDN | `global.discourse-cdn.com`、`emoji.discourse-cdn.com`、`meta.discourse.org` | 审计后决定是否禁用或换本地资源 |

### 3.3 更新/分发/插件源

| 入口 | 域名 | 建议 |
| --- | --- | --- |
| 更新源 | `go.dshtui.com`、`dsh.r2049.cn` | 改为主人可控来源；未自建时**显式不可用** |
| 插件/矩阵 | `app/assets/skills/dsh-go-plugin/*schema*.json` | 同上，禁自动控制 |
| 依赖镜像 | `registry.npmmirror.com`(1305)、`registry.npmjs.org`(473)、`raw.githubusercontent.com`(116) | 属构建依赖，非运行时遥测；按许可证与可复现性保留 |

### 3.4 必要业务请求（不属遥测，按授权控制）

`api.deepseek.com`（模型，用户主动配置）、`www.live2d.com`/`cubism.live2d.com`（Live2D 素材，需核许可）。

### 3.5 网络出口覆盖面（任务书要求，非单一 Dart 出口）

已识别需分别审计的通道：Dart HTTP（`usage_net`/`social_client`）、原生（iOS/Android/OHOS 工程）、Node/guest（`runtime/`、`services/`）、WebView、插件与扩展。

## 4. 已知限制

- 本次为**源码级审计**，未实际抓包、未做完整依赖/二进制审计。
- 未执行任何上游脚本、未启动 CI、未做云构建。
- 品牌素材（原版角色/Live2D）**不默认获得二创分发许可**，按规划 §3 后续改用知遥原创形象。
- 未复制任何凭据、私钥、CI secrets 或个人数据。

## 5. 下一步（N1 建议顺序）

1. 先断 `usage_net.dart:45` 的 `kReleaseMode` 强制开关（唯一"关不掉"的项）
2. 端点默认置空 + 显式不可用
3. ocean pulse / social 默认不连
4. 更新源、插件源改可控
5. 各出口通道（原生/Node/WebView）分别验证实际流量
