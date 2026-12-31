import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:dsh_app/ui/companion/muse_message_presentation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

const message = 'Alpha beta gamma. 这是一条合成聊天消息，用来检查真实文字选择与复制。';
const _key = ValueKey('preview-fixture');
final _boundary = GlobalKey();

Future<void> capture(WidgetTester t, String name) async {
  final dir = Platform.environment['MUSE_CHAT_SCREENSHOTS'];
  if (dir == null) return;
  final box = t.renderObject<RenderRepaintBoundary>(find.byKey(_boundary));
  await t.runAsync(() async {
    final image = await box.toImage(pixelRatio: 2);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    Directory(dir).createSync(recursive: true);
    File('$dir/$name.png').writeAsBytesSync(png!.buffer.asUint8List());
    image.dispose();
  });
}

Future<void> settle(WidgetTester t) async {
  await t.pump();
  await t.pump(const Duration(milliseconds: 400));
}

Finder by(String key) => find.byKey(ValueKey(key));

void main() {
  test('native time grouping handles cross-day, missing, backwards and local exact time', () {
    final a = DateTime(2026, 12, 28, 23, 59), b = DateTime(2026, 12, 29, 0, 1);
    final c = b.add(const Duration(minutes: 4)), d = c.add(const Duration(minutes: 5));
    expect(museTimeGroups([a, b, null, c, d, c, DateTime.fromMillisecondsSinceEpoch(0)]), {0, 1, 4, 5});
    expect(museTimeLabel(b, now: b), '00:01');
    expect(museTimeLabel(a, now: b), '2026-12-28 23:59');
    expect(museTimeLabel(a, now: b, full: true), '2026-12-28 23:59:00');
    expect(validMuseTime(DateTime.fromMillisecondsSinceEpoch(0)), isNull);
  });

  testWidgets('same preview performs native partial selection and exact copy without a second sheet', (t) async {
    usePhoneView(t);
    // Optional system color emoji asset during evidence rendering; actual
    // phones already supply visual emoji. No font binary is added to source.
    final font = File('/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf');
    if (font.existsSync()) {
      await t.runAsync(() => ui.loadFontFromList(font.readAsBytesSync(), fontFamily: 'Noto Color Emoji'));
    }
    final copied = <String>[], replies = <String>[];
    final reactions = <String?>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') copied.add((call.arguments as Map)['text'] as String);
        return null;
      },
    );
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    await t.pumpWidget(
      RepaintBoundary(
        key: _boundary,
        child: testApp(
          Scaffold(
            body: Center(
              child: SizedBox(
                width: 320,
                child: MuseMessage(
                  key: _key,
                  text: message,
                  mine: false,
                  reaction: null,
                  time: DateTime(2026, 12, 28, 21, 10, 22),
                  onReact: reactions.add,
                  onReply: replies.add,
                ),
              ),
            ),
          ),
          brightness: Brightness.light,
        ),
      ),
    );
    await settle(t);
    Future<void> open() async {
      await t.longPress(find.byKey(_key));
      await settle(t);
      expect(find.text('选择文字'), findsOneWidget);
    }

    await open();
    expect(by('muse-message-exact-time'), findsOneWidget);
    expect(find.textContaining('2026-12-28 21:10:22'), findsOneWidget);
    await capture(t, 'chat-message-menu-time');
    final preview = by('muse-message-preview');
    final route = ModalRoute.of(t.element(preview));
    await t.tap(find.text('选择文字'));
    await settle(t);
    expect(by('muse-preview-selectable'), findsOneWidget);
    expect(ModalRoute.of(t.element(preview)), same(route));
    expect(find.byType(BottomSheet), findsNothing);
    final editable = find.descendant(of: by('muse-preview-selectable'), matching: find.byType(EditableText));
    // Native SelectableText/EditableText selection model (with the actual
    // original card's text) rather than replacing it with a synthetic field.
    final state = t.state<EditableTextState>(editable);
    final render = state.renderEditable;
    final caret = render.getLocalRectForCaret(const TextPosition(offset: 7)).center;
    await t.longPressAt(render.localToGlobal(caret + const Offset(2, 0)));
    await settle(t);
    expect(t.widget<EditableText>(editable).controller.selection.textInside(message), 'beta');
    await capture(t, 'chat-message-inline-selection');
    await t.tap(by('muse-selection-copy'));
    await settle(t);
    expect(copied, ['beta']);
    expect(by('muse-preview-selectable'), findsNothing);
    expect(find.byType(BottomSheet), findsNothing);
    await open();
    await t.tap(find.text('选择文字'));
    await settle(t);
    await t.tap(by('muse-selection-exit'));
    await settle(t);
    expect(ModalRoute.of(t.element(preview)), isNotNull);
    expect(find.text('复制'), findsOneWidget);
    await t.tap(find.text('复制'));
    await settle(t);
    expect(copied, ['beta', message]);
    await open();
    await t.tap(find.text('回复'));
    await settle(t);
    expect(replies, [message]);
    await open();
    await t.tap(find.text('👍'));
    await settle(t);
    expect(reactions, ['👍']);
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 3));
  });
}
