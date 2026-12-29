import 'dart:io';

import 'package:dsh_app/ui/companion/muse_message_presentation.dart';
import 'package:dsh_app/state/run_pulse.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/companion/muse_read_receipt.dart';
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
  test('existing native follow provides compaction/reply priority, failure and reconnect recovery', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final h = await SyncHarness.start();
      try {
        final pulse = h.container.read(runPulseProvider('S'));
        MuseLiveHint? status() => museLiveHint(h.state,
          compacting:pulse.compactingSince!=null, activity:museReplyActivity(h.state),
          connected:h.client.mux.state==DshConnectionState.connected);
        final follow=h.follows.last;
        follow.socket.item(follow.id,{'type':'event','event':{
          'seq':1,'time':1792700000001,'type':'user/message','data':syncItem('synthetic prompt')}});
        await waitSync(()=>status()==MuseLiveHint.awaitingReply,'real user echo');
        void comp(String type,int seq,{Map<String,Object?> data=const {}}) =>
          follow.socket.item(follow.id,{'type':'event','event':{
            'type':type,'seq':seq,'time':1792700000000+seq,'data':data}});
        comp('compaction/start',2,data:{'trigger':'auto'});
        await waitSync(()=>status()==MuseLiveHint.compacting,'actual compaction start');
        comp('compaction/end',3,data:{'ok':false,'preTokens':9000,'postTokens':9000});
        await waitSync(()=>status()==MuseLiveHint.awaitingReply,'compaction failure restores reply');
        follow.socket.item(follow.id,{'type':'assistant-stream','frame':{
          'type':'start','attemptId':'synthetic-reply','revision':1,'turn':1,'step':1,'startedAfterSeq':3}});
        follow.socket.item(follow.id,{'type':'assistant-stream','frame':{
          'type':'chunk','attemptId':'synthetic-reply','revision':2,'index':0,'time':1792700000004,
          'chunk':{'type':'block-start','index':0,'blockType':'text'}}});
        follow.socket.item(follow.id,{'type':'assistant-stream','frame':{
          'type':'chunk','attemptId':'synthetic-reply','revision':3,'index':1,'time':1792700000005,
          'chunk':{'type':'text-delta','index':0,'text':'合成正文片段'}}});
        await waitSync(()=>status()==MuseLiveHint.streamingReply,'real native assistant delta');
        comp('compaction/start',4,data:{'trigger':'auto'});
        await waitSync(()=>status()==MuseLiveHint.compacting,'compaction wins over reply');
        await h.enter('new-mux-ready-snapshot-held');
        expect(status(),isNull,reason:'connected transport alone is not a fresh snapshot');
        final next=h.follows.last;
        h.followMode='snapshot';
        Map<String,Object?> logged(String type,int seq,Map<String,Object?> data) =>
          {'type':'event','event':{'type':type,'seq':seq,'time':1792700000000+seq,'data':data}};
        final base=syncSnapshot(2);
        next.socket.item(next.id,{
          ...base,'cursor':7,
          'records':[
            syncEvent('turn/start',0,1),
            logged('user/message',1,syncItem('synthetic prompt')),
            logged('compaction/start',2,{'trigger':'auto'}),
            logged('compaction/end',3,{'ok':false}),
            logged('compaction/start',4,{'trigger':'auto'}),
            logged('compaction/end',5,{'ok':true}),
            syncEvent('turn/end',6,1),
            syncEvent('turn/start',7,2),
          ],
          'projections':{...(base['projections'] as Map),'asOfSeq':7},
        });
        await waitSync(()=>h.state.controlReady,'new native baseline');
        expect(status(),isNull,reason:'stale compaction/reply not restored from completed history');
        next.socket.item(next.id,logged('compaction/start',8,{'trigger':'manual'}));
        await waitSync(()=>status()==MuseLiveHint.compacting,'current generation compaction');
        next.socket.item(next.id,syncEvent('turn/end',9,2));
        await waitSync(()=>status()==null&&!h.state.running,'actual end clears');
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
        final user=h.state.items.whereType<UserChatItem>().singleWhere((i)=>i.seq==3);
        final index=MuseReadReceiptIndex();
        index.update(sessionId:'S',events:h.chat.events);
        expect(index.statusFor(user),MuseReadStatus.received,reason:'native echo alone is NOT read');
        var nativePublished=0;
        final receiptSub=h.container.listen(chatProvider('S'),(_,_)=>nativePublished++);
        follow.socket.item(follow.id,{'type':'event','event':{
          'type':museReadReceiptType,'seq':4,'time':1792700000004,
          'data':{'v':1,'sessionId':'S','messageIds':[user.messageId!],'turn':2,'step':1},
        }});
        await waitSync(()=>nativePublished>0,'native plugin read record publishes UI update');
        index.update(sessionId:'S',events:h.chat.events);
        expect(index.statusFor(user),MuseReadStatus.read);
        receiptSub.close();
        follow.socket.item(follow.id, {
          'type': 'event',
          'event': {
            'type': 'assistant/message',
            'seq': 5,
            'time': 1792700000005,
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
          () => h.state.items.whereType<AssistantChatItem>().any((i) => i.seq == 5),
          'first body committed',
        );
        expect(museReplyActivity(h.state), MuseReplyActivity.none);
        follow.socket.item(follow.id, syncEvent('turn/end', 6, 2));
        await waitSync(() => !h.state.running, 'turn ended');
        expect(museReplyActivity(h.state), MuseReplyActivity.none);
        expect(h.methods, contains('session/prompt'));
      } finally {
        await h.close();
      }
    }, RealSyncHttp());
  });
}
