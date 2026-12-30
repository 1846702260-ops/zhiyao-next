import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/companion/muse_owner_intent.dart';
import 'package:dsh_app/ui/pets/pet_hub_activity_detail.dart';
import 'package:dsh_app/ui/pets/pet_hub_data.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import '../pets/pet_hub_b25_repair_test.dart' show Fixture, at, assistant, record, summary;
import '../pets/pet_hub_test.dart' show waitUntil, reveal;

Map<String, dynamic> dto({String status = 'completed', bool? running = false}) => {
  'taskId': 'muse-b25-test',
  'requestId': 'workflow-captured-fixture',
  'chat': {'sessionId': 'chat-main', 'scope': 'chat-main'},
  'goal': '合成原生子Agent', 'status': status, 'originType': 'native-workflow', 'nativeWorkflowId': 'workflow-fixture',
  'nativeWorkflowJobId': 'job-fixture', 'workflowState': status,
  'work': {'sessionId': 'child-1', 'created': true, 'link': 'dsh-work://session/child-1'},
  'native': {'running': running, 'turn': 1, 'endSeq': status == 'completed' ? 10 : null},
  'createdAtMs': at,
  // Regression: the workflow source can never obtain a bridge review or
  // delivery claim merely because a foreign/legacy field is present.
  'receipt': {'state': 'verified', 'verified': true, 'summary': 'MUST NOT BE A REVIEW'},
  'reviewState': 'delivered', 'control': {'mode': 'analysis', 'source': 'zhiyao'},
};

class WorkflowFixture extends Fixture {
  WorkflowFixture({this.wrongParent = false}) : super(emptyApprovals: true);
  final bool wrongParent;
  final historyReads = <String>[];
  @override
  Map<String, Object?> get task => dto();
  @override
  void handlers(FakeDsh host) {
    super.handlers(host);
    host.handlers['session/list'] = (_) => {
      'ok': true,
      'value': {
        'items': [
          summary('chat-main', '主人主聊天', 'dsh-go-companion', 20),
          {
            ...summary('child-1', '独立原生子Agent', 'dsh-go-companion', 22),
            'parentSessionId': wrongParent ? 'foreign-parent' : 'chat-main',
            'origin': 'subagent',
          },
          summary('manual-1', '主人手动工作', 'standard', 19),
        ],
      },
    };
    host.handlers['session/events'] = (args) {
      final request = args['request'] as Map;
      final id = (request['address'] as Map)['sessionId'] as String;
      historyReads.add(id);
      return {
        'ok': true,
        'value': {
          'cursor': 10,
          'hasMore': false,
          'records': [
            record(8, 'turn/start', {'turn': 1}),
            record(9, 'assistant/message', assistant('子Agent实际可见输出')),
          ],
        },
      };
    };
  }
}

Future<void> snapshot(WidgetTester tester, GlobalKey k, String name) async {
  final dir = Platform.environment['A2_WORKFLOW_SCREENSHOTS'];
  if (dir == null) return;
  await tester.runAsync(() async {
    final r = k.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final im = await r.toImage(pixelRatio: tester.view.devicePixelRatio);
    final b = await im.toByteData(format: ui.ImageByteFormat.png);
    await File('$dir/$name.png').writeAsBytes(b!.buffer.asUint8List(), flush: true);
    im.dispose();
  });
}

void main() {
  test('readonly DTO discards fabricated bridge receipt/control and rejects bad identity', () {
    final t = decodeMuseTask(dto());
    expect(t.isNativeWorkflow, isTrue);
    expect(t.nativeWorkflowId, 'workflow-fixture');
    expect(t.nativeWorkflowJobId, 'job-fixture');
    expect(t.status, MuseTaskStatus.completed);
    expect(t.receipt, isNull);
    expect(t.deliverables, isEmpty);
    expect(t.control, isNull);
    expect(t.reviewState, isNull);
    expect(t.summary, isNull);
    final unknown = decodeMuseTask({...dto(status: 'failed'), 'outcome': 'unavailable'});
    expect(hubTaskStatus(unknown), anyOf('状态未核实', 'Status unverified'));
    expect(unknown.isTerminal, isFalse);
    expect(MuseTaskSnapshot.coverage({}), isNull);
    expect(MuseTaskSnapshot.coverage({'nativeWorkflowCoverage': 'bounded'}), 'bounded');
    expect(MuseTaskSnapshot.coverage({'nativeWorkflowCoverage': 'invented'}), 'unknown');
    expect(
      () => decodeMuseTask({
        ...dto(),
        'work': {'sessionId': 'chat-main', 'created': true, 'link': 'dsh-work://session/chat-main'},
      }),
      throwsFormatException,
    );
    expect(() => decodeMuseTask({...dto(), 'nativeWorkflowId': null}), throwsFormatException);
  });
  test('child and parent remain distinct from manual Work, no duplicates', () {
    final child = SessionSummary.fromJson({
      ...summary('child-1', 'child', 'dsh-go-companion', 2),
      'origin': 'subagent',
      'parentSessionId': 'chat-main',
    });
    final parent = SessionSummary.fromJson(summary('chat-main', 'chat', 'dsh-go-companion', 3));
    final manual = SessionSummary.fromJson(summary('manual-1', 'work', 'standard', 1));
    final t = decodeMuseTask(dto());
    expect(hubNativeWorkflowChild(t, child), isTrue);
    expect(hubNativeWorkflowChild(t, parent), isFalse);
    expect(hubNativeWorkflowChild(t, manual), isFalse);
    final rows = buildHubActivity([t], [child, parent, manual], {});
    expect(rows, hasLength(3));
    expect(rows.singleWhere((r) => r.task != null).source, HubActivitySource.nativeWorkflow);
    expect(rows.where((r) => r.workSessionId == 'child-1'), hasLength(1));
    expect(rows.singleWhere((r) => r.workSessionId == 'chat-main').source, HubActivitySource.chat);
  });
  testWidgets('native workflow links open readonly detail callback not Work composer', (tester) async {
    final t = decodeMuseTask(dto(status: 'running', running: true));
    var normal = 0;
    MuseTask? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MuseNativeActivityPill(
            intents: const [],
            tasks: [t],
            current: true,
            onWork: (_) => normal++,
            onNativeTask: (x) => selected = x,
          ),
        ),
      ),
    );
    await tester.tap(find.byKey(const ValueKey('muse-native-intent-status')));
    await tester.pumpAndSettle();
    expect(find.text('Sub-agent running'), findsOneWidget);
    await tester.tap(find.text(t.goal));
    await tester.pumpAndSettle();
    expect(normal, 0);
    expect(selected?.taskId, t.taskId);
  });
  testWidgets('missing workflow coverage does not claim no jobs or stale running', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MuseNativeActivityPill(
            intents: const [],
            tasks: const [],
            current: true,
            workflowCoverage: 'unknown',
            onWork: (_) {},
          ),
        ),
      ),
    );
    expect(find.text('Sub-agents unverified'), findsOneWidget);
    expect(find.textContaining('Work 1'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('muse-native-intent-status')));
    await tester.pumpAndSettle();
    expect(find.textContaining('native index coverage is unverified'), findsOneWidget);
  });
  for (final size in [320.0, 390.0, 430.0]) {
    for (final b in Brightness.values) {
      testWidgets('actual native child read-only activity detail $size ${b.name}', (tester) async {
        usePhoneView(tester);
        tester.view.physicalSize = Size(size * 2, size == 320 ? 1136 : 1688);
        SharedPreferences.setMockInitialValues({});
        final previous = HttpOverrides.current;
        HttpOverrides.global = CompanionOfflineHttpOverrides();
        addTearDown(() => HttpOverrides.global = previous);
        final host = (await tester.runAsync(FakeDsh.start))!;
        final fixture = WorkflowFixture()..handlers(host);
        final client = (await tester.runAsync(() async {
          final conn = DshConnection(host.baseUri);
          await conn.login(FakeDsh.token);
          final c = DshClient(conn);
          await c.mux.ready();
          return c;
        }))!;
        final key = GlobalKey();
        await tester.pumpWidget(
          RepaintBoundary(
            key: key,
            child: testApp(
              Scaffold(
                body: HubActivityDetail(
                  row: HubActivityRow(
                    source: HubActivitySource.nativeWorkflow,
                    when: DateTime.now(),
                    task: decodeMuseTask(fixture.task.cast<String, dynamic>()),
                  ),
                  client: client,
                  boundHost: HostRef.local,
                  ownerGeneration: client.mux.generation!,
                ),
              ),
              brightness: b,
              overrides: [
                activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
              ],
            ),
          ),
        );
        await waitUntil(tester, () => fixture.historyReads.isNotEmpty, label: 'actual child log request');
        await tester.pumpAndSettle();
        await reveal(tester, find.text('子Agent实际可见输出'));
        expect(fixture.historyReads, ['child-1']);
        expect(fixture.bindingPosts, isEmpty);
        expect(find.textContaining('MUST NOT BE A REVIEW'), findsNothing);
        expect(find.byKey(const ValueKey('pet-hub-open-work')), findsNothing);
        expect(find.byKey(const ValueKey('pet-hub-set-main-chat')), findsNothing);
        expect(tester.takeException(), isNull);
        await snapshot(tester, key, 'workflow-child-${size.toInt()}-${b.name}');
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.runAsync(() async {
          await client.close();
          await host.close();
        });
      });
    }
  }
  testWidgets('wrong native child parent never reads arbitrary logs', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final previous = HttpOverrides.current;
    HttpOverrides.global = CompanionOfflineHttpOverrides();
    addTearDown(() => HttpOverrides.global = previous);
    final host = (await tester.runAsync(FakeDsh.start))!;
    final fixture = WorkflowFixture(wrongParent: true)..handlers(host);
    final client = (await tester.runAsync(() async {
      final conn = DshConnection(host.baseUri);
      await conn.login(FakeDsh.token);
      final c = DshClient(conn);
      await c.mux.ready();
      return c;
    }))!;
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: HubActivityDetail(
            row: HubActivityRow(
              source: HubActivitySource.nativeWorkflow,
              when: DateTime.now(),
              task: decodeMuseTask(fixture.task.cast<String, dynamic>()),
            ),
            client: client,
            boundHost: HostRef.local,
            ownerGeneration: client.mux.generation!,
          ),
        ),
        overrides: [
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
        ],
      ),
    );
    await waitUntil(tester, () => find.text('任务或会话详情未能完整读取。').evaluate().isNotEmpty);
    expect(fixture.historyReads, isEmpty);
    expect(find.byKey(const ValueKey('pet-hub-open-chat-preview')), findsNothing);
    expect(find.byKey(const ValueKey('pet-hub-open-work')), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.runAsync(() async {
      await client.close();
      await host.close();
    });
  });
}
