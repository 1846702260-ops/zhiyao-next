// 切页不能把正在做的事掐掉：草稿还在，对话页的 State 还活着（真机上流式回复
// 就是靠这个不被中断）；总览照实写本机 / 远程的状态，不拿占位数据充数。

import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/draft_store.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/overview/overview_page.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_client/dsh_client.dart';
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

class _FakeActiveHost extends ActiveHostController {
  _FakeActiveHost(this.initial);

  final HostRef initial;

  @override
  HostRef build() => initial;
}

HostConnection _connection({required bool local, String? name}) => HostConnection(
  client: DshClient(DshConnection(Uri.parse('http://127.0.0.1:9'))),
  isLocal: local,
  kind: local ? HostKind.local : HostKind.relay,
  hostId: local ? null : 'relay-1',
  name: name,
);

void main() {
  testWidgets('切到总览再回来：草稿还在，对话页没被销毁', (tester) async {
    final chat = GlobalKey<_ProbeChatState>();
    final probe = _Probe();

    await _pumpShell(
      tester,
      chatBuilder: (open) {
        probe.open = open;
        return _ProbeChat(key: chat, probe: probe);
      },
    );
    probe.open!();
    await tester.pumpAndSettle();
    expect(chat.currentState, isNotNull, reason: '对话默认在中间');

    await tester.enterText(find.byKey(const ValueKey('probe-input')), '还没发出去的半句');
    await tester.pump(const Duration(milliseconds: 500));
    expect(_echo(tester), '还没发出去的半句');

    // 切到总览：对话页只是看不见，不该被销毁。
    await tester.tap(find.byKey(const ValueKey('home-tab-overview')));
    await tester.pumpAndSettle();
    expect(find.byType(OverviewPage).hitTestable(), findsOneWidget);
    expect(chat.currentState, isNotNull, reason: '切页只挪下标，不 dispose 对话');
    expect(probe.disposes, 0);

    // 人在别的页上时，这个 State 还接收得到东西：回复不会因为切页断掉。
    chat.currentState!.tick();
    await tester.pump();
    expect(chat.currentState!.ticks, 1);

    probe.open!();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('home-tab-chat')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('probe-input')).hitTestable(), findsOneWidget);
    expect(_echo(tester), '还没发出去的半句');
    expect(tester.widget<TextField>(find.byKey(const ValueKey('probe-input'))).controller!.text, '还没发出去的半句');
    expect(probe.inits, 1, reason: '回来还是同一个对话页');
    expect(chat.currentState!.ticks, 1, reason: '切页期间攒下的状态没被重置');
  });

  testWidgets('总览照实写主机状态：已连接、未连接、离线、连接中', (tester) async {
    await _pumpShell(tester, connection: AsyncData(_connection(local: true)), startTab: HomeTab.overview);
    expect(find.text('已连接'), findsOneWidget);
    expect(find.text('本机'), findsOneWidget);
    expect(find.text('修复登录按钮重复提交'), findsOneWidget, reason: '最近会话取已有列表，不另编');

    await _pumpShell(tester, connection: const AsyncData<HostConnection?>(null), startTab: HomeTab.overview);
    expect(find.text('未连接'), findsOneWidget);
    expect(find.textContaining('不重试、不自动连接'), findsOneWidget);

    await _pumpShell(
      tester,
      connection: AsyncError<HostConnection?>(StateError('down'), StackTrace.empty),
      startTab: HomeTab.overview,
    );
    expect(find.text('离线'), findsOneWidget);

    await _pumpShell(tester, connection: const AsyncLoading<HostConnection?>(), startTab: HomeTab.overview);
    expect(find.text('连接中'), findsOneWidget);
  });

  testWidgets('换到远程主机：名字和状态跟着换，三页都还在', (tester) async {
    final hosts = _FakeActiveHost(HostRef.local);
    final chat = GlobalKey<_ProbeChatState>();
    await _pumpShell(
      tester,
      connection: AsyncData(_connection(local: true)),
      startTab: HomeTab.overview,
      chatBuilder: (_) => _ProbeChat(key: chat, probe: _Probe()),
      overrides: [activeHostProvider.overrideWith(() => hosts)],
    );
    expect(find.text('本机'), findsOneWidget);

    hosts.state = const HostRef.relay('relay-1', name: '老家的 Mac');
    await tester.pump();
    await tester.pumpAndSettle();
    expect(find.text('老家的 Mac'), findsOneWidget);
    expect(find.text('已连接'), findsOneWidget);

    // 三页都还在：总览看得见，对话页在树里（只是没被选中）。
    expect(find.byType(OverviewPage).hitTestable(), findsOneWidget);
    expect(chat.currentState, isNotNull, reason: '换主机不重建对话页');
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
            const Text('probe-chat'),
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
  AsyncValue<HostConnection?> connection = const AsyncData<HostConnection?>(null),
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
        activeConnectionProvider.overrideWithValue(connection),
        // 抽屉里那份「工作区」只在真连接时才去问引擎；测试里没有引擎。
        readListLiveConnectionProvider.overrideWithValue(null),
        if (startTab != HomeTab.chat) homeTabProvider.overrideWith(() => _FakeTab(startTab)),
        ...overrides,
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
}

