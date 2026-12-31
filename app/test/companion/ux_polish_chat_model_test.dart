// EC0.9 UX polish: the Chat page's bottom model pill is wired to the same
// independent Chat preference as the right-drawer MuseModelTile (shared Work
// catalogue/credentials, per-Host saved selection) and never writes the Work
// conversation's model or the new-chat pending selection.

import 'dart:convert';

import 'package:dsh_app/companion/companion_state.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/models_state.dart';
import 'package:dsh_app/ui/chat/model_sheet.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_models.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';

class _SwitchHost extends ActiveHostController {
  _SwitchHost(this.initial);

  final HostRef initial;

  @override
  HostRef build() => initial;

  void set(HostRef host) => state = host;
}

class _Binding extends CompanionSessions {
  @override
  Map<String, CompanionBinding> build() => {};
}

final _catalog = ModelCatalog(
  defaultSelection: const ModelSelection(
    provider: 'deepseek-official',
    model: 'deepseek-v4-pro',
    reasoningEffort: 'high',
  ),
  routableProviders: const ['deepseek-official'],
  groups: const [
    ProviderGroup('deepseek-official', 'DeepSeek', [
      ModelInfo(
        provider: 'deepseek-official',
        id: 'deepseek-v4-pro',
        name: 'DeepSeek-V4-Pro',
        description: '更强的推理与编码',
        efforts: [ReasoningEffort('off', 'Off', null), ReasoningEffort('high', 'High', null)],
        defaultEffort: 'high',
      ),
      ModelInfo(
        provider: 'deepseek-official',
        id: 'deepseek-flash',
        name: 'DeepSeek-V41-Flash',
        description: '更快、更省',
        efforts: [ReasoningEffort('off', 'Off', null), ReasoningEffort('high', 'High', null)],
        defaultEffort: 'high',
      ),
    ]),
  ],
  failures: const [],
);

Future<ChatHarness> _pumpMuseChat(WidgetTester tester, _SwitchHost activeHost, {bool isolatedPill = false}) async {
  usePhoneView(tester);
  mockClipboard(tester);
  final harness = ChatHarness(
    session: 's1',
    states: {'s1': const ChatState(loading: false, connection: DshConnectionState.connected)},
    catalog: _catalog,
    extra: [activeHostProvider.overrideWith(() => activeHost), companionSessionsProvider.overrideWith(_Binding.new),
      // The stand-alone UI harness does not implement remote projections.
      // This fixture represents a successful lookup with no Work selection;
      // a network error is separately an unverified (not Host default) state.
      museWorkModelProvider('s1').overrideWith((ref) async => null)],
  );
  await tester.pumpWidget(
    testApp(
      Scaffold(
        body: isolatedPill
            ? const Center(child: MuseChatModelPill())
            : MuseChat(
                onOpenLeft: () {},
                onOpenRight: () {},
                drawerAction: ValueNotifier((CompanionDrawerAction.newChat, 0)),
              ),
      ),
      overrides: harness.overrides,
    ),
  );
  await pumpFrames(tester, 10);
  return harness;
}

ModelSelection? _pillSelection(WidgetTester tester) =>
    tester.widget<ComposerModelPill>(find.byType(ComposerModelPill)).selection;

void main() {
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('Chat plus opens four actions without a model footer', (tester) async {
    final harness = await _pumpMuseChat(tester, _SwitchHost(HostRef.local));
    await tester.enterText(find.byType(TextField), 'draft');
    await pumpFrames(tester, 8);
    expect(find.byType(MuseChatModelPill), findsNothing);
    final plus = find.byKey(const ValueKey('muse-plus'));
    await tester.tap(plus);
    await pumpFrames(tester, 8);
    for (final label in ['相机', '相册', '文件', '打电话']) {
      expect(find.text(label), findsOneWidget);
    }
    for (final label in ['相机', '相册', '文件']) {
      await tester.tap(find.text(label));
      await tester.pump();
    }
    expect(harness.picker.calls, hasLength(3));
    await tester.tap(plus);
    await pumpFrames(tester, 6);
    expect(find.text('相机'), findsNothing);
    expect(find.text('draft'), findsOneWidget);
  });

  testWidgets('Standalone Chat model control saves a per-Host Chat choice and leaves Work untouched', (tester) async {
    final active = _SwitchHost(HostRef.local);
    final harness = await _pumpMuseChat(tester, active, isolatedPill: true);

    expect(find.byType(MuseChatModelPill), findsOneWidget);
    expect(_pillSelection(tester)?.model, 'deepseek-v4-pro', reason: 'no Chat choice yet: Host default');

    await tester.tap(find.byKey(const ValueKey('composer-model')));
    await pumpFrames(tester, 8);
    expect(find.text('V4 Pro'), findsOneWidget);
    expect(find.text('V41 Flash'), findsOneWidget);
    await tester.tap(find.text('V41 Flash'));
    await pumpFrames(tester, 6);
    await tester.tap(find.text('保存'));
    await pumpFrames(tester, 10);

    final prefs = await SharedPreferences.getInstance();
    final keyA = 'muse.model.v1.${museModelHostKey(HostRef.local)}';
    final saved = ModelSelection.fromJson(jsonDecode(prefs.getString(keyA)!));
    expect(saved?.model, 'deepseek-flash');
    expect(_pillSelection(tester)?.model, 'deepseek-flash');
    // Work's own model setter and the new-chat pending model were never written.
    expect(harness.controllers['s1']?.models ?? const <ModelSelection>[], isEmpty);
    final container = ProviderScope.containerOf(tester.element(find.byType(MuseChatModelPill)));
    expect(container.read(pendingModelProvider), isNull);

    // Another Host starts without a Chat choice; going back restores A's.
    final keyB = 'muse.model.v1.${museModelHostKey(const HostRef.relay('other'))}';
    active.set(const HostRef.relay('other'));
    await pumpFrames(tester, 8);
    expect(prefs.getString(keyB), isNull);
    expect(_pillSelection(tester)?.model, 'deepseek-v4-pro');
    active.set(HostRef.local);
    await pumpFrames(tester, 8);
    expect(_pillSelection(tester)?.model, 'deepseek-flash');
    expect(harness.controllers['s1']?.models ?? const <ModelSelection>[], isEmpty);
    expect(tester.takeException(), isNull);
  });

  testWidgets('right-drawer model tile shows the clear current Chat model and reset returns to the fallback', (
    tester,
  ) async {
    final active = _SwitchHost(HostRef.local);
    final hostKey = museModelHostKey(HostRef.local);
    await saveMuseModelPreference(
      hostKey,
      const ModelSelection(provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high'),
    );
    usePhoneView(tester);
    final harness = ChatHarness(catalog: _catalog, extra: [activeHostProvider.overrideWith(() => active)]);
    await tester.pumpWidget(
      testApp(
        const Scaffold(body: Center(child: MuseModelTile())),
        overrides: harness.overrides,
      ),
    );
    await pumpFrames(tester, 10);
    expect(find.byKey(const ValueKey('muse-chat-model')), findsOneWidget);
    expect(find.text('聊天模型'), findsOneWidget);
    expect(find.textContaining('V4 Pro'), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-reset-chat-model')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('muse-reset-chat-model')));
    await pumpFrames(tester, 10);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('muse.model.v1.$hostKey'), isNull);
    expect(find.textContaining('默认'), findsOneWidget, reason: 'fallback shows it is the default');
    expect(tester.takeException(), isNull);
  });
  testWidgets('only an actual effort touch marks a Chat model choice as a manual override', (tester) async {
    usePhoneView(tester);
    final active=_SwitchHost(HostRef.local);
    final harness=ChatHarness(catalog:_catalog, extra:[activeHostProvider.overrideWith(()=>active)]);
    final received=<(ModelSelection,bool)>[];
    await tester.pumpWidget(testApp(
      Scaffold(body:Center(child:ComposerModelPill(
        selection:_catalog.defaultSelection, confirmSelection:true,allowAccountSetup:false,
        onSelected:(_)=>fail('Detailed selection should be delivered instead'),
        onSelectedWithEffort:(selection,touched)=>received.add((selection,touched)),
      ))),overrides:harness.overrides));
    await pumpFrames(tester,8);
    await tester.tap(find.byKey(const ValueKey('composer-model')));
    await pumpFrames(tester,8);
    await tester.tap(find.text('V41 Flash'));
    await pumpFrames(tester,6);
    await tester.tap(find.text('保存'));
    await pumpFrames(tester,10);
    expect(received.single.$1.model,'deepseek-flash');
    expect(received.single.$1.reasoningEffort,isNotNull);
    expect(received.single.$2,isFalse,reason:'starting/default effort is not an explicit touch');
    await tester.tap(find.byKey(const ValueKey('composer-model')));
    await pumpFrames(tester,8);
    await tester.tap(find.text('不思考'));
    await pumpFrames(tester,6);
    await tester.tap(find.text('保存'));
    await pumpFrames(tester,10);
    expect(received.last.$1.reasoningEffort,'off');
    expect(received.last.$2,isTrue);
  });

  testWidgets('explicit effort remains saved when an older or unavailable owner policy cannot be confirmed', (tester) async {
    final active=_SwitchHost(HostRef.local);
    await _pumpMuseChat(tester,active,isolatedPill:true);
    await tester.tap(find.byKey(const ValueKey('composer-model')));
    await pumpFrames(tester,8);
    await tester.tap(find.text('不思考'));
    await pumpFrames(tester,6);
    await tester.tap(find.text('保存'));
    await pumpFrames(tester,10);
    final saved=(await SharedPreferences.getInstance()).getString('muse.model.v1.${museModelHostKey(HostRef.local)}');
    expect(saved,isNotNull);
    expect(ModelSelection.fromJson(jsonDecode(saved!))?.reasoningEffort,'off');
  });

}
