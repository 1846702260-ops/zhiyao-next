// Owner-scoped, read-through views of the existing Host. No durable client
// shadow task/schedule/memory stores, and no new execution service.
import 'dart:convert';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';

import '../../state/work_session_source_state.dart';
import '../companion/muse_tasks.dart';
import '../companion/muse_owner_intent.dart';
import '../companion/muse_main_chat_api.dart';

typedef HubMap = Map<String, Object?>;

HubMap hubMap(Object? value) => value is Map ? Map<String, Object?>.from(value) : {};
String? hubString(Object? value) => value is String && value.trim().isNotEmpty ? value : null;
List<HubMap> hubMaps(Object? value) => value is List ? value.whereType<Map>().map(hubMap).toList() : [];
DateTime? hubDate(Object? value) {
  if (value is num && value > 0) {
    // Epoch seconds or milliseconds; native session dates already are DateTime.
    return DateTime.fromMillisecondsSinceEpoch(value < 100000000000 ? (value * 1000).round() : value.round());
  }
  return value is String ? DateTime.tryParse(value) : null;
}

String hubRequestId() =>
    'pet-hub-${base64Url.encode(List.generate(18, (_) => Random.secure().nextInt(256))).replaceAll('=', '')}';

class PetHubHost {
  PetHubHost(this.client);
  final DshClient client;
  bool _approvalSupported = false;
  DshConnection get connection {
    if (!client.canReachDshGo) throw StateError('bridge unavailable');
    final c = client.connection;
    if (!c.hasCookie || (!const ['127.0.0.1', '::1'].contains(c.baseUri.host) && c.baseUri.scheme != 'https')) {
      throw StateError('owner connection unavailable');
    }
    return c;
  }

  Future<HubMap> read(String path, {Map<String, String>? query}) async {
    final response = await connection.getBounded(
      path,
      query: query,
      maxBytes: 2 * 1024 * 1024,
      autoUncompress: true,
      timeout: const Duration(seconds: 18),
    );
    if (response.statusCode != 200) throw StateError('host read unavailable (${response.statusCode})');
    final data = jsonDecode(utf8.decode(response.body));
    if (data is! Map || data['v'] != 1) throw const FormatException('invalid host response');
    return hubMap(data);
  }

  Future<HubMap> memory({Map<String, String>? query}) async {
    final envelope = await read('/zy-admin/api/memory', query: query);
    if (envelope['section'] != 'memory') throw const FormatException('invalid memory view');
    return envelope;
  }

  Future<HubMap> memoryAction(HubMap body) async {
    final response = await connection.postOwnerAdminAction(body);
    final data = hubMap(jsonDecode(utf8.decode(response.body)));
    if (response.statusCode != 200 ||
        data['v'] != 1 ||
        data['ok'] != true ||
        data['action'] != body['action'] ||
        hubMap(data['readback'])['verified'] != true) {
      // Show only safe reason codes; the Host's provider error may be private.
      final code = hubString(hubMap(data['error'])['code']);
      throw PetHubActionError(code ?? 'not-verified');
    }
    return hubMap(data['readback']);
  }

  /// Modern owner route pages the native log and includes exact related
  /// tool/call evidence. A genuine 404 is the only legacy fallback.
  Future<HubApprovalPage> approvalPage(
    String sessionId, {
    int? cursor,
    int? beforeSeq,
    List<String> callIds = const [],
    DshHttpAbort? abort,
  }) async {
    if (abort?.isAborted == true) throw const DshClosedException('approval read retired');
    if (!client.canReachDshGo) {
      final page = await hubSessionHistory(client, sessionId, cursor: cursor, beforeSeq: beforeSeq, limit: 30);
      return HubApprovalPage(
        page.events.where(isApprovalEvidence).toList(),
        page.cursor,
        page.hasMore,
        page.nextBeforeSeq,
        legacy: true,
      );
    }
    final query = {
      'sessionId': sessionId,
      if (cursor != null) 'throughSeq': '$cursor',
      if (beforeSeq != null) 'beforeSeq': '$beforeSeq',
      if (callIds.isNotEmpty) 'callIds': callIds.join(','),
      'limit': '30',
    };
    final response = abort == null
        ? await connection.getBounded('/dsh-go/v1/zy/approval-history',
            query: query,maxBytes: 2 * 1024 * 1024,
            autoUncompress: true,timeout: const Duration(seconds:18))
        : await connection.getBoundedCancellable('/dsh-go/v1/zy/approval-history',
            query: query,abort:abort,maxBytes: 2 * 1024 * 1024,
            autoUncompress: true, timeout: const Duration(seconds:18));
    if (response.statusCode == 404) {
      // A real missing session is not an old host, and a previously supported
      // route must never silently downgrade to another view.
      String? code;
      try {
        code = hubString(hubMap(hubMap(jsonDecode(utf8.decode(response.body)))['error'])['code']);
      } catch (_) {}
      if (_approvalSupported || (code != null && code != 'route-not-found' && code != 'zy/route-not-found')) {
        throw StateError('approval record unavailable');
      }
      final page = await hubSessionHistory(client, sessionId, cursor: cursor, beforeSeq: beforeSeq, limit: 30);
      return HubApprovalPage(
        page.events.where(isApprovalEvidence).toList(),
        page.cursor,
        page.hasMore,
        page.nextBeforeSeq,
        legacy: true,
      );
    }
    if (response.statusCode != 200) throw StateError('approval read unavailable');
    final value = hubMap(jsonDecode(utf8.decode(response.body)));
    final through = value['cursor'], next = value['nextBeforeSeq'], more = value['hasMore'];
    if (value['v'] != 1 ||
        value['ok'] != true ||
        value['sessionId'] != sessionId ||
        through is! int ||
        more is! bool ||
        value['records'] is! List ||
        (cursor != null && through != cursor) ||
        (more && (next is! int || (beforeSeq != null && next >= beforeSeq)))) {
      throw const FormatException('invalid approval page');
    }
    final events =
        hubMaps(value['records']).map((r) => SessionLogEvent.fromJson(r['event'])).where(isApprovalEvidence).toList()
          ..sort((a, b) => a.seq.compareTo(b.seq));
    _approvalSupported = true;
    return HubApprovalPage(events, through, more, next is int ? next : null);
  }

  Future<List<SessionLogEvent>> approvalEvents(String sessionId) async {
    // Exact pending-request lookup and readback callers keep this method.
    // Only the latest bounded native page is returned, not a fake complete history.
    return (await approvalPage(sessionId)).events;
  }

  /// Canonical owner Chat has one intent history. A snapshot from another
  /// pointer/revision (or a legacy host) cannot imply current authorization.
  Future<MuseOwnerIntentSnapshot?> ownerIntents({DshHttpAbort? abort}) async {
    if (!client.canReachDshGo) return null;
    if (abort?.isAborted == true) throw const DshClosedException('owner read retired');
    final pointer = await MuseMainChatApi(client).read();
    if (abort?.isAborted == true) throw const DshClosedException('owner read retired');
    final session = pointer?.sessionId;
    if (pointer == null || pointer.status != MuseMainChatStatus.bound || session == null) return null;
    final snapshot = await fetchMuseOwnerIntents(client, session, abort:abort);
    if (snapshot?.scopeId != pointer.scopeId || snapshot?.mainRevision != pointer.revision) {
      throw const FormatException('owner intent scope or revision changed');
    }
    return snapshot;
  }

  Future<List<SessionSummary>> sessions() => client.listSessions();
  Future<List<MuseTask>> tasks() => listOwnerMuseTasks(client);
  Future<MuseTaskSnapshot> taskSnapshot()=>listOwnerMuseTaskSnapshot(client);

  Future<List<HubMap>> growthRuns() async {
    final data = await read('/dsh-go/v1/zy/schedule/runs', query: {'limit': '20'});
    if (data['items'] is! List) throw const FormatException('invalid growth runs');
    return hubMaps(data['items']);
  }
}

class PetHubActionError implements Exception {
  const PetHubActionError(this.code);
  final String code;
}

class HubRead<T> {
  const HubRead(this.value, {this.failed = false});
  final T? value;
  final bool failed;
  static Future<HubRead<T>> capture<T>(Future<T> Function() load) async {
    try {
      return HubRead(await load());
    } catch (_) {
      return const HubRead(null, failed: true);
    }
  }
}

enum HubActivitySource { assigned, attached, owner, chat, autonomous, nativeWorkflow, unknown }

class HubActivityRow {
  const HubActivityRow({required this.source, required this.when, this.task, this.session});
  final HubActivitySource source;
  final DateTime when;
  final MuseTask? task;
  final SessionSummary? session;
  String get title => task?.goal ?? session?.title ?? '';
  String? get workSessionId => task?.workSessionId ?? session?.sessionId;
}

bool hubChatSession(SessionSummary s) =>
    const {'dsh-go-companion', 'dsh-go-companion-full'}.contains(s.projections.agentPreset);

bool hubNativeWorkflowChild(MuseTask task, SessionSummary? session) =>
    task.isNativeWorkflow && session != null &&
    session.sessionId == task.workSessionId &&
    session.parentSessionId == task.chatSessionId &&
    session.isSubagent;

/// One row per authoritative handoff. A reused Work session can legitimately
/// have multiple tasks; its original user-created session remains a separate
/// row, whereas a session created by a handoff is represented by its task.
List<HubActivityRow> buildHubActivity(
  List<MuseTask> tasks,
  List<SessionSummary> sessions,
  Map<String, WorkSessionOrigin> origins,
) {
  final byId = {for (final s in sessions) s.sessionId: s};
  final created = <String>{};
  final rows = <HubActivityRow>[];
  for (final task in tasks) {
    final ws = task.workSessionId;
    if (ws != null && task.workCreated == true) created.add(ws);
    rows.add(
      HubActivityRow(
        source: task.isNativeWorkflow
            ? HubActivitySource.nativeWorkflow
            : task.workCreated == true
            ? HubActivitySource.assigned
            : task.workCreated == false
            ? HubActivitySource.attached
            : HubActivitySource.unknown,
        when: hubDate(task.createdAtMs) ?? byId[ws]?.updatedAt ?? DateTime.fromMillisecondsSinceEpoch(0),
        task: task,
        session: byId[ws],
      ),
    );
  }
  for (final s in sessions) {
    // Chat is displayed as a conversation, not falsely labelled a task.
    if (s.blank || created.contains(s.sessionId) || s.isSubagent || s.parentSessionId != null) continue;
    final origin = resolveWorkSessionOrigin(s, origins);
    final source = hubChatSession(s)
        ? HubActivitySource.chat
        : switch (origin.source) {
            WorkSessionSource.owner => HubActivitySource.owner,
            WorkSessionSource.zhiyao => HubActivitySource.assigned,
            WorkSessionSource.autonomous => HubActivitySource.autonomous,
            WorkSessionSource.unknown => HubActivitySource.unknown,
          };
    rows.add(HubActivityRow(source: source, when: s.updatedAt, session: s));
  }
  return rows..sort((a, b) => b.when.compareTo(a.when));
}

/// The intent index is an admission/decision history, never a second task
/// store. A real task wins only on the same Chat + exact native identifiers.
/// A short status question or plain Chat message creates no record here.
List<MuseOwnerIntent> hubIntentRows(
  MuseOwnerIntentSnapshot? snapshot,
  List<MuseTask> tasks, {
  required bool approvals,
  required DateTime now,
}) {
  if (snapshot == null || snapshot.coverage == 'unknown') return const [];
  final rows = MuseOwnerIntentIndex().update(
    (snapshot.scopeId, snapshot.sessionId, snapshot.mainRevision), const [], snapshot);
  return rows.where((intent) {
    final pending = intent.pendingAt(now);
    if (approvals) return pending;
    if (pending) return false;
    // Never suppress an unknown/rejected attempt just because a different
    // native task has a similar goal or an orphan session exists.
    return !tasks.any((task) =>
      task.chatSessionId == snapshot.sessionId &&
      ((intent.requestId != null && task.requestId == intent.requestId) ||
       (intent.action?.startsWith('work.') == true && intent.resultId != null && task.taskId == intent.resultId)));
  }).toList(growable: false);
}

bool isApprovalEvidence(SessionLogEvent event) =>
    event is ApprovalAskedEvent || event is ApprovalDecidedEvent || event is ToolCallEvent;

class HubApprovalPage extends HubHistoryPage {
  const HubApprovalPage(super.events, super.cursor, super.hasMore, super.nextBeforeSeq, {this.legacy = false});
  final bool legacy;
}

class HubApprovalRecord {
  const HubApprovalRecord(this.session, this.decision, this.asked, [this.call]);
  final String session;
  final ApprovalDecidedEvent decision;
  final ApprovalAskedEvent? asked;
  final ToolCallEvent? call;
}

List<HubApprovalRecord> hubApprovalHistory(String id, List<SessionLogEvent> events) {
  final asked = <String, ApprovalAskedEvent>{};
  final calls = <String, ToolCallEvent>{};
  final matched = <String, ToolCallEvent>{};
  final records = <HubApprovalRecord>[];
  for (final event in [...events]..sort((a, b) => a.seq.compareTo(b.seq))) {
    if (event is ToolCallEvent) calls[event.callId] = event;
    if (event is ApprovalAskedEvent) {
      asked[event.approvalId] = event;
      final call = calls[event.callId];
      if (call != null && call.name == event.toolName && call.seq < event.seq) matched[event.approvalId] = call;
    }
    if (event is ApprovalDecidedEvent) {
      records.add(HubApprovalRecord(id, event, asked[event.approvalId], matched[event.approvalId]));
    }
  }
  return records;
}

/// The matching call/approval must be in the native session and still pending.
/// We do not infer identity from the title or merely an approval count.
({ApprovalAskedEvent? asked, ToolCallEvent? call}) hubApprovalContext(
  ApprovalRequest request,
  List<SessionLogEvent> events,
) {
  if (request.callId == null) return (asked: null, call: null);
  ApprovalAskedEvent? asked;
  ToolCallEvent? call;
  for (final event in [...events]..sort((a, b) => a.seq.compareTo(b.seq))) {
    if (event is ToolCallEvent && event.callId == request.callId && event.name == request.toolName) {
      call = event;
      asked = null;
    }
    if (event is ApprovalAskedEvent &&
        event.callId == request.callId &&
        event.toolName == request.toolName &&
        (call == null || event.seq > call.seq)) {
      asked = event;
    }
    if (event is ApprovalDecidedEvent && asked?.approvalId == event.approvalId) asked = null;
  }
  return (asked: asked, call: call);
}

/// Read-only native history. The tail response's cursor and beforeSeq anchor
/// every additional page, so this view cannot activate, prompt or rebind Chat.
class HubHistoryPage {
  const HubHistoryPage(this.events, this.cursor, this.hasMore, this.nextBeforeSeq);
  final List<SessionLogEvent> events;
  final int cursor;
  final bool hasMore;
  final int? nextBeforeSeq;
}

Future<HubHistoryPage> hubSessionHistory(
  DshClient client,
  String sessionId, {
  int? cursor,
  int? beforeSeq,
  int limit = 20,
}) async {
  if (cursor != null && beforeSeq != null) {
    final p = await client.history(sessionId, throughSeq: cursor, beforeSeq: beforeSeq, maxMessages: limit);
    final events = [...p.events]..sort((a, b) => a.seq.compareTo(b.seq));
    if (p.hasMore && (events.isEmpty || events.first.seq >= beforeSeq)) {
      throw const FormatException('history pagination did not advance');
    }
    return HubHistoryPage(events, cursor, p.hasMore, p.hasMore ? events.first.seq : null);
  }
  final data = hubMap(
    await client.rpc.call('session/events', {
      'request': {
        'address': {'kind': 'session', 'sessionId': sessionId},
        'maxMessages': limit,
      },
    }, const Duration(seconds: 15)),
  );
  if (data['records'] is! List) throw const FormatException('invalid native history');
  final events = hubMaps(data['records']).map((r) => SessionLogEvent.fromJson(r['event'])).toList()
    ..sort((a, b) => a.seq.compareTo(b.seq));
  final through = data['cursor'] is int ? data['cursor'] as int : events.lastOrNull?.seq ?? 0;
  final more = data['hasMore'] is bool ? data['hasMore'] as bool : (events.firstOrNull?.seq ?? 0) > 0;
  return HubHistoryPage(events, through, more && events.isNotEmpty, more ? events.firstOrNull?.seq : null);
}

/// Only human-visible content enters the preview. Mask known credential
/// patterns; hide binary payloads, authorization headers and structured secret
/// fields entirely rather than printing an unsafe raw request or tool result.
String hubSafeText(String value, {int limit = 12000}) {
  // Preview is bounded before regular-expression scanning. Large tool output
  // belongs to its original session, not this compact private overlay.
  final sourceLimit = limit * 2;
  final cut = value.length > sourceLimit;
  final source = cut ? value.substring(0, sourceLimit) : value;
  var text = source.replaceAll(
    RegExp(r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)'),
    '[credential hidden]',
  );
  text = text.replaceAllMapped(RegExp(r'\b(Bearer\s+)[^\s"\x27,;]+', caseSensitive: false), (m) => '${m[1]}[hidden]');
  text = text.replaceAll(
    RegExp(
      r'\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b',
    ),
    '[credential hidden]',
  );
  text = text.replaceAllMapped(
    RegExp(
      r'''(["']?(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|access[-_]?key|client[-_]?secret)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;]+)''',
      caseSensitive: false,
    ),
    (m) => '${m[1]}[hidden]',
  );
  text = text.replaceAllMapped(
    RegExp(
      r'''(--?(?:password|passwd|token|secret|api[-_]?key|authorization|cookie)\s+)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)''',
      caseSensitive: false,
    ),
    (m) => '${m[1]}[hidden]',
  );
  text = text.replaceAllMapped(RegExp(r'(https?://)[^\s/@]+:[^\s/@]+@'), (m) => '${m[1]}[hidden]@');
  if (text.length > limit || cut) {
    return '${text.length > limit ? text.substring(0, limit) : text}\n… [preview truncated]';
  }
  return text;
}

String hubSafeArguments(String raw) {
  if (raw.length > 256 * 1024) return '[large arguments hidden; open original session]';
  Object? mask(Object? value, [String key = '', int depth = 0]) {
    if (depth > 12) return '[nested data hidden]';
    if (RegExp(
      r'^(?:.*(?:secret|password|passwd|token|credential|api.?key|access.?key|private.?key|auth(?:orization)?|cookie).*|headers?|env|environment|base64|binary|data|content|body|input|value|text|new_string|old_string)$',
      caseSensitive: false,
    ).hasMatch(key)) {
      return '[hidden]';
    }
    if (value is Map) {
      return {
        for (final entry in value.entries)
          hubSafeText('${entry.key}', limit: 300): mask(entry.value, '${entry.key}', depth + 1),
      };
    }
    if (value is List) return value.take(50).map((v) => mask(v, key, depth + 1)).toList();
    if (value is String) return hubSafeText(value, limit: 4000);
    return value;
  }

  try {
    // Values and sensitive keys were already redacted before encoding.
    // Re-scanning the encoded JSON can eat quotes around URL query values.
    final safe = const JsonEncoder.withIndent('  ').convert(mask(jsonDecode(raw)));
    return safe.length > 8000 ? '${safe.substring(0, 8000)}\n… [preview truncated]' : safe;
  } catch (_) {
    // Unknown argument encodings can contain arbitrary credentials; avoid
    // blindly rendering them and point the owner to the original tool.
    return raw.trim().isEmpty ? '' : '[unstructured arguments hidden]';
  }
}
