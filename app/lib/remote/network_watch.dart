import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

/// The OS may suspend timers. Compare wall time at resume, not timer ticks.
/// A real route change still wins during a short interruption.
Stream<void> networkKicks({
  DateTime Function() now = DateTime.now,
  Stream<List<ConnectivityResult>>? changes,
}) {
  late final StreamController<void> controller;
  StreamSubscription<List<ConnectivityResult>>? connectivity;
  AppLifecycleListener? lifecycle;
  Set<ConnectivityResult>? last;
  DateTime? hidden;
  DateTime? sent;

  void kick() {
    final at = now();
    final gap = sent == null ? null : at.difference(sent!);
    if (gap != null && !gap.isNegative && gap < const Duration(milliseconds: 600)) return;
    sent = at;
    controller.add(null);
  }

  controller = StreamController<void>.broadcast(
    onListen: () {
      try {
        connectivity = (changes ?? Connectivity().onConnectivityChanged).listen((results) {
          final previous = last;
          last = results.toSet();
          if (previous == null || setEquals(previous, last)) return;
          if (results.contains(ConnectivityResult.none)) {
            sent = null;
          } else {
            kick();
          }
        }, onError: (_) {});
      } catch (_) {
        // No plugin (tests, desktop without NetworkManager): resume-only.
      }
      lifecycle = AppLifecycleListener(
        onHide: () => hidden ??= now(),
        onPause: () => hidden ??= now(),
        onResume: () {
          final since = hidden;
          hidden = null;
          if (since == null) return;
          final elapsed = now().difference(since);
          if (elapsed.isNegative || elapsed >= const Duration(seconds: 15)) kick();
        },
      );
    },
    onCancel: () {
      unawaited(connectivity?.cancel());
      lifecycle?.dispose();
      connectivity = null;
      lifecycle = null;
      last = null;
      hidden = sent = null;
    },
  );
  return controller.stream;
}
