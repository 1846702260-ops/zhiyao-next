import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/companion/hermes_endpoint.dart';
import 'package:dsh_app/state/companion_agent_state.dart';
import 'package:dsh_app/state/hermes_settings.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/voice_state.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart';
import 'package:dsh_app/ui/settings/hermes_dialog.dart';
import 'package:dsh_app/ui/settings/hermes_chat_model_dialog.dart';
import 'package:dsh_app/voice/voice_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../pets/support.dart' as pets;

http.Response reply(int id) => http.Response.bytes(
  utf8.encode(
    ': keepalive\n\nevent: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"回复$id"}\n\n'
    'data: {"type":"response.completed","response":{"id":"resp_$id","status":"completed"}}\n\n',
  ),
  200,
  headers: {'content-type': 'text/event-stream; charset=utf-8'},
);

void main() {
  test('reject insecure or ambiguous origins, redirects, auth failures and interrupted streams', () async {
    for (final address in [
      'http://a.invalid',
      'https://a.invalid/path',
      'https://a.invalid?x',
      'https://a.invalid#x',
      'https://u@a.invalid',
      'https://a.invalid:65536',
      'https://a.invalid/../',
    ]) {
      expect(() => HermesEndpoint(address, 'fake'), throwsA(HermesFailure.config));
    }
    final endpoint = HermesEndpoint('https://a.invalid', 'fake');
    for (final code in [307, 401, 403, 500, 200, 0]) {
      var count = 0;
      final client = MockClient((r) async {
        count++;
        expect(r.followRedirects, isFalse);
        if (code == 0) throw const SocketException('test');
        return http.Response('', code, headers: {'location': 'https://b.invalid', 'content-type': 'text/event-stream'});
      });
      await expectLater(
        endpoint.send(client, 'new', null, (_) {}),
        throwsA(switch (code) {
          401 || 403 => HermesFailure.auth,
          0 || 200 => HermesFailure.offline,
          _ => HermesFailure.protocol,
        }),
      );
      expect(count, 1);
    }
  });

  Map<String, Object?> model(String id, String root, String? parent, {String owner = 'hermes'}) => {
    'object': 'model',
    'id': id,
    'root': root,
    'parent': parent,
    'owned_by': owner,
  };
  final defaultModel = model('hermes-agent', 'hermes-agent', null);
  final allowedModel = model('chat-free', 'configured-upstream', 'hermes-agent');
  final unrelated = model('provider-global', 'provider-global', null, owner: 'third-party');
  http.Response catalog(List<Map<String, Object?>> rows) =>
      http.Response(jsonEncode({'object': 'list', 'data': rows}), 200, headers: {'content-type': 'application/json'});

  test('model discovery only returns authorized aliases and never follows redirects', () async {
    final endpoint = HermesEndpoint('https://lab.invalid', 'synthetic');
    final result = await endpoint.modelRoutes(
      MockClient((r) async {
        expect(r.method, 'GET');
        expect(r.url.toString(), 'https://lab.invalid/v1/models');
        expect(r.followRedirects, isFalse);
        expect(r.headers['Authorization'], 'Bearer synthetic');
        return catalog([defaultModel, allowedModel, unrelated, model('bad id', 'x', 'hermes-agent')]);
      }),
    );
    expect(result, ['chat-free']);
    expect(await endpoint.modelRoutes(MockClient((_) async => catalog([defaultModel]))), isEmpty);
    await expectLater(
      endpoint.modelRoutes(MockClient((_) async => http.Response('', 307))),
      throwsA(HermesFailure.protocol),
    );
    await expectLater(
      endpoint.modelRoutes(MockClient((_) async => http.Response('', 403))),
      throwsA(HermesFailure.auth),
    );
  });

  testWidgets('choose a Hermes route, retain context, and block stale selection before POST', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'companion_mode': 'light'});
    FlutterSecureStorage.setMockInitialValues({});
    final pack = pets.diskPack('spark');
    await pets.warmSheets(tester, pack);
    final calls = <Object>[];
    var available = true;
    var counter = 0;
    final harness = ChatHarness(
      session: 'work',
      extra: [
        ...pets.petOverrides(pack: pack, clock: pets.TestClock()),
        voiceCapabilitiesProvider.overrideWith((ref) async => VoiceCapabilities.none),
        hermesClientProvider.overrideWithValue(
          () => MockClient((r) async {
            if (r.method == 'GET') {
              calls.add('GET');
              return catalog([defaultModel, if (available) allowedModel, unrelated]);
            }
            calls.add(jsonDecode(r.body));
            return reply(++counter);
          }),
        ),
      ],
    );
    await tester.pumpWidget(testApp(const Scaffold(body: CompanionHomePage()), overrides: harness.overrides));
    final context = tester.element(find.byType(CompanionHomePage));
    final scope = ProviderScope.containerOf(context, listen: false);
    await tester.pumpAndSettle();
    final endpoint = HermesEndpoint('https://lab.invalid', 'synthetic');
    await scope.read(hermesProvider.notifier).save(endpoint);
    scope.read(homeTabProvider.notifier).select(HomeTab.companion);
    await tester.pumpAndSettle();
    expect(calls, isEmpty);

    Future<void> pumpAsync() async {
      for (var i = 0; i < 8; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 8)));
        await tester.pump(const Duration(milliseconds: 40));
      }
    }

    final editor = find.descendant(
      of: find.byKey(const ValueKey('companion-composer')),
      matching: find.byType(TextField),
    );
    Future<void> send(String text) async {
      await tester.enterText(editor, text);
      await tester.pump(const Duration(milliseconds: 250));
      await tester.tap(find.bySemanticsLabel('发送'));
      await pumpAsync();
    }

    await send('default turn');
    expect(calls, [
      {'input': 'default turn', 'stream': true, 'store': true},
    ]);

    showHermesChatModelDialog(context, endpoint);
    await pumpAsync();
    expect(find.byKey(const ValueKey('hermes-model-route-provider-global')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('hermes-model-route-chat-free')));
    await tester.pumpAndSettle();
    await send('selected turn');
    expect(calls.skip(1).toList(), [
      'GET',
      'GET',
      {'input': 'selected turn', 'stream': true, 'store': true, 'previous_response_id': 'resp_1', 'model': 'chat-free'},
    ]);
    expect(harness.controllers, isEmpty);
    available = false;
    await send('keep this draft');
    expect(calls.length, 5);
    expect(calls.last, 'GET');
    expect(tester.widget<TextField>(editor).controller!.text, 'keep this draft');
    expect(find.textContaining('草稿未发送'), findsOneWidget);

    showHermesChatModelDialog(context, endpoint);
    await pumpAsync();
    await tester.tap(find.byKey(const ValueKey('hermes-model-default')));
    await tester.pumpAndSettle();
    await send('use default again');
    expect(calls.last, {'input': 'use default again', 'stream': true, 'store': true, 'previous_response_id': 'resp_2'});
    expect(scope.read(hermesChatModelProvider), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Hermes only on explicit sends, isolated continuation, no DSH fallback, disable restores chat', (
    tester,
  ) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'companion_mode': 'light'});
    FlutterSecureStorage.setMockInitialValues({});
    final pack = pets.diskPack('spark');
    await pets.warmSheets(tester, pack);
    final bodies = <Map<String, dynamic>>[];
    final harness = ChatHarness(
      session: 'work',
      extra: [
        ...pets.petOverrides(pack: pack, clock: pets.TestClock()),
        voiceCapabilitiesProvider.overrideWith((ref) async => VoiceCapabilities.none),
        hermesClientProvider.overrideWithValue(
          () => MockClient((r) async {
            final changed = bodies.length >= 3;
            expect(
              r.url.toString(),
              changed ? 'https://other.invalid/v1/responses' : 'https://lab.invalid/v1/responses',
            );
            expect(r.headers['Authorization'], changed ? 'Bearer replacement' : 'Bearer synthetic');
            bodies.add(jsonDecode(r.body) as Map<String, dynamic>);
            if (bodies.length == 3) throw const SocketException('offline');
            if (bodies.length == 5) return http.Response('', 403);
            return reply(bodies.length);
          }),
        ),
      ],
    );
    await tester.pumpWidget(testApp(const Scaffold(body: CompanionHomePage()), overrides: harness.overrides));
    final context = tester.element(find.byType(CompanionHomePage));
    final scope = ProviderScope.containerOf(context, listen: false);
    final tabs = scope.read(homeTabProvider.notifier);
    final editor = find.descendant(
      of: find.byKey(const ValueKey('companion-composer')),
      matching: find.byType(TextField),
    );
    Future<void> frames() async {
      await pumpFrames(tester, 12);
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pump();
    }

    Future<void> configure(String host, String key) async {
      showHermesSettings(context);
      await frames();
      final field = find.byKey(const ValueKey('hermes-secret'));
      await tester.enterText(field, 'discard');
      await tester.enterText(find.byKey(const ValueKey('hermes-address')), host);
      expect(tester.widget<TextField>(field).controller!.text, isEmpty);
      await tester.enterText(field, key);
      await tester.tap(find.byKey(const ValueKey('hermes-enable')));
      await frames();
    }

    Future<void> send(String line) async {
      await tester.enterText(editor, line);
      await pumpFrames(tester);
      final button = find.descendant(
        of: find.byKey(const ValueKey('companion-composer')),
        matching: find.bySemanticsLabel('发送'),
      );
      expect(button, findsOneWidget, reason: line);
      expect(scope.read(homeTabProvider), HomeTab.companion);
      await tester.tap(button);
      await frames();
      for (var i = 0; i < 30 && find.byType(LinearProgressIndicator).evaluate().isNotEmpty; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10)));
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(find.byType(LinearProgressIndicator), findsNothing, reason: line);
    }

    await frames();
    await configure('https://lab.invalid', 'synthetic');
    tabs.select(HomeTab.companion);
    await frames();
    expect(bodies, isEmpty);
    await send('first');
    expect(bodies, hasLength(1));
    expect(find.text('回复1'), findsOneWidget);
    tabs.select(HomeTab.chat);
    await frames();
    tabs.select(HomeTab.companion);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await frames();
    expect(bodies, hasLength(1));
    await send('second');
    expect(bodies, [
      {'input': 'first', 'stream': true, 'store': true},
      {'input': 'second', 'stream': true, 'store': true, 'previous_response_id': 'resp_1'},
    ]);
    await send('offline');
    await frames();
    expect(find.textContaining('连接中断'), findsOneWidget);
    expect(bodies, hasLength(3));
    await configure('https://other.invalid', 'replacement');
    expect(find.text('回复1'), findsNothing);
    expect(find.text('offline'), findsNothing);
    await send('fresh');
    expect(bodies.last, {'input': 'fresh', 'stream': true, 'store': true});
    await send('denied');
    expect(find.textContaining('拒绝访问'), findsOneWidget);
    expect(scope.exists(companionAgentProvider), isFalse);
    expect(harness.controllers, isEmpty);
    showHermesSettings(context);
    await frames();
    await tester.tap(find.byKey(const ValueKey('hermes-disable')));
    await frames();
    expect(scope.read(hermesProvider).value, isNull);
    expect(find.text('知遥'), findsOneWidget);
    expect(find.text('回复4'), findsNothing);
    expect(bodies, hasLength(5));
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
