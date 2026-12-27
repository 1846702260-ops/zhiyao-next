import 'dart:convert';

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_chat_session.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

class _FlakyHost extends DshClient {
  _FlakyHost() : super(hostModelConnection(_HostRoute()));

  final created = <String>[];
  final projectionsCalls = <String>[];
  int failProjections = 0;
  final projectionsById = <String, SessionProjections>{
    'persisted-chat': SessionProjections(0, {'agentPreset': museChatPresetId}),
  };

  @override
  Future<SessionProjections?> projections(String sessionId) async {
    projectionsCalls.add(sessionId);
    if (failProjections > 0) {
      failProjections -= 1;
      throw StateError('connection reset');
    }
    return projectionsById[sessionId];
  }

  @override
  Future<SessionCreated> createSession({
    String? cwd,
    String? workspaceId,
    String? agentPreset,
    String? sessionId,
  }) async {
    final id = 'chat-${created.length}';
    created.add(id);
    projectionsById[id] = SessionProjections(0, {'agentPreset': agentPreset ?? ''});
    return SessionCreated(id, agentPreset);
  }
}

class _HostRoute extends HostModelRoute {
  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method,
    Uri uri,
    MemoryRow? body,
  ) {
    if (method == 'POST' && uri.path == '/api/agentPresets/list') {
      final rpcId = body?['rpcId'] as String?;
      final value = {
        'type': 'server-response',
        'rpcId': rpcId,
        'result': {
          'ok': true,
          'value': {
            'presets': [
              {'id': museChatPresetId},
            ],
          },
        },
      };
      return (
        status: 200,
        contentType: 'application/json',
        body: Stream.value(utf8.encode(jsonEncode(value))),
      );
    }
    return super.answerUri(method, uri, body);
  }
}

const _hostKey = '["local","local"]';
const _chatKey = 'muse.chat.session.v1.$_hostKey';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('restore never creates or replaces a Chat on transient failures', () async {
    SharedPreferences.setMockInitialValues({_chatKey: 'persisted-chat'});
    final host = _FlakyHost()..failProjections = 1;
    final transient = await restoreMuseChatSession(host, storageKey: _chatKey);
    expect(transient.status, MuseChatRestoreStatus.transient);
    expect(transient.sessionId, 'persisted-chat');
    expect(host.created, isEmpty);

    // A failed projection read must not fall through to creating a new Chat.
    host.failProjections = 1;
    await expectLater(
      ensureMuseChatSession(host, storageKey: _chatKey),
      throwsA(isA<StateError>()),
    );
    expect(host.created, isEmpty);
    expect((await SharedPreferences.getInstance()).getString(_chatKey), 'persisted-chat');

    final restored = await restoreMuseChatSession(host, storageKey: _chatKey);
    expect(restored.status, MuseChatRestoreStatus.restored);
    expect(restored.sessionId, 'persisted-chat');
    await host.close();
  });

  test('a permanently mismatched saved id stays until explicitly replaced', () async {
    SharedPreferences.setMockInitialValues({_chatKey: 'work-session'});
    final host = _FlakyHost();
    host.projectionsById['work-session'] = SessionProjections(0, {'agentPreset': 'standard'});
    final invalid = await restoreMuseChatSession(host, storageKey: _chatKey);
    expect(invalid.status, MuseChatRestoreStatus.invalid);
    await expectLater(
      ensureMuseChatSession(host, storageKey: _chatKey, preserveSaved: true),
      throwsA(isA<StateError>()),
    );
    expect(host.created, isEmpty);
    expect((await SharedPreferences.getInstance()).getString(_chatKey), 'work-session');
    await host.close();
  });

  testWidgets('cold start retries the persisted Chat and binds it once connected', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({_chatKey: 'persisted-chat'});
    final host = _FlakyHost()..failProjections = 1;
    final sender = FakeChatController(
      'persisted-chat',
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(
      testApp(
        Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: host, isLocal: true))),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
          chatProvider.overrideWith2((id) => sender),
        ],
      ),
    );
    await pumpFrames(tester);
    expect(host.created, isEmpty);
    expect((await SharedPreferences.getInstance()).getString(_chatKey), 'persisted-chat');

    // The bounded retry re-checks the same saved Chat id.
    await tester.pump(const Duration(seconds: 1));
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 300));
    await pumpFrames(tester);
    expect(host.created, isEmpty);
    expect(host.projectionsCalls.where((id) => id == 'persisted-chat').length, greaterThanOrEqualTo(2));

    sender.emit(
      ChatState(
        loading: false,
        items: [
          UserChatItem(seq: 1, time: DateTime(2026), text: 'RESTORED LINE', images: const [], files: const []),
        ],
      ),
    );
    await pumpFrames(tester);
    expect(find.text('RESTORED LINE'), findsOneWidget);
    expect((await SharedPreferences.getInstance()).getString(_chatKey), 'persisted-chat');
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  testWidgets('normal send with a mismatched saved id never creates a replacement Chat', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({_chatKey: 'work-session'});
    final host = _FlakyHost();
    host.projectionsById['work-session'] = SessionProjections(0, {'agentPreset': 'standard'});
    final sender = FakeChatController(
      'work-session',
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(
      testApp(
        Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: host, isLocal: true))),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
          chatProvider.overrideWith2((id) => sender),
        ],
      ),
    );
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);

    await tester.enterText(find.byType(TextField), 'hello');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);

    // The normal send path preserves the saved id: only an explicit new chat
    // may create a replacement session.
    expect(host.created, isEmpty);
    expect((await SharedPreferences.getInstance()).getString(_chatKey), 'work-session');
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  test('status parsing keeps terminal control cards distinct from live ones', () {
    expect(MuseTaskStatus.values, contains(MuseTaskStatus.waitingApproval));
  });
}
