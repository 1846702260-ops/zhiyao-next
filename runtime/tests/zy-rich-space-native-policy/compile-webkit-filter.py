#!/usr/bin/env python3
"""Compile the actual iOS rich-space rule list with the WebKitGTK engine.

Linux regression for WebKit's content blocker grammar. Does not load a page,
start a network request, or claim that the WKWebView mobile hook was built or
run. Run on a development host with python3-gi and gir1.2-webkit2-4.1:

    /usr/bin/python3 runtime/tests/zy-rich-space-native-policy/compile-webkit-filter.py
"""

import json
import pathlib
import re
import tempfile

import gi

gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, WebKit2  # noqa: E402


def main():
    root = pathlib.Path(__file__).resolve().parents[3]
    swift = (root / "app/ios/Runner/IslandsChannel.swift").read_text(encoding="utf-8")
    match = re.search(r'let rules = """\s*(\[.*?\])\s*"""', swift, re.S)
    if not match:
        raise AssertionError("native iOS rule list not found")
    rules = json.loads(match.group(1))

    prefixes = {
        rule["trigger"]["url-filter"]
        for rule in rules
        if rule["action"]["type"] == "block"
    }
    assert prefixes == {
        "^http:", "^https:", "^ws:", "^wss:", "^ftp:", "^file:", "^content:"
    }, "Expected explicit network and non-local schemes; no allow exceptions"

    with tempfile.TemporaryDirectory(prefix="zy-space-rule-") as directory:
        store = WebKit2.UserContentFilterStore.new(directory)
        loop = GLib.MainLoop()
        results = []

        def done(obj, response, _data):
            try:
                compiled = obj.save_finish(response)
                results.append(compiled.get_identifier())
            except Exception as error:
                results.append(str(error))
            finally:
                loop.quit()

        def timeout():
            loop.quit()
            return False

        source = GLib.Bytes.new(json.dumps(rules).encode("utf-8"))
        store.save("zy-private-space-test", source, None, done, None)
        timer = GLib.timeout_add_seconds(10, timeout)
        loop.run()
        if results:
            GLib.source_remove(timer)
        assert results == ["zy-private-space-test"], f"WebKit compiler rejected rules: {results}"
        print("PASS: actual WebKitGTK content-rule compiler accepted iOS seven-prefix isolation list.")


if __name__ == "__main__":
    main()
