import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/chat/chat_list.dart';
import 'package:dsh_app/ui/chat/widgets/assistant_message.dart';
import 'package:dsh_app/ui/theme/app_icons.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/harness.dart';
import 'support/sample_chat.dart';
import 'turn_settle_test.dart' show position;

ChatState reply({String? end, int seq = 1, bool short = false}) {
  final body = short ? 'Hello' : List.generate(46, (i) => '**Paragraph $i** starts here.').join('\n\n');
  return ChatState(
    loading: false,
    running: end == null,
    items: [
      user(seq, 'prompt'),
      assistant(seq + 1, body, streaming: end == null, rowKey: 'answer$seq', isFinalAnswer: true),
    ],
    turns: [
      TurnTrace(
        turn: seq,
        startSeq: seq,
        start: DateTime(2026),
        spans: const [],
        endSeq: end == null ? null : seq + 2,
        end: end == null ? null : DateTime(2026, 1, 2),
        endReason: end == null ? null : TurnEndReason(end),
      ),
    ],
  );
}

void main() {
  for (final scenario in ['long', 'short', 'reading', 'cancelled', 'failed', 'next', 'touch', 'background']) {
    testWidgets('completion landing $scenario', (tester) async {
      usePhoneView(tester);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final short = scenario == 'short';
      final harness = ChatHarness(
        session: 's1',
        states: {'s1': reply(short: short)},
      );
      await tester.pumpWidget(
        testApp(
          const Scaffold(body: ChatList(sessionId: 's1', topInset: 86, bottomInset: 12)),
          overrides: harness.overrides,
        ),
      );
      await pumpFrames(tester);
      final p = position(tester);
      if (scenario == 'reading') p.jumpTo(p.maxScrollExtent - 350);
      await tester.pump();
      final emit = harness.controllers['s1']!.emit;
      emit(reply(short: short, end: ['cancelled', 'failed'].contains(scenario) ? scenario : 'completed'));
      await tester.pump();
      if (scenario == 'next') emit(reply(seq: 10));
      if (scenario == 'touch') await tester.tapAt(const Offset(150, 320));
      if (scenario == 'background') {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      }
      await pumpFrames(tester, 14);
      final y = tester.getTopLeft(find.byType(AssistantMessage).last).dy;
      debugPrint('$scenario y=$y gap=${p.extentAfter}');
      if (scenario == 'long') {
        expect(y, inInclusiveRange(86, 118));
        await pumpFrames(tester);
        expect(tester.getTopLeft(find.byType(AssistantMessage).last).dy, closeTo(y, 1));
        await tester.tap(find.byIcon(AppIcons.scrollToBottom));
        await pumpFrames(tester);
        expect(p.extentAfter, lessThan(1));
      } else if (scenario == 'touch') {
        expect(y, lessThan(0));
      } else if (scenario == 'reading') {
        expect(p.extentAfter, greaterThan(250));
      } else {
        expect(p.extentAfter, lessThan(1));
      }
    });
  }
}
