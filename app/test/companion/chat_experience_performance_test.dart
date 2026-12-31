import 'package:dsh_app/ui/companion/muse_stream_text.dart';
import 'package:dsh_app/ui/common/conversation_controls.dart';
import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/chat/chat_list.dart';
import '../chat/support/sample_chat.dart' as sample;
import 'dart:io';
import 'dart:ui' as ui;
import 'dart:collection';
import 'dart:convert';

import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_state.dart' show PetSize;
import '../pets/support.dart' as pets;
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/run_pulse.dart';
import 'package:dsh_app/ui/theme/motion.dart';
import 'package:dsh_app/ui/common/text_shimmer.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/shell/home_header.dart';
import 'package:dsh_app/ui/pets/pet_sprite.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:dsh_app/ui/companion/muse_read_receipt.dart';
import 'package:dsh_app/ui/companion/muse_message_presentation.dart';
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

Future<ProviderContainer> _open(WidgetTester tester, _Peer peer, _Chat chat, {bool legacyLinks = false, GlobalKey? capture, Brightness brightness = Brightness.light, bool small = false, bool shimmer = false, bool withPet = false, bool blur = false}) async {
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
  final pack = withPet ? pets.diskPack('spark-3d') : null;
  if (pack != null) {
    await pets.warmSheets(tester, pack);
    addTearDown(() => PetSheets.enabled = false);
  }
  await tester.pumpWidget(RepaintBoundary(key: capture, child: testApp(
    AppMotionScope(fluid: false, progressiveBlur: blur, textShimmer: shimmer,
      child: Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action))),
    brightness: brightness,
    overrides: [
      settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
      activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
      petOverlayBridgeProvider.overrideWith((ref) {}),
      if (pack != null) ...pets.petOverrides(pack:pack,clock:pets.TestClock())
      else petSignalsProvider.overrideWith((ref) => PetSignals(lastInteraction: DateTime(2026))),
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
  testWidgets('live appends fade independently and replacement drops the old text', (tester) async {
    Future<void> show(String text) => tester.pumpWidget(testApp(MuseStreamText(text)));
    TextSpan body() => tester.widget<Text>(find.descendant(
      of: find.byType(MuseStreamText), matching: find.byType(Text),
    )).textSpan! as TextSpan;
    await show('已读');
    await tester.pumpAndSettle();
    await show('已读第一段');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 80));
    await show('已读第一段第二段');
    expect(body().text, '已读');
    final chunks = body().children!;
    expect(chunks.first.style!.color!.a, greaterThan(chunks.last.style!.color!.a));
    await tester.pumpAndSettle();
    expect(find.text('已读第一段第二段'), findsOneWidget);
    await show('已读第一段第二段末尾');
    await show('替换');
    expect(find.text('替换'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a burst forms a continuous gradient and finishes without a hard cut', (tester) async {
    const text = '沿着海岸线慢慢骑行，等到太阳落下去，再一起沿原路回家。';
    Future<void> show(bool live) => tester.pumpWidget(testApp(MuseStreamText(text, streaming: live)));
    TextSpan body() => tester.widget<Text>(find.descendant(
      of: find.byType(MuseStreamText), matching: find.byType(Text),
    )).textSpan! as TextSpan;
    await show(true);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 210));
    final spans = body().children!;
    final alphas = spans.map((s) => s.style!.color!.a).toList();
    expect(alphas.toSet().length, greaterThan(4));
    expect(alphas, orderedEquals(alphas.toList()..sort((a,b) => b.compareTo(a))));
    expect(body().toPlainText(), text);
    await show(false);
    expect(body().children!.first.style!.color!.a, closeTo(alphas.first, 0.01));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.text(text), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final work in [false, true]) {
    for (final brightness in Brightness.values) {
      final page = work ? 'work' : 'chat';
      testWidgets('conversation chrome $page ${brightness.name}', (tester) async {
        final capture = GlobalKey();
        final turns = [
          ('想安排一次周末骑行，别太赶。', '从海滨公园出发，沿着绿道向西骑。海边有几段开阔的路，可以随时停下来看风景。'),
          ('带些什么比较好？', '头盔、饮用水和一件轻便的防风外套就够了。出发前再检查一下车灯和轮胎。'),
          ('想拍到日落，在哪里停？', '去灯塔旁边的木栈桥。提前半小时到，先找一个顺光的位置，再留一点时间等晚霞。'),
          ('如果风太大呢？', '可以改走公园内侧的林荫道。那段路短一些，树木也能挡住一部分海风。'),
          ('回程想找个安静的地方休息。', '沿原路回到公园东门，那里有一片树荫和长椅，离停车点也近。'),
        ];
        final items = <ChatItem>[
          for (var i = 0; i < 10; i++) ...[
            sample.user(2*i+1, turns[i%turns.length].$1),
            sample.assistant(2*i+2, turns[i%turns.length].$2),
          ],
        ];
        final state = _state(items: items);
        late final FakeChatController live;
        if (work) {
          usePhoneView(tester);
          SharedPreferences.setMockInitialValues({});
          final harness = ChatHarness(session: 's1', states: {'s1': state});
          await tester.pumpWidget(RepaintBoundary(key: capture, child: testApp(
            AppMotionScope(fluid: true, progressiveBlur: true, child: ChatScreen(onOpenDrawer: () {})),
            brightness: brightness, overrides: harness.overrides,
          )));
          await _settle(tester);
          live = harness.controllers['s1']!;
        } else {
          final chat = _Chat(state);
          live = chat;
          await _open(tester, _Peer(), chat, brightness: brightness, capture: capture, blur: true);
        }
        final controller = work
            ? tester.widget<CustomScrollView>(find.descendant(of: find.byType(ChatList), matching: find.byType(CustomScrollView)).first).controller!
            : tester.widget<ListView>(find.byWidgetPredicate((w) => w is ListView && w.reverse)).controller!;
        final p = controller.position;
        p.jumpTo(work ? p.maxScrollExtent - 410 : p.minScrollExtent + 410);
        await pumpFrames(tester, 8);
        final button = find.byType(ConversationBottomButton).hitTestable();
        expect(tester.getSize(button), const Size.square(44));
        Future<void> shot(String phase) async {
          final out = Platform.environment['ZY_GROWTH_TEST_SHOTS'];
          if (out == null) return;
          final box = capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          await tester.runAsync(() async {
            final image = await box.toImage(pixelRatio: 2);
            final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
            image.dispose();
            await File('$out/$page-${brightness.name}-$phase.png').writeAsBytes(bytes!.buffer.asUint8List());
          });
        }
        await shot('history');
        double distance() => work ? p.extentAfter : p.extentBefore;
        final start = distance();
        await tester.tap(button);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(distance(), inExclusiveRange(0, start));
        await shot('glide');
        await pumpFrames(tester);
        expect(distance(), lessThan(1));
        await shot('latest');
        void append(String text) => live.emit(_state(running: true, items: [
          ...items,
          sample.user(21, '最后帮我整理一份行程吧。'),
          sample.assistant(22, text, rowKey: 'live', streaming: true),
        ]));
        const startText = '下午四点从公园出发，沿海岸向西骑行。';
        append(startText);
        await pumpFrames(tester);
        append('$startText到灯塔时，留半小时看日落。');
        await tester.pump();
        for (var frame = 0; frame < 8; frame++) {
          await tester.pump(const Duration(milliseconds: 16));
        }
        await shot('stream');
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
      });
    }
  }
  test('four-character phase vocabulary follows exact native active tool and reply evidence', () {
    final at=DateTime(2026,12,29);
    final human=UserChatItem(seq:1,time:at,text:'合成请求',images:const[],files:const[]);
    final turn=TurnTrace(turn:1,startSeq:0,start:at,spans:const[]);
    ChatState state(List<ChatItem> items,{bool running=true}) => ChatState(
      loading:false,connection:DshConnectionState.connected,running:running,items:items,turns:[turn]);
    MuseLiveHint? hint(ChatState s,{bool compacting=false}) => museLiveHint(s,
      compacting:compacting,activity:museReplyActivity(s),connected:true);
    for(final h in MuseLiveHint.values) {
      expect(museLiveHintLabel(appL10n,h).runes.length,4,reason:h.name);
    }
    expect(hint(state([human])),MuseLiveHint.awaitingReply);
    for(final (name, expected) in [
      ('memos_search',MuseLiveHint.memory),('zy_search',MuseLiveHint.search),
      ('subagent',MuseLiveHint.task),('unknown_command',MuseLiveHint.tool),
    ]) {
      final tool=ToolChatItem(callId:'tool',name:name,arguments:'NEVER RENDER ARGS',
        status:ToolStatus.running,seq:2,callSeq:2);
      expect(hint(state([human,tool])),expected);
      expect(hint(state([human,tool]),compacting:true),MuseLiveHint.compacting);
    }
    const draft=ToolChatItem(callId:'tool1',name:'memos_search',arguments:'{}',
      status:ToolStatus.streaming,draftTurn:1,draftStartedAfterSeq:1);
    expect(hint(state([human,draft])),MuseLiveHint.preparingTool);
    expect(hint(state([human],running:false)),isNull);
  });

  testWidgets('latest native message is delivered until matching durable read; pending and attachment rows stay honest',(tester) async {
    final peer=_Peer(), t=DateTime(2026,12,29);
    final transcript=ChatTranscript();
    final pending=PendingPrompt(requestId:'req-owner',text:'合成消息',time:t);
    final chat=_Chat(_state(pending:[pending]))..events=transcript.events;
    final capture=GlobalKey();
    await _open(tester,peer,chat,capture:capture,small:true);
    final label=find.byKey(const ValueKey('muse-latest-read-status'));
    expect(find.descendant(of:label,matching:find.text('发送中')),findsOneWidget);
    void append(String type,int seq,Map<String,Object?> data) => transcript.apply(parseFollowFrame(_chat,{
      'type':'event','event':{'seq':seq,'time':t.millisecondsSinceEpoch+seq,'type':type,'data':data},
    }));
    void emit({List<PendingPrompt> pending=const []}) => chat.emit(_state(items:transcript.items,pending:pending));
    append('user/message',1,{'id':'owner-id','role':'user','source':{'kind':'user','rpcId':'req-owner'},
      'content':[{'type':'text','text':'合成消息'}]});
    emit(); await tester.pump();
    expect(find.descendant(of:label,matching:find.text('已送达')),findsOneWidget);
    final bubble=find.text('合成消息'), composer=find.byType(Composer);
    final b=tester.getRect(bubble), c=tester.getRect(composer), l0=tester.getRect(label);
    append(museReadReceiptType,2,{'v':1,'sessionId':'other-session','messageIds':['owner-id'],'turn':1,'step':1});
    emit(); await tester.pump();
    expect(find.descendant(of:label,matching:find.text('已送达')),findsOneWidget);
    append(museReadReceiptType,3,{'v':1,'sessionId':_chat,'messageIds':['owner-id'],'turn':1,'step':1});
    emit(); await tester.pump();
    expect(find.descendant(of:label,matching:find.text('已读')),findsOneWidget);
    expect(tester.getRect(bubble),b);
    expect(tester.getRect(composer),c);
    expect(tester.getRect(label),l0);
    expect(tester.getRect(label).top,greaterThan(tester.getRect(bubble).bottom));
    emit(pending:[PendingPrompt(requestId:'next',text:'下一个请求',time:t,mode:SendMode.queue)]);
    await tester.pump();
    expect(find.descendant(of:label,matching:find.text('排队中')),findsOneWidget);
    expect(find.text('已读'),findsNothing);
    emit(pending:[PendingPrompt(requestId:'next',text:'下一个请求',time:t,failureSeq:6)]);
    await tester.pump();
    expect(find.descendant(of:label,matching:find.text('未送达')),findsOneWidget);
    // A native attachment only row has no bubble; the same status is under
    // the attachment group, not dependent on textual content.
    final attach=UserChatItem(seq:5,time:t,text:'',images:const[],files:const[FileAttachment(name:'synthetic.txt',attachmentId:'f1')],messageId:'attachment');
    chat.emit(_state(items:[...transcript.items,attach]));
    await tester.pump();
    expect(find.text('synthetic.txt'),findsWidgets);
    expect(find.descendant(of:label,matching:find.text('已送达')),findsOneWidget);
    expect(tester.getRect(label).top,greaterThan(tester.getRect(find.text('synthetic.txt').first).bottom));
    expect(tester.takeException(),isNull);
    final out=Platform.environment['MUSE_SHIMMER_SCREENSHOTS'];
    if(out!=null) {
      emit(); await tester.pump();
      final boundary=capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final bytes=await tester.runAsync(() async {
        final image=await boundary.toImage(pixelRatio:2);
        final data=await image.toByteData(format:ui.ImageByteFormat.png); image.dispose();return data!;
      });
      File('$out/chat-read-status.png').writeAsBytesSync(bytes!.buffer.asUint8List());
    }
    await tester.pumpWidget(const SizedBox.shrink()); await tester.pump();
  });

  for (final brightness in Brightness.values) {
    testWidgets('real compaction pulse gives one centered shimmer without footer/history movement: ${brightness.name}', (tester) async {
      final peer = _Peer();
      final at = DateTime(2026, 12, 29, 12, 30);
      final human = UserChatItem(seq:1,time:at,text:'合成聊天内容',images:const[],files:const[]);
      final chat = _Chat(_state(items:[human]));
      final capture = GlobalKey();
      final container = await _open(tester, peer, chat, capture:capture, brightness:brightness, small:true, shimmer:true);
      final pulse = container.read(runPulseProvider(_chat));
      final composer = find.byType(Composer);
      final message = find.text('合成聊天内容');
      final compact = find.byKey(const ValueKey('muse-context-compacting'));
      final typing = find.byKey(const ValueKey('muse-reply-typing'));
      final streaming = find.byKey(const ValueKey('muse-reply-streaming'));
      final outlet = find.byKey(const ValueKey('muse-reply-outlet'));
      final initial = tester.getRect(composer);
      final outletInitial = tester.getSize(outlet);
      expect(compact,findsNothing);
      void event(String type,int seq,{Map<String,Object?> data=const {}}) =>
        pulse.observe(SessionLogEvent.fromJson({'seq':seq,'time':at.millisecondsSinceEpoch+seq,'type':type,'data':data}));
      void geometry(Finder f) {
        final c = tester.getRect(composer), h = tester.getRect(f);
        expect(h.center.dx,closeTo(c.center.dx,1));
        expect(h.bottom,lessThanOrEqualTo(c.top));
        expect(c.top-h.bottom,inInclusiveRange(0,36));
        expect(tester.getSize(outlet),outletInitial);
      }
      Future<void> screenshot(String name) async {
        final out=Platform.environment['MUSE_SHIMMER_SCREENSHOTS'];
        if(out==null) return;
        final boundary=capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final data=await tester.runAsync(() async {
          final image=await boundary.toImage(pixelRatio:2);
          final bytes=await image.toByteData(format:ui.ImageByteFormat.png);
          image.dispose();
          return bytes!;
        });
        Directory(out).createSync(recursive:true);
        File('$out/$name-${brightness.name}.png').writeAsBytesSync(data!.buffer.asUint8List());
      }
      chat.emit(_state(items:[human],pending:[PendingPrompt(requestId:'explicit',text:'合成请求',time:at)]));
      await tester.pump();
      expect(typing,findsOneWidget);
      geometry(typing);
      expect(tester.getRect(composer),initial);
      final messageBeforeCompaction = tester.getRect(message);
      event('compaction/start',2,data:{'trigger':'auto'});
      await tester.pump();
      expect(compact,findsOneWidget);
      expect(typing,findsNothing);
      expect(streaming,findsNothing);
      geometry(compact);
      expect(tester.getRect(composer),initial);
      expect(tester.getRect(message),messageBeforeCompaction);
      expect(find.descendant(of:compact,matching:find.byType(TextShimmer)),findsOneWidget);
      await tester.pump(const Duration(milliseconds:300));
      await tester.pump(const Duration(milliseconds:600));
      expect(find.descendant(of:compact,matching:find.byType(ShaderMask)),findsOneWidget);
      await screenshot('context-compacting');

      // Keyboard/caret layout follows the existing footer, not this overlay.
      tester.view.viewInsets=const FakeViewPadding(bottom:600);
      await tester.pump();
      geometry(compact);
      final keyboardComposer=tester.getRect(composer);
      expect(keyboardComposer.bottom,lessThan(initial.bottom));
      await screenshot('context-keyboard');
      // Shutting off animations preserves the current real status.
      tester.platformDispatcher.accessibilityFeaturesTestValue=const FakeAccessibilityFeatures(disableAnimations:true);
      addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      await tester.pump();
      expect(compact,findsOneWidget);
      expect(find.descendant(of:compact,matching:find.byType(ShaderMask)),findsNothing);
      tester.platformDispatcher.accessibilityFeaturesTestValue=const FakeAccessibilityFeatures();
      await tester.pump();
      event('compaction/end',3,data:{'ok':true});
      await tester.pump();
      expect(compact,findsNothing);
      expect(typing,findsOneWidget);
      geometry(typing);
      expect(tester.getRect(composer),keyboardComposer);
      await screenshot('context-reply');
      // A native reply currently streaming is still 'replying'; no duplicate
      // three-dot status. The actual user content remains visible.
      final turn=TurnTrace(turn:2,startSeq:4,start:at,spans:const[]);
      final current=UserChatItem(seq:5,time:at,text:'第二条合成内容',images:const[],files:const[]);
      const draft=AssistantChatItem(id:'d-true',text:'正在流出的合成回复',reasoning:'',streaming:true,draftTurn:2,draftStartedAfterSeq:5);
      chat.emit(ChatState(loading:false,connection:DshConnectionState.connected,
        items:[human,current,draft],running:true,turns:[turn]));
      await tester.pump();
      expect(typing,findsNothing);
      expect(streaming,findsOneWidget);
      geometry(streaming);
      expect(find.text('正在流出的合成回复'),findsOneWidget);
      await tester.pump(const Duration(milliseconds:300));
      await tester.pump(const Duration(milliseconds:450));
      await screenshot('context-streaming-reply');
      // A disconnected or syncing follow cannot advertise stale compaction.
      event('compaction/start',6,data:{'trigger':'auto'});
      await tester.pump();
      expect(compact,findsOneWidget);
      expect(streaming,findsNothing);
      chat.emit(chat.state.copyWith(syncing:true));
      await tester.pump();
      expect(compact,findsNothing);
      expect(streaming,findsNothing);
      chat.emit(chat.state.copyWith(syncing:false));
      await tester.pump();
      expect(compact,findsOneWidget); // authoritative baseline restored
      event('compaction/end',7,data:{'ok':false});
      await tester.pump();
      expect(compact,findsNothing);
      expect(streaming,findsOneWidget);
      chat.emit(_state(items:[human,current]));
      await tester.pump();
      expect(compact,findsNothing);
      expect(streaming,findsNothing);
      expect(typing,findsNothing);
      expect(tester.takeException(),isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    });
  }

  for(final view in [(const Size(640,1136),2.0), (const Size(780,1688),2.0), (const Size(945,2048),3.0)]) {
    testWidgets('composer status wraps with sync and reply; geometry ${view.$1}', (tester) async {
      final peer=_Peer();
      final at=DateTime(2026,12,29,12);
      final human=UserChatItem(seq:1,time:at,text:'合成历史',images:const[],files:const[]);
      final chat=_Chat(_state(items:[human],pending:[PendingPrompt(requestId:'next',text:'合成请求',time:at)]));
      final capture=GlobalKey();
      final container=await _open(tester,peer,chat,small:false,capture:capture,withPet:true);
      await container.read(petPrefsProvider.notifier).setSize(PetSize.custom);
      await container.read(petPrefsProvider.notifier).setCustomHeight(54);
      await tester.pump();
      tester.view.devicePixelRatio=view.$2;
      tester.view.physicalSize=view.$1;
      final safe=FakeViewPadding(top:59*view.$2,bottom:34*view.$2);
      tester.view.padding=safe;
      tester.view.viewPadding=safe;
      await tester.pump();
      final composer=find.byType(Composer), m=find.text('合成历史');
      final c0=tester.getRect(composer), m0=tester.getRect(m);
      final progress=find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSync));
      final retry=find.text(appL10n.stateChatSyncRetry);
      expect(find.byKey(const ValueKey('muse-reply-typing')),findsOneWidget);
      chat.emit(chat.state.copyWith(loadingOlder:true));
      await tester.pump();
      await tester.pump(const Duration(milliseconds:450));
      expect(progress,findsOneWidget);
      expect(find.byKey(const ValueKey('muse-reply-typing')),findsOneWidget);
      final hint=find.byKey(const ValueKey('muse-composer-status'));
      final h=tester.getRect(hint);
      expect(h.bottom,lessThanOrEqualTo(c0.top));
      expect(h.center.dx,closeTo(c0.center.dx,1));
      expect(tester.getRect(composer),c0);
      expect(tester.getRect(m),m0);
      expect(find.descendant(of:find.byType(HomePetBar),matching:find.byType(SessionSyncHint)),findsNothing);
      final pet=find.byKey(const ValueKey('pet-body'));
      expect(pet,findsOneWidget);
      expect(tester.getRect(pet).overlaps(h),isFalse);
      final sprite=tester.widget<PetSprite>(find.byType(PetSprite));
      expect(sprite.pack.contentBox.height*sprite.scale,closeTo(54,1));
      final out=Platform.environment['MUSE_SHIMMER_SCREENSHOTS'];
      if(out!=null){
        final box=capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final data=await tester.runAsync(() async {
          final image=await box.toImage(pixelRatio:view.$2);
          final bytes=await image.toByteData(format:ui.ImageByteFormat.png);image.dispose();return bytes!;
        });
        File('$out/context-pet-sync-${view.$1.width.toInt()}.png').writeAsBytesSync(data!.buffer.asUint8List());
      }
      await tester.pump(const Duration(seconds:5));
      expect(retry,findsOneWidget);
      expect(retry.hitTestable(),findsOneWidget);
      expect(tester.getRect(composer),c0);
      tester.view.viewInsets=FakeViewPadding(bottom:300*view.$2);
      await tester.pump();
      final kb=tester.getRect(composer);
      expect(kb.bottom,lessThan(c0.bottom));
      expect(tester.getRect(hint).bottom,lessThanOrEqualTo(kb.top));
      expect(tester.getRect(pet).overlaps(tester.getRect(hint)),isFalse);
      expect(retry.hitTestable(),findsOneWidget);
      if(out!=null){
        final box=capture.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final data=await tester.runAsync(() async {
          final image=await box.toImage(pixelRatio:view.$2);
          final bytes=await image.toByteData(format:ui.ImageByteFormat.png);image.dispose();return bytes!;
        });
        File('$out/context-pet-keyboard-${view.$1.width.toInt()}.png').writeAsBytesSync(data!.buffer.asUint8List());
      }
      chat.emit(chat.state.copyWith(loadingOlder:false,syncing:true));
      await tester.pump();
      expect(find.byKey(const ValueKey('muse-reply-typing')),findsNothing);
      chat.emit(chat.state.copyWith(syncing:false));
      await tester.pump();
      expect(progress,findsNothing);
      expect(find.byKey(const ValueKey('muse-reply-typing')),findsOneWidget);
      expect(tester.getRect(composer),kb);
      expect(tester.takeException(),isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    });
  }

  testWidgets('native Chat shows shared delayed sync without moving history/composer; small dark', (tester) async {
    final peer=_Peer();
    final chat=_Chat(_state(items:[
      UserChatItem(seq:1,time:DateTime(2026),text:'实际聊天历史',images:const[],files:const[]),
    ]));
    final capture=GlobalKey();
    await _open(tester,peer,chat,capture:capture,brightness:Brightness.dark,small:true);
    final composer = find.byType(Composer), message=find.text('实际聊天历史');
    final base= tester.getRect(composer), item=tester.getRect(message);
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSync)),findsNothing);
    // Stream generation is not synchronization.
    chat.emit(_state(items:chat.state.items,running:true));
    await tester.pump(const Duration(milliseconds:600));
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSync)),findsNothing);
    chat.emit(_state(items:chat.state.items).copyWith(syncing:true));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:100));
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSync)),findsNothing);
    await tester.pump(const Duration(milliseconds:400));
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSync)),findsOneWidget);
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
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSyncInterrupted)),findsOneWidget);
    expect(find.byTooltip('实际同步错误'),findsOneWidget);
    expect(tester.getRect(composer),base);
    expect(tester.getRect(message),item);
    chat.emit(chat.state.copyWith(streamLost:false,clearSyncError:true,clearError:true));
    await tester.pump();
    expect(find.descendant(of:find.byType(SessionSyncHint),matching:find.text(appL10n.museStatusSyncInterrupted)),findsNothing);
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

  testWidgets('idle resume waits for a frame, syncs once and keeps the draft', (tester) async {
    final peer = _Peer();
    await _open(tester, peer, _Chat(_state()));
    await tester.enterText(find.byType(TextField), '保留草稿');
    await tester.pump();
    final before = peer.lists;
    for (final state in const [
      AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused,
      AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    expect(peer.lists, before);
    await _settle(tester);
    await tester.pump(const Duration(seconds: 4));
    await pumpFrames(tester);
    expect(peer.lists - before, 1);
    expect(peer.taskWrites, 0);
    expect(find.text('保留草稿'), findsOneWidget);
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
