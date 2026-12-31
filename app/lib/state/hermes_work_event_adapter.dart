import 'hermes_work_receipt.dart';

/// Identity of an authenticated App-to-host connection.
///
/// The App supplies these values from its authenticated transport layer. This
/// adapter does not open, retry, or route connections.
class HermesWorkConnection {
  const HermesWorkConnection({
    required this.hostId,
    required this.connectionId,
    required this.generation,
  });

  final String hostId;
  final String connectionId;
  final int generation;

  bool get isValid =>
      _hasText(hostId) && _hasText(connectionId) && generation >= 0;
}

/// The host-returned job reference after the user explicitly authorized a task.
///
/// This adapter does not create this object and never dispatches work. It only
/// records the explicitly authorized reference for later terminal matching.
class HermesAuthorizedJob {
  const HermesAuthorizedJob({required this.jobId, required this.taskId});

  final String jobId;
  final String taskId;

  bool get isValid => _hasText(jobId) && _hasText(taskId);
}

/// Terminal and non-terminal states from the trusted host job structure.
///
/// Chat text, JobOutput, logs, and free-form model output are not accepted by
/// this adapter. Only the typed fields below participate in matching.
enum HermesHostJobState {
  queued,
  running,
  stopping,
  completed,
  failed,
  killed,
  unknown,
  disconnected,
}

/// Trusted host job identity and state.
///
/// This intentionally contains no text, command, log, credential, or output
/// fields, so none of those can be forwarded into the receipt/UI projection.
class HermesHostJob {
  const HermesHostJob({
    required this.jobId,
    required this.taskId,
    required this.sessionId,
    required this.state,
  });

  final String jobId;
  final String taskId;
  final String sessionId;
  final HermesHostJobState state;

  bool get isValid =>
      _hasText(jobId) && _hasText(taskId) && _hasText(sessionId);
}

enum HermesWorkAdapterProblem {
  invalidConnection,
  invalidSession,
  invalidJobReference,
  invalidHostJob,
  unbound,
  wrongJobId,
  wrongTaskId,
  staleHost,
  staleConnection,
  staleGeneration,
  staleSession,
  notTerminal,
  disconnected,
  conflictingTerminal,
}

class HermesWorkBindResult {
  const HermesWorkBindResult._({this.problem});

  const HermesWorkBindResult.accepted() : this._();

  const HermesWorkBindResult.rejected(HermesWorkAdapterProblem problem)
    : this._(problem: problem);

  final HermesWorkAdapterProblem? problem;

  bool get isAccepted => problem == null;
}

class HermesWorkEventResult {
  const HermesWorkEventResult._({this.receipt, this.projection, this.problem});

  const HermesWorkEventResult.accepted({
    required HermesWorkReceipt receipt,
    required HermesWorkStatusProjection projection,
  }) : this._(receipt: receipt, projection: projection);

  const HermesWorkEventResult.rejected(HermesWorkAdapterProblem problem)
    : this._(problem: problem);

  final HermesWorkReceipt? receipt;
  final HermesWorkStatusProjection? projection;
  final HermesWorkAdapterProblem? problem;

  bool get hasReceipt => receipt != null;

  bool get isRejected => problem != null;

  /// True only when the validated projection says the task succeeded and the
  /// delivery was confirmed. Failure, cancellation, and unknown never qualify.
  bool get isCompletedAndDelivered =>
      projection?.status == HermesWorkStatus.completedDelivered &&
      (projection?.isCompletedAndDelivered ?? false);
}

/// Converts trusted host job states into validated Hermes work receipts.
///
/// The adapter is an in-memory state machine for one App session lifecycle. It
/// performs no network calls, no persistence, no credential handling, no
/// automatic dispatch, and no retries. State changes are limited to recording
/// explicitly authorized bindings, clearing bindings on session change or
/// connection loss, and storing the first accepted terminal result so a later
/// conflicting state cannot silently rewrite it.
class HermesWorkEventAdapter {
  final Map<String, _AuthorizedJobBinding> _bindings =
      <String, _AuthorizedJobBinding>{};
  String? _currentSessionId;
  HermesWorkConnection? _activeConnection;

  /// Call only from the App's current authenticated transport/session observer.
  /// A transport update must not be inferred from an individual job callback.
  void activateScope({
    required HermesWorkConnection connection,
    required String currentSessionId,
  }) {
    if (!connection.isValid || !_hasText(currentSessionId)) {
      _activeConnection = null;
      _currentSessionId = null;
      _bindings.clear();
      return;
    }
    final active = _activeConnection;
    if (active != null &&
        _currentSessionId == currentSessionId &&
        _sameConnection(active, connection)) {
      return;
    }
    _bindings.clear();
    _currentSessionId = currentSessionId;
    _activeConnection = connection;
  }

  /// Records an explicitly authorized host job for the current connection and
  /// session. It never dispatches work.
  HermesWorkBindResult bindAuthorizedJob({
    required HermesWorkConnection connection,
    required String currentSessionId,
    required HermesAuthorizedJob authorizedJob,
  }) {
    if (!connection.isValid) {
      return const HermesWorkBindResult.rejected(
        HermesWorkAdapterProblem.invalidConnection,
      );
    }
    if (!_hasText(currentSessionId)) {
      return const HermesWorkBindResult.rejected(
        HermesWorkAdapterProblem.invalidSession,
      );
    }
    if (!authorizedJob.isValid) {
      return const HermesWorkBindResult.rejected(
        HermesWorkAdapterProblem.invalidJobReference,
      );
    }

    final contextProblem = _checkActiveScope(connection, currentSessionId);
    if (contextProblem != null) {
      return HermesWorkBindResult.rejected(contextProblem);
    }

    final _AuthorizedJobBinding? existing = _bindings[authorizedJob.jobId];
    if (existing != null) {
      if (existing.taskId != authorizedJob.taskId) {
        return const HermesWorkBindResult.rejected(
          HermesWorkAdapterProblem.invalidJobReference,
        );
      }
      if (existing.sessionId == currentSessionId &&
          _sameConnection(existing.connection, connection)) {
        return const HermesWorkBindResult.accepted();
      }
    }

    _bindings[authorizedJob.jobId] = _AuthorizedJobBinding(
      connection: connection,
      sessionId: currentSessionId,
      jobId: authorizedJob.jobId,
      taskId: authorizedJob.taskId,
    );
    return const HermesWorkBindResult.accepted();
  }

  /// Consumes a trusted host job update and, only for a valid terminal state,
  /// returns a receipt-backed projection.
  HermesWorkEventResult handleTrustedHostJob({
    required HermesWorkConnection connection,
    required String currentSessionId,
    required HermesHostJob job,
  }) {
    if (!connection.isValid) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.invalidConnection,
      );
    }
    if (!_hasText(currentSessionId)) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.invalidSession,
      );
    }
    if (!job.isValid) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.invalidHostJob,
      );
    }

    final contextProblem = _checkActiveScope(connection, currentSessionId);
    if (contextProblem != null) {
      return HermesWorkEventResult.rejected(contextProblem);
    }

    if (job.sessionId != currentSessionId) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.staleSession,
      );
    }

    final _AuthorizedJobBinding? binding = _bindings[job.jobId];
    if (binding == null) {
      return HermesWorkEventResult.rejected(
        _bindings.isEmpty
            ? HermesWorkAdapterProblem.unbound
            : HermesWorkAdapterProblem.wrongJobId,
      );
    }

    if (connection.hostId != binding.connection.hostId) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.staleHost,
      );
    }
    if (connection.generation != binding.connection.generation) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.staleGeneration,
      );
    }
    if (connection.connectionId != binding.connection.connectionId) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.staleConnection,
      );
    }
    if (binding.sessionId != currentSessionId ||
        job.sessionId != currentSessionId) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.staleSession,
      );
    }
    if (job.jobId != binding.jobId) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.wrongJobId,
      );
    }
    if (job.taskId != binding.taskId) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.wrongTaskId,
      );
    }

    final HermesHostJobState? terminalState = binding.terminalState;
    if (terminalState != null) {
      if (terminalState == job.state) {
        return binding.terminalResult!;
      }
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.conflictingTerminal,
      );
    }

    switch (job.state) {
      case HermesHostJobState.queued:
      case HermesHostJobState.running:
      case HermesHostJobState.stopping:
        return const HermesWorkEventResult.rejected(
          HermesWorkAdapterProblem.notTerminal,
        );

      case HermesHostJobState.disconnected:
        _bindings.remove(binding.jobId);
        return const HermesWorkEventResult.rejected(
          HermesWorkAdapterProblem.disconnected,
        );

      case HermesHostJobState.completed:
        return _acceptTerminal(
          binding: binding,
          currentSessionId: currentSessionId,
          state: HermesHostJobState.completed,
          outcome: HermesWorkOutcome.succeeded,
          delivery: HermesWorkDelivery.confirmed,
        );

      case HermesHostJobState.failed:
        return _acceptTerminal(
          binding: binding,
          currentSessionId: currentSessionId,
          state: HermesHostJobState.failed,
          outcome: HermesWorkOutcome.failed,
          delivery: HermesWorkDelivery.confirmed,
        );

      case HermesHostJobState.killed:
        return _acceptTerminal(
          binding: binding,
          currentSessionId: currentSessionId,
          state: HermesHostJobState.killed,
          outcome: HermesWorkOutcome.cancelled,
          delivery: HermesWorkDelivery.confirmed,
        );

      case HermesHostJobState.unknown:
        return _buildResult(
          binding: binding,
          currentSessionId: currentSessionId,
          outcome: HermesWorkOutcome.unknown,
          delivery: HermesWorkDelivery.unconfirmed,
        );
    }
  }

  /// Clears bindings when the App switches session.
  ///
  /// Passing an empty session clears everything. Passing the same current
  /// session is a no-op.
  void switchSession(String currentSessionId) {
    if (_currentSessionId == currentSessionId) return;
    _activeConnection = null;
    _currentSessionId = _hasText(currentSessionId) ? currentSessionId : null;
    _bindings.clear();
  }

  /// Ignore late loss notifications; they cannot invalidate newer scopes.
  void handleConnectionLost({
    required HermesWorkConnection connection,
    required String currentSessionId,
  }) {
    if (!connection.isValid ||
        !_hasText(currentSessionId) ||
        _checkActiveScope(connection, currentSessionId) != null)
      return;
    _activeConnection = null;
    _bindings.clear();
  }

  HermesWorkAdapterProblem? _checkActiveScope(
    HermesWorkConnection incoming,
    String session,
  ) {
    final active = _activeConnection;
    if (active == null) return HermesWorkAdapterProblem.unbound;
    if (session != _currentSessionId)
      return HermesWorkAdapterProblem.staleSession;
    if (incoming.hostId != active.hostId)
      return HermesWorkAdapterProblem.staleHost;
    if (incoming.generation != active.generation) {
      return HermesWorkAdapterProblem.staleGeneration;
    }
    if (incoming.connectionId != active.connectionId) {
      return HermesWorkAdapterProblem.staleConnection;
    }
    return null;
  }

  HermesWorkEventResult _acceptTerminal({
    required _AuthorizedJobBinding binding,
    required String currentSessionId,
    required HermesHostJobState state,
    required HermesWorkOutcome outcome,
    required HermesWorkDelivery delivery,
  }) {
    final HermesWorkEventResult result = _buildResult(
      binding: binding,
      currentSessionId: currentSessionId,
      outcome: outcome,
      delivery: delivery,
    );
    if (result.isRejected) {
      return result;
    }
    binding.terminalState = state;
    binding.terminalResult = result;
    return result;
  }

  HermesWorkEventResult _buildResult({
    required _AuthorizedJobBinding binding,
    required String currentSessionId,
    required HermesWorkOutcome outcome,
    required HermesWorkDelivery delivery,
  }) {
    final Map<String, Object?> record = <String, Object?>{
      'schema': hermesWorkReceiptSchema,
      'taskId': binding.taskId,
      'sessionId': currentSessionId,
      'outcome': outcome.name,
      'delivery': delivery.name,
    };

    final HermesWorkReceiptReadResult read = const HermesWorkReceiptReader()
        .read(
          record: record,
          expectedSessionId: currentSessionId,
          expectedTaskId: binding.taskId,
        );

    final HermesWorkReceipt? receipt = read.receipt;
    if (receipt == null || read.problem != null) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.invalidHostJob,
      );
    }

    final HermesWorkStatusProjection projection =
        const HermesWorkReceiptProjector().project(read);

    if (projection.status == HermesWorkStatus.rejected ||
        projection.status == HermesWorkStatus.noReceipt) {
      return const HermesWorkEventResult.rejected(
        HermesWorkAdapterProblem.invalidHostJob,
      );
    }

    return HermesWorkEventResult.accepted(
      receipt: receipt,
      projection: projection,
    );
  }
}

class _AuthorizedJobBinding {
  _AuthorizedJobBinding({
    required this.connection,
    required this.sessionId,
    required this.jobId,
    required this.taskId,
  });

  final HermesWorkConnection connection;
  final String sessionId;
  final String jobId;
  final String taskId;

  HermesHostJobState? terminalState;
  HermesWorkEventResult? terminalResult;
}

bool _hasText(String value) => value.trim().isNotEmpty;

bool _sameConnection(HermesWorkConnection a, HermesWorkConnection b) {
  return a.hostId == b.hostId &&
      a.connectionId == b.connectionId &&
      a.generation == b.generation;
}
