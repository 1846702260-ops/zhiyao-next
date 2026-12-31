import 'dart:convert';

import 'package:dsh_app/remote/cloud/cloud_host_link.dart';
import 'package:dsh_app/remote/secret_store.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/remote/cloud_host_form.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../shell/golden_harness.dart';

const _sample = CloudHostConfig(id: 'cloud-1', name: '云主机', domain: 'dsh.example.com', port: 443, path: '/zy/');

class _FakeCloudConnector {
  final calls = <({Uri baseUri, String token, String hostHeader})>[];
  final failNext = <Object>[];
  final clients = <DshClient>[];

  Future<DshClient> call({required Uri baseUri, required String token, required String hostHeader}) async {
    calls.add((baseUri: baseUri, token: token, hostHeader: hostHeader));
    if (failNext.isNotEmpty) throw failNext.removeAt(0);
    final client = DshClient(DshConnection(Uri.parse('http://127.0.0.1:9')));
    clients.add(client);
    return client;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('CloudHostConfig', () {
    test('json round-trip, baseUri, hostHeader and connectionKey', () {
      expect(CloudHostConfig.fromJson(jsonDecode(jsonEncode(_sample.toJson()))), _sample);
      expect(_sample.baseUri.toString(), 'https://dsh.example.com/zy/');
      expect(_sample.hostHeader, 'dsh.example.com');
      final custom = _sample.copyWith(port: 8443);
      expect(custom.baseUri.toString(), 'https://dsh.example.com:8443/zy/');
      expect(custom.hostHeader, 'dsh.example.com:8443');
      expect(custom.connectionKey, isNot(_sample.connectionKey));
      expect(_sample.copyWith(name: '新名字').connectionKey, _sample.connectionKey);
      expect(_sample.copyWith(path: '/other/').connectionKey, isNot(_sample.connectionKey));
      expect(_sample.copyWith(domain: 'other.example.com').connectionKey, isNot(_sample.connectionKey));
      expect(CloudHostConfig.fromJson({'id': 'cloud-x', 'domain': 'a.example.com', 'port': 0}), isNotNull);
      expect(CloudHostConfig.fromJson({'id': 'cloud-x', 'domain': 'a.example.com'})!.port, 443);
      expect(CloudHostConfig.fromJson({'id': 'cloud-x', 'domain': 'a.example.com'})!.path, '/');
      expect(CloudHostConfig.fromJson({'id': '', 'domain': 'a.example.com'}), isNull);
      expect(CloudHostConfig.fromJson({'id': 'cloud-x'}), isNull);
      expect(CloudHostConfig.newId(), matches(RegExp(r'^cloud-[0-9a-f]{16}$')));
      expect(CloudHostConfig.tokenKey('cloud-x'), 'cloud.cloud-x.token');
      // Config never carries the token.
      expect(jsonEncode(_sample.toJson()), isNot(contains('token')));
    });
  });

  group('CloudHostLink', () {
    test('empty token fails as a non-retryable login error', () async {
      final link = CloudHostLink(config: _sample, loadToken: () async => null, retryFirstOpen: false);
      await expectLater(
        link.open(),
        throwsA(isA<HostLinkError>().having((e) => e.kind, 'kind', HostLinkErrorKind.loginFailed)),
      );
      expect(link.status.phase, HostLinkPhase.failed);
      expect(link.status.error!.retryable, isFalse);
      await link.close();
    });

    test('connects with the entered domain, path, port and trusted-host header', () async {
      final connector = _FakeCloudConnector();
      final link = CloudHostLink(
        config: _sample.copyWith(port: 8443),
        loadToken: () async => ' synthetic-token ',
        connectClient: connector.call,
        retryFirstOpen: false,
      );
      final client = await link.open();
      expect(connector.calls, hasLength(1));
      expect(connector.calls.single.baseUri.toString(), 'https://dsh.example.com:8443/zy/');
      expect(connector.calls.single.token, 'synthetic-token');
      expect(connector.calls.single.hostHeader, 'dsh.example.com:8443');
      expect(identical(client, link.currentClient), isTrue);
      expect(link.status.phase, HostLinkPhase.connected);
      await link.close();
      expect(link.status.phase, HostLinkPhase.idle);
      await expectLater(link.open(), throwsA(isA<StateError>()));
    });

    test('maps status codes to distinct, actionable errors', () async {
      final connector = _FakeCloudConnector();
      Future<HostLinkError> failWith(Object error) async {
        connector.failNext.add(error);
        final link = CloudHostLink(
          config: _sample,
          loadToken: () async => 'token',
          connectClient: connector.call,
          retryFirstOpen: false,
        );
        try {
          await link.open();
          fail('should fail');
        } on HostLinkError catch (e) {
          return e;
        } finally {
          await link.close();
        }
      }

      final unauthorized = await failWith(const DshHttpException(401, 'unauthorized'));
      expect(unauthorized.kind, HostLinkErrorKind.loginFailed);
      expect(unauthorized.retryable, isFalse);

      final forbidden = await failWith(const DshHttpException(403, 'forbidden'));
      expect(forbidden.kind, HostLinkErrorKind.authFailed);
      expect(forbidden.retryable, isFalse);

      final redirect = await failWith(const DshHttpException(302, 'login redirect carried no dsh-auth cookie'));
      expect(redirect.kind, HostLinkErrorKind.loginFailed);
      expect(redirect.retryable, isFalse);

      final protocol = await failWith(const DshProtocolException('login redirect carried no dsh-auth cookie'));
      expect(protocol.kind, HostLinkErrorKind.loginFailed);
      expect(protocol.retryable, isFalse);

      final serverError = await failWith(const DshHttpException(503, 'unavailable'));
      expect(serverError.kind, HostLinkErrorKind.unreachable);
      expect(serverError.retryable, isTrue);

      final transport = await failWith(const DshTransportException('timeout'));
      expect(transport.kind, HostLinkErrorKind.unreachable);
      expect(transport.retryable, isTrue);
    });

    test('in-place rename updates config without reconnecting', () async {
      final connector = _FakeCloudConnector();
      final link = CloudHostLink(
        config: _sample,
        loadToken: () async => 'token',
        connectClient: connector.call,
        retryFirstOpen: false,
      );
      await link.open();
      link.updateConfig(_sample.copyWith(name: '改名'));
      expect(link.config.name, '改名');
      expect(link.config.connectionKey, _sample.connectionKey);
      expect(connector.calls, hasLength(1));
      await link.close();
    });
  });

  group('HostsController cloud hosts', () {
    late MemorySecretStore secrets;

    ProviderContainer container() {
      final c = ProviderContainer(overrides: [secretStoreProvider.overrideWithValue(secrets)]);
      addTearDown(c.dispose);
      return c;
    }

    setUp(() {
      SharedPreferences.setMockInitialValues({});
      secrets = MemorySecretStore();
    });

    test('saves configs in prefs and tokens only in secure storage', () async {
      final c = container();
      await c.read(hostsProvider.notifier).ready;
      final ok = await c.read(hostsProvider.notifier).saveCloud(_sample, token: 'synthetic-token');
      expect(ok, isTrue);
      expect(c.read(hostsProvider).cloud, [_sample]);
      expect(await c.read(hostsProvider.notifier).loadCloudToken('cloud-1'), 'synthetic-token');
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(HostsController.cloudPrefsKey)!;
      expect(raw, contains('dsh.example.com'));
      expect(raw, isNot(contains('synthetic-token')));
      expect(secrets.values[CloudHostConfig.tokenKey('cloud-1')], 'synthetic-token');
    });

    test('editing updates without clearing the stored token; removing cleans both', () async {
      final c = container();
      await c.read(hostsProvider.notifier).ready;
      await c.read(hostsProvider.notifier).saveCloud(_sample, token: 'synthetic-token');
      final renamed = _sample.copyWith(name: '改名');
      await c.read(hostsProvider.notifier).saveCloud(renamed);
      expect(c.read(hostsProvider).cloud.single, renamed);
      expect(await c.read(hostsProvider.notifier).loadCloudToken('cloud-1'), 'synthetic-token');

      c.read(activeHostProvider.notifier).select(const HostRef.cloud('cloud-1'));
      expect(c.read(activeHostProvider), const HostRef.cloud('cloud-1'));
      await c.read(hostsProvider.notifier).removeCloud('cloud-1');
      expect(c.read(hostsProvider).cloud, isEmpty);
      expect(await c.read(hostsProvider.notifier).loadCloudToken('cloud-1'), isNull);
      expect(c.read(activeHostProvider), HostRef.local);
      expect((await SharedPreferences.getInstance()).getString(HostsController.cloudPrefsKey), '[]');
    });

    test('HostRef.cloud round-trips and keeps existing kinds', () {
      expect(HostRef.decode(const HostRef.cloud('cloud-1').encode()), const HostRef.cloud('cloud-1'));
      expect(HostRef.ssh('ssh-1').kind, HostKind.ssh);
      expect(HostRef.relay('r1').kind, HostKind.relay);
      expect(HostRef.local.kind, HostKind.local);
    });
  });

  group('CloudHostFormPage', () {
    Future<ProviderContainer> pump(WidgetTester tester, {CloudHostConfig? existing}) async {
      usePhoneSurface(tester);
      SharedPreferences.setMockInitialValues({
        if (existing != null) HostsController.cloudPrefsKey: jsonEncode([existing.toJson()]),
      });
      final secrets = MemorySecretStore({if (existing != null) CloudHostConfig.tokenKey(existing.id): 'saved-token'});
      await tester.pumpWidget(
        goldenApp(
          brightness: Brightness.light,
          overrides: [secretStoreProvider.overrideWithValue(secrets)],
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => Navigator.of(context).push<void>(
                  MaterialPageRoute(
                    builder: (_) =>
                        existing == null ? const CloudHostFormPage() : CloudHostFormPage(existing: existing),
                  ),
                ),
                child: const Text('Open cloud host'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Open cloud host'));
      await tester.pumpAndSettle();
      return ProviderScope.containerOf(tester.element(find.byType(CloudHostFormPage)));
    }

    testWidgets('validates domain, path and token before saving', (tester) async {
      final container = await pump(tester);
      await tester.tap(find.widgetWithText(FilledButton, '保存'));
      await tester.pumpAndSettle();
      expect(find.text('请填写域名'), findsOneWidget);
      expect(find.text('请填写启动令牌'), findsOneWidget);
      expect(container.read(hostsProvider).cloud, isEmpty);

      final domain = find.byType(TextField).at(1);
      await tester.enterText(domain, 'https://dsh.example.com/path');
      await tester.tap(find.widgetWithText(FilledButton, '保存'));
      await tester.pumpAndSettle();
      expect(find.textContaining('只填域名'), findsOneWidget);
      expect(container.read(hostsProvider).cloud, isEmpty);
    });

    testWidgets('adds a cloud host and keeps the token out of preferences', (tester) async {
      final container = await pump(tester);
      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), '我的云主机');
      await tester.enterText(fields.at(1), 'Dsh.Example.com');
      await tester.enterText(fields.at(2), '/zy/');
      await tester.enterText(fields.at(3), '8443');
      await tester.enterText(fields.at(4), 'synthetic-token');
      await tester.tap(find.widgetWithText(FilledButton, '保存'));
      await tester.pumpAndSettle();
      final saved = container.read(hostsProvider).cloud.single;
      expect(saved.name, '我的云主机');
      expect(saved.domain, 'dsh.example.com');
      expect(saved.path, '/zy/');
      expect(saved.port, 8443);
      expect(await container.read(hostsProvider.notifier).loadCloudToken(saved.id), 'synthetic-token');
      final raw = (await SharedPreferences.getInstance()).getString(HostsController.cloudPrefsKey)!;
      expect(raw, isNot(contains('synthetic-token')));
    });

    testWidgets('editing keeps the saved token when the field is left blank', (tester) async {
      final container = await pump(tester, existing: _sample);
      await tester.enterText(find.byType(TextField).at(0), '改名后的云主机');
      await tester.tap(find.widgetWithText(FilledButton, '保存'));
      await tester.pumpAndSettle();
      final saved = container.read(hostsProvider).cloud.single;
      expect(saved.name, '改名后的云主机');
      expect(saved.domain, 'dsh.example.com');
      expect(await container.read(hostsProvider.notifier).loadCloudToken(_sample.id), 'saved-token');
    });
  });
}
