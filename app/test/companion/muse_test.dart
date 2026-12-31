import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/companion/companion_state.dart';
import 'package:dsh_app/companion/companion_light.dart' show companionLightModels;
import 'package:dsh_app/state/attachments.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_models.dart';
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
  @override
  Future<CompanionBinding> ensureForCharacter(
    String? sourceKey, {
    String? memoryArchiveId,
    int? memoryControlRevision,
    int? memoryHistoryAfterSeq,
    String? replaceSessionId,
    String? requireSessionId,
  }) async => const CompanionBinding('chat-only');
}

final _chatModel = ModelSelection(provider: HostModelRoute.provider, model: companionLightModels.first);
class _ChatHost extends DshClient {
  _ChatHost(HostModelRoute route) : super(hostModelConnection(route));
  @override
  Future<ModelCatalog> listModels() async => ModelCatalog.fromJson({
    'default': _chatModel.toJson(),
    'routableProviders': [HostModelRoute.provider],
    'groups': [
      {'id': HostModelRoute.provider, 'models': [{'id': _chatModel.model}]},
    ],
  });
  @override
  Future<SessionProjections?> projections(String sessionId) async => SessionProjections.empty;
}

class _Lanes extends _Binding {
  final lanes = <String?, String>{};
  String? forceSession;
  @override
  Future<CompanionBinding> ensureForCharacter(
    String? sourceKey, {
    String? memoryArchiveId,
    int? memoryControlRevision,
    int? memoryHistoryAfterSeq,
    String? replaceSessionId,
    String? requireSessionId,
  }) async => CompanionBinding(forceSession ?? lanes.putIfAbsent(sourceKey, () => 'chat-${lanes.length}'));
}

/// A Host without the Chat preset and without the muse-tasks bridge: both
/// routes answer 404, as an older Host does.
class _LegacyRoute extends HostModelRoute {
  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method, Uri uri, Map<String, Object?>? body,
  ) {
    if (uri.path == '/api/agentPresets/list' || uri.path == '/dsh-go/v1/capabilities') {
      return (
        status: 404,
        contentType: 'application/json',
        body: Stream.value(utf8.encode('{"error":{"code":"route-not-found"}}')),
      );
    }
    return super.answerUri(method, uri, body);
  }
}

class _ModelChoiceRoute extends HostModelRoute {
  final active = <String, ModelSelection>{};
  final changed = <String>[];
  final unavailable = <String>{};
  bool missingSelection = false;
  bool forbidden = false;
  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method, Uri uri, Map<String, Object?>? body,
  ) {
    ({int status, String contentType, Stream<List<int>> body}) json(
      Object value, {int status = 200}
    ) => (status: status, contentType: 'application/json', body: Stream.value(utf8.encode(jsonEncode(value))));
    if (uri.path.endsWith('/restore-model') && method == 'POST') {
      final id = body!['sessionId'] as String;
      if (changed.contains(id) || id == 'work') throw StateError('unsafe repeated/work model restore');
      final selected = ModelSelection.fromJson(body['model'])!;
      changed.add(id);
      active[id] = selected;
      return json({'sessionId': id, 'model': selected.toJson()});
    }
    if (uri.path.endsWith('/auxiliary') && method == 'GET') {
      final id = uri.queryParameters['sessionId']!;
      if (forbidden) return json({'error': {'code': 'companion/auxiliary-forbidden'}}, status: 403);
      if (missingSelection && !active.containsKey(id)) {
        return json({'error': {'code': 'companion/auxiliary-model-unavailable'}}, status: 409);
      }
      final selected = active[id] ?? _chatModel;
      final value = {...capability, 'model': selected.model};
      if (unavailable.contains(selected.model)) value.remove('agent');
      return json(value);
    }
    return super.answerUri(method, uri, body);
  }
}

class _ChoiceClient extends _ChatHost {
  _ChoiceClient(this.route) : super(route);
  final _ModelChoiceRoute route;
  static const alternate = ModelSelection(provider: HostModelRoute.provider, model: 'alternate');
  final lookedUp = <String>[];
  @override
  Future<ModelCatalog> listModels() async => ModelCatalog.fromJson({
    'default': _chatModel.toJson(),
    'routableProviders': [HostModelRoute.provider],
    'groups': [
      {'id': HostModelRoute.provider, 'models': [{'id': _chatModel.model}, {'id': alternate.model}]},
    ],
  });
  @override
  Future<SessionProjections?> projections(String sessionId) async {
    lookedUp.add(sessionId);
    final selected = sessionId == 'work' ? alternate : route.active[sessionId] ?? _chatModel;
    return SessionProjections(1, {'modelSelection': {'next': selected.toJson()}});
  }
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
  test('chat preferences reload by Host without touching another Host or the Work default', () async {
    final a = museModelHostKey(const HostRef.ssh('same-label'));
    final b = museModelHostKey(const HostRef.relay('same-label'));
    await saveMuseModelPreference(a, _chatModel);
    final first = ProviderContainer();
    expect((await first.read(museModelPreferenceProvider(a).future))?.model, _chatModel.model);
    expect(await first.read(museModelPreferenceProvider(b).future), isNull);
    first.dispose();
    final second = ProviderContainer();
    expect((await second.read(museModelPreferenceProvider(a).future))?.provider, _chatModel.provider);
    await saveMuseModelPreference(a, null);
    second.invalidate(museModelPreferenceProvider(a));
    expect(await second.read(museModelPreferenceProvider(a).future), isNull);
    second.dispose();
  });
  test('automatic route prefers supported Work and otherwise uses only Host default', () async {
    final client = _ChatHost(HostModelRoute());
    final catalog = await client.listModels();
    final work = ModelSelection(provider: HostModelRoute.provider, model: companionLightModels.first);
    expect(museModelDefault(catalog, work), same(work));
    final wrongRoute = ModelSelection(provider: 'another', model: companionLightModels.first);
    expect(museModelDefault(catalog, wrongRoute), same(catalog.defaultSelection));
    expect(museModelDefault(null, work), isNull);
    await client.close();
  });
  test('auxiliary path follows Work, switches on separate bindings, and never overwrites Work', () async {
    final route = _ModelChoiceRoute();
    final client = _ChoiceClient(route);
    final companion = _Lanes();
    Future<CompanionAuxiliaryCapability?> inspect(ModelSelection? selection) =>
        museChatCapability(client: client, companion: companion, workSession: 'work', explicit: selection, current: () => true);
    final inherited = await inspect(null);
    expect(inherited?.model, _ChoiceClient.alternate.model);
    final separate = await inspect(_chatModel);
    expect(separate?.model, _chatModel.model);
    final restored = await inspect(_ChoiceClient.alternate);
    expect(restored?.model, inherited?.model);
    expect(restored?.sessionId, inherited?.sessionId);
    expect(separate?.sessionId, isNot(inherited?.sessionId));
    expect(route.changed, ['chat-0']);
    expect(client.lookedUp.first, 'work');
    expect(route.requests, isEmpty);
    route.unavailable.add(_ChoiceClient.alternate.model);
    expect((await inspect(_ChoiceClient.alternate))?.agentSupported, false);
    expect((await inspect(null))?.sessionId, separate?.sessionId);
    companion.forceSession = 'work';
    expect(await inspect(_chatModel), isNull);
    await client.close();
  });
  test('a model-less companion can initialize once, but forbidden discovery never mutates', () async {
    final route = _ModelChoiceRoute()..missingSelection = true;
    final client = _ChoiceClient(route);
    final companion = _Lanes();
    Future<CompanionAuxiliaryCapability?> inspect() => museChatCapability(
      client: client,
      companion: companion,
      workSession: 'work',
      explicit: _chatModel,
      current: () => true,
    );
    final initialized = await inspect();
    expect(initialized?.model, _chatModel.model);
    expect((await inspect())?.sessionId, initialized?.sessionId);
    expect(route.changed, hasLength(1));
    route.forbidden = true;
    await expectLater(inspect(), throwsA(isA<CompanionAuxiliaryFailure>()
        .having((e) => e.httpStatus, 'status', 403)));
    expect(route.changed, hasLength(1));
    expect(route.requests, isEmpty);
    await client.close();
  });
  testWidgets('fixed progress query stays closed without host authorization', (tester) async {
    usePhoneView(tester);

    final client = _ChatHost(_LegacyRoute());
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
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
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
    await client.close();
  });
  testWidgets('explicit work is submitted once, ordinary chat has no tools or prior archive', (tester) async {
    usePhoneView(tester);
    final model = _LegacyRoute()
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
    final client = _ChatHost(model);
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
      // This is a legacy Host test; its capability endpoint explicitly returns 404.
      // The generic no-network harness cannot prove that a main pointer is absent.
      final client = DshClient(hostModelConnection(_LegacyRoute()));
      addTearDown(client.close);
      await tester.pumpWidget(
        testApp(
          Scaffold(
            body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
          ),
          overrides: [activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client:client,isLocal:true))), ...h.overrides.skip(1)],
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
