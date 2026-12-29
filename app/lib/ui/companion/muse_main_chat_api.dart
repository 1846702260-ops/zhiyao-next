// The owner-authorized Host pointer is the sole canonical Chat identity.
import 'dart:convert';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

const museMainChatRoute = '/dsh-go/v1/zy/main-chat';
enum MuseMainChatStatus { bound, unbound, missing }
class MuseMainChatCandidate {
  const MuseMainChatCandidate(this.sessionId, this.title, this.updatedAt, this.blank);
  final String sessionId;
  final String? title;
  final String? updatedAt;
  final bool blank;
}
class MuseMainChat {
  const MuseMainChat(this.scopeId, this.revision, this.status, this.sessionId, this.candidates);
  final String scopeId;
  final Object revision;
  final MuseMainChatStatus status;
  final String? sessionId;
  final List<MuseMainChatCandidate> candidates;
  factory MuseMainChat.decode(Object? raw) {
    if (raw is! Map || raw['scopeId'] is! String || (raw['scopeId'] as String).isEmpty ||
        !(raw['revision'] is int || raw['revision'] is String) || raw['candidates'] is! List) {
      throw const FormatException('invalid main Chat pointer');
    }
    final status = MuseMainChatStatus.values.byName(raw['status'] as String);
    final id = raw['sessionId'];
    if (id != null && (id is! String || id.isEmpty) || status == MuseMainChatStatus.bound && id == null) {
      throw const FormatException('invalid main Chat session');
    }
    final seen = <String>{};
    final candidates = <MuseMainChatCandidate>[];
    for (final row in raw['candidates'] as List) {
      if (row is! Map || row['sessionId'] is! String || (row['sessionId'] as String).isEmpty ||
          row['blank'] is! bool || !seen.add(row['sessionId'] as String)) {
        throw const FormatException('invalid main Chat candidate');
      }
      candidates.add(MuseMainChatCandidate(row['sessionId'] as String,
          row['title'] is String ? row['title'] as String : null,
          row['updatedAt'] is String ? row['updatedAt'] as String : null, row['blank'] as bool));
    }
    return MuseMainChat(raw['scopeId'] as String, raw['revision'] as Object, status, id as String?, List.unmodifiable(candidates));
  }
}
class MuseMainChatConflict implements Exception {
  const MuseMainChatConflict();
}
class MuseMainChatApi {
  const MuseMainChatApi(this.client);
  final DshClient client;
  DshConnection get _connection {
    final c = client.connection;
    if (!client.canReachDshGo || !c.hasCookie ||
        (!const ['127.0.0.1','::1'].contains(c.baseUri.host) && c.baseUri.scheme != 'https')) {
      throw StateError('owner Chat connection unavailable');
    }
    return c;
  }
  MuseMainChat _decode(DshHttpResponse response) {
    if (response.statusCode == 409) throw const MuseMainChatConflict();
    if (response.statusCode != 200) throw StateError('main Chat HTTP ${response.statusCode}');
    final raw = jsonDecode(utf8.decode(response.body));
    if (raw is! Map || raw['v'] != 1 || raw['ok'] != true) throw const FormatException('invalid main Chat response');
    return MuseMainChat.decode(raw['mainChat']);
  }
  // 404 is an absent legacy route, not a missing session (represented by a
  // successful status=missing). Auth, timeout and malformed data never fall back.
  Future<MuseMainChat?> read() async {
    if (!client.canReachDshGo) return null;
    final response = await _connection.getBounded(museMainChatRoute, maxBytes: 512 * 1024,
        autoUncompress: true, timeout: const Duration(seconds: 18));
    if (response.statusCode == 404) return null;
    return _decode(response);
  }
  Future<MuseMainChat> bind(MuseMainChat pointer,String sessionId) async {
    final result = _decode(await _connection.postOwnerMainChatAction({
      'action':'bind','sessionId':sessionId,'expectedRevision':pointer.revision,'confirm':true,
    }));
    if (result.scopeId != pointer.scopeId || result.status != MuseMainChatStatus.bound || result.sessionId != sessionId) {
      throw const FormatException('unverified main Chat binding');
    }
    return result;
  }
  Future<MuseMainChat> create(MuseMainChat pointer,String requestId) async {
    if (pointer.status != MuseMainChatStatus.unbound || pointer.candidates.isNotEmpty) throw StateError('existing Chat candidates');
    final result = _decode(await _connection.postOwnerMainChatAction({
      'action':'create','expectedRevision':pointer.revision,'requestId':requestId,'confirm':true,
    }));
    if (result.scopeId != pointer.scopeId || result.status != MuseMainChatStatus.bound || result.sessionId == null) {
      throw const FormatException('unverified main Chat creation');
    }
    return result;
  }
}

/// Explicit navigation intent, including tapping Main Chat while already on
/// the companion tab. The mounted surface resolves the owner Host pointer.
class MuseMainChatReturn extends Notifier<int> {
  @override
  int build() => 0;
  void open() => state++;
}
final museMainChatReturnProvider = NotifierProvider<MuseMainChatReturn,int>(MuseMainChatReturn.new);
