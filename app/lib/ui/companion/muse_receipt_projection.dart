// Presentation-only fallback for a committed native Work result. This is
// deliberately NOT a ChatItem, a prompt, or a new assistant/user history row.
import 'package:dsh_client/dsh_client.dart';

import '../../companion/companion_reply.dart';
import 'muse_tasks.dart';

class MuseReceiptFallback {
  const MuseReceiptFallback(this.taskId, this.seq, this.workSessionId, this.receipt, {this.time, this.nativeReport});
  final String taskId;
  final int seq;
  final String workSessionId;
  final MuseTaskReceipt receipt;
  final String? nativeReport;

  /// Only the timestamp of the committed Chat event, never a task poll time.
  final DateTime? time;

  String text({required bool english}) {
    final native = nativeReport;
    if (!english && native != null && native.trim().isNotEmpty) {
      final clean = companionWithoutMarks(native).trim();
      if (clean.isNotEmpty) return '$clean\n（原生执行回报，未作额外模型复核）';
    }
    final verified = receipt.state == 'verified' && receipt.verified && !receipt.needsConclusion;
    final prefix = switch (receipt.state) {
      'failed' || 'incomplete' => english ? 'Work did not finish successfully.' : '这项工作没有顺利完成。',
      _ when verified =>
        english ? 'Work result: execution evidence checked; no separate review.' : '工作结果：执行证据已核对，尚无进一步复核。',
      _ => english ? 'Work has ended, but its conclusion is not yet verified.' : '工作已结束，但结论尚未核实。',
    };
    final summary = companionWithoutMarks(receipt.summary ?? '').trim();
    return summary.isEmpty ? prefix : '$prefix\n$summary';
  }
}

List<MuseReceiptFallback> projectMuseReceipts({
  required String chatSessionId,
  required Iterable<SessionLogEvent> events,
  required Iterable<MuseTask> tasks,
  required bool hasMoreHistory,
}) {
  final byTask = <String, MuseReceiptFallback>{};
  final log = events is List<SessionLogEvent> ? events : events.toList();
  final scoped = {
    for (final task in tasks)
      if (task.chatSessionId == chatSessionId && (task.chatScope == null || task.chatScope == chatSessionId))
        task.taskId: task,
  };
  final foreignIds = {
    for (final task in tasks)
      if (!scoped.containsKey(task.taskId)) task.taskId,
  };
  final deliveredModels = {
    for (final task in scoped.values)
      if ((task.reviewState ?? task.control?.review) == 'delivered' && task.reviewMode == 'model' ||
          task.deliveredMessageId != null)
        task.taskId,
  };
  void add(String id, int seq, MuseTaskReceipt receipt, {DateTime? time,String? nativeReport}) {
    if (seq < 0 ||
        deliveredModels.contains(id) ||
        foreignIds.contains(id) ||
        scoped[id]?.isNativeWorkflow == true ||
        !RegExp(r'^muse-[A-Za-z0-9_-]{1,64}$').hasMatch(id) ||
        receipt.reviewId != 'rcpt-$id' ||
        receipt.reviewMode != 'receipt' ||
        receipt.verified != (receipt.state == 'verified')) {
      return;
    }
    final work = receipt.resultRefWorkSessionId;
    if (work == null ||
        !RegExp(r'^[ -~]{1,200}$').hasMatch(work) ||
        receipt.resultRefLink != 'dsh-work://session/$work' ||
        (scoped[id] != null && scoped[id]!.workSessionId != work)) {
      return;
    }
    if ((byTask[id]?.seq ?? -1) >= seq) return;
    byTask[id] = MuseReceiptFallback(id, seq, work, receipt, time: time,nativeReport:nativeReport);
  }

  // Prefer the actual committed event, including receipts older than the
  // bounded task-list endpoint. Validate its original Chat and Work identity.
  for (final event in log) {
    if (event.type != 'plugin:dsh-go-bridge/task-receipt') continue;
    final data = event.data;
    final id = data['taskId'];
    if (id is! String ||
        data['chatSessionId'] != chatSessionId ||
        data['summary'] is! String ||
        data['verified'] is! bool) {
      continue;
    }
    final task = scoped[id];
    if (task != null &&
        ((data['originChatMessageId'] != null && data['originChatMessageId'] != task.originChatMessageId) ||
            (data['requestId'] != null && data['requestId'] != task.requestId))) {
      continue;
    }
    final receipt = parseTaskReceiptEvent(data, eventSeq: event.seq);
    if (receipt != null) {
      final raw = data['reportText'];
      add(id, event.seq, receipt, time: event.time,
        nativeReport: raw is String && raw.length <= 4000 ? raw : null);
    }
  }

  // Confirmed native delivery can arrive through the task projection just
  // before the transcript follow. Do not insert a DTO from an unloaded older
  // page at the bottom of the current conversation.
  final earliest = log.fold<int?>(null, (a, e) => a == null || e.seq < a ? e.seq : a);
  for (final task in scoped.values) {
    final receipt = task.receipt;
    final seq = task.receiptEventSeq;
    if (receipt == null ||
        seq == null ||
        byTask.containsKey(task.taskId) ||
        (task.reviewState ?? task.control?.review) != 'delivered' ||
        task.reviewMode != 'receipt' ||
        (hasMoreHistory && (earliest == null || seq < earliest))) {
      continue;
    }
    add(task.taskId, seq, receipt);
  }
  return byTask.values.toList()..sort((a, b) => a.seq.compareTo(b.seq));
}
