import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../shell/adaptive/support.dart';
import 'support/harness.dart';
import 'support/sample_chat.dart';

ChatState _fiveHundred() {
  final items = <ChatItem>[];
  for (var i = 1; i <= 250; i++) {
    items.add(user(i * 2 - 1, '问题 $i'));
    items.add(assistant(i * 2, i == 250 ? '最新原生回复 500' : '回答 $i'));
  }
  return ChatState(loading: false, items: items);
}

class _FixedWorkTab extends HomeTabController {
  @override
  HomeTab build() => HomeTab.chat;
}

void main() {
  testWidgets('500 条消息首帧可渲染并停在最新回复', (tester) async {
    usePhoneView(tester);
    mockClipboard(tester);
    final watch = Stopwatch()..start();
    await tester.pumpWidget(
      testApp(const ChatScreen(), overrides: homeOverrides(session: 's1', chat: (_) => _fiveHundred())),
    );
    await pumpFrames(tester, 8);
    watch.stop();
    expect(tester.takeException(), isNull);
    expect(find.text('最新原生回复 500'), findsOneWidget);
    expect(watch.elapsedMilliseconds, lessThan(15000), reason: '500 条消息首帧渲染不应卡死');
  });

  testWidgets('500 条消息切到其他页再回工作页仍看到最新回复', (tester) async {
    usePhoneView(tester);
    mockClipboard(tester);
    await tester.pumpWidget(
      testApp(
        HomeShell(chatBuilder: (_) => const ChatScreen()),
        overrides: [
          ...homeOverrides(session: 's1', chat: (_) => _fiveHundred()),
          homeTabProvider.overrideWith(_FixedWorkTab.new),
        ],
      ),
    );
    await pumpFrames(tester, 8);
    expect(find.text('最新原生回复 500'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('home-bottom-feed')));
    await pumpFrames(tester, 4);
    await tester.tap(find.byKey(const ValueKey('home-bottom-chat')));
    await pumpFrames(tester, 4);
    expect(tester.takeException(), isNull);
    expect(find.text('最新原生回复 500'), findsOneWidget);
  });
}
