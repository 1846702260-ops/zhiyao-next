import 'dart:convert';

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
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

class _CoreBRoute extends HostModelRoute {
  final posts = <Map<String, dynamic>>[];
  final gets = <String>[];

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
      return _json({'v': 1, 'bridge': '0.4.0', 'capabilities': ['muse-tasks']});
    }
    if (method == 'POST' && uri.path == '/dsh-go/v1/muse/tasks') {
      final request = Map<String, dynamic>.from(body ?? const {});
      posts.add(request);
      return _json({
        'v': 1,
        'task': {
          'taskId': _taskId,
          'requestId': request['requestId'],
          'chat': request['chat'],
          'goal': request['goal'],
          'status': 'running',
          'outcome': null,
          'pendingInput': [],
          'work': {'sessionId': 'session-abc', 'link': 'dsh-work://session/session-abc', 'created': true},
          'receipt': null,
        },
      }, status: 201);
    }
    if (method == 'GET' && uri.path == '/dsh-go/v1/muse/tasks/$_taskId') {
      gets.add(uri.path);
      return _json({
        'v': 1,
        'task': {
          'taskId': _taskId,
          'requestId': 'chatreq-12345678',
          'chat': {'sessionId': _chatSession},
          'goal': '帮我整理一下项目结构',
          'status': 'completed',
          'outcome': 'completed',
          'pendingInput': [],
          'work': {'sessionId': 'session-abc', 'link': 'dsh-work://session/session-abc', 'created': true},
          'receipt': {'summary': 'done summary', 'seq': 2, 'at': 1},
        },
      });
    }
    return super.answerUri(method, uri, body);
  }
}

void main() {
  testWidgets('natural-language Work offer confirms and submits to the DSH task bridge', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({});
    final route = _CoreBRoute();
    final client = DshClient(hostModelConnection(route));
    addTearDown(client.close);
    final connection = HostConnection(client: client, isLocal: true);
    final sender = FakeChatController(
      _chatSession,
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(
      testApp(
        Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(connection)),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
          chatProvider.overrideWith2((_) => sender),
        ],
      ),
    );
    await pumpFrames(tester);

    await tester.enterText(find.byType(TextField), '帮我整理一下项目结构');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    await tester.tap(find.byKey(const ValueKey('muse-confirm')));
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    await tester.pump(const Duration(seconds: 1));
    await pumpFrames(tester);

    expect(route.posts, hasLength(1));
    expect(route.posts.single['goal'], '帮我整理一下项目结构');
    expect((route.posts.single['chat'] as Map)['sessionId'], _chatSession);
    expect(route.posts.single['work'], isEmpty);
    expect(sender.sent, isEmpty);
    expect(route.gets, isNotEmpty);
    expect(find.text('done summary'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
