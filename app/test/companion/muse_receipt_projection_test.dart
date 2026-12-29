import 'package:dsh_app/ui/companion/muse_receipt_projection.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

const taskId = 'muse-NativeReceipt';
const chatId = 'chat-a';
const workId = 'session-work';

MuseTask task({
  int seq = 10,
  String scope = chatId,
  String mode = 'receipt',
  String state = 'unverified',
  bool verified = false,
  bool needsConclusion = false,
}) => MuseTask(
  taskId: taskId,
  requestId: 'request-native',
  chatSessionId: chatId,
  chatScope: scope,
  goal: 'fixture',
  status: MuseTaskStatus.completed,
  workSessionId: workId,
  reviewState: 'delivered',
  reviewMode: mode,
  receiptEventSeq: seq,
  receipt: MuseTaskReceipt(
    state: state,
    verified: verified,
    reviewId: 'rcpt-$taskId',
    reviewMode: mode,
    summary: 'native answer',
    needsConclusion: needsConclusion,
    resultRefWorkSessionId: workId,
    resultRefLink: 'dsh-work://session/$workId',
  ),
);

SessionLogEvent event(
  int seq, {
  String id = taskId,
  String chat = chatId,
  String work = workId,
  String state = 'unverified',
  bool verified = false,
  String summary = 'native answer',
  String? link,
}) => SessionLogEvent.fromJson({
  'seq': seq,
  'time': 1000,
  'type': 'plugin:dsh-go-bridge/task-receipt',
  'data': {
    'v': 1,
    'kind': 'task-receipt',
    'chatSessionId': chat,
    'taskId': id,
    'reviewId': 'rcpt-$id',
    'reviewMode': 'receipt',
    'verified': verified,
    'state': state,
    'summary': summary,
    'resultRef': {'workSessionId': work, 'link': link ?? 'dsh-work://session/$work'},
  },
});

List<MuseReceiptFallback> project({
  List<SessionLogEvent> events = const [],
  List<MuseTask> tasks = const [],
  bool hasMore = false,
}) => projectMuseReceipts(chatSessionId: chatId, events: events, tasks: tasks, hasMoreHistory: hasMore);

void main() {
  test('old native events remain readable without server task list; duplicate and wrong scope ignored', () {
    final rows = project(
      events: [
        event(10),
        event(9, summary: 'old'),
        event(12, chat: 'chat-other'),
        event(13, link: 'https://elsewhere'),
        event(14, verified: true),
      ],
    );
    expect(rows, hasLength(1));
    expect(rows.single.seq, 10);
    expect(rows.single.time?.millisecondsSinceEpoch, 1000);
    expect(project(tasks: [task()]).single.time, isNull);
    expect(rows.single.text(english: false), contains('尚未核实'));
  });
  test('loaded native event wins over stale DTO; model delivery eliminates duplicate', () {
    expect(project(events: [event(10)], tasks: [task(seq: 8)]).single.seq, 10);
    expect(
      project(
        events: [event(10)],
        tasks: [task(mode: 'model')],
      ),
      isEmpty,
    );
  });
  test('DTO from unloaded history never jumps to tail; current committed delivery appears once', () {
    final marker = SessionLogEvent.fromJson({
      'seq': 20,
      'time': 0,
      'type': 'turn/start',
      'data': {'turn': 1},
    });
    expect(project(events: [marker], tasks: [task()], hasMore: true), isEmpty);
    expect(project(events: [marker], tasks: [task(seq: 21)], hasMore: true), hasLength(1));
    expect(project(tasks: [task(scope: 'chat-other')]), isEmpty);
  });
  test('failure, verified and incomplete conclusions do not misreport success', () {
    expect(project(tasks: [task(state: 'failed')]).single.text(english: false), contains('没有顺利完成'));
    expect(project(tasks: [task(state: 'verified', verified: true)]).single.text(english: false), contains('尚无进一步复核'));
    expect(
      project(tasks: [task(state: 'verified', verified: true, needsConclusion: true)]).single.text(english: false),
      contains('尚未核实'),
    );
    expect(project(tasks: [task(state: 'completed')]).single.text(english: true), contains('not yet verified'));
  });
}
