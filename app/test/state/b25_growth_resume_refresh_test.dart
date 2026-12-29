import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../chat/support/session_sync_host.dart' show RealSyncHttp, waitSync;
import '../phone/support.dart' show FixedActiveHost;
import '../zy_life/fake_zy_host.dart' show sampleFeedItem;

class _ConnectionSlot extends Notifier<AsyncValue<HostConnection?>> {
  _ConnectionSlot(this.initial);
  final HostConnection initial;
  @override
  AsyncValue<HostConnection?> build() => AsyncData(initial);
  void publish(HostConnection connection) => state = AsyncData(connection);
}

void main() {
  test('retaining same-host refresh keeps geometry, switched host carries no old rows or error values', () {
    final original = AsyncData(
      ZyLifeListState<ZyFeedItem>(
        items: [ZyFeedItem.tryParse(sampleFeedItem())!],
        loadedHost: const HostRef.ssh('A'),
        nextCursor: 'secret-a-cursor',
      ),
    );
    // Test Riverpod's retained previous-data representation without changing the production provider.
    // ignore: invalid_use_of_internal_member
    final loading = const AsyncLoading<ZyLifeListState<ZyFeedItem>>().copyWithPrevious(original);
    expect(zyLifeVisibleList(loading, const HostRef.ssh('A')).value?.items.length, 1);
    final switched = zyLifeVisibleList(loading, const HostRef.ssh('B'));
    expect(switched.isLoading, true);
    expect(switched.hasValue, false);
    final error = AsyncError<ZyLifeListState<ZyFeedItem>>(
      StateError('fixture disconnected'),
      StackTrace.empty,
      // ignore: invalid_use_of_internal_member
    ).copyWithPrevious(original);
    final switchedError = zyLifeVisibleList(error, const HostRef.ssh('B'));
    expect(switchedError.hasError, true);
    expect(switchedError.hasValue, false);
  });
  TestWidgetsFlutterBinding.ensureInitialized();

  test('loopback HTTP + WS: cosmetic HostConnection republish has zero reads; ready recovery refreshes once', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final host = await FakeDsh.start();
      final calls = <String, int>{};
      host.customOwnerHttp = (req) async {
        final path = req.uri.path;
        if (!path.startsWith(zyLifeRoot)) return false;
        final route = path.substring(zyLifeRoot.length);
        calls.update(route, (n) => n + 1, ifAbsent: () => 1);
        final payload = switch (route) {
          '/catalog' => {
            'contract': 'zy-life/1',
            'capabilities': ['feed-items', 'ideas', 'goals'],
          },
          '/feed/items' => {
            'items': [sampleFeedItem(id: 'feed-${calls[route]}')],
            'nextCursor': null,
          },
          '/ideas' || '/goals' => {'items': [], 'nextCursor': null},
          _ => throw StateError('unexpected read route $route'),
        };
        expect(req.method, 'GET');
        req.response.headers.contentType = ContentType.json;
        req.response.write(jsonEncode({'v': 1, ...payload}));
        await req.response.close();
        return true;
      };
      final client = await DshClient.connect(
        baseUri: host.baseUri,
        token: FakeDsh.token,
        muxOptions: const MuxOptions(retryCaps: [Duration(milliseconds: 10)]),
      );
      final slot = NotifierProvider<_ConnectionSlot, AsyncValue<HostConnection?>>(
        () => _ConnectionSlot(HostConnection(client: client, isLocal: true, name: 'synthetic-1')),
      );
      final container = ProviderContainer(
        overrides: [
          activeHostProvider.overrideWith(() => FixedActiveHost(HostRef.local)),
          activeConnectionProvider.overrideWith((ref) => ref.watch(slot)),
        ],
      );
      final subscriptions = [
        container.listen(zyFeedProvider, (_, _) {}),
        container.listen(zyIdeasProvider, (_, _) {}),
        container.listen(zyGoalsProvider, (_, _) {}),
      ];
      try {
        await Future.wait([
          container.read(zyFeedProvider.future),
          container.read(zyIdeasProvider.future),
          container.read(zyGoalsProvider.future),
        ]);
        expect(calls, {'/catalog': 1, '/feed/items': 1, '/ideas': 1, '/goals': 1});
        final original = container.read(zyLifeApiProvider);
        container.read(slot.notifier).publish(HostConnection(client: client, isLocal: true, name: 'renamed'));
        await Future.wait([
          container.read(zyFeedProvider.future),
          container.read(zyIdeasProvider.future),
          container.read(zyGoalsProvider.future),
        ]);
        expect(container.read(zyLifeApiProvider), same(original));
        expect(calls, {'/catalog': 1, '/feed/items': 1, '/ideas': 1, '/goals': 1});
        final generation = client.mux.generation;
        await host.sockets.last.ws.close(1001, 'synthetic resume');
        await waitSync(
          () => client.mux.state == DshConnectionState.connected && !identical(client.mux.generation, generation),
          'reconnected websocket',
        );
        await waitSync(
          () => calls['/catalog'] == 2 && calls['/feed/items'] == 2 && calls['/ideas'] == 2 && calls['/goals'] == 2,
          'one fresh list read per page',
        );
        final page = await container.read(zyFeedProvider.future);
        expect(page.items.single.id, 'feed-2');
        expect(page.loadedHost, HostRef.local);
        expect(container.read(zyFeedProvider.notifier).loadedApiIsCurrent, true);
        expect(calls.values, everyElement(2));
        debugPrint('B25_PERF actual HTTP/WS: first=4 cosmetic=0 realReady=4, newest page verified');
      } finally {
        for (final subscription in subscriptions) {
          subscription.close();
        }
        container.dispose();
        await client.close();
        await host.close();
      }
    }, RealSyncHttp());
  });
}
