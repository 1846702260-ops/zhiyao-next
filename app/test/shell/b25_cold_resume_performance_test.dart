import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:dsh_app/ui/settings/settings_screen.dart';
import 'package:dsh_app/ui/settings/settings_widgets.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/shell/page_frame.dart';
import 'package:dsh_app/ui/theme/feather.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'golden_harness.dart';

// The same test can measure the parent revision before applying the fix.
const baseline = bool.fromEnvironment('B25_PERF_BASELINE');

class _CountingGrowthApi extends ZyLifeApi {
  _CountingGrowthApi() : super(null);
  final calls = <String, int>{};
  void count(String route) => calls.update(route, (n) => n + 1, ifAbsent: () => 1);

  @override
  Future<ZyLifeCatalog> catalog() async {
    count('catalog');
    return const ZyLifeCatalog(
      contract: 'zy-life/1',
      capabilities: {'feed-items', 'feed-instruction', 'ideas', 'goals'},
      mediaSupported: false,
    );
  }

  @override
  Future<ZyFeedInstruction> readFeedInstruction() async {
    count('instruction');
    return const ZyFeedInstruction(text: 'Synthetic topic', version: 1);
  }

  @override
  Future<ZyPage<ZyFeedItem>> listFeed({String? cursor, int limit = 30}) async {
    count('feed');
    return const ZyPage(items: [], nextCursor: null);
  }

  @override
  Future<ZyPage<ZyIdea>> listIdeas({String? cursor, int limit = 30, String? status, String? source}) async {
    count('ideas');
    return const ZyPage(items: [], nextCursor: null);
  }

  @override
  Future<ZyPage<ZyGoal>> listGoals({String? cursor, int limit = 30}) async {
    count('goals');
    return const ZyPage(items: [], nextCursor: null);
  }
}

class _MeasuredSettings extends SettingsScreen {
  const _MeasuredSettings();
  static int builds = 0;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    builds++;
    return super.build(context, ref);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
  });

  testWidgets('cold shell mounts Chat/Work, opens growth pages once and keeps visited state', (tester) async {
    usePhoneSurface(tester);
    final api = _CountingGrowthApi();
    final clock = Stopwatch()..start();
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.light,
        home: HomeShell(chatBuilder: (_) => const Text('Work test fixture')),
        overrides: [
          localRuntimeProvider.overrideWith(
            () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
          ),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
          sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
          zyLifeApiProvider.overrideWithValue(api),
        ],
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final coldMs = clock.elapsedMilliseconds;
    final mounted = [
      FeedPage,
      IdeasPage,
      GoalsPage,
    ].where((type) => find.byType(type, skipOffstage: false).evaluate().isNotEmpty).length;
    debugPrint('B25_PERF cold growthMounted=$mounted calls=${api.calls} widgetHarnessMs=$coldMs');
    if (!baseline) {
      expect(mounted, 0);
      expect(api.calls, isEmpty);
    }
    final scope = ProviderScope.containerOf(tester.element(find.byType(HomeShell)));
    scope.read(homeTabProvider.notifier).select(HomeTab.feed);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final feed = tester.state(find.byType(FeedPage));
    expect(api.calls['feed'], 1);
    expect(api.calls['instruction'], 1);
    if (!baseline) {
      expect(api.calls['ideas'], isNull);
      expect(api.calls['goals'], isNull);
    }
    scope.read(homeTabProvider.notifier).select(HomeTab.ideas);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final idea = tester.state(find.byType(IdeasPage));
    scope.read(homeTabProvider.notifier).select(HomeTab.goals);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final goal = tester.state(find.byType(GoalsPage));
    for (final (tab, type, state) in [
      (HomeTab.feed, FeedPage, feed),
      (HomeTab.ideas, IdeasPage, idea),
      (HomeTab.goals, GoalsPage, goal),
    ]) {
      scope.read(homeTabProvider.notifier).select(tab);
      await tester.pump();
      expect(tester.state(find.byType(type)), same(state));
    }
    expect(api.calls, {'catalog': 1, 'feed': 1, 'instruction': 1, 'ideas': 1, 'goals': 1});
    debugPrint('B25_PERF visited calls=${api.calls} retained=3/3');
    expect(tester.takeException(), isNull);
  });

  testWidgets('settings local permission changes and repeated scroll affect only live section', (tester) async {
    usePhoneSurface(tester);
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.dark,
        home: const _MeasuredSettings(),
        overrides: [
          localRuntimeProvider.overrideWith(
            () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
          ),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        ],
      ),
    );
    await tester.pumpAndSettle();
    final scope = ProviderScope.containerOf(tester.element(find.byType(_MeasuredSettings)));
    final builds = _MeasuredSettings.builds;
    final clock = Stopwatch()..start();
    for (var i = 0; i < 10; i++) {
      await scope.read(settingsProvider.notifier).setAutoApproveCommands(i.isEven);
      await tester.pump();
      await tester.drag(find.byType(CustomScrollView), Offset(0, i.isEven ? -50 : 50));
      await tester.pump(const Duration(milliseconds: 100));
    }
    final changed = _MeasuredSettings.builds - builds;
    debugPrint(
      'B25_PERF settings permissionUpdates=10 parentRebuilds=$changed widgetHarnessMs=${clock.elapsedMilliseconds}',
    );
    if (!baseline) expect(changed, 0);
    expect(tester.takeException(), isNull);
  });

  testWidgets('visited settings read group survives a scroll out and back', (tester) async {
    usePhoneSurface(tester);
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.dark,
        home: const SettingsScreen(),
        overrides: [
          localRuntimeProvider.overrideWith(
            () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
          ),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        ],
      ),
    );
    await tester.pumpAndSettle();
    final ai = find.byWidgetPredicate((w) => w is SettingsSection && w.title == 'AI');
    final before = tester.element(ai);
    final controller = tester.widget<CustomScrollView>(find.byType(CustomScrollView)).controller!;
    controller.jumpTo(controller.position.maxScrollExtent);
    await tester.pumpAndSettle();
    expect(ai.hitTestable(), findsNothing);
    controller.jumpTo(0);
    await tester.pumpAndSettle();
    final retained = identical(tester.element(ai), before);
    debugPrint('B25_PERF settings offscreen group retained=$retained');
    if (!baseline) expect(retained, true);
    expect(tester.takeException(), isNull);
  });

  testWidgets('secondary scroll chrome stops rebuilding saturated fades', (tester) async {
    usePhoneSurface(tester);
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.light,
        home: AppPage.list(
          title: 'Synthetic settings scroll',
          solidBar: false,
          children: List.generate(36, (i) => SizedBox(height: 68, child: Text('Synthetic row $i'))),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final controller = tester.widget<CustomScrollView>(find.byType(CustomScrollView)).controller!;
    controller.jumpTo(120);
    await tester.pumpAndSettle();
    Finder veil() => find.byWidgetPredicate((w) => w is Opacity && w.child is TopFade);
    Finder bar() => find.descendant(of: find.byType(NavigationToolbar), matching: find.byType(Opacity));
    var veilWidget = tester.widget<Opacity>(veil());
    var barWidget = tester.widget<Opacity>(bar().last);
    expect(veilWidget.opacity, 1);
    expect(barWidget.opacity, 1);
    var changedVeil = 0, changedBar = 0;
    for (final offset in [140.0, 160.0, 200.0, 230.0, 270.0, 330.0]) {
      controller.jumpTo(offset);
      await tester.pump();
      final nextVeil = tester.widget<Opacity>(veil());
      final nextBar = tester.widget<Opacity>(bar().last);
      if (!identical(veilWidget, nextVeil)) changedVeil++;
      if (!identical(barWidget, nextBar)) changedBar++;
      veilWidget = nextVeil;
      barWidget = nextBar;
      expect(veilWidget.opacity, 1);
      expect(barWidget.opacity, 1);
    }
    debugPrint('B25_PERF settledChrome jumps=6 veilRebuilds=$changedVeil barRebuilds=$changedBar');
    if (!baseline) {
      expect(changedVeil, 0);
      expect(changedBar, 0);
    }
    controller.jumpTo(0);
    await tester.pump();
    expect(tester.widget<Opacity>(veil()).opacity, 0);
    expect(tester.widget<Opacity>(bar().last).opacity, 0);
  });
}
