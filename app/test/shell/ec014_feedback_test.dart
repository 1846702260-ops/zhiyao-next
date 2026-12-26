import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/shell_skin_state.dart';
import 'package:dsh_app/state/text_selection_guard.dart';
import 'package:dsh_app/ui/chat/widgets/message_selection.dart';
import 'package:dsh_app/ui/common/guarded_selectable_text.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/common/progressive_blur.dart';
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

class _FixedTab extends HomeTabController {
  _FixedTab(this.initial);
  final HomeTab initial;

  @override
  HomeTab build() => initial;
}

Future<void> _pumpShell(
  WidgetTester tester, {
  Widget Function(VoidCallback openDrawer)? chatBuilder,
  HomeTab? tab,
}) async {
  _phoneSurface(tester);
  await tester.pumpWidget(
    goldenApp(
      home: HomeShell(chatBuilder: chatBuilder),
      brightness: Brightness.light,
      overrides: [
        localRuntimeProvider.overrideWith(
          () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
        ),
        settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
        if (tab != null) homeTabProvider.overrideWith(() => _FixedTab(tab)),
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

Finder get _composer => find.byKey(const ValueKey('companion-composer'));

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    TextSelectionGuard.reset();
  });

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

  testWidgets('聊天上下渐变覆盖状态栏和底栏，保留输入框上方的过渡', (tester) async {
    await _pumpShell(tester);
    final edges = find.descendant(
      of: find.byKey(const ValueKey('companion-home-page')),
      matching: find.byType(ProgressiveBlur),
    );
    Finder edge(AxisDirection direction) =>
        edges.evaluate().where((e) => (e.widget as ProgressiveBlur).direction == direction)
            .map((e) => find.byWidget(e.widget)).single;
    final top = tester.getRect(edge(AxisDirection.up));
    final bottom = tester.getRect(edge(AxisDirection.down));
    expect(top.top, 0);
    expect(top.bottom, greaterThan(tester.getRect(find.byKey(const ValueKey('companion-drawer-open'))).bottom));
    expect(bottom.top, lessThan(tester.getRect(_composer).top));
    expect(bottom.bottom, _size.height);
  });

  testWidgets('输入框贴紧底栏，底栏贴住屏幕底部', (tester) async {
    await _pumpShell(tester);
    final bar = tester.getRect(find.byKey(const ValueKey('home-bottom-slot')));
    final composer = tester.getRect(_composer);
    expect(bar.bottom, closeTo(_size.height, 0.1), reason: '底栏槽位应贴住屏幕底部');
    expect(bar.height, closeTo(_safeBottom - 12 + 52, 0.1));
    final tab = tester.getCenter(find.byKey(const ValueKey('home-bottom-companion')));
    expect(_size.height - tab.dy, closeTo(47, 0.1));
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

  testWidgets('抽屉触发分区：左侧 80% 右滑开左抽屉，右侧 20% 左滑开右抽屉', (tester) async {
    await _pumpShell(tester);
    final brand = find.byKey(const ValueKey('brand'));
    final panel = find.byKey(const ValueKey('companion-right-drawer'));

    // 左侧 80% 内右滑（x=250）→ 左抽屉展开。
    await tester.dragFrom(const Offset(250, 420), const Offset(210, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(brand, findsOneWidget, reason: '左侧 80% 右滑应打开左抽屉');
    await tester.tapAt(const Offset(380, 400));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(brand, findsNothing);

    // 右侧 20%（x>=312）右滑 → 不打开左抽屉。
    await tester.dragFrom(const Offset(340, 420), const Offset(200, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(brand, findsNothing, reason: '右侧 20% 右滑不应触发左抽屉');

    // 右侧 20% 左滑（x=340）→ 聊天右抽屉展开。
    await tester.dragFrom(const Offset(340, 420), const Offset(-140, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(panel.hitTestable(), findsOneWidget, reason: '右侧 20% 左滑应打开右抽屉');
    await tester.tapAt(const Offset(20, 420));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(panel.hitTestable(), findsNothing);

    // 左侧 80% 内左滑（x=250）→ 不打开右抽屉。
    await tester.dragFrom(const Offset(250, 420), const Offset(-160, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(panel.hitTestable(), findsNothing, reason: '左侧 80% 左滑不应触发右抽屉');
    expect(brand, findsNothing);
  });

  testWidgets('左抽屉筛选标签自动换行，全部完整显示在 80% 抽屉内', (tester) async {
    await _pumpShell(tester);
    await tester.dragFrom(const Offset(12, 420), const Offset(220, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    final drawer = tester.getRect(find.byKey(const ValueKey('home-left-drawer')));
    final rects = <Rect>[];
    for (final f in ['pending', 'unread', 'owner', 'zhiyao', 'unknown']) {
      final source = find.byKey(ValueKey('drawer-source-filter-$f'));
      final target = source.evaluate().isNotEmpty ? source : find.byKey(ValueKey('drawer-filter-halo-$f'));
      expect(target, findsOneWidget, reason: '筛选标签 $f 应存在');
      final r = tester.getRect(target);
      expect(r.left, greaterThanOrEqualTo(drawer.left + 8), reason: '$f 不应贴出左边界');
      expect(r.right, lessThanOrEqualTo(drawer.right - 8), reason: '$f 不应被右边界裁切');
      rects.add(r);
    }
    // 来源筛选四个标签必须全部在屏内；允许自动换行但不可重叠。
    final sourceRects = [
      for (final f in ['all', 'owner', 'zhiyao', 'unknown'])
        tester.getRect(find.byKey(ValueKey('drawer-source-filter-$f'))),
    ];
    for (var i = 0; i < sourceRects.length; i++) {
      expect(sourceRects[i].right, lessThanOrEqualTo(drawer.right - 8), reason: '来源标签 $i 被裁切');
      for (var j = i + 1; j < sourceRects.length; j++) {
        expect(sourceRects[i].overlaps(sourceRects[j]), isFalse, reason: '来源标签 $i 与 $j 重叠');
      }
    }
    expect(tester.takeException(), isNull);
  });

  testWidgets('选中可复制文字时左右滑不触发抽屉（原生 SelectableText）', (tester) async {
    await _pumpShell(
      tester,
      tab: HomeTab.chat,
      chatBuilder: (_) => const Scaffold(
        backgroundColor: Colors.transparent,
        body: Align(
          alignment: Alignment.topLeft,
          child: Padding(
            padding: EdgeInsets.all(40),
            child: GuardedSelectableText('这段文字可以被长按选择并复制，选中后左右滑不能拉出抽屉。'),
          ),
        ),
      ),
    );
    final text = find.textContaining('这段文字可以被长按选择');
    final rect = tester.getRect(text);
    await tester.longPressAt(Offset(rect.left + 60, rect.top + 12));
    await tester.pumpAndSettle();
    expect(TextSelectionGuard.active, isTrue, reason: '长按选字后应进入选择状态');

    // 左侧 80% 右滑本会开左抽屉；选择文字期间必须禁止。
    await tester.dragFrom(const Offset(120, 420), const Offset(180, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const ValueKey('brand')), findsNothing, reason: '选字期间右滑不得拉出左抽屉');

    // 右侧 20% 左滑本会开右抽屉；选择文字期间同样禁止。
    await tester.dragFrom(const Offset(340, 420), const Offset(-150, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const ValueKey('quick-panel-plugins')).hitTestable(), findsNothing,
        reason: '选字期间左滑不得拉出右抽屉');
  });

  testWidgets('选中可复制文字时左右滑不触发抽屉（MessageSelection）', (tester) async {
    await _pumpShell(
      tester,
      tab: HomeTab.chat,
      chatBuilder: (_) => Scaffold(
        backgroundColor: Colors.transparent,
        body: Align(
          alignment: Alignment.topLeft,
          child: Padding(
            padding: const EdgeInsets.all(40),
            child: MessageSelection(
              text: '消息正文可以选择复制，选中后左右滑不能拉出抽屉。',
              child: const Text('消息正文可以选择复制，选中后左右滑不能拉出抽屉。'),
            ),
          ),
        ),
      ),
    );
    final text = find.textContaining('消息正文可以选择复制');
    final rect = tester.getRect(text);
    await tester.longPressAt(Offset(rect.left + 60, rect.top + 12));
    await tester.pumpAndSettle();
    expect(TextSelectionGuard.active, isTrue, reason: 'MessageSelection 选中文字后应进入选择状态');
    await tester.dragFrom(const Offset(120, 420), const Offset(180, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const ValueKey('brand')), findsNothing, reason: '选字期间右滑不得拉出左抽屉');
  });
}
