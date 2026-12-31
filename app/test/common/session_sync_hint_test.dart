import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/chat/widgets/activity_strip.dart';
import 'package:dsh_app/ui/shell/home_header.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import '../pets/support.dart' as pets;
import 'package:dsh_app/ui/common/session_sync_hint.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';

void main() {
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({}));
  test('phase only follows existing session history; interrupted is distinct from retry', () {
    expect(
      sessionSyncPhase(hasSession: false, syncing: true, resyncing: false, streamLost: false),
      SessionSyncPhase.none,
    );
    expect(
      sessionSyncPhase(hasSession: true, syncing: false, resyncing: false, streamLost: false),
      SessionSyncPhase.none,
    );
    expect(
      sessionSyncPhase(hasSession: true, syncing: false, resyncing: false, streamLost: false, loadingOlder: true),
      SessionSyncPhase.syncing,
    );
    expect(
      sessionSyncPhase(hasSession: true, syncing: true, resyncing: false, streamLost: true),
      SessionSyncPhase.interrupted,
    );
    expect(
      sessionSyncPhase(hasSession: true, syncing: true, resyncing: true, streamLost: true),
      SessionSyncPhase.syncing,
    );
  });
  testWidgets('short sync never flickers; slow retry, interrupted details, retirement do not resize parent', (
    tester,
  ) async {
    usePhoneView(tester);
    SessionSyncPhase phase = SessionSyncPhase.none;
    var retry = 0;
    late StateSetter update;
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: StatefulBuilder(
            builder: (context, set) {
              update = set;
              return Stack(
                children: [
                  const Positioned.fill(
                    child: Center(child: Text('retained history', key: ValueKey('existing-content'))),
                  ),
                  Positioned(
                    top: 80,
                    left: 12,
                    right: 12,
                    child: Align(
                      alignment: AlignmentDirectional.centerEnd,
                      child: SessionSyncHint(phase: phase, reason: 'actual follow failure', onRetry: () => retry++),
                    ),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
    final bounds = tester.getRect(find.byKey(const ValueKey('existing-content')));
    update(() => phase = SessionSyncPhase.syncing);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSynchronizing)),
      findsNothing,
    );
    update(() => phase = SessionSyncPhase.none);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSynchronizing)),
      findsNothing,
    );
    update(() => phase = SessionSyncPhase.syncing);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 360));
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSynchronizing)),
      findsOneWidget,
    );
    expect(find.text(appL10n.stateChatSyncRetry), findsNothing);
    await tester.pump(const Duration(seconds: 4));
    expect(find.text(appL10n.stateChatSyncRetry), findsOneWidget);
    await tester.tap(find.text(appL10n.stateChatSyncRetry));
    expect(retry, 1);
    update(() => phase = SessionSyncPhase.interrupted);
    await tester.pump();
    expect(find.byTooltip('actual follow failure'), findsOneWidget);
    await tester.tap(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSyncInterrupted)),
    );
    await tester.pumpAndSettle();
    expect(find.widgetWithText(SelectableText, 'actual follow failure'), findsOneWidget);
    Navigator.of(tester.element(find.byType(AlertDialog))).pop();
    await tester.pumpAndSettle();
    expect(tester.getRect(find.byKey(const ValueKey('existing-content'))), bounds);
    update(() => phase = SessionSyncPhase.none);
    await tester.pump();
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSyncInterrupted)),
      findsNothing,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Work overlay keeps exact composer/history geometry and separate model-generating state', (tester) async {
    usePhoneView(tester);
    mockClipboard(tester);
    final h = ChatHarness(
      session: 's1',
      states: {
        's1': ChatState(
          loading: false,
          items: [UserChatItem(seq: 1, time: DateTime(2026), text: '保留工作历史', images: const [], files: const [])],
        ),
      },
    );
    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: testApp(const ChatScreen(), overrides: h.overrides),
      ),
    );
    await pumpFrames(tester);
    final controller = h.controllers['s1']!;
    final composer = find.byType(Composer), message = find.text('保留工作历史');
    final base = tester.getRect(composer), item = tester.getRect(message);
    controller.emit(controller.state.copyWith(syncing: true));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSynchronizing)),
      findsOneWidget,
    );
    expect(tester.getRect(composer), base);
    expect(tester.getRect(message), item);
    final out = Platform.environment['SESSION_SYNC_SCREENSHOTS'];
    if (out != null) {
      final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final data = await tester.runAsync(() async {
        final image = await boundary.toImage(pixelRatio: 2);
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        image.dispose();
        return bytes!;
      });
      File('$out/work-sync-light.png').writeAsBytesSync(data!.buffer.asUint8List());
    }
    controller.emit(
      controller.state.copyWith(
        syncing: false,
        streamLost: true,
        error: 'actual follow failure',
        syncError: 'actual follow failure',
      ),
    );
    await tester.pump();
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSyncInterrupted)),
      findsOneWidget,
    );
    expect(tester.getRect(composer), base);
    expect(tester.getRect(message), item);
    controller.emit(controller.state.copyWith(streamLost: false, clearError: true, clearSyncError: true));
    await tester.pump();
    expect(
      find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSyncInterrupted)),
      findsNothing,
    );
    expect(tester.getRect(composer), base);
    expect(tester.getRect(message), item);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  for (final width in [320.0, 390.0]) {
    testWidgets('Work pet/sync overlay never collides at ${width.toInt()}dp, keyboard and activity', (tester) async {
      usePhoneView(tester);
      tester.view.physicalSize = Size(width * 2, 1688);
      mockClipboard(tester);
      final pack = pets.diskPack('spark');
      await pets.warmSheets(tester, pack);
      addTearDown(() => PetSheets.enabled = false);
      final harness = ChatHarness(
        session: 's1',
        states: {
          's1': ChatState(
            loading: false,
            running: true,
            items: [UserChatItem(seq: 1, time: DateTime(2026), text: '保留工作历史', images: const [], files: const [])],
          ),
        },
        extra: pets.petOverrides(pack: pack, clock: pets.TestClock()),
      );
      final shot = GlobalKey();
      await tester.pumpWidget(RepaintBoundary(
        key: shot,
        child: testApp(
          const HomeHeader(height: 76, child: WorkPetStage(sessionId: 's1', child: ChatScreen())),
          overrides: harness.overrides,
        ),
      ));
      await pumpFrames(tester, 15);
      final controller = harness.controllers['s1']!;
      final composer = find.byType(Composer);
      final pet = find.byKey(const ValueKey('pet-body'));
      final message = find.text('保留工作历史');
      final activity = find.byType(ActivityStrip);
      expect(pet, findsOneWidget);
      expect(activity, findsWidgets);
      for (final keyboard in [false, true]) {
        tester.view.viewInsets = FakeViewPadding(bottom: keyboard ? 600 : 0);
        await pumpFrames(tester, 10);
        final idle = tester.getRect(composer);
        final history = tester.getRect(message);
        final strip = tester.getRect(activity.first);
        controller.emit(controller.state.copyWith(syncing: true));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 450));
        final visible = find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSynchronizing));
        expect(visible, findsOneWidget);
        final rect = tester.getRect(visible);
        expect(rect.bottom, lessThan(idle.top));
        expect(rect.top, greaterThan(tester.getRect(pet).bottom));
        expect(rect.overlaps(strip), isFalse);
        expect(tester.getRect(composer), idle);
        expect(tester.getRect(message), history);
        expect(tester.getRect(activity.first), strip);
        final out = Platform.environment['SESSION_SYNC_SCREENSHOTS'];
        if (out != null) {
          final boundary = shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final data = await tester.runAsync(() async {
            final image = await boundary.toImage(pixelRatio: 2);
            final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
            image.dispose();
            return bytes!;
          });
          File('$out/work-pet-${width.toInt()}-${keyboard ? 'keyboard' : 'rest'}.png')
              .writeAsBytesSync(data!.buffer.asUint8List());
        }
        controller.emit(controller.state.copyWith(syncing: false, streamLost: true, syncError: 'test follow failure'));
        await tester.pump();
        final failed = find.descendant(of: find.byType(SessionSyncHint), matching: find.text(appL10n.stateChatSyncInterrupted));
        expect(failed, findsOneWidget);
        expect(find.text(appL10n.stateChatSyncRetry).hitTestable(), findsOneWidget);
        expect(tester.getRect(failed).overlaps(tester.getRect(pet)), isFalse);
        expect(tester.getRect(composer), idle);
        controller.emit(controller.state.copyWith(streamLost: false, clearSyncError: true));
        await tester.pump();
        expect(failed, findsNothing);
        expect(tester.getRect(composer), idle);
        expect(tester.takeException(), isNull);
      }
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

}
