import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'hermes_work_event_adapter.dart';
import 'hermes_work_jobs_wire.dart';

final hermesWorkJobsWireProvider = NotifierProvider<HermesWorkJobsWireNotifier, HermesWorkJobsWireState>(
  HermesWorkJobsWireNotifier.new,
);

/// In-memory Riverpod wrapper around [HermesWorkJobsWire].
///
/// It does not watch jobsProvider and does not initiate any request or stream.
/// Existing JobsPage/jobsProvider data is passed in explicitly by callers.
class HermesWorkJobsWireNotifier extends Notifier<HermesWorkJobsWireState> {
  late HermesWorkJobsWire _wire;

  @override
  HermesWorkJobsWireState build() {
    _wire = HermesWorkJobsWire();
    return _wire.state;
  }

  HermesWorkWireResult activateTrustedScope({
    required HermesWorkConnection connection,
    required String currentSessionId,
  }) {
    final HermesWorkWireResult result = _wire.activateTrustedScope(
      connection: connection,
      currentSessionId: currentSessionId,
    );
    _syncState();
    return result;
  }

  HermesWorkWireResult bindAuthorizedJob({
    required HermesWorkActiveScope scope,
    required String jobId,
    required String taskId,
  }) {
    final HermesWorkWireResult result = _wire.bindAuthorizedJob(scope: scope, jobId: jobId, taskId: taskId);
    _syncState();
    return result;
  }

  HermesWorkWireResult receiveOfficialTerminalFrame({
    required HermesWorkActiveScope scope,
    required HermesWorkOfficialTerminalFrame frame,
    required Iterable<HermesWorkJobIdentity> jobs,
  }) {
    final HermesWorkWireResult result = _wire.receiveOfficialTerminalFrame(scope: scope, frame: frame, jobs: jobs);
    _syncState();
    return result;
  }

  void clearTrustedScope() {
    _wire.clearTrustedScope();
    _syncState();
  }

  /// Use only in the existing authenticated followJob callback. A caller must
  /// capture the verified active scope at subscription time, never infer it
  /// from a frame, stdout, or model output.
  HermesWorkWireResult receiveTrustedJobFrame({
    required HermesWorkActiveScope capturedScope,
    required JobFrame frame,
    required Iterable<JobInfo> jobs,
  }) {
    if (frame is! JobStatusChanged) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.frameNotTerminal);
    }
    final job = frame.job;
    final outcome = switch (job.status) {
      'completed' => HermesHostJobState.completed,
      'failed' => HermesHostJobState.failed,
      'killed' => HermesHostJobState.killed,
      _ => null,
    };
    if (outcome == null) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.frameNotTerminal);
    }
    return receiveOfficialTerminalFrame(
      scope: capturedScope,
      frame: HermesWorkOfficialTerminalFrame(
        connection: capturedScope.connection,
        sessionId: capturedScope.sessionId,
        owner: job.owner,
        jobId: job.id,
        state: outcome,
      ),
      jobs: jobs.map((j) => HermesWorkJobIdentity(id: j.id, owner: j.owner)),
    );
  }

  void _syncState() {
    final HermesWorkJobsWireState next = _wire.state;
    if (!identical(state, next)) {
      state = next;
    }
  }
}
