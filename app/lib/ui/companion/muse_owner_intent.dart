import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';


const museOwnerIntentEvent = 'plugin:dsh-go-bridge/owner-intent';

enum MuseIntentPhase { proposed, submitting, accepted, completed, rejected, unknown, revoked, failed }

class MuseOwnerIntent {
  const MuseOwnerIntent(this.id, this.phase, this.label, this.seq, this.expiresAt, {
    this.requestId, this.resultId, this.action, this.code,
  });
  final String id, label;
  final String? requestId, resultId, action, code;
  final MuseIntentPhase phase;
  final int seq;
  final DateTime? expiresAt;
  bool get unresolved => const {
    MuseIntentPhase.proposed,
    MuseIntentPhase.submitting,
    MuseIntentPhase.accepted,
    MuseIntentPhase.unknown,
  }.contains(phase);

  bool pendingAt(DateTime now) =>
      phase == MuseIntentPhase.proposed && expiresAt != null && expiresAt!.isAfter(now);

  static MuseOwnerIntent? decode(Map raw, int seq) {
    if (raw['v'] != 1 || seq < 0) return null;
    final id = raw['intentId'], phase = raw['phase'], label = raw['label'], expiry = raw['expiresAtMs'];
    if (id is! String ||
        !RegExp(r'^[A-Za-z0-9_.:/-]{1,180}$').hasMatch(id) ||
        phase is! String ||
        label is! String ||
        label.trim().isEmpty ||
        label.length > 240) {
      return null;
    }
    final kind = MuseIntentPhase.values.where((p) => p.name == phase).firstOrNull;
    if (kind == null) return null;
    final expires = expiry is int && expiry > 0 && expiry < 8640000000000000
        ? DateTime.fromMillisecondsSinceEpoch(expiry)
        : null;
    String? field(String key) {
      final value = raw[key];
      return value is String && RegExp(r'^[A-Za-z0-9_.:@/-]{1,180}$').hasMatch(value) ? value : null;
    }
    return MuseOwnerIntent(id, kind, label.trim(), seq, expires,
      requestId: field('requestId'), resultId: field('resultId'), action: field('action'), code: field('code'));

  }
}

class MuseOwnerIntentSnapshot {
  const MuseOwnerIntentSnapshot(
    this.sessionId,
    this.coverage,
    this.items,
    this.throughSeq, {
    this.scopeId,
    this.mainRevision,
    this.pendingCount,
    this.pendingCountComplete = false,
  });
  final String sessionId, coverage;
  final List<MuseOwnerIntent> items;
  final int? throughSeq, mainRevision;
  final String? scopeId;
  final int? pendingCount;
  final bool pendingCountComplete;

  static MuseOwnerIntentSnapshot? decode(Object? value, String session) {
    if (value is! Map ||
        value['ok'] != true ||
        value['v'] != 1 ||
        value['sessionId'] != session ||
        !const ['bounded', 'complete', 'unknown'].contains(value['coverage']) ||
        value['items'] is! List) {
      return null;
    }
    final rows = value['items'] as List;
    if (rows.length > 256) return null;
    final items = <MuseOwnerIntent>[];
    for (final row in rows) {
      if (row is! Map || row['seq'] is! int) return null;
      final data = row['data'] is Map ? row['data'] as Map : row;
      final intent = MuseOwnerIntent.decode(data, row['seq'] as int);
      if (intent == null) return null;
      items.add(intent);
    }
    final through = value['throughSeq'];
    return MuseOwnerIntentSnapshot(
      session,
      value['coverage'] as String,
      items,
      through is int && through >= 0 ? through : null,
      scopeId: value['scopeId'] is String ? value['scopeId'] as String : null,
      mainRevision: value['mainRevision'] is int ? value['mainRevision'] as int : null,
      pendingCount: value['pendingCount'] is int && (value['pendingCount'] as int) >= 0 ? value['pendingCount'] as int : null,
      pendingCountComplete: value['pendingCountComplete'] == true && value['coverage'] == 'complete',

    );
  }
}

Future<MuseOwnerIntentSnapshot?> fetchMuseOwnerIntents(DshClient client, String session, {DshHttpAbort? abort}) async {
  final connection = client.connection;
  if (!client.canReachDshGo ||
      !connection.hasCookie ||
      (!const ['127.0.0.1', '::1'].contains(connection.baseUri.host) && connection.baseUri.scheme != 'https')) {
    return null;
  }
  try {
    final response = abort == null
        ? await connection.getBounded('/dsh-go/v1/zy/owner-intents',
            maxBytes:512*1024, autoUncompress:true, timeout:const Duration(seconds:8))
        : await connection.getBoundedCancellable('/dsh-go/v1/zy/owner-intents',
            abort:abort,maxBytes:512*1024,autoUncompress:true,timeout:const Duration(seconds:8));
    if (response.statusCode != 200) return null;
    return MuseOwnerIntentSnapshot.decode(jsonDecode(utf8.decode(response.body)), session);
  } on Object {
    return null;
  }
}

/// The native events are the sole fact source. A complete snapshot can
/// retire older omitted proposals; bounded/unknown reads never assert none.
class MuseOwnerIntentIndex {
  final _rows = <String, MuseOwnerIntent>{};
  Object? _scope;
  SessionLogView? _view;
  int? _epoch, _cursor;
  List<MuseOwnerIntent> update(Object scope, Iterable<SessionLogEvent> events, MuseOwnerIntentSnapshot? snapshot) {
    final view = events is SessionLogView ? events : null;
    if (_scope != scope || view == null || !identical(view, _view) || _epoch != view.epoch) {
      _scope = scope;
      _view = view;
      _epoch = view?.epoch;
      _cursor = null;
      _rows.clear();
    }
    void put(Map<String, MuseOwnerIntent> rows, MuseOwnerIntent item) {
      if ((rows[item.id]?.seq ?? -1) < item.seq) rows[item.id] = item;
    }

    final pending = view != null && _cursor != null ? view.eventsAfter(_cursor!) : events;
    for (final e in pending) {
      _cursor = e.seq;
      if (e.type != museOwnerIntentEvent) continue;
      if (MuseOwnerIntent.decode(e.data, e.seq) case final item?) put(_rows, item);
    }
    final merged = <String, MuseOwnerIntent>{};
    for (final item in snapshot?.items ?? const <MuseOwnerIntent>[]) {
      put(merged, item);
    }
    final through = snapshot?.coverage == 'complete' ? snapshot?.throughSeq : null;
    for (final item in _rows.values) {
      if (through == null || item.seq > through) put(merged, item);
    }
    final rows = merged.values.toList()..sort((a, b) => b.seq.compareTo(a.seq));
    return List.unmodifiable(rows);
  }
}
