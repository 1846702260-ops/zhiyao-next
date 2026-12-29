// EC0.14 five-page shell: 聊天 / 工作 / 动态 / 点子 / 目标.
//
// Pinned boundaries: default lands on Chat with the full pet, the bottom bar
// switches all pages without rebuilding them, the left drawer is shared by all
// pages while the right drawer stays exclusive to Chat and Work, and a middle
// horizontal swipe no longer switches pages.

import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/hermes_settings.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_drawer_row.dart';
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/features/schedules_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'golden_harness.dart';

class _FakeTab extends HomeTabController {
  _FakeTab(this.initial);

  final HomeTab initial;

  @override
  HomeTab build() => initial;
}

Future<VoidCallback> _pumpShell(
  WidgetTester tester, {
  HomeTab? startTab,
  Brightness brightness = Brightness.light,
  Size size = const Size(390, 844),
  double top = 59,
  double bottom = 34,
  List<dynamic> overrides = const [],
}) async {
  VoidCallback? opener;
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = size * 2;
  tester.view.padding = FakeViewPadding(top: top * 2, bottom: bottom * 2);
  tester.view.viewPadding = FakeViewPadding(top: top * 2, bottom: bottom * 2);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    goldenApp(
      animations: false,
      home: HomeShell(
        chatBuilder: (open) {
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
        if (startTab != null) homeTabProvider.overrideWith(() => _FakeTab(startTab)),
        ...overrides.cast(),
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
  return opener!;
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  testWidgets('底栏拖动只移动高亮，松开选最后一项，取消保留原页', (tester) async {
    await _pumpShell(tester);
    Offset center(String name) => tester.getCenter(find.byKey(ValueKey(name)));
    final drag = await tester.startGesture(center('home-bottom-companion'));
    for (final id in ['chat', 'feed', 'goals', 'ideas']) {
      final position = center('home-bottom-$id');
      await drag.moveTo(position);
      await tester.pumpAndSettle();
      expect(center('home-tab-indicator').dx, closeTo(position.dx, .1));
      expect(find.byType(MuseChat).hitTestable(), findsOneWidget);
    }
    await drag.up();
    await tester.pumpAndSettle();
    expect(find.byType(IdeasPage).hitTestable(), findsOneWidget);
    final back = await tester.startGesture(center('home-bottom-ideas'));
    await back.moveTo(center('home-bottom-chat'));
    await tester.pumpAndSettle();
    await back.cancel();
    await tester.pumpAndSettle();
    expect(find.byType(IdeasPage).hitTestable(), findsOneWidget);
    expect(center('home-tab-indicator').dx, closeTo(center('home-bottom-ideas').dx, .1));
  });

  testWidgets('默认聊天；底栏切五页不重建，左抽屉仍可选页', (tester) async {
    await _pumpShell(tester);
    Finder key(String name) => find.byKey(ValueKey(name));

    expect(find.byType(MuseChat).hitTestable(), findsOneWidget);
    expect(key('home-bottom-bar').hitTestable(), findsOneWidget);
    for (final tab in HomeTab.values) {
      expect(key('home-bottom-${tab.id}').hitTestable(), findsOneWidget);
    }
    expect(find.text('chat-body').hitTestable(), findsNothing);

    await tester.tap(key('home-bottom-chat'));
    await tester.pumpAndSettle();
    expect(find.text('chat-body').hitTestable(), findsOneWidget);
    expect(find.byType(MuseChat).hitTestable(), findsNothing);

    await tester.tap(key('home-bottom-companion'));
    await tester.pumpAndSettle();
    final left = tester.getRect(key('companion-drawer-open'));
    final right = tester.getRect(key('companion-panel-open'));
    for (final (tab, page) in [
      ('feed', FeedPage),
      ('ideas', IdeasPage),
      ('goals', GoalsPage),
    ]) {
      await tester.tap(key('home-bottom-$tab'));
      await tester.pumpAndSettle();
      expect(find.byType(page).hitTestable(), findsOneWidget);
      expect(tester.getRect(key('home-$tab-menu')),left);
      // The growth settings action occupies the rightmost header slot in
      // B25; refresh is immediately beside it, with the same touch geometry.
      final settings = key('home-$tab-growth-settings');
      final refresh = key('home-$tab-refresh');
      expect(settings.hitTestable(), findsOneWidget);
      expect(refresh.hitTestable(), findsOneWidget);
      expect(tester.getRect(settings), right);
      expect(tester.getRect(refresh), right.translate(-right.width, 0));
      expect(find.byType(MuseChat).hitTestable(), findsNothing);
    }
    await tester.tap(key('home-bottom-companion'));
    await tester.pumpAndSettle();
    expect(find.byType(MuseChat).hitTestable(), findsOneWidget);
    await tester.tap(key('companion-drawer-open'));
    await tester.pumpAndSettle();
    expect(key('brand'), findsOneWidget);
    expect(find.byType(CompanionDrawerRow), findsNothing);
    // 左抽屉不再包含页面导航行（主人反馈删除）；切页只走底栏。
    expect(key('home-tab-feed'), findsNothing);
    expect(key('home-tab-companion'), findsNothing);
    expect(key('home-tab-chat'), findsNothing);
  });

  testWidgets('中间横滑不翻页；左抽屉全局可用，右抽屉只属于聊天与工作', (tester) async {
    await _pumpShell(tester, startTab: HomeTab.feed);
    Finder key(String name) => find.byKey(ValueKey(name));

    await tester.dragFrom(const Offset(250, 420), const Offset(-170, 0));
    await tester.pumpAndSettle();
    expect(find.byType(FeedPage).hitTestable(), findsOneWidget, reason: '中间横滑不再翻页');
    expect(ProviderScope.containerOf(tester.element(find.byType(HomeShell))).read(homeTabProvider), HomeTab.feed);

    // 动态页没有右抽屉。
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(key('quick-panel-plugins').hitTestable(), findsNothing);
    expect(key('companion-right-drawer').hitTestable(), findsNothing);

    // 左边缘全局都能拉出会话抽屉。
    await tester.dragFrom(const Offset(12, 420), const Offset(220, 0));
    await tester.pumpAndSettle();
    expect(key('brand'), findsOneWidget);
    await tester.tapAt(const Offset(380, 200));
    await tester.pumpAndSettle();
    expect(key('brand'), findsNothing);

    // 工作保留右抽屉。
    await tester.tap(key('home-bottom-chat'));
    await tester.pumpAndSettle();
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(key('quick-panel-plugins').hitTestable(), findsOneWidget);
    await tester.tapAt(const Offset(20, 420));
    await tester.pumpAndSettle();

    // 聊天右抽屉仍是陪聊面板，不是快捷入口。
    await tester.tap(key('home-bottom-companion'));
    await tester.pumpAndSettle();
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(key('companion-right-drawer').hitTestable(), findsOneWidget);
    expect(key('quick-panel-plugins').hitTestable(), findsNothing);
  });

  testWidgets('Chat drawer opens the existing native scheduled-task catalog without navigating to Work', (tester) async {
    await _pumpShell(tester);
    await tester.tap(find.byKey(const ValueKey('companion-panel-open')));
    await tester.pumpAndSettle();
    final entry = find.byKey(const ValueKey('muse-upcoming'));
    expect(entry.hitTestable(), findsOneWidget);
    await tester.tap(entry);
    await tester.pumpAndSettle();
    expect(find.byType(SchedulesPage), findsOneWidget);
    final scope = ProviderScope.containerOf(tester.element(find.byType(SchedulesPage)));
    expect(scope.read(homeTabProvider), HomeTab.companion);
    expect(tester.widget<SchedulesPage>(find.byType(SchedulesPage)).resolveCreateSession, isNotNull);
  });

  testWidgets('聊天与工作各自右抽屉，切页保留聊天草稿和独立入口', (tester) async {
    var clients = 0;
    await _pumpShell(
      tester,
      overrides: [
        hermesClientProvider.overrideWithValue(() {
          clients++;
          throw StateError('Opening a panel cannot connect Hermes');
        }),
      ],
    );
    Finder key(String name) => find.byKey(ValueKey(name));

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

    await tester.tap(key('home-bottom-chat'));
    await tester.pumpAndSettle();
    await tester.dragFrom(const Offset(378, 420), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(key('quick-panel-plugins').hitTestable(), findsOneWidget);
    expect(key('companion-right-drawer').hitTestable(), findsNothing);
    await tester.tapAt(const Offset(20, 420));
    await tester.pumpAndSettle();

    await tester.tap(key('home-bottom-companion'));
    await tester.pumpAndSettle();
    expect(composer.hitTestable(), findsOneWidget);
    expect(tester.widget<TextField>(editor).controller!.text, '聊天草稿');
    expect(clients, 0);

    // 左抽屉只留会话与设置，不再有页面导航；点遮罩收起后由底栏切到工作页。
    await tester.tap(key('companion-drawer-open'));
    await tester.pumpAndSettle();
    expect(key('brand'), findsOneWidget);
    expect(key('home-tab-chat'), findsNothing);
    await tester.tapAt(const Offset(380, 200));
    await tester.pumpAndSettle();
    expect(key('brand'), findsNothing);
    await tester.tap(key('home-bottom-chat'));
    await tester.pumpAndSettle();
    expect(find.text('chat-body').hitTestable(), findsOneWidget);
  });

  testWidgets('320pt large text drawer filters and panel barrier', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 1.35;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await _pumpShell(tester, size: const Size(320, 844));
    await tester.tap(find.byKey(const ValueKey('companion-panel-open')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('companion-right-drawer')).hitTestable(), findsOneWidget);
  });

  testWidgets('320pt large text left drawer opens', (tester) async {
    await _pumpShell(tester, size: const Size(320, 844), startTab: HomeTab.goals);
    await tester.dragFrom(const Offset(10, 420), const Offset(220, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand')), findsOneWidget);
  });

  for (final (tab, button) in [
    (HomeTab.feed, 'home-feed-menu'),
    (HomeTab.ideas, 'home-ideas-menu'),
    (HomeTab.goals, 'home-goals-menu'),
  ]) {
    testWidgets('${tab.name} 顶部菜单按钮打开全局左抽屉', (tester) async {
      await _pumpShell(tester, startTab: tab);
      await tester.tap(find.byKey(ValueKey(button)));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('brand')), findsOneWidget, reason: '$tab 顶部按钮应打开全局左抽屉');
    });
  }
}
