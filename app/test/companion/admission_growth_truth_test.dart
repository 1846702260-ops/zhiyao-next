import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/ui/companion/muse_owner_intent.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/home/zy_growth_widgets.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

/// Shape from the candidate's actual admissionFailureView/admissionFields
/// contract. These are synthetic values, not production or a model response.
Map<String, dynamic> taskDto(String phase) => {
  'taskId': 'muse-admission-fixture',
  'requestId': 'request-admission-fixture',
  'chat': {'sessionId': 'chat-fixture', 'scope': 'chat-fixture'},
  'goal': 'Browser work fixture',
  'work': {'sessionId': 'work-fixture', 'created': true, 'link': 'dsh-work://session/work-fixture'},
  'control': {'mode': 'standard-work', 'source': 'zhiyao', 'review': 'waiting'},
  'admissionPhase': phase,
  'nativePromptDurable': false,
  'status': phase == 'preparing' ? 'pending' : 'failed',
  'outcome': phase == 'unknown'
      ? 'admission_unconfirmed'
      : phase == 'preparing'
      ? 'submitting'
      : 'submit_failed',
  'lastError': phase == 'unknown'
      ? 'admission_unconfirmed'
      : phase == 'rejected'
      ? 'browser_unavailable'
      : null,
  'pendingInput': [],
};
void main() {
  test('unconfirmed native admission is not a terminal execution failure', () {
    final task = decodeMuseTask(taskDto('unknown'));
    expect(task.isTerminal, isFalse);
    expect(hubTaskStatus(task), anyOf('受理状态待核实', 'Admission unverified'));
    expect(task.receipt, isNull);
  });
  test('accepted but unavailable native state is not a verified execution failure', () {
    final t = decodeMuseTask({
      ...taskDto('accepted'),
      'outcome': 'state_unavailable',
      'nativePromptDurable': true,
      'lastError': null,
    });
    expect(t.admissionUnconfirmed, isFalse);
    expect(t.executionStateUnverified, isTrue);
    expect(t.isTerminal, isFalse);
    expect(t.showKnownProgress, isFalse);
    expect(hubTaskStatus(t), anyOf('原生执行状态待核实', 'Execution state unverified'));
    final rejected = decodeMuseTask(taskDto('rejected'));
    expect(rejected.isTerminal, isTrue);
    expect(rejected.showKnownProgress, isFalse);
    expect(hubTaskStatus(rejected), anyOf('未受理 · 浏览器启动失败', 'Not admitted; browser launch failed'));
  });

  testWidgets('unknown admission remains visible, never says Work running', (tester) async {
    final task = decodeMuseTask(taskDto('unknown'));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MuseNativeActivityPill(intents: const [], tasks: [task], current: true, onWork: (_) {}),
        ),
      ),
    );
    expect(find.byKey(const ValueKey('muse-native-intent-status')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('muse-native-intent-status')));
    await tester.pumpAndSettle();
    expect(find.text('Admission unverified; inspect original task'), findsOneWidget);
    expect(find.text('Running in Work'), findsNothing);
  });
  testWidgets('preparing admission cannot become accepted by a created Work shell', (tester) async {
    final task = decodeMuseTask(taskDto('preparing'));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MuseNativeActivityPill(intents: const [], tasks: [task], current: true, onWork: (_) {}),
        ),
      ),
    );
    await tester.tap(find.byKey(const ValueKey('muse-native-intent-status')));
    await tester.pumpAndSettle();
    expect(find.text('Submitting; acceptance unverified'), findsOneWidget);
    expect(find.text('Accepted; progress unverified'), findsNothing);
  });
  testWidgets('growth zero-output preserves actual reasons instead of generic empty content', (tester) async {
    final reasons = [
      'search-budget-denied',
      'search-provider-unavailable',
      'no-acceptable-source',
      'source-check-empty',
      'no-public-query-or-source',
      'memos-source-changed',
      'source-no-longer-open',
      'no-editorial-item',
      'no-grounded-item',
      'model-found-no-opportunity',
      'no-owner-needs',
      'no-eligible-evidence',
      'owner-memory-disabled',
      'native-memos-not-ready',
      'budget<2',
      'model-not-configured',
      'invalid-json',
      'model-output-limit',
      'already-covered',
      'suppressed-by-current-policy',
      'candidate-not-admissible',
      'publication-limit',
      'search-scope-denied',
      'search-provider-empty',
    ];
    final messages = <String, String?>{};
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (ctx) {
            for (final reason in reasons) messages[reason] = zyZeroOutputMessage(ctx, reason);
            return const SizedBox();
          },
        ),
      ),
    );
    expect(messages.entries.where((e) => e.value == null).map((e) => e.key).toList(), isEmpty);
    expect(messages['search-provider-unavailable'], isNot(messages['search-provider-empty']));
    expect(messages['search-budget-denied'], isNot(messages['no-editorial-item']));
    expect(messages['native-memos-not-ready'], isNot(messages['no-owner-needs']));
  });
  for (final size in [319.0, 390.0, 430.0]) {
    for (final b in Brightness.values) {
      testWidgets('actual status sheet at $size ${b.name}', (tester) async {
        usePhoneView(tester);
        tester.view.physicalSize = Size(size * 2, size == 319 ? 1136 : 1688);
        final key = GlobalKey();
        final unknown = decodeMuseTask({...taskDto('unknown'), 'goal': '合成浏览器任务，受理待核'});
        final preparing = decodeMuseTask({
          ...taskDto('preparing'),
          'taskId': 'muse-pending-fixture',
          'goal': '合成待提交任务',
        });
        final running = decodeMuseTask({
          ...taskDto('accepted'),
          'taskId': 'muse-running-fixture',
          'goal': '合成真实执行任务',
          'status': 'running',
          'outcome': null,
          'nativePromptDurable': true,
          'native': {'running': true, 'turn': 2},
        });
        await tester.pumpWidget(
          RepaintBoundary(
            key: key,
            child: testApp(
              Scaffold(
                body: Column(
                  children: [
                    const Text('合成状态事实验收'),
                    MuseNativeActivityPill(
                      intents: const [],
                      tasks: [unknown, preparing, running],
                      current: true,
                      onWork: (_) {},
                    ),
                    Builder(builder: (ctx) => Text(zyZeroOutputMessage(ctx, 'search-provider-unavailable')!)),
                    const TextField(decoration: InputDecoration(hintText: '继续聊天')),
                  ],
                ),
              ),
              brightness: b,
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('未核实 1'), findsOneWidget);
        expect(find.textContaining('后台 1'), findsOneWidget);
        expect(find.textContaining('提交中 1'), findsOneWidget);
        await tester.tap(find.byKey(const ValueKey('muse-native-intent-status')));
        await tester.pumpAndSettle();
        expect(find.text('受理状态待核实，请核对原任务'), findsOneWidget);
        expect(find.text('提交中 · 尚未确认受理'), findsOneWidget);
        expect(find.text('后台执行中'), findsOneWidget);
        expect(tester.takeException(), isNull);
        final dir = Platform.environment['A2_STATUS_SCREENSHOTS'];
        if (dir != null) {
          await tester.runAsync(() async {
            final render = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
            final image = await render.toImage(pixelRatio: 2);
            final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
            await File('$dir/status-${size.toInt()}-${b.name}.png')
                .writeAsBytes(bytes!.buffer.asUint8List(), flush: true);
            image.dispose();
          });
        }
      });
    }
  }
}
