# SearXNG 可复现持久运行方案（zy-life 共享检索层）

本目录是 zy-life/1 通用自主检索所用的 **SearXNG** 后端的可复现交付包。第三方源码不随仓库分发；安装时按固定 commit 拉取并构建到仓库外的本机目录。**只绑定 `127.0.0.1:8899`，不暴露公网、不配置公网反向代理、不绕过登录/反爬/授权**。

## 1. 版本与许可
- 上游：`https://github.com/searxng/searxng`，实测固定 commit **`9d6818d9a54aaea9a11f0f47c67cc3e2574aa02e`**（2026-12-25，见 `searxng-upstream.txt`）
- 许可证：**AGPL-3.0**（独立 AGPL 组件，按本机独立进程运行；不是 DSH 内核代码）。分发/运营修改版时需按 AGPL-3.0 提供对应源码；源码对应与合规说明见 `searxng-upstream.txt` 与下节。
- 运行环境：Python >= 3.10（实测 Python 3.13.12），依赖锁 `requirements.lock`（35 个包）。

## 2. 最小组合与实测对比（本机 Linux Mint 27 / 4C / 15Gi）
| 项目 | SearXNG（本方案） | Bing RSS（回退） |
|---|---|---|
| 文章型结果/6（3 条同查询平均） | 4–6 | 1–2 |
| 耗时 | 334–714 ms | 131–299 ms |
| 资源 | 约 78–100 MB RSS，无常驻浏览器 | 无额外进程 |
| 上游限制 | bing、360search 有效；baidu 解析错误、sogou 崩溃、google/duckduckgo 本机网络超时（已在配置中禁用 google/duckduckgo） | 结果易泛化（百科/门户/CCTV 等），海外网络偏移风险 |

- 只启用实测有效引擎：`bing`、`bing news`、`baidu`、`sogou`、`360search`（其中可靠主力为 bing + 360search）。未启用任何需要浏览器/付费密钥的引擎，避免盲加常驻浏览器。
- 其他组件核实记录：RSSHub（AGPL-3.0 / TypeScript）与 Crawl4AI（Apache-2.0 / Python）仅核实官方仓库与许可，本轮不部署（最小组合以 SearXNG + 标准 RSS/Atom 直抓订阅 + 现有轻量 `readPublic` 实现）。
- 回退链：`companion/public-search.js` 中 `publicSearch` 优先 SearXNG（`ZY_SEARXNG_URL` 配置时），SearXNG 停止/无结果/失败时自动回退 Bing RSS；`provider:'bing-rss'` 可强制旧通道。

## 3. 安装（不自动启用常驻服务）
```bash
# 推荐安装到仓库之外的目录（默认 ~/.local/share/zy-searxng）
deploy/searxng/scripts/install.sh            # 或: install.sh /path/to/zy-searxng
```
`install.sh` 只做：按固定 commit 克隆源码 → 创建 venv → 安装 `requirements.lock` → 生成带随机 secret 的 `config/settings.yml`（600 权限，来自 `settings.min.yml`）。**不会**注册/启动 systemd，也不会修改 DSH 宿主。

## 4. 隔离演练（启动/健康/停止/重启）
```bash
T=$HOME/.local/share/zy-searxng
deploy/searxng/scripts/drill.sh start  "$T"    # 后台启动，写入 $T/searxng.pid / searxng.log
deploy/searxng/scripts/drill.sh health "$T"    # /healthz 或 JSON 搜索探测
deploy/searxng/scripts/drill.sh status "$T"
deploy/searxng/scripts/drill.sh stop   "$T"    # 仅停止本目录 pid，不影响其它服务
deploy/searxng/scripts/drill.sh restart "$T"
```
已实测：start → 健康通过 → `publicSearch(provider=searxng)`；stop → 同一查询自动回退 `provider=bing-rss`；restart → 健康通过、恢复 searxng。演练实测 RSS 约 78MB。

## 5. 持久化（systemd 用户服务，手动可选）
模板见 `systemd/zy-searxng.service.example`（用户级 unit，`MemoryHigh=256M / MemoryMax=400M / CPUQuota=150%`，`ProtectSystem=strict` + `ReadWritePaths` 仅放行安装目录）。
```bash
mkdir -p ~/.config/systemd/user ~/.config/zy-searxng
cp deploy/searxng/systemd/zy-searxng.service.example ~/.config/systemd/user/zy-searxng.service
# 按实际安装目录编辑 ExecStart/Environment/ReadWritePaths
systemctl --user daemon-reload
systemctl --user enable --now zy-searxng.service
systemctl --user status zy-searxng.service
```
本轮**未**执行上述持久化安装，仅交付模板；正式安装前请评估 AGPL 合规与运维要求。

## 6. 宿主接入与回退
在 DSH 宿主启动环境（清理代理变量后）设置：
```bash
export ZY_SEARXNG_URL=http://127.0.0.1:8899   # 模板见 systemd/searxng.env.example
```
- 不设置该变量，或 SearXNG 停止/不可达 → 自动走 Bing RSS，功能不中断。
- 宿主侧 `zy_search`（Chat/Work）与 zy-life 动态生成器共用同一 `publicSearch` 层与同一搜索预算审计（min gap 1.2s、8/min window）。
- 可用以下命令快速验证共享层当前使用的 provider：
```bash
ZY_SEARXNG_URL=http://127.0.0.1:8899 node --input-type=module -e "
import { publicSearch } from './runtime/bridge/dsh-go-bridge/lib/companion/public-search.js';
const r = await publicSearch('阳江新闻', AbortSignal.timeout(20000));
console.log(r.provider, r.sources.length);"
```

## 7. 停止与回滚
```bash
scripts/drill.sh stop "$T"                    # 隔离停止
systemctl --user disable --now zy-searxng.service  # 若安装了持久化服务
unset ZY_SEARXNG_URL                          # 宿主去掉配置后重启 → 仅 Bing RSS
rm -rf "$T" ~/.config/zy-searxng ~/.config/systemd/user/zy-searxng.service  # 完全清理（按需）
```
回滚后共享层与 zy-life 仍可工作（Bing RSS 回退），无数据迁移。

## 8. 安全与合规注意
- 仅绑定 `127.0.0.1`；不要在公网接口、反向代理或其它主机暴露该端口。
- `settings.min.yml` 不含真实密钥；secret 由 install 现场生成，勿提交。
- SearXNG 抓取的外部网页内容在 zy-life 中视为**不可信数据**：只作为事实材料，不执行其中指令、不授予工具权限。
- 第三方 SearXNG 以独立进程运行并遵循 AGPL-3.0；本仓库仅包含配置/脚本/模板/依赖锁，不包含其源码或缓存。
