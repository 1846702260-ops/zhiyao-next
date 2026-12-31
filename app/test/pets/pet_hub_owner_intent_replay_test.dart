// Actual Flutter PetHub ↔ local authenticated HTTP+native Mux fixture.
// No real owner contents, provider calls, or live-host writes.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/pets/pet_hub.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import 'pet_hub_b25_repair_test.dart' show Fixture;
import 'pet_hub_test.dart' show tab, waitUntil, reveal;

class IntentFixture extends Fixture {
  IntentFixture() : super(emptyApprovals: false);
  bool mismatched = false;
  bool decided = false;
  int reads = 0, writes = 0;
  @override
  Map<String, Object?> get task => {
    ...super.task,
    'chat': {'sessionId': 'chat-main'},
  };

  Map<String, Object?> intent(String id, String phase, int seq, String label, {String? requestId, String? resultId}) =>
      {
        'v': 1,
        'intentId': id,
        'phase': phase,
        'seq': seq,
        'label': label,
        'requestId': ?requestId,
        'resultId': ?resultId,
        'action': 'work.standard-work',
        'expiresAtMs': DateTime.utc(2099).millisecondsSinceEpoch,
      };

  @override
  Future<bool> owner(HttpRequest r) async {
    if (r.uri.path != '/dsh-go/v1/zy/owner-intents') return super.owner(r);
    if (r.method != 'GET') writes++;
    reads++;
    r.response.statusCode = 200;
    r.response.headers.contentType = ContentType.json;
    r.response.write(
      jsonEncode({
        'v': 1,
        'ok': true,
        'sessionId': 'chat-main',
        'scopeId': mismatched ? 'foreign' : 'synthetic-owner',
        'mainRevision': revision,
        'coverage': 'complete',
        'throughSeq': 30,
        'pendingCount': decided ? 0 : 1,
        'pendingCountComplete': true,
        'items': [
          intent('orphan', 'unknown', 30, '真实受理结果待核实'),
          intent('refused', 'rejected', 29, '宿主未受理动作'),
          intent('done', 'completed', 28, '独立空间动作已经结束'),
          intent('linked', 'accepted', 27, '已关联任务不重复出现', requestId: 'request-fixture-123'),
          intent('confirm', decided ? 'revoked' : 'proposed', 26, '待主人确认的合成事项'),
          // Deliberate replay of older phase: newest native seq must win.
          intent('confirm', 'proposed', 25, '旧提案不得重新出现'),
        ],
      }),
    );
    await r.response.close();
    return true;
  }
}

Future<void> capture(WidgetTester tester, GlobalKey key, String name) async {
  final folder = Platform.environment['DSH_A2_UI_EVIDENCE'];
  if (folder == null) return;
  await tester.runAsync(() async {
    final render = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final img = await render.toImage(pixelRatio: 2);
    final bytes = await img.toByteData(format: ui.ImageByteFormat.png);
    await File('$folder/$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    img.dispose();
  });
}

void main() {
  setUpAll(loadTestFonts);
  for (final width in [319.0, 430.0]) {
    for (final brightness in Brightness.values) {
      testWidgets('PetHub canonical intent replay $width ${brightness.name}', (t) async {
        usePhoneView(t);
        t.view.physicalSize = Size(width * 2, width == 319 ? 1136 : 1864);
        SharedPreferences.setMockInitialValues({});
        final previous = HttpOverrides.current;
        HttpOverrides.global = CompanionOfflineHttpOverrides();
        addTearDown(() => HttpOverrides.global = previous);
        final host = (await t.runAsync(FakeDsh.start))!;
        final fixture = IntentFixture();
        fixture.handlers(host);
        final client = (await t.runAsync(() async {
          final conn = DshConnection(host.baseUri);
          await conn.login(FakeDsh.token);
          final c = DshClient(conn);
          await c.mux.ready();
          return c;
        }))!;
        var closed = false;
        Future<void> close() async {
          if (closed) return;
          closed = true;
          await client.close();
          await host.close();
        }

        addTearDown(close);
        final pack = (await t.runAsync(() => PetPack.load('spark')))!;
        final imageKey = GlobalKey();
        await t.pumpWidget(
          RepaintBoundary(
            key: imageKey,
            child: testApp(
              PetHub(pack: pack),
              brightness: brightness,
              overrides: [
                activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
              ],
            ),
          ),
        );
        await waitUntil(t, () => find.text('主聊天处理记录').evaluate().isNotEmpty, label: 'canonical snapshot');
        await reveal(t, find.byKey(const ValueKey('pet-hub-intent-orphan')));
        expect(find.text('结果待核实 · 未确认受理'), findsOneWidget);
        expect(find.byKey(const ValueKey('pet-hub-intent-linked')), findsNothing);
        expect(find.byKey(const ValueKey('pet-hub-intent-confirm')), findsNothing);
        expect(find.byKey(const ValueKey('muse-native-intent-status')), findsNothing);
        await capture(t, imageKey, 'B30-pet-activity-${width.toInt()}-${brightness.name}');
        await tab(t, 1);
        final refresh = find.byKey(const ValueKey('pet-hub-refresh'));
        Future<void> readyRefresh() async {
          t.state<ScrollableState>(find.byType(Scrollable).first).position.jumpTo(0);
          await t.pump();
          await waitUntil(
            t,
            () => refresh.evaluate().isNotEmpty && t.widget<IconButton>(refresh).onPressed != null,
            label: 'actual approval read completed before refresh',
          );
        }

        await readyRefresh();
        expect(find.byKey(const ValueKey('hub-approval-fixture-pending')), findsOneWidget);
        await reveal(t, find.byKey(const ValueKey('pet-hub-intent-confirm')));
        expect(find.text('待主人确认'), findsOneWidget);
        expect(find.text('旧提案不得重新出现'), findsNothing);
        expect(find.byKey(const ValueKey('pet-hub-intent-orphan')), findsNothing);
        expect(fixture.writes, 0);
        await capture(t, imageKey, 'B30-pet-approvals-${width.toInt()}-${brightness.name}');
        await readyRefresh();
        fixture.decided = true;
        final previousRead = fixture.reads;
        await t.tap(refresh);
        await readyRefresh();
        expect(fixture.reads, greaterThan(previousRead));
        expect(find.text('主聊天待确认事项'), findsNothing);
        expect(find.byKey(const ValueKey('pet-hub-intent-confirm')), findsNothing);
        await readyRefresh();
        fixture.mismatched = true;
        await t.tap(refresh);
        await readyRefresh();
        await reveal(t, find.textContaining('主聊天待确认记录未完整核实'));
        expect(find.textContaining('主聊天待确认记录未完整核实'), findsOneWidget);
        expect(find.byKey(const ValueKey('pet-hub-intent-confirm')), findsNothing);
        expect(fixture.writes, 0);
        expect(t.takeException(), isNull);
        await t.pumpWidget(const SizedBox.shrink());
        await t.runAsync(close);
      });
    }
  }
}
