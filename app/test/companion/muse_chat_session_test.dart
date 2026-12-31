import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_app/state/attachments.dart';
import 'package:dsh_app/ui/chat/widgets/attachments.dart';
import 'package:dsh_app/ui/theme/app_icons.dart';

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_chat_session.dart';
import 'package:dsh_app/ui/companion/muse_intent.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

class _PresetRoute extends HostModelRoute {
  _PresetRoute(this.presets);
  final List<AgentPresetInfo> presets;
  bool fail = false;

  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method,
    Uri uri,
    MemoryRow? body,
  ) {
    // This fixture represents the legacy preset-only host, not the newer
    // capability bridge. Returning a model capability object here is not a
    // valid response and correctly prevents the real client from sending.
    if (method == 'GET' && uri.path == dshGoCapabilitiesPath) {
      return (
        status: 404,
        contentType: 'application/json',
        body: Stream.value(utf8.encode('{"error":{"code":"route-not-found"}}')),
      );
    }
    if (method == 'POST' && uri.path == '/api/agentPresets/list') {
      final rpcId = body?['rpcId'] as String?;
      if (fail) {
        return (
          status: 200,
          contentType: 'application/json',
          body: Stream.value(utf8.encode(jsonEncode({
            'type': 'server-response',
            'rpcId': rpcId,
            'result': {
              'ok': false,
              'error': {'code': 'gateway/internal', 'message': 'unavailable'},
            },
          }))),
        );
      }
      final value = {
        'type': 'server-response',
        'rpcId': rpcId,
        'result': {
          'ok': true,
          'value': {
            'presets': [
              for (final p in presets) {'id': p.id, if (p.broken != null) 'broken': p.broken},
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

class _PresetHost extends DshClient {
  _PresetHost({List<AgentPresetInfo> presets = const [AgentPresetInfo(id: museChatPresetId)], this.fail = false})
    : super(hostModelConnection(_PresetRoute(presets)..fail = fail));

  final bool fail;
  final created = <String>[];
  final projectionsById = <String, SessionProjections>{};

  @override
  Future<SessionProjections?> projections(String sessionId) async => projectionsById[sessionId];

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

Widget _chatApp(DshClient host, FakeChatController sender, ValueNotifier<(CompanionDrawerAction, int)> action, {FakePicker? picker}) {
  return testApp(
    Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action)),
    overrides: [
      if (picker != null) attachmentPickerProvider.overrideWithValue(picker),
      settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
      activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: host, isLocal: true))),
      currentSessionProvider.overrideWith(() => FixedSession('project-A')),
      chatProvider.overrideWith2((_) => sender),
    ],
  );
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('natural-language Work offers are suggestions, not authority', () {
    expect(museNaturalWorkIntent('帮我整理一下项目结构'), isTrue);
    expect(museNaturalWorkIntent('麻烦核对一下发布记录'), isTrue);
    expect(museNaturalWorkIntent('please check the tests'), isTrue);
    expect(museNaturalWorkIntent('今天天气怎么样'), isFalse);
    expect(museNaturalWorkIntent('你好'), isFalse);
    expect(museNaturalWorkIntent('好的'), isFalse);
    expect(museNaturalWorkIntent('/compact'), isFalse);
  });

  test('DSH Chat capability requires the no-tool preset and is not broken', () async {
    final host = _PresetHost();
    expect(await museDshChatSupport(host), MuseChatSupport.available);
    await host.close();

    final broken = _PresetHost(
      presets: const [AgentPresetInfo(id: museChatPresetId, broken: 'missing plugin')],
    );
    expect(await museDshChatSupport(broken), MuseChatSupport.absent);
    await broken.close();

    final none = _PresetHost(presets: const []);
    expect(await museDshChatSupport(none), MuseChatSupport.absent);
    await none.close();

    // A failed probe is not an old Host: the caller must not take the
    // auxiliary path and report it as a Chat reply.
    final failed = _PresetHost(fail: true);
    expect(await museDshChatSupport(failed), MuseChatSupport.unknown);
    expect(await museDshChatAvailable(failed), isFalse);
    await failed.close();
  });

  test('Chat session is created once, persisted, and never adopts a Work session', () async {
    final host = _PresetHost();
    final first = await ensureMuseChatSession(host, storageKey: 'chat');
    final second = await ensureMuseChatSession(host, storageKey: 'chat');
    expect(first, 'chat-0');
    expect(second, first);
    expect(host.created, ['chat-0']);
    await host.close();

    SharedPreferences.setMockInitialValues({'chat': 'work-session'});
    final other = _PresetHost();
    other.projectionsById['work-session'] = SessionProjections(0, {'agentPreset': 'standard'});
    final replacement = await ensureMuseChatSession(other, storageKey: 'chat');
    expect(replacement, 'chat-0');
    expect(other.created, ['chat-0']);
    await other.close();
  });

  testWidgets('Chat removes and sends a file without text on its own session', (tester) async {
    usePhoneView(tester);
    final host = _PresetHost();
    final sender = FakeChatController(
      'chat-0',
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    final file = DraftAttachment(name: 'note.txt', bytes: Uint8List.fromList([65]));
    final picker = FakePicker()..files = [file];
    await tester.pumpWidget(_chatApp(host, sender, action, picker: picker));
    await pumpFrames(tester);

    await tester.tap(find.byKey(const ValueKey('muse-plus')));
    await pumpFrames(tester);
    await tester.tap(find.text('文件'));
    await pumpFrames(tester);
    expect(find.byType(ComposerTray), findsOneWidget);
    await tester.tap(find.descendant(of: find.byType(ComposerTray), matching: find.byIcon(AppIcons.close)));
    await pumpFrames(tester);
    expect(find.byType(ComposerTray), findsNothing);
    await tester.tap(find.text('文件'));
    await pumpFrames(tester);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester, 15);
    expect(host.created, ['chat-0']);
    expect(sender.sentAttachments.single, [file]);
    expect(find.byType(ComposerTray), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  testWidgets('an interrupted follow-up attachment stays editable without automatic retry', (tester) async {
    usePhoneView(tester);
    final host = _PresetHost();
    final gate = Completer<bool>();
    final sender = FakeChatController('chat-0',
      const ChatState(loading:false,connection:DshConnectionState.connected))..sendResult=gate.future;
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    final file = DraftAttachment(name:'draft.txt',bytes:Uint8List.fromList([65]));
    final picker = FakePicker()..files=[file];
    await tester.pumpWidget(_chatApp(host,sender,action,picker:picker));
    await pumpFrames(tester);
    await tester.enterText(find.byType(TextField),'first');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester,12);
    await tester.tap(find.byKey(const ValueKey('muse-plus')));
    await pumpFrames(tester);
    await tester.tap(find.text('文件'));
    await pumpFrames(tester);
    await tester.enterText(find.byType(TextField),'second');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    gate.complete(false);
    await pumpFrames(tester,15);
    expect(sender.sent,['first']);
    await tester.tap(find.text('草稿 · second'));
    await pumpFrames(tester);
    expect(find.byType(ComposerTray), findsOneWidget);
    expect(find.text('second'), findsOneWidget);
    sender.sendResult=Future.value(true);
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester,15);
    expect(sender.sent,['first','second']);
    expect(sender.sentAttachments.last,[file]);
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  testWidgets('Chat sends through a real DSH no-tool session when available', (tester) async {
    usePhoneView(tester);
    final host = _PresetHost();
    final sender = FakeChatController(
      'chat-0',
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(_chatApp(host, sender, action));
    await pumpFrames(tester);

    await tester.enterText(find.byType(TextField), 'hello');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);

    expect(host.created, ['chat-0']);
    expect(sender.sent, ['hello']);
    sender.emit(
      ChatState(
        loading: false,
        items: [
          UserChatItem(seq: 1, time: DateTime(2026), text: 'hello', images: const [], files: const []),
          const AssistantChatItem(id: 'a1', text: 'HELLO', reasoning: ''),
        ],
      ),
    );
    await pumpFrames(tester);
    expect(find.text('HELLO'), findsOneWidget);
    await tester.longPress(find.text('HELLO'));
    await pumpFrames(tester);
    await tester.tap(find.text('👍'));
    await pumpFrames(tester);
    expect(find.text('👍'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '草稿');
    await tester.longPress(find.text('HELLO'));
    await pumpFrames(tester);
    await tester.tap(find.text('回复'));
    await pumpFrames(tester);
    expect(tester.widget<Composer>(find.byType(Composer)).controller.text, '> HELLO\n\n草稿');
    expect(sender.sent, ['hello']);
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  testWidgets('natural-language Work offer asks first and can stay in Chat', (tester) async {
    usePhoneView(tester);
    final host = _PresetHost();
    final sender = FakeChatController(
      'chat-0',
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(_chatApp(host, sender, action));
    await pumpFrames(tester);

    await tester.enterText(find.byType(TextField), '帮我整理一下项目结构');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    expect(find.byKey(const ValueKey('muse-confirm')), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-cancel')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('muse-cancel')));
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    expect(sender.sent, ['帮我整理一下项目结构']);
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });
}
