import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/shell_skin_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'golden_harness.dart';

const _size = Size(390, 844);
const _safeBottom = 34.0;

void _phoneSurface(WidgetTester tester) {
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = _size * 2;
  tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: _safeBottom * 2);
  tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: _safeBottom * 2);
  addTearDown(tester.view.reset);
}

Future<void> _pumpShell(WidgetTester tester) async {
  _phoneSurface(tester);
  await tester.pumpWidget(
    goldenApp(
      home: const HomeShell(),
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
  await tester.pump(const Duration(milliseconds: 400));
}

Finder get _composer => find.byKey(const ValueKey('companion-composer'));

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('左抽屉无页面导航行且宽度为 80% 屏宽', (tester) async {
    await _pumpShell(tester);
    await tester.dragFrom(const Offset(12, 420), const Offset(240, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));

    final drawer = find.byKey(const ValueKey('home-left-drawer'));
    expect(drawer.hitTestable(), findsOneWidget);
    expect(tester.getSize(drawer).width, closeTo(_size.width * 0.8, 0.5));
    for (final tab in HomeTab.values) {
      expect(find.byKey(ValueKey('home-tab-${tab.id}')), findsNothing);
    }
  });

  testWidgets('输入框贴紧底栏，底栏贴住屏幕底部', (tester) async {
    await _pumpShell(tester);
    final bar = tester.getRect(find.byKey(const ValueKey('home-bottom-slot')));
    final composer = tester.getRect(_composer);
    expect(bar.bottom, closeTo(_size.height, 0.1), reason: '底栏槽位应贴住屏幕底部');
    expect(bar.height, closeTo(_safeBottom + 52, 0.1));
    final gap = bar.top - composer.bottom;
    expect(gap, inInclusiveRange(0, 8), reason: '输入框应贴紧底栏，当前间距 $gap');
  });

  for (final skin in ShellSkin.values) {
    testWidgets('${skin.name}: 键盘升降时输入框单向前进、收起后不回弹', (tester) async {
      await _pumpShell(tester);
      if (skin == ShellSkin.glass) {
        final container = ProviderScope.containerOf(tester.element(find.byType(HomeShell)));
        await container.read(shellSkinProvider.notifier).select(ShellSkin.glass);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 50));
      }
      final slot = find.byKey(const ValueKey('home-bottom-slot'));
      final slotHeight = tester.getSize(slot).height;
      final restBottom = tester.getRect(_composer).bottom;

      Future<double> inset(int logical) async {
        tester.view.viewInsets = FakeViewPadding(bottom: logical * 2.0);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 40));
        // 槽位高度与贴底位置在键盘整个开合过程中保持不变。
        expect(tester.getSize(slot).height, closeTo(slotHeight, 0.1));
        expect(tester.getRect(slot).bottom, closeTo(_size.height, 0.1));
        return tester.getRect(_composer).bottom;
      }

      // 打开：60（尚未超过底栏高度，输入框留在原位）→120 → 300。
      final open60 = await inset(60);
      final open120 = await inset(120);
      final open300 = await inset(300);
      expect(open60, closeTo(restBottom, 0.5), reason: '键盘还没高过底栏时输入框不应移动');
      expect(open120, lessThanOrEqualTo(open60));
      expect(open300, lessThan(open120));

      // 收起：300 → 120 → 60 → 0，逐级回落，最终回到静止位置且不再回弹。
      final close120 = await inset(120);
      final close60 = await inset(60);
      final closed = await inset(0);
      expect(close120, greaterThanOrEqualTo(open300));
      expect(close60, greaterThanOrEqualTo(close120));
      expect(closed, greaterThanOrEqualTo(close60));
      expect(open120, closeTo(close120, 0.1));
      expect(open60, closeTo(close60, 0.1));
      expect(closed, closeTo(restBottom, 0.1), reason: '键盘收起后输入框必须回到静止位置，不再回弹');
      await tester.pump(const Duration(milliseconds: 300));
      expect(tester.getRect(_composer).bottom, closeTo(restBottom, 0.1));
    });
  }

  testWidgets('工作页输入框也贴紧底栏且键盘收起不回弹', (tester) async {
    await _pumpShell(tester);
    await tester.tap(find.byKey(const ValueKey('home-bottom-chat')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final composer = find.byType(Composer).hitTestable();
    expect(composer, findsOneWidget);
    final slot = find.byKey(const ValueKey('home-bottom-slot'));
    final slotHeight = tester.getSize(slot).height;
    final rest = tester.getRect(composer).bottom;
    final gap = tester.getRect(slot).top - rest;
    expect(gap, inInclusiveRange(0, 8), reason: '工作页输入框应贴紧底栏，当前间距 $gap');

    Future<double> inset(int logical) async {
      tester.view.viewInsets = FakeViewPadding(bottom: logical * 2.0);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 40));
      expect(tester.getSize(slot).height, closeTo(slotHeight, 0.1));
      return tester.getRect(composer).bottom;
    }

    final open60 = await inset(60);
    final open300 = await inset(300);
    final close60 = await inset(60);
    final closed = await inset(0);
    expect(open60, closeTo(rest, 1.0));
    expect(open300, lessThanOrEqualTo(open60));
    expect(close60, closeTo(rest, 1.0));
    expect(closed, closeTo(rest, 0.1));
  });
}
