// Actual Flutter approval page + authenticated loopback HTTP and native Mux.
// A virtual 60s widget clock, not physical iPhone performance measurement.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/pets/pet_hub.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import 'pet_hub_b25_repair_test.dart' show summary, record;
import 'pet_hub_owner_intent_replay_test.dart' show IntentFixture;
import 'pet_hub_test.dart' show tab, waitUntil, reveal;

class PerfFixture extends IntentFixture {
  int inHistory = 0, maxHistory = 0;
  final held = <String, Completer<void>>{};
  final recordsBySession = <String, List<Map<String, Object?>>>{};
  final failHistory = <String>{};
  DateTime? confirmExpiry;
  @override
  Map<String, Object?> intent(String id, String phase, int seq, String label, {String? requestId, String? resultId}) =>
      {
        ...super.intent(id, phase, seq, label, requestId: requestId, resultId: resultId),
        if (id == 'confirm' && confirmExpiry != null) 'expiresAtMs': confirmExpiry!.millisecondsSinceEpoch,
      };
  @override
  Future<bool> owner(HttpRequest r) async {
    if (r.uri.path != '/dsh-go/v1/zy/approval-history') return super.owner(r);
    final id = r.uri.queryParameters['sessionId'];
    inHistory++;
    if (inHistory > maxHistory) maxHistory = inHistory;
    final recordsAtRequest = recordsBySession[id];
    final failedAtRequest = failHistory.contains(id);
    try {
      await held[id]?.future;
      if (failedAtRequest) {
        pages.add('$id:${r.uri.queryParameters['beforeSeq']}');
        r.response.statusCode = 503;
        await r.response.close();
        return true;
      }
      if (recordsAtRequest case final records?) {
        final q = r.uri.queryParameters;
        pages.add('$id:${q['beforeSeq']}');
        r.response.statusCode = 200;
        r.response.headers.contentType = ContentType.json;
        r.response.write(
          jsonEncode({
            'v': 1,
            'ok': true,
            'sessionId': id,
            'cursor': 30,
            'hasMore': false,
            'nextBeforeSeq': null,
            'records': records,
          }),
        );
        await r.response.close();
        return true;
      }
      return await super.owner(r);
    } finally {
      inHistory--;
    }
  }

  @override
  void handlers(FakeDsh host) {
    super.handlers(host);
    host.handlers['session/list'] = (_) => {
      'ok': true,
      'value': {
        'items': [
          summary('chat-main', '当前主聊天', 'dsh-go-companion', 100),
          for (var i = 1; i <= 8; i++) summary('work-$i', '合成工作$i', 'standard', 100 - i),
        ],
      },
    };
  }
}

const _paths = {
  'directory': '/api/session/list',
  'tasks': '/dsh-go/v1/muse/tasks',
  'pointer': '/dsh-go/v1/zy/main-chat',
  'intents': '/dsh-go/v1/zy/owner-intents',
  'history': '/dsh-go/v1/zy/approval-history',
};

class Rig {
  Rig(this.host, this.client, this.fixture);
  final FakeDsh host;
  final DshClient client;
  final PerfFixture fixture;
  Map<String, int> counts() => {
    for (final e in _paths.entries) e.key: host.requests.where((r) => r['path'] == e.value).length,
  };
  Map<String, int> since(Map<String, int> old) => {for (final e in counts().entries) e.key: e.value - old[e.key]!};
  static Future<Rig> start(WidgetTester t) async {
    usePhoneView(t);
    SharedPreferences.setMockInitialValues({});
    final previous = HttpOverrides.current;
    HttpOverrides.global = CompanionOfflineHttpOverrides();
    addTearDown(() => HttpOverrides.global = previous);
    final h = (await t.runAsync(FakeDsh.start))!;
    final f = PerfFixture();
    f.handlers(h);
    final c = (await t.runAsync(() async {
      final conn = DshConnection(h.baseUri);
      await conn.login(FakeDsh.token);
      final d = DshClient(conn, muxOptions: const MuxOptions(retryCaps: [Duration(milliseconds: 20)]));
      await d.mux.ready();
      return d;
    }))!;
    final pack = (await t.runAsync(() => PetPack.load('spark')))!;
    await t.pumpWidget(
      testApp(
        PetHub(pack: pack),
        overrides: [activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: c, isLocal: true)))],
      ),
    );
    await waitUntil(t, () => find.text('活动记录').evaluate().isNotEmpty);
    await tab(t, 1);
    final rig = Rig(h, c, f);
    await rig.ready(t);
    return rig;
  }

  Future<void> ready(WidgetTester t) async {
    final scroll = find.byType(Scrollable).first;
    if (scroll.evaluate().isNotEmpty) {
      t.state<ScrollableState>(scroll).position.jumpTo(0);
      await t.pump();
    }
    final refresh = find.byKey(const ValueKey('pet-hub-refresh'));
    await waitUntil(
      t,
      () => refresh.evaluate().isNotEmpty && t.widget<IconButton>(refresh).onPressed != null,
      label: 'approval idle',
    );
  }

  Map<String, Object?> approval(String id, String session) => {
    'type': 'waterfall',
    'event': 'approval/request',
    'eventId': id,
    'agentId': session,
    'request': {'toolName': 'write', 'callId': 'call-$id', 'reason': '合成新审批'},
  };
  Future<void> ask(WidgetTester t, String id, String session) => t.runAsync(() async {
    host.sockets.last.event(approval(id, session));
  });
  Future<void> cancel(WidgetTester t, String id) => t.runAsync(() async {
    host.sockets.last.event({'type': 'cancel', 'eventId': id});
  });
  Future<void> close(WidgetTester t) async {
    for (final gate in fixture.held.values) if (!gate.isCompleted) gate.complete();
    await t.pumpWidget(const SizedBox.shrink());
    var ended = false;
    Object? error;
    await t.runAsync(() async {
      unawaited(() async {
        try {
          await client.close();
          await host.close();
        } catch (e) {
          error = e;
        } finally {
          ended = true;
        }
      }());
    });
    final deadline = Stopwatch()..start();
    while (!ended && deadline.elapsed < const Duration(seconds: 10)) {
      await t.pump(const Duration(milliseconds: 100));
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10)));
    }
    expect(ended, isTrue, reason: 'Close test resources while both clocks progress');
    expect(error, isNull);
  }
}

void main() {
  setUpAll(loadTestFonts);
  testWidgets('60s approval idle actual transport request count', (t) async {
    final rig = await Rig.start(t);
    try {
      // Initial Activity's pending asynchronous reads must retire first.
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 150)));
      await t.pump();
      final baseline = rig.counts();
      final prior = rig.fixture.reads;
      await t.pump(const Duration(seconds: 30));
      await waitUntil(t, () => rig.fixture.reads >= prior + 1, label: 'first 30s owner poll');
      await rig.ready(t);
      rig.fixture.decided = true;
      await t.pump(const Duration(seconds: 30));
      await waitUntil(t, () => rig.fixture.reads >= prior + 2, label: 'second 30s owner poll');
      await rig.ready(t);
      final result = rig.since(baseline);
      debugPrint('PET_APPROVAL_IDLE ${jsonEncode(result)} maxHistory=${rig.fixture.maxHistory}');
      expect(result, {'directory': 0, 'tasks': 0, 'pointer': 2, 'intents': 2, 'history': 0});
      expect(find.byKey(const ValueKey('hub-approval-fixture-pending')), findsOneWidget);
      expect(find.byKey(const ValueKey('pet-hub-intent-confirm')), findsNothing);
      expect(t.takeException(), isNull);
    } finally {
      await rig.close(t);
    }
  });

  testWidgets('native approval burst coalesces affected sessions, 3 in flight, new event not dropped', (t) async {
    final rig = await Rig.start(t);
    try {
      final gate = Completer<void>();
      for (final id in ['work-6', 'work-7', 'work-8']) {
        rig.fixture.held[id] = gate;
      }
      final old = rig.counts();
      final beforePages = rig.fixture.pages.length;
      rig.fixture.maxHistory = 0;
      await t.runAsync(() async {
        for (final (id, session) in [('a6', 'work-6'), ('a7', 'work-7'), ('a8', 'work-8'), ('a7b', 'work-7')]) {
          rig.host.sockets.last.event(rig.approval(id, session));
        }
      });
      await waitUntil(
        t,
        () => rig.client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().length >= 5,
        label: 'all burst pending native requests',
      );
      await t.pump(const Duration(milliseconds: 600));
      await waitUntil(t, () => rig.fixture.inHistory == 3, label: 'three bounded parallel history reads');
      // This event arrives with all three reads blocked; it must not be lost.
      await rig.ask(t, 'a5', 'work-5');
      await waitUntil(
        t,
        () => rig.client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().any((e) => e.request.eventId == 'a5'),
        label: 'native pending delivered during read',
      );
      await reveal(t, find.byKey(const ValueKey('hub-approval-a5')));
      expect(find.byKey(const ValueKey('hub-approval-a5')), findsOneWidget);
      gate.complete();
      await rig.ready(t);
      await waitUntil(
        t,
        () => rig.fixture.pages.skip(beforePages).length >= 4,
        label: 'inflight event eventually fetched',
      );
      await rig.ready(t);
      final affected = rig.since(old);
      expect(affected['directory'], 0);
      expect(affected['tasks'], 0);
      expect(affected['history'], 4);
      expect(rig.fixture.pages.skip(beforePages).toSet(), {'work-5:null', 'work-6:null', 'work-7:null', 'work-8:null'});
      expect(rig.fixture.maxHistory, 3);
      debugPrint('PET_APPROVAL_BURST ${jsonEncode(affected)} maxParallel=${rig.fixture.maxHistory}');
      expect(t.takeException(), isNull);
    } finally {
      await rig.close(t);
    }
  });

  testWidgets('native cancel removes pending immediately and only its session retries durable late decision', (
    t,
  ) async {
    final rig = await Rig.start(t);
    try {
      final r = [
        record(21, 'tool/call', {
          'turn': 2,
          'step': 1,
          'callId': 'call-late',
          'name': 'write',
          'arguments': '{"path":"synthetic.txt"}',
        }),
        record(22, 'approval/asked', {
          'id': 'native-approval-late',
          'toolName': 'write',
          'callId': 'call-late',
          'reason': '合成待确认',
        }),
      ];
      rig.fixture.recordsBySession['work-8'] = r;
      await rig.ask(t, 'late', 'work-8');
      await waitUntil(
        t,
        () => rig.fixture.pages.contains('work-8:null'),
        label: 'original pending session history fetched',
      );
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('hub-approval-late')));
      expect(find.byKey(const ValueKey('hub-approval-late')), findsOneWidget);
      final start = rig.counts(), pageStart = rig.fixture.pages.length;
      await rig.cancel(t, 'late');
      await waitUntil(
        t,
        () => rig.client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().every(
          (e) => e.request.eventId != 'late',
        ),
        label: 'native cancel observed',
      );
      await t.pump(const Duration(milliseconds: 550));
      await waitUntil(
        t,
        () => rig.fixture.pages.length > pageStart,
        label: 'first cancel read before native decision persists',
      );
      await rig.ready(t);
      expect(find.byKey(const ValueKey('hub-approval-late')), findsNothing);
      rig.fixture.recordsBySession['work-8'] = [
        ...r,
        record(23, 'approval/decided', {'id': 'native-approval-late', 'outcome': 'rejected'}),
      ];
      await t.pump(const Duration(milliseconds: 900));
      await waitUntil(
        t,
        () => rig.fixture.pages.length >= pageStart + 2,
        label: 'bounded follow-up finds durable decision',
      );
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('approval-history-work-8-23')));
      expect(find.byKey(const ValueKey('approval-history-work-8-23')), findsOneWidget);
      final delta = rig.since(start);
      expect(delta['directory'], 0);
      expect(delta['tasks'], 0);
      expect(delta['history'], 2);
      expect(rig.fixture.pages.skip(pageStart).toSet(), {'work-8:null'});
      debugPrint('PET_APPROVAL_LATE_CANCEL ${jsonEncode(delta)}');
      expect(t.takeException(), isNull);
    } finally {
      await rig.close(t);
    }
  });

  testWidgets('hidden route and suspended app stop polls and resume catch up without losing approval', (t) async {
    final rig = await Rig.start(t);
    try {
      final nav = Navigator.of(t.element(find.byType(PetHub)));
      unawaited(nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('遮住宠物页')))));
      await t.pump(const Duration(milliseconds: 350));
      final before = rig.counts();
      await rig.ask(t, 'hidden', 'work-8');
      await waitUntil(
        t,
        () => rig.client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().any(
          (e) => e.request.eventId == 'hidden',
        ),
        label: 'hidden native pending delivered',
      );
      await t.pump(const Duration(seconds: 65));
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
      expect(rig.since(before).values.every((n) => n == 0), isTrue);
      nav.pop();
      await t.pump(const Duration(milliseconds: 350));
      await waitUntil(t, () => rig.counts()['directory']! > before['directory']!, label: 'visible compensation');
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('hub-approval-hidden')));
      expect(find.byKey(const ValueKey('hub-approval-hidden')), findsOneWidget);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      await t.pump();
      final background = rig.counts();
      await t.pump(const Duration(seconds: 65));
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
      expect(rig.since(background).values.every((n) => n == 0), isTrue);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pump();
      await waitUntil(t, () => rig.counts()['directory']! > background['directory']!, label: 'app resume compensation');
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('hub-approval-hidden')));
      expect(find.byKey(const ValueKey('hub-approval-hidden')), findsOneWidget);
      debugPrint('PET_APPROVAL_VISIBILITY hidden=0 background=0 resumed=true');
      expect(t.takeException(), isNull);
    } finally {
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await rig.close(t);
    }
  });

  testWidgets('expired proposal disappears on local deadline and polls only owner intent', (t) async {
    final rig = await Rig.start(t);
    try {
      final refresh = find.byKey(const ValueKey('pet-hub-refresh'));
      rig.fixture.confirmExpiry = DateTime.now().add(const Duration(seconds: 3));
      await t.tap(refresh);
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('pet-hub-intent-confirm')));
      expect(find.byKey(const ValueKey('pet-hub-intent-confirm')), findsOneWidget);
      final old = rig.counts();
      await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 3)));
      await t.pump(const Duration(seconds: 4));
      await waitUntil(t, () => rig.counts()['intents']! > old['intents']!, label: 'expiry owner snapshot');
      await rig.ready(t);
      expect(find.byKey(const ValueKey('pet-hub-intent-confirm')), findsNothing);
      expect(rig.since(old)['history'], 0);
      expect(rig.since(old)['directory'], 0);
      expect(rig.since(old)['tasks'], 0);
      expect(t.takeException(), isNull);
    } finally {
      await rig.close(t);
    }
  });

  testWidgets('real Mux reconnect retires old window and restores new pending with full compensation', (t) async {
    final rig = await Rig.start(t);
    try {
      final oldGeneration = rig.client.mux.generation!.number, old = rig.counts();
      rig.host.pendingWaterfalls
        ..clear()
        ..add(rig.approval('generation-two', 'work-8'));
      await t.runAsync(() => rig.host.sockets.last.ws.close(1001, 'synthetic network drop'));
      await waitUntil(
        t,
        () => (rig.client.mux.generation?.number ?? 0) > oldGeneration,
        label: 'actual replacement Mux generation',
      );
      await waitUntil(t, () => rig.counts()['directory']! > old['directory']!, label: 'generation compensation');
      await rig.ready(t);
      expect(find.byKey(const ValueKey('hub-approval-fixture-pending')), findsNothing);
      await reveal(t, find.byKey(const ValueKey('hub-approval-generation-two')));
      expect(find.byKey(const ValueKey('hub-approval-generation-two')), findsOneWidget);
      expect(rig.since(old)['history']! >= 6, isTrue);
      debugPrint(
        'PET_APPROVAL_GENERATION ${rig.client.mux.generation?.number} recovered=${jsonEncode(rig.since(old))}',
      );
      expect(t.takeException(), isNull);
    } finally {
      await rig.close(t);
    }
  });

  testWidgets('held old-generation HTTP history cannot overwrite restored current native approval', (t) async {
    final rig = await Rig.start(t);
    final gate = Completer<void>();
    try {
      final originalGeneration = rig.client.mux.generation!.number;
      rig.fixture.recordsBySession['work-8'] = [
        record(24, 'approval/asked', {'id': 'stale-allowed', 'toolName': 'write', 'callId': 'call-old-held'}),
        record(25, 'approval/decided', {'id': 'stale-allowed', 'outcome': 'allowed-once'}),
      ];
      rig.fixture.held['work-8'] = gate;
      await rig.ask(t, 'old-held', 'work-8');
      await waitUntil(t, () => rig.fixture.inHistory == 1, label: 'old generation actual HTTP blocked');
      rig.fixture.held.remove('work-8');
      rig.fixture.recordsBySession['work-8'] = [
        record(26, 'approval/asked', {'id': 'new-reject', 'toolName': 'write', 'callId': 'call-new-gen'}),
        record(27, 'approval/decided', {'id': 'new-reject', 'outcome': 'rejected'}),
      ];
      rig.host.pendingWaterfalls
        ..clear()
        ..add(rig.approval('new-gen', 'work-8'));
      await t.runAsync(() => rig.host.sockets.last.ws.close(1001, 'synthetic old read loss'));
      await waitUntil(
        t,
        () => (rig.client.mux.generation?.number ?? 0) > originalGeneration,
        label: 'actual new generation before stale body',
      );
      await waitUntil(t, () => rig.fixture.pages.contains('work-8:null'), label: 'new-generation native history read');
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('approval-history-work-8-27')));
      expect(find.byKey(const ValueKey('approval-history-work-8-27')), findsOneWidget);
      gate.complete(); // old HTTP response now arrives after new snapshot.
      await waitUntil(t, () => rig.fixture.inHistory == 0, label: 'old held body delivered');
      await t.pump(const Duration(milliseconds: 400));
      expect(find.byKey(const ValueKey('approval-history-work-8-27')), findsOneWidget);
      expect(find.byKey(const ValueKey('approval-history-work-8-25')), findsNothing);
      expect(find.byKey(const ValueKey('hub-approval-old-held')), findsNothing);
      debugPrint(
        'PET_APPROVAL_STALE_BODY oldGen=$originalGeneration current=${rig.client.mux.generation?.number} retired=true',
      );
      expect(t.takeException(), isNull);
    } finally {
      if (!gate.isCompleted) gate.complete();
      await rig.close(t);
    }
  });

  testWidgets('failed affected history retains evidence but marks it incomplete and manual retry restores proof', (
    t,
  ) async {
    final rig = await Rig.start(t);
    try {
      rig.fixture.recordsBySession['work-8'] = [
        record(23, 'approval/asked', {'id': 'known-old', 'toolName': 'write', 'callId': 'call-known-old'}),
        record(24, 'approval/decided', {'id': 'known-old', 'outcome': 'allowed-once'}),
      ];
      await rig.ask(t, 'known', 'work-8');
      await waitUntil(t, () => rig.fixture.pages.contains('work-8:null'), label: 'actual prior evidence');
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('approval-history-work-8-24')));
      rig.fixture.failHistory.add('work-8');
      final start = rig.fixture.pages.length;
      await rig.ask(t, 'new-failure', 'work-8');
      await waitUntil(t, () => rig.fixture.pages.length > start, label: 'only affected page failed');
      await rig.ready(t);
      final partial = find.textContaining('部分历史读取失败');
      await reveal(t, partial);
      expect(partial, findsOneWidget);
      await reveal(t, find.byKey(const ValueKey('approval-history-work-8-24')));
      expect(find.byKey(const ValueKey('approval-history-work-8-24')), findsOneWidget);
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('hub-approval-new-failure')));
      expect(find.byKey(const ValueKey('hub-approval-new-failure')), findsOneWidget);
      rig.fixture.failHistory.clear();
      await rig.ready(t);
      await t.tap(find.byKey(const ValueKey('pet-hub-refresh')));
      await rig.ready(t);
      await reveal(t, find.byKey(const ValueKey('approval-history-work-8-24')));
      expect(partial, findsNothing);
      expect(find.byKey(const ValueKey('approval-history-work-8-24')), findsOneWidget);
      expect(t.takeException(), isNull);
    } finally {
      await rig.close(t);
    }
  });
}
