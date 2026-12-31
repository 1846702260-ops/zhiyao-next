import 'hermes_work_event_adapter.dart';
import 'hermes_work_jobs_wire.dart';

/// Fixed synthetic task kind. No arbitrary paths, commands, or task kinds are
/// accepted by this consent flow.
const String hermesSyntheticReadonlyList = 'synthetic-readonly-list';

bool _hasText(String value) => value.trim().isNotEmpty;

bool _sameConnection(HermesWorkConnection a, HermesWorkConnection b) {
  return a.hostId == b.hostId && a.connectionId == b.connectionId && a.generation == b.generation;
}

/// A proposal supplied by the trusted adapter after the authenticated host has
/// advertised the synthetic capability. It is bound to the exact current
/// connection and session. It contains no model-visible credential or token.
class HermesDispatchProposal {
  const HermesDispatchProposal({
    required this.kind,
    required this.connection,
    required this.sessionId,
    required this.taskId,
    required this.expiresAt,
  });

  final String kind;
  final HermesWorkConnection connection;
  final String sessionId;
  final String taskId;
  final DateTime expiresAt;

  bool get hasValidShape =>
      kind == hermesSyntheticReadonlyList && connection.isValid && _hasText(sessionId) && _hasText(taskId);
}

/// Real job identity returned through the injected authenticated transport.
class HermesDispatchReceipt {
  const HermesDispatchReceipt({required this.jobId, required this.taskId, required this.owner});

  final String jobId;
  final String taskId;
  final String owner;
}

/// Authenticated dispatch transport. It is injected by the real App layer and
/// must never be exposed to the model or populated from chat text.
abstract class AuthenticatedDispatchTransport {
  Future<HermesDispatchReceipt> approve({
    required HermesWorkConnection connection,
    required String sessionId,
    required String proposalKind,
    required String taskId,
  });
}

/// Caller binds this to the existing HermesWorkJobsWire.bindAuthorizedJob.
typedef HermesAuthorizedJobBinder = bool Function({
  required HermesWorkActiveScope scope,
  required String jobId,
  required String taskId,
});

enum HermesDispatchDecision {
  approved,
  rejectedDisabled,
  rejectedNoProposal,
  rejectedChangedProposal,
  rejectedInFlight,
  rejectedExpired,
  rejectedWrongScope,
  rejectedTransportError,
  rejectedStaleScope,
  rejectedInvalidReceipt,
  rejectedBinderRejected,
}

/// In-memory consent gate for the final human confirmation.
///
/// Defaults to disabled, holds no credentials, performs no I/O itself, never
/// retries, and only calls [AuthenticatedDispatchTransport] from [approve].
/// The capability hook must keep [enabled] false until the authenticated host
/// explicitly advertises the synthetic dispatch capability.
class HermesDispatchConsentController {
  HermesDispatchConsentController({
    required this._transport,
    required this._connection,
    required this._sessionId,
    required this._onAuthorizedJob,
    this._enabled = false,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  final AuthenticatedDispatchTransport _transport;
  final HermesAuthorizedJobBinder _onAuthorizedJob;
  final DateTime Function() _now;

  HermesWorkConnection _connection;
  String _sessionId;
  bool _enabled;
  HermesDispatchProposal? _proposal;
  bool _inFlight = false;
  int _actionId = 0;
  final Set<(String, String, String)> _handled = {};

  (String, String, String) _key(HermesDispatchProposal proposal) =>
      (proposal.connection.hostId, proposal.sessionId, proposal.taskId);

  bool get enabled => _enabled;

  bool get isApprovalPending => _inFlight;

  bool get _hasValidScope => _connection.isValid && _hasText(_sessionId);

  /// The only condition under which the UI may show the approval card.
  ///
  /// Disabled capability, missing proposal, expired proposal, stale scope,
  /// active in-flight approval, or already handled proposal returns null.
  HermesDispatchProposal? get visibleProposal {
    if (!_enabled || !_hasValidScope || _inFlight) {
      return null;
    }
    final HermesDispatchProposal? proposal = _proposal;
    if (proposal == null) {
      return null;
    }
    if (!proposal.hasValidShape || !_proposalMatchesScope(proposal)) {
      return null;
    }
    if (_isExpired(proposal)) {
      return null;
    }
    return proposal;
  }

  /// Supplies a fresh proposal from the trusted adapter.
  ///
  /// This never calls the transport and never changes the authenticated scope.
  bool offerProposal(HermesDispatchProposal proposal) {
    if (!_enabled || !_hasValidScope || _inFlight) {
      return false;
    }
    if (!proposal.hasValidShape || !_proposalMatchesScope(proposal)) {
      return false;
    }
    if (_isExpired(proposal) || _handled.contains(_key(proposal)) || _handled.length >= 4096) {
      return false;
    }
    _actionId += 1;
    _proposal = proposal;
    return true;
  }

  /// Enables or disables the capability entry. Disabling immediately removes
  /// any pending approval and invalidates any in-flight confirmation.
  void updateEnabled(bool enabled) {
    if (_enabled == enabled) {
      return;
    }
    _enabled = enabled;
    if (!enabled) {
      _actionId += 1;
      _inFlight = false;
      _proposal = null;
    }
  }

  /// Updates the trusted active connection/session. A real change invalidates
  /// any pending or in-flight approval so a late response cannot bind.
  void setScope({required HermesWorkConnection connection, required String sessionId}) {
    if (_sameConnection(_connection, connection) && _sessionId == sessionId) {
      return;
    }
    _actionId += 1;
    _inFlight = false;
    _proposal = null;
    _connection = connection;
    _sessionId = sessionId;
  }

  /// Reject button callback. Performs no transport request and no dispatch.
  void reject({required HermesDispatchProposal? displayedProposal}) {
    final proposal = _proposal;
    if (proposal == null || !identical(proposal, displayedProposal) || _inFlight) return;
    _handled.add(_key(proposal));
    _actionId += 1;
    _inFlight = false;
    _proposal = null;
  }

  /// Approve button callback.
  ///
  /// Exactly one transport request can be started per proposal. The proposal is
  /// consumed when the transport responds (success, error, or invalid receipt);
  /// this method never retries automatically. The returned jobId/taskId/owner
  /// are strictly checked against the captured session, proposal task, and
  /// current scope before calling the injected wire binder.
  Future<HermesDispatchDecision> approve({required HermesDispatchProposal? displayedProposal}) async {
    if (!_enabled) {
      return HermesDispatchDecision.rejectedDisabled;
    }
    if (!_hasValidScope) {
      return HermesDispatchDecision.rejectedWrongScope;
    }
    if (_inFlight) {
      return HermesDispatchDecision.rejectedInFlight;
    }

    final HermesDispatchProposal? proposal = _proposal;
    if (proposal == null) {
      return HermesDispatchDecision.rejectedNoProposal;
    }
    if (!identical(proposal, displayedProposal) || _handled.contains(_key(proposal)) || _handled.length >= 4096) {
      return HermesDispatchDecision.rejectedChangedProposal;
    }
    if (!proposal.hasValidShape || !_proposalMatchesScope(proposal)) {
      return HermesDispatchDecision.rejectedWrongScope;
    }
    if (_isExpired(proposal)) {
      return HermesDispatchDecision.rejectedExpired;
    }

    final int actionId = ++_actionId;
    final HermesWorkConnection capturedConnection = _connection;
    final String capturedSession = _sessionId;
    final HermesDispatchProposal capturedProposal = proposal;
    _inFlight = true;
    _handled.add(_key(capturedProposal));

    HermesDispatchReceipt receipt;
    try {
      receipt = await _transport.approve(
        connection: capturedConnection,
        sessionId: capturedSession,
        proposalKind: capturedProposal.kind,
        taskId: capturedProposal.taskId,
      );
    } catch (_) {
      if (!_isActionCurrent(
        actionId: actionId,
        connection: capturedConnection,
        sessionId: capturedSession,
        proposal: capturedProposal,
      )) {
        return HermesDispatchDecision.rejectedStaleScope;
      }
      _inFlight = false;
      _proposal = null;
      return HermesDispatchDecision.rejectedTransportError;
    }

    if (!_isActionCurrent(
      actionId: actionId,
      connection: capturedConnection,
      sessionId: capturedSession,
      proposal: capturedProposal,
    )) {
      return HermesDispatchDecision.rejectedStaleScope;
    }

    _inFlight = false;
    _proposal = null;

    if (_isExpired(capturedProposal)) {
      return HermesDispatchDecision.rejectedExpired;
    }
    if (!_hasText(receipt.jobId) || receipt.taskId != capturedProposal.taskId || receipt.owner != capturedSession) {
      return HermesDispatchDecision.rejectedInvalidReceipt;
    }

    bool bound = false;
    try {
      bound = _onAuthorizedJob(
        scope: HermesWorkActiveScope(connection: capturedConnection, sessionId: capturedSession),
        jobId: receipt.jobId,
        taskId: receipt.taskId,
      );
    } catch (_) {
      bound = false;
    }

    if (!bound) {
      return HermesDispatchDecision.rejectedBinderRejected;
    }

    return HermesDispatchDecision.approved;
  }

  bool _isExpired(HermesDispatchProposal proposal) {
    return !_now().isBefore(proposal.expiresAt);
  }

  bool _proposalMatchesScope(HermesDispatchProposal proposal) {
    return proposal.sessionId == _sessionId && _sameConnection(proposal.connection, _connection);
  }

  bool _isActionCurrent({
    required int actionId,
    required HermesWorkConnection connection,
    required String sessionId,
    required HermesDispatchProposal proposal,
  }) {
    return actionId == _actionId &&
        _enabled &&
        _sessionId == sessionId &&
        _sameConnection(_connection, connection) &&
        identical(_proposal, proposal);
  }
}
