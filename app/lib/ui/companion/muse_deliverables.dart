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
