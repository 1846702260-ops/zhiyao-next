// Rendered Flutter acceptance of the permanent Chat shortcut and compact
// work drawer. The sample data and host are deliberately isolated fixtures.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/ui/companion/muse_main_chat_api.dart';
import 'package:dsh_app/ui/shell/session_search_page.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/drawer_view_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/session_attention_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/shell_skin_state.dart';
import 'package:dsh_app/ui/common/status_dot.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:dsh_app/state/visit_days_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_app/state/workspaces_state.dart';
import 'package:dsh_app/ui/remote/host_switcher.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_filter_bar.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/workspace/workspace_switcher.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../drawer/support.dart' show FixedPending;
import 'golden_harness.dart';

const _dpr = 945 / 390;
const _physical = Size(945, 2048);
final _boundary = GlobalKey();
const _folder = Workspace(
  workspaceId: 'demo',
  path: '/fixture/dshzhiyao',
  title: 'dshzhiyao',
  sessionIds: ['s1', 's2', 's3'],
);

const _second = SshHostConfig(
  id: 'ssh-fixture',
  name: '隔离测试主机',
  host: '127.0.0.1',
  user: 'fixture',
  hostKeyType: 'ssh-ed25519',
  hostKeyFingerprint: 'SHA256:synthetic',
);

class _TestHosts extends HostsController {
  @override
  HostsState build() => const HostsState(loaded: true, ssh: [_second]);
  @override
  Future<void> get ready async {}
}

class _Workspace extends WorkspacesController {
  @override
  WorkspacesState build() => const WorkspacesState(status: WorkspacesStatus.ready, workspaces: [_folder]);
}

class _Visits extends VisitDaysController {
  @override
  VisitDays build() => VisitDays(
    loaded: true,
    days: {
      dayKey(sampleNow),
      dayKey(sampleNow.subtract(const Duration(days: 1))),
      dayKey(sampleNow.subtract(const Duration(days: 2))),
    },
    lit: dayKey(sampleNow),
  );
}

Future<void> settle(WidgetTester t) async {
  await t.pump();
  await t.pump(const Duration(milliseconds: 500));
  await t.pump(const Duration(milliseconds: 500));
}

Future<void> capture(WidgetTester t, String filename) async {
  final out = Platform.environment['DRAWER_SCREENSHOTS'];
  if (out == null) return;
  final r = t.renderObject<RenderRepaintBoundary>(find.byKey(_boundary));
  await t.runAsync(() async {
    final image = await r.toImage(pixelRatio: _dpr);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    Directory(out).createSync(recursive: true);
    File('$out/$filename.png').writeAsBytesSync(png!.buffer.asUint8List());
    image.dispose();
  });
}

Future<ProviderContainer> mount(
  WidgetTester t, Brightness brightness, {
  Size physical = _physical,
  double dpr = _dpr,
  double top = 59,
  double bottom = 34,
  ShellSkin skin = ShellSkin.classic,
}) async {
  SharedPreferences.setMockInitialValues({
    'appearance.shell_skin': skin.name,
    'work.origin.v1.${workSessionHostKey(HostRef.local)}':
        '{"s1":{"source":"owner"},"s2":{"source":"zhiyao","chatSessionId":"permanent","taskId":"fixture-task"}}',
  });
  t.view.devicePixelRatio = dpr;
  t.view.physicalSize = physical;
  t.view.padding = FakeViewPadding(top: top * dpr, bottom: bottom * dpr);
  t.view.viewPadding = FakeViewPadding(top: top * dpr, bottom: bottom * dpr);
  addTearDown(t.view.reset);
  final sessions = sampleSessions().take(3).toList();
  await t.pumpWidget(
    RepaintBoundary(
      key: _boundary,
      child: goldenApp(
        brightness: brightness,
        home: const HomeShell(),
        overrides: [
          localRuntimeProvider.overrideWith(
            () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
          ),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(const AsyncData(null)),
          hostNameProvider(HostRef.local).overrideWithValue('小遥'),
          hostsProvider.overrideWith(_TestHosts.new),
          hostLinkProvider(const HostRef.ssh('ssh-fixture')).overrideWithValue(null),
          workspacesProvider.overrideWith(_Workspace.new),
          selectedWorkspaceProvider.overrideWithValue(_folder),
          drawerScopeProvider.overrideWithValue(DrawerScope(sessions: sessions, bots: const [], scoped: true)),
          sessionsProvider.overrideWith(() => FakeSessions(sessions)),
          pendingInteractionsProvider.overrideWith(() => FixedPending({'s3': PendingKind.approval})),
          unreadSessionIdsProvider.overrideWithValue(const {'s3'}),
          currentSessionProvider.overrideWith(() => FakeCurrentSession('s1')),
          visitDaysProvider.overrideWith(_Visits.new),
          visitClockProvider.overrideWithValue(() => sampleNow),
        ],
      ),
    ),
  );
  await settle(t);
  final c = ProviderScope.containerOf(t.element(find.byType(HomeShell)));
  await c.read(workSessionOriginsProvider.notifier).ready;
  await settle(t);
  return c;
}

Finder by(String k) => find.byKey(ValueKey(k));
Future<void> openDrawer(WidgetTester t) async {
  await t.dragFrom(const Offset(12, 420), const Offset(240, 0));
  await settle(t);
  expect(by('home-left-drawer').hitTestable(), findsOneWidget);
}

void main() {
  for (final brightness in Brightness.values) {
    testWidgets('compact drawer geometry and screenshot ${brightness.name}', (t) async {
      final c = await mount(t, brightness);
      final navCenter = t.getCenter(by('home-bottom-${HomeTab.companion.id}')).dy;
      final composerCenter = t.getCenter(by('companion-composer')).dy;
      expect(navCenter, greaterThan(composerCenter));
      await openDrawer(t);
      final host = t.getRect(by('identity-host-switcher'));
      final more = t.getRect(find.byType(DrawerViewButton));
      final workspace = t.getRect(find.byType(WorkspaceSwitcher));
      expect(host.size, const Size(44, 44));
      expect(more.left - host.right, inInclusiveRange(0, 3));
      expect(workspace.right, lessThanOrEqualTo(host.left));
      expect(t.widget<StatusDot>(by('drawer-host-connection')).tone, StatusTone.ok);
      expect(find.byWidgetPredicate((w) => w is Tooltip && (w.message ?? '').contains('小遥')), findsOneWidget);
      expect(t.getCenter(by('drawer-footer-controls')).dy, closeTo(navCenter, 1.0));
      expect(t.getCenter(by('identity-host-details')).dy, closeTo(navCenter, 1.0));
      expect(t.getCenter(find.byTooltip('新对话')).dy, closeTo(navCenter, 1.0));
      expect(t.getCenter(find.byTooltip('设置')).dy, closeTo(navCenter, 1.0));
      final search = find.descendant(of: find.byType(SessionSearchBar), matching: find.byType(GlassSurface));
      expect(t.getCenter(search).dy, closeTo(navCenter, 1.0));
      debugPrint('drawer 945×2048 ${brightness.name} nav center=$navCenter row=${t.getCenter(by('drawer-footer-controls')).dy} prior composer=$composerCenter');

      expect(find.text('主聊天'), findsOneWidget);
      expect(by('session-s1'), findsOneWidget);
      expect(by('session-s2'), findsNothing);
      expect(by('session-s3'), findsOneWidget);
      await capture(t, 'drawer-${brightness.name}');
      await t.tap(by('identity-host-switcher'));
      await settle(t);
      expect(find.byType(HostSheet), findsOneWidget);
      Navigator.of(t.element(find.byType(HostSheet))).pop();
      await settle(t);
      // Filters never hide the unique chat entry. The selection of the work
      // session is untouched by main navigation, even from another page.
      await t.tap(by('drawer-source-filter-owner'));
      await settle(t);
      expect(by('session-s2'), findsNothing);
      expect(by('session-s1'), findsOneWidget);
      expect(by('session-s3'), findsNothing);
      expect(by('drawer-main-chat'), findsOneWidget);
      await t.tap(by('session-s1'));
      await settle(t);
      expect(c.read(homeTabProvider), HomeTab.chat);
      expect(c.read(currentSessionProvider), 's1');
      expect(by('home-left-drawer').hitTestable(), findsNothing);
      await openDrawer(t);
      final revision = c.read(currentSessionProvider.notifier).selectionRevision;
      final navigation = c.read(museMainChatReturnProvider);
      await t.tap(by('drawer-main-chat'));
      await settle(t);
      expect(c.read(homeTabProvider), HomeTab.companion);
      expect(c.read(museMainChatReturnProvider), navigation + 1);
      expect(c.read(currentSessionProvider), 's1');
      expect(c.read(currentSessionProvider.notifier).selectionRevision, revision);
      // New Work remains available independently.
      await openDrawer(t);
      await t.tap(find.byTooltip('新对话'));
      await settle(t);
      expect(c.read(homeTabProvider), HomeTab.chat);
      expect(c.read(currentSessionProvider), isNull);
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
      await t.pump(const Duration(seconds: 31));
    });
  }

  for (final (size, top, bottom, skin) in [
    (const Size(320,568), 20.0, 0.0, ShellSkin.classic),
    (const Size(390,844), 59.0, 34.0, ShellSkin.glass),
    (const Size(430,932), 59.0, 34.0, ShellSkin.classic),
    (const Size(430,932), 59.0, 34.0, ShellSkin.glass),
  ]) {
    testWidgets('footer follows five-tab centre ${size.width} ${skin.name}', (t) async {
      await mount(t, Brightness.dark, physical: size*2, dpr: 2, top:top, bottom:bottom, skin:skin);
      final nav = t.getCenter(by('home-bottom-${HomeTab.companion.id}')).dy;
      await openDrawer(t);
      final controls = t.getRect(by('drawer-footer-controls'));
      expect(controls.center.dy, closeTo(nav, 1));
      expect(t.getCenter(by('identity-host-details')).dy, closeTo(nav, 1));
      expect(t.getCenter(find.byTooltip('设置')).dy, closeTo(nav, 1));
      expect(controls.bottom, lessThanOrEqualTo(size.height - (bottom > 20 ? 20 : bottom)));
      expect(t.takeException(), isNull);
      debugPrint('drawer ${size.width}×${size.height} ${skin.name}: nav=$nav row=${controls.center.dy} bottom=${size.height-controls.bottom}');
      await t.pumpWidget(const SizedBox.shrink());
      await t.pump(const Duration(seconds: 31));
    });
  }
  testWidgets('entire footer shifts together over keyboard; search route and close work', (t) async {
    final c = await mount(t, Brightness.light);
    await openDrawer(t);
    final original = t.getCenter(by('drawer-footer-controls')).dy;
    t.view.viewInsets = FakeViewPadding(bottom: 300 * _dpr);
    t.view.padding = FakeViewPadding(top: 59 * _dpr);
    await settle(t);
    final lifted = t.getCenter(by('drawer-footer-controls')).dy;
    expect(lifted, lessThan(original));
    expect(t.getCenter(by('identity-host-details')).dy, closeTo(lifted, .1));
    expect(t.getCenter(find.byTooltip('新对话')).dy, closeTo(lifted, .1));
    expect(t.getCenter(find.byTooltip('设置')).dy, closeTo(lifted, .1));
    expect(t.getRect(by('drawer-footer-controls')).bottom, lessThan(_physical.height / _dpr - 300));
    t.view.viewInsets = FakeViewPadding.zero;
    t.view.padding = FakeViewPadding(top: 59 * _dpr, bottom: 34 * _dpr);
    await settle(t);
    await t.tap(find.bySemanticsLabel('搜索对话'));
    await settle(t);
    final search = find.descendant(of: find.byType(SessionSearchPage), matching: find.byType(TextField));
    expect(search, findsOneWidget);
    await t.enterText(search, '深色模式');
    await settle(t);
    final result = find.byType(SearchResultTile);
    expect(result, findsNothing);
    await t.enterText(search, '修复登录');
    await settle(t);
    expect(result, findsOneWidget);
    await t.tap(result);
    await settle(t);
    expect(c.read(homeTabProvider), HomeTab.chat);
    expect(c.read(currentSessionProvider), 's1');
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 31));
  });
  testWidgets('host sheet changes the active Host and resets both filters', (t) async {
    final c = await mount(t, Brightness.light);
    await openDrawer(t);
    await t.tap(by('drawer-source-filter-owner'));
    await settle(t);
    expect(c.read(workSessionSourceFilterProvider), WorkSessionSourceFilter.owner);
    await t.tap(by('identity-host-switcher'));
    await settle(t);
    expect(find.byType(HostSheet), findsOneWidget);
    await t.tap(find.text('隔离测试主机'));
    await settle(t);
    expect(c.read(activeHostProvider), const HostRef.ssh('ssh-fixture'));
    expect(c.read(drawerFilterProvider), DrawerFilter.all);
    expect(c.read(workSessionSourceFilterProvider), WorkSessionSourceFilter.all);
    // Actual Host selector state changed, but no network connection to a live
    // machine was attempted: the fixture's host-link provider is null.
    expect(find.byType(HostSheet), findsNothing);
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 31));
  });
}
