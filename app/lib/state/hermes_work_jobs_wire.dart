import 'hermes_work_event_adapter.dart';
import 'hermes_work_receipt.dart';

/// Trusted active App-to-host scope supplied by the real connection observer.
///
/// This object never activates a scope by itself. Only
/// [HermesWorkJobsWire.activateTrustedScope] may change the active scope.
class HermesWorkActiveScope {
  const HermesWorkActiveScope({required this.connection, required this.sessionId});

  final HermesWorkConnection connection;
  final String sessionId;

  bool get isValid => connection.isValid && _hasText(sessionId);

  bool sameAs(HermesWorkActiveScope other) {
    return sessionId == other.sessionId && _sameConnection(connection, other.connection);
  }
}

/// Minimal identity mapped from an existing jobsProvider JobInfo.
///
/// Only structured job id and nullable owner are mapped. Label, chat text,
/// JobOutput, status text and logs are deliberately not inputs here.
class HermesWorkJobIdentity {
  const HermesWorkJobIdentity({required this.id, required this.owner});

  final String id;
  final String? owner;

  bool get isValid => _hasText(id);
}

/// Official terminal host frame mapped from an existing followJob event.
///
/// The frame is only accepted when its captured connection/session matches the
/// active trusted scope, its state is an official terminal state, and the job
/// is bound to an explicitly authorized jobId/taskId pair.
class HermesWorkOfficialTerminalFrame {
  const HermesWorkOfficialTerminalFrame({
    required this.connection,
    required this.sessionId,
    required this.owner,
    required this.jobId,
    required this.state,
  });

  final HermesWorkConnection connection;
  final String sessionId;
  final String? owner;
  final String jobId;
  final HermesHostJobState state;

  bool get isValid {
    return connection.isValid && _hasText(sessionId) && _hasText(jobId);
  }

  bool get isTerminalState {
    return state == HermesHostJobState.completed ||
        state == HermesHostJobState.failed ||
        state == HermesHostJobState.killed ||
        state == HermesHostJobState.unknown;
  }
}

class HermesWorkJobBinding {
  const HermesWorkJobBinding({required this.scope, required this.jobId, required this.taskId});

  final HermesWorkActiveScope scope;
  final String jobId;
  final String taskId;
}

class HermesWorkJobsWireState {
  HermesWorkJobsWireState({
    this.activeScope,
    Map<String, HermesWorkJobBinding> bindings = const <String, HermesWorkJobBinding>{},
    Map<String, HermesWorkStatusProjection> receipts = const <String, HermesWorkStatusProjection>{},
  }) : bindings = Map<String, HermesWorkJobBinding>.unmodifiable(bindings),
       receipts = Map<String, HermesWorkStatusProjection>.unmodifiable(receipts);

  final HermesWorkActiveScope? activeScope;
  final Map<String, HermesWorkJobBinding> bindings;
  final Map<String, HermesWorkStatusProjection> receipts;

  HermesWorkJobsWireState copyWith({
    HermesWorkActiveScope? activeScope,
    Map<String, HermesWorkJobBinding>? bindings,
    Map<String, HermesWorkStatusProjection>? receipts,
  }) {
    return HermesWorkJobsWireState(
      activeScope: activeScope ?? this.activeScope,
      bindings: bindings ?? this.bindings,
      receipts: receipts ?? this.receipts,
    );
  }

  /// Returns a receipt only when the job belongs to the current session,
  /// an active scope exists, and the job is still bound in that scope.
  HermesWorkStatusProjection? receiptForJob({required String sessionId, required HermesWorkJobIdentity job}) {
    final HermesWorkActiveScope? active = activeScope;
    if (active == null || active.sessionId != sessionId) {
      return null;
    }
    if (job.owner != sessionId) {
      return null;
    }

    final HermesWorkStatusProjection? receipt = receipts[job.id];
    if (receipt == null) {
      return null;
    }

    final HermesWorkJobBinding? binding = bindings[job.id];
    if (binding == null ||
        binding.jobId != job.id ||
        !binding.scope.sameAs(active) ||
        binding.taskId != receipt.taskId) {
      return null;
    }

    if (receipt.sessionId != sessionId) {
      return null;
    }

    return receipt;
  }

  /// UI-facing projection map keyed by job id. Only jobs owned by the current
  /// session and having a valid bound terminal receipt are included.
  Map<String, HermesWorkStatusProjection> visibleReceipts({
    required String sessionId,
    required Iterable<HermesWorkJobIdentity> jobs,
  }) {
    final Map<String, HermesWorkStatusProjection> visible = <String, HermesWorkStatusProjection>{};

    for (final HermesWorkJobIdentity job in jobs) {
      final HermesWorkStatusProjection? receipt = receiptForJob(sessionId: sessionId, job: job);
      if (receipt != null) {
        visible[job.id] = receipt;
      }
    }

    return visible;
  }
}

enum HermesWorkWireProblem {
  invalidScope,
  noActiveScope,
  staleScope,
  invalidAuthorizedJob,
  bindingConflict,
  bindRejected,
  invalidFrame,
  frameOriginMismatch,
  frameSessionMismatch,
  frameNotTerminal,
  notAuthorized,
  jobNotListed,
  jobAmbiguous,
  jobOwnerMismatch,
  adapterRejected,
  projectionUnavailable,
}

class HermesWorkWireResult {
  const HermesWorkWireResult.accepted({this.projection}) : isAccepted = true, problem = null, adapterProblem = null;

  const HermesWorkWireResult.rejected(this.problem, {this.adapterProblem}) : isAccepted = false, projection = null;

  final bool isAccepted;
  final HermesWorkStatusProjection? projection;
  final HermesWorkWireProblem? problem;
  final HermesWorkAdapterProblem? adapterProblem;

  bool get isRejected => !isAccepted;
}

/// In-memory safety wiring between the existing jobs/followJob data and the
/// tightened HermesWorkEventAdapter.
///
/// No I/O, no network, no storage, no new stream, no automatic dispatch, and no
/// retry. Only [activateTrustedScope] can change the active scope. Binding and
/// frame callbacks can only reject or produce a receipt within that scope.
class HermesWorkJobsWire {
  HermesWorkJobsWire({HermesWorkEventAdapter? adapter}) : _adapter = adapter ?? HermesWorkEventAdapter();

  final HermesWorkEventAdapter _adapter;
  HermesWorkJobsWireState _state = HermesWorkJobsWireState();

  HermesWorkJobsWireState get state => _state;

  /// Called only by the real connection observer.
  ///
  /// This is the sole method that activates the adapter scope. Switching host,
  /// connection, generation, or session discards all old bindings and receipts.
  HermesWorkWireResult activateTrustedScope({
    required HermesWorkConnection connection,
    required String currentSessionId,
  }) {
    if (!connection.isValid || !_hasText(currentSessionId)) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.invalidScope);
    }

    final HermesWorkActiveScope scope = HermesWorkActiveScope(connection: connection, sessionId: currentSessionId);

    final HermesWorkActiveScope? previous = _state.activeScope;
    if (previous != null && previous.sameAs(scope)) {
      return const HermesWorkWireResult.accepted();
    }

    // The tightened adapter requires activateScope before bind/handle calls.
    // If activation itself rejects, the following bind/handle will fail closed
    // and no receipt can be produced.
    _adapter.activateScope(connection: connection, currentSessionId: currentSessionId);

    _state = HermesWorkJobsWireState(activeScope: scope);
    return const HermesWorkWireResult.accepted();
  }

  /// Only the App's trusted connection observer calls this on loss or change.
  void clearTrustedScope() {
    if (_state.activeScope == null) return;
    _adapter.switchSession('');
    _state = HermesWorkJobsWireState();
  }

  /// Records an explicitly authorized host job id + logical task id.
  ///
  /// This method never activates or changes the active scope, and never
  /// dispatches a job.
  HermesWorkWireResult bindAuthorizedJob({
    required HermesWorkActiveScope scope,
    required String jobId,
    required String taskId,
  }) {
    final HermesWorkActiveScope? active = _state.activeScope;
    if (active == null) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.noActiveScope);
    }
    if (!active.sameAs(scope)) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.staleScope);
    }
    if (!_hasText(jobId) || !_hasText(taskId)) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.invalidAuthorizedJob);
    }

    final HermesWorkJobBinding? existing = _state.bindings[jobId];
    if (existing != null && existing.taskId != taskId) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.bindingConflict);
    }

    final HermesWorkBindResult adapterResult = _adapter.bindAuthorizedJob(
      connection: active.connection,
      currentSessionId: active.sessionId,
      authorizedJob: HermesAuthorizedJob(jobId: jobId, taskId: taskId),
    );

    if (!adapterResult.isAccepted) {
      return HermesWorkWireResult.rejected(HermesWorkWireProblem.bindRejected, adapterProblem: adapterResult.problem);
    }

    final Map<String, HermesWorkJobBinding> next = Map<String, HermesWorkJobBinding>.of(_state.bindings);
    next[jobId] = HermesWorkJobBinding(scope: active, jobId: jobId, taskId: taskId);

    _state = _state.copyWith(bindings: next);
    return const HermesWorkWireResult.accepted();
  }

  /// Consumes an official host terminal frame from the existing followJob path.
  ///
  /// The frame is fed to the adapter only when:
  /// 1. the captured scope still equals the active trusted scope;
  /// 2. the frame's connection/session match that scope;
  /// 3. the job id is explicitly authorized in that scope;
  /// 4. the existing jobs list contains exactly that job and its owner is
  ///    exactly the current session.
  HermesWorkWireResult receiveOfficialTerminalFrame({
    required HermesWorkActiveScope scope,
    required HermesWorkOfficialTerminalFrame frame,
    required Iterable<HermesWorkJobIdentity> jobs,
  }) {
    final HermesWorkActiveScope? active = _state.activeScope;
    if (active == null) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.noActiveScope);
    }
    if (!active.sameAs(scope)) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.staleScope);
    }
    if (!frame.isValid) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.invalidFrame);
    }
    if (!_sameConnection(active.connection, frame.connection)) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.frameOriginMismatch);
    }
    if (frame.sessionId != active.sessionId) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.frameSessionMismatch);
    }
    if (frame.owner != active.sessionId) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.jobOwnerMismatch);
    }
    if (!frame.isTerminalState) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.frameNotTerminal);
    }

    final HermesWorkJobBinding? binding = _state.bindings[frame.jobId];
    if (binding == null || binding.jobId != frame.jobId || !binding.scope.sameAs(active)) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.notAuthorized);
    }

    final List<HermesWorkJobIdentity> matchingJobs = jobs
        .where((HermesWorkJobIdentity job) => job.id == frame.jobId)
        .toList(growable: false);

    if (matchingJobs.isEmpty) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.jobNotListed);
    }
    if (matchingJobs.length != 1) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.jobAmbiguous);
    }

    final HermesWorkJobIdentity job = matchingJobs.single;
    if (job.owner != active.sessionId) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.jobOwnerMismatch);
    }

    final HermesHostJob hostJob = HermesHostJob(
      jobId: frame.jobId,
      taskId: binding.taskId,
      sessionId: active.sessionId,
      state: frame.state,
    );

    final HermesWorkEventResult adapterResult = _adapter.handleTrustedHostJob(
      connection: active.connection,
      currentSessionId: active.sessionId,
      job: hostJob,
    );

    if (adapterResult.problem != null) {
      return HermesWorkWireResult.rejected(
        HermesWorkWireProblem.adapterRejected,
        adapterProblem: adapterResult.problem,
      );
    }

    final HermesWorkStatusProjection? projection = adapterResult.projection;
    if (projection == null || adapterResult.receipt == null) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.projectionUnavailable);
    }
    if (projection.sessionId != active.sessionId || projection.taskId != binding.taskId) {
      return const HermesWorkWireResult.rejected(HermesWorkWireProblem.projectionUnavailable);
    }

    final Map<String, HermesWorkStatusProjection> next = Map<String, HermesWorkStatusProjection>.of(_state.receipts);
    next[frame.jobId] = projection;

    _state = _state.copyWith(receipts: next);
    return HermesWorkWireResult.accepted(projection: projection);
  }
}

bool _hasText(String value) => value.trim().isNotEmpty;

bool _sameConnection(HermesWorkConnection a, HermesWorkConnection b) {
  return a.hostId == b.hostId && a.connectionId == b.connectionId && a.generation == b.generation;
}
