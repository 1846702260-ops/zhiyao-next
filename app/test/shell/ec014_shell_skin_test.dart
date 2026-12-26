import 'package:dsh_app/desktop/platform.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/shell_skin_state.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart' show testTheme;
import '../desktop/support.dart' show desktopOverrides, useDesktop;
import '../support/test_fonts.dart';
import 'golden_harness.dart';

void _phoneSurface(WidgetTester tester) {
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(390 * 2, 844 * 2);
  tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  addTearDown(tester.view.reset);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('玻璃主题开关即时切换并持久化', () async {
    final prefs = await SharedPreferences.getInstance();
    final container = ProviderContainer();
    addTearDown(container.dispose);
    expect(container.read(shellSkinProvider), ShellSkin.classic);
    expect(container.read(glassSkinProvider), isFalse);

    await container.read(shellSkinProvider.notifier).select(ShellSkin.glass);
    expect(container.read(shellSkinProvider), ShellSkin.glass);
    expect(container.read(glassSkinProvider), isTrue);
    expect(prefs.getString('appearance.shell_skin'), 'glass');

    await container.read(shellSkinProvider.notifier).toggleGlass();
    expect(container.read(shellSkinProvider), ShellSkin.classic);
    expect(prefs.getString('appearance.shell_skin'), 'classic');
  });

  testWidgets('两种底栏均为玻璃胶囊，切换后高度即时生效', (tester) async {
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
    await tester.pump(const Duration(milliseconds: 300));

    final bar = find.byKey(const ValueKey('home-bottom-bar'));
    expect(bar, findsOneWidget);
    expect(find.descendant(of: bar, matching: find.byType(GlassSurface)), findsOneWidget);
    expect(tester.getSize(bar).height, 52);

    final container = ProviderScope.containerOf(tester.element(find.byType(HomeShell)));
    await container.read(shellSkinProvider.notifier).select(ShellSkin.glass);
    await tester.pump();
    expect(find.descendant(of: bar, matching: find.byType(GlassSurface)), findsOneWidget);
    expect(tester.getSize(bar).height, 60);
    expect((await SharedPreferences.getInstance()).getString('appearance.shell_skin'), 'glass');
  });

  testWidgets('桌面端五页可达：底栏可切到动态、点子、目标', (tester) async {
    useDesktop(tester, const Size(1280, 800));
    await tester.pumpWidget(
      ProviderScope(
        overrides: desktopOverrides(),
        child: MaterialApp(
          theme: testTheme(Brightness.light),
          locale: AppLocale.zhCN,
          supportedLocales: AppLocale.supported,
          localizationsDelegates: const [L10n.delegate, ...GlobalMaterialLocalizations.delegates],
          home: const HomeShell(),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(isDesktop, isTrue);
    expect(find.byKey(const ValueKey('home-bottom-bar')), findsOneWidget);

    for (final (tab, page) in [
      (HomeTab.feed, FeedPage),
      (HomeTab.ideas, IdeasPage),
      (HomeTab.goals, GoalsPage),
    ]) {
      await tester.tap(find.byKey(ValueKey('home-bottom-${tab.id}')));
      await tester.pumpAndSettle();
      expect(find.byType(page).hitTestable(), findsOneWidget, reason: '桌面端应能到达 $tab');
    }
    expect(tester.takeException(), isNull);
  });
}
