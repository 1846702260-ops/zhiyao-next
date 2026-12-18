// EC0.9 UX polish: switching 总览 / 聊天 / 工作 briefly shows the current
// page name under the pet. It is an overlay that takes no layout, never
// intercepts taps, replaces its text at once on rapid switches, and fades
// away after ~1.7 s.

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

String _toastText(WidgetTester tester) => tester
    .widget<RichText>(find.descendant(of: _toast, matching: find.byType(RichText)))
    .text
    .toPlainText();

void main() {
  testWidgets('switching pages shows the page name, takes no layout/taps, and disappears after ~1.7 s', (tester) async {
    final c = await _pumpShell(tester);
    expect(_toast, findsNothing);

    c.read(homeTabProvider.notifier).select(HomeTab.overview);
    await tester.pump();
    await tester.pump();
    expect(_toast, findsOneWidget);
    expect(_toastText(tester), '总览');
    expect(_toast.hitTestable(), findsNothing, reason: 'ignore pointer overlay');
    final toastRect = tester.getRect(_toast);
    expect(toastRect.center.dx, closeTo(390 / 2, 1));
    expect(toastRect.top, greaterThanOrEqualTo(32 + 48));

    // Switching to Work keeps the chat body where it was, before and after the toast.
    c.read(homeTabProvider.notifier).select(HomeTab.chat);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(_toast, findsOneWidget);
    expect(_toastText(tester), '工作');
    final before = tester.getRect(find.text('chat-body'));
    await tester.pump(const Duration(milliseconds: 1400));
    expect(_toast, findsOneWidget, reason: 'still inside the 1.5–2 s window');
    await tester.pump(const Duration(milliseconds: 400));
    expect(_toast, findsNothing);
    expect(tester.getRect(find.text('chat-body')), before);
    expect(tester.takeException(), isNull);
  });

  testWidgets('rapid switches replace the text without stacking and restart the timer', (tester) async {
    final c = await _pumpShell(tester);
    c.read(homeTabProvider.notifier).select(HomeTab.overview);
    await tester.pump();
    await tester.pump();
    expect(_toastText(tester), '总览');

    await tester.pump(const Duration(milliseconds: 900));
    c.read(homeTabProvider.notifier).select(HomeTab.companion);
    await tester.pump();
    await tester.pump();
    expect(find.descendant(of: _toast, matching: find.byType(RichText)), findsOneWidget);
    expect(_toastText(tester), '聊天');
    await tester.pump(const Duration(milliseconds: 1000));
    expect(_toast, findsOneWidget, reason: 'the new page gets its own full turn');
    expect(_toastText(tester), '聊天');

    c.read(homeTabProvider.notifier).select(HomeTab.chat);
    await tester.pump();
    await tester.pump();
    expect(_toastText(tester), '工作');
    await tester.pump(const Duration(milliseconds: 1700));
    await tester.pump();
    expect(_toast, findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('with motion enabled it fades out before leaving the tree', (tester) async {
    final c = await _pumpShell(tester, animations: true);
    c.read(homeTabProvider.notifier).select(HomeTab.overview);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(_toast, findsOneWidget);
    expect(_toastText(tester), '总览');

    await tester.pump(const Duration(milliseconds: 1700));
    await tester.pump();
    expect(_toast, findsOneWidget, reason: 'fade in progress');
    final fade = tester.widget<AnimatedOpacity>(
      find.ancestor(of: _toast, matching: find.byType(AnimatedOpacity)).first,
    );
    expect(fade.opacity, 0);
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 1));
    expect(_toast, findsNothing);
    expect(tester.takeException(), isNull);
  });
}
