import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_client/dsh_client.dart';
import 'package:dsh_app/notify/chat_alerts.dart';
import 'package:dsh_app/ui/chat/widgets/approval_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../support/test_fonts.dart';
import 'support/session_sync_host.dart';

const reason = '仅删除这条长期记忆（样例 S-18，版本 3）：偏好使用深色背景。原始聊天记录保留。';
const request = ApprovalRequest(
  eventId: 'forget-event',
  sessionId: 'S',
  callId: 'call-3',
  toolName: 'memos_owner_forget',
  reason: reason,
);
const path = '/dsh-go/v1/zy/memory-forget-confirm';

class Peer {
  Peer(this.host, this.client);
  final FakeDsh host;
  final DshClient client;
  final order = <String>[];
  final calls = <Map>[];
  int status = 200;
  bool wrongReceipt = false;
  Completer<void>? hold;
  static Future<Peer> start() async {
    final h = await FakeDsh.start();
    final c = DshConnection(h.baseUri);
    await c.login(FakeDsh.token);
    final p = Peer(h, DshClient(c));
    h.customOwnerHttp = (req) async {
      if (req.uri.path != path) return false;
      final body = jsonDecode(await utf8.decoder.bind(req).join()) as Map;
      p.calls.add(body);
      p.order.add('http');
      expect(req.method, 'POST');
      expect(req.headers.value('origin'), h.baseUri.origin);
      expect(req.headers.contentType?.mimeType, 'application/json');
      await p.hold?.future;
      req.response.statusCode = p.status;
      req.response.headers.contentType = ContentType.json;
      req.response.write(
        jsonEncode({'v': 1, 'ok': true, 'accepted': true, ...body, if (p.wrongReceipt) 'approvalId': 'other'}),
      );
      await req.response.close();
      return true;
    };
    h.handlers[r'$events/result'] = (args) {
      expect(args['eventId'], request.eventId);
      p.order.add((args['outcome']! as Map)['value'] as String);
      return {'ok': true};
    };
    await p.client.mux.ready();
    h.sockets.last.event({
      'type': 'waterfall',
      'event': 'approval/request',
      'eventId': request.eventId,
      'agentId': request.sessionId,
      'request': {'toolName': request.toolName, 'callId': request.callId, 'reason': request.reason},
    });
    await waitSync(() => p.client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().isNotEmpty, 'native pending');
    return p;
  }

  Future<void> close() async {
    if (hold?.isCompleted == false) hold!.complete();
    await client.close();
    await host.close();
  }

  Future<void> click(ApprovalDecision d) => client.respondOwnerMemoryCard(request, d, scopeCurrent: () => true);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  Future<void> scenario(Future<void> Function(Peer) run) => HttpOverrides.runWithHttpOverrides(() async {
    final p = await Peer.start();
    try {
      await run(p);
    } finally {
      await p.close();
    }
  }, RealSyncHttp());
  for (final d in [ApprovalDecision.allowOnce, ApprovalDecision.reject]) {
    test(
      'one explicit ${d.name} sends matching fixed-path receipt then native outcome',
      () => scenario((p) async {
        expect(p.order, isEmpty);
        await expectLater(p.client.respondApproval(request, d), throwsA(isA<DshProtocolException>()));
        expect(p.order, isEmpty);
        await p.click(d);
        expect(p.order, ['http', d.wire]);
        expect(p.calls.single, {
          'sessionId': 'S',
          'approvalId': 'forget-event',
          'decision': d == ApprovalDecision.allowOnce ? 'allow' : 'deny',
        });
        await expectLater(p.click(d), throwsA(isA<DshProtocolException>()));
        expect(p.order.length, 2);
      }),
    );
  }
  for (final status in [401, 403, 404, 409, 503]) {
    test(
      'HTTP $status never sends a native authorization',
      () => scenario((p) async {
        p.status = status;
        await expectLater(p.click(ApprovalDecision.allowOnce), throwsA(isA<DshProtocolException>()));
        expect(p.order, ['http']);
      }),
    );
  }
  test(
    'mismatched verified receipt and mismatched memory reason cannot grant',
    () => scenario((p) async {
      const other = ApprovalRequest(
        eventId: 'forget-event',
        sessionId: 'S',
        callId: 'call-3',
        toolName: 'memos_owner_forget',
        reason: 'stale',
      );
      await expectLater(
        p.client.respondOwnerMemoryCard(other, ApprovalDecision.allowOnce, scopeCurrent: () => true),
        throwsA(isA<DshProtocolException>()),
      );
      expect(p.order, isEmpty);
      p.wrongReceipt = true;
      await expectLater(p.click(ApprovalDecision.allowOnce), throwsA(isA<DshProtocolException>()));
      expect(p.order, ['http']);
    }),
  );
  test(
    'concurrent tap and stale scope after trusted receipt do not submit',
    () => scenario((p) async {
      p.hold = Completer<void>();
      var live = true;
      final first = p.client.respondOwnerMemoryCard(request, ApprovalDecision.allowOnce, scopeCurrent: () => live);
      await waitSync(() => p.calls.isNotEmpty, 'POST alive');
      await expectLater(p.click(ApprovalDecision.reject), throwsA(isA<DshProtocolException>()));
      live = false;
      p.hold!.complete();
      await expectLater(first, throwsA(isA<DshProtocolException>()));
      expect(p.order, ['http']);
    }),
  );
  test(
    'cancelled waterfall while consent is in flight cannot complete',
    () => scenario((p) async {
      p.hold = Completer<void>();
      final first = p.click(ApprovalDecision.allowOnce);
      await waitSync(() => p.calls.isNotEmpty, 'POST alive');
      p.host.sockets.last.event({'type': 'cancel', 'eventId': request.eventId});
      await waitSync(() => p.client.mux.pendingRequests.isEmpty, 'actual cancel');
      p.hold!.complete();
      await expectLater(first, throwsA(isA<DshProtocolException>()));
      expect(p.order, ['http']);
    }),
  );
  test('notification text never discloses selected private memory', () {
    expect(approvalText(request), isNot(contains('S-18')));
  });
  for (final dark in [false, true]) {
    testWidgets('native card ${dark ? "dark" : "light"}: no bulk grant, full reason; real tap sends exactly once', (
      t,
    ) async {
      late Peer p;
      await t.runAsync(() async {
        p = await HttpOverrides.runWithHttpOverrides(Peer.start, RealSyncHttp());
        await loadTestFonts();
      });
      addTearDown(() => p.close());
      t.view.physicalSize = const Size(320, 580);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final key = GlobalKey();
      var broader = 0;
      await t.pumpWidget(
        MaterialApp(
          locale: const Locale('zh'),
          supportedLocales: const [Locale('en'), Locale('zh')],
          localizationsDelegates: const [
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          theme: ThemeData(brightness: dark ? Brightness.dark : Brightness.light, fontFamily: sansFamily),
          home: Scaffold(
            body: Center(
              child: RepaintBoundary(
                key: key,
                child: ApprovalCard(
                  request: request,
                  onRespond: (r, d) => p.client.respondOwnerMemoryCard(r, d, scopeCurrent: () => true),
                  onAllowAll: (_) async {
                    broader++;
                  },
                  onAllowAlways: (_) async {
                    broader++;
                  },
                ),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(reason), findsOneWidget);
      expect(find.text('允许本次'), findsOneWidget);
      expect(find.text('拒绝'), findsOneWidget);
      expect(find.textContaining('全部允许'), findsNothing);
      expect(p.order, isEmpty);
      final dir = Platform.environment['ZY_APPROVAL_EVIDENCE'];
      if (dir != null) {
        final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        await t.runAsync(() async {
          final image = await boundary.toImage(pixelRatio: 2);
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          await Directory(dir).create(recursive: true);
          await File('$dir/memory-card-${dark ? "dark" : "light"}.png').writeAsBytes(bytes!.buffer.asUint8List());
          image.dispose();
        });
      }
      await t.runAsync(() async {
        await t.tap(find.byKey(ValueKey(dark ? 'memory-forget-deny' : 'memory-forget-allow')));
        await waitSync(() => p.order.length >= 2, 'native outcome after real button');
      });
      await t.pumpAndSettle();
      expect(p.order, ['http', dark ? 'rejected' : 'allowed-once']);
      expect(broader, 0);
      expect(t.takeException(), isNull);
    });
  }
}
