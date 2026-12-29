import 'dart:io';

import 'package:dsh_app/ui/companion/muse_message_presentation.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/session_sync_host.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('already-connected real mux seeds Chat state and native reply activity before reconnect', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final h = await SyncHarness.start();
      try {
        expect(h.client.mux.state, DshConnectionState.connected);
        expect(h.state.controlReady, isTrue);
        expect(h.state.connection, DshConnectionState.connected);
        final current = h.follows.last;
        current.socket.item(current.id, {
          'type': 'event',
          'event': {'type': 'user/message', 'seq': 1, 'time': 1792700000001, 'data': syncItem('synthetic human query')},
        });
        await waitSync(() => h.state.items.any((i) => i is UserChatItem), 'human event folded');
        expect(museReplyActivity(h.state), MuseReplyActivity.typing);
        await h.enter('new-mux-ready-snapshot-held');
        final again = h.follows.last;
        expect(museReplyActivity(h.state), MuseReplyActivity.none);
        h.followMode = 'snapshot';
        again.socket.item(again.id, syncSnapshot(2));
        await waitSync(() => h.state.controlReady, 'reconnected baseline');
        again.socket.item(again.id, {
          'type': 'event',
          'event': {
            'type': 'user/message',
            'seq': 3,
            'time': 1792700000003,
            'data': syncItem('synthetic human query 2'),
          },
        });
        await waitSync(() => h.state.items.whereType<UserChatItem>().any((i) => i.seq == 3), 'reconnected echo');
        expect(museReplyActivity(h.state), MuseReplyActivity.typing);
      } finally {
        await h.close();
      }
    }, RealSyncHttp());
  });
  test('actual prompt RPC, native turn starts before human echo, first text and completion', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final h = await SyncHarness.start();
      try {
        final follow = h.follows.last;
        follow.socket.item(follow.id, syncEvent('turn/end', 1, 1));
        await waitSync(() => !h.state.running, 'old turn ended');
        expect(await h.chat.send('synthetic send through real socket and RPC'), isTrue);
        await waitSync(
          () => h.state.pending.any((p) => p.text == 'synthetic send through real socket and RPC'),
          'request pending',
        );
        final p = h.state.pending.firstWhere((p) => p.text == 'synthetic send through real socket and RPC');
        expect(museReplyActivity(h.state), MuseReplyActivity.typing);
        follow.socket.item(follow.id, syncEvent('turn/start', 2, 2));
        await waitSync(() => h.state.runningTurn?.turn == 2, 'native turn started before echo');
        expect(museReplyActivity(h.state), MuseReplyActivity.typing);
        follow.socket.item(follow.id, {
          'type': 'event',
          'event': {
            'type': 'user/message',
            'seq': 3,
            'time': 1792700000003,
            'data': {
              ...syncItem('synthetic send through real socket and RPC'),
              'source': {'kind': 'user', 'rpcId': p.requestId},
            },
          },
        });
        await waitSync(() => h.state.items.whereType<UserChatItem>().any((i) => i.seq == 3), 'human echo received');
        expect(museReplyActivity(h.state), MuseReplyActivity.typing);
        follow.socket.item(follow.id, {
          'type': 'event',
          'event': {
            'type': 'assistant/message',
            'seq': 4,
            'time': 1792700000004,
            'data': {
              'turn': 2,
              'step': 1,
              'message': {
                'role': 'assistant',
                'id': 'synthetic-a',
                'source': {'kind': 'model', 'model': 'synthetic'},
                'content': [
                  {'type': 'text', 'text': '真实首段合成回复'},
                ],
              },
            },
          },
        });
        await waitSync(
          () => h.state.items.whereType<AssistantChatItem>().any((i) => i.seq == 4),
          'first body committed',
        );
        expect(museReplyActivity(h.state), MuseReplyActivity.none);
        follow.socket.item(follow.id, syncEvent('turn/end', 5, 2));
        await waitSync(() => !h.state.running, 'turn ended');
        expect(museReplyActivity(h.state), MuseReplyActivity.none);
        expect(h.methods, contains('session/prompt'));
      } finally {
        await h.close();
      }
    }, RealSyncHttp());
  });
}
