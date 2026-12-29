import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/companion/muse_main_chat_api.dart';
import 'package:dsh_app/ui/pets/pet_hub.dart';
import 'package:dsh_app/ui/pets/pet_hub_data.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../../../tooling/companion/offline_http.dart';

SessionSummary session(String id, {String? preset, bool blank = false, String? origin, String? parent}) =>
    SessionSummary(
      sessionId: id,
      updatedAt: DateTime.utc(2026, 12, 29),
      running: false,
      blank: blank,
      agentAvailable: true,
      origin: origin,
      parentSessionId: parent,
      projections: SessionProjections(0, {'title': id, 'agentPreset': ?preset}),
    );
MuseTask task(int n, {bool? created = true, String? workId}) => MuseTask(
  taskId: 'muse-test-$n',
  requestId: 'request-$n',
  chatSessionId: 'chat-fixture',
  goal: 'Task $n',
  status: MuseTaskStatus.completed,
  workSessionId: workId ?? 'work-$n',
  workCreated: created,
  createdAtMs: DateTime.utc(2026, 12, 29, 0, n).millisecondsSinceEpoch,
);
final _shotKey = GlobalKey();
Future<void> screenshot(WidgetTester tester, String name) async {
  final folder = Platform.environment['PET_HUB_SCREENSHOTS'];
  if (folder == null) return;
  final render = _shotKey.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.pump();
  final bytes = await tester.runAsync(() async {
    final image = await render.toImage(pixelRatio: 2);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    return data!.buffer.asUint8List();
  });
  File('$folder/$name.png').writeAsBytesSync(bytes!);
}

Future<void> waitUntil(
  WidgetTester tester,
  bool Function() test, {
  String label = 'host response',
  int tries = 100,
}) async {
  for (var i = 0; i < tries; i++) {
    await tester.pump(const Duration(milliseconds: 40));
    if (test()) return;
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
  }
  fail('Timed out: $label');
}

Future<void> tab(WidgetTester tester, int index) async {
  await tester.tap(find.byKey(ValueKey('pet-hub-tab-$index')));
  await tester.pump();
}

Future<void> reveal(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isEmpty) {
    await tester.scrollUntilVisible(finder, 110, scrollable: find.byType(Scrollable).first, maxScrolls: 50);
  } else {
    await tester.ensureVisible(finder);
  }
  await tester.pump();
}

void main() {
  setUpAll(loadTestFonts);
  test('all 23 authoritative task records survive drawer/unknown origin, and reused owner Work is independent', () {
    final tasks = [for (var i = 0; i < 23; i++) task(i), task(24, created: false, workId: 'owner-existing')];
    final native = [
      for (var i = 0; i < 23; i++) session('work-$i'),
      session('owner-existing'),
      session('owner-new'),
      session('chat-fixture', preset: 'dsh-go-companion'),
      session('unknown'),
      session('blank', blank: true),
      session('sub', origin: 'subagent', parent: 'work-1'),
    ];
    final result = buildHubActivity(tasks, native, {
      'owner-existing': const WorkSessionOrigin(source: WorkSessionSource.owner),
      'owner-new': const WorkSessionOrigin(source: WorkSessionSource.owner),
      // A misleading old local mark cannot hide a host-created task.
      'work-5': const WorkSessionOrigin(source: WorkSessionSource.owner),
    });
    expect(result.where((r) => r.task != null), hasLength(24));
    expect(result.where((r) => r.source == HubActivitySource.assigned), hasLength(23));
    expect(result.where((r) => r.source == HubActivitySource.attached), hasLength(1));
    expect(result.where((r) => r.source == HubActivitySource.owner), hasLength(2));
    expect(result.where((r) => r.source == HubActivitySource.chat), hasLength(1));
    expect(result.where((r) => r.source == HubActivitySource.unknown), hasLength(1));
    expect(result.where((r) => r.session?.sessionId == 'sub' || r.session?.sessionId == 'blank'), isEmpty);
    expect(hubTaskStatus(tasks.first), '执行结束 · 待核验');
  });

  test('approval history binds exact call and does not infer a pending/decided event from stale names', () {
    final at = DateTime.utc(2026, 12, 29);
    const request = ApprovalRequest(eventId: 'event-1', sessionId: 's1', toolName: 'bash', callId: 'call-1');
    final call = ToolCallEvent(
      1,
      at,
      {},
      turn: 1,
      step: 1,
      callId: 'call-1',
      name: 'bash',
      arguments: '{"command":"echo fixture"}',
    );
    final asked = ApprovalAskedEvent(2, at, {}, approvalId: 'approval-1', toolName: 'bash', callId: 'call-1');
    final decided = ApprovalDecidedEvent(3, at, {}, approvalId: 'approval-1', outcome: ApprovalOutcome.rejected);
    expect(hubApprovalContext(request, [asked, call]).asked, asked);
    expect(hubApprovalContext(request, [asked, call]).call, call);
    expect(hubApprovalContext(request, [decided, call, asked]).asked, isNull);
    final history = hubApprovalHistory('s1', [decided, asked, call]);
    expect(history.single.asked, asked);
    expect(history.single.decision.outcome, ApprovalOutcome.rejected);
    expect(
      hubApprovalContext(
        const ApprovalRequest(eventId: 'event-2', sessionId: 's2', callId: 'different', toolName: 'bash'),
        [asked, call],
      ).call,
      isNull,
    );
  });

  testWidgets('offline dashboard has five real labels and no false task or approval empty claim on small dark screen', (
    tester,
  ) async {
    usePhoneView(tester);
    tester.view.physicalSize = const Size(640, 1136);
    SharedPreferences.setMockInitialValues({});
    final pack = (await tester.runAsync(() => PetPack.load('spark')))!;
    await tester.pumpWidget(
      RepaintBoundary(
        key: _shotKey,
        child: testApp(
          PetHub(pack: pack),
          brightness: Brightness.dark,
          overrides: [activeConnectionProvider.overrideWithValue(const AsyncData(null))],
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 120));
    for (final label in ['活动', '审批', '电脑', '日程', '身份']) {
      expect(find.text(label), findsOneWidget);
    }
    for (var i = 0; i < 5; i++) {
      await tab(tester, i);
      expect(find.textContaining('请先连接宿主'), findsOneWidget);
      expect(tester.takeException(), isNull);
    }
    await screenshot(tester, 'offline-small-dark');
    await tester.pumpWidget(const SizedBox.shrink());
  });

  final mode = Platform.environment['PET_HUB_TEST_MODE'];
  testWidgets(
    'isolated native rc.4 task index, real approval resolution and schedule control from actual PetHub',
    (tester) async {
      usePhoneView(tester);
      final previous = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = previous);
      final fixture = hubMap(jsonDecode(Platform.environment['PET_HUB_FIXTURE_JSON']!));
      final launch = Platform.environment['PET_HUB_LAUNCH_URL']!;
      final client = (await tester.runAsync(() => DshClient.connect(launchUrl: launch)))!;
      addTearDown(client.close);
      SharedPreferences.setMockInitialValues({
        'work.origin.v1.${workSessionHostKey(HostRef.local)}': jsonEncode({
          fixture['manualId']: {'source': 'owner'},
        }),
      });
      final pack = (await tester.runAsync(() => PetPack.load('spark')))!;
      await tester.pumpWidget(
        RepaintBoundary(
          key: _shotKey,
          child: testApp(
            PetHub(pack: pack),
            overrides: [
              activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            ],
          ),
        ),
      );
      final target = 'activity-task-${fixture['taskId']}';
      await waitUntil(tester, () => find.textContaining('条主控索引').evaluate().isNotEmpty, label: 'actual all-host index');
      await reveal(tester, find.byKey(ValueKey(target)));
      expect(find.byKey(ValueKey(target)).hitTestable(), findsOneWidget);
      await screenshot(tester, 'activity-native-light');
      if (fixture['petB25'] == true) {
        final taskRow = find.byKey(ValueKey(target));
        await tester.tap(taskRow.hitTestable());
        final detail = find.byKey(const ValueKey('pet-hub-activity-detail'));
        await waitUntil(tester, () => detail.evaluate().isNotEmpty, label: 'actual activity detail remains in PetHub');
        await waitUntil(
          tester,
          () => find.text(fixture['taskReceipt'] as String).evaluate().isNotEmpty,
          label: 'actual task receipt',
        );
        await screenshot(tester, 'b25-activity-native-detail');
        final pointerApi = MuseMainChatApi(client);
        final chats = (fixture['chatIds'] as List).cast<String>();
        final initial = (await tester.runAsync(pointerApi.read))!;
        expect(initial.sessionId, chats.first);
        await tester.tap(find.byKey(const ValueKey('pet-hub-activity-close')));
        await waitUntil(tester, () => detail.evaluate().isEmpty, label: 'activity sheet dismissed');
        tester.state<ScrollableState>(find.byType(Scrollable).first).position.jumpTo(0);
        await tester.pump();
        final older = find.byKey(ValueKey('activity-session-${chats.last}'));
        await reveal(tester, older);
        await tester.tap(older.hitTestable());
        await waitUntil(tester, () => find.text('Synthetic PetHub Chat older').evaluate().isNotEmpty);
        expect((await tester.runAsync(pointerApi.read))!.sessionId, chats.first);
        final main = find.byKey(const ValueKey('pet-hub-set-main-chat'));
        await tester.pump(const Duration(milliseconds: 350));
        await waitUntil(
          tester,
          () => main.evaluate().isNotEmpty || find.text('主聊天状态未核实，不能切换。').evaluate().isNotEmpty,
          label: 'host pointer available in activity detail',
        );
        expect(main, findsOneWidget);
        await tester.ensureVisible(main);
        await tester.pump(const Duration(milliseconds: 250));
        await tester.tap(main.hitTestable());
        await waitUntil(tester, () => find.text('确认设为主聊天').evaluate().isNotEmpty);
        expect((await tester.runAsync(pointerApi.read))!.sessionId, chats.first);
        await tester.tap(find.text('确认设为主聊天'));
        await waitUntil(tester, () => find.text('当前主聊天').evaluate().isNotEmpty);
        final changed = (await tester.runAsync(pointerApi.read))!;
        expect(changed.sessionId, chats.last);
        expect(changed.revision, isNot(initial.revision));
        await screenshot(tester, 'b25-activity-native-binding');
        await tester.tap(find.byKey(const ValueKey('pet-hub-activity-close')));
        await waitUntil(tester, () => detail.evaluate().isEmpty, label: 'canonical bind sheet dismissed');
      }

      await tab(tester, 1);
      final rows = fixture['approvalSessions'] as List;
      for (var i = 0; i < rows.length; i++) {
        final id = rows[i];
        ApprovalRequest? pending() {
          return client.mux.pendingRequests
              .whereType<ApprovalRequestedEvent>()
              .map((x) => x.request)
              .where((x) => x.sessionId == id)
              .firstOrNull;
        }

        await waitUntil(tester, () => pending() != null, label: 'native pending $i');
        final request = pending()!;
        final card = find.byKey(ValueKey('hub-approval-${request.eventId}'));
        await reveal(tester, card);
        final review = find.descendant(of: card, matching: find.widgetWithText(FilledButton, '审核并决定'));
        await waitUntil(
          tester,
          () => review.evaluate().isNotEmpty && tester.widget<FilledButton>(review).onPressed != null,
          label: 'review control available $i',
        );
        await tester.ensureVisible(review);
        await tester.pump(const Duration(milliseconds: 200));
        if (i == 0) await screenshot(tester, 'approval-native-light');
        // Print only synthetic stage index, never any user or auth content.
        // ignore: avoid_print
        print('PetHub native review stage $i');
        await tester.tap(review);
        await waitUntil(
          tester,
          () => find.text('确认原生工具请求').evaluate().isNotEmpty,
          label: 'native approval exact call $i',
        );
        await tester.pump(const Duration(milliseconds: 500));
        if (fixture['petB25'] == true) {
          final nativePage = (await tester.runAsync(() => PetHubHost(client).approvalPage(id as String)))!;
          expect(nativePage.legacy, isFalse);
          final evidence = hubApprovalContext(request, nativePage.events);
          expect(evidence.asked, isNotNull);
          expect(evidence.call, isNotNull);
          expect(find.textContaining('执行命令'), findsWidgets);
          expect(find.textContaining('会话:'), findsWidgets);
          expect(find.textContaining('任务: 审批探针'), findsWidgets);
          expect(find.textContaining('理由:'), findsWidgets);
          expect(find.textContaining('echo approval-probe-ok'), findsWidgets);
        }
        await screenshot(tester, 'approval-exact-native-$i');
        final choice = find.text(i == 0 ? '拒绝' : '允许本次');
        await reveal(tester, choice);
        await tester.tap(choice);
        await tester.pump(const Duration(milliseconds: 400));
        final expected = i == 0 ? ApprovalOutcome.rejected : ApprovalOutcome.allowedOnce;
        bool verified = false;
        for (var j = 0; j < 30 && !verified; j++) {
          await tester.pump(const Duration(milliseconds: 80));
          verified = (await tester.runAsync(() async {
            await Future<void>.delayed(const Duration(milliseconds: 100));
            final history = await PetHubHost(client).approvalEvents(id as String);
            return history.whereType<ApprovalDecidedEvent>().any((e) => e.outcome == expected);
          }))!;
        }
        expect(verified, isTrue, reason: 'actual native approval readback $i');
        // ignore: avoid_print
        print('PetHub native decision verified $i');
        await waitUntil(tester, () => find.text('确认原生工具请求').evaluate().isEmpty, label: 'approval sheet closes');
      }
      await tab(tester, 2);
      await waitUntil(
        tester,
        () => find.textContaining('当前没有可观看的浏览器画面').evaluate().isNotEmpty,
        label: 'actual computer state',
      );
      await screenshot(tester, 'computer-native-light');
      await tab(tester, 3);
      final schedule = find.byKey(ValueKey('hub-schedule-${fixture['scheduleId']}'));
      await waitUntil(tester, () => schedule.evaluate().isNotEmpty, label: 'actual schedule catalog');
      await screenshot(tester, 'schedule-native-light');
      for (final action in ['暂停', '恢复']) {
        await reveal(tester, schedule);
        await tester.tap(find.descendant(of: schedule, matching: find.byTooltip(action)));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));
        await tester.tap(find.text('确认'));
        var verified = false;
        for (var j = 0; j < 20 && !verified; j++) {
          await tester.pump(const Duration(milliseconds: 100));
          verified = (await tester.runAsync(() async {
            final live = (await client.scheduleCatalog()).singleWhere((t) => t.id == fixture['scheduleId']);
            return live.status == (action == '暂停' ? 'paused' : 'active');
          }))!;
        }
        expect(verified, isTrue);
        await waitUntil(
          tester,
          () => find
              .descendant(of: schedule, matching: find.byTooltip(action == '暂停' ? '恢复' : '暂停'))
              .evaluate()
              .isNotEmpty,
        );
      }
      await tab(tester, 4);
      final advanced = find.byKey(const ValueKey('identity-advanced-memory'));
      await reveal(tester, advanced);
      await tester.tap(advanced.hitTestable());
      await tester.pump(const Duration(milliseconds: 500));
      await waitUntil(tester, () => find.textContaining('兼容版本').evaluate().isNotEmpty, label: 'actual active persona');
      await screenshot(tester, 'identity-native-light');
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.runAsync(client.close);
      await tester.pump(const Duration(seconds: 26));
    },
    skip: mode != 'tasks',
    timeout: const Timeout(Duration(minutes: 4)),
  );

  testWidgets(
    'actual isolated MemOS owner profile trace edit and delete via PetHub',
    (tester) async {
      usePhoneView(tester);
      final previous = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = previous);
      final client = (await tester.runAsync(
        () => DshClient.connect(launchUrl: Platform.environment['PET_HUB_LAUNCH_URL']!),
      ))!;
      addTearDown(client.close);
      SharedPreferences.setMockInitialValues({});
      final pack = (await tester.runAsync(() => PetPack.load('spark')))!;
      await tester.pumpWidget(
        RepaintBoundary(
          key: _shotKey,
          child: testApp(
            PetHub(pack: pack),
            overrides: [
              activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            ],
          ),
        ),
      );
      await tab(tester, 4);
      final advanced = find.byKey(const ValueKey('identity-advanced-memory'));
      await reveal(tester, advanced);
      await tester.tap(advanced.hitTestable());
      await tester.pump(const Duration(milliseconds: 500));
      final trace = Platform.environment['PET_HUB_MEMORY_ID']!;
      final row = find.byKey(ValueKey('hub-memory-$trace'));
      await waitUntil(
        tester,
        () => find.text('MemOS 长期记忆').evaluate().isNotEmpty && find.textContaining('记忆服务正常').evaluate().isNotEmpty,
        label: 'MemOS list',
      );
      await reveal(tester, row);
      // The list is loaded asynchronously and its scrolling card can still
      // be in a transition. Exercise the actual detail endpoint first and
      // tap only after the row can receive a pointer.
      final before = (await tester.runAsync(() => PetHubHost(client).memory(query: {'detail': trace})))!;
      expect(before['status'], 'ok');
      expect(hubMap(hubMap(before['data'])['entry'])['id'], trace);
      await waitUntil(
        tester,
        () => row.hitTestable().evaluate().isNotEmpty && tester.widget<ListTile>(row).onTap != null,
        label: 'native memory card clickable',
      );
      await screenshot(tester, 'identity-real-memos-light');
      await tester.tap(row.hitTestable());
      final detailSheet = find.byType(DraggableScrollableSheet);
      Future<void> detailAction(String label) async {
        final finder = find.descendant(of: detailSheet, matching: find.text(label));
        final scrollable = find.descendant(of: detailSheet, matching: find.byType(Scrollable)).first;
        if (finder.evaluate().isEmpty) {
          await tester.scrollUntilVisible(finder, 120, scrollable: scrollable, maxScrolls: 30);
        } else {
          await tester.ensureVisible(finder);
        }
        await tester.pumpAndSettle();
        expect(finder.hitTestable(), findsOneWidget);
        await tester.tap(finder);
      }

      // Native provenance may add more detail. The sheet itself must open;
      // actions below the fold need to be reached using its own scroll view.
      await waitUntil(tester, () => detailSheet.evaluate().isNotEmpty, label: 'real MemOS detail sheet');
      await tester.pump(const Duration(milliseconds: 500));
      await screenshot(tester, 'memory-detail-native-light');
      await detailAction('编辑摘要');
      await tester.pumpAndSettle();
      final field = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextField));
      await tester.enterText(field, 'A1 synthetic edited memory');
      await tester.tap(find.text('保存修改'));
      await waitUntil(
        tester,
        () =>
            find.descendant(of: row, matching: find.text('A1 synthetic edited memory')).evaluate().isNotEmpty &&
            find.byType(AlertDialog).evaluate().isEmpty,
        label: 'MemOS update readback',
      );
      final edited = (await tester.runAsync(() => PetHubHost(client).memory(query: {'detail': trace})))!;
      expect(hubMap(hubMap(edited['data'])['entry'])['summary'], 'A1 synthetic edited memory');
      await tester.pump(const Duration(milliseconds: 500));
      await reveal(tester, row);
      ScaffoldMessenger.of(tester.element(row)).hideCurrentSnackBar();
      await tester.pump(const Duration(milliseconds: 400));
      await waitUntil(
        tester,
        () => row.hitTestable().evaluate().isNotEmpty && tester.widget<ListTile>(row).onTap != null,
        label: 'edited memory card clickable',
      );
      await screenshot(tester, 'memory-edited-native-light');
      await tester.tap(row.hitTestable());
      await waitUntil(tester, () => detailSheet.evaluate().isNotEmpty, label: 'reopen native memory sheet');
      await tester.pump(const Duration(milliseconds: 500));
      await detailAction('删除这条长期记忆');
      await tester.pumpAndSettle();
      await tester.tap(find.text('确认删除'));
      await waitUntil(
        tester,
        () => row.evaluate().isEmpty && find.byType(AlertDialog).evaluate().isEmpty,
        label: 'MemOS delete readback',
      );
      final learning = find.text('学习方式与独立模型');
      await reveal(tester, learning);
      await tester.tap(learning);
      await waitUntil(tester, () => find.text('记忆学习配置').evaluate().isNotEmpty, label: 'native learning editor');
      await tester.pump(const Duration(milliseconds: 500));
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('完整').last);
      await tester.pumpAndSettle();
      final save = find.widgetWithText(FilledButton, '保存配置');
      expect(tester.widget<FilledButton>(save).onPressed, isNull, reason: 'full requires owner quota confirmation');
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pump();
      await screenshot(tester, 'memory-learning-native-light');
      await tester.tap(save);
      await tester.pump(const Duration(milliseconds: 500));
      bool full = false;
      for (var i = 0; i < 30 && !full; i++) {
        await tester.pump(const Duration(milliseconds: 100));
        full = (await tester.runAsync(() async {
          final status = hubMap((await PetHubHost(client).memory())['data']);
          final settings = hubMap(status['learning']);
          return settings['mode'] == 'full' && settings['runtimeApplied'] == 'not-proven-by-config-or-health';
        }))!;
      }
      expect(full, isTrue, reason: 'actual native learning mode saved and runtime not falsely claimed');
      await waitUntil(
        tester,
        () => find.textContaining('完整模式').evaluate().isNotEmpty,
        label: 'refreshed learning card shows native readback',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.runAsync(client.close);
      await tester.pump(const Duration(seconds: 26));
    },
    skip: mode != 'memory',
    timeout: const Timeout(Duration(minutes: 4)),
  );
}
