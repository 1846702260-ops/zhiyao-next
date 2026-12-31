# Rich private Space native isolation checks

The existing `dsh/islands` channel gains one **opt-in per-WebView** method,
`space_isolate {id}`. The dedicated renderer attaches its normal crash guard,
awaits this explicit native permit, and loads no generated content if the
permit is false, missing, invalid, or late. The ordinary Work dsh-app renderer
does not call it.

- iOS: only a fresh local WebView; an offline content-rule list attached to
  its own WKUserContentController, an all-frame document-start network API
  shim, local-navigation-only guard, and UI delegate denying new windows, file
  selection, native dialog prompts, camera/microphone and motion requests. iOS
  <18.4 falls back to the owner record view because the [native file picker
  veto](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/API/Cocoa/WKUIDelegate.h)
  isn't available on those systems. No global WKWebsiteDataStore change.
- Android: only a fresh guarded WebView; per-view network/file/content
  restrictions, third-party cookies off for this view, document-start
  injection (feature-tested), local-only navigation/resource filtering,
  Chrome delegate rejecting popups, choosers, permissions and dialogs. See
  [AndroidX document-start script](https://developer.android.com/reference/androidx/webkit/WebViewCompat)
  and [WebSettings](https://developer.android.com/reference/android/webkit/WebSettings).
- Safety is layered with the trusted outer document, opaque
  script-only iframe, restrictive CSP, and narrow owner-authorized typed
  data bridge. This is not a separate OS process sandbox, nor a claim that
  arbitrary engines have no exploitable vulnerabilities.
- Actual iOS/Android SDK compile and physical-device runtime tests are
  required separately; this Linux checkout does not provide either SDK.

Linux repeatable regression with existing WebKitGTK:

```bash
/usr/bin/python3 runtime/tests/zy-rich-space-native-policy/compile-webkit-filter.py
```

This extracts and compiles the exact Swift rule list using WebKitGTK's native
content-blocker compiler. It detected that WebKit rejects regular-expression
disjunction in URL filters, motivating seven explicit scheme-prefix rules.
It starts no network or browser window. The full WebKit/Chromium renderer
tests exercise the separate generated-document sandbox.

Flutter channel unit tests:

```bash
cd app
flutter test test/spaces/rich_space_isolation_test.dart
```

These check explicit true, false/malformed value, missing plugin/errors,
unsupported platform/missing identifier, and late timeout. They verify
Flutter's fail-closed contract; they do not simulate WKWebView native isolation.
