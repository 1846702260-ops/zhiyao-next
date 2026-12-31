// EC0.9 UX polish on the Work page: the duplicated memory summary strip and
// 插件 capsule are gone from the main page, real memory tool calls raise a
// brief low-attention hint (success/failure) and disappear, while plugin
// drawers and quick panel entries stay untouched.

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/plugins/native/native_model.dart';
import 'package:dsh_app/plugins/native/native_state.dart';
import 'package:dsh_client/dsh_client.dart' show ToolChatItem, ToolStatus;
import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/plugins/native/composer_strip.dart';
import 'package:dsh_app/ui/plugins/native/native_composer_bar.dart';
import 'package:dsh_app/ui/plugins/native/composer_capsules.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../plugins/native/support.dart';
import 'support/harness.dart';
import 'support/sample_chat.dart';

Future<ChatHarness> _pumpWork(WidgetTester tester, {ChatState? state}) async {
  usePhoneView(tester);
  mockClipboard(tester);
  final harness = ChatHarness(session: 's1', states: {'s1': state ?? const ChatState(loading: false)});
  await tester.pumpWidget(testApp(const ChatScreen(), overrides: harness.overrides));
  await pumpFrames(tester);
  return harness;
}

void main() {
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('memory summary detection matches the memory strip but not other plugin lines', () {
    NativeStrip strip(String package, String id) => NativeStrip(package: package, id: id, text: '');
    expect(isMemoryStatusStrip(strip('memos', 'summary'), '记忆 6 条 · 正常'), isTrue);
    expect(isMemoryStatusStrip(strip('memos', 'summary'), '记忆 6 条'), isTrue);
    expect(isMemoryStatusStrip(strip('other', 'line'), 'Memory 12 entries · synced'), isTrue);
    expect(isMemoryStatusStrip(strip('memory-plugin', 'line'), '已更新'), isTrue);
    expect(isMemoryStatusStrip(strip('usage', 'line'), '本对话 ¥0.42 · 今日 ¥3.1'), isFalse);
    expect(isMemoryStatusStrip(strip('other', 'line'), '插件已加载 · 正常'), isFalse);
  });

  testWidgets('ComposerStripSlot hides only the memory strip when asked', (tester) async {
    usePhoneView(tester);
    final memory = NativeStrip(package: 'memos-plugin', id: 'summary', text: '记忆 6 条 · 正常');
    final other = NativeStrip(package: 'usage-plugin', id: 'line', text: '本对话 ¥0.42 · 今日 ¥3.1');
    final bridge = FakeBridge(
      contributions([
        plugin('memos-plugin', title: '记忆', strip: [
          {'id': 'summary', 'text': memory.text, 'live': false},
        ]),
        plugin('usage-plugin', title: '用量', strip: [
          {'id': 'line', 'text': other.text, 'live': false},
        ]),
      ]),
    );
    final overrides = [
      ...nativeOverrides(bridge),
      nativeStripsProvider.overrideWith((ref) => [memory, other]),
    ];

    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: Center(
            child: SizedBox(
              width: 360,
              child: ComposerStripSlot(
                key: const ValueKey('slot-hidden'),
                sessionId: 's1',
                visible: true,
                hideMemory: true,
              ),
            ),
          ),
        ),
        overrides: overrides,
      ),
    );
    await pumpFrames(tester);
    expect(find.byType(ComposerStrip), findsOneWidget);
    expect(find.text('本对话 ¥0.42 · 今日 ¥3.1'), findsOneWidget);
    expect(find.text('记忆 6 条 · 正常'), findsNothing);

    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: Center(
            child: SizedBox(
              width: 360,
              child: ComposerStripSlot(
                key: const ValueKey('slot-shown'),
                sessionId: 's1',
                visible: true,
              ),
            ),
          ),
        ),
        overrides: overrides,
      ),
    );
    await pumpFrames(tester);
    expect(find.text('记忆 6 条 · 正常'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: Center(
            child: SizedBox(
              width: 360,
              child: ComposerStripSlot(
                key: const ValueKey('slot-memory-only'),
                sessionId: 's1',
                visible: true,
                hideMemory: true,
              ),
            ),
          ),
        ),
        overrides: [
          ...nativeOverrides(bridge),
          nativeStripsProvider.overrideWith((ref) => [memory]),
        ],
      ),
    );
    await pumpFrames(tester);
    expect(find.byType(ComposerStrip), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('NativeComposerBar shows the 插件 capsule normally and hides it for Work', (tester) async {
    usePhoneView(tester);
    final bridge = FakeBridge(
      contributions([
        plugin(
          'dsh-go-example-usage',
          title: '用量',
          panels: [
            {'id': 'usage', 'title': '用量', 'icon': 'chart', 'placement': ['chat.panel']},
          ],
        ),
      ]),
    );
    final overrides = [
      ...nativeOverrides(bridge),
      nativeStripsProvider.overrideWith((ref) => const []),
    ];

    Future<void> pump({required bool pluginsEntry}) async {
      await tester.pumpWidget(
        testApp(
          Scaffold(
            body: withComposer(
              FakeComposer(sessionId: 's1'),
              Align(
                alignment: Alignment.bottomCenter,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      NativeComposerBar(
                        sessionId: 's1',
                        visible: true,
                        pluginsEntry: pluginsEntry,
                        strip: false,
                      ),
                      const SizedBox(height: 56),
                    ],
                  ),
                ),
              ),
            ),
          ),
          overrides: overrides,
        ),
      );
      await pumpFrames(tester);
    }

    await pump(pluginsEntry: true);
    expect(find.text('插件'), findsOneWidget);
    await pump(pluginsEntry: false);
    expect(find.text('插件'), findsNothing);
    expect(find.byType(ComposerCapsule), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Work page passes hideMemory and hides the duplicate 插件 capsule', (tester) async {
    await _pumpWork(tester);
    final strip = tester.widget<ComposerStripSlot>(find.byType(ComposerStripSlot));
    expect(strip.hideMemory, isTrue);
    final bar = tester.widget<NativeComposerBar>(find.byType(NativeComposerBar));
    expect(bar.pluginsEntry, isFalse);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a historical memory tool call does not replay a hint on open', (tester) async {
    final harness = await _pumpWork(
      tester,
      state: ChatState(
        loading: false,
        items: [tool('c0', 'memory_recall', const {}, status: ToolStatus.succeeded, result: '6 memories')],
      ),
    );
    expect(harness.controllers['s1'], isNotNull);
    expect(find.byKey(const ValueKey('work-memory-hint')), findsNothing);
    expect(find.text('已召回记忆'), findsNothing);
  });

  testWidgets('a settled memory call shows a brief hint and auto-dismisses; failures read apart', (tester) async {
    final harness = await _pumpWork(tester);
    final chat = harness.controllers['s1']!;

    chat.emit(
      const ChatState(
        loading: false,
        items: [ToolChatItem(callId: 'c1', name: 'memory_recall', arguments: '{}', status: ToolStatus.succeeded)],
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const ValueKey('work-memory-hint')), findsOneWidget);
    expect(find.text('已召回记忆'), findsOneWidget);
    expect(find.byIcon(Icons.psychology_outlined), findsOneWidget);
    expect(find.text('记忆 6 条 · 正常'), findsNothing);

    await tester.pump(const Duration(milliseconds: 1801));
    expect(find.byKey(const ValueKey('work-memory-hint')), findsNothing);

    chat.emit(
      const ChatState(
        loading: false,
        items: [
          ToolChatItem(callId: 'c1', name: 'memory_recall', arguments: '{}', status: ToolStatus.succeeded),
          ToolChatItem(callId: 'c2', name: 'memory_write', arguments: '{}', status: ToolStatus.succeeded),
        ],
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('已写入记忆'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 1801));
    expect(find.byKey(const ValueKey('work-memory-hint')), findsNothing);

    chat.emit(
      const ChatState(
        loading: false,
        items: [
          ToolChatItem(callId: 'c1', name: 'memory_recall', arguments: '{}', status: ToolStatus.succeeded),
          ToolChatItem(callId: 'c2', name: 'memory_write', arguments: '{}', status: ToolStatus.succeeded),
          ToolChatItem(callId: 'c3', name: 'memory_update', arguments: '{}', status: ToolStatus.failed),
        ],
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('记忆操作失败'), findsOneWidget);
    expect(find.byIcon(Icons.error_outline), findsOneWidget);
    expect(find.byIcon(Icons.psychology_outlined), findsNothing);

    await tester.pump(const Duration(milliseconds: 1801));
    expect(find.byKey(const ValueKey('work-memory-hint')), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
