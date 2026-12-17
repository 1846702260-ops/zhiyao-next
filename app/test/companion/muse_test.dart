import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/companion/companion_state.dart';
import 'package:dsh_app/state/attachments.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_work_card.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

const id = 'req-1792696279786';
ChatState events({bool running = false, bool lost = false, String? reason}) {
  final t = ChatTranscript();
  for (final line in File('../packages/dsh_client/test/fixtures/follow_reply_ok.jsonl').readAsLinesSync()) {
    final frame = jsonDecode(line);
    if (running && frame['event']?['type'] == 'assistant/message') break;
    if (reason != null && frame['event']?['type'] == 'turn/end') frame['event']['data']['reason'] = {'kind': reason};
    t.apply(parseFollowFrame('s', frame));
  }
  return ChatState(
    loading: false,
    items: t.items,
    turns: t.turns,
    running: running,
    streamLost: lost,
    connection: DshConnectionState.connected,
  );
}

class _Binding extends CompanionSessions {
  @override
  Map<String, CompanionBinding> build() => {};
  @override
  Future<CompanionBinding> ensure({
    String? memoryArchiveId,
    int? memoryControlRevision,
    int? memoryHistoryAfterSeq,
  }) async => const CompanionBinding('chat-only');
}

class _Sender extends FakeChatController {
  _Sender() : super('project-A', const ChatState(loading: false, connection: DshConnectionState.connected));
  @override
  Future<bool> send(
    String text, {
    List<DraftAttachment> attachments = const [],
    SendMode mode = SendMode.now,
    bool verbatim = false,
    String? originalRequestId,
    Future<bool> Function(String)? beforeDeliver,
    bool Function()? deliveryAllowed,
  }) async {
    if (!await beforeDeliver!(id) || !deliveryAllowed!()) return false;
    sent.add(text);
    emit(events(running: true));
    return true;
  }
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  testWidgets('fixed progress query stays closed without host authorization', (tester) async {
    usePhoneView(tester);

    final work = _Sender();
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: MuseChat(
            onOpenLeft: () {},
            onOpenRight: () {},
            drawerAction: ValueNotifier((CompanionDrawerAction.newChat, 0)),
          ),
        ),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(fakeConnection)),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
          chatProvider.overrideWith2((_) => work),
        ],
      ),
    );
    await pumpFrames(tester);
    expect(find.text('查看上次回执'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '帮我查一下当前项目进展');
    final send = tester.widget<Composer>(find.byType(Composer)).onSend;
    send();
    send();
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    expect(work.sent, isEmpty);
    final confirm = find.byKey(const ValueKey('muse-confirm'));
    expect(find.textContaining('未发单'), findsOneWidget);
    expect(confirm, findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('explicit work is submitted once, ordinary chat has no tools or prior archive', (tester) async {
    usePhoneView(tester);
    final model = HostModelRoute()
      ..model = () => MockClient.streaming((request, body) async {
        await body.drain<void>();
        final frames = [
          {
            'type': 'content_block_delta',
            'index': 0,
            'delta': {'type': 'text_delta', 'text': 'HELLO'},
          },
          {
            'type': 'message_delta',
            'delta': {'stop_reason': 'end_turn'},
            'usage': {'output_tokens': 2},
          },
          {'type': 'message_stop'},
        ];
        return http.StreamedResponse(
          Stream.value(utf8.encode(frames.map((f) => 'event: ${f['type']}\ndata: ${jsonEncode(f)}\n\n').join())),
          200,
        );
      });
    final client = DshClient(hostModelConnection(model));
    final work = _Sender();
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
        ),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
          companionSessionsProvider.overrideWith(_Binding.new),
          chatProvider.overrideWith2((_) => work),
        ],
      ),
    );
    Future<void> frames() async {
      await pumpFrames(tester);
      await tester.pump(const Duration(milliseconds: 500));
      await pumpFrames(tester);
    }

    await frames();
    expect(model.requests, isEmpty);
    await tester.enterText(find.byType(TextField), 'hello');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await frames();
    expect(model.requests.single['tools'], isEmpty);
    expect(model.requests.single['messages'], [
      {'role': 'user', 'content': 'hello'},
    ]);
    expect(work.sent, isEmpty);
    expect(find.text('HELLO'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '工作：synthetic progress');
    final send = tester.widget<Composer>(find.byType(Composer)).onSend;
    send();
    send();
    await frames();
    expect(work.sent, isEmpty);
    await tester.tap(find.byKey(const ValueKey('muse-confirm')));
    await frames();
    expect(work.sent, ['synthetic progress']);
    expect(model.requests, hasLength(1));
    expect(find.byType(MuseWorkCard), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await client.close();
  });
  test('DSH replay links exact rpcId to a durable answer only', () {
    expect(museReceipt(events(), id)?.answer, 'OK');
    expect(museSnapshotReady(const ChatState(loading: false)), isTrue);
    expect(museSnapshotReady(const ChatState(loading: false, syncing: true)), isFalse);
    expect(museSnapshotReady(const ChatState(loading: false, connection: DshConnectionState.reconnecting)), isFalse);
    expect(museReceipt(events(), 'other'), isNull);
    expect(museReceipt(events(lost: true), id), isNull);
    expect(museReceipt(events(reason: 'error'), id)?.answer, isNull);
  });
  testWidgets('chat checks scoped progress, repeat, reconnect, new app and foreign session', (tester) async {
    usePhoneView(tester);
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    Future<ChatHarness> open(String session, ChatState state) async {
      await tester.pumpWidget(const SizedBox.shrink());
      final h = ChatHarness(session: session, states: {session: state});
      await tester.pumpWidget(
        testApp(
          Scaffold(
            body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
          ),
          overrides: h.overrides,
        ),
      );
      await pumpFrames(tester);
      final container = ProviderScope.containerOf(tester.element(find.byType(MuseChat)), listen: false);
      expect(container.read(homeTabProvider), HomeTab.companion);
      return h;
    }

    final h = await open('project-A', events(running: true));
    expect(h.controllers, isEmpty);
    final query = find.byKey(const ValueKey('muse-progress'));
    await tester.tap(query);
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    final confirm = find.byKey(const ValueKey('muse-confirm'));
    await tester.tap(confirm);
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    expect(find.text('工作进行中'), findsOneWidget);
    final work = h.controllers['project-A']!;
    expect(work.sent, isEmpty);
    work.emit(events(lost: true));
    await pumpFrames(tester);
    expect(find.text('DSH 已结束本轮'), findsNothing);
    work.emit(events(reason: 'error'));
    await pumpFrames(tester);
    expect(find.text('工作未完成'), findsOneWidget);
    work.emit(events());
    await pumpFrames(tester);
    await tester.enterText(find.byType(TextField), '查项目进展');
    final send = tester.widget<Composer>(find.byType(Composer)).onSend;
    send();
    send();
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    expect(confirm, findsOneWidget);
    await tester.tap(confirm);
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 500));
    await pumpFrames(tester);
    expect(find.byType(MuseWorkCard), findsOneWidget);
    expect(work.sent, isEmpty);
    expect(find.text('OK'), findsOneWidget);
    final other = await open('project-B', events());
    expect(find.text('OK'), findsNothing);
    expect(other.controllers, isEmpty);
    final again = await open('project-A', events());
    expect(find.text('OK'), findsOneWidget);
    expect(again.controllers['project-A']!.sent, isEmpty);
    expect((await SharedPreferences.getInstance()).getStringList('muse.work.v1.["local","local","project-A"]'), [
      'R$id',
    ]);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
