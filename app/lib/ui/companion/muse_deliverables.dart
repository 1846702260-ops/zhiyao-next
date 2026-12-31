// Only the native present declaration and exact turn/task identity can make a
// Chat file entry. Model-authored Markdown paths are never download routes.
import 'package:dsh_client/dsh_client.dart';

import '../../state/artifacts.dart';
import 'muse_tasks.dart';

class MuseDeliveredFile {
  const MuseDeliveredFile(this.path, this.turn, this.endSeq, this.seq, this.index,
    this.bytes, this.sha, this.description);
  final String path;
  final int turn, endSeq, seq, index, bytes;
  final String? sha, description;

  static List<MuseDeliveredFile> parse(Object? raw, int? nativeTurn, int? nativeEndSeq) {
    if (raw is! List || nativeTurn == null || nativeEndSeq == null) return const [];
    final out = <MuseDeliveredFile>[], seen = <(int,int)>{};
    for (final r in raw.take(64)) {
      if (r is! Map || r['source'] != 'native-present' ||
          r['turn'] != nativeTurn || r['endSeq'] != nativeEndSeq ||
          r['seq'] is! int || r['index'] is! int || r['bytes'] is! int ||
          r['callId'] is! String) continue;
      final path = r['path'], seq = r['seq'] as int, index = r['index'] as int, bytes = r['bytes'] as int;
      final sha = r['sha256'];
      final readback = r['readback'];
      if (path is! String || path.isEmpty || path.length > 1024 ||
          path.contains(RegExp(r'[\\\x00-\x1F\x7F:%]')) ||
          path.split('/').any((s) => s.isEmpty || s == '.' || s == '..') ||
          path.toLowerCase().endsWith('.zysurface') ||
          seq < 0 || seq > nativeEndSeq || index < 0 || bytes < 0 ||
          (readback != 'verified' && readback != 'metadata-only') ||
          (readback == 'verified' && (sha is! String || !RegExp(r'^[a-f0-9]{64}$').hasMatch(sha))) ||
          !seen.add((seq,index))) continue;
      final description = r['description'];
      out.add(MuseDeliveredFile(path,nativeTurn,nativeEndSeq,seq,index,bytes,
        readback == 'verified' ? sha as String : null,
        description is String && description.length <= 500 ? description : null));
    }
    return List.unmodifiable(out);
  }

  Artifact get artifact => Artifact(path: path, origin: ArtifactOrigin.delivered,
    turn: turn, seq: seq, bytes: bytes, description: description,
    presentedSha256: sha, presentedBytes: bytes);
  Object get identity => (path,turn,endSeq,seq,index,bytes,sha);
}

/// A preparation is a separately verified Work artifact, not a native
/// present declaration. The projection is fresh owner authority, never cached
/// history. Only the current manifest can authorize a file to be shown/opened.
class MusePreparedFile {
  const MusePreparedFile(this.path, this.bytes, this.sha);
  final String path;
  final int bytes;
  final String sha;
  Object get identity => (path, bytes, sha);

  Artifact artifact(int turn) => Artifact(
    path: path, origin: ArtifactOrigin.written, turn: turn,
    bytes: bytes, presentedBytes: bytes, presentedSha256: sha,
  );
}

class MusePreparationProof {
  const MusePreparationProof(this.reportMessageId, this.reportSeq, this.files);
  final String reportMessageId;
  final int reportSeq;
  final List<MusePreparedFile> files;
  Object get identity => (reportMessageId, reportSeq, files.map((f)=>f.identity).join('|'));

  static MusePreparationProof? parse(Map<String,dynamic> body, String? workSessionId,
      String? workLink, MuseTaskStatus status) {
    final raw = body['preparedDeliverables'];
    final id = body['reportMessageId'], seq = body['reportSeq'];
    if (body['chat'] is! Map || body['chat']['scope'] != 'zy-life' ||
        body['preparationDeliveryState'] != 'verified' ||
        body['reportState'] != 'model-delivered' || status != MuseTaskStatus.completed ||
        workSessionId == null || workSessionId.isEmpty ||
        (body['workSessionId'] != null && body['workSessionId'] != workSessionId) ||
        workLink != 'dsh-work://session/$workSessionId' ||
        id is! String || id.isEmpty || id.length > 200 ||
        seq is! int || seq < 0 || raw is! List || raw.isEmpty || raw.length > 64) return null;
    final files = <MusePreparedFile>[], seen = <String>{};
    for (final r in raw) {
      if (r is! Map || r['source'] != 'preparation-verified') return null;
      final path = r['path'], bytes = r['bytes'], sha = r['sha256'];
      if (path is! String || path.isEmpty || path.length > 1024 ||
          path.contains(RegExp(r'[\\\x00-\x1F\x7F:%]')) ||
          path.split('/').any((s) => s.isEmpty || s == '.' || s == '..') ||
          path.toLowerCase().endsWith('.zysurface') || !seen.add(path) ||
          bytes is! int || bytes < 0 || bytes > 262144 ||
          sha is! String || !RegExp(r'^[a-f0-9]{64}$').hasMatch(sha)) return null;
      files.add(MusePreparedFile(path, bytes, sha));
    }
    return MusePreparationProof(id,seq,List.unmodifiable(files));
  }
}

/// The report message is a verifiable native assistant id, not the last
/// reply or a model-authored link. An unrecovered historical report remains
/// absent until its own original row is available.
Map<String,List<MuseTask>> musePreparedGroups({
  required String chatId, required List<ChatItem> items,
  required Iterable<MuseTask> tasks, required Set<String> visible,
  required Iterable<SessionLogEvent> events,
}) {
  final out = <String,List<MuseTask>>{};
  final seen = <String>{};
  for (final task in tasks) {
    final proof=task.preparation;
    if (task.chatSessionId!=chatId || task.chatScope!='zy-life' ||
        proof==null || !seen.add(task.taskId)) continue;
    // Native transcript UI ids are "a<seq>", not the raw Message.id.
    // Correlate both independently through the real durable assistant event.
    final matches=events.whereType<AssistantMessageEvent>().where((event)=>
        event.seq==proof.reportSeq && event.message.id==proof.reportMessageId &&
        !event.interrupted && event.message.text.trim().isNotEmpty).toList();
    if(matches.length!=1) continue;
    final matched=items.whereType<AssistantChatItem>().where((item)=>
        item.seq==proof.reportSeq && !item.streaming && !item.interrupted).toList();
    if (matched.length!=1) continue;
    final item=matched.single;
    final anchor='a:${item.rowKey ?? item.id}';
    if (visible.contains(anchor)) (out[anchor] ??= []).add(task);
  }
  return out;
}

bool samePreparedFile(MuseTask original, MuseTask latest, MusePreparedFile file) {
  final before=original.preparation, after=latest.preparation;
  return before!=null && after!=null &&
      original.taskId==latest.taskId && original.requestId==latest.requestId &&
      original.chatSessionId==latest.chatSessionId && original.chatScope==latest.chatScope &&
      original.workSessionId==latest.workSessionId && original.workLink==latest.workLink &&
      before.reportMessageId==after.reportMessageId && before.reportSeq==after.reportSeq &&
      after.files.any((f)=>f.identity==file.identity) &&
      before.files.any((f)=>f.identity==file.identity);
}

class MuseDeliveryGroup {
  const MuseDeliveryGroup(this.session, this.task, this.group);
  final String session, task;
  final TurnArtifacts group;
}

Map<String,List<MuseDeliveryGroup>> museDeliveryGroups({
  required String chatId,
  required List<ChatItem> items,
  required List<TurnTrace> turns,
  required List<TurnArtifacts> direct,
  required Iterable<MuseTask> tasks,
  Iterable<SessionLogEvent> events = const [],
  required Set<String> visible,
}) {
  final out = <String,List<MuseDeliveryGroup>>{};
  String assistantId(AssistantChatItem item) => 'a:${item.rowKey ?? item.id}';
  String userId(UserChatItem item) => 'u:${item.messageId ?? item.requestId ?? item.seq}';
  void add(String? anchor, MuseDeliveryGroup group) {
    if (anchor != null && visible.contains(anchor) && group.group.files.isNotEmpty) {
      (out[anchor] ??= []).add(group);
    }
  }
  for (final group in direct) {
    final turn = turns.where((t) => t.turn == group.turn && t.endSeq == group.endSeq).firstOrNull;
    if (turn == null || turn.endSeq == null) continue;
    String? anchor;
    for (final item in items) {
      if (item is AssistantChatItem && item.seq != null && item.seq! >= turn.startSeq &&
          item.seq! <= group.endSeq && visible.contains(assistantId(item))) {
        anchor = assistantId(item);
      } else if (item is UserChatItem && item.sourceKind == 'user' && item.seq >= turn.startSeq &&
          item.seq <= group.endSeq && anchor == null && visible.contains(userId(item))) {
        anchor = userId(item);
      }
    }
    add(anchor, MuseDeliveryGroup(chatId, 'direct', TurnArtifacts(
      turn: group.turn, endSeq: group.endSeq,
      files: group.files.where((f) => f.delivered).toList(),
    )));
  }
  for (final task in tasks) {
    if (task.chatSessionId != chatId || task.workSessionId == null || task.nativeEndSeq == null ||
        task.nativeTurn == null || !task.isTerminal || task.deliverables.isEmpty) continue;
    String? anchor;
    // Exact durable id/seq only. Never assign an older task to the latest
    // assistant row if the native message has not been recovered yet.
    for (final item in items.whereType<AssistantChatItem>()) {
      if (task.deliveredMessageId != null && item.id == task.deliveredMessageId ||
          (task.deliverableReplySeq ?? task.surfaceReplySeq) != null && item.seq == (task.deliverableReplySeq ?? task.surfaceReplySeq)) {
        if (visible.contains(assistantId(item))) anchor = assistantId(item);
      }
    }
    if (anchor == null && visible.contains('receipt:${task.taskId}')) anchor = 'receipt:${task.taskId}';
    if (anchor == null && task.originChatMessageId != null) {
      final owner = task.originChatMessageId!;
      anchor = owner.startsWith('u:') ? owner : 'u:$owner';
    }
    add(anchor, MuseDeliveryGroup(task.workSessionId!, task.taskId, TurnArtifacts(
      turn: task.nativeTurn!, endSeq: task.nativeEndSeq!,
      files: task.deliverables.map((d) => d.artifact).toList(),
    )));
  }
  // A bounded task list is not the historical source. A durable receipt in
  // this owner's actual Chat carries the same exact native references. Prefer
  // a current DTO when present, including an explicitly empty manifest.
  final currentIds = tasks.map((t) => t.taskId).toSet();
  final history = <String,SessionLogEvent>{};
  for (final event in events) {
    if (event.type != 'plugin:dsh-go-bridge/task-receipt') continue;
    final d = event.data, id = event.data['taskId'], result = event.data['resultRef'];
    if (d['chatSessionId'] != chatId || id is! String || id.isEmpty || currentIds.contains(id) ||
        d['reviewId'] != 'rcpt-$id' || d['requestId'] is! String ||
        result is! Map || result['workSessionId'] is! String ||
        result['link'] != 'dsh-work://session/${result['workSessionId']}' ||
        d['nativeTurn'] is! int || d['nativeEndSeq'] is! int) continue;
    if ((history[id]?.seq ?? -1) < event.seq) history[id] = event;
  }
  for (final entry in history.entries) {
    final d = entry.value.data, id = entry.key;
    final turn = d['nativeTurn'] as int, end = d['nativeEndSeq'] as int;
    final refs = MuseDeliveredFile.parse(d['deliverables'],turn,end);
    if (refs.isEmpty) continue;
    final ref = d['resultRef'] as Map;
    String? anchor;
    if (d['reviewMode'] == 'model') {
      final reply = d['deliverableReplySeq'], delivered = d['deliveredMessageId'];
      for (final item in items.whereType<AssistantChatItem>()) {
        if ((reply is int && item.seq == reply || delivered is String && item.id == delivered) &&
            visible.contains(assistantId(item))) {
          anchor = assistantId(item);
        }
      }
    } else if (visible.contains('receipt:$id')) {
      anchor = 'receipt:$id';
    }
    if (anchor == null) {
      final owner = d['originChatMessageId'];
      anchor = owner is String ? (owner.startsWith('u:') ? owner : 'u:$owner') : null;
    }
    add(anchor, MuseDeliveryGroup(ref['workSessionId'] as String,id,TurnArtifacts(
      turn: turn, endSeq: end, files: refs.map((x)=>x.artifact).toList(),
    )));
  }
  return out;
}
