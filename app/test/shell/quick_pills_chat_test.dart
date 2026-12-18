// 输入区这一排快捷胶囊：只在宿主给了落点时出现；上滑唤起，长按编辑，闲置收起。
//
// 用真实的 ChatScreen（ChatHarness 的假主机），不另造一个近似布局。

import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/chat/widgets/attachments.dart';
import 'package:dsh_app/ui/shell/quick_pills.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:dsh_app/feel/feel.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/quick_panel_state.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

void main() {
  Future<ChatHarness> pump(WidgetTester tester, {required double keyboard, VoidCallback? onOpen}) async {
    usePhoneView(tester);
    final harness = ChatHarness(newChatCatalogs: true, session: 's1');
    await tester.pumpWidget(
      testApp(
        MediaQuery(
          data: MediaQueryData(
            size: const Size(390, 844),
            viewInsets: EdgeInsets.only(bottom: keyboard),
          ),
          child: ChatScreen(onQuickEntry: onOpen == null ? null : (_) => onOpen()),
        ),
        overrides: harness.overrides,
      ),
    );
    await pumpFrames(tester);
    ProviderScope.containerOf(tester.element(find.byType(ChatScreen)), listen: false)
        .read(homeTabProvider.notifier)
        .select(HomeTab.chat);
    await tester.pump();
    return harness;
  }

  for (final keyboard in [0.0, 300.0]) {
    testWidgets('Work keeps compact composer dock and draft with keyboard=$keyboard', (tester) async {
      SharedPreferences.setMockInitialValues({});
      await pump(tester, keyboard: keyboard);
      final composer = find.byType(Composer);
      expect(composer, findsOneWidget);
      final safe = find.ancestor(of: composer, matching: find.byType(SafeArea));
      expect(
        tester
            .widgetList<SafeArea>(safe)
            .any((area) => !area.top && area.minimum == const EdgeInsets.only(top: 6, bottom: 8)),
        isTrue,
      );
      expect(find.descendant(of: composer, matching: find.byType(AttachButton)), findsOneWidget);
      final input = find.descendant(of: composer, matching: find.byType(TextField));
      expect(tester.widget<TextField>(input).controller!.text, isEmpty);
      await tester.enterText(input, '工作草稿');
      await tester.pump();
      expect(tester.widget<TextField>(input).controller!.text, '工作草稿');
      expect(find.descendant(of: composer, matching: find.byType(AttachButton)), findsOneWidget);
    });
  }

  testWidgets('没有落点时不显示这一排（单独使用 ChatScreen 的页面）', (tester) async {
    await pump(tester, keyboard: 0);
    expect(find.byType(QuickPillsBar), findsNothing);
  });

  testWidgets('默认收起、键盘上滑、2 秒长按只震一次、最后互动后 5 秒收起', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await pump(tester, keyboard: 300, onOpen: () {});
    const channel = MethodChannel('dsh/feel');
    final ticks = <Object?>[];
    Feel.debugReset(native: true);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'haptic') ticks.add(call.arguments);
      return null;
    });
    addTearDown(() {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
      Feel.debugReset();
    });
    final area = find.byKey(const ValueKey('quick-swipe-area'));
    final bar = find.byKey(const ValueKey('quick-toolbar'));
    final add = find.byKey(const ValueKey('quick-pills-add'));
    Future<void> reveal() async {
      await tester.dragFrom(tester.getCenter(area), const Offset(0, -55));
      await tester.pump();
    }

    expect(bar, findsNothing);
    await reveal();
    expect(bar, findsOneWidget);
    expect(add, findsNothing);
    final brief = await tester.startGesture(tester.getTopLeft(bar) + const Offset(3, 12));
    await tester.pump(const Duration(milliseconds: 1999));
    await brief.up();
    await tester.pump();
    expect(add, findsNothing);
    await tester.drag(bar, const Offset(-90, 0));
    await tester.pump(const Duration(milliseconds: 400));
    expect(ticks, isEmpty);
    final hold = await tester.startGesture(tester.getCenter(bar));
    await tester.pump(const Duration(milliseconds: 1999));
    expect(add, findsNothing);
    await tester.pump(const Duration(milliseconds: 1));
    expect(add, findsOneWidget);
    expect(ticks, ['tick']);
    await tester.pump(const Duration(seconds: 6));
    expect(bar, findsOneWidget);
    await hold.up();
    await tester.pump();
    expect(ticks, ['tick']);
    await tester.pump(const Duration(milliseconds: 4999));
    expect(bar, findsOneWidget);
    await tester.pump(const Duration(milliseconds: 1));
    expect(bar, findsNothing);
    await reveal();
    expect(add, findsNothing);
    final container = ProviderScope.containerOf(tester.element(area), listen: false);
    container.read(homeTabProvider.notifier).select(HomeTab.overview);
    await tester.pump();
    container.read(homeTabProvider.notifier).select(HomeTab.chat);
    await tester.pump();
    expect(bar, findsNothing);
    await container.read(quickPanelProvider.notifier).setToolbar(false);
    await tester.pump();
    await reveal();
    expect(bar, findsNothing);
  });
}
