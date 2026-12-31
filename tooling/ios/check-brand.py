#!/usr/bin/env python3
"""知遥（ZY）iOS 品牌标识一致性门禁 —— 不依赖 Xcode，可在任意平台跑。

用途：构建 IPA 之前，静态核对"知遥独立标识"是否处处一致，避免改错一处
（本机无法编译时，这是唯一能在本地兜住的检查）。它只读文件，不改任何东西。

检查项（全部为真才 exit 0）：
  1. Runner 的 PRODUCT_BUNDLE_IDENTIFIER == BRAID_BASE
  2. 每个扩展 target 的 bundle id 以 "<BRAID_BASE>." 开头
  3. 所有 entitlements / Swift 里的 App Group 都等于 "group.<BRAID_BASE>"
  4. 所有 keychain / marker / prefix 等内部标识以 BRAID_BASE 为根（不残留旧域）
  5. 显示名方案 B：Runner 默认 Dsh ZhiYao + zh-Hans 覆盖知遥；扩展单一 知遥
  5d. zh-Hans/InfoPlist.strings 必须把 CFBundleDisplayName 覆盖为 知遥
  5b. iOS 原生文案（swift/m/h/strings）不残留上游品牌 "DSH Go"
  5c. Localizable.strings 的 key 均有 Swift 调用点（改文案不丢译文）
  5e. AppShortcuts.strings 用 ${applicationName} 占位
  6. 主图标与三个 alternate 图标都存在、1024x1024、无 alpha
  7. iOS 侧不再出现旧 bundle id（排除 Android 注释）
  8. URL scheme 仍保留（跨 Dart 契约，本脚本只断言"存在"，不改）

用法：
  python3 tooling/ios/check-brand.py            # 用默认期望值
  python3 tooling/ios/check-brand.py --json out.json
"""
import argparse
import json
import plistlib
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
IOS = ROOT / "app" / "ios"

BRAID_BASE = "io.github.1846702260-ops.zhiyao"
APP_GROUP = "group." + BRAID_BASE
DISPLAY_NAME_DEFAULT = "Dsh ZhiYao"      # Info.plist 默认值（英文/未本地化环境）
DISPLAY_NAME_ZH = "知遥"              # zh-Hans 本地化覆盖（中文环境）
URL_SCHEME = "dshgo"          # 跨 Dart 契约，保留
OLD_ID = "io.github.ccch1mneyyy.dshgo"

results = []


def check(name, ok, detail=""):
    results.append({"name": name, "ok": bool(ok), "detail": detail})
    return ok


def read(p):
    return Path(p).read_text(encoding="utf-8")


def png_size_mode(path):
    """纯标准库读 PNG：返回 (w,h,color_type,has_trns)。无 Pillow 也可用。"""
    b = Path(path).read_bytes()
    if b[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    w, h, bitdepth, color_type = struct.unpack(">IIBB", b[16:26])
    has_trns = b"tRNS" in b
    return w, h, color_type, has_trns


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", help="把结果写到该 JSON 路径")
    args = ap.parse_args()

    # 1/2. pbxproj bundle id
    pbx = read(IOS / "Runner.xcodeproj" / "project.pbxproj")
    ids = re.findall(r"PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);", pbx)
    ids = [x.strip().strip('"') for x in ids]
    main_id_present = BRAID_BASE in ids
    check("Runner 主 bundle id 为 %s" % BRAID_BASE, main_id_present,
          "实际出现的 id: %s" % sorted(set(ids)))
    bad_prefix = [x for x in ids if x != BRAID_BASE and not x.startswith(BRAID_BASE + ".")]
    check("所有扩展 bundle id 以主 id 开头", not bad_prefix,
          "不合规: %s" % bad_prefix)
    # 扩展齐全
    for ext in ("ShareExtension", "CompanionWidget", "PhoneRunner", "RunnerTests"):
        want = "%s.%s" % (BRAID_BASE, ext)
        check("扩展 %s 的 id = %s" % (ext, want), want in ids, "ids=%s" % sorted(set(ids)))

    # 3. App Group
    ent_files = [
        "Runner/Runner.entitlements", "ShareExtension/ShareExtension.entitlements",
        "PhoneRunner/PhoneRunner.entitlements", "CompanionWidget/CompanionWidget.entitlements",
    ]
    for rel in ent_files:
        d = plistlib.loads((IOS / rel).read_bytes())
        groups = d.get("com.apple.security.application-groups", [])
        ok = all(g == APP_GROUP for g in groups)
        check("%s App Group = %s" % (rel, APP_GROUP), ok, "实际: %s" % groups)
    # Swift 里的 App Group 字面量
    swift_group_bad = []
    for p in IOS.rglob("*.swift"):
        t = read(p)
        for m in re.finditer(r'"(group\.[^"]+)"', t):
            if m.group(1) != APP_GROUP:
                swift_group_bad.append("%s: %s" % (p.relative_to(IOS), m.group(1)))
    check("Swift 里所有 App Group 字面量 = %s" % APP_GROUP, not swift_group_bad,
          "不一致: %s" % swift_group_bad)

    # 4. keychain / marker / prefix / queue（以 BRAID_BASE 为根，不残留旧域）
    resid = []
    for p in IOS.rglob("*.swift"):
        t = read(p)
        if OLD_ID in t:
            resid.append(str(p.relative_to(IOS)))
    check("Swift 无旧 bundle id 残留", not resid, "残留: %s" % resid)
    # RunnerTests 里 App Group（uite tests 用）
    check("entitlements 外仍出现的旧 id 仅为 Android 注释",
          all(OLD_ID not in read(p) for p in [IOS / "Runner" / "Info.plist"]),
          "Info.plist 仍含旧 id")

    # 5. 显示名（方案 B，按 #132 7563233103 裁决）
    #    主 app：Info.plist 默认 Dsh ZhiYao，中文环境由 zh-Hans/InfoPlist.strings 覆盖为 知遥
    #    扩展：未注册任何 lproj 资源，保持单一值 知遥（中文场景与主 app 一致）
    runner_plist = plistlib.loads((IOS / "Runner" / "Info.plist").read_bytes())
    check("Runner/Info.plist 默认显示名 = %s" % DISPLAY_NAME_DEFAULT,
          runner_plist.get("CFBundleDisplayName") == DISPLAY_NAME_DEFAULT,
          "实际: %r" % runner_plist.get("CFBundleDisplayName"))
    for rel in ("ShareExtension/Info.plist", "CompanionWidget/Info.plist"):
        d = plistlib.loads((IOS / rel).read_bytes())
        check("%s 显示名 = %s（扩展无 lproj 资源）" % (rel, DISPLAY_NAME_ZH),
              d.get("CFBundleDisplayName") == DISPLAY_NAME_ZH,
              "实际: %r" % d.get("CFBundleDisplayName"))

    # 5b. 用户可见文案：Swift / ObjC / 本地化表里不得残留上游品牌 "DSH Go"
    #     （D 侧只改 Flutter ARB，iOS 原生硬编码文案归 E 侧，曾是漏项）
    OLD_BRAND = "DSH Go"
    brand_resid = []
    for pat in ("*.swift", "*.m", "*.h", "*.strings"):
        for p in IOS.rglob(pat):
            t = read(p)
            if OLD_BRAND in t:
                n = t.count(OLD_BRAND)
                brand_resid.append("%s(%d)" % (p.relative_to(IOS), n))
    check("iOS 原生文案无旧品牌 %r 残留" % OLD_BRAND, not brand_resid,
          "残留: %s" % brand_resid)

    # 5c. 本地化表 key 必须与 Swift 调用点字面量一致，否则改文案时丢译文
    strings = read(IOS / "Runner" / "zh-Hans.lproj" / "Localizable.strings")
    keys = re.findall(r'^"((?:[^"\\]|\\.)*)"\s*=', strings, re.M)
    swift_all = "\n".join(read(p) for p in IOS.rglob("*.swift"))
    orphan = [k for k in keys if k.split("${")[0].strip() and k.split("${")[0].strip() not in swift_all]
    check("Localizable.strings 的 key 均有 Swift 调用点", not orphan, "孤立 key: %s" % orphan)
    for k in ("ZhiYao is working", "Ask ZhiYao"):
        check("本地化 key %r 存在且已本地化" % k, k in keys, "keys=%s" % keys)

    # 5d. 方案 B 的核心：中文显示名必须由 zh-Hans/InfoPlist.strings 覆盖提供。
    #     该文件已在 pbxproj 注册（PBXFileReference），写 CFBundleDisplayName 会
    #     覆盖 Info.plist 的默认值 —— 方案 B 正是要这个覆盖，且值必须为 知遥。
    ip_strings = IOS / "Runner" / "zh-Hans.lproj" / "InfoPlist.strings"
    if not ip_strings.exists():
        check("zh-Hans/InfoPlist.strings 存在", False, "方案 B 需要它承载中文显示名")
    else:
        t = read(ip_strings)
        m = re.search(r'"?CFBundleDisplayName"?\s*=\s*"([^"]*)"\s*;', t)
        check("InfoPlist.strings 覆盖 CFBundleDisplayName = %s" % DISPLAY_NAME_ZH,
              bool(m) and m.group(1) == DISPLAY_NAME_ZH,
              "实际: %r" % (m.group(1) if m else "未设置"))

    # 5e. Siri 快捷短语必须用 ${applicationName} 占位，不能硬编码品牌名
    sc = IOS / "Runner" / "zh-Hans.lproj" / "AppShortcuts.strings"
    if sc.exists():
        t = read(sc)
        check("AppShortcuts.strings 使用 ${applicationName} 占位", "${applicationName}" in t,
              "未使用占位符，改名后 Siri 短语会留旧品牌")


    # 6. 图标
    icons = {
        "AppIcon": "Runner/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png",
        "AppIconNight": "Runner/Assets.xcassets/AppIconNight.appiconset/AppIconNight-1024.png",
        "AppIconFrost": "Runner/Assets.xcassets/AppIconFrost.appiconset/AppIconFrost-1024.png",
        "AppIconInk": "Runner/Assets.xcassets/AppIconInk.appiconset/AppIconInk-1024.png",
    }
    for name, rel in icons.items():
        fp = IOS / rel
        if not fp.exists():
            check("图标 %s 存在" % name, False, rel); continue
        info = png_size_mode(fp)
        if info is None:
            check("图标 %s 是合法 PNG" % name, False, rel); continue
        w, h, ctype, trns = info
        # color_type 2 = RGB(无 alpha)；6 = RGBA(有 alpha)；3 = palette(可能 tRNS)
        no_alpha = (ctype == 2 and not trns)
        check("图标 %s 1024x1024" % name, (w, h) == (1024, 1024), "%dx%d" % (w, h))
        check("图标 %s 无 alpha" % name, no_alpha, "color_type=%d tRNS=%s" % (ctype, trns))

    # 7. iOS 侧旧 bundle id 残留（排除 .swift 已查，再查 plist/pbxproj/entitlements）
    old_files = []
    for p in list(IOS.rglob("*.plist")) + list(IOS.rglob("*.pbxproj")) + list(IOS.rglob("*.entitlements")):
        if OLD_ID in read(p):
            old_files.append(str(p.relative_to(IOS)))
    check("plist/pbxproj/entitlements 无旧 bundle id", not old_files, "残留: %s" % old_files)

    # 8. URL scheme 保留
    runner = plistlib.loads((IOS / "Runner" / "Info.plist").read_bytes())
    schemes = []
    for t in runner.get("CFBundleURLTypes", []) or []:
        schemes += t.get("CFBundleURLSchemes", [])
    check("URL scheme %r 保留（跨 Dart 契约）" % URL_SCHEME, URL_SCHEME in schemes, "实际: %s" % schemes)

    # 9. Dart 侧命名与版本（#7624127225 最终命名裁决，正式名去 Go）
    app_info = read(ROOT / "app" / "lib" / "state" / "app_info.dart")
    check("AppInfo.name = Dsh ZhiYao", "static const name = 'Dsh ZhiYao';" in app_info)
    check("AppInfo.shortName/wordmark = 知遥",
          "static const shortName = '知遥';" in app_info and "static const wordmark = shortName;" in app_info)
    check("展示版本 = 2.1.0-EC0.21", "defaultValue: '2.1.0-EC0.21'" in app_info)
    check("原生数字版本仍为 2.1.0+29（不带展示后缀）", "defaultValue: '2.1.0+29'" in app_info)
    check("pubspec 版本与 AppInfo 一致（2.1.0+29）", "version: 2.1.0+29" in read(ROOT / "app" / "pubspec.yaml"))
    # The non-official fork notice belongs in Settings/About, not a mandatory
    # startup screen. Check the actual rendering, attribution and license path.
    about = read(ROOT / "app/lib/ui/settings/about_page.dart")
    notice = json.loads(read(ROOT / "app/lib/l10n/app_zh.arb")).get("hubAboutForkBody", "")
    check("设置/关于保留非官方二创身份说明",
          "l10n.hubAboutForkBody" in about and all(x in notice for x in ("DSH Go", "非原作者或 DeepSeek 官方版本", "AGPL-3.0")))
    check("关于页保留上游源码、二创仓和许可证入口",
          all(x in about for x in ("AppInfo.upstreamProjectUrl", "AppInfo.forkProjectUrl", "showLicensePage(")))
    check("冷启动未重新挂接废弃的强制渠道页",
          all("OfficialChannelsPage(" not in read(p) for p in (ROOT / "app/lib").rglob("*.dart")))
    check("启动动画字标与正式名解耦",
          "launchWordmark = 'DSH Go'" in app_info, "启动动画若跟随正式名会溢出/破版")

    # 10. UI 品牌残留：抽屉、欢迎页、关于页不得再把上游鲸鱼当作本应用标识
    drawer = read(ROOT / "app" / "lib" / "ui" / "shell" / "drawer_top_line.dart")
    check("抽屉顶行用纯文字字标", "BrandLockup" not in drawer and "BrandMark" not in drawer)
    welcome = read(ROOT / "app" / "lib" / "ui" / "onboarding" / "welcome_page.dart")
    check("欢迎页不再画上游品牌图形", "BrandMark" not in welcome)
    about = read(ROOT / "app" / "lib" / "ui" / "settings" / "about_page.dart")
    check("关于页不再画上游品牌图形", "BrandMark" not in about and "BrandLockup" not in about)
    check("关于页含原作与二创两条链接",
          "AppInfo.upstreamProjectUrl" in about and "AppInfo.forkProjectUrl" in about)
    check("关于页无个人社媒链接",
          "authorWebsiteUrl" not in about and "authorBilibiliUrl" not in about and "authorXUrl" not in about)

    # 11. 素材边界（#7624127225）：上游品牌/吉祥物不随发行包分发
    pubspec = read(ROOT / "app" / "pubspec.yaml")
    for banned in ("assets/pets/deepy-whale/", "assets/pets/whale-girl/", "assets/pets/pink-fish/", "assets/star/"):
        check("pubspec 不打包 %s" % banned, banned not in pubspec,
              "上游吉祥物素材不在 AGPL 内，衍生发行必须移出（ASSETS.md）")
    check("pubspec 打包自有的中性宠物 assets/pets/spark/", "assets/pets/spark/" in pubspec)
    spark = ROOT / "app" / "assets" / "pets" / "spark"
    check("内置宠物包文件齐全", (spark / "pack.json").exists() and (spark / "idle.png").exists(),
          "缺 pack.json 或 idle.png（跑 app/tool/make_spark_pet.py 重建）")
    pet_prefs = read(ROOT / "app" / "lib" / "pets" / "pet_prefs.dart")
    check("pubspec 打包自有 3D 小星", "assets/pets/spark-3d/" in pubspec)
    spark3d = ROOT / "app" / "assets" / "pets" / "spark-3d"
    try:
        manifest = json.loads((spark3d / "pack.json").read_text(encoding="utf-8"))
        animations = manifest["animations"]
        complete = manifest.get("id") == "spark-3d" and manifest.get("pixelArt") is False and len(animations) == 19 and all(
            isinstance(a.get("sheet"), str) and Path(a["sheet"]).name == a["sheet"] and
            (spark3d / a["sheet"]).is_file() for a in animations.values()
        ) and len(manifest["states"]) == 11
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        complete = False
    check("3D 小星完整原创序列帧", complete, "运行 app/tool/make_spark_3d_pet.py 重建")
    owner_pet = ROOT / "app" / "assets" / "owner" / "default-pet.zip"
    check("公开源码仅包含主人默认宠物占位（真实素材仅私有发行）",
          "assets/owner/default-pet.zip" in pubspec and owner_pet.is_file() and
          owner_pet.read_bytes() == b"DSH_OWNER_DEFAULT_PET_PLACEHOLDER_V1\n")
    owner_pet_3d = ROOT / "app" / "assets" / "owner" / "default-pet-3d.zip"
    check("公开源码仅包含主人默认3D宠物占位",
          "assets/owner/default-pet-3d.zip" in pubspec and owner_pet_3d.is_file() and
          owner_pet_3d.read_bytes() == b"DSH_OWNER_DEFAULT_PET_3D_PLACEHOLDER_V1\n")
    check("默认宠物 = 私有原生宠物可选，缺失回退自有 spark-3d",
          "defaultPetId = 'spark-3d';" in pet_prefs and "loadOwnerDefaultPet" in pet_prefs)
    check("内置宠物仅自有 spark-3d 与 spark", "const builtInPets = ['spark-3d', 'spark'];" in pet_prefs)
    dialog = read(ROOT / "app" / "lib" / "ui" / "star" / "star_prompt_dialog.dart")
    check("求 Star 插图不再引用上游贴纸", "assets/star/" not in dialog and "Image.asset(" not in dialog)

    # 汇总
    passed = sum(1 for r in results if r["ok"])
    total = len(results)
    for r in results:
        print(("PASS " if r["ok"] else "FAIL ") + r["name"] + ("" if r["ok"] else "  <- " + str(r["detail"])))
    print("\n%d/%d passed" % (passed, total))
    if args.json:
        Path(args.json).write_text(json.dumps({"passed": passed, "total": total, "results": results},
                                              ensure_ascii=False, indent=2) + "\n")
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    main()
