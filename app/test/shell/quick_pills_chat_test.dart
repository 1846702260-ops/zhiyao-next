// 输入区这一排快捷胶囊：只在宿主给了落点时出现；键盘弹起时收起，关掉再回来。
//
// 用真实的 ChatScreen（ChatHarness 的假主机），不另造一个近似布局。

import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/shell/quick_pills.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

void main() {
  Future<ChatHarness> pump(WidgetTester tester, {required double keyboard, VoidCallback? onOpen}) async {
    usePhoneView(tester);
    final harness = ChatHarness(newChatCatalogs: true, session: 's1');
    await tester.pumpWidget(
      testApp(
        MediaQuery(
          data: MediaQueryData(size: const Size(390, 844), viewInsets: EdgeInsets.only(bottom: keyboard)),
          child: ChatScreen(onQuickEntry: onOpen == null ? null : (_) => onOpen()),
        ),
        overrides: harness.overrides,
      ),
    );
    await pumpFrames(tester);
    return harness;
  }

  testWidgets('没有落点时不显示这一排（单独使用 ChatScreen 的页面）', (tester) async {
    await pump(tester, keyboard: 0);
    expect(find.byType(QuickPillsBar), findsNothing);
  });

  testWidgets('有落点时显示；键盘弹起收起，收起键盘回来', (tester) async {
    var opened = 0;
    await pump(tester, keyboard: 0, onOpen: () => opened++);
    expect(find.byType(QuickPillsBar), findsOneWidget);

    await pump(tester, keyboard: 300, onOpen: () => opened++);
    expect(find.byType(QuickPillsBar), findsNothing, reason: '键盘上把位置让给输入、发送和「＋」');

    await pump(tester, keyboard: 0, onOpen: () => opened++);
    expect(find.byType(QuickPillsBar), findsOneWidget);
    expect(opened, 0);
  });
}
