// 三页骨架、镜像抽屉与按起点分流的手势。
//
// 这些用例只钉住这一轮的行为边界：默认停在对话、抽屉里点得到三页、左右边缘
// 各开各的抽屉、中间横滑只换相邻页且首尾循环、抽屉开着不翻页、两侧等宽。

import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/quick_panel_state.dart';
import 'package:dsh_app/state/hermes_settings.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:dsh_app/ui/overview/overview_page.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_destination.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_filter_bar.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/shell/quick_pills.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:dsh_app/feel/feel.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import 'golden_harness.dart';

class _FakeQuick extends QuickPanelController {
  _FakeQuick(this.initial);

  final QuickPanelPrefs initial;

  @override
  QuickPanelPrefs build() => initial;
}

Future<VoidCallback> _pumpShell(
  WidgetTester tester, {
  bool animations = false,
  Brightness brightness = Brightness.light,
  Size size = const Size(390, 844),
  double top = 59,
  double bottom = 34,
  List<dynamic> overrides = const [],
  VoidCallback? onChatInit,
}) async {
  VoidCallback? opener;
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = size * 2;
  tester.view.padding = FakeViewPadding(top: top * 2, bottom: bottom * 2);
  tester.view.viewPadding = FakeViewPadding(top: top * 2, bottom: bottom * 2);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    goldenApp(
      animations: animations,
      home: HomeShell(
        chatBuilder: (open) {
          onChatInit?.call();
          opener = open;
          return const SizedBox.expand(child: Center(child: Text('chat-body')));
        },
      ),
      brightness: brightness,
      overrides: [
        localRuntimeProvider.overrideWith(
          () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
        ),
        settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
        ...overrides.cast(),
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
  ProviderScope.containerOf(
    tester.element(find.byType(HomeShell)),
    listen: false,
  ).read(homeTabProvider.notifier).select(HomeTab.chat);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 500));
  await tester.pump();
  return opener!;
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  for (final reduced in [false, true]) {
    testWidgets('drawer, resume and keyboard respect reduced motion=$reduced', (tester) async {
      final open = await _pumpShell(tester, animations: !reduced);
      final work = find.text('chat-body', skipOffstage: false);
      final start = tester.getTopLeft(work).dx;
      open();
      await tester.pump();
      if (!reduced) {
        await tester.pump(const Duration(milliseconds: 54));
        expect(find.text('chat-body').hitTestable(), findsNothing);
      }
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('home-tab-overview')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 40));
      final middle = tester.getTopLeft(work).dx - start;
      debugPrint('drawer frame 40ms reduced=$reduced dx=$middle');
      expect(middle, reduced ? closeTo(-390, 0.1) : inExclusiveRange(-390, 0));
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
      for (final stage in [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(stage);
      }
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      tester.view.viewInsets = const FakeViewPadding(bottom: 440);
      await tester.pump();
      await tester.dragFrom(const Offset(130, 270), const Offset(135, 0));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 40));
      final resumed = tester.getTopLeft(work).dx - start;
      debugPrint('resumed frame 40ms reduced=$reduced dx=$resumed');
      expect(resumed, reduced ? closeTo(0, 0.1) : inExclusiveRange(-390, 0));
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
      expect(tester.getTopLeft(work).dx, closeTo(start, 0.1));
    });
  }

  testWidgets('rapid reversal continues from the visible frame', (tester) async {
    await _pumpShell(tester, animations: true);
    double x() => tester.getTopLeft(find.text('chat-body', skipOffstage: false)).dx;
    final start = x();
    final first = await tester.startGesture(const Offset(250, 400));
    await first.moveBy(const Offset(-110, 0));
    await tester.pump();
    await first.up();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    final before = x();
    final second = await tester.startGesture(const Offset(130, 420));
    await second.moveBy(const Offset(55, 0));
    await tester.pump();
    final after = x();
    debugPrint('reversal dx before=${before - start} after=${after - start} delta=${after - before}');
    await second.up();
    await tester.pumpAndSettle();
    expect(after - before, closeTo(55, 1));
    expect(x(), closeTo(start, 1));
  });

  testWidgets('one tick per page change and none on rebound, vertical drag or reselection', (tester) async {
    final open = await _pumpShell(tester);
    const channel = MethodChannel('dsh/feel');
    final ticks = <Object?>[];
    Feel.debugReset(native: true);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'haptic') ticks.add(call.arguments);
      return null;
    });
    addTearDown(() {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
      Feel.debugReset();
    });
    expect(find.byKey(const ValueKey('bottom-tab-chat')), findsNothing);
    open();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('home-tab-chat')));
    await tester.pumpAndSettle();
    await tester.dragFrom(const Offset(190, 410), const Offset(0, -120));
    final gesture = await tester.startGesture(const Offset(175, 410));
    await gesture.moveBy(const Offset(-39, 0));
    await tester.pump(const Duration(milliseconds: 200));
    expect(ticks, isEmpty);
    await gesture.up();
    await tester.pumpAndSettle();
    expect(ticks, isEmpty);
    expect(find.text('chat-body').hitTestable(), findsOneWidget);
    await tester.dragFrom(const Offset(200, 410), const Offset(-150, 0));
    await tester.pumpAndSettle();
    expect(ticks, ['tick']);
    open();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('home-tab-companion')));
    await tester.pumpAndSettle();
    expect(ticks, ['tick', 'tick']);
  });

  for (final mode in Brightness.values) {
    testWidgets('320pt large text drawer filters and panel barrier $mode', (tester) async {
      tester.platformDispatcher.textScaleFactorTestValue = 1.35;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      final open = await _pumpShell(tester, size: const Size(320, 844), brightness: mode);
      open();
      await tester.pumpAndSettle();
      final filters = find.byType(DrawerFilterBar);
      final x = tester.getTopLeft(filters).dx;
      final running = find.descendant(of: filters, matching: find.text('运行中')).first;
      final origin = tester.getCenter(running);
      final drag = await tester.startGesture(origin);
      for (var i = 0; i < 22; i++) {
        await drag.moveBy(const Offset(-7, 0));
        await tester.pump(const Duration(milliseconds: 16));
      }
      await drag.up();
      await tester.pumpAndSettle();
      final unread = find.descendant(of: filters, matching: find.textContaining('未读')).first;
      expect(unread.hitTestable(), findsOneWidget);
      expect(tester.getTopRight(unread).dx, lessThan(tester.getTopRight(filters).dx));
      expect(tester.getTopLeft(filters).dx, closeTo(x, 0.1));
      await tester.dragFrom(const Offset(170, 500), const Offset(-230, 0));
      await tester.pumpAndSettle();
      final right = await tester.startGesture(const Offset(314, 450));
      await right.moveBy(const Offset(-115, 0));
      await tester.pump();
      expect(find.text('chat-body').hitTestable(), findsNothing);
      await right.moveBy(const Offset(-120, 0));
      await right.up();
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('quick-panel-plugins')).hitTestable(), findsOneWidget);
      expect(find.text('chat-body').hitTestable(), findsNothing);
    });
  }

  testWidgets('默认停在对话；抽屉里点得到三页，切页不重建对话', (tester) async {
    var inits = 0;
    final open = await _pumpShellFor(tester, () => inits++);
    await tester.pumpAndSettle();

    expect(find.byType(MuseChat).hitTestable(), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('companion-drawer-open')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('home-tab-chat')));
    await tester.pumpAndSettle();
    expect(find.text('chat-body').hitTestable(), findsOneWidget);
    expect(find.byKey(const ValueKey('overview-page')).hitTestable(), findsNothing);

    open();
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('home-tab-overview')).hitTestable(), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('home-tab-overview')));
    await tester.pumpAndSettle();
    expect(find.byType(OverviewPage).hitTestable(), findsOneWidget);
    expect(find.text('chat-body').hitTestable(), findsNothing);
    expect(inits, 1, reason: '切页只换下标，不重建对话');

    open();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('home-tab-companion')));
    await tester.pumpAndSettle();
    expect(find.byType(MuseChat).hitTestable(), findsOneWidget);
    expect(inits, 1);
  });

  testWidgets('聊天与工作各用各的抽屉，保留聊天草稿和三页导航', (tester) async {
    var clients = 0;
    final open = await _pumpShell(
      tester,
      overrides: [
        hermesClientProvider.overrideWithValue(() {
          clients++;
          throw StateError('Opening a panel cannot connect Hermes');
        }),
      ],
    );
    Finder key(String name) => find.byKey(ValueKey(name));
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(key('quick-panel-plugins').hitTestable(), findsOneWidget);
    await tester.tapAt(const Offset(30, 420));
    await tester.pumpAndSettle();

    open();
    await tester.pumpAndSettle();
    await tester.tap(key('home-tab-companion'));
    await tester.pumpAndSettle();
    final composer = key('companion-composer');
    expect(tester.widget(composer), isA<Composer>());
    final editor = find.descendant(of: composer, matching: find.byType(TextField));
    await tester.enterText(editor, '聊天草稿');
    await tester.pumpAndSettle();

    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(key('companion-right-drawer').hitTestable(), findsOneWidget);
    expect(key('muse-route').hitTestable(), findsOneWidget);
    expect(key('muse-chat-model').hitTestable(), findsOneWidget);
    expect(key('quick-panel-plugins').hitTestable(), findsNothing);
    await tester.tapAt(const Offset(20, 420));
    await tester.pumpAndSettle();

    await tester.dragFrom(const Offset(12, 420), const Offset(220, 0));
    await tester.pumpAndSettle();
    expect(key('companion-left-drawer').hitTestable(), findsOneWidget);
    expect(key('brand').hitTestable(), findsNothing);
    expect(tester.getSize(key('companion-left-drawer')).width, closeTo(390 / 2 + 125 / 2, 1));
    await tester.tap(key('home-tab-chat'));
    await tester.pumpAndSettle();
    expect(key('companion-left-drawer').hitTestable(), findsNothing);
    expect(find.text('chat-body').hitTestable(), findsOneWidget);

    await tester.dragFrom(const Offset(150, 420), const Offset(170, 0));
    await tester.pumpAndSettle();
    expect(composer.hitTestable(), findsOneWidget);
    expect(tester.widget<TextField>(editor).controller!.text, '聊天草稿');
    expect(clients, 0);
  });

  testWidgets('左边缘右滑开抽屉，右边缘左滑开快捷入口，中间横滑只翻页', (tester) async {
    await _pumpShell(tester);

    // 左边缘：抽屉。
    await tester.dragFrom(const Offset(12, 420), const Offset(220, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand')).hitTestable(), findsOneWidget);
    expect(find.byType(OverviewPage).hitTestable(), findsNothing, reason: '边缘手势不翻页');

    // 同一根手指推回去。
    await tester.dragFrom(const Offset(300, 420), const Offset(-260, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand')).hitTestable(), findsNothing);

    // 右边缘：快捷入口。
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('quick-panel-plugins')).hitTestable(), findsOneWidget);
    await tester.dragFrom(const Offset(100, 420), const Offset(260, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('quick-panel-plugins')).hitTestable(), findsNothing);

    final work = find.text('chat-body');
    final overview = find.byType(OverviewPage);
    final chat = find.byType(MuseChat);
    for (final target in [overview, chat, work]) {
      await tester.dragFrom(const Offset(250, 420), const Offset(-170, 0));
      await tester.pumpAndSettle();
      expect(target.hitTestable(), findsOneWidget);
    }
    for (final target in [chat, overview, work]) {
      await tester.dragFrom(const Offset(150, 420), const Offset(170, 0));
      await tester.pumpAndSettle();
      expect(target.hitTestable(), findsOneWidget);
    }
  });

  testWidgets('抽屉开着时中间横滑不翻页', (tester) async {
    final open = await _pumpShell(tester);
    open();
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand')).hitTestable(), findsOneWidget);

    await tester.dragFrom(const Offset(250, 500), const Offset(-170, 0));
    await tester.pumpAndSettle();
    expect(find.byType(OverviewPage).hitTestable(), findsNothing);
    expect(find.byType(MuseChat).hitTestable(), findsNothing);
  });

  testWidgets('两侧抽屉等宽，内沿落在灵动岛两沿（390×844，岛宽 125）', (tester) async {
    final open = await _pumpShell(tester);
    open();
    await tester.pumpAndSettle();
    final left = tester.getRect(find.byKey(const ValueKey('brand')));
    expect(left.width, closeTo(195 + 62.5, 1.5), reason: '内沿落在岛右沿');

    await tester.tapAt(const Offset(380, 200));
    await tester.pumpAndSettle();
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    final row = tester.getRect(find.byKey(const ValueKey('quick-panel-plugins')));
    // 面板内沿在 390 - 257.5 = 132.5；行的点按区再内缩 10。
    expect(row.left, closeTo(132.5 + 10, 2));
  });

  testWidgets('没有灵动岛（顶部 32）时用对称比例降级', (tester) async {
    final open = await _pumpShell(tester, top: 32, bottom: 24);
    open();
    await tester.pumpAndSettle();
    final brand = tester.getRect(find.byKey(const ValueKey('brand')));
    // 0.62 × 390 = 241.8，再抬到内容需要的 244：没有岛时用对称比例。
    expect(brand.width, closeTo(244, 1.5));
  });

  testWidgets('快捷胶囊空态：不直接显示添加按钮', (tester) async {
    await tester.pumpWidget(
      goldenApp(
        home: const _PillsHost(),
        brightness: Brightness.light,
        overrides: [quickPanelProvider.overrideWith(() => _FakeQuick(const QuickPanelPrefs(items: [])))],
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('quick-pills-add')), findsNothing);
    expect(find.byKey(const ValueKey('quick-pill-plugins')), findsNothing);
  });

  testWidgets('快捷胶囊：有入口时逐颗列出，顺序与设置一致', (tester) async {
    await tester.pumpWidget(
      goldenApp(
        home: const _PillsHost(),
        brightness: Brightness.light,
        overrides: [
          quickPanelProvider.overrideWith(
            () => _FakeQuick(const QuickPanelPrefs(items: [DrawerDestination.settings, DrawerDestination.plugins])),
          ),
        ],
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('quick-pill-settings')), findsOneWidget);
    expect(find.byKey(const ValueKey('quick-pill-plugins')), findsOneWidget);
    expect(
      tester.getRect(find.byKey(const ValueKey('quick-pill-settings'))).left <
          tester.getRect(find.byKey(const ValueKey('quick-pill-plugins'))).left,
      isTrue,
    );
    expect(find.byKey(const ValueKey('quick-pills-add')), findsNothing);
  });
}

/// Shell with a probe chat that counts its own inits.
Future<VoidCallback> _pumpShellFor(WidgetTester tester, VoidCallback onInit) async {
  VoidCallback? opener;
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(390 * 2, 844 * 2);
  tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    goldenApp(
      home: HomeShell(
        chatBuilder: (open) {
          opener = open;
          return _CountingChat(onInit: onInit);
        },
      ),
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
  await tester.pump(const Duration(milliseconds: 300));
  return opener!;
}

class _CountingChat extends StatefulWidget {
  const _CountingChat({required this.onInit});
  final VoidCallback onInit;
  @override
  State<_CountingChat> createState() => _CountingChatState();
}

class _CountingChatState extends State<_CountingChat> {
  @override
  void initState() {
    super.initState();
    widget.onInit();
  }

  @override
  Widget build(BuildContext context) => const SizedBox.expand(child: Center(child: Text('chat-body')));
}

class _PillsHost extends StatelessWidget {
  const _PillsHost();

  @override
  Widget build(BuildContext context) => const Scaffold(
    body: Center(
      child: SizedBox(width: 320, child: QuickPillsBar(onOpen: _ignore)),
    ),
  );
}

void _ignore(DrawerDestination _) {}
