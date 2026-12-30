import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/chat/chat_list.dart';
import 'package:dsh_app/ui/theme/app_icons.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/harness.dart';

bool _visible(WidgetTester tester) =>
    tester
        .widget<AnimatedOpacity>(
          find.ancestor(of: find.byIcon(AppIcons.scrollToBottom), matching: find.byType(AnimatedOpacity)).first,
        )
        .opacity ==
    1;

ScrollPosition _position(WidgetTester tester) =>
    tester.widget<CustomScrollView>(find.byType(CustomScrollView)).controller!.position;

Future<void> _open(WidgetTester tester) async {
  usePhoneView(tester);
  final harness = ChatHarness(
    session: 's1',
    states: {
      's1': ChatState(
        loading: false,
        items: [
          for (var i = 0; i < 40; i++)
            UserChatItem(
              seq: i,
              time: DateTime(2026),
              text: 'Message $i\nSecond line',
              images: const [],
              files: const [],
            ),
        ],
      ),
    },
  );
  await tester.pumpWidget(
    testApp(
      const Scaffold(body: ChatList(sessionId: 's1', topInset: 24, bottomInset: 6)),
      overrides: harness.overrides,
    ),
  );
  await pumpFrames(tester);
}

Future<void> _distance(WidgetTester tester, double distance) async {
  final p = _position(tester);
  p.jumpTo(p.maxScrollExtent - distance);
  await tester.pump();
  expect(p.maxScrollExtent - p.pixels, closeTo(distance, 0.01));
}

void main() {
  for (final reduced in [false, true]) {
    testWidgets('distant return, repeated tap, reduced=$reduced', (tester) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue = FakeAccessibilityFeatures(disableAnimations: reduced);
      addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      await _open(tester);
      final p = _position(tester);
      p.jumpTo(p.minScrollExtent);
      await pumpFrames(tester);
      final start = p.extentAfter;
      expect(start, greaterThan(p.viewportDimension * 1.8));
      final button = find.byIcon(AppIcons.scrollToBottom);
      final tap = await tester.startGesture(tester.getCenter(button));
      await tester.pump();
      final feedback = tester.widget<DecoratedBox>(find.byKey(const ValueKey('jump-feedback')));
      expect((feedback.decoration as ShapeDecoration).color, isNot(Colors.transparent));
      await tap.up();
      await tester.pump();
      if (!reduced) {
        await tester.pump(const Duration(milliseconds: 70));
        expect(p.extentAfter, inExclusiveRange(0, start));
        await tester.tap(button);
      } else {
        expect(p.extentAfter, lessThan(1));
      }
      await pumpFrames(tester, 8);
      expect(p.extentAfter, lessThan(1));
      expect(_visible(tester), isFalse);
    });
  }
  testWidgets('one press during a fling takes over and moves smoothly', (tester) async {
    await _open(tester);
    await _distance(tester, 650);
    await pumpFrames(tester);
    final p = _position(tester);
    await tester.fling(find.byType(CustomScrollView), const Offset(0, 170), 1600);
    await tester.pump(const Duration(milliseconds: 32));
    expect(p.isScrollingNotifier.value, isTrue);
    final start = p.extentAfter;
    final tap = await tester.startGesture(tester.getCenter(find.byIcon(AppIcons.scrollToBottom)));
    await tester.pump(const Duration(milliseconds: 48));
    debugPrint('pressed: gap=$start -> ${p.extentAfter}, moving=${p.isScrollingNotifier.value}');
    expect(p.isScrollingNotifier.value, isFalse);
    expect(p.extentAfter, closeTo(start, 1));
    final feedback = tester.widget<DecoratedBox>(find.byKey(const ValueKey('jump-feedback')));
    expect((feedback.decoration as ShapeDecoration).color, isNot(Colors.transparent));
    await tap.up();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 70));
    expect(p.extentAfter, lessThan(start));
    final mid = p.extentAfter;
    await pumpFrames(tester);
    debugPrint('mid=$mid final=${p.extentAfter}');
    expect(mid, inExclusiveRange(0, start));
    expect(p.extentAfter, lessThan(1));
    expect(_visible(tester), isFalse);
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

  testWidgets('the visible jump button does not flicker around its show threshold', (tester) async {
    await _open(tester);
    expect(_visible(tester), isFalse);
    await _distance(tester, 161);
    expect(_visible(tester), isTrue);
    for (final distance in [159.0, 160.0, 161.0, 159.0]) {
      await _distance(tester, distance);
      expect(_visible(tester), isTrue, reason: 'Already shown at distance $distance');
    }
  });

  testWidgets('the jump button hides at pinned distance and waits for the show threshold again', (tester) async {
    await _open(tester);
    await _distance(tester, 161);
    await _distance(tester, 25);
    expect(_visible(tester), isTrue);
    await _distance(tester, 24);
    expect(_visible(tester), isFalse);
    for (final distance in [25.0, 159.0, 160.0]) {
      await _distance(tester, distance);
      expect(_visible(tester), isFalse);
    }
    await _distance(tester, 161);
    expect(_visible(tester), isTrue);
  });

  testWidgets('tapping jump still returns to the bottom and immediately hides it', (tester) async {
    await _open(tester);
    await _distance(tester, 200);
    await pumpFrames(tester);
    await tester.tap(find.byIcon(AppIcons.scrollToBottom));
    await pumpFrames(tester);
    expect(_visible(tester), isFalse);
    final p = _position(tester);
    expect(p.pixels, p.maxScrollExtent);
  });
}
