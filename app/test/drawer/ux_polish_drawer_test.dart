// EC0.9 UX polish in the drawer: rolling local-day groups (今天 / 本周 / 本月 /
// 更早) that start with only 今天 open and fold from the day label; and the
// cached-list "not updated" state carried by a quiet ring on the selected
// filter instead of text appended to the capsule.

import 'package:dsh_app/state/drawer_view_state.dart';
import 'package:dsh_app/state/session_attention_state.dart';
import 'package:dsh_app/state/read_list_cache.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/workspaces_state.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_filter_bar.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_list.dart';
import 'package:dsh_app/ui/shell/drawer/selection_bars.dart';
import 'package:dsh_app/ui/shell/drawer/session_tile.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../shell/golden_harness.dart';
import 'support.dart';

final _now = DateTime(2026, 10, 24, 15);

SessionSummary _s(String id, Duration age, {bool running = false}) => SessionSummary(
  sessionId: id,
  updatedAt: _now.subtract(age),
  running: running,
  blank: false,
  agentAvailable: running,
  projections: SessionProjections(1, {'title': id}),
);

List<SessionSummary> _groupedSessions() => [
  _s('a', const Duration(minutes: 2), running: true),
  _s('b', const Duration(hours: 2)),
  _s('c', const Duration(days: 3)),
  _s('d', const Duration(days: 16)),
  _s('e', const Duration(days: 45)),
];

class _ReadyWorkspaces extends WorkspacesController {
  @override
  WorkspacesState build() => const WorkspacesState(status: WorkspacesStatus.ready);
}

Future<ProviderContainer> _pumpList(
  WidgetTester tester, {
  required List<SessionSummary> sessions,
  bool withSelectionHeader = false,
}) async {
  SharedPreferences.setMockInitialValues(storedView(const DrawerView(loaded: true)));
  await tester.pumpWidget(
    goldenApp(
      brightness: Brightness.light,
      overrides: [
        drawerScopeProvider.overrideWithValue(
          DrawerScope(sessions: sessions, bots: const [], scoped: false),
        ),
        workspacesProvider.overrideWith(_ReadyWorkspaces.new),
        currentSessionProvider.overrideWith(() => FakeCurrentSession(null)),
        pendingInteractionsProvider.overrideWith(() => FixedPending(const {})),
        unreadSessionIdsProvider.overrideWithValue(const {}),
      ],
      home: Scaffold(
        body: Center(
          child: SizedBox(
            width: 320,
            height: 700,
            child: Column(
              children: [
                if (withSelectionHeader) DrawerSelectionHeader(now: _now),
                Expanded(
                  child: Builder(
                    builder: (context) => Consumer(
                      builder: (context, ref, _) {
                        if (!ref.watch(drawerViewProvider).loaded) return const SizedBox.shrink();
                        return DrawerConversationList(
                          now: _now,
                          onOpen: (_) {},
                          onLongPress: (_) {},
                        );
                      },
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 500));
  return ProviderScope.containerOf(tester.element(find.byType(DrawerConversationList)));
}

void main() {
  testWidgets('days group into 今天 / 本周 / 本月 / 更早, today open and the rest folded', (tester) async {
    final c = await _pumpList(tester, sessions: _groupedSessions());

    for (final label in ['今天', '本周', '本月', '更早']) {
      expect(find.widgetWithText(DrawerDayHeader, label), findsOneWidget, reason: label);
    }
    expect(find.byKey(const ValueKey('session-a')), findsOneWidget);
    expect(find.byKey(const ValueKey('session-b')), findsOneWidget);
    expect(find.byKey(const ValueKey('session-c')), findsNothing);
    expect(find.byKey(const ValueKey('session-d')), findsNothing);
    expect(find.byKey(const ValueKey('session-e')), findsNothing);
    expect(c.read(drawerDayCollapseProvider), defaultCollapsedSessionDays);

    await tester.tap(find.widgetWithText(DrawerDayHeader, '本周'));
    await tester.pump();
    expect(c.read(drawerDayCollapseProvider).contains(SessionDay.thisWeek), isFalse);
    expect(find.byKey(const ValueKey('session-c')), findsOneWidget);
    expect(find.byKey(const ValueKey('session-d')), findsNothing);

    await tester.tap(find.widgetWithText(DrawerDayHeader, '本月'));
    await tester.pump();
    expect(find.byKey(const ValueKey('session-d')), findsOneWidget);
    expect(find.byKey(const ValueKey('session-e')), findsNothing);

    await tester.tap(find.widgetWithText(DrawerDayHeader, '本周'));
    await tester.pump();
    expect(c.read(drawerDayCollapseProvider).contains(SessionDay.thisWeek), isTrue);
    expect(find.byKey(const ValueKey('session-c')), findsNothing);
    // Folding one day leaves the other open one untouched.
    expect(find.byKey(const ValueKey('session-d')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('全选 only picks rows on screen, excluding folded days, and selection survives folding', (tester) async {
    final c = await _pumpList(tester, sessions: _groupedSessions(), withSelectionHeader: true);
    c.read(drawerSelectionProvider.notifier).start('a');
    await tester.pump();

    await tester.tap(find.text('全选'));
    await tester.pump();
    expect(c.read(drawerSelectionProvider), {'a', 'b'});

    await tester.tap(find.widgetWithText(DrawerDayHeader, '本周'));
    await tester.pump();
    await tester.tap(find.widgetWithText(DrawerDayHeader, '更早'));
    await tester.pump();
    expect(find.byKey(const ValueKey('session-c')), findsOneWidget);
    expect(find.byKey(const ValueKey('session-e')), findsOneWidget);

    await tester.tap(find.text('全选'));
    await tester.pump();
    expect(c.read(drawerSelectionProvider), {'a', 'b', 'c', 'e'});

    await tester.tap(find.widgetWithText(DrawerDayHeader, '本周'));
    await tester.pump();
    expect(find.byKey(const ValueKey('session-c')), findsNothing);
    expect(c.read(drawerSelectionProvider), contains('c'), reason: 'folding a day never drops a chosen row');
    expect(tester.takeException(), isNull);
  });

  testWidgets('the wait ring follows the selected filter when the list is stale, without changing its label', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    SharedPreferences.setMockInitialValues({});
    final session = _s('a', const Duration(minutes: 1));
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.light,
        overrides: [
          drawerScopeProvider.overrideWithValue(
            DrawerScope(
              sessions: [session],
              bots: const [],
              scoped: false,
              readOnly: true,
              status: ReadListStatus.updating,
            ),
          ),
          pendingInteractionsProvider.overrideWith(() => FixedPending(const {})),
          unreadSessionIdsProvider.overrideWithValue(const {}),
        ],
        home: const Scaffold(
          body: Center(child: SizedBox(width: 360, child: DrawerFilterBar())),
        ),
      ),
    );
    await tester.pump();

    Finder haloRing(String filter) => find.descendant(
      of: find.byKey(ValueKey('drawer-filter-halo-$filter')),
      matching: find.byKey(const ValueKey('drawer-filter-halo-ring')),
    );

    expect(haloRing('all'), findsOneWidget);
    for (final other in ['running', 'pending', 'unread']) {
      expect(haloRing(other), findsNothing, reason: other);
    }
    // The selected capsule keeps its short label; the status words live only
    // in its semantics label.
    expect(find.text('全部'), findsOneWidget);
    expect(find.textContaining('更新中'), findsNothing);
    expect(find.bySemanticsLabel(RegExp(r'^筛选：全部.*更新中')), findsOneWidget);

    // A current list carries no ring at all.
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.light,
        overrides: [
          drawerScopeProvider.overrideWithValue(
            DrawerScope(sessions: [session], bots: const [], scoped: false),
          ),
          pendingInteractionsProvider.overrideWith(() => FixedPending(const {})),
          unreadSessionIdsProvider.overrideWithValue(const {}),
        ],
        home: const Scaffold(
          body: Center(child: SizedBox(width: 360, child: DrawerFilterBar())),
        ),
      ),
    );
    await tester.pump();
    expect(find.byKey(const ValueKey('drawer-filter-halo-ring')), findsNothing);
    expect(find.bySemanticsLabel(RegExp(r'^筛选：全部$')), findsOneWidget);
    semantics.dispose();
    expect(tester.takeException(), isNull);
  });
}
