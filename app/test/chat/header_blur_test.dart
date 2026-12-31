import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/chat/chat_header.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/harness.dart';

void main() {
  for (final brightness in Brightness.values) {
    testWidgets('header blur toggles live and survives restart ($brightness)', (tester) async {
      SharedPreferences.setMockInitialValues({});
      FlutterSecureStorage.setMockInitialValues({});
      final scroll = ValueNotifier<double>(0);
      addTearDown(scroll.dispose);
      Future<ProviderContainer> mount() async {
        await tester.pumpWidget(
          testApp(
            AppMotionScope(
              fluid: false,
              progressiveBlur: true,
              child: Align(
                alignment: Alignment.topCenter,
                child: ChatHeaderBackdrop(height: 134, progress: scroll),
              ),
            ),
            brightness: brightness,
          ),
        );
        final container = ProviderScope.containerOf(tester.element(find.byType(ChatHeaderBackdrop)));
        for (var i = 0; i < 20 && !container.read(settingsProvider).loaded; i++) {
          await tester.pump();
        }
        expect(container.read(settingsProvider).loaded, isTrue);
        await tester.pump();
        return container;
      }

      final container = await mount();
      final blur = find.byKey(const ValueKey('chat-top-progressive-blur'));
      expect(blur, findsNothing);
      for (final progress in [0.1, 0.5, 1.0]) {
        scroll.value = progress;
        await tester.pump();
        expect(find.descendant(of: blur, matching: find.byType(BackdropFilter)), findsWidgets);
        expect(tester.getRect(blur).bottom, tester.getRect(find.byType(TopFade)).bottom);
      }
      await container.read(settingsProvider.notifier).setHeaderBlur(false);
      await tester.pump();
      expect(blur, findsNothing);
      expect(find.byType(TopFade), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
      final next = await mount();
      expect(blur, findsNothing);
      await next.read(settingsProvider.notifier).setHeaderBlur(true);
      await tester.pump();
      expect(blur, findsOneWidget);
    });
  }
}
