// 知遥 Next（N1 收口，按主人真机反馈 #7575295396）：
// 前后台切换后会话同步中断——follow 已结束但外层 mux 仍 connected 时，
// 回前台应自动取回同会话新快照，不能停在「已连接 · 对话同步中断」。
import 'dart:async';

import 'package:dsh_app/state/notify_state.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';


class _Mux extends DshMux {
  _Mux(super.carrier) {
    // 连接状态由测试手动驱动：本用例的关键就是「mux 一直 connected」。
    connectionController.add(DshConnectionState.connected);
  }
  final connectionController = StreamController<DshConnectionState>.broadcast();
  int reconnects = 0;
  @override
  bool renewalPending = false;
  @override
  Stream<DshConnectionState> get states => connectionController.stream;
  @override
  DshConnectionState get state => DshConnectionState.connected;
  @override
  void reconnect() => reconnects++;
}

class _Client extends DshClient {
  _Client() : super(DshConnection(Uri.parse('http://127.0.0.1:9')));
  late final _mux = _Mux(carrier);
  final watches = <StreamController<DshEvent>>[];

  @override
  DshMux get mux => _mux;

  // This fake drives session snapshots only. Keep the separate control feed
  // idle instead of opening an actual socket from Flutter's test binding.
  @override
  Stream<SessionControlUpdate> watchSessionControl() => Stream.multi((_) {});

  @override
  Stream<DshEvent> watch(String sessionId, {WatchOptions options = const WatchOptions()}) {
    final stream = StreamController<DshEvent>();
    watches.add(stream);
    return stream.stream;
  }
}

DshEvent _snapshot(String text) => SessionSnapshotEvent.fromJson('a', {
      'cursor': 1,
      'records': [
        {
          'event': {
            'seq': 1,
            'time': 1792700000000,
            'type': 'user/message',
            'data': {
              'id': 'message',
              'role': 'user',
              'content': [
                {'type': 'text', 'text': text},
              ],
              'source': {'kind': 'user', 'rpcId': 'old'},
            },
          },
        },
      ],
    });

ProviderContainer _remote(_Client client) => ProviderContainer(
      overrides: [
        activeConnectionProvider.overrideWithValue(
          AsyncData(HostConnection(client: client, label: '工作站', isLocal: false, hostId: 'h1')),
        ),
      ],
    );

void main() {
  testWidgets('follow 已结束但 mux 仍 connected：回前台自动恢复同会话新快照', (tester) async {
    final client = _Client();
    final container = _remote(client);
    container.read(currentSessionProvider.notifier).select('a');
    final sub = container.listen(chatProvider('a'), (_, _) {});
    await tester.pump();

    // 首次跟随时拿到快照。
    client.watches.single.add(_snapshot('旧内容'));
    await tester.pump(const Duration(milliseconds: 40));
    expect(sub.read().streamLost, isFalse);

    // 模拟 follow 终止（onError/onDone），但 mux 一直是 connected。
    client.watches.single.addError(StateError('stream gone'));
    await client.watches.single.close();
    await tester.pump();
    expect(sub.read().streamLost, isTrue, reason: '断流应标记');
    final before = client.watches.length;

    // 切后台 → 回前台。
    container.read(appForegroundProvider.notifier).set(false);
    await tester.pump();
    container.read(appForegroundProvider.notifier).set(true);
    await tester.pump(const Duration(milliseconds: 40));

    // 关键：不需要手动切服务器，应当已经重新打开 follow。
    expect(client.watches.length, greaterThan(before),
        reason: '回前台应自动重开 follow（同一 host/session）');

    // 新快照到达后红条消失、输入恢复。
    client.watches.last.add(_snapshot('新内容'));
    await tester.pump(const Duration(milliseconds: 40));
    expect(sub.read().streamLost, isFalse, reason: '取得新快照后应恢复');
    expect(sub.read().error, isNull);

    sub.close();
    container.dispose();
  });

  testWidgets('宿主正在换连接时，恢复会话只重开 follow，不打断握手', (tester) async {
    final client = _Client();
    final container = _remote(client);
    container.read(currentSessionProvider.notifier).select('a');
    final sub = container.listen(chatProvider('a'), (_, _) {});
    await tester.pump();
    client.watches.single.add(_snapshot('旧内容'));
    await tester.pump(const Duration(milliseconds: 40));
    container.read(appForegroundProvider.notifier).set(false);
    await tester.pump();
    client._mux.renewalPending = true;
    container.read(appForegroundProvider.notifier).set(true);
    await tester.pump(const Duration(milliseconds: 40));
    expect(client._mux.reconnects, 0);
    expect(client.watches, hasLength(2));
    client.watches.last.add(_snapshot('恢复后'));
    await tester.pump(const Duration(milliseconds: 40));
    expect(sub.read().items.whereType<UserChatItem>().map((item) => item.text), contains('恢复后'));
    sub.close();
    container.dispose();
  });

  testWidgets('空闲会话回前台也会重建连接并取得新快照', (tester) async {
    final client = _Client();
    final container = _remote(client);
    container.read(currentSessionProvider.notifier).select('a');
    final sub = container.listen(chatProvider('a'), (_, _) {});
    await tester.pump();
    client.watches.single.add(_snapshot('内容'));
    await tester.pump(const Duration(milliseconds: 40));
    final before = client.watches.length;

    container.read(appForegroundProvider.notifier).set(false);
    await tester.pump();
    container.read(appForegroundProvider.notifier).set(true);
    await tester.pump(const Duration(milliseconds: 40));

    expect(client.watches.length, greaterThan(before), reason: '空闲会话回前台也应重开 follow 取新快照');
    expect(client._mux.reconnects, 1, reason: '回前台应主动重建连接');
    expect(sub.read().streamLost, isFalse);
    client.watches.last.add(_snapshot('空闲期间的新内容'));
    await tester.pump(const Duration(milliseconds: 40));
    expect(
      sub.read().items.whereType<UserChatItem>().map((item) => item.text),
      contains('空闲期间的新内容'),
    );
    sub.close();
    container.dispose();
  });

  testWidgets('恢复时保留草稿/待审批，且不重复提交用户消息（验收②）', (tester) async {
    final client = _Client();
    final container = _remote(client);
    container.read(currentSessionProvider.notifier).select('a');
    final sub = container.listen(chatProvider('a'), (_, _) {});
    await tester.pump();
    client.watches.single.add(_snapshot('既有内容'));
    await tester.pump(const Duration(milliseconds: 40));

    // 断流。
    client.watches.single.addError(StateError('gone'));
    await client.watches.single.close();
    await tester.pump();
    expect(sub.read().streamLost, isTrue);
    final itemsBefore = sub.read().items.length;

    // 回前台 → 应自动重开 follow。
    container.read(appForegroundProvider.notifier).set(false);
    await tester.pump();
    container.read(appForegroundProvider.notifier).set(true);
    await tester.pump(const Duration(milliseconds: 40));
    expect(client.watches.length, greaterThan(1), reason: '应自动恢复');

    // 新快照回来：历史不丢、不重复。
    client.watches.last.add(_snapshot('既有内容'));
    await tester.pump(const Duration(milliseconds: 40));
    expect(sub.read().streamLost, isFalse);
    expect(sub.read().items.length, itemsBefore,
        reason: '同一快照不应产生重复条目');
    // 恢复过程不得自行发送任何 prompt（不重发用户消息）。
    expect(sub.read().pending, isEmpty, reason: '恢复不应留下待发消息');

    sub.close();
    container.dispose();
  });
}
