import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/notify_state.dart' show nativeChatSurfaceProvider, viewedChatProvider;
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:dsh_app/ui/theme/app_icons.dart';
import 'package:dsh_app/ui/companion/muse_message_presentation.dart';
import 'package:flutter/rendering.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

const _chatSession = 'chat-0';
const _taskId = 'muse-TestTask0000000001';
const _requestId = 'chatreq-12345678';
const _goal = '帮我整理一下项目结构';
final _hostKey = jsonEncode([HostRef.local.kind.name, HostRef.local.id]);

Map<String, dynamic> _task({
  required String requestId,
  String status = 'completed',
  String? summary = 'done summary',
  Object? workCreated = true,
}) => {
  'taskId': _taskId,
  'requestId': requestId,
  'chat': {'sessionId': _chatSession},
  'goal': _goal,
  'status': status,
  'outcome': status == 'completed' ? 'completed' : null,
  'pendingInput': [],
  'work': {'sessionId': 'session-abc', 'link': 'dsh-work://session/session-abc', 'created': workCreated},
  'receipt': summary == null ? null : {'summary': summary, 'seq': 2, 'at': 1},
};

Map<String, dynamic> _controlTask({
  String requestId = _requestId,
  String status = 'completed',
  String? summary = 'done summary',
  bool nativeRunning = false,
  int? nativeTurn = 4,
  int? nativeEndSeq,
  String review = 'waiting',
}) => {
  ..._task(requestId: requestId, status: status, summary: summary),
  'control': {
    'mode': 'analysis',
    'source': 'zhiyao',
    'selection': {'provider': 'fixture', 'model': 'small', 'reasoningEffort': 'low'},
    'supplementAccepted': false,
    'review': review,
    'reviewId': 'notice-1',
  },
  'native': {
    'active': true,
    'running': nativeRunning,
    'queued': false,
    'cursor': null,
    'turn': nativeTurn,
    'endSeq': nativeEndSeq,
    'anchorSeq': 5,
  },
};

class _ReceiptSender extends FakeChatController {
  _ReceiptSender():super(_chatSession,_chatState());
  @override
  final List<SessionLogEvent> events = <SessionLogEvent>[];
  void receipt(int seq,String chat,String review,String text) {
    events.add(SessionLogEvent.fromJson({
      'seq':seq,'time':1000,'type':'plugin:dsh-go-bridge/task-receipt',
      'data':{'v':1,'kind':'task-receipt','reviewId':review,'taskId':_taskId,'chatSessionId':chat,
        'reviewMode':'receipt','state':'completed','verified':false,'summary':text}
    }));
    emit(_chatState());
  }
}

class _CoreBRoute extends HostModelRoute {
  final posts = <Map<String, dynamic>>[];
  final gets = <String>[];
  final lists = <Uri>[];
  final tasks = <Map<String, dynamic>>[];
  final cancels = <String>[];
  List<String> capabilities = const ['muse-tasks'];
  Object? responseWorkCreated = true;
  bool failCapabilities = false;
  bool chatPresetAvailable = true;

  ({int status, String contentType, Stream<List<int>> body}) _json(Object value, {int status = 200}) => (
    status: status,
    contentType: 'application/json',
    body: Stream.value(utf8.encode(jsonEncode(value))),
  );

  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method,
    Uri uri,
    MemoryRow? body,
  ) {
    if (method == 'POST' && uri.path.startsWith('/api/')) {
      final rpcId = body?['rpcId'] as String?;
      final name = body?['method'] as String?;
      final args = ((body?['payload'] as Map?)?['args'] as Map?) ?? const {};
      Map<String, Object?> ok(Object? value) => {
        'type': 'server-response',
        'rpcId': rpcId,
        'result': {'ok': true, 'value': value},
      };
      if (name == 'agentPresets/list') {
        return _json(ok({
          'presets': [
            if (chatPresetAvailable) {'id': 'dsh-go-companion'},
          ],
        }));
      }
      if (name == 'session/create') {
        final request = args['request'] as Map?;
        return _json(ok({'sessionId': _chatSession, 'agentPreset': request?['agentPreset']}));
      }
      if (name == 'session/projections') {
        return _json(ok({'asOfSeq': 0, 'values': {'agentPreset': 'dsh-go-companion'}}));
      }
      if (name == 'session/cancel') {
        final request = args['request'] as Map?;
        cancels.add(request?['sessionId'] as String? ?? '');
        return _json(ok({'accepted': true}));
      }
    }
    if (method == 'GET' && uri.path == '/dsh-go/v1/capabilities') {
      if (failCapabilities) return _json({'error': 'unavailable'}, status: 500);
      return _json({'v': 1, 'bridge': '0.4.0', 'capabilities': capabilities});
    }
    if (method == 'POST' && uri.path == '/dsh-go/v1/muse/tasks') {
      final request = Map<String, dynamic>.from(body ?? const {});
      posts.add(request);
      return _json({
        'v': 1,
        'task': _task(
          requestId: request['requestId'] as String,
          status: 'running',
          summary: null,
          workCreated: responseWorkCreated,
        ),
      },
        status: 201);
    }
    if (method == 'GET' && uri.path == '/dsh-go/v1/muse/tasks/$_taskId') {
      gets.add(uri.path);
      return _json({
        'v': 1,
        'task': tasks.isEmpty ? _task(requestId: _requestId, workCreated: responseWorkCreated) : tasks.first,
      });
    }
    if (method == 'GET' && uri.path == '/dsh-go/v1/muse/tasks') {
      lists.add(uri);
      return _json({'v': 1, 'tasks': tasks});
    }
    return super.answerUri(method, uri, body);
  }
}

Future<void> _open(
  WidgetTester tester,
  _CoreBRoute route,
  FakeChatController sender,
  ValueNotifier<(CompanionDrawerAction, int)> action,
  {Map<String, FakeChatController>? chats, GlobalKey? capture, Brightness brightness = Brightness.light}
) async {
  final client = DshClient(hostModelConnection(route));
  addTearDown(client.close);
  await tester.pumpWidget(
    RepaintBoundary(key: capture, child: testApp(
      Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
      brightness: brightness,
      overrides: [
        settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
        activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
        petOverlayBridgeProvider.overrideWith((ref) {}),
        petSignalsProvider.overrideWith((ref) => PetSignals(lastInteraction: DateTime(2026))),
        currentSessionProvider.overrideWith(() => FixedSession('project-A')),
        chatProvider.overrideWith2((id) => chats?[id] ?? sender),
      ],
    )),
  );
  await pumpFrames(tester);
}

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester);
  await tester.pump(const Duration(milliseconds: 500));
  await pumpFrames(tester);
  await tester.pump(const Duration(seconds: 1));
  await pumpFrames(tester);
}

ChatState _chatState({
  bool running = false,
  List<ChatItem> items = const [],
  List<PendingPrompt> pending = const [],
  List<TurnTrace> turns = const [],
}) => ChatState(
  loading: false,
  connection: DshConnectionState.connected,
  running: running,
  items: items,
  pending: pending,
  turns: turns,
);

TurnTrace _turn(int turn) => TurnTrace(
  turn: turn,
  startSeq: 0,
  start: DateTime(2026),
  spans: const [],
);

void main() {
  test('current native turn excludes old/unscoped drafts and autonomous Work', () {
    final at = DateTime(2026,12,29,9);
    const unscoped = AssistantChatItem(id:'d-unknown', text:'old reply', reasoning:'');
    const oldTool = ToolChatItem(callId:'stale',name:'inspect',arguments:'{}',status:ToolStatus.running,draftTurn:1,draftStartedAfterSeq:5);
    final human=UserChatItem(seq:11,time:at,text:'current',images:const [],files:const []);
    final turn=TurnTrace(turn:2,startSeq:10,start:at,spans:const []);
    ChatState state(List<ChatItem> rows) => _chatState(running:true,items:rows,turns:[turn]);
    expect(museReplyActivity(state([human,unscoped,oldTool])),MuseReplyActivity.typing);
    final live=const AssistantChatItem(id:'d-current',text:'new reply',reasoning:'',streaming:true,draftTurn:2,draftStartedAfterSeq:11);
    expect(museReplyActivity(state([human,live])),MuseReplyActivity.none);
    const tool=ToolChatItem(callId:'current',name:'inspect',arguments:'{}',status:ToolStatus.running,draftTurn:2,draftStartedAfterSeq:11);
    expect(museReplyActivity(state([human,live,tool])),MuseReplyActivity.processing);
    const done=ToolChatItem(callId:'current',name:'inspect',arguments:'{}',status:ToolStatus.succeeded,seq:13,callSeq:12);
    expect(museReplyActivity(state([human,live,done])),MuseReplyActivity.none);
    expect(museReplyActivity(state([unscoped,oldTool])),MuseReplyActivity.none);
    expect(museReplyActivity(_chatState(pending:[PendingPrompt(requestId:'auto',text:'internal',time:at,sourceKind:'tool-jobs')])),MuseReplyActivity.none);
  });

  testWidgets('real transcript pending, tools, first reply, disconnect, cancel and stable times', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey':_chatSession});
    final route = _CoreBRoute()..capabilities = const ['muse-tasks', 'zy-control-v1'];
    final transcript = ChatTranscript();
    final yesterday = DateTime(2026,12,28,21,10);
    final today = DateTime.now();
    final t = DateTime(today.year,today.month,today.day,9,31);
    SessionLogEvent event(int seq, DateTime? time, String type, Map<String,Object?> data) => SessionLogEvent.fromJson({
      'seq':seq, if(time != null) 'time': time.millisecondsSinceEpoch, 'type':type, 'data':data,
    });
    Map<String,Object?> user(String id,String text) => {
      'id':id,'role':'user','content':[{'type':'text','text':text}], 'source':{'kind':'user','rpcId':'req-$id'},
    };
    Map<String,Object?> assistant(int turn,String text) => {
      'turn':turn,'step':turn == 2 ? 2 : 1,'message':{'role':'assistant','id':'answer-$turn','source':{'kind':'model','model':'synthetic'},'content':[{'type':'text','text':text}]}
    };
    transcript.apply(event(1,yesterday,'turn/start',{'turn':1}));
    transcript.apply(event(2,yesterday,'user/message',user('old','昨天的合成消息')));
    transcript.apply(event(3,yesterday.add(const Duration(seconds:20)),'assistant/message',assistant(1,'已经记录。')));
    transcript.apply(event(4,yesterday.add(const Duration(seconds:21)),'turn/end',{'turn':1,'reason':{'kind':'completed'}}));
    final sender = FakeChatController(_chatSession,_chatState(items:transcript.items,turns:transcript.turns));
    final action = ValueNotifier((CompanionDrawerAction.newChat,0));
    final boundary = GlobalKey();
    await _open(tester,route,sender,action,capture: boundary,brightness:Brightness.dark);
    await _settle(tester);
    final composer = find.byKey(const ValueKey('companion-composer'));
    final original = tester.getRect(composer);
    Finder activity(String kind) => find.byKey(ValueKey('muse-reply-$kind'));
    Future<void> screenshot(String filename) async {
      final out = Platform.environment['MUSE_CHAT_SCREENSHOTS'];
      if(out==null)return;
      final box = tester.renderObject<RenderRepaintBoundary>(find.byKey(boundary));
      await tester.runAsync(() async {
        final image = await box.toImage(pixelRatio:2);
        final png = await image.toByteData(format:ui.ImageByteFormat.png);
        Directory(out).createSync(recursive:true);
        File('$out/$filename.png').writeAsBytesSync(png!.buffer.asUint8List());
        image.dispose();
      });
    }
    void emit({List<PendingPrompt> pending=const [], DshConnectionState connection=DshConnectionState.connected, bool streamLost=false, bool syncing=false, bool stopping=false}) {
      sender.emit(ChatState(loading:false,connection:connection,running:transcript.running,items:transcript.items,turns:transcript.turns,pending:pending,streamLost:streamLost,syncing:syncing,stopping:stopping));
    }
    expect(find.text(museTimeLabel(yesterday,now:today)),findsOneWidget);
    expect(find.byKey(const ValueKey('muse-session')), findsNothing); // Production control path.
    expect(activity('typing'),findsNothing);
    emit(pending:[PendingPrompt(requestId:'new',text:'帮我处理这份合成资料',time:DateTime.now())]);
    await tester.pump(); await tester.pump(const Duration(milliseconds:200));
    expect(activity('typing'),findsOneWidget);
    expect(tester.getRect(composer),original);
    await screenshot('chat-typing');
    transcript.apply(event(5,t,'turn/start',{'turn':2}));
    transcript.apply(event(6,t,'user/message',user('new','帮我处理这份合成资料')));
    emit(); await tester.pump();
    expect(activity('typing'),findsOneWidget);
    expect(find.text(museTimeLabel(t,now:today)),findsOneWidget);
    final outlet = find.byKey(const ValueKey('muse-reply-outlet'));
    final outletHeight = tester.getSize(outlet).height;
    transcript.apply(event(7,t.add(const Duration(seconds:1)),'tool/call',{'turn':2,'step':1,'callId':'synthetic','name':'inspect','arguments':'{}'}));
    emit(); await tester.pump();
    expect(activity('typing'),findsNothing);
    expect(activity('processing'),findsOneWidget);
    expect(tester.getSize(outlet).height,outletHeight);
    expect(tester.getRect(composer),original);
    await tester.pump(const Duration(milliseconds:300));
    expect(find.byIcon(AppIcons.stopGenerating), findsOneWidget);
    await screenshot('chat-processing');
    transcript.apply(event(8,t.add(const Duration(seconds:2)),'tool/result',{'turn':2,'step':1,'message':{'role':'tool','source':{'kind':'tool','callId':'synthetic'},'toolCallId':'synthetic','content':[{'type':'text','text':'done'}],'id':'result'}}));
    transcript.apply(const AssistantStreamStarted('reply',1,turn:2,step:2,startedAfterSeq:8));
    transcript.apply(AssistantChunkEvent('reply',2,index:0,time:t.add(const Duration(seconds:3)),chunk:const TextDeltaChunk(0,' ')));
    emit(); await tester.pump();
    expect(activity('processing'),findsOneWidget);
    transcript.apply(AssistantChunkEvent('reply',3,index:1,time:t.add(const Duration(seconds:4)),chunk:const TextDeltaChunk(0,'这是实际回复的第一个片段。')));
    emit(); await tester.pump();
    expect(activity('typing'),findsNothing);
    expect(activity('processing'),findsNothing);
    expect(tester.getSize(outlet).height,outletHeight);
    expect(tester.getRect(composer),original);
    await screenshot('chat-first-fragment');
    transcript.apply(event(9,t.add(const Duration(seconds:6)),'assistant/message',assistant(2,'这是已经保存的合成回复。')));
    transcript.apply(event(10,t.add(const Duration(seconds:7)),'turn/end',{'turn':2,'reason':{'kind':'completed'}}));
    // Durable unsupported/absent time never becomes the phone's current time.
    transcript.apply(event(11,null,'assistant/message',assistant(3,'没有宿主时间的历史消息')));
    emit(); await tester.pump();
    expect(activity('typing'),findsNothing);
    final missing = tester.widget<MuseMessage>(find.byWidgetPredicate((w)=>w is MuseMessage && w.text=='没有宿主时间的历史消息'));
    expect(missing.time,isNull);
    final saved = tester.widget<MuseMessage>(find.byWidgetPredicate((w)=>w is MuseMessage && w.text=='这是已经保存的合成回复。'));
    expect(saved.time?.millisecondsSinceEpoch,t.add(const Duration(seconds:6)).millisecondsSinceEpoch);
    await screenshot('chat-complete-time');
    transcript.apply(event(12,t.add(const Duration(minutes:20)),'turn/start',{'turn':4}));
    transcript.apply(event(13,t.add(const Duration(minutes:20)),'user/message',user('next','再试一个合成任务')));
    emit(); await tester.pump();
    expect(activity('typing'),findsOneWidget);
    emit(connection:DshConnectionState.reconnecting,streamLost:true,syncing:true); await tester.pump();
    expect(activity('typing'),findsNothing);
    await screenshot('chat-disconnect');
    emit(syncing:true); await tester.pump(); expect(activity('typing'),findsNothing);
    emit(); await tester.pump(); expect(activity('typing'),findsOneWidget);
    await tester.pump(const Duration(milliseconds:300));
    expect(find.byIcon(AppIcons.stopGenerating), findsOneWidget);
    await tester.tap(find.byIcon(AppIcons.stopGenerating));
    await _settle(tester);
    expect(route.cancels, contains(_chatSession));
    expect(activity('typing'),findsNothing);
    emit(connection:DshConnectionState.reconnecting,streamLost:true,syncing:true); await tester.pump();
    emit(); await tester.pump();
    expect(activity('typing'),findsNothing,reason:'cancelled turn does not regain typing on reconnect');
    await screenshot('chat-cancel');
    transcript.apply(event(14,t.add(const Duration(minutes:20,seconds:3)),'turn/end',{'turn':4,'reason':{'kind':'aborted'}}));
    emit(); await tester.pump();
    expect(activity('typing'),findsNothing);
    expect(tester.getRect(composer),original);
    expect(tester.takeException(),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds:1));
  });

  testWidgets('native Muse registers restored Chat for notifications and never borrows Work id', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey':_chatSession});
    final route=_CoreBRoute();
    final sender=FakeChatController(_chatSession,_chatState());
    final action=ValueNotifier((CompanionDrawerAction.newChat,0));
    await _open(tester,route,sender,action);
    await _settle(tester);
    final c=ProviderScope.containerOf(tester.element(find.byType(MuseChat)));
    expect(c.read(currentSessionProvider),'project-A');
    expect(c.read(nativeChatSurfaceProvider)?.sessionId,_chatSession);
    expect(c.read(viewedChatProvider),(host:HostRef.local,sessionId:_chatSession));
    action.value=(CompanionDrawerAction.newChat,1);
    await _settle(tester);
    expect(c.read(nativeChatSurfaceProvider)?.sessionId,isNull);
    expect(c.read(viewedChatProvider),isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('natural-language Work offer confirms and submits to the DSH task bridge', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final route = _CoreBRoute();
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);

    await tester.enterText(find.byType(TextField), _goal);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);
    await tester.tap(find.byKey(const ValueKey('muse-confirm')));
    await _settle(tester);

    expect(route.posts, hasLength(1));
    expect(route.posts.single['goal'], _goal);
    expect((route.posts.single['chat'] as Map)['sessionId'], _chatSession);
    expect(route.posts.single['work'], isEmpty);
    expect(sender.sent, isEmpty);
    final origins = ProviderScope.containerOf(tester.element(find.byType(MuseChat))).read(workSessionOriginsProvider);
    expect(origins['session-abc']?.source, WorkSessionSource.zhiyao);
    expect(origins['session-abc']?.chatSessionId, _chatSession);
    expect(origins['session-abc']?.taskId, _taskId);
    expect(route.gets, isNotEmpty);
    expect(find.text('done summary'), findsOneWidget);
    route.tasks.add(_task(requestId: route.posts.single['requestId'] as String, summary: 'updated receipt'));
    await tester.enterText(find.byType(TextField), '查到没？');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);
    expect(route.lists.last.queryParameters['limit'], '1');
    expect(route.gets.last, '/dsh-go/v1/muse/tasks/$_taskId');
    expect(find.text('updated receipt'), findsOneWidget);
    expect(route.posts, hasLength(1));
    expect(sender.sent, isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a task the Host already accepted comes back after reopen with the same taskId', (tester) async {
    usePhoneView(tester);
    final pendingKey = 'muse.work.pending.v1.$_hostKey';
    SharedPreferences.setMockInitialValues({
      'muse.chat.session.v1.$_hostKey': _chatSession,
      pendingKey: jsonEncode({'requestId': _requestId, 'goal': _goal}),
    });
    final route = _CoreBRoute()..tasks.add(_task(requestId: _requestId, summary: 'recovered summary'));
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);

    expect(route.lists, isNotEmpty);
    expect(route.posts, isEmpty);
    expect(find.text('recovered summary'), findsOneWidget);
    expect(find.textContaining(_taskId), findsNothing);
    await tester.tap(find.byKey(const ValueKey('muse-task-details')));
    await tester.pumpAndSettle();
    expect(find.textContaining(_taskId), findsOneWidget);
    Navigator.of(tester.element(find.byType(AlertDialog))).pop();
    await tester.pumpAndSettle();
    // The confirmed request id is spent: a later confirmation is a new task.
    expect((await SharedPreferences.getInstance()).getString(pendingKey), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('reopened task card refreshes from running to completed and keeps raw ids in details', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({
      'muse.chat.session.v1.$_hostKey': _chatSession,
    });
    final route = _CoreBRoute()..tasks.add(_task(requestId: _requestId, status: 'running', summary: null));
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);

    expect(find.text('工作进行中'), findsOneWidget);
    expect(find.textContaining(_taskId), findsNothing);
    route.tasks[0] = _task(requestId: _requestId, status: 'completed', summary: 'finished later');
    await tester.pump(const Duration(seconds: 2));
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    expect(find.text('DSH 已结束本轮'), findsOneWidget);
    expect(find.text('finished later'), findsOneWidget);
    expect(find.textContaining(_taskId), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a task attached to an existing Work session keeps the owner source', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final route = _CoreBRoute()..responseWorkCreated = false;
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    final container = ProviderScope.containerOf(tester.element(find.byType(MuseChat)));
    await container.read(workSessionOriginsProvider.notifier).markOwner('session-abc');

    await tester.enterText(find.byType(TextField), _goal);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);
    await tester.tap(find.byKey(const ValueKey('muse-confirm')));
    await _settle(tester);

    expect(route.posts, hasLength(1));
    final origin = container.read(workSessionOriginsProvider)['session-abc']!;
    expect(origin.source, WorkSessionSource.owner);
    expect(origin.chatSessionId, _chatSession);
    expect(origin.taskId, _taskId);
  });

  testWidgets('recovery keeps the owner source and records a work.created=false link', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({
      'muse.chat.session.v1.$_hostKey': _chatSession,
      'work.origin.v1.$_hostKey': jsonEncode({
        'session-abc': {'source': 'owner'},
      }),
    });
    final route = _CoreBRoute()..tasks.add(_task(requestId: _requestId, workCreated: false));
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);

    final container = ProviderScope.containerOf(tester.element(find.byType(MuseChat)));
    final origin = container.read(workSessionOriginsProvider)['session-abc']!;
    expect(origin.source, WorkSessionSource.owner);
    expect(origin.chatSessionId, _chatSession);
    expect(origin.taskId, _taskId);
  });

  testWidgets('a failed capability probe never reports the legacy path as success', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final route = _CoreBRoute()..failCapabilities = true;
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);

    await tester.enterText(find.byType(TextField), _goal);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);
    await tester.tap(find.byKey(const ValueKey('muse-confirm')));
    await _settle(tester);

    expect(route.posts, isEmpty);
    expect(sender.sent, isEmpty);
    expect(find.textContaining('未自动重发'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('zy-control keeps ordinary Chat input on Chat and refreshes tasks without POST', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final route = _CoreBRoute()
      ..capabilities = const ['muse-tasks', 'zy-control-v1']
      ..tasks.add(_controlTask());
    final notice = UserChatItem(
      seq: 1,
      time: DateTime(2026),
      text: 'REVIEW NOTICE',
      images: const [],
      files: const [],
      sourceKind: 'plugin:dsh-go-bridge',
    );
    final user = UserChatItem(
      seq: 2,
      time: DateTime(2026),
      text: 'USER LINE',
      images: const [],
      files: const [],
    );
    final answer = const AssistantChatItem(
      id: 'a1',
      text: 'CHAT ANSWER',
      reasoning: '',
    );
    final sender = FakeChatController(
      _chatSession,
      _chatState(
        items: [notice, user, answer],
        pending: [
          PendingPrompt(
            requestId: 'pending-notice',
            text: 'PENDING NOTICE',
            time: DateTime(2026),
            sourceKind: 'plugin:dsh-go-bridge',
          ),
        ],
      ),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);
    expect(route.lists, isEmpty);

    await tester.enterText(find.byType(TextField), _goal);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);

    expect(sender.sent, [_goal]);
    expect(find.byKey(const ValueKey('muse-confirm')), findsNothing);
    expect(route.posts, isEmpty);
    expect(route.lists, isNotEmpty);
    expect(route.lists.last.queryParameters['chatSessionId'], _chatSession);
    expect(route.lists.last.queryParameters['limit'], '50');
    expect(find.text('done summary'), findsNothing);
    expect(find.text('DSH 已结束本轮'), findsNothing);
    expect(find.text('REVIEW NOTICE'), findsNothing);
    expect(find.text('PENDING NOTICE'), findsNothing);
    expect(find.text('CHAT ANSWER'), findsOneWidget);
    expect(find.text('USER LINE'), findsOneWidget);
    expect(find.byType(MuseTaskCard), findsNothing);
    expect(find.byKey(const ValueKey('muse-open-work')), findsNothing);
    expect(find.text('等待 DSH 回执'), findsNothing);

    // A Chat turn ending refreshes the task list again.
    route.lists.clear();
    sender.emit(_chatState(running: true, turns: [_turn(1)], items: [user, answer]));
    await pumpFrames(tester);
    sender.emit(_chatState(items: [user, answer]));
    await _settle(tester);
    expect(route.lists, isNotEmpty);
    expect(route.posts, isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('trailing receipt refresh rejects wrong Chat, review and stale DTOs', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey':_chatSession});
    final task = _controlTask()..['stateSeq']=8;
    (task['control'] as Map).remove('reviewId');
    final route=_CoreBRoute()..capabilities=const ['muse-tasks','zy-control-v1']..tasks.add(task);
    final sender=_ReceiptSender();
    await _open(tester,route,sender,ValueNotifier((CompanionDrawerAction.newChat,0)));
    await _settle(tester);
    sender.emit(_chatState());
    await tester.pump();
    route.lists.clear();
    sender.receipt(19,'elsewhere','rcpt-$_taskId','wrong owner');
    sender.receipt(18,_chatSession,'rcpt-other','wrong review');
    sender.receipt(17,_chatSession,'rcpt-$_taskId','native finding');
    sender.receipt(17,_chatSession,'rcpt-$_taskId','conflict');
    await tester.pump(const Duration(milliseconds:300));
    await pumpFrames(tester);
    expect(route.lists,isNotEmpty);
    expect(find.text('native finding'),findsNothing);
    expect(find.textContaining('wrong'),findsNothing);
    sender.events.clear();
    task['stateSeq']=7;
    sender.emit(_chatState());
    await tester.pump(const Duration(milliseconds:300));
    await pumpFrames(tester);
    expect(find.text('native finding'),findsNothing);
    expect(route.posts,isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('committed unreviewed Work result remains visible in Chat without a receipt card', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey':_chatSession});
    final route = _CoreBRoute()..capabilities = const ['muse-tasks','zy-control-v1'];
    final sender = _ReceiptSender();
    SessionLogEvent event(int seq, String chat, String summary, {String state = 'unverified', bool verified = false}) =>
      SessionLogEvent.fromJson({
        'seq': seq, 'time': 1000, 'type': 'plugin:dsh-go-bridge/task-receipt',
        'data': {'v': 1, 'kind':'task-receipt', 'reviewId':'rcpt-$_taskId', 'taskId':_taskId,
          'chatSessionId':chat, 'reviewMode':'receipt','state':state,'verified':verified,'summary':summary,
          'resultRef':{'workSessionId':'session-abc','link':'dsh-work://session/session-abc'}}
      });
    sender.events.addAll([
      event(17, _chatSession, 'native finding'),
      event(16, _chatSession, 'stale result'),
      event(19, 'elsewhere', 'wrong owner'),
    ]);
    await _open(tester, route, sender, ValueNotifier((CompanionDrawerAction.newChat,0)));
    await _settle(tester);
    expect(find.textContaining('native finding'), findsOneWidget);
    expect(find.textContaining('尚未核实'), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-fallback-work-$_taskId')), findsOneWidget);
    expect(find.byType(MuseTaskCard), findsNothing);
    expect(find.textContaining('stale result'), findsNothing);
    expect(find.textContaining('wrong owner'), findsNothing);
    // A confirmed model report wins over an old native receipt on refresh.
    final modelTask = _controlTask(review:'delivered')
      ..['reviewState']='delivered'
      ..['reviewMode']='model'
      ..['deliveredMessageId']='real-model-message'
      ..['stateSeq']=20;
    (modelTask['control'] as Map)['mode'] = 'standard-work';
    route.tasks.add(modelTask);
    sender.emit(_chatState(items: [
      const AssistantChatItem(id:'a20', seq:20, text:'真实模型报告', reasoning:''),
    ]));
    await _settle(tester);
    expect(find.text('真实模型报告'), findsOneWidget);
    expect(find.textContaining('native finding'), findsNothing);
    expect(find.byKey(const ValueKey('muse-fallback-work-$_taskId')), findsNothing);
    expect(route.posts,isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('an existing Chat session follows the Host gaining zy-control-v1', (tester) async {
    usePhoneView(tester);
    final scope = jsonEncode([HostRef.local.kind.name, HostRef.local.id, 'project-A']);
    SharedPreferences.setMockInitialValues({
      'muse.chat.session.v1.$_hostKey': _chatSession,
      'muse.work.v1.$scope': ['Wreq-legacy0001', 'PlegacyProject'],
    });
    final route = _CoreBRoute();
    const answer = AssistantChatItem(id: 'a1', text: 'CHAT ANSWER', reasoning: '');
    final sender = FakeChatController(_chatSession, _chatState(items: [answer]));
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(
      tester,
      route,
      sender,
      action,
      chats: {
        _chatSession: sender,
        'project-A': FakeChatController('project-A', _chatState()),
      },
    );
    await _settle(tester);

    expect(find.byKey(const ValueKey('muse-session')), findsOneWidget);
    expect(find.text('查看上次回执'), findsOneWidget);

    route.capabilities = const ['muse-tasks', 'zy-control-v1'];
    route.tasks.add(_controlTask());
    sender.sent.clear();
    route.lists.clear();
    await tester.enterText(find.byType(TextField), _goal);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);

    expect(find.byKey(const ValueKey('muse-confirm')), findsNothing);
    expect(route.posts, isEmpty);
    expect(sender.sent, [_goal]);
    expect(find.byKey(const ValueKey('muse-session')), findsNothing);
    expect(find.text('查看上次回执'), findsNothing);
    expect(find.text('任务进度'), findsNothing);
    expect(find.byKey(const ValueKey('muse-progress')), findsNothing);
    expect(find.byKey(const ValueKey('Wreq-legacy0001')), findsNothing);
    expect(find.byKey(const ValueKey('PlegacyProject')), findsNothing);
    expect(route.lists, isNotEmpty);
    expect(find.text('CHAT ANSWER'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('zy-control chat hides the task-progress entry and fetches no task detail', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey': _chatSession});
    final route = _CoreBRoute()
      ..capabilities = const ['muse-tasks', 'zy-control-v1']
      ..tasks.add(_controlTask());
    final sender = FakeChatController(_chatSession, _chatState());
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);
    route.lists.clear();
    route.gets.clear();

    // 主人反馈：聊天页下方「任务进度」入口已删除，也不会再自动拉任务详情。
    expect(find.byKey(const ValueKey('muse-progress')), findsNothing);
    expect(find.text('任务进度'), findsNothing);
    expect(route.gets, isEmpty);
    expect(route.posts, isEmpty);
    expect(sender.sent, isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('control Chat has no task cancel button or receipt card', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey': _chatSession});
    final route = _CoreBRoute()
      ..capabilities = const ['muse-tasks', 'zy-control-v1']
      ..tasks.add(
        _controlTask(
          status: 'running',
          summary: null,
          nativeRunning: true,
          nativeTurn: 4,
        ),
    );
    final chat = FakeChatController(_chatSession, _chatState());
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, chat, action, chats: {_chatSession: chat});
    await _settle(tester);

    expect(find.byKey(const ValueKey('muse-task-cancel')), findsNothing);
    expect(find.byType(MuseTaskCard), findsNothing);
    expect(route.cancels, isEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('control Chat exposes a live browser entry without technical receipt cards', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.$_hostKey': _chatSession});
    final browserTask = _controlTask(status: 'running', summary: null, nativeRunning: true)
      ..['browser'] = {
        'taskId': _taskId,
        'browserId': 'browser-fixture',
        'origin': 'https://example.org',
        'seq': 2,
        'controlEpoch': 0,
        'state': 'waiting_user',
      };
    final route = _CoreBRoute()
      ..capabilities = const ['muse-tasks', 'zy-control-v1']
      ..tasks.add(browserTask);
    final sender = FakeChatController(_chatSession, _chatState());
    await _open(tester, route, sender, ValueNotifier((CompanionDrawerAction.newChat, 0)));
    await _settle(tester);

    final entry = find.byKey(const ValueKey('chat-live-browser'));
    expect(entry, findsOneWidget);
    expect(tester.widget<OutlinedButton>(entry).onPressed, isNotNull);
    expect(find.byType(MuseTaskCard), findsNothing);
    expect(find.byKey(const ValueKey('T$_taskId')), findsNothing);
    expect(find.text('等待 DSH 回执'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('zy-control keeps task receipt cards and the Work session picker out of Chat', (tester) async {
    usePhoneView(tester);
    final scope = jsonEncode([HostRef.local.kind.name, HostRef.local.id, 'project-A']);
    SharedPreferences.setMockInitialValues({
      'muse.chat.session.v1.$_hostKey': _chatSession,
      'muse.work.v1.$scope': ['Wreq-legacy0001', 'PlegacyProject', 'T$_taskId'],
    });
    final route = _CoreBRoute()
      ..capabilities = const ['muse-tasks', 'zy-control-v1']
      ..tasks.add(_controlTask());
    final sender = FakeChatController(_chatSession, _chatState());
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);

    expect(find.byKey(const ValueKey('T$_taskId')), findsNothing);
    expect(find.byType(MuseTaskCard), findsNothing);
    expect(find.byKey(const ValueKey('Wreq-legacy0001')), findsNothing);
    expect(find.byKey(const ValueKey('PlegacyProject')), findsNothing);
    expect(find.byKey(const ValueKey('muse-session')), findsNothing);
    expect(find.byKey(const ValueKey('muse-progress')), findsNothing);
    expect(find.text('任务进度'), findsNothing);
    expect(find.text('查看上次回执'), findsNothing);
    expect(find.byKey(const ValueKey('muse-open-work')), findsNothing);
    expect(find.text('等待 DSH 回执'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('zy-control never falls back to the auxiliary channel when Chat is unavailable', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final route = _CoreBRoute()
      ..capabilities = const ['muse-tasks', 'zy-control-v1']
      ..chatPresetAvailable = false;
    final sender = FakeChatController(_chatSession, _chatState());
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await _open(tester, route, sender, action);
    await _settle(tester);

    expect(find.text('聊天不调用工具；看起来像交办的消息会先确认再交给 Work。'), findsNothing);
    expect(find.text('任务进度'), findsNothing);
    expect(find.byKey(const ValueKey('muse-progress')), findsNothing);
    await tester.enterText(find.byType(TextField), _goal);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await _settle(tester);

    expect(sender.sent, isEmpty);
    expect(route.posts, isEmpty);
    expect(find.byKey(const ValueKey('muse-confirm')), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
