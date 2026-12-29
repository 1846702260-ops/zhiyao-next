// Only native intent IDs and a digest survive cold start. Message text and
// attachment bytes never enter this journal.
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../state/attachments.dart';

String newMuseSendId() {
  final random = Random.secure();
  return 'muse-send-${base64UrlEncode(List.generate(18, (_) => random.nextInt(256))).replaceAll('=', '')}';
}

String museSendDigest(String text, List<DraftAttachment> attachments) => sha256
    .convert(
      utf8.encode(
        jsonEncode([
          text,
          for (final attachment in attachments)
            [attachment.name, attachment.mediaType, sha256.convert(attachment.bytes).toString()],
        ]),
      ),
    )
    .toString();

class MuseUnconfirmedSend {
  const MuseUnconfirmedSend({required this.id, required this.digest, required this.hasAttachments, this.feedKey, this.steerStartSeq});
  final String id, digest;
  final bool hasAttachments;
  final String? feedKey;
  final int? steerStartSeq;

  Map<String, Object?> toJson() => {
    'v': 1,
    'id': id,
    'digest': digest,
    'hasAttachments': hasAttachments,
    'feedKey': feedKey,
    if (steerStartSeq != null) 'steerStartSeq': steerStartSeq,
  };

  static MuseUnconfirmedSend? parse(Object? value) {
    if (value is! Map ||
        value['v'] != 1 ||
        value['id'] is! String ||
        !(value['id'] as String).startsWith('muse-send-') ||
        value['digest'] is! String ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(value['digest'] as String) ||
        value['hasAttachments'] is! bool ||
        (value['steerStartSeq'] != null && (value['steerStartSeq'] is! int || (value['steerStartSeq'] as int) < 0))) {
      return null;
    }
    return MuseUnconfirmedSend(
      id: value['id'] as String,
      digest: value['digest'] as String,
      hasAttachments: value['hasAttachments'] as bool,
      feedKey: value['feedKey'] is String ? value['feedKey'] as String : null,
      steerStartSeq: value['steerStartSeq'] as int?,
    );
  }
}

class MuseSendJournal {
  MuseSendJournal(String hostKey, String ownerScope, String sessionId)
    : _prefix = 'muse.send.intent.v1.${base64UrlEncode(utf8.encode(jsonEncode(ownerScope.isNotEmpty ? ['owner', ownerScope, sessionId] : ['legacy-host', hostKey, sessionId])))}.';
  final String _prefix;
  String _key(String id) => '$_prefix$id';

  Future<void> record(MuseUnconfirmedSend entry) async {
    final prefs = await SharedPreferences.getInstance();
    if (!await prefs.setString(_key(entry.id), jsonEncode(entry.toJson()))) throw StateError('send intent not durable');
  }

  Future<void> settle(String id) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_key(id));
  }

  Future<List<MuseUnconfirmedSend>> read() async {
    final prefs = await SharedPreferences.getInstance();
    final result = <MuseUnconfirmedSend>[];
    for (final key in prefs.getKeys().where((k) => k.startsWith(_prefix))) {
      try {
        final entry = MuseUnconfirmedSend.parse(jsonDecode(prefs.getString(key)!));
        if (entry != null && _key(entry.id) == key) result.add(entry);
      } catch (_) {
        /* Corrupt metadata is never treated as permission to send. */
      }
    }
    return result;
  }
}
