#!/usr/bin/env python3
"""知遥（ZY）iOS 媒体选择器生命周期门禁 —— 不需要 Xcode，可在 Linux 上跑。

背景（上游 #1833）：选完图闪退，`BUG IN CLIENT OF LIBDISPATCH: Unbalanced call to
dispatch_group_leave()`。两个成因都在 `app/ios/Runner/NativeFilesChannel.swift`：

  1. 选完图后系统仍回调 `presentationControllerDidDismiss`，`revoke()` 把**正在读的**
     Photos progress 全部 `cancel()`，Photos 的 cancellation handler 多 leave 了一次；
  2. provider 对同一项回两次（iOS 16 PHImageManager 会），回调里无条件 `group.leave()`。

本脚本把这两条做成可复跑的检查：
  A. 文本断言（改动是否把危险写法放回来了）；
  B. 行为断言：从真实源文件里抽出 `PhotoCopies` 那段（Foundation only，含标记），
     用 swiftc 在本机编译运行，验证「一项只 leave 一次、先到者为准、claim 原子」。

用法：
  python3 tooling/ios/check-native-files-picker.py
  python3 tooling/ios/check-native-files-picker.py --json out.json

退出码：0 全过（无 swiftc 时为 SKIP，也返回 0 但会明说），1 有失败。
"""
import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / "app/ios/Runner/NativeFilesChannel.swift"

BEGIN = "// PHOTO-BOOKKEEPING-BEGIN"
END = "// PHOTO-BOOKKEEPING-END"

HARNESS = r"""
import Foundation

final class SelectedFile {
  let handle = UUID().uuidString
  let name: String
  init(name: String) { self.name = name }
}

__BLOCK__

var failures = 0
func check(_ ok: Bool, _ what: String) {
  if ok { print("ok   " + what) } else { failures += 1; print("FAIL " + what) }
}

private func leaves(_ copies: PhotoCopies, items: Int, answers: Int) -> (Int, [String]) {
  let group = DispatchGroup()
  let lock = NSLock()
  var left = 0
  for index in 0..<items {
    group.enter()
    for round in 0..<answers {
      DispatchQueue.global().async {
        guard copies.claim(index) else { return }
        defer { lock.lock(); left += 1; lock.unlock(); group.leave() }
        copies.add(SelectedFile(name: "f\(index)-\(round)"), at: index)
      }
    }
  }
  let done = DispatchSemaphore(value: 0)
  group.notify(queue: .global()) { done.signal() }
  _ = done.wait(timeout: .now() + 20)
  return (left, copies.inOrder.map(\.name))
}

do {
  let copies = PhotoCopies()
  let (left, names) = leaves(copies, items: 1, answers: 2)
  check(left == 1, "one item answered twice: 1 leave for 1 enter (got \(left))")
  check(names.count == 1, "one item answered twice: one file, not two (got \(names.count))")
}

do {
  let copies = PhotoCopies()
  let count = 40
  let (left, names) = leaves(copies, items: count, answers: 2)
  check(left == count, "40 items answered twice: leaves == enters (got \(left)/\(count))")
  check(names.count == count, "40 items: one file each, none dropped (got \(names.count))")
  // Which of the two racing answers lands first is not fixed; that the item is there once is.
  check(Set(names.map { $0.split(separator: "-")[0] }).count == count, "40 items: every item present once")
}

do {
  let copies = PhotoCopies()
  let lock = NSLock()
  var wins = 0
  DispatchQueue.concurrentPerform(iterations: 64) { _ in
    if copies.claim(7) { lock.lock(); wins += 1; lock.unlock() }
  }
  check(wins == 1, "64 threads on one item: one claim only (got \(wins))")
}

do {
  let copies = PhotoCopies()
  _ = copies.claim(0)
  copies.markTooLarge()
  check(copies.tooLarge, "too-large flag survives a claimed item")
}

print(failures == 0 ? "ALL PASS" : "\(failures) FAILURE(S)")
exit(failures == 0 ? 0 : 1)
"""


def text_checks(source: str) -> list:
    results = []

    def want(name, ok, detail):
        results.append({"check": name, "ok": bool(ok), "detail": detail})

    want(
        "chosen photos are never cancelled",
        not re.search(r"loads\.forEach\s*\{[^}]*cancel", source) and "$0.cancel()" not in source,
        "revoke() must not cancel the provider's in-flight progress (upstream #1833)",
    )
    want(
        "stale dismiss is ignored",
        re.search(
            r"func presentationControllerDidDismiss\([^)]*\)\s*\{\s*guard let shown = shownPicker,\s*"
            r"presentationController\.presentedViewController === shown",
            source,
        )
        is not None,
        "a confirmed pick closes its own sheet; that dismissal must not end the selection",
    )
    claim = source.find("guard copies.claim(index) else { return }")
    leave = source.find("defer { group.leave() }")
    want(
        "one answer per item",
        claim != -1
        and leave != -1
        and claim < leave
        and "func claim(_ index: Int) -> Bool" in source,
        "provider may answer twice; the claim must gate the leave, not sit after it",
    )
    want(
        "bookkeeping block is extractable",
        BEGIN in source and END in source,
        "markers delimit the Foundation-only part the behaviour check compiles",
    )
    return results


def behaviour_check(source: str) -> dict:
    swiftc = shutil.which("swiftc")
    if swiftc is None:
        return {"check": "bookkeeping behaviour", "ok": True, "skipped": True, "detail": "swiftc not found"}
    if BEGIN not in source or END not in source:
        return {"check": "bookkeeping behaviour", "ok": False, "detail": "markers missing; nothing to compile"}
    block = source[source.index(BEGIN) : source.index(END)]
    if "final class PhotoCopies" not in block:        return {"check": "bookkeeping behaviour", "ok": False, "detail": "block does not hold PhotoCopies"}
    with tempfile.TemporaryDirectory() as tmp:
        harness = pathlib.Path(tmp) / "main.swift"
        harness.write_text(HARNESS.replace("__BLOCK__", block))
        binary = pathlib.Path(tmp) / "check"
        build = subprocess.run(
            [swiftc, "-O", str(harness), "-o", str(binary)],
            capture_output=True,
            text=True,
        )
        if build.returncode != 0:
            return {"check": "bookkeeping behaviour", "ok": False, "detail": build.stderr.strip()[:1200]}
        run = subprocess.run([str(binary)], capture_output=True, text=True)
        ok = run.returncode == 0 and "ALL PASS" in run.stdout
        return {
            "check": "bookkeeping behaviour",
            "ok": ok,
            "detail": (run.stdout + run.stderr).strip()[-1200:],
        }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", help="write the report here")
    args = parser.parse_args()

    if not SOURCE.is_file():
        print(f"missing: {SOURCE}", file=sys.stderr)
        return 1
    source = SOURCE.read_text()

    results = text_checks(source)
    results.append(behaviour_check(source))

    for item in results:
        mark = "SKIP" if item.get("skipped") else ("ok  " if item["ok"] else "FAIL")
        print(f"{mark} {item['check']}")
        if not item["ok"] or item.get("skipped"):
            for line in item["detail"].splitlines():
                print(f"     {line}")

    failed = [item for item in results if not item["ok"]]
    if args.json:
        pathlib.Path(args.json).write_text(json.dumps({"results": results, "failed": len(failed)}, indent=2))
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
