// Client for the host bridge's zy-life/1 autonomous-growth contract
// (`/dsh-go/v1/zy`, docs/zy-life-contract-v1.md).
//
// Strict but forward-compatible: every response is checked for the v1
// envelope, unknown fields are ignored, and malformed list entries are
// dropped instead of rendered as invented data. Failures keep the service
// state explicit so pages can tell "no host", "host has no zy-life/1" and a
// real request error apart.

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:dsh_client/dsh_client.dart';

const zyLifeRoot = '/dsh-go/v1/zy';
const zyLifeContract = 'zy-life/1';

/// The active connection cannot reach `/dsh-go` at all (no host, relay-only
/// transport, or a plain-HTTP remote without the owner cookie).
class ZyLifeHostUnavailable implements Exception {
  const ZyLifeHostUnavailable([this.reason = 'not-connected']);

  final String reason;

  @override
  String toString() => 'ZyLifeHostUnavailable($reason)';
}

/// The host answered, but does not provide the zy-life/1 contract.
class ZyLifeUnsupported implements Exception {
  const ZyLifeUnsupported([this.message = 'host has no zy-life/1']);

  final String message;

  @override
  String toString() => 'ZyLifeUnsupported($message)';
}

/// A structured `{"error":{"code","message"}}` response from the bridge.
class ZyLifeException implements Exception {
  const ZyLifeException(this.code, this.message, {this.status, this.details});

  final String code;
  final String message;
  final int? status;
  final Map<String, Object?>? details;

  bool get unsupported => status == 501 || code == 'zy/unsupported';
  bool get conflict => status == 409 || code == 'zy/conflict';

  @override
  String toString() => 'ZyLifeException($code${status == null ? '' : ' $status'}: $message)';
}

// ── Models ──────────────────────────────────────────────────────────────────

enum ZyRuntimeState { available, notAuthorized, unavailable, unknown }

class ZyRuntimeCapability {
  const ZyRuntimeCapability(this.id,this.state,this.reason,this.selection, {
    this.providerReadiness, this.verification, this.admission, this.configured,
  });
  static const ids = ['search','read','research','standard-work','browser-work','commands','script-workflows','memory-search','space','growth'];
  final String id;
  final ZyRuntimeState state;
  final String? reason;
  final ModelSelection? selection;
  final String? providerReadiness, verification, admission;
  final bool? configured;

  static ZyRuntimeCapability? tryParse(Object? raw) {
    if (raw is! Map || !ids.contains(raw['id'])) return null;
    final expectedScope = switch (raw['id']) {
      'commands' => 'isolated-scratch',
      'script-workflows' => 'model-script',
      _ => 'current-host',
    };
    if (raw['scope'] != expectedScope) return null;
    var state = switch ((raw['state'],raw['available'])) {
      ('available',true) => ZyRuntimeState.available,
      ('not-authorized',false) => ZyRuntimeState.notAuthorized,
      ('unavailable',false) => ZyRuntimeState.unavailable,
      _ => ZyRuntimeState.unknown,
    };
    // A declared or configured runner is not proof that an isolated command
    // actually launched. Nor may an unrestricted/contradictory row earn a check.
    final effectCapability = raw['id'] == 'commands' || raw['id'] == 'script-workflows';
    final effectVerified = raw['hostEffects'] == false &&
        raw['admission'] == 'per-request' && raw['verifiedAt'] is String &&
        DateTime.tryParse(raw['verifiedAt'] as String) != null;
    if (state == ZyRuntimeState.available && effectCapability && !effectVerified) {
      state = ZyRuntimeState.unknown;
    }
    String? safe(Object? value) =>
      value is String && RegExp(r'^[A-Za-z0-9_.:/-]{1,100}$').hasMatch(value) ? value : null;
    final search = raw['searchRoutes'] is Map ? raw['searchRoutes'] as Map : const {};
    return ZyRuntimeCapability(raw['id'] as String,state,
      safe(raw['reason']), ModelSelection.fromJson(raw['selection']),
      providerReadiness: safe(raw['providerReadiness'] ?? search['state']),
      verification: safe(raw['verification'] ?? search['verification']),
      admission: safe(raw['admission']),
      configured: raw['configured'] is bool ? raw['configured'] as bool : null,
    );
  }
}

class ZyRuntimeCapabilities {
  const ZyRuntimeCapabilities(this.verifiedAt,this.items);
  final DateTime verifiedAt;
  final List<ZyRuntimeCapability> items;
  static ZyRuntimeCapabilities? tryParse(Object? raw) {
    if (raw is! Map || raw['v'] != 1 || raw['verifiedAt'] is! String || raw['items'] is! List) return null;
    final at = DateTime.tryParse(raw['verifiedAt'] as String);
    if (at == null) return null;
    final rows = <ZyRuntimeCapability>[];
    final seen = <String>{};
    for (final item in raw['items'] as List) {
      if (item is Map && !ZyRuntimeCapability.ids.contains(item['id'])) continue;
      final value = ZyRuntimeCapability.tryParse(item);
      if (value == null || !seen.add(value.id)) return null;
      rows.add(value);
    }
    return ZyRuntimeCapabilities(at,List.unmodifiable(rows));
  }
}

class ZyModelExecution {
  const ZyModelExecution(this.state,this.selection);
  final String state;
  final ModelSelection? selection;
  static ZyModelExecution? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final selection = ModelSelection.fromJson(raw['selection']);
    if (raw['state'] == 'selected' && raw['source'] == 'native-agent' && selection != null) {
      return ZyModelExecution('selected',selection);
    }
    if (raw['state'] == 'unavailable') return const ZyModelExecution('unavailable',null);
    return const ZyModelExecution('unknown',null);
  }
}

/// A turn-local tool guard, not a daily physical model-call grant.
class ZyChatToolBudget {
  const ZyChatToolBudget(this.limit,this.remaining);
  final int? limit,remaining;
  static ZyChatToolBudget? tryParse(Object? raw) {
    if (raw is! Map || raw['scope'] != 'turn' || raw['unit'] != 'tool-call' || raw['reset'] != 'next-turn') return null;
    int? count(Object? value) => value is int && value >= 0 ? value : null;
    final limit = count(raw['limit']), remaining = count(raw['remaining']);
    if (limit != null && remaining != null && remaining > limit) return null;
    return ZyChatToolBudget(limit,remaining);
  }
}

class ZyLifeCatalog {
  const ZyLifeCatalog({required this.contract, required this.capabilities, required this.mediaSupported,
    this.runtimeCapabilities,this.modelExecution,this.chatToolBudget});

  final String contract;
  final Set<String> capabilities;
  final bool mediaSupported;
  final ZyRuntimeCapabilities? runtimeCapabilities;
  final ZyModelExecution? modelExecution;
  final ZyChatToolBudget? chatToolBudget;

  bool supports(String capability) => capabilities.contains(capability);
}

final _photoId = RegExp(r'^[0-5]-[0-9a-f]{64}(-r)?$');

class ZyFeedItem {
  const ZyFeedItem({
    required this.id,
    required this.title,
    required this.summary,
    required this.whyCreated,
    required this.verification,
    required this.freshness,
    required this.read,
    required this.linkedGoalIds,
    required this.linkedTaskIds,
    this.sourceTitle,
    this.sourceUrl,
    this.photos = const [],
    this.photoSource,
    this.timeNotice,
    this.createdAt,
    this.publishedAt,
    this.feedback,
    this.linkedIdeaId,
    this.unreadUpdate = false,
    this.majorUpdate = false,
    this.needsBrowser = false,
    this.eventVersion = 1,
    this.previousTitle,
  });

  final String id;
  final String title;
  final String summary;
  final String whyCreated;

  /// verified | unverified | rumor | corrected
  final String verification;

  /// fresh | background | unknown-date
  final String freshness;
  final bool read;

  /// like | dislike | null
  final String? feedback;
  final String? sourceTitle;
  final String? sourceUrl;
  final List<String> photos;
  final String? photoSource;
  final String? timeNotice;
  final DateTime? createdAt;
  final DateTime? publishedAt;
  final String? linkedIdeaId;
  final List<String> linkedGoalIds;
  final List<String> linkedTaskIds;

  /// Title before the latest correction (verification == corrected).
  final bool unreadUpdate;
  final bool majorUpdate;
  final bool needsBrowser;
  final int eventVersion;
  final String? previousTitle;

  static ZyFeedItem? tryParse(Object? raw) {
    final m = _map(raw);
    if (m == null) return null;
    final id = _textOrNull(m['id']);
    if (id == null) return null;
    final source = _map(m['source']);
    final status = _map(m['status']);
    final photoIds = m['photos'];
    final related = _textOrNull(m['photoSource']);
    final link = Uri.tryParse(related ?? '');
    final hasAttribution = link != null && link.isScheme('https') &&
        link.host.contains('.') && !link.hasPort && !link.hasQuery && !link.hasFragment &&
        link.userInfo.isEmpty && related!.length <= 500 &&
        !RegExp(r'^(?:localhost|[0-9]+(?:\.[0-9]+){3}$)|\.(?:localhost|local|internal|onion)$', caseSensitive: false).hasMatch(link.host);
    final photoSlots = <String>{};
    final photos = photoIds is List
        ? photoIds.whereType<String>().where((id) => _photoId.hasMatch(id) &&
            id.endsWith('-r') == hasAttribution && photoSlots.add(id[0]))
            .take(hasAttribution ? 1 : 6).toList(growable: false)
        : const <String>[];
    final goals = m['linkedGoalIds'];
    final tasks = m['linkedTaskIds'];
    String? previousTitle;
    final revisions = m['revisions'];
    if (revisions is List && revisions.isNotEmpty) {
      final previous = _map(_map(revisions.first)?['previous']);
      previousTitle = _textOrNull(previous?['title']);
    }
    return ZyFeedItem(
      id: id,
      title: _text(m['title']),
      summary: _text(m['summary']),
      whyCreated: _text(m['whyCreated']),
      verification: _textOrNull(m['verification']) ?? 'unverified',
      freshness: _textOrNull(m['freshness']) ?? 'unknown-date',
      needsBrowser: m['needsBrowser'] == true,
      majorUpdate: m['eventVersion'] is int && _map(m['pendingNotification'])?['eventVersion'] == m['eventVersion'],
      unreadUpdate: m['unreadUpdate'] == true,
      eventVersion: m['eventVersion'] == null ? 1 : _int(m['eventVersion']),
      read: status?['read'] == true,
      feedback: _textOrNull(status?['feedback']),
      sourceTitle: _textOrNull(source?['title']),
      sourceUrl: _textOrNull(source?['url']),
      photos: photos,
      photoSource: hasAttribution ? related : null,
      timeNotice: _textOrNull(m['timeNotice']),
      createdAt: _time(m['createdAt']),
      publishedAt: _time(m['publishedAt']),
      linkedIdeaId: _textOrNull(m['linkedIdeaId']),
      linkedGoalIds: goals is List
          ? [
              for (final g in goals)
                if (g is String) g,
            ]
          : const [],
      linkedTaskIds: tasks is List
          ? [
              for (final t in tasks)
                if (t is String) t,
            ]
          : const [],
      previousTitle: previousTitle,
    );
  }
}

class ZyIdeaEvidenceRef {
  const ZyIdeaEvidenceRef({required this.kind, required this.id, this.version, this.observedAt});

  final String kind;
  final String id;
  final Object? version;
  final DateTime? observedAt;

  static ZyIdeaEvidenceRef? tryParse(Object? raw) {
    final m = _map(raw);
    if (m == null) return null;
    final id = _textOrNull(m['id']);
    if (id == null) return null;
    return ZyIdeaEvidenceRef(
      kind: _textOrNull(m['kind']) ?? 'unknown',
      id: id,
      version: m['version'],
      observedAt: _time(m['observedAt']),
    );
  }
}

class ZyIdea {
  const ZyIdea({
    required this.id,
    required this.title,
    required this.description,
    required this.status,
    required this.sourceKind,
    this.relatedFeedId,
    this.convertedKind,
    this.convertedId,
    this.createdAt,
    this.proposalVersion = 1,
    this.proposalType,
    this.category,
    this.topic,
    this.whyNow,
    this.whyRelevant,
    this.deliverable,
    this.firstStep,
    this.constraints = const [],
    this.requiredCapabilities = const [],
    this.targetUrls = const [],
    this.capabilityGaps = const [],
    this.evidenceRefs = const [],
    this.feasibility,
    this.relatedGoalId,
    this.generationRunId,
    this.feedbackDecision,
    this.feedbackVersion = 0,
    this.conversionState,
    this.unreadUpdate = false,
    this.resultStatus,
    this.resultSummary,
    this.chatWritebackState,
    this.expiresAt,
    this.discussed = false,
    this.chatSessionId,
  });

  final String id;
  final String title;
  final String description;

  /// open | adopted | parked | converted | archived
  final String status;

  /// manual | feed | assistant
  final String sourceKind;
  final String? relatedFeedId;

  /// goal | work | null
  final String? convertedKind;
  final String? convertedId;
  final DateTime? createdAt;

  final int proposalVersion;

  /// chat | work | goal | goal-adjustment
  final String? proposalType;
  final String? category;
  final String? topic;
  final String? whyNow;
  final String? whyRelevant;
  final String? deliverable;
  final String? firstStep;
  final List<String> constraints;
  final List<String> requiredCapabilities;
  final List<String> targetUrls;
  final List<String> capabilityGaps;
  final List<ZyIdeaEvidenceRef> evidenceRefs;

  /// ready | needs-input | needs-permission | unavailable
  final String? feasibility;
  final String? relatedGoalId;
  final String? generationRunId;

  /// more | rejected | saved | discussed | null
  final String? feedbackDecision;
  final int feedbackVersion;

  /// idle | converting | converted | failed
  final String? conversionState;
  final bool unreadUpdate;
  final String? resultStatus;
  final String? resultSummary;
  final String? chatWritebackState;
  final DateTime? expiresAt;
  final bool discussed;
  final String? chatSessionId;

  static ZyIdea? tryParse(Object? raw) {
    final m = _map(raw);
    if (m == null) return null;
    final id = _textOrNull(m['id']);
    if (id == null) return null;
    final source = _map(m['source']);
    final converted = _map(m['convertedTo']);
    final feedback = _map(m['feedback']);
    final result = _map(m['result']);
    final writeback = _map(m['chatWriteback']);
    List<String> strings(Object? raw) => raw is List
        ? [
            for (final v in raw)
              if (v is String && v.isNotEmpty) v,
          ]
        : const [];
    final refs = m['evidenceRefs'];
    final gaps = m['capabilityGaps'];
    final gapIds = <String>[];
    if (gaps is List) {
      for (final g in gaps) {
        final gm = _map(g);
        final gid = _textOrNull(gm?['id']);
        if (gid != null) gapIds.add(gid);
      }
    }
    return ZyIdea(
      id: id,
      title: _text(m['title']),
      description: _text(m['description']),
      status: _textOrNull(m['status']) ?? 'open',
      sourceKind: _textOrNull(source?['kind']) ?? 'manual',
      relatedFeedId: _textOrNull(m['relatedFeedId']) ?? _textOrNull(source?['feedItemId']),
      convertedKind: _textOrNull(converted?['kind']),
      convertedId: _textOrNull(converted?['id']),
      createdAt: _time(m['createdAt']),
      proposalVersion: m['proposalVersion'] == null ? 1 : _int(m['proposalVersion']),
      proposalType: _textOrNull(m['proposalType']),
      category: _textOrNull(m['category']),
      topic: _textOrNull(m['topic']),
      whyNow: _textOrNull(m['whyNow']),
      whyRelevant: _textOrNull(m['whyRelevant']),
      deliverable: _textOrNull(m['deliverable']),
      firstStep: _textOrNull(m['firstStep']),
      constraints: strings(m['constraints']),
      requiredCapabilities: strings(m['requiredCapabilities']),
      targetUrls: strings(m['targetUrls']),
      capabilityGaps: gapIds,
      evidenceRefs: refs is List ? [for (final r in refs) ?ZyIdeaEvidenceRef.tryParse(r)] : const [],
      feasibility: _textOrNull(m['feasibility']),
      relatedGoalId: _textOrNull(m['relatedGoalId']),
      generationRunId: _textOrNull(m['generationRunId']),
      feedbackDecision: _textOrNull(feedback?['decision']),
      feedbackVersion: feedback?['version'] == null ? 0 : _int(feedback?['version']),
      conversionState: _textOrNull(m['conversionState']),
      unreadUpdate: m['unreadUpdate'] == true,
      resultStatus: _textOrNull(result?['status']),
      resultSummary: _textOrNull(result?['summary']),
      chatWritebackState: _textOrNull(writeback?['state']),
      expiresAt: _time(m['expiresAt']),
      discussed: m['discussed'] == true,
      chatSessionId: _textOrNull(m['chatSessionId']),
    );
  }
}

class ZyIdeaGenerateResult {
  const ZyIdeaGenerateResult({
    required this.runId,
    required this.result,
    this.reason,
    this.zeroOutputReason,
    this.budgetPreflight,
    this.skipped,
    required this.ideas,
    this.deduplicated = false,
    this.produced = 0,
    this.updated = 0,
    this.duplicates = 0,
    this.suppressed = 0,
  });

  final String runId;
  final String result;
  final String? reason;
  final String? zeroOutputReason;
  final String? skipped;
  final Map<String,Object?>? budgetPreflight;
  final List<ZyIdea> ideas;
  final bool deduplicated;
  final int produced;
  final int updated;
  final int duplicates;
  final int suppressed;

  static ZyIdeaGenerateResult? tryParse(Object? raw) {
    final m = _map(raw);
    if (m == null) return null;
    final run = _map(m['run']) ?? m;
    final rawIdeas = m['ideas'];
    return ZyIdeaGenerateResult(
      runId: _textOrNull(run['id']) ?? '',
      result: _textOrNull(run['result']) ?? 'ok',
      reason: _textOrNull(run['reason']),
      zeroOutputReason: _textOrNull(run['zeroOutputReason']),
      budgetPreflight: _map(_map(run['usage'])?['budgetPreflight']),
      skipped: _textOrNull(m['skipped']),
      ideas: [
        if (rawIdeas is List)
          for (final item in rawIdeas) ?ZyIdea.tryParse(item),
      ],
      deduplicated: m['deduplicated'] == true,
      produced: _int(run['produced']),
      updated: _int(run['updated']),
      duplicates: _int(run['duplicates']),
      suppressed: _int(run['suppressed']),
    );
  }
}

class ZyIdeaDiscussion {
  const ZyIdeaDiscussion({required this.key, required this.proposalVersion, this.chatSessionId});

  final String key;
  final int proposalVersion;
  final String? chatSessionId;
}

/// Verified per-goal view of the existing background scheduler. This is not
/// a second scheduler or a promise that a model request will succeed.
class ZyGoalFollowup {
  const ZyGoalFollowup({
    required this.state,
    required this.enabled,
    required this.globalEnabled,
    required this.budgetRemaining,
    this.reason,
    this.nextEvaluateAt,
    this.nextSchedulerAt,
    this.modelCostClass,
    this.planObjective,
    this.planCriteria,
    this.planStatus,
    this.lastReason,
  });
  final String state;
  final bool enabled, globalEnabled;
  final int budgetRemaining;
  final String? reason, modelCostClass;
  final String? planObjective, planCriteria, planStatus, lastReason;
  final DateTime? nextEvaluateAt, nextSchedulerAt;
  static ZyGoalFollowup? tryParse(Object? raw) {
    final m = _map(raw);
    if (m == null ||
        !const [
          'manual',
          'disabled',
          'blocked',
          'scheduled',
          'executing',
          'paused',
          'completed',
        ].contains(m['state']) ||
        m['enabled'] is! bool ||
        m['globalEnabled'] is! bool ||
        m['budgetRemaining'] is! int ||
        (m['budgetRemaining'] as int) < 0) {
      return null;
    }
    final plan = _map(m['plan']);
    return ZyGoalFollowup(
      state: m['state'] as String,
      enabled: m['enabled'] as bool,
      globalEnabled: m['globalEnabled'] as bool,
      budgetRemaining: m['budgetRemaining'] as int,
      reason: _textOrNull(m['reason']),
      modelCostClass: _textOrNull(m['modelCostClass']),
      nextEvaluateAt: _time(m['nextEvaluateAt']),
      nextSchedulerAt: _time(m['nextSchedulerAt']),
      planObjective: _textOrNull(plan?['objective']),
      planCriteria: _textOrNull(plan?['criteria']),
      planStatus: _textOrNull(plan?['status']),
      lastReason: _textOrNull(m['lastReason']),
    );
  }
}

class ZyGoal {
  const ZyGoal({
    this.targetUrls = const [],
    this.proposalVersion,
    required this.id,
    required this.title,
    required this.description,
    required this.category,
    required this.phase,
    required this.stage,
    required this.nextStep,
    required this.important,
    required this.evidenceCount,
    required this.sourceKind,
    this.latestEvidence,
    this.workTaskId,
    this.workStatus,
    this.completedAt,
    this.updatedAtVersion,
    this.autonomyEnabled = false,
    this.autonomyState = 'disabled',
    this.autoComplete = false,
    this.autonomyPolicyVersion = 0,
    this.autonomyBlockedReason,
    this.autonomyNextEvaluateAt,
    this.followup,
  });

  final List<String> targetUrls;
  final int? proposalVersion;
  final String id;
  final String title;
  final String description;
  final String category;

  /// active | paused | completed
  final String phase;

  /// planned | in_progress | review | done | blocked
  final String stage;
  final String nextStep;
  final bool important;
  final int evidenceCount;
  final String? latestEvidence;

  /// manual | idea
  final String sourceKind;
  final String? workTaskId;
  final String? workStatus;
  final DateTime? completedAt;

  /// Exact stored ISO version for the existing owner edit CAS.
  final String? updatedAtVersion;

  /// 自主推进授权是否开启（宿主 `goal.autonomy.enabled`）。
  final bool autonomyEnabled;

  /// disabled | idle | planning | running | waiting | blocked | paused | needs_owner | revoked | completed
  final String autonomyState;

  /// 主人是否允许“全部步骤原生核验后自动完成普通目标”（重要目标始终等主人确认）。
  final bool autoComplete;
  final int autonomyPolicyVersion;
  final String? autonomyBlockedReason;
  final DateTime? autonomyNextEvaluateAt;
  final ZyGoalFollowup? followup;

  static ZyGoal? tryParse(Object? raw) {
    final m = _map(raw);
    if (m == null) return null;
    final id = _textOrNull(m['id']);
    if (id == null) return null;
    final progress = _map(m['progress']);
    final evidence = m['evidence'];
    String? latestEvidence;
    if (evidence is List) {
      for (final entry in evidence) {
        final text = _textOrNull(_map(entry)?['text']);
        if (text != null) latestEvidence = text;
      }
    }
    final works = m['works'];
    String? workTaskId;
    String? workStatus;
    if (works is List && works.isNotEmpty) {
      final last = _map(works.last);
      workTaskId = _textOrNull(last?['taskId']);
      workStatus = _textOrNull(last?['status']);
    }
    final source = _map(m['source']);
    final count = progress?['evidenceCount'];
    final binding = _map(m['proposalBinding']);
    final targets = binding?['targetUrls'];
    final version = binding?['proposalVersion'];
    final autonomy = _map(m['autonomy']);
    final policyVersion = autonomy?['policyVersion'];
    return ZyGoal(
      targetUrls: targets is List ? targets.whereType<String>().toList() : const [],
      proposalVersion: version is int ? version : null,
      id: id,
      title: _text(m['title']),
      description: _text(m['description']),
      category: _textOrNull(m['category']) ?? 'other',
      phase: _textOrNull(m['phase']) ?? 'active',
      stage: _textOrNull(m['stage']) ?? 'planned',
      nextStep: _text(m['nextStep']),
      important: m['important'] == true,
      evidenceCount: count is num ? count.round() : (evidence is List ? evidence.length : 0),
      latestEvidence: latestEvidence,
      sourceKind: _textOrNull(source?['kind']) ?? 'manual',
      workTaskId: workTaskId,
      workStatus: workStatus,
      completedAt: _time(m['completedAt']),
      updatedAtVersion: _time(m['updatedAt']) == null ? null : _textOrNull(m['updatedAt']),
      autonomyEnabled: autonomy?['enabled'] == true,
      autonomyState: _textOrNull(autonomy?['state']) ?? 'disabled',
      autoComplete: autonomy?['autoComplete'] == true,
      autonomyPolicyVersion: policyVersion is num ? policyVersion.round() : 0,
      autonomyBlockedReason: _textOrNull(autonomy?['blockedReason']),
      autonomyNextEvaluateAt: _time(autonomy?['nextEvaluateAt']),
      followup: ZyGoalFollowup.tryParse(m['followup']),
    );
  }
}

class ZyPage<T> {
  const ZyPage({required this.items, this.nextCursor});

  final List<T> items;
  final String? nextCursor;

  bool get hasMore => nextCursor != null;
}

class ZyFeedInstruction {
  const ZyFeedInstruction({required this.text, required this.version, this.updatedAt, this.note});

  final String text;
  final int version;
  final DateTime? updatedAt;
  final String? note;

  ZyFeedInstruction copyWith({String? text, int? version, String? note}) => ZyFeedInstruction(
    text: text ?? this.text,
    version: version ?? this.version,
    updatedAt: updatedAt,
    note: note ?? this.note,
  );
}

class ZyExploreRun {
  const ZyExploreRun({
    required this.id,
    required this.result,
    this.reason,
    this.zeroOutputReason,
    this.produced = 0,
    this.updated = 0,
    this.duplicates = 0,
    this.invalid = 0,
  });

  final String id;

  /// ok | skipped | failed | rejected-budget | cancelled
  final String result;
  final String? reason;
  final String? zeroOutputReason;
  final int produced;
  final int updated;
  final int duplicates;
  final int invalid;
}

class ZyExploreResult {
  const ZyExploreResult({required this.run, required this.items, required this.deduplicated});

  final ZyExploreRun run;
  final List<ZyFeedItem> items;
  final bool deduplicated;
}

// ── Client ──────────────────────────────────────────────────────────────────

class ZyLifeApi {
  const ZyLifeApi(this.client);

  final DshClient? client;

  DshConnection _connection() {
    final client = this.client;
    if (client == null) throw const ZyLifeHostUnavailable('not-connected');
    if (!client.canReachDshGo) throw const ZyLifeHostUnavailable('dsh-go-unreachable');
    final connection = client.connection;
    final loopback = const ['127.0.0.1', '::1'].contains(connection.baseUri.host);
    if (!loopback && (connection.baseUri.scheme != 'https' || !connection.hasCookie)) {
      throw const ZyLifeHostUnavailable('insecure-remote');
    }
    return connection;
  }

  Future<Map<String, Object?>> _request(
    String method,
    String path, {
    Map<String, String>? query,
    Object? body,
    Duration timeout = const Duration(seconds: 15),
    bool notFoundIsUnsupported = false,
  }) async {
    final connection = _connection();
    final DshHttpResponse response;
    final Object payload = body ?? const <String, Object?>{};
    switch (method) {
      case 'GET':
        response = await connection.get('$zyLifeRoot$path', query: query, timeout: timeout);
      case 'POST':
        response = await connection.postJson('$zyLifeRoot$path', payload, timeout: timeout);
      case 'PUT':
        response = await connection.putJson('$zyLifeRoot$path', payload, timeout: timeout);
      default:
        throw ArgumentError.value(method);
    }
    final dynamic decoded = _tryDecode(response.text);
    final Map<String, Object?>? data = _map(decoded);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (data == null) throw const FormatException('zy-life: response is not a JSON object');
      if (data['v'] != 1) throw FormatException('zy-life: unexpected envelope version ${data['v']}');
      return data;
    }
    String? code;
    var message = 'HTTP ${response.statusCode}';
    Map<String, Object?>? details;
    final error = _map(data?['error']);
    if (error != null) {
      code = _textOrNull(error['code']);
      message = _textOrNull(error['message']) ?? message;
      details = _map(error['details']);
    }
    if (response.statusCode == 404 &&
        (notFoundIsUnsupported || code == 'zy/route-not-found' || code == 'route-not-found')) {
      throw const ZyLifeUnsupported();
    }
    throw ZyLifeException(
      code ?? 'zy/http-${response.statusCode}',
      message,
      status: response.statusCode,
      details: details,
    );
  }

  Future<ZyLifeCatalog> catalog() async {
    final data = await _request('GET', '/catalog', timeout: const Duration(seconds: 8), notFoundIsUnsupported: true);
    final contract = _textOrNull(data['contract']);
    if (contract != zyLifeContract) throw ZyLifeUnsupported('host contract: ${contract ?? 'unknown'}');
    final capabilities = <String>{};
    final rawCaps = data['capabilities'];
    if (rawCaps is List) {
      for (final cap in rawCaps) {
        if (cap is String && cap.isNotEmpty) capabilities.add(cap);
      }
    }
    final media = _map(data['media']);
    return ZyLifeCatalog(
      contract: contract!,
      capabilities: Set.unmodifiable(capabilities),
      mediaSupported: media?['supported'] == true,
      runtimeCapabilities: ZyRuntimeCapabilities.tryParse(data['runtimeCapabilities']),
      modelExecution: ZyModelExecution.tryParse(data['modelExecution']),
      chatToolBudget: ZyChatToolBudget.tryParse(data['chatToolBudget']),
    );
  }

  Future<ZyFeedInstruction> readFeedInstruction() async {
    final data = await _request('GET', '/feed/instruction');
    final instruction = _map(data['instruction']);
    return ZyFeedInstruction(
      text: _text(instruction?['text']),
      version: _int(instruction?['version']),
      updatedAt: _time(instruction?['updatedAt']),
      note: _textOrNull(instruction?['effectiveText']) ?? _textOrNull(data['note']),
    );
  }

  Future<ZyFeedInstruction> saveFeedInstruction(String text, {int? expectedVersion}) async {
    final data = await _request('PUT', '/feed/instruction', body: {'text': text, 'expectedVersion': ?expectedVersion});
    final instruction = _map(data['instruction']);
    return ZyFeedInstruction(
      text: _text(instruction?['text']),
      version: _int(instruction?['version']),
      updatedAt: _time(instruction?['updatedAt']),
      note: _textOrNull(instruction?['effectiveText']) ?? _textOrNull(data['note']),
    );
  }

  Future<Uint8List> feedPhoto(String itemId, String id, {required bool full}) async {
    if (!_photoId.hasMatch(id)) throw const FormatException('Invalid feed image');
    final result = await _request('GET',
      '/feed/items/${Uri.encodeComponent(itemId)}/photos/$id/${full ? 'full' : 'thumb'}');
    final data = result['data'];
    if (data is! String || data.isEmpty || data.length > (full ? 5592408 : 699052)) {
      throw const FormatException('Invalid feed image data');
    }
    final bytes = base64Decode(data);
    final jpeg = bytes.length >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff;
    final png = bytes.length >= 8 && const [137, 80, 78, 71, 13, 10, 26, 10].indexed.every((x) => bytes[x.$1] == x.$2);
    final webp = bytes.length >= 12 && ascii.decode(bytes.sublist(0, 4), allowInvalid: true) == 'RIFF' &&
        ascii.decode(bytes.sublist(8, 12), allowInvalid: true) == 'WEBP';
    if (bytes.length > (full ? 4 * 1024 * 1024 : 512 * 1024) || !(jpeg || full && (png || webp))) {
      throw const FormatException('Invalid feed image format');
    }
    return bytes;
  }

  Future<ZyPage<ZyFeedItem>> listFeed({String? cursor, int limit = 30}) async {
    final data = await _request(
      'GET',
      '/feed/items',
      query: {'limit': '$limit', if (cursor != null && cursor.isNotEmpty) 'cursor': cursor},
    );
    return _parsePage(data, ZyFeedItem.tryParse);
  }

  Future<Map<String, Object?>> schedule({String? action, Map<String, Object?>? patch}) async {
    if (action != null && !['stop', 'resume'].contains(action)) throw ArgumentError.value(action);
    final data = await _request(
      action != null
          ? 'POST'
          : patch != null
          ? 'PUT'
          : 'GET',
      action == null ? '/schedule' : '/schedule/$action',
      body: patch,
    );
    return _map(data['schedule']) ?? (throw const ZyLifeException('zy/schedule', '无效的后台配置'));
  }

  Future<ZyExploreResult?> lookupExplore(String id) async {
    final data = await _request('GET', '/feed/explore', query: {'requestId': id});
    switch (data['state']) {
      case 'absent':
        return null;
      case 'running':
        throw const ZyLifeException('zy/running', '上次探索仍在运行，请稍后查看');
      case 'expired':
        throw const ZyLifeException('zy/run-expired', '原探索明细已过期，未重新执行');
      case 'done':
        return _parseExplore(data);
      default:
        throw const ZyLifeException('zy/recovery', '无法确认上次探索状态');
    }
  }

  Future<ZyExploreResult> exploreFeed({
    required String requestId,
    int maxItems = 3,
    Map<String, Object?>? approval,
  }) async {
    final data = await _request(
      'POST',
      '/feed/explore',
      body: {
        'requestId': requestId,
        'maxItems': maxItems,
        if (approval != null) ...{
          'approvalScope': approval,
          'budgetUnits': approval['budgetUnits'],
          'authorizePaidModel': true,
          'authorizeUnknownCost': approval['costClass'] == 'unknown',
        },
      },

      timeout: const Duration(seconds: 120),
    );
    return _parseExplore(data);
  }

  ZyExploreResult _parseExplore(Map<String, Object?> data) {
    final run = _map(data['run']);
    if (run?['status'] == 'running') throw const ZyLifeException('zy/running', '探索仍在运行');
    final budgetPreflight = _map(_map(run?['usage'])?['budgetPreflight']);
    if (run?['result'] == 'failed' || run?['result'] == 'rejected-budget' || budgetPreflight?['ok'] == false) {
      throw ZyLifeException('zy/explore-failed', '上次探索失败，${run?['reason'] ?? '未完成'}',
          details: {'runId': run?['id'], if (budgetPreflight != null) 'budgetPreflight': budgetPreflight,
            if (_textOrNull(run?['zeroOutputReason']) case final reason?) 'zeroOutputReason': reason,
            if (_textOrNull(run?['reason']) case final reason?) 'reason': reason});
    }
    final rawItems = data['items'];
    return ZyExploreResult(
      run: ZyExploreRun(
        id: _textOrNull(run?['id']) ?? '',
        result: _textOrNull(run?['result']) ?? 'ok',
        reason: _textOrNull(run?['reason']),
        zeroOutputReason: _textOrNull(run?['zeroOutputReason']),
        produced: _int(run?['produced']),
        updated: _int(run?['updated']),
        duplicates: _int(run?['duplicates']),
        invalid: _int(run?['invalid']),
      ),
      items: [
        if (rawItems is List)
          for (final item in rawItems) ?ZyFeedItem.tryParse(item),
      ],
      deduplicated: data['deduplicated'] == true,
    );
  }

  Future<String> goalToWork(
    String goalId,
    String chatId, {
    List<String> confirmedTargets = const [],
    int? expectedVersion,
  }) async {
    final data = await _request(
      'POST',
      '/goals/${Uri.encodeComponent(goalId)}/to-work',
      body: {
        'confirmedTargets': confirmedTargets,
        'expectedVersion': ?expectedVersion,
        'chatSessionId': chatId,
        'requestId': 'goal-work-$goalId',
      },
    );
    return _textOrNull(_map(data['work'])?['taskId']) ??
        (throw const ZyLifeException('zy/work-unconfirmed', '任务受理状态待确认'));
  }

  Future<String> discuss(String itemId, String chatId, {int? eventVersion}) async {
    final data = await _request(
      'POST',
      '/feed/items/${Uri.encodeComponent(itemId)}/feedback',
      body: {'eventVersion': ?eventVersion, 'action': 'discuss', 'chatSessionId': chatId},
    );
    final key = _map(_map(data['item'])?['discuss'])?['key'];
    if (key is! String || !RegExp(r'^[0-9a-f-]{36}$').hasMatch(key)) {
      throw const ZyLifeException('zy/discuss', '宿主无法绑定当前聊天，请检查版本或重新连接');
    }
    return key;
  }

  Future<ZyFeedItem> feedFeedback(String itemId, String action, {int? eventVersion}) async {
    final data = await _request(
      'POST',
      '/feed/items/${Uri.encodeComponent(itemId)}/feedback',
      body: {'action': action, 'eventVersion': ?eventVersion},
    );
    final item = ZyFeedItem.tryParse(data['item']);
    if (item == null) throw const FormatException('zy-life: bad feed item');
    return item;
  }

  Future<ZyIdea> feedToIdea(String itemId, {required String requestId}) async {
    final data = await _request(
      'POST',
      '/feed/items/${Uri.encodeComponent(itemId)}/to-idea',
      body: {'requestId': requestId},
    );
    final idea = ZyIdea.tryParse(data['idea']);
    if (idea == null) throw const FormatException('zy-life: bad idea');
    return idea;
  }

  Future<ZyPage<ZyIdea>> listIdeas({String? cursor, int limit = 30, String? status, String? source}) async {
    final data = await _request(
      'GET',
      '/ideas',
      query: {
        'limit': '$limit',
        if (cursor != null && cursor.isNotEmpty) 'cursor': cursor,
        if (status != null && status.isNotEmpty) 'status': status,
        if (source != null && source.isNotEmpty) 'source': source,
      },
    );
    return _parsePage(data, ZyIdea.tryParse);
  }

  Future<ZyIdeaGenerateResult?> lookupIdeaGenerate(String requestId) async {
    final data = await _request('GET', '/ideas/generate', query: {'requestId': requestId});
    final state = _textOrNull(data['state']);
    if (state == 'absent') return null;
    if (state == 'running') throw const ZyLifeException('zy/running', '上次点子发现仍在运行，请稍后查看');
    if (state == 'expired') throw const ZyLifeException('zy/run-expired', '原点子发现明细已过期，未重新执行');
    if (state == 'done') return ZyIdeaGenerateResult.tryParse(data);
    throw const ZyLifeException('zy/recovery', '无法确认上次点子发现状态');
  }

  Future<ZyIdeaGenerateResult> generateIdeas({
    required String requestId,
    String? intent,
    String? seedIdeaId,
    int maxItems = 3,
    Map<String, Object?>? approval,
  }) async {
    final data = await _request(
      'POST',
      '/ideas/generate',
      body: {
        'requestId': requestId,
        if (intent != null && intent.trim().isNotEmpty) 'intent': intent.trim(),
        if (seedIdeaId != null && seedIdeaId.isNotEmpty) 'seedIdeaId': seedIdeaId,
        'maxItems': maxItems,
        if (approval != null) ...{
          'approvalScope': approval,
          'budgetUnits': approval['budgetUnits'],
          'authorizePaidModel': true,
          'authorizeUnknownCost': approval['costClass'] == 'unknown',
          if (approval['approvedAdditionalUnits'] != null)
            'approvedAdditionalUnits': approval['approvedAdditionalUnits'],
        },
      },
      timeout: const Duration(seconds: 120),
    );
    return ZyIdeaGenerateResult.tryParse(data) ?? (throw const ZyLifeException('zy/ideas', '无效的点子发现结果'));
  }

  Future<ZyIdea> ideaFeedback(
    String ideaId,
    String action, {
    String? scope,
    String? reason,
    int? expectedVersion,
    String? requestId,
  }) async {
    final data = await _request(
      'POST',
      '/ideas/${Uri.encodeComponent(ideaId)}/feedback',
      body: {
        'action': action,
        'requestId': requestId ?? newZyRequestId(),
        'scope': ?scope,
        if (reason != null && reason.isNotEmpty) 'reason': reason,
        'expectedVersion': ?expectedVersion,
      },
    );
    final idea = ZyIdea.tryParse(data['idea']);
    if (idea == null) throw const FormatException('zy-life: bad idea');
    return idea;
  }

  Future<ZyIdeaDiscussion> discussIdea(String ideaId, String chatId, {String? requestId}) async {
    final data = await _request(
      'POST',
      '/ideas/${Uri.encodeComponent(ideaId)}/discuss',
      body: {'chatSessionId': chatId, 'requestId': requestId ?? newZyRequestId()},
    );
    final ref = _map(data['contextRef']);
    final key = _textOrNull(ref?['key']);
    if (key == null || !RegExp(r'^[0-9a-f-]{36}$').hasMatch(key)) {
      throw const ZyLifeException('zy/discuss', '宿主无法绑定当前聊天，请检查版本或重新连接');
    }
    return ZyIdeaDiscussion(
      key: key,
      proposalVersion: ref?['proposalVersion'] is num ? _int(ref?['proposalVersion']) : 1,
      chatSessionId: _textOrNull(ref?['chatSessionId']),
    );
  }

  Future<String> ideaToWork(
    String ideaId, {
    List<String> confirmedTargets = const [],
    required String requestId,
    String? chatSessionId,
    int? expectedVersion,
    bool retry = false,
  }) async {
    final data = await _request(
      'POST',
      '/ideas/${Uri.encodeComponent(ideaId)}/to-work',
      body: {
        'requestId': requestId,
        if (chatSessionId != null && chatSessionId.isNotEmpty) 'chatSessionId': chatSessionId,
        'confirmedTargets': confirmedTargets,
        'expectedVersion': ?expectedVersion,
        if (retry) 'retry': true,
      },
      timeout: const Duration(seconds: 45),
    );
    final taskId = _textOrNull(_map(data['work'])?['taskId']);
    if (taskId != null) return taskId;
    if (data['pending'] == true) throw const ZyLifeException('zy/work-unconfirmed', '任务受理状态待确认');
    throw const ZyLifeException('zy/work-unavailable', '任务未能提交');
  }

  Future<ZyIdea> createIdea({required String title, String? description, required String requestId}) async {
    final data = await _request(
      'POST',
      '/ideas',
      body: {
        'title': title,
        if (description != null && description.trim().isNotEmpty) 'description': description,
        'requestId': requestId,
      },
    );
    final idea = ZyIdea.tryParse(data['idea']);
    if (idea == null) throw const FormatException('zy-life: bad idea');
    return idea;
  }

  Future<ZyGoal> ideaToGoal(
    String ideaId, {
    required String requestId,
    int? expectedVersion,
    String? chatSessionId,
  }) async {
    final data = await _request(
      'POST',
      '/ideas/${Uri.encodeComponent(ideaId)}/to-goal',
      body: {
        'requestId': requestId,
        'expectedVersion': ?expectedVersion,
        if (chatSessionId != null && chatSessionId.isNotEmpty) 'chatSessionId': chatSessionId,
      },
    );
    final goal = ZyGoal.tryParse(data['goal']);
    if (goal == null) throw const FormatException('zy-life: bad goal');
    return goal;
  }

  Future<ZyPage<ZyGoal>> listGoals({String? cursor, int limit = 30}) async {
    final data = await _request(
      'GET',
      '/goals',
      query: {'limit': '$limit', if (cursor != null && cursor.isNotEmpty) 'cursor': cursor},
    );
    return _parsePage(data, ZyGoal.tryParse);
  }

  Future<ZyGoal> createGoal({required String title, String? category, required String requestId}) async {
    final data = await _request(
      'POST',
      '/goals',
      body: {'title': title, if (category != null && category.isNotEmpty) 'category': category, 'requestId': requestId},
    );
    final goal = ZyGoal.tryParse(data['goal']);
    if (goal == null) throw const FormatException('zy-life: bad goal');
    return goal;
  }

  /// Read the actual newly created goal, not a phone-side placeholder.
  Future<ZyGoal> getGoal(String goalId) async {
    final data = await _request('GET', '/goals/${Uri.encodeComponent(goalId)}');
    final goal = ZyGoal.tryParse(data['goal']);
    if (goal == null || goal.id != goalId) throw const FormatException('zy-life: invalid goal receipt');
    return goal;
  }

  /// Owner-initiated edit of existing fields, not generated plan text. Require
  /// exact original version and verify against native readback before updating UI.
  Future<ZyGoal> updateGoalDetails(
    String goalId, {
    required String expectedUpdatedAt,
    required String title,
    required String description,
    required String nextStep,
  }) async {
    final normalizedTitle = title.trim(), normalizedDescription = description.trim(), normalizedNext = nextStep.trim();
    bool matches(ZyGoal g) =>
        g.id == goalId &&
        g.updatedAtVersion != null &&
        g.updatedAtVersion != expectedUpdatedAt &&
        g.title == normalizedTitle &&
        g.description == normalizedDescription &&
        g.nextStep == normalizedNext;
    try {
      final data = await _request(
        'PUT',
        '/goals/${Uri.encodeComponent(goalId)}',
        body: {
          'expectedUpdatedAt': expectedUpdatedAt,
          'title': normalizedTitle,
          'description': normalizedDescription,
          'nextStep': normalizedNext,
        },
      );
      final result = ZyGoal.tryParse(data['goal']);
      if (result == null || !matches(result)) throw const ZyLifeException('zy/goal-edit-unverified', '目标修改尚未核实');
    } on DshTransportException {
      // Do not resubmit a write if acceptance was lost. Verify desired state.
      final after = await getGoal(goalId);
      if (matches(after)) return after;
      rethrow;
    }
    final after = await getGoal(goalId);
    if (!matches(after)) throw const ZyLifeException('zy/goal-edit-unverified', '目标修改尚未核实');
    return after;
  }

  Future<ZyGoal> goalAction(String goalId, String action) async {
    final payload = action == 'complete' ? const {'actor': 'owner'} : const <String, Object?>{};
    final data = await _request('POST', '/goals/${Uri.encodeComponent(goalId)}/$action', body: payload);
    final goal = ZyGoal.tryParse(data['goal']);
    if (goal == null) throw const FormatException('zy-life: bad goal');
    return goal;
  }

  /// 主人对目标自主推进策略的操作：enable | pause | resume | disable | revoke。
  Future<ZyGoal> updateGoalAutonomy(
    String goalId, {
    required String action,
    bool? autoComplete,
    int? expectedPolicyVersion,
  }) async {
    final data = await _request(
      'POST',
      '/goals/${Uri.encodeComponent(goalId)}/autonomy',
      body: {'action': action, 'autoComplete': ?autoComplete, 'expectedPolicyVersion': ?expectedPolicyVersion},
    );
    final goal = ZyGoal.tryParse(data['goal']);
    if (goal == null) throw const FormatException('zy-life: bad goal');
    return goal;
  }

  static ZyPage<T> _parsePage<T>(Map<String, Object?> data, T? Function(Object?) parse) {
    final rawItems = data['items'];
    final items = <T>[];
    if (rawItems is List) {
      for (final raw in rawItems) {
        final parsed = parse(raw);
        if (parsed != null) items.add(parsed);
      }
    }
    final next = data['nextCursor'];
    return ZyPage(items: items, nextCursor: next is String && next.isNotEmpty ? next : null);
  }
}

String newZyRequestId() {
  final random = Random.secure();
  final token = base64Url.encode(List.generate(18, (_) => random.nextInt(256))).replaceAll('=', '');
  return 'zyreq-$token';
}

// ── Decoding helpers ────────────────────────────────────────────────────────

Object? _tryDecode(String text) {
  if (text.trim().isEmpty) return null;
  try {
    return jsonDecode(text);
  } on FormatException {
    return null;
  }
}

Map<String, Object?>? _map(Object? value) {
  if (value is Map<String, Object?>) return value;
  if (value is Map) {
    final out = <String, Object?>{};
    for (final entry in value.entries) {
      if (entry.key is! String) return null;
      out[entry.key as String] = entry.value;
    }
    return out;
  }
  return null;
}

String _text(Object? value) => value is String ? value : '';

String? _textOrNull(Object? value) => value is String && value.isNotEmpty ? value : null;

int _int(Object? value) => value is num ? value.round() : 0;

DateTime? _time(Object? value) => value is String ? DateTime.tryParse(value) : null;
