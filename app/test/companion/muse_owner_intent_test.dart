import 'package:dsh_app/ui/companion/muse_owner_intent.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/pets/pet_hub_data.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:dsh_app/l10n/l10n.dart';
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

  test('pet history deduplicates only exact same-Chat native tasks, never creates tasks for status questions', () {
    final now = DateTime.utc(2026, 12, 31);
    final snapshot = snap('bounded', [
      {'seq': 1, ...data('first', 'accepted'), 'requestId':'match-request'},
      {'seq': 2, ...data('second', 'unknown'), 'requestId':'orphan-request'},
      {'seq': 3, ...data('third', 'proposed')},
      {'seq': 4, ...data('fourth', 'rejected')},
      {'seq': 5, ...data('fifth', 'revoked'), 'code':'intent_expired'},
      {'seq': 6, ...data('sixth', 'completed')},
    ], 6);
    const same = MuseTask(taskId:'known', requestId:'match-request', chatSessionId:session,
      goal:'same',status:MuseTaskStatus.running, nativeRunning: true);
    const other = MuseTask(taskId:'foreign', requestId:'orphan-request', chatSessionId:'another-chat',
      goal:'different',status:MuseTaskStatus.running, nativeRunning: true);
    expect(hubIntentRows(snapshot,[same,other],approvals:false,now:now).map((r)=>r.id),
      ['sixth','fifth','fourth','second']);
    expect(hubIntentRows(snapshot,[same,other],approvals:true,now:now).map((r)=>r.id), ['third']);
    expect(hubIntentRows(snap('unknown', [{'seq':6,...data('stale','proposed')}], 6),
      [],approvals:true,now:now), isEmpty);
    expect(hubIntentRows(null,[],approvals:false,now:now), isEmpty);
    expect(hubIntentRows(snapshot,[],approvals:true,now:DateTime.utc(2100)), isEmpty);
  });

  for (final width in [319.0,390.0,430.0]) {
    for (final brightness in Brightness.values) {
      testWidgets('actual PetHub intent and task rows, $width $brightness', (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = Size(width,568);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        AppLocale.use(const Locale('en'));
        addTearDown(()=>AppLocale.use(const Locale('zh')));
        var opened = 0;
        final proposal = MuseOwnerIntent.decode(data('proposal','proposed'),1)!;
        final unknown = MuseOwnerIntent.decode(data('unknown','unknown'),2)!;
        const task = MuseTask(taskId:'real-task',requestId:'request',chatSessionId:session,
          goal:'Independent background output',status:MuseTaskStatus.running,
          workSessionId:'work-verified',nativeRunning:true);
        await tester.pumpWidget(MaterialApp(theme:ThemeData(brightness:brightness),
          home:Scaffold(body:ListView(children:[
            HubIntentCard(intent:proposal,now:DateTime.utc(2026),approval:true,onOriginalChat:()=>opened++),
            HubIntentCard(intent:unknown,now:DateTime.utc(2026)),
            HubActivityCard(row:HubActivityRow(source:HubActivitySource.assigned,when:DateTime.utc(2026),task:task)),
          ]))));
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('pet-hub-intent-proposal')),findsOneWidget);
        expect(find.text('Awaiting owner confirmation'),findsOneWidget);
        expect(find.text('Outcome unverified · admission unconfirmed'),findsOneWidget);
        expect(find.text('Independent background output'),findsOneWidget);
        expect(find.textContaining('Assigned by ZhiYao · Running'),findsOneWidget);
        expect(find.byKey(const ValueKey('muse-native-intent-status')),findsNothing);
        await tester.tap(find.byKey(const ValueKey('pet-hub-intent-chat-proposal')));
        expect(opened,1);
        expect(tester.takeException(),isNull);
      });
    }
  }
  testWidgets('accepted without a task cannot become executing', (tester) async {
    AppLocale.use(const Locale('en'));
    addTearDown(()=>AppLocale.use(const Locale('zh')));
    final accepted=MuseOwnerIntent.decode(data('accepted','accepted'),2)!;
    await tester.pumpWidget(MaterialApp(home:Scaffold(
      body:HubIntentCard(intent:accepted,now:DateTime.utc(2026)))));
    expect(find.text('Host admitted · not complete'),findsOneWidget);
    expect(find.textContaining('Running'),findsNothing);
  });
}
