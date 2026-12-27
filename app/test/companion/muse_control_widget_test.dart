import 'package:dsh_app/l10n/gen/app_localizations.dart';
import 'package:dsh_app/ui/companion/browser_viewer.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/theme/app_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _app(MuseTask task) => ProviderScope(
  child: MaterialApp(
    theme: buildDarkTheme(),
    localizationsDelegates: L10n.localizationsDelegates,
    supportedLocales: L10n.supportedLocales,
    locale: const Locale('zh'),
    home: Scaffold(
      body: MuseTaskCard(
        taskId: task.taskId,
        session: task.chatSessionId,
        control: true,
        task: task,
      ),
    ),
  ),
);

const _control = MuseTaskControl(
  mode: 'analysis',
  source: 'zhiyao',
  provider: 'fixture',
  model: 'small',
  reasoningEffort: 'low',
  supplementAccepted: true,
  review: 'waiting',
  reviewId: 'notice-1',
);

MuseTask _task({required MuseTaskStatus status, String? summary, BrowserState? browser}) => MuseTask(
  browser: browser,
  taskId: 'muse-TestTask0000000001',
  requestId: 'chatreq-A-00000001',
  chatSessionId: 'chat-demo',
  goal: 'goal',
  status: status,
  workSessionId: 'session-abc',
  workLink: 'dsh-work://session/session-abc',
  workCreated: true,
  summary: summary,
  control: _control,
  nativeTurn: 4,
);

void main() {
  testWidgets('one browser action follows the same task through takeover and termination', (tester) async {
    const key = ValueKey('muse-open-browser');
    for (final state in ['waiting_user', 'human', 'stopped']) {
      final browser = BrowserState('id', 'muse-TestTask0000000001', 'account.example', 2, state, 3);
      await tester.pumpWidget(_app(_task(status: MuseTaskStatus.running, browser: browser)));
      await tester.pump();
      expect(find.byKey(key), findsOneWidget);
      expect(find.textContaining(browser.label), findsOneWidget);
      final button = tester.widget<OutlinedButton>(find.byKey(key));
      expect(button.onPressed != null, state != 'stopped');
    }
    expect(BrowserState.parse({'taskId':'other'}, 'task'), isNull);
  });

  testWidgets('control card hides completed status and Work summary', (tester) async {
    await tester.pumpWidget(_app(_task(status: MuseTaskStatus.completed, summary: 'done summary')));
    await tester.pump();

    expect(find.text('done summary'), findsNothing);
    expect(find.text('DSH 已结束本轮'), findsNothing);
    expect(find.byKey(const ValueKey('muse-open-work')), findsOneWidget);
    expect(find.byKey(const ValueKey('muse-task-details')), findsOneWidget);
  });

  testWidgets('control selection is shown only in details', (tester) async {
    await tester.pumpWidget(_app(_task(status: MuseTaskStatus.completed, summary: 'done summary')));
    await tester.pump();
    expect(find.textContaining('fixture/small'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('muse-task-details')));
    await tester.pumpAndSettle();
    expect(find.textContaining('fixture/small'), findsOneWidget);
    expect(find.textContaining('chatreq-A-00000001'), findsNothing);
    expect(find.textContaining('muse-TestTask0000000001'), findsNothing);
    expect(find.textContaining('session-abc'), findsNothing);
  });

  testWidgets('control card still surfaces a failed task without its summary', (tester) async {
    await tester.pumpWidget(_app(_task(status: MuseTaskStatus.failed, summary: 'should not render')));
    await tester.pump();

    expect(find.text('工作未完成'), findsOneWidget);
    expect(find.text('should not render'), findsNothing);
  });
}
