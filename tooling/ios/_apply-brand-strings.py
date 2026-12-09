#!/usr/bin/env python3
"""E 侧：把 app/ios 运行时代码里残留的上游品牌 "DSH Go" 换为知遥品牌。

规则（与主 Info.plist 的 CFBundleDisplayName=知遥、D 侧 ARB zh=知遥/en=ZhiYao 对齐）：
  - 中文句子内 → 知遥（中文词不加空格）
  - 英文句子 / 英文注释 / 英文 UI → ZhiYao
  - Localizable.strings 的 key 必须与 Swift 调用点字符串同步，否则翻译丢失
每处用"唯一定位串"精确替换，任何一处未命中即报错退出（不允许静默跳过）。
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "app"   # 本脚本在 tooling/ios/，目标都在 app/ios/

# (相对路径, 原文, 新文, 期望命中次数)
EDITS = [
    # ── 中文用户可见长句：DSH Go → 知遥 ──
    ("ios/Runner/IOSPhoneRunner.swift",
     "彻底关闭 DSH Go 后重新打开", "彻底关闭知遥后重新打开", 1),
    ("ios/Runner/IOSPhoneRunner.swift",
     "需要离开 DSH Go 时会请求", "需要离开知遥时会请求", 1),
    ("ios/Runner/IOSPhoneRunner.swift",
     "请先回到 DSH Go 处理上次剪贴板恢复", "请先回到知遥处理上次剪贴板恢复", 1),
    ("ios/Runner/IOSPhoneRunner.swift",
     "A notification is how they find out when DSH Go isn't in front.",
     "A notification is how they find out when ZhiYao isn't in front.", 1),

    ("ios/Runner/IOSPhoneCoreActions.swift",
     "请回到 DSH Go 恢复保存的原剪贴板", "请回到知遥恢复保存的原剪贴板", 1),
    ("ios/Runner/IOSPhoneCoreActions.swift",
     "请回到 DSH Go 恢复原剪贴板。", "请回到知遥恢复原剪贴板。", 1),
    ("ios/Runner/IOSPhoneCoreActions.swift",
     "请回到 DSH Go 恢复原剪贴板；不要自动重试。", "请回到知遥恢复原剪贴板；不要自动重试。", 1),
    ("ios/Runner/IOSPhoneCoreActions.swift",
     "\"DSH Go 尚未离开前台，没有取得目标界面。\"", "\"知遥尚未离开前台，没有取得目标界面。\"", 1),

    ("ios/Runner/IOSSystemTools.swift",
     "系统工具要用户在 DSH Go 里才能用", "系统工具要用户在知遥里才能用", 1),
    ("ios/Runner/IOSSystemTools.swift",
     "请先解锁并打开 DSH Go；没有继续读取或写入。", "请先解锁并打开知遥；没有继续读取或写入。", 1),

    # ── 中英双语三元：两臂分别处理 ──
    ("ios/Runner/PetOverlay/PetOverlayFrameRenderer.swift",
     "\"已暂停 · 返回 DSH Go 继续或停止\" : \"Paused · Return to DSH Go to continue or stop\"",
     "\"已暂停 · 返回知遥继续或停止\" : \"Paused · Return to ZhiYao to continue or stop\"", 1),

    ("ios/Runner/PetOverlay/IOSPetOverlay.swift",
     "can continue in Picture in Picture when you leave DSH Go.",
     "can continue in Picture in Picture when you leave ZhiYao.", 1),
    ("ios/Runner/PetOverlay/IOSPetOverlay.swift",
     "手机操控任务进行时，离开 DSH Go 后可以在画中画里继续显示宠物",
     "手机操控任务进行时，离开知遥后可以在画中画里继续显示宠物", 1),
    ("ios/Runner/PetOverlay/IOSPetOverlay.swift",
     "Returning to DSH Go is not approval for another action.",
     "Returning to ZhiYao is not approval for another action.", 1),
    ("ios/Runner/PetOverlay/IOSPetOverlay.swift",
     "请选择继续或停止本次任务。返回 DSH Go 不会批准新的操作。",
     "请选择继续或停止本次任务。返回知遥不会批准新操作。", 1),
    ("ios/Runner/PetOverlay/IOSPetOverlay.swift",
     "\"Return to DSH Go to confirm\"", "\"Return to ZhiYao to confirm\"", 1),

    # ── Siri 短语：英文 → ZhiYao（Localizable.strings 的 key 同步） ──
    ("ios/Runner/SiriIntents.swift",
     "LocalizedStringResource = \"Ask DSH Go\"", "LocalizedStringResource = \"Ask ZhiYao\"", 1),
    ("ios/Runner/SiriIntents.swift",
     "Summary(\"Ask DSH Go \\(\\.$text)\")", "Summary(\"Ask ZhiYao \\(\\.$text)\")", 1),
    ("ios/Runner/SiriIntents.swift",
     "so Siri asks for it after \"Ask DSH Go\".", "so Siri asks for it after \"Ask ZhiYao\".", 1),

    # ── 返回给 Dart 的保存位置前缀：仅展示用，Dart 判据是 contains('://')，安全 ──
    ("ios/Runner/DshPlugin.swift",
     "result(\"DSH Go/\\(target.lastPathComponent)\")",
     "result(\"知遥/\\(target.lastPathComponent)\")", 1),

    ("ios/Runner/IOSPhoneBridge.swift",
     "请在 DSH Go 设置中开启。", "请在知遥设置中开启。", 1),

    ("ios/Runner/IOSBrowser.swift",
     "要等用户回到 DSH Go 才能问", "要等用户回到知遥才能问", 1),
    ("ios/Runner/IOSBrowser.swift",
     "请回到 DSH Go 再试", "请回到知遥再试", 1),

    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "也不需要反复返回 DSH Go", "也不需要反复返回知遥", 1),
    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "/// Returning to DSH Go alone does not authorize", "/// Returning to ZhiYao alone does not authorize", 1),
    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "请回到 DSH Go 确认临时剪贴板", "请回到知遥确认临时剪贴板", 1),
    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "DSH Go 会再次核对画面", "知遥会再次核对画面", 1),
    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "粘贴后请回到 DSH Go 核对并恢复原剪贴板", "粘贴后请回到知遥核对并恢复原剪贴板", 1),
    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "\"DSH Go 仍在前台，未取得目标画面", "\"知遥仍在前台，未取得目标画面", 1),
    ("ios/Runner/IOSPhoneTaskConsent.swift",
     "请回到 DSH Go 授权本次手机操控任务", "请回到知遥授权本次手机操控任务", 1),

    # ── 通知标题 / 启动失败文案 ──
    ("ios/Runner/ContinuedRun.swift",
     "String(localized: \"DSH Go is working\")", "String(localized: \"ZhiYao is working\")", 1),
    ("ios/Runner/LaunchChannel.swift",
     "\"DSH Go is stuck starting. Please send a photo of this.\"",
     "\"ZhiYao is stuck starting. Please send a photo of this.\"", 1),

    # ── 本地化表：key 与值同步改，否则 Swift 侧取不到译文 ──
    ("ios/Runner/zh-Hans.lproj/Localizable.strings",
     "\"DSH Go is working\" = \"DSH Go 正在运行\";",
     "\"ZhiYao is working\" = \"知遥正在运行\";", 1),
    ("ios/Runner/zh-Hans.lproj/Localizable.strings",
     "\"Ask DSH Go\" = \"问 DSH Go\";", "\"Ask ZhiYao\" = \"问知遥\";", 1),
    ("ios/Runner/zh-Hans.lproj/Localizable.strings",
     "\"Ask DSH Go ${text}\" = \"问 DSH Go ${text}\";",
     "\"Ask ZhiYao ${text}\" = \"问知遥 ${text}\";", 1),

    ("ios/Runner/IOSPhoneOperation.swift",
     "请在粘贴后回到 DSH Go 恢复原内容", "请在粘贴后回到知遥恢复原内容", 1),
    ("ios/Runner/IOSPhoneSelfRunner.swift",
     "再完全退出并重新打开 DSH Go。", "再完全退出并重新打开知遥。", 1),

    ("ios/Runner/IOSPhoneActions.swift",
     "请回到 DSH Go 后由用户重新发起", "请回到知遥后由用户重新发起", 1),
    ("ios/Runner/IOSPhoneActions.swift",
     "请先解锁并打开 DSH Go；后台或已过期的动作不执行。", "请先解锁并打开知遥；后台或已过期的动作不执行。", 1),
    ("ios/Runner/IOSPhoneActions.swift",
     "打开 DSH Go 本 App 的系统设置页", "打开知遥本 App 的系统设置页", 1),

    # ── 测试断言：必须与实现文案同步，否则测试必红 ──
    ("ios/RunnerTests/IOSPhoneOperationTests.swift",
     "contains(\"回到 DSH Go 恢复原内容\")", "contains(\"回到知遥恢复原内容\")", 1),
    ("ios/RunnerTests/IOSPhoneCoreDeviceTests.swift",
     "coreStopUnconfirmed.contains(\"彻底关闭 DSH Go\")", "coreStopUnconfirmed.contains(\"彻底关闭知遥\")", 1),
    ("ios/RunnerTests/RunnerTests.swift",
     "NSString(string: \"DSH Go 工具检查 12345\")", "NSString(string: \"知遥 工具检查 12345\")", 1),

    # ── PhoneRunner 辅助功能元素标签 ──
    ("ios/PhoneRunner/PhoneRunnerSupport.m",
     "recordInit, @\"DSH Go\"", "recordInit, @\"知遥\"", 1),

    # ── Widget / Live Activity 显示名：与主显示名统一为 知遥 ──
    ("ios/CompanionWidget/LiveActivityWidget.swift",
     "state.staleLabel : \"DSH Go\")", "state.staleLabel : \"知遥\")", 1),
    ("ios/CompanionWidget/CompanionWidget.swift",
     "Text(\"DSH Go\").font(.caption2)", "Text(\"知遥\").font(.caption2)", 1),
]


def main() -> int:
    # 先全量校验（两阶段：任何一处不符就整体不动，避免半改状态）
    cache = {}
    failed = []
    for rel, old, _new, want in EDITS:
        p = ROOT / rel
        if not p.is_file():
            failed.append(f"缺文件 {rel}")
            continue
        if rel not in cache:
            cache[rel] = p.read_text(encoding="utf-8")
        got = cache[rel].count(old)
        if got != want:
            failed.append(f"{rel}: 期望 {want} 处，实际 {got} 处 :: {old[:70]}")

    if failed:
        print("校验未通过，未写入任何文件：", file=sys.stderr)
        for f in failed:
            print("  " + f, file=sys.stderr)
        return 1

    # 校验全过，统一写入
    for rel, old, new, _want in EDITS:
        cache[rel] = cache[rel].replace(old, new)
    touched = {}
    for rel, _old, _new, want in EDITS:
        touched[rel] = touched.get(rel, 0) + want
    for rel, text in cache.items():
        (ROOT / rel).write_text(text, encoding="utf-8")

    for rel, n in sorted(touched.items()):
        print(f"  {n:>2}  {rel}")
    print(f"\n合计 {sum(touched.values())} 处，{len(touched)} 个文件")
    return 0


if __name__ == "__main__":
    sys.exit(main())
