import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/chat/voice/voice_controller.dart';
import 'package:dsh_app/ui/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/composer_fakes.dart';
import 'support/harness.dart';

void main() {
  for (final scale in [1.0, 1.3]) {
    testWidgets('visible composer controls stay aligned at text scale $scale', (tester) async {
      usePhoneView(tester);
      final input = TextEditingController();
      final voice = VoiceInputController(input: input, bridge: FakeVoiceBridge(), client: () => null,
        modelReady: () => false, observeLifecycle: false);
      addTearDown(voice.dispose);
      await tester.pumpWidget(testApp(
        MediaQuery.withClampedTextScaling(
          minScaleFactor: scale, maxScaleFactor: scale,
          child: Scaffold(body: Align(alignment: Alignment.bottomCenter,
            child: Composer(controller: input, connected: true, running: false,
              onSend: () {}, onStop: () {}, placeholder: '和知遥说点什么', voice: voice,
              leading: const SizedBox(width: 36, height: 36)),
          )),
        ),
      ));
      await tester.pump();
      await tester.pump();
      final field = find.byType(EditableText);
      final mic = find.byIcon(AppIcons.voice);
      final send = find.byIcon(AppIcons.send);
      expect(mic, findsOneWidget);
      final emptyField = tester.getRect(field);
      expect(emptyField.center.dy, closeTo(tester.getCenter(mic).dy, 3.0));
      final emptyPosition = tester.getCenter(mic);
      input.text = '一行文字';
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      expect(mic, findsOneWidget);
      expect(send, findsOneWidget);
      expect(tester.getCenter(mic).dy, closeTo(tester.getCenter(send).dy, 1.0));
      expect(tester.getCenter(send).dy, closeTo(emptyPosition.dy, 3.0));
      final editable = tester.state<EditableTextState>(field).renderEditable;
      final boxes = editable.getBoxesForSelection(const TextSelection(baseOffset: 0, extentOffset: 4));
      expect(boxes, isNotEmpty);
      final visual = editable.localToGlobal(boxes.first.toRect().center);
      expect(visual.dy, closeTo(tester.getCenter(send).dy, 5.0));
      final single = tester.getRect(field);
      input.text = '第一行\n第二行\n第三行';
      await tester.pump(const Duration(milliseconds: 200));
      final multi = tester.getRect(field);
      expect(multi.top, lessThan(single.top));
      expect(multi.bottom, closeTo(single.bottom, 2.0));
      expect(tester.getCenter(mic).dy, closeTo(tester.getCenter(send).dy, 1.0));
      await tester.pumpWidget(const SizedBox.shrink());
      input.dispose();
    });
  }
}
