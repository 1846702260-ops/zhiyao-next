import 'dart:convert';

import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/companion_notes_peer.dart';

const _taskId = 'muse-CloudTask000000001';
const _owner = DshCookie(name: 'dsh-auth-test', value: 'v1.payload.signature', authority: 'dsh.example.test');

class _BridgeRoute extends HostModelRoute {
  final posts = <Map<String, dynamic>>[];
  int capStatus = 200;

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
    if (method == 'GET' && uri.path == '/dsh-go/v1/capabilities') {
      return _json({'v': 1, 'bridge': '0.4.0', 'capabilities': ['muse-tasks']}, status: capStatus);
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
    return super.answerUri(method, uri, body);
  }
}

DshClient _cloud(_BridgeRoute route, {Uri? baseUri, DshCookie? cookie}) => DshClient(
  hostModelConnectionAs(
    route,
    baseUri ?? Uri.parse('https://dsh.example.test'),
    hostHeader: 'dsh.example.test',
    cookie: cookie,
  ),
);

void main() {
  test('an authorized HTTPS Cloud Host reaches the bridge', () async {
    final route = _BridgeRoute();
    final client = _cloud(route, cookie: _owner);
    expect(await museTasksSupport(client), MuseTasksSupport.available);
    final submitted = await submitMuseTask(
      client,
      requestId: 'chatreq-12345678',
      chatSessionId: 'chat-1',
      goal: '帮我整理一下项目结构',
    );
    expect(submitted.task.taskId, _taskId);
    expect(route.posts.single['goal'], '帮我整理一下项目结构');
    await client.close();
  });

  test('a clear-text remote Host is refused before any request', () async {
    final route = _BridgeRoute();
    final client = _cloud(route, baseUri: Uri.parse('http://dsh.example.test'), cookie: _owner);
    await expectLater(
      submitMuseTask(client, requestId: 'chatreq-12345678', chatSessionId: 'chat-1', goal: 'goal'),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'scope')),
    );
    await expectLater(listMuseTasks(client, chatSessionId: 'chat-1'), throwsA(isA<StateError>()));
    expect(route.posts, isEmpty);
    await client.close();
  });

  test('an anonymous HTTPS remote Host is refused before any request', () async {
    final route = _BridgeRoute();
    final client = _cloud(route);
    await expectLater(
      submitMuseTask(client, requestId: 'chatreq-12345678', chatSessionId: 'chat-1', goal: 'goal'),
      throwsA(isA<StateError>().having((e) => e.message, 'message', 'scope')),
    );
    expect(route.posts, isEmpty);
    await client.close();
  });

  test('a failed probe is unknown, not absent', () async {
    final route = _BridgeRoute()..capStatus = 500;
    final client = _cloud(route, cookie: _owner);
    expect(await museTasksSupport(client), MuseTasksSupport.unknown);
    expect(await museTasksAvailable(client), isFalse);
    await client.close();
  });
}
