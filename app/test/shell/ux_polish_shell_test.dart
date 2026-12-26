import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'golden_harness.dart';

Future<ProviderContainer> _pumpShell(WidgetTester tester, {bool animations = false}) async {
  SharedPreferences.setMockInitialValues({});
  FlutterSecureStorage.setMockInitialValues({});
  usePhoneSurface(tester);
  await tester.pumpWidget(
    goldenApp(
      animations: animations,
      home: HomeShell(chatBuilder: (_) => const SizedBox.expand(child: Center(child: Text('chat-body')))),
      brightness: Brightness.light,
      overrides: [
        localRuntimeProvider.overrideWith(
          () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
        ),
        settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 500));
  return ProviderScope.containerOf(tester.element(find.byType(HomeShell)));
}

final _toast = find.byKey(const ValueKey('home-tab-title'));

void main() {
  for (final animations in [false, true]) {
    testWidgets('五页连续切换不显示浮动页名 (animations=$animations)', (tester) async {
      final c = await _pumpShell(tester, animations: animations);
      for (final tab in [...HomeTab.values, HomeTab.companion]) {
        c.read(homeTabProvider.notifier).select(tab);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 200));
        expect(c.read(homeTabProvider), tab);
        expect(_toast, findsNothing);
        expect(find.byKey(ValueKey('home-bottom-${tab.id}')), findsOneWidget);
      }
    });
  }
}
