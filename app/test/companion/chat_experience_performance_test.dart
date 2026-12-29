import 'dart:io';
import 'dart:ui' as ui;
import 'dart:collection';
import 'dart:convert';

import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:dsh_app/ui/common/session_sync_hint.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

const _chat = 'chat-experience';
const _work = 'work-manual';
const _receiptWork = 'work-verified';
const _task = 'muse-Experience';
final _hostKey = jsonEncode([HostRef.local.kind.name, HostRef.local.id]);

class _CountingList<T> extends ListBase<T> {
  _CountingList(this.rows);
  final List<T> rows;
  int reads = 0;
  @override
  int get length => rows.length;
  @override
  set length(int value) => throw UnsupportedError('immutable fixture');
  @override
  T operator [](int index) {
    reads++;
    return rows[index];
  }
  @override
  void operator []=(int index, T value) => throw UnsupportedError('immutable fixture');
}

class _Chat extends FakeChatController {
  _Chat(ChatState initial) : super(_chat, initial);
  @override
  Iterable<SessionLogEvent> events = const [];
}

class _Peer extends HostModelRoute {
  bool control = true;
  int lists = 0, taskWrites = 0;
  final tasks = <Map<String, Object?>>[];

  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method, Uri uri, MemoryRow? body,
  ) {
    ({int status, String contentType, Stream<List<int>> body}) json(Object value) =>
        (status: 200, contentType: 'application/json', body: Stream.value(utf8.encode(jsonEncode(value))));
    if (method == 'POST' && uri.path.startsWith('/api/')) {
      final name = body?['method'];
      Object? value;
      if (name == 'agentPresets/list') {
        value = {'presets': [{'id': 'dsh-go-companion'}]};
      } else if (name == 'session/projections') {
        value = {'asOfSeq': 0, 'values': {'agentPreset': 'dsh-go-companion'}};
      }
      if (value != null) {
        return json({'type': 'server-response', 'rpcId': body?['rpcId'],
          'result': {'ok': true, 'value': value}});
      }
    }
    if (method == 'GET' && uri.path == '/dsh-go/v1/capabilities') {
      return json({'v': 1, 'bridge': '0.4.0', 'capabilities': ['muse-tasks', if (control) 'zy-control-v1']});
    }
    if (uri.path == '/dsh-go/v1/muse/tasks') {
      if (method == 'GET') {
        lists++;
        return json({'v': 1, 'tasks': tasks});
      }
      if (method == 'POST') taskWrites++;
    }
    return super.answerUri(method, uri, body);
  }
}

ChatState _state({List<ChatItem> items = const [], bool running = false, List<PendingPrompt> pending = const []}) =>
    ChatState(loading: false, connection: DshConnectionState.connected, items: items, running: running, pending: pending);

Future<ProviderContainer> _open(WidgetTester tester, _Peer peer, _Chat chat, {bool legacyLinks = false, GlobalKey? capture, Brightness brightness = Brightness.light, bool small = false}) async {
  usePhoneView(tester);
  if(small) tester.view.physicalSize = const Size(640, 1136);
  final scope = jsonEncode([HostRef.local.kind.name, HostRef.local.id, _work]);
  SharedPreferences.setMockInitialValues({
    'muse.chat.session.v1.$_hostKey': _chat,
    if (legacyLinks) 'muse.work.v1.$scope': ['Wreq-legacy0001', 'PlegacyProject', 'T$_task'],
  });
  final client = DshClient(hostModelConnection(peer));
  addTearDown(client.close);
  final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
  addTearDown(action.dispose);
  await tester.pumpWidget(RepaintBoundary(key: capture, child: testApp(
    Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
    brightness: brightness,
    overrides: [
      settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
      activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
      petOverlayBridgeProvider.overrideWith((ref) {}),
      petSignalsProvider.overrideWith((ref) => PetSignals(lastInteraction: DateTime(2026))),
      currentSessionProvider.overrideWith(() => FixedSession(_work)),
      chatProvider.overrideWith2((id) => id == _chat ? chat : FakeChatController(id, _state())),
    ],
  )));
  await _settle(tester);
  return ProviderScope.containerOf(tester.element(find.byType(MuseChat)));
}

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester);
  await tester.pump(const Duration(milliseconds: 500));
  await pumpFrames(tester);
  await tester.pump(const Duration(seconds: 1));
  await pumpFrames(tester);
}

SessionLogEvent _receipt(int seq, String text, {String state = 'unverified', bool verified = false}) =>
    SessionLogEvent.fromJson({'seq': seq, 'time': 1000, 'type': 'plugin:dsh-go-bridge/task-receipt',
      'data': {'v': 1, 'kind': 'task-receipt', 'reviewId': 'rcpt-$_task', 'taskId': _task,
        'chatSessionId': _chat, 'reviewMode': 'receipt', 'state': state, 'verified': verified, 'summary': text,
        'resultRef': {'workSessionId': _receiptWork, 'link': 'dsh-work://session/$_receiptWork'}}});

void main() {
  testWidgets('native Chat shows shared delayed sync without moving history/composer; small dark', (tester) async {
    final peer=_Peer();
    final chat=_Chat(_state(items:[
      UserChatItem(seq:1,time:DateTime(2026),text:'实际聊天历史',images:const[],files:const[]),
    ]));
    final capture=GlobalKey();
    await _open(tester,peer,chat,capture:capture,brightness:Brightness.dark,small:true);
    final composer = find.byType(Composer), message=find.text('实际聊天历史');
    final base= tester.getRect(composer), item=tester.getRect(message);
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.stateChatSynchronizing)),findsNothing);
    // Stream generation is not synchronization.
    chat.emit(_state(items:chat.state.items,running:true));
    await tester.pump(const Duration(milliseconds:600));
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.stateChatSynchronizing)),findsNothing);
    chat.emit(_state(items:chat.state.items).copyWith(syncing:true));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:100));
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.stateChatSynchronizing)),findsNothing);
    await tester.pump(const Duration(milliseconds:400));
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.stateChatSynchronizing)),findsOneWidget);
    expect(tester.getRect(composer),base);
    expect(tester.getRect(message),item);
    final out=Platform.environment['SESSION_SYNC_SCREENSHOTS'];
    if(out!=null){
      final boundary=capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final data=await tester.runAsync(()async{
        final image=await boundary.toImage(pixelRatio:2);final bytes=await image.toByteData(format:ui.ImageByteFormat.png);image.dispose();return bytes!;
      });
      File('$out/chat-sync-small-dark.png').writeAsBytesSync(data!.buffer.asUint8List());
    }
    chat.emit(chat.state.copyWith(syncing:false,streamLost:true,syncError:'实际同步错误',error:'实际同步错误'));
    await tester.pump();
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.stateChatSyncInterrupted)),findsOneWidget);
    expect(find.byTooltip('实际同步错误'),findsOneWidget);
    expect(tester.getRect(composer),base);
    expect(tester.getRect(message),item);
    chat.emit(chat.state.copyWith(streamLost:false,clearSyncError:true,clearError:true));
    await tester.pump();
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.stateChatSyncInterrupted)),findsNothing);
    expect(tester.getRect(composer),base);
    expect(tester.getRect(message),item);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  setUpAll(loadTestFonts);
  testWidgets('native natural words hide reasoning, partial marks, internal prompts and legacy cards; committed receipt stays ordinary and links to exact Work', (tester) async {
    final peer = _Peer();
    final user = UserChatItem(seq: 1, time: DateTime(2026), text: '主人实际请求', images: const [], files: const []);
    final schedule = UserChatItem(seq: 2, time: DateTime(2026), text: 'INTERNAL SCHEDULE', images: const [], files: const [], sourceKind: 'schedule');
    final chat = _Chat(_state(items: [user, schedule,
      const AssistantChatItem(id: 'd1', rowKey: 'm1', text: '自然回答[表情:开', reasoning: 'INTERNAL REASONING', streaming: true),
      const ToolChatItem(callId: 'call', name: 'INTERNAL_TOOL', arguments: 'INTERNAL ARGS', status: ToolStatus.succeeded),
    ], running: true));
    final container = await _open(tester, peer, chat, legacyLinks: true);
    expect(find.text('自然回答'), findsOneWidget);
    expect(find.textContaining('INTERNAL'), findsNothing);
    expect(find.byKey(const ValueKey('Wreq-legacy0001')), findsNothing);
    expect(find.byKey(const ValueKey('PlegacyProject')), findsNothing);
    final composer = find.byType(Composer);
    await tester.enterText(find.byType(TextField), '未发送草稿');
    chat.events = [_receipt(4, '旧执行内容'), _receipt(5, '执行未完成[动作:点头]', state: 'failed')];
    chat.emit(_state(items: [user, schedule,
      const AssistantChatItem(id: 'a3', rowKey: 'm1', seq: 3, text: '自然回答[表情:开心]。', reasoning: 'INTERNAL REASONING'),
    ]));
    await _settle(tester);
    expect(find.text('自然回答。'), findsOneWidget);
    expect(find.textContaining('这项工作没有顺利完成。'), findsOneWidget);
    expect(find.textContaining('执行未完成'), findsOneWidget);
    expect(find.textContaining('旧执行内容'), findsNothing);
    expect(find.textContaining('[动作:'), findsNothing);
    expect(find.byType(MuseTaskCard), findsNothing);
    expect(tester.widget<Composer>(composer).controller.text, '未发送草稿');
    await tester.tap(find.byKey(const ValueKey('muse-fallback-work-$_task')));
    await _settle(tester);
    expect(container.read(currentSessionProvider), _receiptWork);
    expect(container.read(homeTabProvider), HomeTab.chat);
    expect(peer.taskWrites, 0);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('native Chat never presents automatic tool-job pending message as human bubble', (tester) async {
    final peer = _Peer();
    final chat = _Chat(_state(pending: [
      PendingPrompt(requestId: 'human-pending', text: '主人等待发送', time: DateTime(2026)),
      PendingPrompt(requestId: 'auto-pending', text: 'INTERNAL TOOL JOB STATUS', time: DateTime(2026), sourceKind: 'tool-jobs'),
      PendingPrompt(requestId: 'bridge-pending', text: 'INTERNAL BRIDGE STATUS', time: DateTime(2026), sourceKind: 'plugin:dsh-go-bridge'),
    ]));
    await _open(tester, peer, chat);
    expect(find.text('主人等待发送'), findsOneWidget);
    expect(find.text('INTERNAL BRIDGE STATUS'), findsNothing);
    expect(find.text('INTERNAL TOOL JOB STATUS'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('60 streaming UI updates keep one current message and draft, with measured historical reads and task-list calls', (tester) async {
    final peer = _Peer();
    final history = List<ChatItem>.generate(300, (i) =>
      AssistantChatItem(id: 'a$i', seq: i, text: 'history $i', reasoning: 'internal'));
    final historyEvents = _CountingList<SessionLogEvent>(List.generate(300, (i) =>
      SessionLogEvent.fromJson({'seq': i, 'time': 1000, 'type': 'turn/start', 'data': {'turn': i}})));
    final chat = _Chat(_state(items: history))..events = historyEvents;
    await _open(tester, peer, chat);
    final composer = find.byType(Composer);
    await tester.enterText(find.byType(TextField), '草稿持续存在');
    chat.emit(_state(items: [...history, const AssistantChatItem(id: 'd1', rowKey: 'm1', text: 'stream', reasoning: '', streaming: true)], running: true));
    await _settle(tester);
    final listBefore = peer.lists;
    historyEvents.reads = 0;
    var historicalReads = 0;
    for (var i = 1; i <= 60; i++) {
      final items = _CountingList<ChatItem>([...history,
        AssistantChatItem(id: 'd1', rowKey: 'm1', text: 'stream $i', reasoning: 'internal', streaming: true)]);
      chat.emit(_state(items: items, running: true));
      await tester.pump(const Duration(milliseconds: 32));
      // Test time drives timers; DateTime.now in this code uses wall clock.
      if (i % 10 == 0) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 260)));
        await tester.pump(const Duration(milliseconds: 260));
      }
      historicalReads += items.reads;
      expect(find.text('stream $i'), findsOneWidget);
    }
    final listDelta = peer.lists - listBefore;
    debugPrint('CHAT_EXPERIENCE_METRICS updates=60 history=300 item_reads=$historicalReads event_reads=${historyEvents.reads} task_list_calls=$listDelta');
    expect(find.byWidgetPredicate((widget) => widget is MuseMessage && widget.text.startsWith('stream ')), findsOneWidget);
    expect(tester.widget<Composer>(composer).controller.text, '草稿持续存在');
    expect(peer.taskWrites, 0);
    // Unknown event iterable retains full scanning, but no unchanged task
    // response may cause duplicate history projection work. These are
    // virtual widget work counts, not device FPS or model TTFT.
    expect(historicalReads, lessThanOrEqualTo(62 * 301));
    expect(historyEvents.reads, lessThanOrEqualTo(62 * 300));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('real transcript composes a stable durable prefix through streamed chunks and natural Chat retains row identity', (tester) async {
    final peer = _Peer();
    final transcript = ChatTranscript();
    for (var seq = 1; seq <= 300; seq++) {
      transcript.apply(parseFollowFrame(_chat, {'type': 'event', 'event': {
        'seq': seq, 'time': 1000 + seq, 'type': 'user/message',
        'data': {'id': 'user-$seq', 'role': 'user', 'source': {'kind': 'user'},
          'content': [{'type': 'text', 'text': 'native history $seq'}]},
      }}));
    }
    transcript.apply(const AssistantStreamStarted('att', 1, turn: 1, step: 1, startedAfterSeq: 300));
    transcript.apply(AssistantChunkEvent('att', 2, index: 0, time: DateTime(2026), chunk: const TextDeltaChunk(0, 'start')));
    final chat = _Chat(_state(items: transcript.items, running: true))..events = transcript.events;
    await _open(tester, peer, chat);
    var builds = 0, pastBuilds = 0;
    final previous = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (element, builtOnce) {
      previous?.call(element, builtOnce);
      final widget = element.widget;
      if (widget is MuseMessage) {
        builds++;
        if (widget.text.startsWith('native history ')) pastBuilds++;
      }
    };
    addTearDown(() => debugOnRebuildDirtyWidget = previous);
    final initial = transcript.items as LiveChatItems;
    final row = tester.element(find.byWidgetPredicate((w) => w is MuseMessage && w.text == 'start'));
    final initialLists = peer.lists;
    for (var i = 1; i <= 40; i++) {
      transcript.apply(AssistantChunkEvent('att', i + 2, index: i, time: DateTime(2026), chunk: const TextDeltaChunk(0, 'x')));
      expect((transcript.items as LiveChatItems).sharesDurablePrefix(initial), isTrue);
      chat.emit(_state(items: transcript.items, running: true));
      await tester.pump(const Duration(milliseconds: 32));
      if (i % 10 == 0) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 260)));
        await tester.pump(const Duration(milliseconds: 260));
      }
      expect(tester.element(find.byWidgetPredicate((w) => w is MuseMessage && w.text == 'start${'x' * i}')), same(row));
      expect(tester.takeException(), isNull);
    }
    debugPrint('CHAT_EXPERIENCE_NATIVE_METRICS chunks=40 durable=300 message_builds=$builds old_message_builds=$pastBuilds task_list_calls=${peer.lists - initialLists}');
    expect(find.text('start${'x' * 40}'), findsOneWidget);
    expect(builds, lessThanOrEqualTo(45), reason: 'only the native live draft needs rebuilding');
    expect(pastBuilds, 0, reason: 'unchanged native durable rows must reuse the exact widget');
    expect(peer.lists - initialLists, lessThanOrEqualTo(4), reason: 'streaming keeps active polling, not per-delta task reads');
    expect(peer.taskWrites, 0);
    debugOnRebuildDirtyWidget = previous;
    await tester.drag(find.byType(ListView), const Offset(0, 380));
    await tester.pump(const Duration(milliseconds: 300));
    final scroll = tester.state<ScrollableState>(find.descendant(of: find.byType(ListView), matching: find.byType(Scrollable)).first).position;
    final offset = scroll.pixels;
    expect(offset, greaterThan(0));
    transcript.apply(AssistantChunkEvent('att', 43, index: 41, time: DateTime(2026), chunk: const TextDeltaChunk(0, 'x')));
    chat.emit(_state(items: transcript.items, running: true));
    await tester.pump(const Duration(milliseconds: 32));
    expect(scroll.pixels, closeTo(offset, 1), reason: 'reading history must not jump to end on a delta');
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('native durable receipt refresh and active browser polling survive skipped pure deltas and identical task results', (tester) async {
    final peer = _Peer();
    final transcript = ChatTranscript();
    transcript.apply(parseFollowFrame(_chat, {'type': 'event', 'event': {
      'seq': 1, 'time': 1001, 'type': 'user/message',
      'data': {'id': 'owner-1', 'role': 'user', 'source': {'kind': 'user'},
        'content': [{'type': 'text', 'text': '真实主人请求'}]},
    }}));
    final task = <String, Object?>{
      'taskId': _task, 'requestId': 'request-native', 'chat': {'sessionId': _chat},
      'goal': 'browser fixture', 'status': 'running', 'stateSeq': 1, 'pendingInput': [],
      'work': {'sessionId': _receiptWork, 'link': 'dsh-work://session/$_receiptWork', 'created': true},
      'control': {'mode': 'standard-work', 'source': 'zhiyao', 'review': 'waiting'},
      'browser': {'taskId': _task, 'browserId': 'browser-real-fixture', 'origin': 'https://example.org',
        'seq': 2, 'controlEpoch': 0, 'state': 'agent'},
    };
    peer.tasks.add(task);
    final chat = _Chat(_state(items: transcript.items))..events = transcript.events;
    await _open(tester, peer, chat);
    final browser = find.byKey(const ValueKey('chat-live-browser'));
    expect(browser, findsOneWidget);
    expect(find.textContaining('正在浏览'), findsOneWidget);
    final lists = peer.lists;
    final owner = tester.element(find.text('真实主人请求'));
    task['stateSeq'] = 2;
    task['browser'] = {'taskId': _task, 'browserId': 'browser-real-fixture', 'origin': 'https://example.org',
      'seq': 3, 'controlEpoch': 1, 'state': 'waiting_user'};
    // No Chat publication: the existing active task poll must still surface browser state.
    await tester.pump(const Duration(seconds: 2));
    await pumpFrames(tester);
    expect(peer.lists, greaterThan(lists));
    expect(find.textContaining('等待你接管'), findsOneWidget);
    expect(tester.element(find.text('真实主人请求')), same(owner));

    final beforeReceipt = peer.lists;
    transcript.apply(_receipt(5, '新鲜实际回执'));
    chat.emit(_state(items: transcript.items));
    await tester.pump(const Duration(milliseconds: 300));
    await pumpFrames(tester);
    expect(peer.lists, greaterThan(beforeReceipt));
    expect(find.textContaining('新鲜实际回执'), findsOneWidget);
    expect(find.textContaining('尚未核实'), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-fallback-work-$_task')), findsOneWidget);
    task['stateSeq'] = 3;
    task['status'] = 'completed';
    task['browser'] = {'taskId': _task, 'browserId': 'browser-real-fixture', 'origin': 'https://example.org',
      'seq': 4, 'controlEpoch': 1, 'state': 'completed'};
    task['reviewState'] = 'delivered';
    task['reviewMode'] = 'model';
    task['deliveredMessageId'] = 'real-model-report';
    // A normal report arrives; its delivered task removes fallback rather than duplicating it.
    transcript.apply(parseFollowFrame(_chat, {'type': 'event', 'event': {
      'seq': 6, 'time': 1006, 'type': 'assistant/message',
      'data': {'turn': 2, 'step': 1, 'message': {
        'id': 'real-model-report', 'role': 'assistant',
        'source': {'kind': 'model', 'provider': 'fixture', 'model': 'synthetic'},
        'content': [{'type': 'text', 'text': '模型自然汇报'}],
      }},
    }}));
    chat.emit(_state(items: transcript.items));
    await _settle(tester);
    expect(find.text('模型自然汇报'), findsOneWidget);
    expect(find.textContaining('新鲜实际回执'), findsNothing);
    expect(browser, findsNothing);
    expect(peer.taskWrites, 0);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('older host continues to render natural messages and retain task controls', (tester) async {
    final peer = _Peer()..control = false;
    final chat = _Chat(_state(items: [const AssistantChatItem(id: 'a1', seq: 1, text: '旧宿主正常回答', reasoning: '')]));
    await _open(tester, peer, chat);
    expect(find.text('旧宿主正常回答'), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-session')), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-progress')), findsOneWidget);
    expect(peer.taskWrites, 0);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
