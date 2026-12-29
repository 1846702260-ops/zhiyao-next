import 'package:dsh_app/ui/common/chat_status_palette.dart';
import 'package:dsh_app/ui/companion/muse_message_presentation.dart';
import 'package:dsh_app/ui/companion/muse_read_receipt.dart';
import 'package:dsh_app/ui/common/session_sync_hint.dart';
import 'package:dsh_app/ui/common/text_shimmer.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

double contrast(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return (x > y ? x + 0.05 : y + 0.05) / (x > y ? y + 0.05 : x + 0.05);
}

void main() {
  testWidgets('semantic palette text pairs remain readable across existing accents and both brightnesses', (t) async {
    for (final b in Brightness.values) {
      for (final accent in AppAccent.presets) {
        final theme = b == Brightness.light ? buildLightTheme(accent: accent) : buildDarkTheme(accent: accent);
        await t.pumpWidget(
          MaterialApp(
            theme: theme,
            home: Builder(
              builder: (context) {
                final palettes = [for (final tone in ChatStatusTone.values) chatStatusPalette(context, tone)];
                for (final p in palettes) {
                  expect(contrast(p.foreground, p.background), greaterThanOrEqualTo(4.5));
                }
                expect(palettes.map((p) => p.background).toSet().length, greaterThanOrEqualTo(6));
                return const SizedBox();
              },
            ),
          ),
        );
        await t.pump();
      }
    }
  });
  test('custom and interpolated low-contrast pairs preserve readable status text', () {
    for (final bg in [const Color(0xffe6d4c7), const Color(0xff7b7772), const Color(0xff24201f)]) {
      final near = Color.lerp(bg, Colors.grey, 0.15)!;
      expect(contrast(chatContrastColor(near, bg), bg), greaterThanOrEqualTo(4.5));
    }
  });

  testWidgets('real concurrent compression/connection/receipt labels keep semantic colors and geometry', (t) async {
    usePhoneView(t);
    var hint = MuseLiveHint.compacting;
    var phase = SessionSyncPhase.syncing;
    var recovering = false;
    var receipt = MuseReadStatus.queued;
    late StateSetter update;
    await t.pumpWidget(
      testApp(
        StatefulBuilder(
          builder: (context, set) {
            update = set;
            return Scaffold(
              body: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    SessionSyncHint(phase: phase, recoveringLink: recovering, delay: Duration.zero),
                    MuseLiveHintPill(hint: hint),
                    MuseReadReceiptLabel(status: receipt),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
    await t.pump(const Duration(milliseconds: 400));
    Color shimmerColor() {
      final ctx = t.element(find.byType(MuseLiveHintPill));
      return t
              .widget<TextShimmer>(
                find.descendant(of: find.byType(MuseLiveHintPill), matching: find.byType(TextShimmer)),
              )
              .baseColor ??
          Theme.of(ctx).colorScheme.onSurface;
    }

    Color palette(ChatStatusTone tone) => chatStatusPalette(t.element(find.byType(MuseLiveHintPill)), tone).foreground;
    expect(shimmerColor(), palette(ChatStatusTone.compression));
    final receiptRect = t.getRect(find.byType(MuseReadReceiptLabel));
    update(() {
      hint = MuseLiveHint.memory;
      recovering = true;
      receipt = MuseReadStatus.failed;
    });
    await t.pump(const Duration(milliseconds: 180));
    expect(shimmerColor(), palette(ChatStatusTone.info));
    final receiptText = t.widget<Text>(
      find.descendant(of: find.byType(MuseReadReceiptLabel), matching: find.byType(Text)),
    );
    expect(
      receiptText.style!.color,
      chatStatusPalette(t.element(find.byType(MuseLiveHintPill)), ChatStatusTone.failure).accent,
    );
    update(() {
      hint = MuseLiveHint.waitingOwner;
      phase = SessionSyncPhase.interrupted;
      receipt = MuseReadStatus.read;
    });
    await t.pump(const Duration(milliseconds: 180));
    expect(shimmerColor(), palette(ChatStatusTone.warning));
    expect(t.getRect(find.byType(MuseReadReceiptLabel)).size, receiptRect.size);
    await t.pumpWidget(const SizedBox());
  });
}
