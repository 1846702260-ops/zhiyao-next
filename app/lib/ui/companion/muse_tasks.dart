// Muse Chat→Work task bridge (client side, ZY-MUSE-MVP-01).
//
// Talks to the D-side `muse-tasks` bridge mounted under `/dsh-go/v1/muse/tasks`
// (contract: docs/design/muse-tasks-bridge.md). This is a thin, strictly
// validated client: it never fakes progress, never approves on the user's
// behalf, and never stores chat text beyond the goal the user confirmed.
//
// Safety follows the existing in-repo bridge clients (see muse_progress.dart):
// loopback-only, bounded bodies, allow-listed statuses, and no redirects.

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import 'browser_viewer.dart';
import 'muse_deliverables.dart';
import '../../state/chat_state.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/sessions_state.dart';
import '../../state/surface_snapshot.dart';

/// Stable task status values from the bridge (D contract §5).
enum MuseTaskStatus { pending, running, waitingApproval, completed, failed }

/// Validated `control` object of a Chat-created analysis task. The bridge owns
/// creation; Chat only reads task state and never submits one of these.
class MuseTaskControl {
  const MuseTaskControl({
    required this.mode,
    required this.source,
    required this.provider,
    required this.model,
    required this.reasoningEffort,
    required this.supplementAccepted,
    required this.review,
    required this.reviewId,
  });

  final String mode;
  final String source;
  final String? provider;
  final String? model;
  final String? reasoningEffort;
  final bool? supplementAccepted;
  final String? review;
  final String? reviewId;
}

const _reviews = {'waiting', 'pending', 'queued', 'blocked', 'unconfirmed', 'failed', 'delivered'};

MuseTaskControl _control(Object? raw) {
  if (raw is! Map) throw const FormatException('invalid control');
  final mode = raw['mode'];
  final source = raw['source'];
  if ((mode != 'analysis' && mode != 'standard-work') || source != 'zhiyao') {
    throw const FormatException('invalid control');
  }
  String? provider, model, reasoningEffort;
  final selection = raw['selection'];
  if (selection != null) {
    if (selection is! Map) throw const FormatException('invalid control selection');
    final p = selection['provider'];
    final m = selection['model'];
    final r = selection['reasoningEffort'];
    if (p is! String || p.isEmpty || m is! String || m.isEmpty || (r != null && r is! String)) {
      throw const FormatException('invalid control selection');
    }
    provider = p;
    model = m;
    if (r is String && r.isNotEmpty) reasoningEffort = r;
  }
  final accepted = raw['supplementAccepted'];
  if (accepted != null && accepted is! bool) {
    throw const FormatException('invalid control supplement');
  }
  final review = raw['review'];
  if (review != null && (review is! String || !_reviews.contains(review))) {
    throw const FormatException('invalid control review');
  }
  final reviewId = raw['reviewId'];
  if (reviewId != null && reviewId is! String) {
    throw const FormatException('invalid control review id');
  }
  return MuseTaskControl(
    mode: mode as String,
    source: source as String,
    provider: provider,
    model: model,
    reasoningEffort: reasoningEffort,
    supplementAccepted: accepted as bool?,
    review: review as String?,
    reviewId: reviewId as String?,
  );
}

MuseTaskStatus? _status(String? value) => switch (value) {
  'pending' => MuseTaskStatus.pending,
  'running' => MuseTaskStatus.running,
  'waiting_approval' => MuseTaskStatus.waitingApproval,
  'completed' => MuseTaskStatus.completed,
  'failed' => MuseTaskStatus.failed,
  _ => null,
};

/// Deterministic native execution receipt attached to an original Chat
/// session by the D-side bridge. `verified` means the host verified the
/// execution evidence; it is NOT a model review, and delivery is not an
/// assistant message.
class MuseReceiptStep {
  const MuseReceiptStep({this.proof, this.expect, this.status, this.finding, this.refs = const []});
  final String? proof;
  final String? expect;
  final String? status;
  final String? finding;
  final List<int> refs;
}

class MuseTaskReceipt {
  const MuseTaskReceipt({
    required this.state,
    required this.verified,
    this.summary,
    this.message,
    this.stopReason,
    this.reviewMode,
    this.reviewBlockedReason,
    this.reviewBlockedMessage,
    this.reviewId,
    this.eventSeq,
    this.at,
    this.verificationLevel,
    this.planVerified,
    this.needsConclusion = false,
    this.planSteps = const [],
    this.resultRefLink,
    this.resultRefWorkSessionId,
    this.recoveredFromNativeLog = false,
  });

  static const states = {'verified', 'completed', 'failed', 'unverified', 'incomplete'};

  final String state;
  final bool verified;
  final String? summary;
  final String? message;
  final String? stopReason;
  final String? reviewMode;
  final String? reviewBlockedReason;
  final String? reviewBlockedMessage;
  final String? reviewId;
  final int? eventSeq;
  final String? at;
  final String? verificationLevel;
  final bool? planVerified;
  final bool needsConclusion;
  final List<MuseReceiptStep> planSteps;
  final String? resultRefLink;
  final String? resultRefWorkSessionId;
  final bool recoveredFromNativeLog;
}

/// A validated view of one bridge task. Only fields E actually needs are kept.
class MuseTask {
  final List<SurfaceProof> surfaces;
  final List<MuseDeliveredFile> deliverables;
  final MusePreparationProof? preparation;
  final String? preparationDeliveryState;
  final int? surfaceReplySeq, deliverableReplySeq;
  const MuseTask({
    this.surfaces = const [],
    this.deliverables = const [],
    this.preparation,
    this.preparationDeliveryState,
    this.surfaceReplySeq,
    this.deliverableReplySeq,
    required this.taskId,
    required this.requestId,
    required this.chatSessionId,
    this.chatScope,
    required this.goal,
    required this.status,
    this.outcome,
    this.detail,
    this.workSessionId,
    this.workLink,
    this.workCreated,
    this.summary,
    this.pendingApproval = false,
    this.control,
    this.browser,
    this.nativeTurn,
    this.nativeEndSeq,
    this.nativeRunning,
    this.originChatMessageId,
    this.stateSeq,
    this.controlState,
    this.reviewState,
    this.deliveredMessageId,
    this.reviewBlockedReason,
    this.reviewBlockedMessage,
    this.reviewMode,
    this.receipt,
    this.receiptEventSeq,
    this.createdAtMs,
    this.admissionPhase,
    this.lastError,
    this.nativePromptDurable,
    this.nativeWorkflowId,
    this.nativeWorkflowJobId,
    this.workflowState,
  });

  final BrowserState? browser;
  final String taskId;
  final String requestId;
  final String chatSessionId;
  final String? chatScope;
  final String goal;
  final MuseTaskStatus status;
  final String? outcome;
  final String? detail;
  final String? workSessionId;
  final String? workLink;

  /// The bridge's `work.created` value: true proves this handoff created the
  /// Work session; false means it attached an existing session; null means the
  /// bridge did not report it. Never infer a new session from a top-level
  /// submit `created` or from a missing field.
  final bool? workCreated;
  final String? summary;

  /// True when the native Host is waiting on an approval. The bridge never
  /// approves; E must point the user back to the Work session to decide.
  final bool pendingApproval;

  /// Present only on Chat-created controlled tasks. Its absence is the legacy
  /// Work task contract; its presence requires a created Work session.
  final MuseTaskControl? control;
  final int? nativeTurn;
  final int? nativeEndSeq;
  final bool? nativeRunning;

  /// Optional D-side chat-control-native fields (all additive). Older hosts
  /// omit them; never infer an anchor or review state when absent.
  final String? originChatMessageId;
  final int? stateSeq;
  final String? controlState;
  final String? reviewState;
  final String? deliveredMessageId;
  final String? reviewBlockedReason;
  final String? reviewBlockedMessage;
  final String? reviewMode;
  final MuseTaskReceipt? receipt;
  final int? receiptEventSeq;
  final int? createdAtMs;

  /// Native submission state is independent of execution status. In particular,
  /// a legacy status=failed can carry an unknown admission, not an execution failure.
  final String? admissionPhase, lastError;
  final bool? nativePromptDurable;
  bool get admissionUnconfirmed => !isNativeWorkflow &&
      (admissionPhase == 'unknown' || outcome == 'admission_unconfirmed');
  bool get admissionPreparing => !isNativeWorkflow &&
      (admissionPhase == 'preparing' || outcome == 'submitting');
  bool get admissionRejected => !isNativeWorkflow &&
      (admissionPhase == 'rejected' || outcome == 'submit_failed');
  bool get executionStateUnverified => outcome == 'state_unavailable' ||
      (isNativeWorkflow && outcome == 'unavailable');
  bool get showKnownProgress => !isTerminal && !admissionUnconfirmed && !admissionRejected && !executionStateUnverified;

  /// Presentation is driven by the durable admission contract, not the presence
  /// of a pre-created native Work session. Never claim the owner has to resend.
  String? admissionLabel(bool zh, {bool detailed = false}) {
    if (admissionUnconfirmed) {
      if (!detailed) return zh ? '受理状态待核实' : 'Admission unverified';
      if (lastError == 'browser_unavailable') {
        return zh ? '浏览器未启动，工作受理状态待核实' : 'Browser launch failed; Work admission unverified';
      }
      return zh ? '受理状态待核实，请核对原任务' : 'Admission unverified; inspect original task';
    }
    if (admissionPreparing) return zh ? '提交中 · 尚未确认受理' : 'Submitting; acceptance unverified';
    if (admissionRejected) {
      return lastError == 'browser_unavailable'
          ? (zh ? '未受理 · 浏览器启动失败' : 'Not admitted; browser launch failed')
          : (zh ? '宿主未受理' : 'Host did not admit work');
    }
    if (executionStateUnverified && !isNativeWorkflow) {
      return zh ? '原生执行状态待核实' : 'Execution state unverified';
    }
    if (admissionPhase == 'accepted' && nativePromptDurable == false &&
        nativeRunning != true && !isTerminal) {
      return zh ? '宿主报告受理 · 持久化待核实' : 'Host reported acceptance; durability unverified';
    }
    return null;
  }

  /// A read-only projection of an actual native workflow child, not a bridge
  /// admission, a new manual Work conversation, or an execution receipt.
  final String? nativeWorkflowId, nativeWorkflowJobId, workflowState;
  bool get isNativeWorkflow => nativeWorkflowId != null;

  /// Merge a native `plugin:dsh-go-bridge/task-receipt` event into this DTO.
  /// Same taskId/reviewId stays one card; an older event never regresses a
  /// newer receipt sequence.
  MuseTask withReceiptEvent(MuseTaskReceipt event) {
    if (isNativeWorkflow) return this;
    final existing = receipt;
    if (event.reviewId != 'rcpt-$taskId' ||
        event.reviewMode == 'model' ||
        (event.resultRefWorkSessionId != null && event.resultRefWorkSessionId != workSessionId) ||
        (event.resultRefLink != null && event.resultRefLink != 'dsh-work://session/$workSessionId') ||
        (control?.reviewId != null && control!.reviewId != event.reviewId)) {
      return this;
    }
    // A delivered model review is already the final Chat answer; a later or
    // re-read deterministic receipt must never overwrite or hide it.
    if (reviewState == 'delivered' && reviewMode == 'model' && event.reviewMode != 'model') {
      return this;
    }
    if (existing?.eventSeq != null && event.eventSeq != null && event.eventSeq! <= existing!.eventSeq!) {
      return this;
    }
    if (existing?.eventSeq != null && event.eventSeq == null) return this;
    final nextReviewId = event.reviewId;
    final existingId = existing?.reviewId;
    if (existingId != null && nextReviewId != null && existingId != nextReviewId && existing?.eventSeq != null) {
      return this;
    }
    return MuseTask(
      surfaces: surfaces,
      deliverables: deliverables,
      preparation: preparation,
      preparationDeliveryState: preparationDeliveryState,
      surfaceReplySeq: surfaceReplySeq,
      deliverableReplySeq: deliverableReplySeq,
      taskId: taskId,
      requestId: requestId,
      chatSessionId: chatSessionId,
      chatScope: chatScope,
      goal: goal,
      status: status,
      outcome: outcome,
      detail: detail,
      workSessionId: workSessionId,
      workLink: workLink,
      workCreated: workCreated,
      summary: summary,
      pendingApproval: pendingApproval,
      control: control,
      browser: browser,
      nativeTurn: nativeTurn,
      nativeEndSeq: nativeEndSeq,
      nativeRunning: nativeRunning,
      originChatMessageId: originChatMessageId,
      stateSeq: stateSeq,
      controlState: controlState,
      reviewState: (event.eventSeq != null
          ? 'delivered'
          : event.state == 'failed'
          ? 'failed'
          : reviewState),
      deliveredMessageId: deliveredMessageId,
      reviewBlockedReason: reviewBlockedReason ?? event.reviewBlockedReason,
      reviewBlockedMessage: reviewBlockedMessage ?? event.reviewBlockedMessage,
      reviewMode: event.reviewMode ?? reviewMode,
      receipt: event,
      receiptEventSeq: event.eventSeq ?? receiptEventSeq,
      createdAtMs: createdAtMs,
      admissionPhase: admissionPhase,
      lastError: lastError,
      nativePromptDurable: nativePromptDurable,
      nativeWorkflowId: nativeWorkflowId,
      nativeWorkflowJobId: nativeWorkflowJobId,
      workflowState: workflowState,
    );
  }

  bool get isTerminal => admissionRejected || (!admissionUnconfirmed && !admissionPreparing &&
      !executionStateUnverified &&
      (status == MuseTaskStatus.completed || status == MuseTaskStatus.failed));
}

final _requestId = RegExp(r'^[A-Za-z0-9_-]{8,128}$');
final _sessionId = RegExp(r'^[ -~]{1,200}$');
final _taskId = RegExp(r'^muse-[A-Za-z0-9_-]{1,64}$');
const _maxBody = 256 * 1024;

/// Native plugin record type written by the D bridge for deterministic
/// execution receipts (`plugin:dsh-go-bridge/task-receipt`).
const taskReceiptEventType = 'plugin:dsh-go-bridge/task-receipt';

String? _boundedText(Object? value, {int max = 4000}) =>
    value is String && value.isNotEmpty ? (value.length > max ? value.substring(0, max) : value) : null;

List<MuseReceiptStep> _receiptSteps(Object? raw) {
  if (raw is! List) return const [];
  final out = <MuseReceiptStep>[];
  for (final item in raw.take(20)) {
    if (item is! Map) continue;
    final refs = <int>[];
    final rawRefs = item['refs'];
    if (rawRefs is List) {
      for (final r in rawRefs.take(20)) {
        if (r is int) refs.add(r);
      }
    }
    out.add(
      MuseReceiptStep(
        proof: _boundedText(item['proof'], max: 40),
        expect: _boundedText(item['expect'], max: 300),
        status: _boundedText(item['status'], max: 60),
        finding: _boundedText(item['finding'], max: 600),
        refs: refs,
      ),
    );
  }
  return out;
}

MuseTaskReceipt? _receiptFromMap(
  Map receipt, {
  String? reviewMode,
  String? reviewBlockedReason,
  String? reviewBlockedMessage,
  String? reviewId,
  int? eventSeq,
  Object? verificationRaw,
  Object? planRaw,
  Object? resultRefRaw,
  bool recoveredFromNativeLog = false,
}) {
  final state = receipt['state'];
  if (state is! String || !MuseTaskReceipt.states.contains(state)) return null;
  final verification = verificationRaw is Map ? verificationRaw : receipt['verification'];
  final plan = planRaw is Map ? planRaw : receipt['plan'];
  final resultRef = resultRefRaw is Map ? resultRefRaw : receipt['resultRef'];
  return MuseTaskReceipt(
    state: state,
    verified: receipt['verified'] == true,
    summary: _boundedText(receipt['summary']),
    message: _boundedText(receipt['message']),
    stopReason: _boundedText(receipt['stopReason'], max: 120),
    reviewMode: reviewMode ?? _boundedText(receipt['reviewMode'], max: 40),
    reviewBlockedReason: reviewBlockedReason ?? _boundedText(receipt['reviewBlockedReason'], max: 120),
    reviewBlockedMessage: reviewBlockedMessage ?? _boundedText(receipt['reviewBlockedMessage']),
    reviewId: reviewId ?? _boundedText(receipt['reviewId'], max: 120),
    eventSeq: eventSeq,
    at: _boundedText(receipt['at'], max: 80),
    verificationLevel: verification is Map ? _boundedText(verification['level'], max: 60) : null,
    planVerified: verification is Map && verification['planVerified'] is bool
        ? verification['planVerified'] as bool
        : null,
    needsConclusion: verification is Map && verification['needsConclusion'] == true,
    planSteps: plan is Map ? _receiptSteps(plan['steps']) : const [],
    resultRefLink: resultRef is Map ? _boundedText(resultRef['link'], max: 300) : null,
    resultRefWorkSessionId: resultRef is Map ? _boundedText(resultRef['workSessionId'], max: 200) : null,
    recoveredFromNativeLog: recoveredFromNativeLog || receipt['recoveredFromNativeLog'] == true,
  );
}

MuseTaskReceipt? parseTaskReceiptEvent(Object? data, {int? eventSeq}) {
  if (data is! Map) return null;
  final map = Map<String, dynamic>.from(data);
  if (map['v'] != 1 || map['kind'] != 'task-receipt') return null;
  return _receiptFromMap(
    map,
    reviewMode: _boundedText(map['reviewMode'], max: 40),
    reviewBlockedReason: _boundedText(map['reviewBlockedReason'], max: 120),
    reviewBlockedMessage: _boundedText(map['reviewBlockedMessage']),
    reviewId: _boundedText(map['reviewId'], max: 120),
    eventSeq: eventSeq,
    verificationRaw: map['verification'],
    planRaw: map['plan'],
    resultRefRaw: map['resultRef'],
  );
}

Object? _jsonBody(List<int> bytes) {
  if (bytes.length > _maxBody) throw const FormatException('too large');
  return jsonDecode(utf8.decode(bytes));
}

DshConnection _connection(DshClient client) {
  if (!client.canReachDshGo) throw StateError('dsh-go unavailable');
  final connection = client.connection;
  // The bridge is owner-authenticated (Host login cookie + same-origin
  // Origin). Loopback keeps working as before; a remote Host is accepted only
  // over HTTPS with that owner cookie, so a goal and its receipt never travel
  // in clear text or anonymously.
  final loopback = ['127.0.0.1', '::1'].contains(connection.baseUri.host);
  if (!loopback && (connection.baseUri.scheme != 'https' || !connection.hasCookie)) {
    throw StateError('scope');
  }
  return connection;
}

/// What the capability probe learned about `muse-tasks` on this Host.
enum MuseTasksSupport {
  /// The Host declares the capability.
  available,

  /// The Host answered and does not declare it (an older bridge).
  absent,

  /// The probe itself failed. This is not "absent": falling back to the legacy
  /// Work path here would report success for a task that never reached the
  /// bridge.
  unknown,
}

Future<MuseTasksSupport> museTasksSupport(DshClient client) async {
  try {
    final caps = await client.readDshGoBridgeCapabilities();
    if (caps == null) return MuseTasksSupport.absent;
    return caps.capabilities.contains('muse-tasks') ? MuseTasksSupport.available : MuseTasksSupport.absent;
  } catch (_) {
    return MuseTasksSupport.unknown;
  }
}

/// Whether the connected Host exposes the `muse-tasks` capability. Older
/// Hosts simply lack the name and the Chat-side task affordance stays off.
/// Callers that must not silently take the legacy path use
/// [museTasksSupport] instead.
Future<bool> museTasksAvailable(DshClient client) async =>
    (await museTasksSupport(client)) == MuseTasksSupport.available;

/// What the capability probe learned about `zy-control-v1` on this Host.
enum MuseControlSupport { available, absent, unknown }

Future<MuseControlSupport> museControlSupport(DshClient client) async {
  try {
    final caps = await client.readDshGoBridgeCapabilities();
    if (caps == null) return MuseControlSupport.absent;
    return caps.capabilities.contains('zy-control-v1') ? MuseControlSupport.available : MuseControlSupport.absent;
  } catch (_) {
    return MuseControlSupport.unknown;
  }
}

Future<bool> museControlAvailable(DshClient client) async =>
    (await museControlSupport(client)) == MuseControlSupport.available;

/// Validate one `task` object from the bridge into [MuseTask].
MuseTask decodeMuseTask(Map<String, dynamic> map) {
  final taskId = map['taskId'] as String?;
  final requestId = map['requestId'] as String?;
  final chat = map['chat'];
  final chatSessionId = chat is Map ? chat['sessionId'] as String? : null;
  final goal = map['goal'] as String?;
  final status = _status(map['status'] as String?);
  if (taskId == null ||
      !_taskId.hasMatch(taskId) ||
      requestId == null ||
      !_requestId.hasMatch(requestId) ||
      chatSessionId == null ||
      !_sessionId.hasMatch(chatSessionId) ||
      goal == null ||
      goal.isEmpty ||
      goal.length > 8000 ||
      status == null) {
    throw const FormatException('invalid task');
  }
  final work = map['work'];
  String? workSessionId, workLink;
  bool? workCreated;
  if (work is Map) {
    final s = work['sessionId'] as String?;
    if (s != null && s.isNotEmpty) workSessionId = s;
    final link = work['link'] as String?;
    if (link != null && link.startsWith('dsh-work://session/')) workLink = link;
    final created = work['created'];
    if (created is bool) workCreated = created;
  }
  final nativeWorkflow = map['originType'] == 'native-workflow';
  final receipt = nativeWorkflow ? null : map['receipt'];
  String? summary;
  if (status == MuseTaskStatus.completed && receipt is Map) {
    final text = receipt['summary'] as String?;
    if (text != null && text.isNotEmpty) summary = text;
  }
  final pending = (map['pendingInput'] as List?)?.isNotEmpty == true;
  final rawControl = nativeWorkflow ? null : map['control'];
  MuseTaskControl? control;
  if (rawControl != null) {
    control = _control(rawControl);
    if (workCreated != true || workSessionId == null) {
      throw const FormatException('invalid control work');
    }
  }
  final native = map['native'];
  int? nativeTurn, nativeEndSeq;
  bool? nativeRunning;
  if (native is Map) {
    final turn = native['turn'];
    final endSeq = native['endSeq'];
    final running = native['running'];
    if (turn != null && turn is! int) throw const FormatException('invalid native turn');
    if (endSeq != null && endSeq is! int) throw const FormatException('invalid native end');
    if (running != null && running is! bool) throw const FormatException('invalid native running');
    nativeTurn = turn as int?;
    nativeEndSeq = endSeq as int?;
    nativeRunning = running as bool?;
  }
  if (nativeWorkflow) {
    final workflowId = map['nativeWorkflowId'];
    final jobId = map['nativeWorkflowJobId'];
    final child = workSessionId;
    final scope = chat is Map ? chat['scope'] : null;
    if (workflowId is! String || !_sessionId.hasMatch(workflowId) ||
        jobId is! String || !_sessionId.hasMatch(jobId) ||
        child == null || !_sessionId.hasMatch(child) || child == chatSessionId ||
        (scope != null && scope != chatSessionId) ||
        workCreated != true || workLink != 'dsh-work://session/$child') {
      throw const FormatException('invalid native workflow identity');
    }
    final taskState = map['controlState'];
    final created = map['createdAtMs'];
    final stateSeq = map['stateSeq'];
    return MuseTask(
      taskId: taskId, requestId: requestId, chatSessionId: chatSessionId,
      chatScope: scope as String?, goal: goal, status: status,
      outcome: _boundedText(map['outcome'], max: 80),
      detail: _boundedText(map['detail'], max: 1200),
      workSessionId: child, workLink: workLink, workCreated: true,
      nativeWorkflowId: workflowId, nativeWorkflowJobId: jobId,
      workflowState: _boundedText(map['workflowState'], max: 80),
      originChatMessageId: _boundedText(map['originChatMessageId'], max: 200),
      pendingApproval: status == MuseTaskStatus.waitingApproval,
      nativeTurn: nativeTurn, nativeEndSeq: nativeEndSeq, nativeRunning: nativeRunning,
      controlState: taskState == 'stopped' ? 'stopped' : null,
      stateSeq: stateSeq is int && stateSeq >= 0 ? stateSeq : null,
      createdAtMs: created is int && created > 0 ? created : null,
    );
  }
  const controlStates = {
    'submitted',
    'accepted',
    'running',
    'waiting_user',
    'verifying',
    'completed',
    'failed',
    'stopped',
  };
  const reviewStates = {'waiting', 'pending', 'queued', 'blocked', 'unconfirmed', 'failed', 'delivered'};
  final rawOrigin = map['originChatMessageId'];
  final originChatMessageId = rawOrigin is String && rawOrigin.isNotEmpty && rawOrigin.length <= 200 ? rawOrigin : null;
  final rawSeq = map['stateSeq'];
  final stateSeq = rawSeq is int && rawSeq >= 0 ? rawSeq : null;
  final rawControlState = map['controlState'];
  final controlState = rawControlState is String && controlStates.contains(rawControlState) ? rawControlState : null;
  final rawReviewState = map['reviewState'];
  final reviewState = rawReviewState is String && reviewStates.contains(rawReviewState) ? rawReviewState : null;
  final rawDelivered = map['deliveredMessageId'];
  final deliveredMessageId = rawDelivered is String && rawDelivered.isNotEmpty ? rawDelivered : null;
  final rawControlMap = rawControl is Map ? rawControl : null;
  final rawBlocked = map['reviewBlockedReason'] ?? rawControlMap?['reviewBlockedReason'];
  final reviewBlockedReason = rawBlocked is String && rawBlocked.isNotEmpty && rawBlocked.length <= 200
      ? rawBlocked
      : null;
  final reviewBlockedMessage = _boundedText(map['reviewBlockedMessage'] ?? rawControlMap?['reviewBlockedMessage']);
  final reviewMode = _boundedText(map['reviewMode'] ?? rawControlMap?['reviewMode'], max: 40);
  final rawReceiptSeq = map['receiptEventSeq'];
  final receiptEventSeq = rawReceiptSeq is int && rawReceiptSeq >= 0 ? rawReceiptSeq : null;
  final rawCreatedAt = map['createdAtMs'];
  final createdAtMs = rawCreatedAt is int && rawCreatedAt > 0 ? rawCreatedAt : null;
  MuseTaskReceipt? taskReceipt;
  if (receipt is Map) {
    taskReceipt = _receiptFromMap(
      Map<String, dynamic>.from(receipt),
      reviewMode: reviewMode,
      reviewBlockedReason: reviewBlockedReason,
      reviewBlockedMessage: reviewBlockedMessage,
      reviewId: _boundedText(map['reviewId'] ?? rawControlMap?['reviewId'] ?? receipt['reviewId'], max: 120),
      eventSeq: receiptEventSeq,
      verificationRaw: receipt['verification'] ?? map['verification'],
      planRaw: receipt['plan'] ?? map['plan'],
      resultRefRaw: receipt['resultRef'] ?? map['resultRef'],
    );
  }
  return MuseTask(
    surfaces: SurfaceProof.verified(map['executionEvidence']),
    deliverables: MuseDeliveredFile.parse(map['deliverables'], nativeTurn, nativeEndSeq),
    preparation: MusePreparationProof.parse(map,workSessionId,workLink,status),
    preparationDeliveryState: const {'verified','unverified','revoked','none'}.contains(map['preparationDeliveryState']) ? map['preparationDeliveryState'] as String : null,
    surfaceReplySeq: map['surfaceReplySeq'] as int?,
    deliverableReplySeq: map['deliverableReplySeq'] is int ? map['deliverableReplySeq'] as int : null,
    taskId: taskId,
    requestId: requestId,
    chatSessionId: chatSessionId,
    chatScope: chat is Map ? chat['scope'] as String? : null,
    goal: goal,
    status: status,
    outcome: map['outcome'] as String?,
    detail: map['detail'] as String?,
    workSessionId: workSessionId,
    workLink: workLink,
    workCreated: workCreated,
    summary: summary,
    pendingApproval: pending,
    control: control,
    admissionPhase: const {'accepted','rejected','preparing','unknown'}.contains(map['admissionPhase'])
        ? map['admissionPhase'] as String : null,
    lastError: _boundedText(map['lastError'],max:100),
    nativePromptDurable: map['nativePromptDurable'] is bool ? map['nativePromptDurable'] as bool : null,
    browser: BrowserState.parse(map['browser'], taskId),
    nativeTurn: nativeTurn,
    nativeEndSeq: nativeEndSeq,
    nativeRunning: nativeRunning,
    originChatMessageId: originChatMessageId,
    stateSeq: stateSeq,
    controlState: controlState,
    reviewState: reviewState,
    deliveredMessageId: deliveredMessageId,
    reviewBlockedReason: reviewBlockedReason,
    reviewBlockedMessage: reviewBlockedMessage,
    reviewMode: reviewMode,
    receipt: taskReceipt,
    receiptEventSeq: receiptEventSeq,
    createdAtMs: createdAtMs,
  );
}

/// Result of a submit: the task plus whether this call created it (201).
class MuseTaskSubmit {
  const MuseTaskSubmit(this.task, this.created);
  final MuseTask task;
  final bool created;
}

/// Submit a confirmed goal. [requestId] MUST be persisted by the caller and
/// reused for every retry of the same confirmation; it is the idempotency key.
/// The bridge may attach to an existing Work session via [workSessionId], or
/// (recommended) create a fresh isolated Work session when it is null.
Future<MuseTaskSubmit> submitMuseTask(
  DshClient client, {
  required String requestId,
  required String chatSessionId,
  String? chatScope,
  required String goal,
  String? title,
  String? workSessionId,
}) async {
  if (!_requestId.hasMatch(requestId) ||
      !_sessionId.hasMatch(chatSessionId) ||
      goal.trim().isEmpty ||
      goal.length > 8000) {
    throw const FormatException('invalid submit');
  }
  final chat = <String, Object>{'sessionId': chatSessionId};
  if (chatScope != null && chatScope.isNotEmpty) chat['scope'] = chatScope;
  final work = <String, Object>{};
  if (workSessionId != null && workSessionId.isNotEmpty) {
    work['sessionId'] = workSessionId;
  }
  final body = <String, Object>{'v': 1, 'requestId': requestId, 'chat': chat, 'goal': goal, 'work': work};
  if (title != null && title.isNotEmpty) body['title'] = title;

  final response = await _connection(client)
      .postJson('/dsh-go/v1/muse/tasks', body, timeout: const Duration(seconds: 20));
  if (response.statusCode != 200 && response.statusCode != 201) {
    throw StateError('submit failed: ${response.statusCode}');
  }
  final data = _jsonBody(response.body) as Map<String, dynamic>;
  if (data['v'] != 1 || data['task'] is! Map) throw const FormatException('bad submit body');
  return MuseTaskSubmit(decodeMuseTask(data['task'] as Map<String, dynamic>), response.statusCode == 201);
}

/// Read the live state of one task. Throws when the Host is offline so the
/// caller shows "waiting for host" instead of a stale cached status.
Future<MuseTask> readMuseTask(DshClient client, String taskId, {String? chatSessionId,String? scope}) async {
  if (!_taskId.hasMatch(taskId)) throw const FormatException('bad taskId');
  final response = await _connection(client).get('/dsh-go/v1/muse/tasks/$taskId',
    query:{if(chatSessionId!=null)'chatSessionId':chatSessionId,if(scope!=null)'scope':scope},
    timeout: const Duration(seconds: 15));
  if (response.statusCode != 200) throw StateError('read failed: ${response.statusCode}');
  final data = _jsonBody(response.body) as Map<String, dynamic>;
  if (data['v'] != 1 || data['task'] is! Map) throw const FormatException('bad task body');
  return decodeMuseTask(data['task'] as Map<String, dynamic>);
}

/// Status questions never submit work or send a prompt.
bool museStatusQuestion(String raw) =>
    RegExp(r'^(?:查到(?:了)?(?:没(?:有)?|吗)|查得怎么样了?|有结果了?吗|进展如何|做完了?吗|完成了?吗|结果呢|查好了吗)[？?！!。]*$').hasMatch(raw.trim());

Future<MuseTask?> latestMuseTask(DshClient client, String chat, {String? scope}) async {
  // The Host orders by creation time, including after reconnect.
  final tasks = await listMuseTasks(client, chatSessionId: chat, scope: scope, limit: 1);
  if (tasks.isEmpty) return null;
  if (tasks.first.chatSessionId != chat) throw const FormatException('unrelated task');
  return tasks.first;
}

/// Find tasks for a Chat session after the app reopens.
class MuseTaskSnapshot {
  const MuseTaskSnapshot(this.tasks,this.nativeWorkflowCoverage,{this.nativeWorkflowObserved=false});
  final List<MuseTask> tasks;
  /// Null is an older host, not a verified empty workflow index.
  final String? nativeWorkflowCoverage;
  final bool nativeWorkflowObserved;
  static String? coverage(Map data) {
    if (!data.containsKey('nativeWorkflowCoverage')) return null;
    final value=data['nativeWorkflowCoverage'];
    return const {'complete','bounded','unknown'}.contains(value) ? value as String : 'unknown';
  }
}

Future<List<MuseTask>> listMuseTasks(DshClient client, {
  required String chatSessionId,String? scope,int limit=20,
}) async => (await listMuseTaskSnapshot(client,chatSessionId:chatSessionId,scope:scope,limit:limit)).tasks;

Future<MuseTaskSnapshot> listMuseTaskSnapshot(
  DshClient client, {
  required String chatSessionId,
  String? scope,
  int limit = 20,
}) async {
  if (!_sessionId.hasMatch(chatSessionId)) throw const FormatException('bad chatSessionId');
  if (limit < 1 || limit > 50) throw const FormatException('bad limit');
  final query = <String, String>{'chatSessionId': chatSessionId, 'limit': '$limit'};
  if (scope != null && scope.isNotEmpty) query['scope'] = scope;
  final response = await _connection(client)
      .get('/dsh-go/v1/muse/tasks', query: query, timeout: const Duration(seconds: 15));
  if (response.statusCode != 200) throw StateError('list failed: ${response.statusCode}');
  final data = _jsonBody(response.body) as Map<String, dynamic>;
  if (data['v'] != 1 || data['tasks'] is! List) throw const FormatException('bad list body');
  final tasks = <MuseTask>[];
  for (final item in data['tasks'] as List) {
    if (item is! Map) throw const FormatException('bad task');
    final task = decodeMuseTask(Map<String, dynamic>.from(item));
    // Owner-authorized preparation routes back to the original main Chat
    // while retaining its real growth scope. No other cross-scope task is
    // admitted into the main Chat's requested index.
    final preparation=scope==chatSessionId && task.chatScope=='zy-life' &&
        const {'verified','unverified','revoked'}.contains(task.preparationDeliveryState) && !task.isNativeWorkflow;
    if (task.chatSessionId != chatSessionId ||
        (scope != null && task.chatScope != null && task.chatScope != scope && !preparation)) {
      throw const FormatException('unrelated task');
    }
    tasks.add(task);
  }
  return MuseTaskSnapshot(tasks,MuseTaskSnapshot.coverage(data),nativeWorkflowObserved:
      data['nativeWorkflowRuns'] is List && (data['nativeWorkflowRuns'] as List).isNotEmpty);
}

/// Owner's aggregate activity index. Unlike [listMuseTasks], this is not
/// scoped to one Chat nor to a local drawer/workspace. Only the authenticated
/// Host supplies records; missing/invalid responses never become an empty list.
Future<List<MuseTask>> listOwnerMuseTasks(DshClient client) async => (await listOwnerMuseTaskSnapshot(client)).tasks;

Future<MuseTaskSnapshot> listOwnerMuseTaskSnapshot(DshClient client) async {
  final response = await _connection(client).getBounded(
    '/dsh-go/v1/muse/tasks',
    query: {'limit': '50'},
    maxBytes: 2 * 1024 * 1024,
    autoUncompress: true,
    timeout: const Duration(seconds: 20),
  );
  if (response.statusCode != 200) throw StateError('owner tasks unavailable');
  final data = jsonDecode(utf8.decode(response.body));
  if (data is! Map || data['v'] != 1 || data['tasks'] is! List) {
    throw const FormatException('bad owner task index');
  }
  final seen = <String>{};
  final tasks = [
    for (final item in data['tasks'] as List)
      if (item is Map)
        decodeMuseTask(Map<String, dynamic>.from(item))
      else
        throw const FormatException('invalid owner task'),
  ].where((task) => seen.add(task.taskId)).toList(growable: false);
  return MuseTaskSnapshot(tasks,MuseTaskSnapshot.coverage(data),nativeWorkflowObserved:
      data['nativeWorkflowRuns'] is List && (data['nativeWorkflowRuns'] as List).isNotEmpty);
}

/// Build the idempotency key for one confirmed Chat work offer. The caller
/// persists it and MUST reuse it on every retry of that same confirmation.
String newMuseRequestId() {
  final random = Random.secure();
  return 'chatreq-${base64Url.encode(List.generate(18, (_) => random.nextInt(256)))}';
}

/// Submit a confirmed Chat work offer through the D-side `muse-tasks` bridge.
/// Returns the bridge taskId (persist as `T<taskId>`) or null when this Host
/// does not expose `muse-tasks` (caller falls back to the legacy path). The
/// goal is the confirmed sentence verbatim: no "工作：" prefix is added —
/// prefix parsing belongs to the Chat side only (D contract §6).
Future<String?> dispatchMuseTask(
  DshClient client, {
  required String requestId,
  required String chatSessionId,
  required String goal,
  String? chatScope,
  String? workSessionId,
}) async {
  if (!await museTasksAvailable(client)) return null;
  final result = await submitMuseTask(
    client,
    requestId: requestId,
    chatSessionId: chatSessionId,
    chatScope: chatScope,
    goal: goal,
    workSessionId: workSessionId,
  );
  return result.task.taskId;
}

/// Open the real Work session behind a Muse task/receipt card. Selecting the
/// session first and then switching to the Chat/Work tab is the same path the
/// overview "recent" rows use, so the Work page never shows a stale session.
/// [ref] is a WidgetRef (from a Consumer widget), never a bare ProviderContainer.
void openMuseWork(WidgetRef ref, String session) {
  ref.read(currentSessionProvider.notifier).select(session);
  ref.read(homeTabProvider.notifier).select(HomeTab.chat);
}

/// Live view of one submitted task, read from the bridge on every watch so the
/// card never presents a stale local status as the real one. When the Host is
/// offline the read throws and the card shows "waiting for host" instead of a
/// fake completion.
final museTaskProvider = FutureProvider.family<MuseTask, String>((ref, taskId) async {
  final client = ref.watch(activeConnectionProvider).asData?.value?.client;
  if (client == null) throw StateError('offline');
  return readMuseTask(client, taskId);
});

String _statusLabel(MuseTaskStatus status, L10n l) => switch (status) {
  MuseTaskStatus.pending => l.musePending,
  MuseTaskStatus.running => l.museRunning,
  MuseTaskStatus.waitingApproval => l.activityWaitingApproval,
  MuseTaskStatus.completed => l.museCompleted,
  MuseTaskStatus.failed => l.museFailed,
};

class MuseTaskCard extends ConsumerWidget {
  const MuseTaskCard({
    super.key,
    required this.taskId,
    required this.session,
    this.control = false,
    this.inline = false,
    this.task,
  });
  final String taskId;
  final String session;
  final bool control;
  final bool inline;
  final MuseTask? task;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (control) {
      return _ControlTaskCard(task: task, inline: inline);
    }
    return _LegacyTaskCard(taskId: taskId, session: session);
  }
}

class _LegacyTaskCard extends ConsumerStatefulWidget {
  const _LegacyTaskCard({required this.taskId, required this.session});
  final String taskId;
  final String session;

  @override
  ConsumerState<_LegacyTaskCard> createState() => _LegacyTaskCardState();
}

class _LegacyTaskCardState extends ConsumerState<_LegacyTaskCard> with WidgetsBindingObserver {
  static const _refreshEvery = Duration(seconds: 2);
  Timer? _refresh;
  MuseTask? _last;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _refresh?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refreshTask();
  }

  void _refreshTask() {
    if (!mounted) return;
    ref.invalidate(museTaskProvider(widget.taskId));
  }

  void _poll(MuseTask? task) {
    final shouldPoll = task != null && !task.isTerminal;
    if (shouldPoll) {
      _refresh ??= Timer.periodic(_refreshEvery, (_) => _refreshTask());
    } else {
      _refresh?.cancel();
      _refresh = null;
    }
  }

  Future<void> _showDetails(L10n l, MuseTask? task) {
    final lines = <String>[
      '${l.museSession} · ${task?.workSessionId ?? widget.session}',
      if (task != null) '${l.museReceipt} · ${task.requestId}',
      'ID · ${widget.taskId}',
    ];
    return showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.commonDetails),
        content: SingleChildScrollView(child: SelectableText(lines.join('\n'))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(MaterialLocalizations.of(ctx).okButtonLabel)),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final asyncTask = ref.watch(museTaskProvider(widget.taskId));
    final value = asyncTask.asData?.value;
    if (value != null) _last = value;
    final task = value ?? _last;
    _poll(task);
    if (task?.isNativeWorkflow == true) return const SizedBox.shrink();
    return _TaskFrame(
      task: task,
      control: false,
      loading: asyncTask.isLoading,
      failed: asyncTask.hasError,
      actions: [
        if (task != null)
          OutlinedButton.icon(
            key: const ValueKey('muse-open-work'),
            onPressed: () {
              final target = task.workSessionId ?? task.receipt?.resultRefWorkSessionId;
              if (target != null && target.isNotEmpty) openMuseWork(ref, target);
            },
            icon: const Icon(Icons.open_in_new, size: 16),
            label: Text(l.navChat),
          ),
        TextButton(
          key: const ValueKey('muse-task-details'),
          onPressed: () => _showDetails(l, task),
          child: Text(l.commonDetails),
        ),
      ],
    );
  }
}

/// Open the existing browser identity only after reading its real current DTO.
/// Closing this route never creates a new task or sends a stop RPC.
Future<void> openMuseBrowser(BuildContext context, WidgetRef ref, MuseTask task) async {
  final host = ref.read(activeHostProvider);
  final client = ref.read(activeConnectionProvider).asData?.value?.client;
  final browser = task.browser;
  if (client == null || browser == null || !browser.active) return;
  final generation = client.mux.generation;
  bool current() =>
      context.mounted &&
      ref.read(activeHostProvider) == host &&
      identical(ref.read(activeConnectionProvider).asData?.value?.client, client) &&
      identical(client.mux.generation, generation);
  try {
    final latest = (await readMuseTask(client, task.taskId)).browser;
    if (!context.mounted) return;
    if (!current() ||
        latest == null ||
        latest.id != browser.id ||
        !latest.active ||
        latest.epoch < browser.epoch ||
        latest.seq < browser.seq) {
      if (current()) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('当前浏览器画面已变化，请刷新后重开。')));
      }
      return;
    }
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => _ScopedMuseBrowser(client: client, host: host, generation: generation, initial: latest),
      ),
    );
  } catch (_) {
    if (!context.mounted) return;
    if (current()) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('无法连接原浏览器，请刷新后重开。')));
    }
  }
}

class _ScopedMuseBrowser extends ConsumerStatefulWidget {
  const _ScopedMuseBrowser({required this.client, required this.host, required this.generation, required this.initial});
  final DshClient client;
  final HostRef host;
  final MuxGeneration? generation;
  final BrowserState initial;
  @override
  ConsumerState<_ScopedMuseBrowser> createState() => _ScopedMuseBrowserState();
}

class _ScopedMuseBrowserState extends ConsumerState<_ScopedMuseBrowser> {
  StreamSubscription<DshConnectionState>? changes;
  bool retired = false;
  bool get current =>
      mounted &&
      !retired &&
      ref.read(activeHostProvider) == widget.host &&
      identical(ref.read(activeConnectionProvider).asData?.value?.client, widget.client) &&
      identical(widget.client.mux.generation, widget.generation);
  @override
  void initState() {
    super.initState();
    changes = widget.client.mux.states.listen((_) {
      if (mounted && !current) setState(() => retired = true);
    });
  }

  @override
  void dispose() {
    unawaited(changes?.cancel());
    super.dispose();
  }

  Future<BrowserState?> latest() async {
    if (!current) return null;
    final next = (await readMuseTask(widget.client, widget.initial.task)).browser;
    return current && next?.id == widget.initial.id ? next : null;
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(activeHostProvider);
    ref.watch(activeConnectionProvider);
    if (!current) {
      return Scaffold(
        appBar: AppBar(leading: const CloseButton(), title: const Text('应用内浏览器')),
        body: const Center(
          child: Padding(
            padding: EdgeInsets.all(24),
            child: Text('原宿主连接已变化。请关闭画面并重新打开原任务。', textAlign: TextAlign.center),
          ),
        ),
      );
    }
    return BrowserViewer(connection: _connection(widget.client), initial: widget.initial, latest: latest);
  }
}

Widget museBrowserButton(BuildContext context, WidgetRef ref, MuseTask task, {Key? key}) {
  final browser = task.browser;
  if (browser == null) return const SizedBox.shrink();
  return OutlinedButton.icon(
    key: key,
    icon: const Icon(Icons.language),
    label: Text('${browser.displayDomain} · ${browser.label}${browser.active ? " · 打开浏览器" : ""}'),
    onPressed: !browser.active ? null : () => unawaited(openMuseBrowser(context, ref, task)),
  );
}

class _ControlTaskCard extends ConsumerWidget {
  const _ControlTaskCard({this.task, required this.inline});
  final bool inline;
  final MuseTask? task;

  Future<void> _showDetails(BuildContext context, L10n l) {
    final task = this.task;
    final selection = task?.control;
    final receipt = task?.receipt;
    final lines = <String>[
      if (selection?.provider != null && selection?.model != null)
        '${l.activityModel} · ${selection!.provider}/${selection.model}'
            '${selection.reasoningEffort == null ? '' : ' · ${selection.reasoningEffort}'}',
      if (task?.stateSeq != null) 'stateSeq · ${task!.stateSeq}',
      if (task?.reviewState != null) 'reviewState · ${task!.reviewState}',
      if (task?.reviewMode != null) 'reviewMode · ${task!.reviewMode}',
      if (receipt != null) ...<String>[
        '回执 · ${receipt.state}${receipt.verified ? ' · verified' : ' · unverified'}'
            '${receipt.eventSeq == null ? '' : ' · seq ${receipt.eventSeq}'}'
            '${receipt.recoveredFromNativeLog ? ' · 原生日志恢复' : ''}',
        if (receipt.verificationLevel != null)
          '核实等级 · ${receipt.verificationLevel}'
              '${receipt.planVerified == true ? ' · planVerified' : ''}'
              '${receipt.needsConclusion ? ' · 待核（缺完整结论）' : ''}',
        if ((receipt.summary ?? '').trim().isNotEmpty) '摘要 · ${receipt.summary!.trim()}',
        if ((receipt.message ?? '').trim().isNotEmpty) '说明 · ${receipt.message!.trim()}',
        if (receipt.planSteps.isNotEmpty)
          '计划步骤 ·\n${receipt.planSteps.indexed.map((e) => '  ${e.$1 + 1}. [${e.$2.status ?? '-'}] ${e.$2.expect ?? ''}'
              '${e.$2.finding == null ? '' : '\n     发现：${e.$2.finding}'}'
              '${e.$2.refs.isEmpty ? '' : ' ${e.$2.refs.map((r) => '[$r]').join(' ')}'}').join('\n')}',
        if (receipt.resultRefLink != null) '原生 Work 链接 · ${receipt.resultRefLink}',
        if (receipt.reviewBlockedReason != null)
          '未做模型复核 · ${receipt.reviewBlockedReason}'
              '${receipt.reviewBlockedMessage == null ? '' : '（${receipt.reviewBlockedMessage}）'}',
      ],
    ];
    return showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.commonDetails),
        content: SingleChildScrollView(child: SelectableText(lines.join('\n'))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(MaterialLocalizations.of(ctx).okButtonLabel)),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final task = this.task;
    if (task?.isNativeWorkflow == true) {
      return const SizedBox.shrink(); // native child status lives in the read-only activity sheet
    }
    final canCancel =
        task != null &&
        task.control != null &&
        task.workCreated == true &&
        task.workSessionId != null &&
        task.nativeTurn != null &&
        task.nativeRunning == true &&
        task.nativeEndSeq == null &&
        !task.admissionUnconfirmed && !task.admissionPreparing && !task.admissionRejected && !task.executionStateUnverified &&
        !task.isTerminal;
    final review = task?.reviewState ?? task?.control?.review;
    if (inline) {
      if (task == null || (review == 'delivered' && task.reviewMode == 'model')) return const SizedBox.shrink();
      final target = task.workSessionId ?? task.receipt?.resultRefWorkSessionId;
      final failed = task.status == MuseTaskStatus.failed || task.receipt?.state == 'failed';
      final summary = task.receipt?.summary?.trim();
      return Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (task.admissionLabel(Localizations.localeOf(context).languageCode=='zh',detailed:true) case final line?)
            Text(line)
          else if (failed)
            Text(task.outcome == 'aborted' ? l.commonCancelled : l.activityFailRun)
          else if (summary != null && summary.isNotEmpty)
            SelectableText(summary)
          else if (task.pendingApproval)
            Text(l.activityWaitingApproval),
          if (target != null && target.isNotEmpty)
            IconButton(
              key: const ValueKey('muse-open-work'),
              tooltip: l.navChat,
              icon: const Icon(Icons.open_in_new, size: 18),
              onPressed: () => openMuseWork(ref, target),
            ),
          if (canCancel) _ControlCancelButton(task: task),
          IconButton(
            tooltip: l.commonDetails,
            icon: const Icon(Icons.info_outline, size: 18),
            onPressed: () => _showDetails(context, l),
          ),
        ],
      );
    }
    final blockedNote =
        task != null && review == 'blocked' && (task.reviewBlockedMessage == null && task.receipt == null)
        ? 'Chat 未收到最终回报${task.reviewBlockedReason == null ? '' : '（${task.reviewBlockedReason}）'}'
        : null;
    final receipt = task?.receipt;
    String? resultLine;
    String? verifyLine;
    if (task != null && receipt != null) {
      final text = (receipt.summary ?? '').trim().isNotEmpty ? receipt.summary!.trim() : (receipt.message ?? '').trim();
      if (text.isNotEmpty) resultLine = text;
      final mode = receipt.reviewMode ?? task.reviewMode;
      if (mode == 'model' && review == 'delivered') {
        verifyLine = '已模型复核并送达原对话';
      } else if (receipt.state == 'failed') {
        verifyLine = '执行失败回执（失败不是成功）';
      } else if (receipt.needsConclusion) {
        verifyLine = '待核：未取得可交付的完整结论（原生回执已投递，非模型复核）';
      } else if (receipt.state == 'incomplete') {
        verifyLine = '回执不完整，未完成核验';
      } else if (receipt.verified) {
        verifyLine = '已核验执行回执（原生回传，非模型复核）';
      } else {
        verifyLine = '执行回执：${receipt.state}（未核验，非模型复核）';
      }
      if (receipt.recoveredFromNativeLog) {
        verifyLine = '$verifyLine · 已从原生日志恢复';
      }
      final blocked = receipt.reviewBlockedReason ?? task.reviewBlockedReason;
      if (blocked != null && mode != 'model') {
        verifyLine = '$verifyLine · 未做模型复核（$blocked）';
      }
    } else if (task != null && review == 'blocked') {
      final reason = task.reviewBlockedMessage ?? task.reviewBlockedReason;
      resultLine = null;
      verifyLine = 'Chat 未收到最终回报${reason == null ? '' : '（$reason）'}';
    }
    return _TaskFrame(
      task: task,
      control: true,
      loading: task == null,
      failed: false,
      note: blockedNote,
      resultLine: resultLine,
      verifyLine: verifyLine,
      actions: [
        if (task != null && task.browser != null)
          museBrowserButton(context, ref, task, key: const ValueKey('muse-open-browser')),
        if (task != null)
          OutlinedButton.icon(
            key: const ValueKey('muse-open-work'),
            onPressed: () {
              final target = task.workSessionId ?? task.receipt?.resultRefWorkSessionId;
              if (target != null && target.isNotEmpty) openMuseWork(ref, target);
            },
            icon: const Icon(Icons.open_in_new, size: 16),
            label: Text(l.navChat),
          ),
        if (canCancel) _ControlCancelButton(task: task),
        TextButton(
          key: const ValueKey('muse-task-details'),
          onPressed: () => _showDetails(context, l),
          child: Text(l.commonDetails),
        ),
      ],
    );
  }
}

class _ControlCancelButton extends ConsumerWidget {
  const _ControlCancelButton({required this.task});
  final MuseTask task;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = task.workSessionId!;
    final state = ref.watch(chatProvider(session));
    final running = state.runningTurn;
    if (running == null || running.turn != task.nativeTurn) return const SizedBox.shrink();
    return TextButton.icon(
      key: const ValueKey('muse-task-cancel'),
      onPressed: () async {
        final client = ref.read(activeConnectionProvider).asData?.value?.client;
        final live = ref.read(chatProvider(session)).runningTurn;
        if (client == null || live == null || live.turn != task.nativeTurn) return;
        try {
          await client.cancel(session);
        } on Object {
          // The next live state refresh shows whether the original turn ended.
        }
      },
      icon: const Icon(Icons.stop_circle_outlined, size: 16),
      label: Text(context.l10n.commonStop),
    );
  }
}

class _TaskFrame extends StatelessWidget {
  const _TaskFrame({
    required this.task,
    required this.control,
    required this.loading,
    required this.failed,
    required this.actions,
    this.note,
    this.resultLine,
    this.verifyLine,
  });
  final MuseTask? task;
  final bool control;
  final bool loading;
  final bool failed;
  final String? note;
  final String? resultLine;
  final String? verifyLine;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final showStatus = task != null && (!control || task!.status != MuseTaskStatus.completed);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (showStatus)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      task!.admissionLabel(Localizations.localeOf(context).languageCode=='zh') ?? _statusLabel(task!.status, l),
                      style: TextStyle(color: colors.primary, fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (task!.showKnownProgress)
                    const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                ],
              ),
            if (task != null && task!.showKnownProgress)
              const Padding(padding: EdgeInsets.only(top: 6), child: LinearProgressIndicator(minHeight: 2)),
            if (task == null && loading) Text(l.musePending, style: TextStyle(color: colors.onSurfaceVariant)),
            if (failed) Text(l.museOffline),
            if (note != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(note!, style: TextStyle(color: colors.error)),
              ),
            if (resultLine != null) Padding(padding: const EdgeInsets.only(top: 6), child: SelectableText(resultLine!)),
            if (verifyLine != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(verifyLine!, style: TextStyle(color: colors.onSurfaceVariant, fontSize: 12)),
              ),
            if (!control && task?.summary != null) SelectableText(task!.summary!),
            if (!control && task?.detail != null) SelectableText(task!.detail!),
            const SizedBox(height: 6),
            Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: actions),
          ],
        ),
      ),
    );
  }
}
