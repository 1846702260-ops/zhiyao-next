// 切页不能把正在做的事掐掉：草稿还在，对话页的 State 还活着（真机上流式回复
// 就是靠这个不被中断）。

import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/draft_store.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import 'golden_harness.dart';

class _FakeTab extends HomeTabController {
  _FakeTab(this.initial);

  final HomeTab initial;

  @override
  HomeTab build() => initial;
}

void main() {
  testWidgets('底栏切到动态再回来：草稿还在，对话页没被销毁', (tester) async {
    final chat = GlobalKey<_ProbeChatState>();
    final probe = _Probe();

    await _pumpShell(
      tester,
      startTab: HomeTab.chat,
      chatBuilder: (open) {
        probe.open = open;
        return _ProbeChat(key: chat, probe: probe);
      },
    );
    await tester.pumpAndSettle();
    expect(chat.currentState, isNotNull, reason: '工作页默认挂载');

    await tester.enterText(find.byKey(const ValueKey('probe-input')), '还没发出去的半句');
    await tester.pump(const Duration(milliseconds: 500));
    expect(_echo(tester), '还没发出去的半句');

    await tester.tap(find.byKey(const ValueKey('home-bottom-feed')));
    await tester.pumpAndSettle();
    expect(find.byType(FeedPage).hitTestable(), findsOneWidget);
    expect(chat.currentState, isNotNull, reason: '切页只移出可见层，不 dispose 对话');
    expect(probe.disposes, 0);

    chat.currentState!.tick();
    await tester.pump();
    expect(chat.currentState!.ticks, 1, reason: '离屏时节流但 State 仍在');

    await tester.tap(find.byKey(const ValueKey('home-bottom-chat')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('probe-input')).hitTestable(), findsOneWidget);
    expect(_echo(tester), '还没发出去的半句');
    expect(tester.widget<TextField>(find.byKey(const ValueKey('probe-input'))).controller!.text, '还没发出去的半句');
    expect(probe.inits, 1, reason: '回来还是同一个对话页');
    expect(chat.currentState!.ticks, 1, reason: '切页期间攒下的状态没被重置');
  });

  testWidgets('左抽屉无页面导航行；底栏切工作页，对话页仍保留', (tester) async {
    final probe = _Probe();
    await _pumpShell(
      tester,
      startTab: HomeTab.companion,
      chatBuilder: (open) {
        probe.open = open;
        return _ProbeChat(key: const ValueKey('probe-chat'), probe: probe);
      },
    );
    await tester.tap(find.byKey(const ValueKey('companion-drawer-open')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand')), findsOneWidget);
    // 主人反馈：左抽屉上方的页面导航行已删除。
    for (final tab in HomeTab.values) {
      expect(find.byKey(ValueKey('home-tab-${tab.id}')), findsNothing);
    }
    await tester.tapAt(const Offset(380, 420));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('brand')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('home-bottom-chat')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('probe-chat')).hitTestable(), findsOneWidget);
    expect(probe.inits, 1);
  });
}

String _echo(WidgetTester tester) => tester.widget<Text>(find.byKey(const ValueKey('probe-echo'))).data!;

class _Probe {
  VoidCallback? open;
  int inits = 0;
  int disposes = 0;
}

class _ProbeChat extends StatefulWidget {
  const _ProbeChat({super.key, required this.probe});

  final _Probe probe;

  @override
  State<_ProbeChat> createState() => _ProbeChatState();
}

class _ProbeChatState extends State<_ProbeChat> {
  final _controller = TextEditingController();
  int ticks = 0;

  @override
  void initState() {
    super.initState();
    widget.probe.inits++;
  }

  @override
  void dispose() {
    widget.probe.disposes++;
    _controller.dispose();
    super.dispose();
  }

  void tick() => setState(() => ticks++);

  @override
  Widget build(BuildContext context) {
    return Consumer(
      builder: (context, ref, _) {
        final draft = ref.watch(draftStoreProvider.select((s) => s.drafts['new']?.text ?? ''));
        return Column(
          children: [
            const SizedBox(height: 80),
            const Text('probe-chat', key: ValueKey('probe-chat')),
            Text('ticks $ticks', key: const ValueKey('probe-ticks')),
            TextField(
              key: const ValueKey('probe-input'),
              controller: _controller,
              onChanged: (value) => ref.read(draftStoreProvider.notifier).save('new', value, const []),
            ),
            Text(draft, key: const ValueKey('probe-echo')),
          ],
        );
      },
    );
  }
}

Future<void> _pumpShell(
  WidgetTester tester, {
  Widget Function(VoidCallback open)? chatBuilder,
  HomeTab startTab = HomeTab.chat,
  List<Override> overrides = const [],
}) async {
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(390 * 2, 844 * 2);
  tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    goldenApp(
      home: HomeShell(
        chatBuilder: chatBuilder ?? (_) => const SizedBox.expand(child: Center(child: Text('probe-chat'))),
      ),
      brightness: Brightness.light,
      overrides: [
        localRuntimeProvider.overrideWith(() => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus))),
        settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
        readListLiveConnectionProvider.overrideWithValue(null),
        homeTabProvider.overrideWith(() => _FakeTab(startTab)),
        ...overrides,
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
}
