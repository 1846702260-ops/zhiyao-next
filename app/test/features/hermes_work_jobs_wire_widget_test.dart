import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dsh_app/state/hermes_work_event_adapter.dart';
import 'package:dsh_app/state/hermes_work_jobs_provider.dart';
import 'package:dsh_app/state/hermes_work_jobs_wire.dart';
import 'package:dsh_app/state/hermes_work_receipt.dart';
import 'package:dsh_app/ui/features/hermes_work_receipt_slot.dart';
import 'package:dsh_app/ui/features/hermes_work_receipt_tile.dart';

const String _sessionId = 'session-A';
const String _jobId = 'job-1';
const String _taskId = 'task-1';

HermesWorkConnection _connection() {
  return const HermesWorkConnection(hostId: 'host-1', connectionId: 'conn-1', generation: 2);
}

HermesWorkStatusProjection _completedProjection() {
  final HermesWorkJobsWire wire = HermesWorkJobsWire();
  final HermesWorkWireResult activation = wire.activateTrustedScope(
    connection: _connection(),
    currentSessionId: _sessionId,
  );
  expect(activation.isAccepted, isTrue);

  final HermesWorkActiveScope scope = wire.state.activeScope!;
  final HermesWorkWireResult bind = wire.bindAuthorizedJob(scope: scope, jobId: _jobId, taskId: _taskId);
  expect(bind.isAccepted, isTrue);

  final HermesWorkWireResult result = wire.receiveOfficialTerminalFrame(
    scope: scope,
    frame: HermesWorkOfficialTerminalFrame(
      connection: _connection(),
      sessionId: _sessionId,
      owner: _sessionId,
      jobId: _jobId,
      state: HermesHostJobState.completed,
    ),
    jobs: <HermesWorkJobIdentity>[const HermesWorkJobIdentity(id: _jobId, owner: _sessionId)],
  );
  expect(result.isAccepted, isTrue);
  return result.projection!;
}

void main() {
  test('only host terminal frames with a verified owner reach the projection', () {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final notifier = container.read(hermesWorkJobsWireProvider.notifier);
    notifier.activateTrustedScope(connection: _connection(), currentSessionId: _sessionId);
    final scope = container.read(hermesWorkJobsWireProvider).activeScope!;
    expect(notifier.bindAuthorizedJob(scope: scope, jobId: _jobId, taskId: _taskId).isAccepted, isTrue);
    const real = JobInfo(id: _jobId, kind: 'fixture', label: 'do not parse', status: 'completed', owner: _sessionId);
    const foreign = JobInfo(id: _jobId, kind: 'fixture', label: 'ignored', status: 'completed', owner: 'wrong-session');
    expect(
      notifier
          .receiveTrustedJobFrame(
            capturedScope: scope,
            frame: const JobOutput([JobChunk(text: 'completed')]),
            jobs: [real],
          )
          .problem,
      HermesWorkWireProblem.frameNotTerminal,
    );
    expect(
      notifier
          .receiveTrustedJobFrame(capturedScope: scope, frame: const JobStatusChanged(foreign), jobs: [real])
          .problem,
      HermesWorkWireProblem.jobOwnerMismatch,
    );
    expect(container.read(hermesWorkJobsWireProvider).receipts, isEmpty);
    expect(
      notifier
          .receiveTrustedJobFrame(capturedScope: scope, frame: const JobStatusChanged(real), jobs: [real])
          .projection
          ?.isCompletedAndDelivered,
      isTrue,
    );
    notifier.clearTrustedScope();
    expect(container.read(hermesWorkJobsWireProvider).receipts, isEmpty);
    expect(
      notifier.receiveTrustedJobFrame(capturedScope: scope, frame: const JobStatusChanged(real), jobs: [real]).problem,
      HermesWorkWireProblem.noActiveScope,
    );
  });

  test('provider stays in-memory and requires activation, binding and owner', () {
    final ProviderContainer container = ProviderContainer();
    addTearDown(container.dispose);

    final HermesWorkJobsWireNotifier notifier = container.read(hermesWorkJobsWireProvider.notifier);

    final HermesWorkJobsWireState initial = container.read(hermesWorkJobsWireProvider);
    expect(initial.activeScope, isNull);
    expect(initial.receipts.isEmpty, isTrue);

    final HermesWorkWireResult activation = notifier.activateTrustedScope(
      connection: _connection(),
      currentSessionId: _sessionId,
    );
    expect(activation.isAccepted, isTrue);

    final HermesWorkActiveScope scope = container.read(hermesWorkJobsWireProvider).activeScope!;

    final HermesWorkWireResult beforeBind = notifier.receiveOfficialTerminalFrame(
      scope: scope,
      frame: HermesWorkOfficialTerminalFrame(
        connection: _connection(),
        sessionId: _sessionId,
        owner: _sessionId,
        jobId: _jobId,
        state: HermesHostJobState.completed,
      ),
      jobs: <HermesWorkJobIdentity>[const HermesWorkJobIdentity(id: _jobId, owner: _sessionId)],
    );
    expect(beforeBind.isRejected, isTrue);
    expect(container.read(hermesWorkJobsWireProvider).receipts.isEmpty, isTrue);

    final HermesWorkWireResult bind = notifier.bindAuthorizedJob(scope: scope, jobId: _jobId, taskId: _taskId);
    expect(bind.isAccepted, isTrue);

    final HermesWorkWireResult ownerRejected = notifier.receiveOfficialTerminalFrame(
      scope: scope,
      frame: HermesWorkOfficialTerminalFrame(
        connection: _connection(),
        sessionId: _sessionId,
        owner: _sessionId,
        jobId: _jobId,
        state: HermesHostJobState.completed,
      ),
      jobs: <HermesWorkJobIdentity>[const HermesWorkJobIdentity(id: _jobId, owner: null)],
    );
    expect(ownerRejected.isRejected, isTrue);
    expect(container.read(hermesWorkJobsWireProvider).receipts.isEmpty, isTrue);

    final HermesWorkWireResult accepted = notifier.receiveOfficialTerminalFrame(
      scope: scope,
      frame: HermesWorkOfficialTerminalFrame(
        connection: _connection(),
        sessionId: _sessionId,
        owner: _sessionId,
        jobId: _jobId,
        state: HermesHostJobState.completed,
      ),
      jobs: <HermesWorkJobIdentity>[const HermesWorkJobIdentity(id: _jobId, owner: _sessionId)],
    );
    expect(accepted.isAccepted, isTrue);

    final HermesWorkJobsWireState latest = container.read(hermesWorkJobsWireProvider);
    final Map<String, HermesWorkStatusProjection> visible = latest.visibleReceipts(
      sessionId: _sessionId,
      jobs: <HermesWorkJobIdentity>[const HermesWorkJobIdentity(id: _jobId, owner: _sessionId)],
    );
    expect(visible[_jobId]?.status, HermesWorkStatus.completedDelivered);
    expect(visible[_jobId]?.isCompletedAndDelivered, isTrue);
  });

  testWidgets('slot renders only for matching owner and current session', (WidgetTester tester) async {
    final HermesWorkStatusProjection projection = _completedProjection();
    final Map<String, HermesWorkStatusProjection> receipts = <String, HermesWorkStatusProjection>{_jobId: projection};

    Widget build({String? owner, required Map<String, HermesWorkStatusProjection> map}) {
      return MaterialApp(
        home: Scaffold(
          body: HermesWorkReceiptSlot(sessionId: _sessionId, jobId: _jobId, jobOwner: owner, receipts: map),
        ),
      );
    }

    await tester.pumpWidget(build(owner: _sessionId, map: receipts));
    expect(find.text(HermesWorkReceiptTile.completedDeliveredLabel), findsOneWidget);
    expect(find.textContaining(_jobId), findsNothing);
    expect(find.textContaining(_sessionId), findsNothing);

    await tester.pumpWidget(build(owner: null, map: receipts));
    expect(find.byType(HermesWorkReceiptTile), findsNothing);

    await tester.pumpWidget(build(owner: 'session-B', map: receipts));
    expect(find.byType(HermesWorkReceiptTile), findsNothing);

    await tester.pumpWidget(build(owner: _sessionId, map: const <String, HermesWorkStatusProjection>{}));
    expect(find.byType(HermesWorkReceiptTile), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
