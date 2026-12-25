import 'package:dsh_app/state/chat_state.dart';
import 'package:dsh_app/state/community_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/safe_mode_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

class _FixedCommunity extends CommunityController {
  _FixedCommunity(this.feed);
  final CommunityFeed feed;

  @override
  Future<CommunityState> build() async => CommunityState(feed: feed, origin: CommunityOrigin.bundled);
}

CommunityFeed _feed() => CommunityFeed(
  revision: 1,
  tagline: '知遥社区',
  plugins: const [CommunityPlugin(name: 'dsh-weather', note: '天气查询')],
  prompts: const [CommunityPrompt(title: '整理会议纪要', summary: '把记录变成行动项', prompt: '请整理这份会议纪要')],
  updates: [
    CommunityUpdate(date: DateTime(2026, 12, 25), title: '十二月更新', summary: '新的工作流'),
  ],
);

Widget _app(Widget child, {required List<Override> overrides, Brightness brightness = Brightness.light}) =>
    testApp(Scaffold(body: child), overrides: overrides, brightness: brightness);

void main() {
  testWidgets('动态页展示社区更新、插件和提示词，点子进入工作输入框', (tester) async {
    await tester.pumpWidget(
      _app(
        const FeedPage(),
        overrides: [
          communityProvider.overrideWith(() => _FixedCommunity(_feed())),
          homeTabProvider.overrideWith(() => _Tab(HomeTab.feed)),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('十二月更新'), findsOneWidget);
    expect(find.text('dsh-weather'), findsOneWidget);
    expect(find.text('整理会议纪要'), findsOneWidget);

    await tester.tap(find.text('整理会议纪要'));
    await tester.pump();
    final container = ProviderScope.containerOf(tester.element(find.byType(FeedPage)));
    expect(container.read(homeTabProvider), HomeTab.chat);
    expect(container.read(repairDraftProvider), '请整理这份会议纪要');
  });

  testWidgets('动态页空数据给出明确空态', (tester) async {
    await tester.pumpWidget(
      _app(
        const FeedPage(),
        overrides: [
          communityProvider.overrideWith(() => _FixedCommunity(CommunityFeed.empty)),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('暂时没有新动态'), findsOneWidget);
  });

  testWidgets('点子页展示提示词并在点击后切到工作且不发送', (tester) async {
    await tester.pumpWidget(
      _app(
        const IdeasPage(),
        overrides: [
          communityProvider.overrideWith(() => _FixedCommunity(_feed())),
          homeTabProvider.overrideWith(() => _Tab(HomeTab.ideas)),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('整理会议纪要'), findsOneWidget);
    await tester.tap(find.text('整理会议纪要'));
    await tester.pump();
    final container = ProviderScope.containerOf(tester.element(find.byType(IdeasPage)));
    expect(container.read(homeTabProvider), HomeTab.chat);
    expect(container.read(repairDraftProvider), '请整理这份会议纪要');
  });

  testWidgets('点子页空数据给出明确空态', (tester) async {
    await tester.pumpWidget(
      _app(
        const IdeasPage(),
        overrides: [
          communityProvider.overrideWith(() => _FixedCommunity(CommunityFeed.empty)),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('暂时没有点子'), findsOneWidget);
  });

  testWidgets('目标页无会话时给出空态并可跳到工作页', (tester) async {
    await tester.pumpWidget(
      _app(
        const GoalsPage(),
        overrides: [
          currentSessionProvider.overrideWith(() => FixedSession(null)),
          homeTabProvider.overrideWith(() => _Tab(HomeTab.goals)),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('当前会话还没有目标'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('home-goals-open-work')));
    await tester.pump();
    final container = ProviderScope.containerOf(tester.element(find.byType(GoalsPage)));
    expect(container.read(homeTabProvider), HomeTab.chat);
  });

  testWidgets('目标页显示当前工作会话的阶段、轮数和目标', (tester) async {
    const session = 'session-goal';
    final chat = FakeChatController(
      session,
      const ChatState(
        loading: false,
        goal: GoalProjection(
          roundsStarted: 2,
          goal: GoalSnapshot(id: 'g1', revision: 1, objective: '整理发布流程', phase: GoalPhase.active, maxGoalRounds: 10),
        ),
      ),
    );
    await tester.pumpWidget(
      _app(
        const GoalsPage(),
        overrides: [
          currentSessionProvider.overrideWith(() => FixedSession(session)),
          chatProvider.overrideWith2((_) => chat),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('进行中'), findsOneWidget);
    expect(find.text('整理发布流程'), findsOneWidget);
    expect(find.textContaining('2'), findsWidgets);
  });

  testWidgets('新页面在深色主题下正常渲染', (tester) async {
    await tester.pumpWidget(
      _app(
        const FeedPage(),
        overrides: [communityProvider.overrideWith(() => _FixedCommunity(_feed()))],
        brightness: Brightness.dark,
      ),
    );
    await tester.pump();
    expect(find.text('十二月更新'), findsOneWidget);
    expect(find.text('动态'), findsOneWidget);
  });
}

class _Tab extends HomeTabController {
  _Tab(this.initial);
  final HomeTab initial;

  @override
  HomeTab build() => initial;
}
