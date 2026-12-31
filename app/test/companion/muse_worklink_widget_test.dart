// Widget-level tests for the Chat→Work "查看工作" jump (ZY-MUSE-MVP-01).
//
// Regression for the coordination finding: the previous test passed a bare
// ProviderContainer where a WidgetRef is required (Dart type-incompatible).
// Here the jump is triggered by tapping a real button inside a Consumer, so
// the WidgetRef type is correct and the click path is genuinely exercised.

import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('tapping 查看工作 selects the receipt session and switches to the Work/Chat tab',
      (tester) async {
        final container = ProviderContainer();
        addTearDown(container.dispose);
        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: const MaterialApp(
              home: Scaffold(
                body: _JumpButton(),
              ),
            ),
          ),
        );

        expect(container.read(homeTabProvider), HomeTab.companion);
        expect(container.read(currentSessionProvider), isNull);

        await tester.tap(find.byKey(const ValueKey('muse-open-work')));
        await tester.pumpAndSettle();

        expect(container.read(currentSessionProvider), 'project-A');
        expect(container.read(homeTabProvider), HomeTab.chat);

        // Reusing the jump retargets both, never leaving a stale session behind.
        await tester.tap(find.byKey(const ValueKey('muse-open-work')));
        await tester.pumpAndSettle();
        expect(container.read(currentSessionProvider), 'project-A');
        expect(container.read(homeTabProvider), HomeTab.chat);
      });
}

class _JumpButton extends ConsumerWidget {
  const _JumpButton();

  @override
  Widget build(BuildContext context, WidgetRef ref) => OutlinedButton.icon(
        key: const ValueKey('muse-open-work'),
        onPressed: () => openMuseWork(ref, 'project-A'),
        icon: const Icon(Icons.open_in_new),
        label: const Text('查看工作'),
      );
}
