// Owner-scoped, read-through views of the existing Host. No durable client
// shadow task/schedule/memory stores, and no new execution service.
import 'dart:convert';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';

import '../../state/work_session_source_state.dart';
import '../companion/muse_tasks.dart';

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

  Future<List<SessionLogEvent>> approvalEvents(String sessionId) async {
    final value = hubMap(
      await client.rpc.call('session/events', {
        'request': {
          'address': {'kind': 'session', 'sessionId': sessionId},
          'maxMessages': 80,
        },
      }, const Duration(seconds: 12)),
    );
    if (value['records'] is! List) throw const FormatException('invalid approval log');
    final events = <SessionLogEvent>[];
    for (final record in hubMaps(value['records'])) {
      final event = SessionLogEvent.fromJson(record['event']);
      if (event is ApprovalAskedEvent || event is ApprovalDecidedEvent || event is ToolCallEvent) events.add(event);
    }
    return events;
  }

  Future<List<SessionSummary>> sessions() => client.listSessions();
  Future<List<MuseTask>> tasks() => listOwnerMuseTasks(client);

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

enum HubActivitySource { assigned, attached, owner, chat, autonomous, unknown }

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
        source: task.workCreated == true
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

class HubApprovalRecord {
  const HubApprovalRecord(this.session, this.decision, this.asked);
  final String session;
  final ApprovalDecidedEvent decision;
  final ApprovalAskedEvent? asked;
}

List<HubApprovalRecord> hubApprovalHistory(String id, List<SessionLogEvent> events) {
  final asked = <String, ApprovalAskedEvent>{};
  final records = <HubApprovalRecord>[];
  for (final event in [...events]..sort((a, b) => a.seq.compareTo(b.seq))) {
    if (event is ApprovalAskedEvent) asked[event.approvalId] = event;
    if (event is ApprovalDecidedEvent) records.add(HubApprovalRecord(id, event, asked[event.approvalId]));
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
