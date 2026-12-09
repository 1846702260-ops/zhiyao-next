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
# 产物：build/zhiyao/ZhiYao-unsigned.ipa + .sha256 + archive-info.txt
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
OUTDIR="$ROOT/build/zhiyao"
mkdir -p "$OUTDIR"

# 1. 静态品牌门禁（任何时候都能跑，先兜住标识一致性）
echo "== 品牌一致性门禁 =="
python3 "$ROOT/tooling/ios/check-brand.py" --json "$OUTDIR/brand-gate.json"
if [[ "${1:-}" == "--gate-only" ]]; then
  echo "gate-only：到此为止"; exit 0
fi

# 2. 前置检查（只在要真正出包时）
miss=0
for c in xcodebuild flutter ditto otool lipo; do
  command -v "$c" >/dev/null 2>&1 || { printf '::error:: 缺少 %s（需要 macOS + Xcode + Flutter）\n' "$c" >&2; miss=1; }
done
[[ -x /usr/libexec/PlistBuddy ]] || { echo "::error:: 缺少 /usr/libexec/PlistBuddy" >&2; miss=1; }
[[ "$(uname -s)" == "Darwin" ]] || { echo "::error:: 本脚本只能在 macOS 上出包（本机 $(uname -s)）" >&2; miss=1; }
[[ "$miss" -eq 0 ]] || exit 2

# 3. 准备引擎（NodeMobile + runtime.zip + native addons），固定版本与 SHA256
echo "== 准备引擎（prepare-engine.sh）=="
bash "$ROOT/tooling/ios/prepare-engine.sh"

# 4. Flutter 依赖
echo "== flutter pub get =="
( cd "$ROOT/app" && flutter pub get )

# 5. archive + 打 unsigned IPA（原版 check-archive.sh 全程用 RUNNER_TEMP）
echo "== archive 并产出 IPA（check-archive.sh）=="
export RUNNER_TEMP="${RUNNER_TEMP:-$OUTDIR/runner-tmp}"
mkdir -p "$RUNNER_TEMP"
bash "$ROOT/tooling/ios/check-archive.sh"

# 6. 收产物、改成知遥名、出 SHA256 与归档信息
SRC="$RUNNER_TEMP/DSH-Go-unsigned.ipa"
DEST="$OUTDIR/ZhiYao-unsigned.ipa"
[[ -f "$SRC" ]] || { echo "::error:: 没找到产物 $SRC" >&2; exit 1; }
cp -f "$SRC" "$DEST"
( cd "$OUTDIR" && shasum -a 256 "$(basename "$DEST")" > ZhiYao-unsigned.ipa.sha256 )

# 归档结构（顶层 + Payload 内关键项），便于对照审核
{
  echo "built_at: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "host: $(uname -sm)"
  echo "ipa: $(basename "$DEST")"
  echo "bytes: $(stat -f%z "$DEST" 2>/dev/null || stat -c%s "$DEST")"
  echo "sha256: $(cut -d' ' -f1 "$OUTDIR/ZhiYao-unsigned.ipa.sha256")"
  echo "--- unzip -l (top) ---"
  unzip -l "$DEST" | sed -n '1,30p'
} > "$OUTDIR/archive-info.txt"

echo "== 完成 =="
echo "IPA:    $DEST"
echo "SHA256: $(cut -d' ' -f1 "$OUTDIR/ZhiYao-unsigned.ipa.sha256")"
echo "大小:   $(stat -f%z "$DEST" 2>/dev/null || stat -c%s "$DEST") 字节"
echo "归档:   $OUTDIR/archive-info.txt"
echo "注意：这是未签名 IPA；LiveContainer/SideStore/AltStore 或 Xcode 仍需按各自的证书重签后再装。"
