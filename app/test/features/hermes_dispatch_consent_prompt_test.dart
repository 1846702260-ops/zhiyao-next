import 'package:dsh_app/state/hermes_dispatch_consent.dart';
import 'package:dsh_app/state/hermes_work_event_adapter.dart';
import 'package:dsh_app/state/hermes_work_jobs_wire.dart';
import 'package:dsh_app/ui/features/hermes_dispatch_consent_prompt.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const connection = HermesWorkConnection(hostId: 'host-test', connectionId: 'conn-test', generation: 1);
const session = 'session-test';
final now = DateTime.utc(2026, 12, 15);

class FakeAuthenticatedTransport implements AuthenticatedDispatchTransport {
  int calls = 0;
  @override
  Future<HermesDispatchReceipt> approve({
    required HermesWorkConnection connection,
    required String sessionId,
    required String proposalKind,
    required String taskId,
  }) async {
    calls += 1;
    return HermesDispatchReceipt(jobId: 'host-job-id', taskId: taskId, owner: sessionId);
  }
}

HermesDispatchProposal proposal(String id) => HermesDispatchProposal(
  kind: hermesSyntheticReadonlyList,
  connection: connection,
  sessionId: session,
  taskId: id,
  expiresAt: now.add(const Duration(seconds: 30)),
);

HermesDispatchConsentController setup(FakeAuthenticatedTransport transport, {bool enabled = false}) =>
    HermesDispatchConsentController(
      transport: transport,
      connection: connection,
      sessionId: session,
      now: () => now,
      enabled: enabled,
      onAuthorizedJob: ({required HermesWorkActiveScope scope, required String jobId, required String taskId}) =>
          jobId == 'host-job-id' && scope.sessionId == session,
    );

Widget view(HermesDispatchConsentController controller) => MaterialApp(
  home: Scaffold(
    body: HermesDispatchConsentPrompt(controller: controller, hostLabel: '隔离测试主机', sessionLabel: '测试工作会话'),
  ),
);

void main() {
  testWidgets('a disabled capability never exposes approval or sends on build', (tester) async {
    final transport = FakeAuthenticatedTransport();
    final controller = setup(transport);
    expect(controller.offerProposal(proposal('one')), isFalse);
    await tester.pumpWidget(view(controller));
    expect(find.text('批准'), findsNothing);
    expect(transport.calls, 0);
  });

  testWidgets('cancel has no dispatch; explicit button sends once', (tester) async {
    final transport = FakeAuthenticatedTransport();
    final controller = setup(transport, enabled: true);
    expect(controller.offerProposal(proposal('cancel')), isTrue);
    await tester.pumpWidget(view(controller));
    expect(find.text('隔离测试主机'), findsOneWidget);
    expect(find.text('测试工作会话'), findsOneWidget);
    expect(transport.calls, 0);
    await tester.tap(find.text('拒绝'));
    await tester.pump();
    expect(transport.calls, 0);
    expect(find.text('批准'), findsNothing);
    expect(controller.offerProposal(proposal('confirm')), isTrue);
    await tester.pumpWidget(view(controller));
    await tester.tap(find.text('批准'));
    await tester.pumpAndSettle();
    expect(transport.calls, 1);
    expect(find.text('批准'), findsNothing);
  });

  testWidgets('a previously rendered button cannot approve a replacement', (tester) async {
    final transport = FakeAuthenticatedTransport();
    final controller = setup(transport, enabled: true);
    expect(controller.offerProposal(proposal('one')), isTrue);
    await tester.pumpWidget(view(controller));
    final oldOnPressed = tester.widget<FilledButton>(find.byType(FilledButton)).onPressed!;
    expect(controller.offerProposal(proposal('another')), isTrue);
    oldOnPressed();
    await tester.pumpAndSettle();
    expect(transport.calls, 0);
    expect(find.text('批准'), findsOneWidget);
    await tester.tap(find.text('批准'));
    await tester.pumpAndSettle();
    expect(transport.calls, 1);
  });
}
