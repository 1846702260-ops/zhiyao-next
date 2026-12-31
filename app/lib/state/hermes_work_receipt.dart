/// Parsing and UI status projection for a Hermes work receipt.
///
/// The decoded payload must already be authenticated by the caller's
/// transport layer. This library is pure: it performs no I/O, no command
/// execution, no persistence, and retains no raw transport fields. Only the
/// validated contract fields are exposed to the UI layer.
const String hermesWorkReceiptSchema = 'zhiyao.hermes-work-receipt/v1';

enum HermesWorkOutcome { succeeded, failed, cancelled, unknown }

enum HermesWorkDelivery { confirmed, unconfirmed }

class HermesWorkReceipt {
  const HermesWorkReceipt._({
    required this.taskId,
    required this.sessionId,
    required this.outcome,
    required this.delivery,
  });

  final String taskId;
  final String sessionId;
  final HermesWorkOutcome outcome;
  final HermesWorkDelivery delivery;
}

enum HermesWorkReceiptProblem {
  missingRecord,
  malformedRecord,
  unsupportedSchema,
  invalidTaskId,
  invalidSessionId,
  invalidOutcome,
  invalidDelivery,
  invalidExpectation,
  taskMismatch,
  sessionMismatch,
}

class HermesWorkReceiptReadResult {
  const HermesWorkReceiptReadResult._({this.receipt, this.problem});

  const HermesWorkReceiptReadResult._found(HermesWorkReceipt receipt)
    : this._(receipt: receipt);

  const HermesWorkReceiptReadResult.rejected(HermesWorkReceiptProblem problem)
    : this._(problem: problem);

  const HermesWorkReceiptReadResult.absent()
    : this._(problem: HermesWorkReceiptProblem.missingRecord);

  final HermesWorkReceipt? receipt;
  final HermesWorkReceiptProblem? problem;

  bool get isFound => receipt != null;

  bool get isMissing => problem == HermesWorkReceiptProblem.missingRecord;

  bool get isRejected =>
      problem != null && problem != HermesWorkReceiptProblem.missingRecord;

  @override
  String toString() {
    final HermesWorkReceipt? found = receipt;
    if (found != null) {
      return 'HermesWorkReceiptReadResult(receipt: $found)';
    }
    return 'HermesWorkReceiptReadResult(problem: ${problem?.name ?? 'unknown'})';
  }
}

class HermesWorkReceiptReader {
  const HermesWorkReceiptReader();

  HermesWorkReceiptReadResult read({
    required Object? record,
    required String expectedSessionId,
    required String expectedTaskId,
  }) {
    if (!_isNonEmptyId(expectedSessionId) || !_isNonEmptyId(expectedTaskId)) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidExpectation,
      );
    }

    if (record == null) {
      return const HermesWorkReceiptReadResult.absent();
    }

    if (record is! Map) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.malformedRecord,
      );
    }

    final map = record;

    final Object? schemaValue = map['schema'];
    if (schemaValue is! String) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.malformedRecord,
      );
    }
    if (schemaValue != hermesWorkReceiptSchema) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.unsupportedSchema,
      );
    }

    final Object? rawTaskId = map['taskId'];
    if (rawTaskId is! String) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidTaskId,
      );
    }
    if (!_isNonEmptyId(rawTaskId)) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidTaskId,
      );
    }
    final String taskId = rawTaskId;

    final Object? rawSessionId = map['sessionId'];
    if (rawSessionId is! String) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidSessionId,
      );
    }
    if (!_isNonEmptyId(rawSessionId)) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidSessionId,
      );
    }
    final String sessionId = rawSessionId;

    final Object? rawOutcome = map['outcome'];
    if (rawOutcome is! String) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidOutcome,
      );
    }
    final HermesWorkOutcome? parsedOutcome = _parseOutcome(rawOutcome);
    if (parsedOutcome == null) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidOutcome,
      );
    }
    final HermesWorkOutcome outcome = parsedOutcome;

    final Object? rawDelivery = map['delivery'];
    if (rawDelivery is! String) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidDelivery,
      );
    }
    final HermesWorkDelivery? parsedDelivery = _parseDelivery(rawDelivery);
    if (parsedDelivery == null) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.invalidDelivery,
      );
    }
    final HermesWorkDelivery delivery = parsedDelivery;

    if (sessionId != expectedSessionId) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.sessionMismatch,
      );
    }
    if (taskId != expectedTaskId) {
      return const HermesWorkReceiptReadResult.rejected(
        HermesWorkReceiptProblem.taskMismatch,
      );
    }

    return HermesWorkReceiptReadResult._found(
      HermesWorkReceipt._(
        taskId: taskId,
        sessionId: sessionId,
        outcome: outcome,
        delivery: delivery,
      ),
    );
  }
}

enum HermesWorkStatus {
  completedDelivered,
  completedUnconfirmed,
  failed,
  cancelled,
  unknown,
  noReceipt,
  rejected,
}

class HermesWorkStatusProjection {
  const HermesWorkStatusProjection._({
    required this.status,
    this.problem,
    this.taskId,
    this.sessionId,
    this.outcome,
    this.delivery,
  });

  final HermesWorkStatus status;
  final HermesWorkReceiptProblem? problem;

  /// Present only when a receipt was validated and matched both expected IDs.
  final String? taskId;

  /// Present only when a receipt was validated and matched both expected IDs.
  final String? sessionId;

  /// Present only when a receipt was validated and matched both expected IDs.
  final HermesWorkOutcome? outcome;

  /// Present only when a receipt was validated and matched both expected IDs.
  final HermesWorkDelivery? delivery;

  /// True only for succeeded outcome AND confirmed delivery.
  bool get isCompletedAndDelivered =>
      status == HermesWorkStatus.completedDelivered;

  /// Whether a validated receipt arrived, independent of its outcome.
  bool get isDelivered => delivery == HermesWorkDelivery.confirmed;

  /// Succeeded but delivery is unconfirmed; not yet delivered to the user.
  bool get isCompletedButUnconfirmed =>
      status == HermesWorkStatus.completedUnconfirmed;

  bool get isFailed => status == HermesWorkStatus.failed;

  bool get isCancelled => status == HermesWorkStatus.cancelled;

  bool get isUnknown => status == HermesWorkStatus.unknown;

  bool get hasNoReceipt => status == HermesWorkStatus.noReceipt;

  bool get isRejected => status == HermesWorkStatus.rejected;

  @override
  String toString() =>
      'HermesWorkStatusProjection(status: ${status.name}, '
      'problem: ${problem?.name ?? 'none'})';
}

class HermesWorkReceiptProjector {
  const HermesWorkReceiptProjector();

  HermesWorkStatusProjection project(HermesWorkReceiptReadResult result) {
    final HermesWorkReceipt? receipt = result.receipt;
    if (receipt != null) {
      return HermesWorkStatusProjection._(
        status: _statusFor(receipt.outcome, receipt.delivery),
        problem: null,
        taskId: receipt.taskId,
        sessionId: receipt.sessionId,
        outcome: receipt.outcome,
        delivery: receipt.delivery,
      );
    }

    final HermesWorkReceiptProblem problem =
        result.problem ?? HermesWorkReceiptProblem.malformedRecord;

    if (problem == HermesWorkReceiptProblem.missingRecord) {
      return const HermesWorkStatusProjection._(
        status: HermesWorkStatus.noReceipt,
        problem: HermesWorkReceiptProblem.missingRecord,
      );
    }

    return HermesWorkStatusProjection._(
      status: HermesWorkStatus.rejected,
      problem: problem,
    );
  }

  HermesWorkStatusProjection projectRecord({
    required Object? record,
    required String expectedSessionId,
    required String expectedTaskId,
  }) {
    const HermesWorkReceiptReader reader = HermesWorkReceiptReader();
    return project(
      reader.read(
        record: record,
        expectedSessionId: expectedSessionId,
        expectedTaskId: expectedTaskId,
      ),
    );
  }
}

HermesWorkOutcome? _parseOutcome(String value) {
  if (value == 'succeeded') {
    return HermesWorkOutcome.succeeded;
  }
  if (value == 'failed') {
    return HermesWorkOutcome.failed;
  }
  if (value == 'cancelled') {
    return HermesWorkOutcome.cancelled;
  }
  if (value == 'unknown') {
    return HermesWorkOutcome.unknown;
  }
  return null;
}

HermesWorkDelivery? _parseDelivery(String value) {
  if (value == 'confirmed') {
    return HermesWorkDelivery.confirmed;
  }
  if (value == 'unconfirmed') {
    return HermesWorkDelivery.unconfirmed;
  }
  return null;
}

bool _isNonEmptyId(String value) => value.trim().isNotEmpty;

HermesWorkStatus _statusFor(
  HermesWorkOutcome outcome,
  HermesWorkDelivery delivery,
) {
  if (outcome == HermesWorkOutcome.succeeded) {
    return delivery == HermesWorkDelivery.confirmed
        ? HermesWorkStatus.completedDelivered
        : HermesWorkStatus.completedUnconfirmed;
  }
  if (outcome == HermesWorkOutcome.failed) {
    return HermesWorkStatus.failed;
  }
  if (outcome == HermesWorkOutcome.cancelled) {
    return HermesWorkStatus.cancelled;
  }
  return HermesWorkStatus.unknown;
}
