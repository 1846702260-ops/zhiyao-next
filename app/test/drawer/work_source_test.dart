import 'package:dsh_app/ui/pets/pet_hub.dart';

import 'dart:convert';

import 'package:dsh_app/state/drawer_view_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/session_attention_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_app/state/workspaces_state.dart';
import 'package:dsh_app/ui/common/work_session_source_badge.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_filter_bar.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_list.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../shell/golden_harness.dart';
import 'support.dart';

class _LocalActiveHost extends ActiveHostController {
  @override
  HostRef build() => HostRef.local;
}

class _Workspaces extends WorkspacesController {
  @override
  WorkspacesState build() => const WorkspacesState(status: WorkspacesStatus.ready);
}

SessionSummary _session(String id, String title, {bool running = false, String? hostSource}) => SessionSummary(
  sessionId: id,
  updatedAt: DateTime(2026, 1, 2, 0, id.codeUnitAt(1)),
  running: running,
  blank: false,
  agentAvailable: false,
  projections: SessionProjections(1, {'title': title, if (hostSource != null) 'workSource': hostSource}),
);

Future<ProviderContainer> _pump(
  WidgetTester tester,
  List<SessionSummary> sessions, {
  Map<String, Object?> sources = const {},
}) async {
  final hostKey = workSessionHostKey(HostRef.local);
  SharedPreferences.setMockInitialValues({
    ...storedView(const DrawerView(loaded: true)),
    'work.origin.v1.$hostKey': jsonEncode(sources),
  });
  await tester.pumpWidget(
    goldenApp(
      brightness: Brightness.light,
      overrides: [
        activeHostProvider.overrideWith(_LocalActiveHost.new),
        drawerScopeProvider.overrideWithValue(DrawerScope(sessions: sessions, bots: const [], scoped: false)),
        workspacesProvider.overrideWith(() => _Workspaces()),
        currentSessionProvider.overrideWith(() => FakeCurrentSession(null)),
        pendingInteractionsProvider.overrideWith(() => FixedPending(const {})),
        unreadSessionIdsProvider.overrideWithValue(const {}),
      ],
      home: Scaffold(
        body: Center(
          child: SizedBox(
            width: 320,
            height: 500,
            child: Consumer(
              builder: (context, ref, _) {
                if (!ref.watch(drawerViewProvider).loaded) return const SizedBox.shrink();
                return Column(
                  children: [
                    const DrawerFilterBar(),
                    Expanded(
                      child: DrawerConversationList(now: DateTime(2026, 1, 2, 23), onOpen: (_) {}, onLongPress: (_) {}),
                    ),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 600));
  final container = ProviderScope.containerOf(tester.element(find.byType(DrawerConversationList)));
  await container.read(workSessionOriginsProvider.notifier).ready;
  await tester.pump();
  return container;
}

Finder _row(String id) => find.byKey(ValueKey('session-$id'));

void main() {
  test('explicit owner evidence wins drawer visibility on either source conflict', () {
    final nativeOwner = _session('s1','same', hostSource: 'owner');
    final nativeAuto = _session('s2','same', hostSource: 'zhiyao');
    final unknown = _session('s3','知遥交办');
    const autoMark = WorkSessionOrigin(source: WorkSessionSource.zhiyao);
    const ownerMark = WorkSessionOrigin(source: WorkSessionSource.owner);
    expect(drawerWorkSource(nativeOwner, {'s1':autoMark}), WorkSessionSource.owner);
    expect(drawerWorkSource(nativeAuto, {'s2':ownerMark}), WorkSessionSource.owner);
    expect(drawerWorkVisible(drawerWorkSource(nativeAuto, {})), isFalse);
    expect(drawerWorkVisible(drawerWorkSource(unknown, {})), isTrue);
  });

  testWidgets('manual and unknown share drawer; proven assigned tasks remain in PetHub', (tester) async {
    final container = await _pump(
      tester,
      [_session('s1', '修复登录按钮', running: true), _session('s2', '修复登录按钮', running: true), _session('s3', '知遥交办')],
      sources: {
        's1': {'source': 'owner'},
        's2': {'source': 'zhiyao', 'chatSessionId': 'chat-origin', 'taskId': 'task-1'},
      },
    );
    expect(container.read(workSessionOriginsProvider)['s1']?.source, WorkSessionSource.owner);
    expect(_row('s1'), findsOneWidget);
    expect(find.descendant(of: _row('s1'), matching: find.text('主人创建')), findsOneWidget);
    expect(_row('s2'), findsNothing);
    expect(find.descendant(of: _row('s3'), matching: find.text('来源未知')), findsOneWidget);

    // The original running-status filter still works next to the new bar.
    await tester.tap(find.text('运行中'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(_row('s1'), findsOneWidget);
    expect(_row('s2'), findsNothing);
    expect(_row('s3'), findsNothing);
    await tester.tap(find.text('全部'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(_row('s1'), findsOneWidget);
    expect(_row('s2'), findsNothing);
    expect(_row('s3'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('drawer-source-filter-owner')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(_row('s1'), findsOneWidget);
    expect(_row('s2'), findsNothing);
    expect(_row('s3'), findsNothing);

    expect(find.byKey(const ValueKey('drawer-source-filter-zhiyao')), findsNothing);
    container.read(workSessionSourceFilterProvider.notifier).set(WorkSessionSourceFilter.zhiyao);
    expect(container.read(workSessionSourceFilterProvider), WorkSessionSourceFilter.all);
    // All is the single status/source reset.
    await tester.tap(find.byKey(const ValueKey('drawer-filter-halo-all')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(_row('s1'), findsOneWidget);
    expect(_row('s2'), findsNothing);
    expect(_row('s3'), findsOneWidget);
    container.read(workSessionSourceFilterProvider.notifier).set(WorkSessionSourceFilter.unknown);
    expect(container.read(workSessionSourceFilterProvider), WorkSessionSourceFilter.all);
    container.read(drawerFilterProvider.notifier).set(DrawerFilter.pending);
    expect(container.read(drawerFilterProvider), DrawerFilter.all);
    container.read(drawerFilterProvider.notifier).set(DrawerFilter.unread);
    expect(container.read(drawerFilterProvider), DrawerFilter.all);
    Navigator.of(tester.element(find.byType(DrawerConversationList)))
        .push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: AssignedSessions())));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byKey(const ValueKey('assigned-s2')), findsOneWidget);
    expect(find.byKey(const ValueKey('assigned-s1')), findsNothing);
  });

  testWidgets('marking a Work origin persists the Chat/task association', (tester) async {
    final container = await _pump(tester, [_session('s2', '知遥交办的任务')]);
    expect(find.descendant(of: _row('s2'), matching: find.text('来源未知')), findsOneWidget);

    await container
        .read(workSessionOriginsProvider.notifier)
        .markZhiyao('s2', chatSessionId: 'chat-9', taskId: 'task-9', createdNewWork: true);
    await tester.pump();
    expect(_row('s2'), findsNothing);

    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString('work.origin.v1.${workSessionHostKey(HostRef.local)}')!;
    expect(raw, contains('"source":"zhiyao"'));
    expect(raw, contains('"chatSessionId":"chat-9"'));
    expect(raw, contains('"taskId":"task-9"'));
    expect(container.read(workSessionOriginsProvider)['s2']?.canReturnToChat, isTrue);
  });

  testWidgets('task links never overwrite a source; missing evidence stays unknown', (tester) async {
    final container = await _pump(tester, [_session('s1', '主人对话'), _session('s2', '未知对话'), _session('s3', '交办对话')]);
    final origins = container.read(workSessionOriginsProvider.notifier);

    // Owner-created, then a Chat handoff attaches to this existing Work session.
    await origins.markOwner('s1');
    await origins.markZhiyao('s1', chatSessionId: 'chat-a', taskId: 'task-a', createdNewWork: false);
    await origins.markZhiyao('s1', chatSessionId: 'chat-b', taskId: 'task-b', createdNewWork: false);
    final ownerAttached = container.read(workSessionOriginsProvider)['s1']!;
    expect(ownerAttached.source, WorkSessionSource.owner);
    expect(ownerAttached.chatSessionId, 'chat-b');
    expect(ownerAttached.taskId, 'task-b');
    expect(ownerAttached.canReturnToChat, isTrue);

    // No evidence of who created it and the bridge omitted work.created.
    await origins.markZhiyao('s2', chatSessionId: 'chat-c', taskId: 'task-c', createdNewWork: null);
    final missingEvidence = container.read(workSessionOriginsProvider)['s2']!;
    expect(missingEvidence.source, WorkSessionSource.unknown);
    expect(missingEvidence.chatSessionId, 'chat-c');
    expect(missingEvidence.taskId, 'task-c');

    // A Work session created by one handoff, then used by another handoff.
    await origins.markZhiyao('s3', chatSessionId: 'chat-d', taskId: 'task-d', createdNewWork: true);
    await origins.markZhiyao('s3', chatSessionId: 'chat-e', taskId: 'task-e', createdNewWork: false);
    final multipleHandoffs = container.read(workSessionOriginsProvider)['s3']!;
    expect(multipleHandoffs.source, WorkSessionSource.zhiyao);
    expect(multipleHandoffs.chatSessionId, 'chat-e');
    expect(multipleHandoffs.taskId, 'task-e');

    await tester.pump();
    expect(find.descendant(of: _row('s1'), matching: find.text('主人创建')), findsOneWidget);
    expect(_row('s3'), findsNothing);
  });

  testWidgets('a 知遥交办 badge exposes the return-to-Chat action', (tester) async {
    var returned = 0;
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.light,
        home: Scaffold(
          body: WorkSourceBadge(source: WorkSessionSource.zhiyao, onReturn: () => returned++),
        ),
      ),
    );
    await tester.tap(find.text('知遥交办'));
    expect(returned, 1);
  });

  testWidgets('an owner badge can expose a return to an attached Chat', (tester) async {
    var returned = 0;
    await tester.pumpWidget(
      goldenApp(
        brightness: Brightness.light,
        home: Scaffold(
          body: WorkSourceBadge(source: WorkSessionSource.owner, onReturn: () => returned++),
        ),
      ),
    );
    await tester.tap(find.text('主人创建'));
    expect(returned, 1);
  });
}
