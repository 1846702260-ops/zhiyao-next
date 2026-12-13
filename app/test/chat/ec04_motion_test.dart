import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/chat/chat_list.dart';
import 'package:dsh_app/ui/chat/widgets/assistant_message.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../pets/support.dart' as pets;
import 'support/harness.dart';
import 'support/sample_chat.dart';
import 'turn_settle_test.dart' show state;

ChatState _turn(int lines, {bool done = false, bool cancel = false}) {
  final base = state(longHistory: true, steps: 1, running: !done);
  const checks = [
    '连接主机',
    '读取会话',
    '恢复草稿',
    '核对任务',
    '检查主题',
    '打开抽屉',
    '核对筛选',
    '检查权限',
    '查看总览',
    '进入聊天',
    '切换工作',
    '核对标题',
    '恢复滚动',
    '读取进度',
    '整理记录',
    '保存结果',
  ];
  final answer = checks.take(lines).map((step) => '**$step**  核对当前会话和工作进度。').join('\n\n');
  return ChatState(
    loading: false,
    title: '会话接续与工作进度',
    running: !done,
    turns: cancel
        ? [
            TurnTrace(
              turn: 1,
              startSeq: 1,
              start: base.turns.first.start,
              spans: const [],
              endSeq: 101,
              end: base.turns.first.end,
              endReason: const TurnEndReason('cancelled'),
            ),
          ]
        : base.turns,
    items: [
      ...base.items.take(base.items.length - 1),
      assistant(
        100,
        '$answer\n\n~~~dart\nfinal count = $lines;\n~~~\n\n已整理当前进度。',
        rowKey: 'm1.20',
        streaming: !done,
        interrupted: cancel,
      ),
    ],
  );
}

void main() {
  for (final cancel in [false, true]) {
    testWidgets('EC04 cyclic gestures and stable reply, cancel=$cancel', (tester) async {
      usePhoneView(tester);
      final key = GlobalKey();
      if (const bool.fromEnvironment('CAPTURE')) Directory('build/ec04video').createSync(recursive: true);
      final pack = pets.diskPack('spark');
      await pets.warmSheets(tester, pack);
      final harness = ChatHarness(
        connected: false,
        extra: pets.petOverrides(pack: pack, clock: pets.TestClock()),
        session: 's1',
        states: {'s1': _turn(12)},
      );
      await tester.pumpWidget(
        testApp(
          RepaintBoundary(key: key, child: const HomeShell()),
          overrides: harness.overrides,
        ),
      );
      await pumpFrames(tester, 35);
      var number = 0;
      Future<void> frame() async {
        await tester.pump(const Duration(milliseconds: 40));
        if (cancel || !const bool.fromEnvironment('CAPTURE')) return;
        final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(key));
        await tester.runAsync(() async {
          final image = await boundary.toImage(pixelRatio: 1.5);
          final data = await image.toByteData(format: ui.ImageByteFormat.png);
          image.dispose();
          File('build/ec04video/${number++}.png').writeAsBytesSync(data!.buffer.asUint8List());
        });
      }

      final title = find.byKey(const ValueKey('work-session-title'));
      final titleElement = tester.element(title);
      if (!cancel) {
        for (final (index, sign) in [-1, -1, -1, 1, 1, 1].indexed) {
          final drag = await tester.startGesture(Offset(sign < 0 ? 315 : 75, 160));
          for (var i = 0; i < 9; i++) {
            await drag.moveBy(Offset(sign * 27.0, 0));
            await frame();
          }
          expect(
            tester.getTopLeft(find.byType(ChatList, skipOffstage: false)).dx,
            closeTo([-243, 537, 147, 243, -537, -147][index], 0.1),
          );
          debugPrint('drag $sign ${tester.getTopLeft(find.byType(ChatList, skipOffstage: false)).dx}');
          await drag.up();
          for (var i = 0; i < 12; i++) {
            await frame();
          }
        }
      }
      expect(tester.element(title), same(titleElement));
      final reply = find.byWidgetPredicate((w) => w is AssistantMessage && w.item.rowKey == 'm1.20');

      for (var n = 13; n <= 16; n++) {
        harness.controllers['s1']!.emit(_turn(n));
        for (var i = 0; i < 7; i++) {
          await frame();
        }
      }
      await pumpFrames(tester, 12);
      final position = tester
          .state<ScrollableState>(find.descendant(of: find.byType(ChatList), matching: find.byType(Scrollable)).first)
          .position;
      final before = tester.element(reply);
      final y = tester.getBottomRight(reply).dy;
      final start = position.pixels;
      harness.controllers['s1']!.emit(_turn(16, done: true, cancel: cancel));
      final bottom = <double>[];
      for (var i = 0; i < 18; i++) {
        await frame();
        bottom.add(tester.getBottomRight(reply).dy);
        expect(tester.element(reply), same(before));
      }
      debugPrint('EC04 cancel=$cancel pixels=$start -> ${position.pixels} gap=${position.extentAfter} y=$y -> $bottom');
      for (var i = 1; i < bottom.length; i++) {
        expect(bottom[i], greaterThanOrEqualTo(bottom[i - 1] - 0.1));
      }
      expect(position.extentAfter, lessThan(1));
      expect(tester.takeException(), isNull);
    }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));
  }
}
