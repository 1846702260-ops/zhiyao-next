// Real Flutter UI -> actual isolated native B26 bridge -> readback. This
// fixture accepts only an explicit loopback synthetic lab. Ordinary test runs
// skip it; never supply a production Host or credential.
import 'dart:io';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';

Future<void> waitFor(WidgetTester tester, Finder finder, {String? description}) async {
  for (var attempt = 0; attempt < 150; attempt++) {
    await tester.pump(const Duration(milliseconds: 100));
    if (finder.evaluate().isNotEmpty) return;
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
  }
  fail(description ?? 'Expected real native result to appear');
}

void main() {
  testWidgets(
    'real isolated native manual Goal UI creates once and reads native goal by ID without model approval',
    (t) async {
      usePhoneView(t);
      SharedPreferences.setMockInitialValues({});
      final base = Uri.parse(Platform.environment['ZY_B26_TEST_BASE']!);
      expect(base.host, '127.0.0.1');
      expect(base.scheme, 'http');
      final original = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = original);
      final client = (await t.runAsync(
        () => DshClient.connect(
          launchUrl: base
              .replace(path: '/', queryParameters: {'token': Platform.environment['ZY_B26_TEST_TOKEN']!})
              .toString(),
        ),
      ))!;
      addTearDown(client.close);
      final api = ZyLifeApi(client);
      final known = 'Synthetic B26 Flutter receipt ${DateTime.now().microsecondsSinceEpoch}';
      final before = (await t.runAsync(api.listGoals))!;
      expect(before.items.any((g) => g.title == known), false);
      await t.pumpWidget(
        testApp(
          const GoalsPage(),
          overrides: [
            activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          ],
        ),
      );
      final field = find.byKey(const ValueKey('home-goals-title'));
      final create = find.byKey(const ValueKey('home-goals-create'));
      await waitFor(t, field);
      // The catalog may make the create form visible one frame before the
      // independently loaded native list settles. Let the original native
      // snapshot finish before performing real coordinate taps.
      final container = ProviderScope.containerOf(t.element(find.byType(GoalsPage)));
      for (var i = 0; i < 150 && container.read(zyGoalsProvider).isLoading; i++) {
        await t.pump(const Duration(milliseconds: 100));
        await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
      }
      expect(container.read(zyGoalsProvider).hasValue, isTrue);
      expect(container.read(zyGoalsProvider).value!.items.map((g) => g.id), containsAll(before.items.map((g) => g.id)));
      Future<void> tapCreate() async {
        await t.ensureVisible(create);
        await t.pump(const Duration(milliseconds: 350));
        expect(create.hitTestable(), findsOneWidget);
        expect(t.widget<ButtonStyleButton>(create).onPressed, isNotNull);
        await t.tap(create);
        await t.pump(const Duration(milliseconds: 350));
      }

      // Empty creation stays a local validation. No model or native mutation.
      expect(t.widget<TextField>(field).controller!.text, isEmpty);
      await tapCreate();
      expect(t.widget<TextField>(field).decoration!.errorText, '请输入目标标题');
      await t.enterText(field, known);
      await t.pump(const Duration(milliseconds: 400));
      await tapCreate();
      await waitFor(t, find.text('已创建目标'), description: 'actual HTTP create and getGoal verification');
      final after = (await t.runAsync(api.listGoals))!;
      final matches = after.items.where((g) => g.title == known).toList();
      expect(matches, hasLength(1));
      final readback = (await t.runAsync(() => api.getGoal(matches.single.id)))!;
      expect(readback.id, matches.single.id);
      expect(readback.title, known);
      expect(readback.sourceKind, 'manual');
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
      await t.runAsync(client.close);
      await t.pump(const Duration(seconds: 26));
    },
    skip: Platform.environment['ZY_B26_TEST_BASE'] == null,
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
