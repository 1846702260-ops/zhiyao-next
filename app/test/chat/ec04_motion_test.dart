import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/session_detail_state.dart';
import 'package:dsh_app/ui/chat/dock/timeline_bar.dart';
import 'package:dsh_app/ui/chat/chat_list.dart';
import 'package:dsh_app/ui/chat/composer.dart';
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

import 'support/timeline_fixture.dart';

class _Panels extends SessionPanelsController {
  _Panels(super.sessionId);
  @override
  SessionPanels build() => SessionPanels(timeline: timelineView());
}

ChatState _turn(int lines, {bool done = false, bool cancel = false, bool reading = false}) {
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
      if (reading)
        const ToolChatItem(
          seq: 99,
          callId: 'reading',
          name: 'read_file',
          arguments: '{"path":"/private/demo"}',
          status: ToolStatus.running,
        ),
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
      tester.view.physicalSize = const Size(720, 1560);
      tester.view.viewPadding = const FakeViewPadding(top: 108, bottom: 68);
      tester.view.padding = const FakeViewPadding(top: 108, bottom: 68);
      final key = GlobalKey();
      if (const bool.fromEnvironment('CAPTURE')) Directory('build/layout190').createSync(recursive: true);
      final pack = pets.diskPack('spark');
      await pets.warmSheets(tester, pack);
      final harness = ChatHarness(
        connected: false,
        extra: [
          ...pets.petOverrides(pack: pack, clock: pets.TestClock()),
          if (!cancel) sessionPanelsProvider.overrideWith2(_Panels.new),
        ],
        session: 's1',
        states: {'s1': _turn(12, done: true)},
      );
      await tester.pumpWidget(
        testApp(
          Builder(
            builder: (context) {
              // Use the loaded CJK face directly. The iOS test renderer resolves
              // missing system glyphs to the box font before consulting fallback.
              final theme = Theme.of(context);
              return Theme(
                data: theme.copyWith(textTheme: theme.textTheme.apply(fontFamily: cjkFamily)),
                child: RepaintBoundary(key: key, child: const HomeShell()),
              );
            },
          ),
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
          File('build/layout190/${number++}.png').writeAsBytesSync(data!.buffer.asUint8List());
        });
      }

      final title = find.byKey(const ValueKey('work-session-title'));
      final titleElement = tester.element(title);
      final menu = find.byKey(const ValueKey('chat-menu'));
      final fresh = find.byKey(const ValueKey('chat-new-chat'));
      final y0 = tester.getCenter(title).dy;
      expect(tester.getCenter(menu).dy, 82);
      expect(tester.getCenter(fresh).dy, 82);
      expect(tester.widget<Text>(title).data, '会话接续与工作进度');
      final composer = find.byType(Composer);
      debugPrint('idle header=$y0 composerBottom=${tester.getBottomLeft(composer).dy}');
      for (var i = 0; i < 20; i++) {
        await frame();
      }
      if (!cancel) {
        for (final (index, sign) in [-1, -1, -1, 1, 1, 1].indexed) {
          final drag = await tester.startGesture(Offset(sign < 0 ? 305 : 55, 160));
          for (var i = 0; i < 9; i++) {
            await drag.moveBy(Offset(sign * 27.0, 0));
            await frame();
          }
          expect(
            tester.getTopLeft(find.byType(ChatList, skipOffstage: false)).dx,
            closeTo([-243, 477, 117, 243, -477, -117][index], 0.1),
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

      expect(find.byType(TimelineBar), cancel ? findsNothing : findsOneWidget);
      harness.controllers['s1']!.emit(_turn(12, reading: true));
      for (var i = 0; i < 30; i++) {
        await frame();
      }
      expect(tester.widget<Text>(title).data, '正在读取文件');
      expect(tester.getCenter(title).dy, y0);
      harness.controllers['s1']!.emit(_turn(12));
      for (var i = 0; i < 20; i++) {
        await frame();
      }
      expect(tester.widget<Text>(title).data, '正在回复');
      expect(tester.getCenter(title).dy, y0);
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
      expect(tester.widget<Text>(title).data, '会话接续与工作进度');
      expect(tester.getCenter(title).dy, y0);
      for (final keyboard in [true, false]) {
        tester.view.viewInsets = FakeViewPadding(bottom: keyboard ? 520 : 0);
        tester.view.padding = FakeViewPadding(top: 108, bottom: keyboard ? 0 : 68);
        for (var i = 0; i < 24; i++) {
          await frame();
        }
        final edge = tester.getBottomLeft(composer).dy;
        debugPrint('keyboard=$keyboard composerBottom=$edge');
        expect(edge, closeTo(keyboard ? 520 : 738, 1));
        expect(tester.getCenter(title).dy, y0);
      }
      expect(tester.takeException(), isNull);
    }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));
  }
}
