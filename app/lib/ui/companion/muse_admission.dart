import 'package:dsh_client/dsh_client.dart';
import 'muse_tasks.dart';

/// Native accepted evidence is not an invented assistant message. Render a
/// small disposition at its original owner turn only if no natural answer for
/// that turn has already arrived. Replayed events collapse by actual task id.
Map<int,List<String>> museAdmissionReplies({
  required String chatId,
  required List<String> ids,
  required List<(bool,String)> rows,
  required Iterable<SessionLogEvent> events,
  required Iterable<MuseTask> tasks,
}) {
  final accepted = <String,SessionLogEvent>{}, finished = <String>{};
  final known = {for (final t in tasks) if (t.chatSessionId == chatId) t.taskId:t};
  for (final e in events) {
    final d=e.data, id=d['taskId'];
    if (id is! String || d['chatSessionId'] != chatId) continue;
    if (e.type == 'plugin:dsh-go-bridge/task-receipt') {
      finished.add(id);
      continue;
    }
    if (e.type != 'plugin:dsh-go-bridge/task-admission' || d['source'] != 'native-admission' ||
        d['kind'] != 'task-admission' || d['status'] != 'accepted' || d['v'] != 1 ||
        d['requestId'] is! String || d['originChatMessageId'] is! String ||
        d['workSessionId'] is! String || d['acceptedWorkEventSeq'] is! int ||
        (d['acceptedWorkEventSeq'] as int) < 0 || d['message'] is! String) continue;
    final t=known[id];
    if (t != null && (t.requestId != d['requestId'] || t.workSessionId != d['workSessionId'] ||
        t.originChatMessageId != d['originChatMessageId'])) continue;
    if ((accepted[id]?.seq ?? -1) < e.seq) accepted[id] = e;
  }
  final out = <int,List<String>>{};
  for (final entry in accepted.entries) {
    if (finished.contains(entry.key) || known[entry.key]?.isTerminal == true) continue;
    final d=entry.value.data, origin=d['originChatMessageId'] as String;
    final i=ids.indexOf(origin.startsWith('u:')?origin:'u:$origin');
    if (i < 0 || i >= rows.length || !rows[i].$1) continue;
    var answered=false;
    for (var j=i+1; j<rows.length && !rows[j].$1; j++) {
      if (ids[j].startsWith('a:') && rows[j].$2.trim().isNotEmpty) {answered=true;break;}
    }
    if (answered) continue;
    final message=(d['message'] as String).trim();
    if (message.isEmpty || message.length > 500) continue;
    (out[i]??=[]).add(message);
  }
  return out;
}
