// Owner-visible full-history matches. No local transcript index, no model
// calls, and no query in a URL. Keep immutable native identities for location.
import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';

import 'hosts_state.dart';

enum OwnerSearchScope { all, chat, work }

class OwnerMessageHit {
  const OwnerMessageHit({
    required this.scope,
    required this.sessionId,
    required this.messageId,
    required this.seq,
    required this.role,
    required this.snippet,
    required this.source,
    this.time,
    this.title,
    this.archived = false,
  });
  final OwnerSearchScope scope;
  final String sessionId, messageId, role, snippet, source;
  final int seq;
  final DateTime? time;
  final String? title;
  final bool archived;
  String get identity => '$sessionId\u0000$messageId\u0000$seq';

  factory OwnerMessageHit.decode(Object? raw) {
    if (raw is! Map ||
        !const ['chat', 'work'].contains(raw['scope']) ||
        raw['sessionId'] is! String ||
        (raw['sessionId'] as String).isEmpty ||
        raw['messageId'] is! String ||
        (raw['messageId'] as String).isEmpty ||
        raw['seq'] is! int ||
        (raw['seq'] as int) < 0 ||
        !const ['owner', 'assistant'].contains(raw['role']) ||
        raw['snippet'] is! String ||
        (raw['snippet'] as String).isEmpty ||
        !const ['owner', 'unknown'].contains(raw['source'])) {
      throw const FormatException('invalid owner history hit');
    }
    final t = raw['time'];
    final time = t is int
        ? DateTime.fromMillisecondsSinceEpoch(t, isUtc: true)
        : t is String
        ? DateTime.tryParse(t)
        : null;
    return OwnerMessageHit(
      scope: OwnerSearchScope.values.byName(raw['scope'] as String),
      sessionId: raw['sessionId'] as String,
      messageId: raw['messageId'] as String,
      seq: raw['seq'] as int,
      role: raw['role'] as String,
      snippet: raw['snippet'] as String,
      source: raw['source'] as String,
      time: time,
      title: raw['title'] is String ? raw['title'] as String : null,
      archived: raw['archived'] == true,
    );
  }
}

class OwnerMessagePage {
  const OwnerMessagePage({
    required this.hits,
    required this.scopeId,
    required this.mainSessionId,
    required this.mainRevision,
    required this.hasMore,
    required this.partial,
    required this.cursor,
  });
  final List<OwnerMessageHit> hits;
  final String scopeId;
  final String? mainSessionId, cursor;
  final int mainRevision;
  final bool hasMore, partial;

  factory OwnerMessagePage.decode(Object? raw, OwnerSearchScope requestedScope) {
    if (raw is! Map ||
        raw['v'] != 1 ||
        raw['ok'] != true ||
        raw['hits'] is! List ||
        (raw['hits'] as List).length > 30 ||
        raw['scopeId'] is! String ||
        (raw['scopeId'] as String).isEmpty ||
        raw['mainRevision'] is! int ||
        (raw['mainRevision'] as int) < 0 ||
        raw['mainSessionId'] != null && (raw['mainSessionId'] is! String || (raw['mainSessionId'] as String).isEmpty) ||
        raw['hasMore'] is! bool ||
        raw['partial'] is! bool ||
        raw['hasMore'] == true && (raw['cursor'] is! String || (raw['cursor'] as String).isEmpty) ||
        raw['hasMore'] == false && raw['cursor'] != null) {
      throw const FormatException('invalid owner history page');
    }
    final main = raw['mainSessionId'] as String?;
    final hits = <OwnerMessageHit>[];
    final ids = <String>{};
    for (final item in raw['hits'] as List) {
      final hit = OwnerMessageHit.decode(item);
      if ((requestedScope != OwnerSearchScope.all && hit.scope != requestedScope) ||
          (hit.scope == OwnerSearchScope.chat) != (hit.sessionId == main) ||
          !ids.add(hit.identity)) {
        throw const FormatException('owner history identity mismatch');
      }
      hits.add(hit);
    }
    return OwnerMessagePage(
      hits: List.unmodifiable(hits),
      scopeId: raw['scopeId'] as String,
      mainSessionId: main,
      mainRevision: raw['mainRevision'] as int,
      hasMore: raw['hasMore'] as bool,
      partial: raw['partial'] as bool,
      cursor: raw['cursor'] as String?,
    );
  }

  OwnerMessagePage append(OwnerMessagePage other) {
    if (scopeId != other.scopeId ||
        mainSessionId != other.mainSessionId ||
        mainRevision != other.mainRevision ||
        cursor == other.cursor && other.hasMore) {
      throw const FormatException('owner history cursor changed');
    }
    final seen = hits.map((h) => h.identity).toSet();
    return OwnerMessagePage(
      hits: List.unmodifiable([
        ...hits,
        for (final h in other.hits)
          if (seen.add(h.identity)) h,
      ]),
      scopeId: scopeId,
      mainSessionId: mainSessionId,
      mainRevision: mainRevision,
      hasMore: other.hasMore,
      partial: other.partial,
      cursor: other.cursor,
    );
  }
}

class OwnerMessageSearchApi {
  const OwnerMessageSearchApi(this.client);
  final DshClient client;
  bool get available {
    if (!client.canReachDshGo) return false;
    final c = client.connection;
    return c.hasCookie && (const ['127.0.0.1', '::1'].contains(c.baseUri.host) || c.baseUri.scheme == 'https');
  }

  Future<OwnerMessagePage?> search(
    String query,
    OwnerSearchScope scope, {
    String? cursor,
    List<String> ownerSessionIds = const [],
  }) async {
    if (!available) return null;
    final r = await client.connection.searchOwnerMessages({
      'query': query,
      'scope': scope.name,
      'limit': 20,
      'cursor': ?cursor,
      if (ownerSessionIds.isNotEmpty) 'ownerSessionIds': ownerSessionIds,
    });
    final raw = jsonDecode(utf8.decode(r.body));
    final code = raw is Map && raw['error'] is Map ? raw['error']['code'] : null;
    // Only an explicitly absent route can use legacy Work search. Auth,
    // unavailable native storage, invalid pages and transient errors cannot.
    if (r.statusCode == 404 && const ['zy/route-not-found', 'route-not-found'].contains(code)) return null;
    if (r.statusCode == 409) throw const OwnerSearchChanged();
    if (r.statusCode != 200) throw const DshProtocolException('owner history search failed');
    return OwnerMessagePage.decode(raw, scope);
  }
}

class OwnerSearchChanged implements Exception {
  const OwnerSearchChanged();
}

/// Bind every clickable match to the exact Host/client/generation which
/// returned it. Reconnecting or switching hosts retires visible old hits.
class OwnerSearchAnchor {
  const OwnerSearchAnchor(this.host, this.client, this.generation, this.ownerSessionIds);
  final HostRef host;
  final DshClient client;
  final MuxGeneration? generation;
  final List<String> ownerSessionIds;
  bool matches(HostRef h, DshClient? c) =>
      host == h &&
      generation != null &&
      identical(client, c) &&
      client.mux.state == DshConnectionState.connected &&
      identical(client.mux.generation, generation);
}
