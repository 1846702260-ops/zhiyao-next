// Opt-in only: actual native synthetic-host approval -> real Flutter button -> receipt.
// Never run on a configured user host or with an actual owner's memory.
import 'dart:async';
import 'dart:io';

import 'package:dsh_app/ui/chat/widgets/approval_card.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../tooling/companion/offline_http.dart';

void main() {
  final env = Platform.environment;
  testWidgets(
    'synthetic native waterfall: real owner card and authorized deletion response',
    (tester) async {
      final base = Uri.parse(env['ZY_MEMORY_APPROVAL_BASE']!);
      expect(base.scheme, 'http');
      expect(base.host, '127.0.0.1');
      expect(base.port, greaterThan(1024));
      expect([3081, 18816], isNot(contains(base.port)));
      final original = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = original);
      final client = (await tester.runAsync(
        () => DshClient.connect(
          launchUrl: base
              .replace(
                path: '/',
                queryParameters: {'token': env['ZY_MEMORY_APPROVAL_TOKEN']!},
              )
              .toString(),
        ),
      ))!;
      addTearDown(client.close);
      final request = (await tester.runAsync(() async {
        await client.mux.ready();
        final marker = File(env['ZY_MEMORY_APPROVAL_READY']!);
        expect(await marker.exists(), isFalse);
        await marker.writeAsString('ready\n', flush: true);
        final end = DateTime.now().add(const Duration(seconds: 20));
        while (DateTime.now().isBefore(end)) {
          final actual = client.mux.pendingRequests
              .whereType<ApprovalRequestedEvent>()
              .map((e) => e.request)
              .where(
                (r) =>
                    r.sessionId == env['ZY_MEMORY_APPROVAL_SESSION'] &&
                    r.toolName == 'memos_owner_forget',
              );
          if (actual.isNotEmpty) return actual.single;
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
        throw TimeoutException('No synthetic native owner decision received');
      }))!;
      // Do not even render, let alone approve, an unknown target or fixture.
      expect(
        request.reason,
        allOf(contains(env['ZY_MEMORY_APPROVAL_TARGET']!), contains('珊瑚绿色')),
      );
      expect(request.eventId.isNotEmpty, isTrue);
      var decided = false;
      Object? failure;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: ApprovalCard(
                request: request,
                onRespond: (r, d) async {
                  try {
                    expect(d, ApprovalDecision.allowOnce);
                    await client.respondOwnerMemoryCard(
                      r,
                      d,
                      scopeCurrent: () =>
                          r.sessionId == env['ZY_MEMORY_APPROVAL_SESSION'],
                    );
                    decided = true;
                  } catch (e) {
                    failure = e;
                    rethrow;
                  }
                },
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text(request.reason!), findsOneWidget);
      final grant = find.byKey(const ValueKey('memory-forget-allow'));
      await tester.ensureVisible(grant);
      await tester.pumpAndSettle();
      expect(grant.hitTestable(), findsOneWidget);
      await tester.runAsync(() => tester.tap(grant));
      // A socket completion and native cancellation can arrive in separate
      // turns. Pump Flutter frames while the real loopback HTTP/WS makes progress.
      for (var i = 0; i < 200 && !decided && failure == null; i++) {
        await tester.pump(const Duration(milliseconds: 16));
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 25)));
      }
      expect(failure, isNull);
      expect(decided, isTrue);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    },
    skip: env['ZY_MEMORY_APPROVAL_TEST'] != 'isolated-synthetic-v1',
  );
}
