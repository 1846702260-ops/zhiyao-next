import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

void main() {
  for (final (tab, page) in [('feed', const FeedPage()), ('ideas', const IdeasPage()), ('goals', const GoalsPage())]) {
    testWidgets('$tab skeleton while connecting, error after disconnect', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 600);
      addTearDown(tester.view.reset);
      for (final loading in [true, false]) {
        await tester.pumpWidget(
          testApp(
            page,
            overrides: [
              activeConnectionProvider.overrideWithValue(loading ? const AsyncLoading() : const AsyncData(null)),
            ],
          ),
        );
        await pumpFrames(tester);
        expect(find.byKey(ValueKey('zy-$tab-loading')), loading ? findsOneWidget : findsNothing);
        expect(find.text('未连接宿主'), loading ? findsNothing : findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
      }
    });
  }
  testWidgets('long press, react, remove, more, reply, copy and select', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(350, 680);
    addTearDown(tester.view.reset);
    String? emoji, quote, copy;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copy = call.arguments['text'] as String;
      return null;
    });
    const text = '测试消息';
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: Center(
            child: StatefulBuilder(
              builder: (context, update) => MuseMessage(
                text: text,
                mine: false,
                reaction: emoji,
                onReact: (s) => update(() => emoji = s),
                onReply: (s) => quote = s,
              ),
            ),
          ),
        ),
      ),
    );
    Future<void> open() async {
      await tester.longPress(find.text(text));
      await tester.pumpAndSettle();
      expect(find.text('分享'), findsOneWidget);
    }

    Future<void> tap(String s) async {
      await tester.tap(find.text(s));
      await tester.pumpAndSettle();
    }

    await open();
    await tap('👍');
    expect(emoji, '👍');
    await tap('👍');
    expect(emoji, isNull);
    await open();
    await tester.tap(find.byIcon(Icons.add_circle_outline));
    await tester.pumpAndSettle();
    await tap('🤔');
    expect(emoji, '🤔');
    await open();
    await tap('回复');
    expect(quote, text);
    await open();
    await tap('复制');
    expect(copy, text);
    await open();
    await tap('选择文字');
    expect(find.text('选择文字'), findsOneWidget);
  });
  testWidgets('long message scrolls inside a small screen menu and outside tap dismisses', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 480);
    addTearDown(tester.view.reset);
    final text = '很长的一条消息。' * 180;
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: SingleChildScrollView(
            child: MuseMessage(text: text, mine: true, reaction: null, onReact: (_) {}, onReply: (_) {}),
          ),
        ),
      ),
    );
    await tester.longPressAt(const Offset(80, 120));
    await tester.pumpAndSettle();
    expect(find.text('分享').hitTestable(), findsOneWidget);
    await tester.tapAt(const Offset(3, 5));
    await tester.pumpAndSettle();
    expect(find.text('分享'), findsNothing);
  });
}
