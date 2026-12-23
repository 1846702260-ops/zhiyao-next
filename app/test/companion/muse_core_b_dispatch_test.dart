import 'dart:convert';

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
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

class _CoreBRoute extends HostModelRoute {
  final posts = <Map<String, dynamic>>[];
  final gets = <String>[];
  final lists = <Uri>[];
  final tasks = <Map<String, dynamic>>[];
  Object? responseWorkCreated = true;
  bool failCapabilities = false;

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
            {'id': 'dsh-go-companion'},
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
    }
    if (method == 'GET' && uri.path == '/dsh-go/v1/capabilities') {
      if (failCapabilities) return _json({'error': 'unavailable'}, status: 500);
      return _json({'v': 1, 'bridge': '0.4.0', 'capabilities': ['muse-tasks']});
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
) async {
  final client = DshClient(hostModelConnection(route));
  addTearDown(client.close);
  await tester.pumpWidget(
    testApp(
      Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
      overrides: [
        settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
        activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
        currentSessionProvider.overrideWith(() => FixedSession('project-A')),
        chatProvider.overrideWith2((_) => sender),
      ],
    ),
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

void main() {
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
}
