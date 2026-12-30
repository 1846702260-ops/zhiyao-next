// A security boundary specific to rich private Spaces. Unlike IslandPlatform's
// best-effort rendering hooks, missing/failed native security support is a
// hard failure: callers MUST NOT load generated source unless lock is true.

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../web/web_view_guard.dart';

abstract final class RichSpaceIsolation {
  static const _channel = MethodChannel('dsh/islands');
  static const _timeout = Duration(seconds: 12);

  /// Lock only a fresh, configured controller after the WebViewGuard is
  /// attached, before any model-generated document is loaded. The native
  /// implementation verifies the actual view, installs per-view offline
  /// settings/delegates and reports an explicit success.
  static Future<bool> lock(WebViewController controller) async {
    if (kIsWeb ||
        (defaultTargetPlatform != TargetPlatform.iOS &&
            defaultTargetPlatform != TargetPlatform.android)) {
      return false;
    }
    final id = WebViewGuard.identifierOf(controller);
    if (id == null || id < 0) {
      return false;
    }
    try {
      final value = await _channel
          .invokeMethod<Object?>('space_isolate', {'id': id})
          .timeout(_timeout);
      return value is bool && value;
    } on Object {
      // Missing plugin, timeout, invalid response, or platform rejection
      // never permits a fallback to ordinary dsh-app execution.
      return false;
    }
  }
}
