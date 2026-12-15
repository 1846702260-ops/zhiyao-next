import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/companion/companion_local.dart';
import 'package:dsh_app/companion/companion_memory.dart';
import 'package:dsh_app/companion/companion_pack.dart';
import 'package:dsh_app/companion/companion_state.dart';
import 'package:dsh_app/state/companion_agent_state.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/companion/companion_log.dart';

import '../chat/support/sample_chat.dart';

import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/voice_state.dart';
import 'package:dsh_app/voice/voice_bridge.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart';
import 'package:dsh_app/ui/companion/companion_page.dart';
import 'package:dsh_app/ui/pets/pet_picker.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sqlite3/sqlite3.dart';

import '../chat/support/harness.dart';
import '../pets/support.dart' as pets;

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  testWidgets('host transcript is opt-in, role-bound and never reads the work session', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({'companion_mode': 'full'});
    final root = Directory.systemTemp.createTempSync('companion-host');
    final owner = CompanionMemoryOwner(
      CompanionMemoryStore(sqlite3.openInMemory(), nowMilliseconds: () => DateTime.now().millisecondsSinceEpoch),
      CompanionLocal.at(root),
    );
    addTearDown(() {
      owner.dispose();
      root.deleteSync(recursive: true);
    });
    final pack = pets.diskPack('spark');
    await pets.warmSheets(tester, pack);
    final harness = ChatHarness(
      session: 'work',
      states: {
        'work': ChatState(loading: false, items: [user(1, 'work-only')]),
        'paired': ChatState(loading: false, items: [user(1, 'room-only')]),
      },
      extra: [
        ...pets.petOverrides(pack: pack, clock: pets.TestClock()),
        companionChatArchiveProvider.overrideWithValue(
          () async => (root: root, character: const CompanionCharacter(), source: 'bound', legacy: const <Never>[]),
        ),
        companionMemoryOwnerProvider(root.absolute.path).overrideWith((ref) => owner),
        companionCharacterChatIdProvider('bound').overrideWithValue('paired'),
        voiceCapabilitiesProvider.overrideWith((ref) async => VoiceCapabilities.none),
      ],
    );
    await tester.pumpWidget(testApp(const Scaffold(body: CompanionHomePage()), overrides: harness.overrides));
    final container = ProviderScope.containerOf(tester.element(find.byType(CompanionHomePage)), listen: false);
    container.read(homeTabProvider.notifier).select(HomeTab.companion);
    await pumpFrames(tester);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await pumpFrames(tester);
    expect(harness.controllers, isEmpty);
    expect(container.exists(companionAgentProvider), isFalse);
    await tester.tap(find.text('聊天记录'));
    await pumpFrames(tester);
    expect(harness.controllers.keys, ['paired']);
    expect(find.text('room-only'), findsOneWidget);
    expect(find.text('work-only'), findsNothing);
    expect(container.exists(companionAgentProvider), isFalse);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('chat reads locally, streams one room turn and retains draft across tabs', (tester) async {
    SharedPreferences.setMockInitialValues({'companion_mode': 'light'});
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('dsh/companion_reminders'), (
      call,
    ) async {
      if (call.method == 'clock') {
        return {'utcMs': DateTime.now().millisecondsSinceEpoch, 'zoneId': 'Asia/Shanghai', 'offsetSeconds': 28800};
      }
      if (call.method == 'capabilities') return {'executorId': 'test'};
      return null;
    });
    usePhoneView(tester);
    final pack = pets.diskPack('spark');
    await pets.warmSheets(tester, pack);
    final root = Directory.systemTemp.createTempSync('companion-tab');
    final owner = CompanionMemoryOwner(
      CompanionMemoryStore(sqlite3.openInMemory(), nowMilliseconds: () => DateTime.now().millisecondsSinceEpoch),
      CompanionLocal.at(root),
    );
    addTearDown(() {
      owner.dispose();
      root.deleteSync(recursive: true);
    });
    final stream = StreamController<List<int>>();
    var count = 0;
    final harness = ChatHarness(
      connected: false,
      extra: [
        ...pets.petOverrides(pack: pack, clock: pets.TestClock()),
        companionChatArchiveProvider.overrideWithValue(
          () async => (
            root: root,
            character: const CompanionCharacter(name: '知遥'),
            source: 'tab-test',
            legacy: const <Never>[],
          ),
        ),
        companionMemoryOwnerProvider(root.absolute.path).overrideWith((ref) => owner),
        voiceCapabilitiesProvider.overrideWith((ref) async => VoiceCapabilities.none),
        companionLightClientProvider.overrideWithValue(
          () => MockClient.streaming((request, body) async {
            count++;
            return http.StreamedResponse(
              stream.stream,
              200,
              headers: {'content-type': 'text/event-stream; charset=utf-8'},
            );
          }),
        ),
      ],
    );
    await tester.pumpWidget(
      testApp(const Scaffold(resizeToAvoidBottomInset: false, body: CompanionHomePage()), overrides: harness.overrides),
    );
    final container = ProviderScope.containerOf(tester.element(find.byType(CompanionHomePage)), listen: false);
    final tabs = container.read(homeTabProvider.notifier);
    tabs.select(HomeTab.companion);
    await pumpFrames(tester);
    expect(container.exists(companionAgentProvider), isFalse);
    expect(owner.store.companionCharacterIdForSource('tab-test'), isNull);
    expect(tester.widget<PetPreview>(find.byType(PetPreview)).pack?.id, 'spark');
    expect(find.byType(CompanionPage), findsNothing);
    final editor = find.descendant(
      of: find.byKey(const ValueKey('companion-composer')),
      matching: find.byType(TextField),
    );
    await tester.enterText(editor, '你好');
    tabs.select(HomeTab.chat);
    await tester.pump();
    tabs.select(HomeTab.companion);
    await pumpFrames(tester);
    expect(count, 0);
    expect(find.text('你好'), findsOneWidget);
    tester.view.viewInsets = const FakeViewPadding(bottom: 600);
    await pumpFrames(tester);
    expect(tester.getBottomLeft(editor).dy, lessThanOrEqualTo(544));
    final button = find.descendant(
      of: find.byKey(const ValueKey('companion-composer')),
      matching: find.bySemanticsLabel('发送'),
    );
    expect(button, findsOneWidget);
    await tester.tap(button);
    Future<void> drainUntil(bool Function() ready) async {
      for (var i = 0; i < 50 && !ready(); i++) {
        await tester.pump(const Duration(milliseconds: 20));
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10)));
      }
      await tester.pump();
      expect(ready(), isTrue);
    }

    await drainUntil(() => count == 1);
    expect(count, 1);
    void push(Map<String, Object?> event) =>
        stream.add(utf8.encode('event: ${event["type"]}\ndata: ${jsonEncode(event)}\n\n'));
    push({
      'type': 'message_start',
      'message': {
        'id': 'reply1',
        'role': 'assistant',
        'content': [],
        'usage': {'input_tokens': 10, 'output_tokens': 0},
      },
    });
    push({
      'type': 'content_block_start',
      'index': 0,
      'content_block': {'type': 'text', 'text': ''},
    });
    void delta(String text) => push({
      'type': 'content_block_delta',
      'index': 0,
      'delta': {'type': 'text_delta', 'text': text},
    });
    delta('你好呀');
    await pumpFrames(tester);
    expect(find.text('你好呀'), findsOneWidget);
    delta('，我在。');
    push({'type': 'content_block_stop', 'index': 0});
    push({
      'type': 'message_delta',
      'delta': {'stop_reason': 'end_turn'},
      'usage': {'output_tokens': 6, 'input_tokens': 10},
    });
    push({'type': 'message_stop'});
    unawaited(stream.close());
    await drainUntil(() => !container.read(companionAgentProvider).running);
    await pumpFrames(tester, 10);
    tabs.select(HomeTab.chat);
    await tester.pump();
    tabs.select(HomeTab.companion);
    await pumpFrames(tester);
    expect(count, 1);
    expect(find.text('你好呀，我在。'), findsOneWidget);
    expect(owner.store.messages().map((r) => r['text']), ['你好', '你好呀，我在。']);
    final role = owner.store.companionCharacterIdForSource('tab-test')!;
    expect(companionSavedLightEntries(owner.store, role, legacyName: 'legacy').map((e) => e.text), ['你好', '你好呀，我在。']);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump(const Duration(minutes: 3));
    expect(count, 1);
    await tester.pumpWidget(const SizedBox.shrink());
    await pumpFrames(tester);
  });
}
