import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dsh_app/remote/network_watch.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'traffic/fake_host.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('short resume keeps a healthy socket, long resume and route changes coalesce', () async {
    var now = DateTime.utc(2026);
    final changes = StreamController<List<ConnectivityResult>>.broadcast();
    var signals = 0;
    final sub = networkKicks(now: () => now, changes: changes.stream).listen((_) => signals++);
    WidgetsBinding.instance.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    changes.add([ConnectivityResult.wifi]);
    await Future<void>.delayed(Duration.zero);
    for (final gap in [const Duration(seconds: 4), const Duration(hours: 3)]) {
      for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
        WidgetsBinding.instance.handleAppLifecycleStateChanged(state);
        await Future<void>.delayed(Duration.zero);
      }
      now = now.add(gap);
      for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
        WidgetsBinding.instance.handleAppLifecycleStateChanged(state);
        await Future<void>.delayed(Duration.zero);
      }
      await Future<void>.delayed(Duration.zero);
      expect(signals, gap.inHours > 0 ? 1 : 0);
      changes.add([ConnectivityResult.wifi]);
    }
    changes.add([ConnectivityResult.mobile]);
    await Future<void>.delayed(Duration.zero);
    expect(signals, 1);
    now = now.add(const Duration(seconds: 2));
    changes.add([ConnectivityResult.mobile, ConnectivityResult.vpn]);
    changes.add([ConnectivityResult.vpn, ConnectivityResult.mobile]);
    await Future<void>.delayed(Duration.zero);
    expect(signals, 2);
    changes.add([ConnectivityResult.none]);
    changes.add([ConnectivityResult.wifi]);
    await Future<void>.delayed(Duration.zero);
    expect(signals, 3);
    await sub.cancel();
    expect(changes.hasListener, isFalse);
    unawaited(changes.close());
  }, timeout: const Timeout(Duration(seconds: 12)));

  testWidgets('real lifecycle resume reaches the active relay probe and disposal stops it', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final host = FakeHost();
    final backend = TrafficRelayBackend(host);
    var now = DateTime.utc(2026);
    final container = ProviderContainer(
      overrides: [
        relayBackendProvider.overrideWithValue(backend),
        networkKicksProvider.overrideWithValue(networkKicks(now: () => now)),
      ],
    );
    const target = HostRef.relay('mac');
    container.read(activeHostProvider.notifier).select(target);
    final subscription = container.listen(hostLinkProvider(target), (_, _) {});
    final link = container.read(hostLinkProvider(target))!;
    try {
      final opening = link.open();
      for (var i = 0; i < 16 && link.currentClient == null; i++) {
        await tester.pump(const Duration(milliseconds: 1));
      }
      expect(link.currentClient, isNotNull);
      await opening;
      host.meter.reset();
      for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
        tester.binding.handleAppLifecycleStateChanged(state);
        await tester.pump();
      }
      now = now.add(const Duration(minutes: 30));
      expect(host.meter.count('probe harness.transport.describe'), 0);
      for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
        tester.binding.handleAppLifecycleStateChanged(state);
        await tester.pump();
      }
      expect(host.meter.count('probe harness.transport.describe'), 1);
      // No fake-time health interval elapsed, and only wall time advanced.
      await tester.runAsync(link.close);
      host.meter.reset();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(host.meter.count('probe harness.transport.describe'), 0);
    } finally {
      subscription.close();
      container.dispose();
      for (final client in backend.clients) {
        await tester.runAsync(client.close);
      }
      await tester.pump();
    }
  });
}
