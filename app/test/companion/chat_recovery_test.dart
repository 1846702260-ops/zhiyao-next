import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/work_session_source_state.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_chat_session.dart';
import 'package:dsh_app/ui/companion/muse_model_route.dart';
import 'package:dsh_app/ui/companion/muse_models.dart' show saveMuseModelPreference;
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';
import '../remote/support/ready_mux.dart';

class _HostSwitch extends ActiveHostController {
  @override
  HostRef build() => HostRef.local;
  void switchTo(HostRef next) => state = next;
}

class _Generation extends ReadyMux {
  @override
  MuxGeneration generation = const MuxGeneration(1, 'fixture', '/tmp');
}

class _ChangingHost extends _FlakyHost {
  final _generation = _Generation();
  @override
  _Generation get mux => _generation;

  int catalogs = 0;
  bool wrongModelAck = false;
  ModelSelection fallback = _ModelHost.fallback;
  final pins = <String>[];
  @override
  Future<ModelCatalog> listModels() async {
    catalogs++;
    return ModelCatalog(
      defaultSelection: fallback,
      routableProviders: [fallback.provider],
      groups: const [],
      failures: const [],
    );
  }

  void route(ModelSelection selection) {
    projectionsById['persisted-chat'] = SessionProjections(0, {
      'agentPreset': museChatPresetId,
      'modelSelection': {'lastUsed': selection.toJson(), 'next': selection.toJson()},
    });
  }

  @override
  Future<ModelSelection> setModel(
    String sessionId, {
    required String provider,
    required String model,
    String? reasoningEffort,
  }) async {
    pins.add('$sessionId/$model');
    if (wrongModelAck) return _ModelHost.fallback;
    final selection = ModelSelection(provider: provider, model: model, reasoningEffort: reasoningEffort);
    route(selection);
    return selection;
  }
}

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
  ({int status, String contentType, Stream<List<int>> body}) answerUri(String method, Uri uri, MemoryRow? body) {
    // This is the legacy native Chat fixture: the bridge does not advertise
    // a permanent main Chat pointer. Return an actual legacy route-missing
    // response, not the auxiliary model capability for an unrelated endpoint.
    if (uri.path == '/dsh-go/v1/capabilities' || uri.path == '/dsh-go/v1/zy/main-chat') {
      return (status: 404, contentType: 'application/json',
        body: Stream.value(utf8.encode(jsonEncode({'error': {'code': 'route-not-found'}}))));
    }
    if (uri.path == '/dsh-go/v1/chat/model') {
      return (status: 404, contentType: 'application/json', body: Stream.value(utf8.encode('{}')));
    }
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
      return (status: 200, contentType: 'application/json', body: Stream.value(utf8.encode(jsonEncode(value))));
    }
    return super.answerUri(method, uri, body);
  }
}

class _ModelHost extends DshClient {
  _ModelHost() : super(hostModelConnection(_HostRoute()));

  ModelSelection? nextModel;
  bool failMetadata = false;
  final selected = <ModelSelection>[];

  static const fallback = ModelSelection(provider: 'deepseek-official', model: 'deepseek-v4-pro');
  static const explicit = ModelSelection(provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214');

  @override
  Future<ModelCatalog> listModels() async {
    if (failMetadata) throw StateError('metadata unavailable');
    return const ModelCatalog(
      defaultSelection: fallback,
      routableProviders: ['deepseek-official'],
      groups: [],
      failures: [],
    );
  }

  @override
  Future<SessionProjections?> projections(String sessionId) async {
    if (failMetadata) throw StateError('metadata unavailable');
    return SessionProjections(
      0,
      nextModel == null
          ? {}
          : {
              'modelSelection': {'lastUsed': nextModel!.toJson(), 'next': nextModel!.toJson()},
            },
    );
  }

  Future<bool> select(String sessionId, ModelSelection model) async {
    selected.add(model);
    nextModel = model;
    return true;
  }

  @override
  Future<ModelSelection> setModel(
    String sessionId, {
    required String provider,
    required String model,
    String? reasoningEffort,
  }) async {
    final selection = ModelSelection(provider: provider, model: model, reasoningEffort: reasoningEffort);
    selected.add(selection);
    nextModel = selection;
    return selection;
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
    await expectLater(ensureMuseChatSession(host, storageKey: _chatKey), throwsA(isA<StateError>()));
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
        Scaffold(
          body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
        ),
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
        items: [UserChatItem(seq: 1, time: DateTime(2026), text: 'RESTORED LINE', images: const [], files: const [])],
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
        Scaffold(
          body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
        ),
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

  test('model route follows explicit choice, returns to default and keeps old behavior on metadata failure', () async {
    final host = _ModelHost();
    // Explicit selection is applied to this session only.
    expect(await reconcileMuseChatModel(host, 'chat-1', _ModelHost.explicit, selectModel: host.select), isTrue);
    expect(host.selected.single, _ModelHost.explicit);
    expect(host.nextModel, _ModelHost.explicit);

    // Switching back to "follow Host default" corrects a stale explicit pin.
    host.selected.clear();
    expect(await reconcileMuseChatModel(host, 'chat-1', null, selectModel: host.select), isTrue);
    expect(host.selected.single, _ModelHost.fallback);
    expect(host.nextModel, _ModelHost.fallback);

    // Already on the default: no redundant selection request.
    host.selected.clear();
    expect(await reconcileMuseChatModel(host, 'chat-1', null, selectModel: host.select), isTrue);
    expect(host.selected, isEmpty);

    // Host-side external change while explicit preference is active: keeps
    // the user's explicit choice rather than silently following the change.
    host.nextModel = _ModelHost.fallback;
    host.selected.clear();
    expect(await reconcileMuseChatModel(host, 'chat-1', _ModelHost.explicit, selectModel: host.select), isTrue);
    expect(host.selected.single, _ModelHost.explicit);

    // The displayed default follows a valid live Work selection even when
    // the host default and previous Chat selection are different.
    const work = ModelSelection(provider: 'custom-q4', model: 'Qwen4-local', reasoningEffort: 'high');
    final catalog = ModelCatalog.fromJson({
      'default': _ModelHost.fallback.toJson(),
      'routableProviders': ['custom-q4','deepseek-official'],
      'groups': [
        {'id':'custom-q4', 'models':[{'id':'Qwen4-local','name':'Q4','reasoning':{'efforts':[{'id':'high'}]}}]},
        {'id':'deepseek-official','models':[{'id':'deepseek-v4-pro','name':'DeepSeek'}]},
      ],
      'failures':[],
    });
    host.selected.clear();
    expect(await reconcileMuseChatModel(host, 'chat-1', null, catalog: catalog,
      work: work, selectModel: host.select), isTrue);
    expect(host.selected.single, same(work));
    expect(host.nextModel!.reasoningEffort, 'high');

    // Metadata unavailable: report unverified without throwing, so the caller
    // does not cache the route and retries on a later send.
    host.failMetadata = true;
    expect(await reconcileMuseChatModel(host, 'chat-1', null, selectModel: host.select), isFalse);
    await host.close();
  });

  testWidgets('explicit rejected model ack retains draft and never sends on another route', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({_chatKey:'persisted-chat'});
    await saveMuseModelPreference(_hostKey, _ModelHost.explicit);
    final host = _ChangingHost()..wrongModelAck=true;
    final sender = FakeChatController('persisted-chat',
        const ChatState(loading:false, connection:DshConnectionState.connected));
    await tester.pumpWidget(testApp(
      Scaffold(body:MuseChat(onOpenLeft:(){},onOpenRight:(){},
        drawerAction:ValueNotifier((CompanionDrawerAction.newChat,0)))),
      overrides:[
        readListLiveConnectionProvider.overrideWithValue(null),
        settingsProvider.overrideWith(()=>TestSettings(const AppSettings(loaded:true))),
        activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client:host,isLocal:true))),
        currentSessionProvider.overrideWith(()=>FixedSession('project-A')),
        chatProvider.overrideWith2((id)=>sender),
      ],
    ));
    await pumpFrames(tester,20);
    await tester.enterText(find.byType(TextField),'保留待发原文');
    tester.widget<Composer>(find.byType(Composer)).onSend();
    await pumpFrames(tester,20);
    expect(host.pins,['persisted-chat/${_ModelHost.explicit.model}']);
    expect(sender.sent,isEmpty);
    expect(tester.widget<TextField>(find.byType(TextField)).controller?.text,'保留待发原文');
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  testWidgets('an explicit follow-up with the same text is sent after the first one settles', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({_chatKey: 'persisted-chat'});
    final host = _FlakyHost();
    final sender = FakeChatController(
      'persisted-chat',
      const ChatState(loading: false, connection: DshConnectionState.connected),
    );
    final gate = Completer<bool>();
    sender.sendResult = gate.future;
    final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
        ),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: host, isLocal: true))),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
          chatProvider.overrideWith2((id) => sender),
        ],
      ),
    );
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 300));
    await pumpFrames(tester);

    final composer = find.byType(Composer);
    await tester.enterText(find.byType(TextField), '同一句话');
    tester.widget<Composer>(composer).onSend();
    await pumpFrames(tester);
    expect(sender.sent, ['同一句话']);

    // Tap send again while the first send is still awaiting delivery.
    await tester.enterText(find.byType(TextField), '同一句话');
    tester.widget<Composer>(composer).onSend();
    await pumpFrames(tester);
    expect(sender.sent, ['同一句话']);

    await tester.enterText(find.byType(TextField), '第三句');
    tester.widget<Composer>(composer).onSend();
    await tester.enterText(find.byType(TextField), '未发送草稿');
    gate.complete(true);
    await pumpFrames(tester);
    await tester.pump(const Duration(milliseconds: 400));
    await pumpFrames(tester);
    expect(sender.sent, ['同一句话', '同一句话', '第三句']);
    expect(find.text('未发送草稿'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await host.close();
  });

  for (final scenario in ['default', 'reconnect', 'unknown', 'cancel', 'host', 'chat']) {
    testWidgets('Chat real send entry $scenario', (tester) async {
      usePhoneView(tester);
      SharedPreferences.setMockInitialValues({_chatKey: 'persisted-chat'});
      final hosts = _HostSwitch();
      final host = _ChangingHost()..route(_ModelHost.fallback);
      final sender = FakeChatController(
        'persisted-chat',
        const ChatState(loading: false, connection: DshConnectionState.connected),
      );
      final gate = Completer<bool>();
      sender.sendResult = gate.future;
      final action = ValueNotifier((CompanionDrawerAction.newChat, 0));
      await tester.pumpWidget(
        testApp(
          Scaffold(
            body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: action),
          ),
          overrides: [
            activeHostProvider.overrideWith(() => hosts),
            readListLiveConnectionProvider.overrideWithValue(null),
            settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
            activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: host, isLocal: true))),
            currentSessionProvider.overrideWith(() => FixedSession('project-A')),
            chatProvider.overrideWith2(
              (id) => id == 'persisted-chat' ? sender : FakeChatController(id, const ChatState(loading: false)),
            ),
          ],
        ),
      );
      await pumpFrames(tester);
      await tester.pump(const Duration(milliseconds: 300));
      await pumpFrames(tester);

      final composer = find.byType(Composer);
      await tester.enterText(find.byType(TextField), '同一句话');
      tester.widget<Composer>(composer).onSend();
      await pumpFrames(tester);
      expect(sender.sent, ['同一句话']);

      await tester.enterText(find.byType(TextField), '第二次');
      tester.widget<Composer>(composer).onSend();
      await pumpFrames(tester);
      final scope = ProviderScope.containerOf(tester.element(composer));
      void open(String id) =>
          scope.read(museChatOpenProvider.notifier).open(MuseChatOpenRequest(hostKey: _hostKey, chatSessionId: id));
      if (scenario == 'host') hosts.switchTo(const HostRef.relay('other'));
      if (scenario == 'chat') {
        host.projectionsById['other-chat'] = SessionProjections(0, {'agentPreset': museChatPresetId});
        open('other-chat');
      }
      await pumpFrames(tester, 12);
      if (scenario == 'reconnect') host.mux.generation = const MuxGeneration(2, 'next', '/tmp');
      if (scenario == 'default') host.fallback = _ModelHost.explicit;
      if (scenario == 'cancel') {
        sender.emit(const ChatState(loading: false, connection: DshConnectionState.connected, running: true));
        await pumpFrames(tester);
        tester.widget<Composer>(composer).onStop();
      }
      gate.complete(scenario != 'unknown');
      await pumpFrames(tester, 20);
      if (scenario == 'host' || scenario == 'chat') {
        expect(find.textContaining('草稿 · 第二次'), findsNothing);
        if (scenario == 'host') hosts.switchTo(HostRef.local);
        if (scenario == 'chat') open('persisted-chat');
        await pumpFrames(tester, 20);
      }
      if (scenario == 'default') {
        expect(sender.sent, ['同一句话', '第二次']);
        await tester.enterText(find.byType(TextField), '第三次');
        tester.widget<Composer>(composer).onSend();
        await pumpFrames(tester, 20);
        expect(host.catalogs, 3);
        expect(host.pins, ['persisted-chat/${_ModelHost.explicit.model}']);
        expect(sender.sent.length, 3);
      } else {
        expect(sender.sent, ['同一句话']);
        expect(find.textContaining('草稿 · 第二次'), findsOneWidget);
      }
      await tester.pumpWidget(const SizedBox.shrink());
      await host.close();
    });
  }

  test('task receipt events parse, stay idempotent and never regress a newer seq', () {
    final event = parseTaskReceiptEvent({
      'v': 1,
      'kind': 'task-receipt',
      'reviewId': 'rcpt-muse-abc',
      'taskId': 'muse-abc',
      'state': 'verified',
      'verified': true,
      'summary': '已查到结果 42',
      'message': '已按计划核验通过',
      'stopReason': 'verified',
      'reviewMode': 'receipt',
      'reviewBlockedReason': 'chat_model_not_in_task_budget',
      'at': '2026-12-28T03:00:00Z',
    }, eventSeq: 12);
    expect(event, isNotNull);
    expect(event!.state, 'verified');
    expect(event.verified, isTrue);
    expect(event.eventSeq, 12);
    expect(event.reviewId, 'rcpt-muse-abc');

    expect(parseTaskReceiptEvent({'v': 2, 'kind': 'task-receipt', 'state': 'verified'}), isNull);
    expect(parseTaskReceiptEvent({'v': 1, 'kind': 'other'}), isNull);

    final pending = parseTaskReceiptEvent({
      'v': 1,
      'kind': 'task-receipt',
      'reviewId': 'rcpt-muse-pending',
      'taskId': 'muse-pending',
      'state': 'unverified',
      'verified': false,
      'message': '未取得可交付的完整结论待核',
      'verification': {'level': 'plan-verified', 'planVerified': true, 'needsConclusion': true},
      'plan': {
        'steps': [
          {
            'proof': 'artifact',
            'expect': '确认报告文件写入',
            'status': 'verified',
            'refs': [2],
            'finding': '已写入但无结论',
          },
        ],
      },
      'resultRef': {'kind': 'plan', 'workSessionId': 'ws-synthetic', 'link': 'dsh-work://session/ws-synthetic'},
    }, eventSeq: 5);
    expect(pending, isNotNull);
    expect(pending!.needsConclusion, isTrue);
    expect(pending.verificationLevel, 'plan-verified');
    expect(pending.planSteps.single.finding, '已写入但无结论');
    expect(pending.resultRefLink, 'dsh-work://session/ws-synthetic');

    // A delivered model review is final: a deterministic receipt must not
    // overwrite or hide that delivered answer.
    const modelTask = MuseTask(
      taskId: 'muse-abc',
      requestId: 'req-12345678',
      chatSessionId: 'session-1',
      goal: 'g',
      status: MuseTaskStatus.completed,
      reviewState: 'delivered',
      reviewMode: 'model',
      deliveredMessageId: 'msg-1',
    );
    expect(modelTask.withReceiptEvent(event).receipt, isNull);

    const base = MuseTask(
      taskId: 'muse-abc',
      requestId: 'req-12345678',
      chatSessionId: 'session-1',
      goal: 'g',
      status: MuseTaskStatus.completed,
    );
    final merged = base.withReceiptEvent(event);
    expect(merged.receipt?.eventSeq, 12);
    final older = parseTaskReceiptEvent({
      'v': 1,
      'kind': 'task-receipt',
      'reviewId': 'rcpt-muse-abc',
      'taskId': 'muse-abc',
      'state': 'incomplete',
      'verified': false,
    }, eventSeq: 9)!;
    expect(merged.withReceiptEvent(older).receipt?.eventSeq, 12);
    expect(merged.withReceiptEvent(event).receipt?.reviewId, 'rcpt-muse-abc');
  });

  testWidgets('control card shows receipt result and verification level without faking a reply', (tester) async {
    usePhoneView(tester);
    const control = MuseTaskControl(
      mode: 'analysis',
      source: 'zhiyao',
      provider: 'antdigital-maas',
      model: 'deepseek-v4.1-flash-1214',
      reasoningEffort: 'off',
      supplementAccepted: false,
      review: 'queued',
      reviewId: 'notice-1',
    );
    const receipt = MuseTaskReceipt(
      state: 'verified',
      verified: true,
      summary: '已查到结果 42',
      reviewMode: 'receipt',
      reviewBlockedReason: 'chat_model_not_in_task_budget',
      reviewId: 'rcpt-muse-abc',
      eventSeq: 12,
    );
    const task = MuseTask(
      taskId: 'muse-abc',
      requestId: 'req-12345678',
      chatSessionId: 'session-1',
      goal: '查一下',
      status: MuseTaskStatus.completed,
      control: control,
      reviewState: 'delivered',
      reviewMode: 'receipt',
      receipt: receipt,
      receiptEventSeq: 12,
      workSessionId: 'work-1',
      workCreated: true,
    );
    await tester.pumpWidget(
      testApp(
        const Scaffold(
          body: SingleChildScrollView(
            child: MuseTaskCard(taskId: 'muse-abc', session: 'work-1', control: true, task: task),
          ),
        ),
        overrides: [settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true)))],
      ),
    );
    await pumpFrames(tester);
    expect(find.text('已查到结果 42'), findsOneWidget);
    expect(find.textContaining('已核验执行回执'), findsOneWidget);
    expect(find.textContaining('未做模型复核'), findsOneWidget);
    expect(find.textContaining('已模型复核并送达'), findsNothing);

    // Pending-conclusion receipt: shows "待核" and links back to native Work.
    const pendingTask = MuseTask(
      taskId: 'muse-pending',
      requestId: 'req-pending-1',
      chatSessionId: 'session-1',
      goal: '写报告',
      status: MuseTaskStatus.completed,
      control: control,
      reviewState: 'delivered',
      reviewMode: 'receipt',
      receiptEventSeq: 14,
      receipt: MuseTaskReceipt(
        state: 'unverified',
        verified: false,
        message: '未取得可交付的完整结论待核',
        verificationLevel: 'plan-verified',
        planVerified: true,
        needsConclusion: true,
        planSteps: [
          MuseReceiptStep(expect: '确认报告文件写入', status: 'verified', finding: '已写入但无结论', refs: [2]),
        ],
        resultRefLink: 'dsh-work://session/ws-synthetic',
        resultRefWorkSessionId: 'ws-synthetic',
        reviewMode: 'receipt',
        eventSeq: 14,
      ),
    );
    await tester.pumpWidget(
      testApp(
        const Scaffold(
          body: SingleChildScrollView(
            child: MuseTaskCard(taskId: 'muse-pending', session: 'ws-synthetic', control: true, task: pendingTask),
          ),
        ),
        overrides: [settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true)))],
      ),
    );
    await pumpFrames(tester);
    expect(find.textContaining('待核：未取得可交付的完整结论'), findsOneWidget);
    expect(find.text('未取得可交付的完整结论待核'), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-open-work')), findsOneWidget);

    const failed = MuseTask(
      taskId: 'muse-def',
      requestId: 'req-87654321',
      chatSessionId: 'session-1',
      goal: '查一下',
      status: MuseTaskStatus.failed,
      control: control,
      receipt: MuseTaskReceipt(state: 'failed', verified: false, message: '页面打不开'),
    );
    await tester.pumpWidget(
      testApp(
        const Scaffold(
          body: SingleChildScrollView(
            child: MuseTaskCard(taskId: 'muse-def', session: 'work-1', control: true, task: failed),
          ),
        ),
        overrides: [settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true)))],
      ),
    );
    await pumpFrames(tester);
    expect(find.textContaining('执行失败回执'), findsOneWidget);
    expect(find.textContaining('失败不是成功'), findsOneWidget);
    expect(find.text('页面打不开'), findsOneWidget);
  });
}
