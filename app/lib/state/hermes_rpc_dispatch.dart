import 'dart:convert';

import 'hermes_dispatch_consent.dart';
import 'hermes_work_event_adapter.dart';

const String hermesDispatchRpcProtocol = 'zhiyao.hermes-dispatch/v1';
const String hermesCapabilitiesRpcEndpoint = 'zhiyaoHermes/capabilities';
const String hermesApproveSyntheticReadonlyRpcEndpoint = 'zhiyaoHermes/approveSyntheticReadonly';

typedef HermesRpcCall = Future<Object?> Function(String endpoint, Map<String, Object?> params);

typedef HermesApprovalSigner = Future<String> Function(List<int> input);

typedef HermesScopeCheck = bool Function(HermesWorkConnection connection, String sessionId);

class HermesRpcTransportException implements Exception {
  const HermesRpcTransportException(this.code);

  final String code;

  @override
  String toString() => 'HermesRpcTransportException($code)';
}

class _VerifiedCapability {
  const _VerifiedCapability({
    required this.connection,
    required this.sessionId,
    required this.expiresAt,
    this.taskId,
    this.nonce,
  });

  final HermesWorkConnection connection;
  final String sessionId;
  final DateTime expiresAt;
  final String? taskId;
  final String? nonce;

  bool matches(HermesWorkConnection other, String otherSessionId) {
    return otherSessionId == sessionId &&
        other.hostId == connection.hostId &&
        other.connectionId == connection.connectionId &&
        other.generation == connection.generation;
  }
}

bool _hasText(Object? value) => value is String && value.trim().isNotEmpty;

/// Authenticated RPC transport for the Hermes synthetic readonly task.
///
/// This adapter never treats `DshClient.supportsEndpoint` as proof that the
/// Host advertises the capability. It only calls the dedicated capability
/// endpoint when explicitly enabled for a manual-testing connection, and only
/// calls the approval endpoint after a valid capability advertisement for the
/// exact host/session/connection-generation scope.
///
/// It has no endpoint switching, no retry, no network setup, no cookies, no UI
/// flags, no credential persistence, and no model-visible approval secrets.
class HermesRpcDispatchTransport implements AuthenticatedDispatchTransport {
  HermesRpcDispatchTransport({
    required this._rpcCall,
    required this._isActiveScope,
    DateTime Function()? now,
    this.deviceSigner,
    this._enabledForManualTest = false,
  }) : _now = now ?? DateTime.now;

  final HermesRpcCall _rpcCall;
  final HermesScopeCheck _isActiveScope;
  final DateTime Function() _now;
  final HermesApprovalSigner? deviceSigner;

  bool _enabledForManualTest;
  bool _capabilityQueryInFlight = false;
  bool _approvalInFlight = false;
  _VerifiedCapability? _verifiedCapability;
  int _epochs = 0;
  final Set<(String, String, String)> _sent = {};
  static const _maxCapabilityLifetime = Duration(minutes: 2);

  bool get isEnabledForManualTest => _enabledForManualTest;

  bool get hasVerifiedCapability {
    final verified = _verifiedCapability;
    return _enabledForManualTest &&
        verified != null &&
        _now().isBefore(verified.expiresAt) &&
        _isActiveScope(verified.connection, verified.sessionId);
  }

  /// A proposal may be obtained only from the authenticated opt-in listener,
  /// never from model text. Reading it does not sign or send anything.
  HermesDispatchProposal? get proposal {
    final item = _verifiedCapability;
    if (!hasVerifiedCapability || item == null || item.taskId == null || deviceSigner == null) return null;
    return HermesDispatchProposal(
      kind: hermesSyntheticReadonlyList,
      connection: item.connection,
      sessionId: item.sessionId,
      taskId: item.taskId!,
      expiresAt: item.expiresAt,
    );
  }

  /// Explicit manual-testing switch. Enabling it never performs a query.
  /// Disabling it immediately invalidates any verified capability.
  void setEnabledForManualTest(bool enabled) {
    if (_enabledForManualTest == enabled) return;
    _enabledForManualTest = enabled;
    handleDisconnect();
  }

  /// Explicit disconnect hook. Clears capability so later calls cannot bind.
  void handleDisconnect() {
    _epochs += 1;
    _verifiedCapability = null;
  }

  /// Queries the dedicated capabilities endpoint only when explicitly enabled.
  ///
  /// A true result means the Host actually advertised the fixed protocol,
  /// approval capability, fixed task kind, and the exact echoed active scope,
  /// and that the capability has not expired. No other endpoint is queried.
  Future<bool> refreshCapabilities({required HermesWorkConnection connection, required String sessionId}) async {
    if (_capabilityQueryInFlight || _approvalInFlight) {
      return false;
    }
    _verifiedCapability = null;

    if (!_enabledForManualTest) {
      return false;
    }
    if (!connection.isValid || !_hasText(sessionId)) {
      return false;
    }
    if (!_isActiveScope(connection, sessionId)) {
      return false;
    }

    final epoch = ++_epochs;
    _capabilityQueryInFlight = true;
    try {
      final Object? raw = await _rpcCall(hermesCapabilitiesRpcEndpoint, <String, Object?>{
        'protocol': hermesDispatchRpcProtocol,
        'hostId': connection.hostId,
        'sessionId': sessionId,
        'connectionId': connection.connectionId,
        'generation': connection.generation,
      });

      if (!_enabledForManualTest || epoch != _epochs) {
        return false;
      }
      if (!_isActiveScope(connection, sessionId)) {
        return false;
      }

      final _VerifiedCapability? parsed = _parseCapability(raw, connection, sessionId);
      if (parsed == null) {
        return false;
      }
      final now = _now();
      if (!now.isBefore(parsed.expiresAt) || parsed.expiresAt.difference(now) > _maxCapabilityLifetime) {
        return false;
      }

      _verifiedCapability = parsed;
      return true;
    } catch (_) {
      return false;
    } finally {
      _capabilityQueryInFlight = false;
    }
  }

  @override
  Future<HermesDispatchReceipt> approve({
    required HermesWorkConnection connection,
    required String sessionId,
    required String proposalKind,
    required String taskId,
  }) async {
    if (!_enabledForManualTest) {
      throw const HermesRpcTransportException('manual_test_disabled');
    }
    if (!connection.isValid || !_hasText(sessionId) || !_hasText(taskId)) {
      throw const HermesRpcTransportException('invalid_request');
    }
    if (proposalKind != hermesSyntheticReadonlyList) {
      throw const HermesRpcTransportException('invalid_request');
    }

    final _VerifiedCapability? verified = _verifiedCapability;
    if (verified == null || !verified.matches(connection, sessionId)) {
      throw const HermesRpcTransportException('capability_not_advertised');
    }
    if (!_now().isBefore(verified.expiresAt)) {
      _verifiedCapability = null;
      throw const HermesRpcTransportException('capability_expired');
    }
    if (!_isActiveScope(connection, sessionId)) {
      _verifiedCapability = null;
      throw const HermesRpcTransportException('stale_scope');
    }
    if (_approvalInFlight) {
      throw const HermesRpcTransportException('approval_in_flight');
    }

    final key = (connection.hostId, sessionId, taskId);
    if (_sent.contains(key) || _sent.length >= 4096) {
      throw const HermesRpcTransportException('approval_already_attempted');
    }
    _sent.add(key);
    final epoch = _epochs;
    _approvalInFlight = true;
    try {
      final signer = deviceSigner;
      final nonce = verified.nonce;
      String? proof;
      if (signer != null) {
        if (nonce == null || verified.taskId != taskId) throw const HermesRpcTransportException('invalid_proposal');
        proof = await signer(
          utf8.encode(
            jsonEncode([
              hermesDispatchRpcProtocol,
              'approveSyntheticReadonly',
              connection.hostId,
              sessionId,
              connection.connectionId,
              connection.generation,
              hermesSyntheticReadonlyList,
              taskId,
              nonce,
            ]),
          ),
        );
        if (!_enabledForManualTest ||
            epoch != _epochs ||
            !_isActiveScope(connection, sessionId) ||
            !_now().isBefore(verified.expiresAt)) {
          throw const HermesRpcTransportException('stale_scope');
        }
      }
      final Object? raw = await _rpcCall(hermesApproveSyntheticReadonlyRpcEndpoint, <String, Object?>{
        'protocol': hermesDispatchRpcProtocol,
        'hostId': connection.hostId,
        'sessionId': sessionId,
        'connectionId': connection.connectionId,
        'generation': connection.generation,
        'taskKind': hermesSyntheticReadonlyList,
        'taskId': taskId,
        if (proof != null) ...{'nonce': nonce, 'signature': proof},
      });

      if (!_enabledForManualTest || epoch != _epochs) {
        throw const HermesRpcTransportException('stale_scope');
      }
      if (!_isActiveScope(connection, sessionId)) {
        _verifiedCapability = null;
        throw const HermesRpcTransportException('stale_scope');
      }

      final _VerifiedCapability? current = _verifiedCapability;
      if (current == null || !identical(current, verified) || !current.matches(connection, sessionId)) {
        throw const HermesRpcTransportException('capability_not_advertised');
      }
      if (!_now().isBefore(current.expiresAt)) {
        _verifiedCapability = null;
        throw const HermesRpcTransportException('capability_expired');
      }

      return _parseApprovalReceipt(raw, connection: connection, sessionId: sessionId, taskId: taskId);
    } on HermesRpcTransportException {
      rethrow;
    } catch (_) {
      throw const HermesRpcTransportException('rpc_failed');
    } finally {
      _approvalInFlight = false;
    }
  }

  _VerifiedCapability? _parseCapability(Object? raw, HermesWorkConnection connection, String sessionId) {
    if (raw is! Map) {
      return null;
    }
    if (raw['protocol'] != hermesDispatchRpcProtocol) {
      return null;
    }
    if (raw['hostId'] != connection.hostId) {
      return null;
    }
    if (raw['sessionId'] != sessionId) {
      return null;
    }
    if (raw['connectionId'] != connection.connectionId) {
      return null;
    }
    if (raw['generation'] is! int || raw['generation'] != connection.generation) {
      return null;
    }

    final Object? capabilities = raw['capabilities'];
    if (capabilities is! Map) {
      return null;
    }
    if (capabilities['approveSyntheticReadonly'] != true || capabilities['humanConfirmationRequired'] != true) {
      return null;
    }

    final Object? taskKinds = raw['taskKinds'];
    if (taskKinds is! List) {
      return null;
    }
    if (!taskKinds.every((Object? kind) => kind is String)) {
      return null;
    }
    if (!taskKinds.contains(hermesSyntheticReadonlyList)) {
      return null;
    }

    final Object? expiresAt = raw['expiresAt'];
    if (expiresAt is! int || expiresAt <= 0) {
      return null;
    }

    final task = raw['taskId'];
    final nonce = raw['nonce'];
    if (deviceSigner != null &&
        (task is! String ||
            !RegExp(r'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$').hasMatch(task) ||
            nonce is! String ||
            !RegExp(r'^[A-Za-z0-9_-]{32}$').hasMatch(nonce))) {
      return null;
    }
    return _VerifiedCapability(
      taskId: task is String ? task : null,
      nonce: nonce is String ? nonce : null,
      connection: connection,
      sessionId: sessionId,
      expiresAt: DateTime.fromMillisecondsSinceEpoch(expiresAt, isUtc: true),
    );
  }

  HermesDispatchReceipt _parseApprovalReceipt(
    Object? raw, {
    required HermesWorkConnection connection,
    required String sessionId,
    required String taskId,
  }) {
    if (raw is! Map) {
      throw const HermesRpcTransportException('invalid_response');
    }
    if (raw['hostId'] != connection.hostId) {
      throw const HermesRpcTransportException('invalid_response');
    }
    if (raw['sessionId'] != sessionId) {
      throw const HermesRpcTransportException('invalid_response');
    }

    if (raw['protocol'] != hermesDispatchRpcProtocol ||
        raw['connectionId'] != connection.connectionId ||
        raw['generation'] is! int ||
        raw['generation'] != connection.generation ||
        raw['taskKind'] != hermesSyntheticReadonlyList ||
        raw['accepted'] != true) {
      throw const HermesRpcTransportException('invalid_response');
    }

    final Object? jobId = raw['jobId'];
    final Object? responseTaskId = raw['taskId'];
    final Object? owner = raw['owner'];

    if (jobId is! String || jobId.trim().isEmpty) {
      throw const HermesRpcTransportException('invalid_response');
    }
    if (responseTaskId != taskId) {
      throw const HermesRpcTransportException('invalid_response');
    }
    if (owner != sessionId) {
      throw const HermesRpcTransportException('invalid_response');
    }

    return HermesDispatchReceipt(jobId: jobId, taskId: taskId, owner: sessionId);
  }
}
