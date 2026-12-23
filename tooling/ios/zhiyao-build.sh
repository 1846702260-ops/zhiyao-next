#!/usr/bin/env bash
# 知遥（ZY）iOS 手动构建 —— 一条命令把"知遥"未签名 IPA 打出来。
#
# 复用原版 tooling/ios 的既有路径（prepare-engine.sh / check-archive.sh），
# 不引入新的构建系统、不启用任何 GitHub Actions、不外呼付费服务。
#
#   tooling/ios/zhiyao-build.sh            # 完整：准备引擎 -> 品牌门禁 -> archive -> IPA + SHA256
#   tooling/ios/zhiyao-build.sh --gate-only # 只跑静态品牌门禁（任意平台，不需 Xcode）
#
# 前置（macOS + Xcode）：见 tooling/ios/ZHIYAO-BUILD.md。
# 产物：build/zhiyao/Dsh-ZhiYao-EC<二创版本>-B<内部构建号>-unsigned.ipa + 同名 .sha256 + archive-info.txt
#       展示版本只进文件名与关于页，不进 iOS 数字字段（CFBundleShortVersionString 仍上游正式版本）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
OUTDIR="$ROOT/build/zhiyao"
mkdir -p "$OUTDIR"

# 展示版本：「上游正式版本-EC二创版本」。可用环境变量覆盖，不自动归零。
DISPLAY_VERSION="${ZY_DISPLAY_VERSION:-2.1.0-EC0.12}"
VERSION_LINE="$(sed -nE 's/^version: //p' "$ROOT/app/pubspec.yaml" | head -1)"
BUILD_NUMBER="${VERSION_LINE##*+}"
EC_VERSION="${DISPLAY_VERSION#*-}"
[[ "$EC_VERSION" == EC* && "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || {
  echo "::error::无法从版本元数据派生发行名（展示版本 $DISPLAY_VERSION，pubspec $VERSION_LINE）" >&2
  exit 1
}
IPA_NAME="Dsh-ZhiYao-${EC_VERSION}-B${BUILD_NUMBER}-unsigned.ipa"

# 1. 静态品牌门禁（任何时候都能跑，先兜住标识一致性）
echo "== 品牌一致性门禁 =="
python3 "$ROOT/tooling/ios/check-brand.py" --json "$OUTDIR/brand-gate.json"
if [[ "${1:-}" == "--gate-only" ]]; then
  echo "gate-only：到此为止"; exit 0
fi

# 2. 前置检查（只在要真正出包时）
#    完整引擎不是"下个包"就够：Native addon 由 Xcode 编，phone runner 要 Rust，
#    iSH guest 要 llvm/lld + meson/ninja。缺一样就编不出完整包，提前说清楚。
miss=0
for c in xcodebuild flutter ditto otool lipo unzip; do
  command -v "$c" >/dev/null 2>&1 || { printf '::error:: 缺少 %s（需要 macOS + Xcode + Flutter）\n' "$c" >&2; miss=1; }
done
[[ -x /usr/libexec/PlistBuddy ]] || { echo "::error:: 缺少 /usr/libexec/PlistBuddy" >&2; miss=1; }
[[ "$(uname -s)" == "Darwin" ]] || { echo "::error:: 本脚本只能在 macOS 上出包（本机 $(uname -s)）" >&2; miss=1; }
command -v cargo >/dev/null 2>&1 || { echo "::error:: 缺少 cargo（phone self runner 要 Rust；装 rustup 后会按 rust-toolchain.toml 锁定）" >&2; miss=1; }
# iSH guest 的工具链：Xcode 不带 ld.lld，也不带 meson/ninja
if command -v brew >/dev/null 2>&1; then
  for p in llvm lld; do
    d="$(brew --prefix "$p" 2>/dev/null)" && [ -d "$d/bin" ] && export PATH="$d/bin:$PATH"
  done
fi
for c in ld.lld meson ninja; do
  command -v "$c" >/dev/null 2>&1 || { printf '::error:: 缺少 %s（iSH guest 需要：brew install llvm lld meson ninja）\n' "$c" >&2; miss=1; }
done
[[ "$miss" -eq 0 ]] || exit 2

# 3. 准备引擎（NodeMobile + runtime.zip + native addon 源码），固定版本与 SHA256
echo "== 准备引擎（prepare-engine.sh）=="
bash "$ROOT/tooling/ios/prepare-engine.sh"

# 3b. 编译 iSH guest。注意"可选 guest"是运行时可选（LocalPaths.noGuest），不是构建时可省：
#     check-archive.sh 硬性要求 DshGuest/DshGuestBridge 在包内，不编就直接失败。
echo "== 编译 iSH guest（build-guest-addon.sh iphoneos）=="
GUEST_OUT="$ROOT/app/ios/Engine/build/iphoneos/guest"
bash "$ROOT/tooling/ios/build-guest-addon.sh" iphoneos "$GUEST_OUT"
for name in DshGuest DshGuestBridge; do
  [[ -f "$GUEST_OUT/$name.framework/$name" ]] \
    || { echo "::error:: 缺 $name.framework/$name（guest 未编好，archive 会拒）" >&2; exit 1; }
done

# 4. Flutter 依赖
( cd "$ROOT/app" && python3 tool/l10n_merge.py --no-gen )
echo "== flutter pub get =="
( cd "$ROOT/app" && flutter pub get )

# 4b. 本地化生成物。ARB 是文案真源，lib/l10n/gen/ 是生成物；只改 ARB 不重生成，
#     打出来的包里还是旧文案。所以这一步真跑生成，然后看仓库是否被改动。
#
#     两种漂移必须分开报，否则 macOS 上白烧一轮才知道哪里错：
#       - 实质漂移：getter 实现/字符串值变了 -> 打出来的文案就是错的，必须修
#       - 仅注释漂移：只有 /// 里的 "in zh, this message translates to" 陈旧
#         （ARB 中文值改了但没重生成抽象类的 doc 注释）。运行时文案取自
#         app_localizations_zh.dart，不受影响，但仍要求提交，免得下次更难分辨。
echo "== flutter gen-l10n =="
( cd "$ROOT/app" && flutter gen-l10n )

GEN_PATHS="app/lib/l10n/gen"
if [[ -f "$ROOT/tooling/ios/ec09-l10n.sha256" ]]; then
  ( cd "$ROOT" && shasum -a 256 -c tooling/ios/ec09-l10n.sha256 )
elif [ -n "$(git -C "$ROOT" status --porcelain -- "$GEN_PATHS")" ]; then
  git -C "$ROOT" status --porcelain -- "$GEN_PATHS" >&2
  substantive=0
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    n=$(git -C "$ROOT" diff -U0 -- "$f" \
        | grep -E '^[+-]' \
        | grep -vE '^(\+\+\+|---)' \
        | grep -vE '^[+-][[:space:]]*///' \
        | wc -l | tr -d ' ')
    substantive=$((substantive + n))
  done < <(git -C "$ROOT" diff --name-only -- "$GEN_PATHS")

  if [ "$substantive" -ne 0 ]; then
    echo "::error title=l10n-drift::app/lib/l10n/gen 与 ARB 实质不同步（${substantive} 行非注释差异）。打出来的文案会是旧的，必须修。" >&2
  else
    echo "::error title=l10n-comment-drift::app/lib/l10n/gen 仅注释漂移（运行时文案正确，但生成物已陈旧）。一条命令可修：git -C . commit -am 'gen-l10n'" >&2
  fi
  echo "  修复：cd app && flutter gen-l10n（或 tool/l10n_merge.py），提交 app/lib/l10n/gen 后重跑。" >&2
  exit 1
fi
echo "   gen 与 ARB 一致"

# 5. archive + 打 unsigned IPA（原版 check-archive.sh 全程用 RUNNER_TEMP）
echo "== archive 并产出 IPA（check-archive.sh）=="
export RUNNER_TEMP="${RUNNER_TEMP:-$OUTDIR/runner-tmp}"
mkdir -p "$RUNNER_TEMP"
bash "$ROOT/tooling/ios/check-archive.sh"

# 6. 收产物、出 SHA256 与归档信息
SRC="$RUNNER_TEMP/ZhiYao-unsigned.ipa"
DEST="$OUTDIR/$IPA_NAME"
[[ -f "$SRC" ]] || { echo "::error:: 没找到产物 $SRC（check-archive.sh 应写出 ZhiYao-unsigned.ipa）" >&2; exit 1; }
cp -f "$SRC" "$DEST"
( cd "$OUTDIR" && shasum -a 256 "$(basename "$DEST")" > "$IPA_NAME.sha256" )

# 6b. 交付物本体校验：从 IPA 里把标识读回来。check-archive.sh 查的是 archive 内部，
#     这里查的是真正要交出去的那个文件——签名工具和 SideStore 都只认它。
echo "== IPA 产物校验 =="
CHK="$RUNNER_TEMP/ipa-check"
rm -rf "$CHK"; mkdir -p "$CHK"
unzip -q "$DEST" -d "$CHK"
IPA_APP="$CHK/Payload/Runner.app"
[[ -d "$IPA_APP" ]] || { echo "::error:: IPA 里没有 Payload/Runner.app" >&2; exit 1; }
ipid() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Info.plist" 2>/dev/null; }
[[ "$(ipid "$IPA_APP" CFBundleIdentifier)" == "io.github.1846702260-ops.zhiyao" ]] \
  || { echo "::error:: IPA 内 bundle id 是 '$(ipid "$IPA_APP" CFBundleIdentifier)'，不是知遥命名空间" >&2; exit 1; }
[[ "$(ipid "$IPA_APP" CFBundleDisplayName)" == "Dsh ZhiYao" ]] \
  || { echo "::error:: IPA 内默认显示名是 '$(ipid "$IPA_APP" CFBundleDisplayName)'，不是 Dsh ZhiYao" >&2; exit 1; }
[[ -f "$IPA_APP/zh-Hans.lproj/InfoPlist.strings" ]] \
  || { echo "::error:: IPA 缺 zh-Hans.lproj/InfoPlist.strings，中文名会回落 Dsh ZhiYao" >&2; exit 1; }
for appex in "$IPA_APP"/PlugIns/*.appex; do
  [[ -d "$appex" ]] || continue
  case "$(ipid "$appex" CFBundleIdentifier)" in
    io.github.1846702260-ops.zhiyao.*) ;;
    *) echo "::error:: 扩展 $(basename "$appex") 的 bundle id 不在知遥命名空间下" >&2; exit 1 ;;
  esac
done
echo "   bundle id / 显示名 / zh-Hans / 扩展：全部符合"

# 7. 归档信息：大小只记录、不设门槛。原版完整运行时（NodeMobile + runtime.zip +
#    原生扩展 + guest）本身就大，主人提供的原版 IPA 约 137MB；壳的大小不是验收项。
{
  echo "built_at: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "host: $(uname -sm)"
  echo "ipa: $(basename "$DEST")"
  echo "bytes: $(stat -f%z "$DEST" 2>/dev/null || stat -c%s "$DEST")"
  echo "sha256: $(cut -d' ' -f1 "$OUTDIR/$IPA_NAME.sha256")"
  echo "xcode: $(xcodebuild -version 2>/dev/null | head -1)"
  echo "flutter: $(flutter --version 2>/dev/null | head -1)"
  echo "engine node-mobile: $(sed -n 's/^NODE_VERSION=//p' "$ROOT/tooling/ios/prepare-engine.sh" | head -1) (pinned, prepare-engine.sh)"
  echo "--- 体积构成（仅记录，不作门槛）---"
  du -sh "$CHK/Payload/Runner.app/Frameworks"/*.framework 2>/dev/null | head -20
  echo "--- unzip -l (top) ---"
  unzip -l "$DEST" | sed -n '1,30p'
} > "$OUTDIR/archive-info.txt"

echo "== 完成 =="
echo "IPA:    $DEST"
echo "SHA256: $(cut -d' ' -f1 "$OUTDIR/$IPA_NAME.sha256")"
echo "大小:   $(stat -f%z "$DEST" 2>/dev/null || stat -c%s "$DEST") 字节"
echo "归档:   $OUTDIR/archive-info.txt"
echo "注意：这是未签名 IPA；LiveContainer/SideStore/AltStore 或 Xcode 仍需按各自的证书重签后再装。"
