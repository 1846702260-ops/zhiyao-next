import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/workspaces_state.dart';
import 'package:dsh_app/ui/chat/chat_screen.dart';
import 'package:dsh_app/ui/chat/composer.dart';
import 'package:dsh_app/ui/chat/widgets/attachments.dart';
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';

class _NoNetworkWorkspaces extends WorkspacesController {
  @override
  WorkspacesState build() => const WorkspacesState();
}

void main() {
  for (final keyboard in [0.0, 300.0]) {
    testWidgets('live HomeShell composers align, keyboard=$keyboard', (tester) async {
      usePhoneView(tester);
      tester.view.padding = FakeViewPadding(top: 118, bottom: keyboard > 0 ? 0 : 68);
      tester.view.viewPadding = const FakeViewPadding(top: 118, bottom: 68);
      tester.view.viewInsets = FakeViewPadding(bottom: keyboard * 2);
      SharedPreferences.setMockInitialValues({});
      FlutterSecureStorage.setMockInitialValues({});
      final harness = ChatHarness(newChatCatalogs: true, session: 'work');
      await tester.pumpWidget(
        testApp(
          const HomeShell(),
          overrides: [...harness.overrides, workspacesProvider.overrideWith(_NoNetworkWorkspaces.new)],
        ),
      );
      await pumpFrames(tester);
      final tabs = ProviderScope.containerOf(
        tester.element(find.byType(HomeShell)),
        listen: false,
      ).read(homeTabProvider.notifier);
      Future<List<Rect>> measure({required bool work}) async {
        tabs.select(work ? HomeTab.chat : HomeTab.companion);
        await pumpFrames(tester);
        final finder = find
            .descendant(of: find.byType(work ? ChatScreen : MuseChat), matching: find.byType(Composer))
            .hitTestable();
        final composer = tester.widget<Composer>(finder);
        final editor = find.descendant(of: finder, matching: find.byType(TextField));
        final attachment = find.descendant(of: finder, matching: find.byType(AttachButton));
        // B21: both composers carry the leading attachment/plus button (Chat uses
        // it as the four-entry plus panel trigger `muse-plus`).
        expect(attachment, findsOneWidget);
        if (!work) expect(find.byKey(const ValueKey('muse-plus')), findsOneWidget);
        composer.focusNode!.unfocus();
        composer.controller.clear();
        await pumpFrames(tester);
        final empty = tester.getRect(finder);
        await tester.tap(editor);
        await pumpFrames(tester);
        final focused = tester.getRect(finder);
        await tester.enterText(editor, '第一行\n第二行\n第三行');
        await pumpFrames(tester);
        final multiline = tester.getRect(finder);
        expect(multiline.height, greaterThan(empty.height));
        if (!work) {
          expect(find.byKey(const ValueKey('muse-session')).hitTestable(), findsOneWidget);
          expect(find.descendant(of: finder, matching: find.byKey(const ValueKey('muse-session'))), findsNothing);
        }
        composer.focusNode!.unfocus();
        return [empty, focused, multiline];
      }

      final work = await measure(work: true);
      final chat = await measure(work: false);
      for (var i = 0; i < work.length; i++) {
        debugPrint('keyboard=$keyboard state=$i Work=${work[i]} Chat=${chat[i]}');
        expect(chat[i].left, closeTo(work[i].left, 1));
        expect(chat[i].right, closeTo(work[i].right, 1));
        expect(chat[i].bottom, closeTo(work[i].bottom, 1));
        if (i == 0) {
          // Idle single-row boxes still have the same height.
          expect(chat[i].height, closeTo(work[i].height, 1));
        } else {
          // B21 removed Chat's inline model footer while Work keeps its composer
          // model row, so a focused Work box is taller; alignment stays bottom/width.
          expect(work[i].height, greaterThanOrEqualTo(chat[i].height - 1));
        }
      }
    });
  }
}
