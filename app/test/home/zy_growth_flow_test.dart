import 'package:shared_preferences/shared_preferences.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';
import '../zy_life/fake_zy_host.dart';

class _FlowPages extends StatefulWidget {
  const _FlowPages();

  @override
  State<_FlowPages> createState() => _FlowPagesState();
}

class _FlowPagesState extends State<_FlowPages> {
  int _index = 0;

  void _go(int index) => setState(() => _index = index);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Column(
        children: [
          Row(
            children: [
              TextButton(key: const ValueKey('flow-feed'), onPressed: () => _go(0), child: const Text('feed')),
              TextButton(key: const ValueKey('flow-ideas'), onPressed: () => _go(1), child: const Text('ideas')),
              TextButton(key: const ValueKey('flow-goals'), onPressed: () => _go(2), child: const Text('goals')),
            ],
          ),
          Expanded(
            child: switch (_index) {
              1 => const IdeasPage(),
              2 => const GoalsPage(),
              _ => const FeedPage(),
            },
          ),
        ],
      ),
    );
  }
}

void main() {
  testWidgets('跨页闭环：手动探索 → 动态页读到 → 转点子 → 转目标 → 目标页完成', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 1400);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      testApp(
        const _FlowPages(),
        overrides: [activeConnectionProvider.overrideWithValue(AsyncData(host.hostConnection))],
      ),
    );
    await pumpFrames(tester);

    // 1. 空态下手动触发一次自主成长，结果直接在动态页读到。
    expect(find.text('还没有动态'), findsOneWidget);
    host.newItemsOnExplore = 1;
    await tester.tap(find.byKey(const ValueKey('home-feed-explore')));
    await pumpFrames(tester);
    expect(host.calls.any((c) => c.method == 'POST' && c.path.endsWith('/feed/explore')), isTrue);
    expect(find.text('新发现动态 101'), findsOneWidget);

    // 2. 把探索结果转成点子。
    await tester.tap(find.byKey(const ValueKey('home-feed-to-idea-feed-0101')));
    await pumpFrames(tester);
    expect(host.ideas, hasLength(1));
    expect(host.ideas.single['title'], '新发现动态 101');
    final ideaId = host.ideas.single['id'] as String;

    // 3. 点子页能读到同一条，并转成目标。
    await tester.tap(find.byKey(const ValueKey('flow-ideas')));
    await pumpFrames(tester);
    expect(find.byKey(ValueKey('zy-idea-item-$ideaId')), findsOneWidget);
    expect(find.text('新发现动态 101'), findsOneWidget);
    await tester.tap(find.byKey(ValueKey('home-idea-to-goal-$ideaId')));
    await pumpFrames(tester);
    expect(host.goals, hasLength(1));
    expect(host.goals.single['title'], '新发现动态 101');
    final goalId = host.goals.single['id'] as String;

    // 4. 目标页能读到同一个目标，并完成它。
    await tester.tap(find.byKey(const ValueKey('flow-goals')));
    await pumpFrames(tester);
    expect(find.byKey(ValueKey('zy-goal-item-$goalId')), findsOneWidget);
    await tester.tap(find.byKey(ValueKey('home-goal-complete-$goalId')));
    await pumpFrames(tester);
    expect(host.goals.single['phase'], 'completed');
    expect(find.byKey(ValueKey('home-goal-complete-$goalId')), findsNothing);
  });
}
