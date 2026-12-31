import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/remote/cloud/cloud_host_link.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('button retires one frozen login, deduplicates taps and rejects a late client after host switch', () async {
    SharedPreferences.setMockInitialValues({
      HostsController.cloudPrefsKey: jsonEncode([
        for (final id in ['one', 'two']) CloudHostConfig(id: id, name: id, domain: 'example.org').toJson(),
      ]),
    });
    const host = HostRef.cloud('one');
    const other = HostRef.cloud('two');
    final stalled = Completer<DshClient>();
    final first = Completer<void>();
    final opens = <String>[];
    DshClient client() => DshClient(DshConnection(Uri.parse('http://127.0.0.1:9')));
    final container = ProviderContainer(
      overrides: [
        hostLinkProvider.overrideWith((ref, target) {
          final link = CloudHostLink(
            config: CloudHostConfig(id: target.id, name: 'test', domain: 'example.org'),
            loadToken: () async => 'synthetic',
            retryFirstOpen: false,
            connectClient: ({required baseUri, required token, required hostHeader}) async {
              opens.add(target.id);
              if (opens.length == 1) {
                first.complete();
                return stalled.future;
              }
              return client();
            },
          );
          ref.onDispose(() => unawaited(link.close()));
          return link;
        }),
      ],
    );
    addTearDown(container.dispose);
    final selection = container.read(activeHostProvider.notifier);
    selection.select(host);
    final sub = container.listen(activeConnectionProvider, (_, _) {});
    addTearDown(sub.close);
    await first.future.timeout(const Duration(seconds: 2));
    for (var i = 0; i < 3; i++) {
      container.read(remoteConnectionProvider(host).notifier).retry();
    }
    await container.pump();
    final current = await container.read(remoteConnectionProvider(host).future).timeout(const Duration(seconds: 2));
    expect(current?.hostId, host.id);
    expect(container.read(activeHostProvider), host);
    expect(opens, ['one', 'one']);
    selection.select(other);
    await container.pump();
    final switched = await container.read(remoteConnectionProvider(other).future);
    final stale = client();
    final closed = stale.mux.states.firstWhere((state) => state == DshConnectionState.closed);
    stalled.complete(stale);
    await closed.timeout(const Duration(seconds: 2));
    await container.pump();
    expect(container.read(activeConnectionProvider).value?.client, same(switched!.client));
    expect(opens, ['one', 'one', 'two']);
  });
}
