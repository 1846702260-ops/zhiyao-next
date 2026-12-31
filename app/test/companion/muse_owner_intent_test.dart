import 'package:dsh_app/ui/companion/muse_owner_intent.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const session = 'chat-owner';
Map<String, Object?> data(String id, String phase, {String label = '规划生活记录空间'}) => {
  'v': 1,
  'intentId': id,
  'phase': phase,
  'label': label,
  'expiresAtMs': DateTime.utc(2099).millisecondsSinceEpoch,
};
UnknownEvent event(int seq, String id, String phase) =>
    UnknownEvent(seq, DateTime.utc(2026, 12, 31), museOwnerIntentEvent, data(id, phase));
MuseOwnerIntentSnapshot snap(String coverage, List<Map<String, Object?>> items, int seq) =>
    MuseOwnerIntentSnapshot.decode({
      'ok': true,
      'v': 1,
      'sessionId': session,
      'coverage': coverage,
      'items': items,
      'throughSeq': seq,
    }, session)!;

void main() {
  test('complete owner readback supersedes old proposal, but live events after cursor win', () {
    final index = MuseOwnerIntentIndex();
    final old = [event(1, 'first', 'proposed')];
    final complete = snap('complete', [], 10);
    expect(index.update(session, old, complete), isEmpty);
    final active = index.update(session, [
      ...old,
      event(11, 'second', 'proposed'),
      event(12, 'second', 'accepted'),
    ], complete);
    expect(active.single.id, 'second');
    expect(active.single.phase, MuseIntentPhase.accepted);
    final next = index.update(
      session,
      [event(15, 'third', 'unknown')],
      snap('bounded', [
        {'seq': 14, ...data('second', 'revoked')},
      ], 14),
    );
    expect(next.map((i) => i.phase), [MuseIntentPhase.unknown, MuseIntentPhase.revoked]);
    expect(index.update('another-host', const [], null), isEmpty);
  });

  test('wrong session or invalid phase cannot become pending authorization', () {
    expect(
      MuseOwnerIntentSnapshot.decode({
        'ok': true,
        'v': 1,
        'sessionId': 'other',
        'coverage': 'complete',
        'items': [
          {'seq': 1, ...data('first', 'proposed')},
        ],
      }, session),
      isNull,
    );
    expect(MuseOwnerIntent.decode(data('id', 'maybe'), 1), isNull);
    expect(MuseOwnerIntent.decode({...data('id', 'accepted'), 'v': 99}, 1), isNull);
  });

  for (final width in [319.0, 390.0, 430.0]) {
    for (final brightness in Brightness.values) {
      testWidgets('compact confirmation + native independent Work, $width $brightness', (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = Size(width, 568);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        String? opened;
        final proposal = MuseOwnerIntent.decode(data('proposal', 'proposed'), 1)!;
        const running = MuseTask(
          taskId: 'real-task',
          requestId: 'request',
          chatSessionId: session,
          goal: 'Independent background output',
          status: MuseTaskStatus.running,
          workSessionId: 'work-verified',
          nativeRunning: true,
        );
        await tester.pumpWidget(
          MaterialApp(
            theme: ThemeData(brightness: brightness),
            home: Scaffold(
              body: Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: MuseNativeActivityPill(
                    intents: [proposal],
                    tasks: [running],
                    current: true,
                    onWork: (id) => opened = id,
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('muse-native-intent-status')), findsOneWidget);
        expect(find.text('Confirm 1 · Work 1'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.tap(find.byKey(const ValueKey('muse-native-intent-status')));
        await tester.pumpAndSettle();
        expect(find.text('Independent background output'), findsOneWidget);
        expect(find.text('Running in Work'), findsOneWidget);
        expect(
          find.text(
            'Confirm the specific action naturally in the original chat; native permission approvals remain separate.',
          ),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
        await tester.tap(find.text('Independent background output'));
        await tester.pumpAndSettle();
        expect(opened, 'work-verified');
      });
    }
  }

  testWidgets('accepted without native running is never displayed as Work running', (tester) async {
    final accepted = MuseOwnerIntent.decode(data('accepted', 'accepted'), 2)!;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MuseNativeActivityPill(intents: [accepted], tasks: const [], current: true, onWork: (_) {}),
        ),
      ),
    );
    expect(find.text('Admission'), findsOneWidget);
    expect(find.text('Work 1'), findsNothing);
  });
}
