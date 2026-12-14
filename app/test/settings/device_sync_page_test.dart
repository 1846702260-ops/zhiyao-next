import 'dart:convert';

import 'package:dsh_app/state/private_memory.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/settings/private_memory_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import '../shell/golden_harness.dart';

void main() {
  testWidgets('device login, opt-in and local theme application', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(750, 2200);
    addTearDown(tester.view.reset);
    final settings = FakeSettings(const AppSettings(loaded: true, themeMode: ThemeMode.light));
    final requests = <String>[];
    await http.runWithClient(
      () async {
        await tester.pumpWidget(
          goldenApp(
            home: const PrivateMemoryPage(draft: 'chat-canary'),
            brightness: Brightness.light,
            overrides: [settingsProvider.overrideWith(() => settings)],
          ),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('设备同步（PocketBase）'));
        await tester.pumpAndSettle();
        final fields = find.byType(TextField);
        expect(fields, findsNWidgets(3));
        await tester.enterText(fields.at(0), 'https://test.invalid');
        await tester.enterText(fields.at(1), 'a@example.org');
        await tester.enterText(fields.at(2), 'synthetic');
        await tester.tap(find.text('登录'));
        await tester.pumpAndSettle();
        expect(requests, ['/api/collections/endpoints/auth-with-password']);
        expect(await PrivateMemory.contextFor('host', 'chat-canary'), '');
        expect(requests.length, 1);
        await tester.tap(find.text('浅色与深色主题'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('应用深色主题'));
        await tester.pumpAndSettle();
        expect(settings.state.themeMode, ThemeMode.dark);
        await tester.tap(find.text('长期记忆'));
        await tester.pumpAndSettle();
        expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
        expect(tester.takeException(), isNull);
      },
      () => MockClient((request) async {
        requests.add(request.url.path);
        expect(request.body, isNot(contains('chat-canary')));
        final data = switch (request.url.path) {
          '/api/collections/endpoints/auth-with-password' => {
            'token': 'synthetic',
            'record': {'role': 'device'},
          },
          '/api/zy/access' => {'state': 'authorized', 'notes': true, 'prefs': true},
          '/api/collections/items/records' => {
            'items': [
              if (request.url.queryParameters['filter']!.startsWith('seq>0'))
                {'slot': 'theme', 'value': 'dark', 'seq': 1, 'rev': 1, 'removed': false},
            ],
          },
          _ => throw StateError('unexpected request'),
        };
        return http.Response(jsonEncode(data), 200);
      }),
    );
  });
}
