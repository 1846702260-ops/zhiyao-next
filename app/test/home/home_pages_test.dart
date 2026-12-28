import 'package:shared_preferences/shared_preferences.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/models_state.dart';
import 'package:dsh_app/state/read_list_cache.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';
import '../zy_life/fake_zy_host.dart';

FakeZyHost? _host;

Future<void> _closeHost() async {
  await _host?.close();
  _host = null;
}

void _surface(WidgetTester tester) {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(390, 1400);
  addTearDown(tester.view.reset);
}

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester);
  await tester.pump(const Duration(milliseconds: 200));
  await pumpFrames(tester);
}

Future<void> _pumpPage(
  WidgetTester tester,
  Widget page, {
  required FakeZyHost host,
  List<Override> extra = const [],
}) async {
  _surface(tester);
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump();
  await tester.pumpWidget(
    testApp(
      page,
      overrides: [
        activeConnectionProvider.overrideWithValue(AsyncData(host.hostConnection)),
        readListLiveConnectionProvider.overrideWithValue(host.hostConnection),
        modelCatalogProvider.overrideWith((ref) async=>testCatalog),
        modelListViewProvider.overrideWithValue(ReadListView(value:testCatalog)),
        ...extra,
      ],
    ),
  );
  await _settle(tester);
}

Future<void> _tapKey(WidgetTester tester, String key) async {
  final finder = find.byKey(ValueKey(key));
  if (finder.hitTestable().evaluate().isEmpty) {
    await tester.ensureVisible(finder);
    await tester.pump();
  }
  await tester.tap(finder);
  await _settle(tester);
}

Future<void> _resetTree(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump();
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  tearDown(_closeHost);

  group('动态页（zy-life 真实数据）', () {
    testWidgets('独立后台设置保存额度、默认无付费授权、急停及恢复', (tester) async {
      final host=_host=await FakeZyHost.inMemory();
      await _pumpPage(tester,const FeedPage(),host:host);
      await tester.tap(find.byTooltip('动态探索设置'));
      await tester.pumpAndSettle();
      final units=find.byKey(const ValueKey('1.budget.maxModelUnitsPerDay'));
      await tester.ensureVisible(units);
      await tester.enterText(units,'12');
      final marks = find.text('标记目标重大更新');
      await tester.scrollUntilVisible(marks, 160, scrollable: find.byType(Scrollable).first);
      await tester.ensureVisible(marks);
      await tester.tap(marks);
      await tester.pumpAndSettle();
      final limit = find.byKey(const ValueKey('1.budget.maxRemindersPerDay'));
      await tester.ensureVisible(limit);
      await tester.enterText(limit, '1');
      await tester.scrollUntilVisible(find.text('保存后台设置'),240,scrollable:find.byType(Scrollable).first);
      await tester.tap(find.text('保存后台设置'));
      await tester.pumpAndSettle();
      final patch=host.calls.lastWhere((c)=>c.method=='PUT').body!;
      expect(patch['budget']['maxModelUnitsPerDay'],12);
      expect(patch['budget']['maxRemindersPerDay'], 1);
      expect(patch['approvals']['majorUpdates'], isTrue);
      expect(patch['approvals']['paidModel'],false);
      expect(patch.containsKey('growthModelSelection'),isFalse);
      await tester.tap(find.text('紧急停止'));
      await tester.pumpAndSettle();
      expect(find.text('已紧急停止'),findsOneWidget);
      await tester.tap(find.text('解除急停'));
      await tester.pumpAndSettle();
      expect(host.calls.last.path,endsWith('/schedule/resume'));
    });

    testWidgets('展示真实动态、核验/更正与来源，点赞/点踩/转点子调用宿主', (tester) async {
      final host = _host = await FakeZyHost.inMemory(feedItems: [
        sampleFeedItem(id: 'feed-0001', title: '阳江今日天气与出行提示'),
        {
          ...sampleFeedItem(
            id: 'feed-0002',
            title: '旧闻更正版',
            verification: 'corrected',
            freshness: 'background',
            timeNotice: '【背景·2026-07-29】',
          ),
          'revisions': [
            {
              'previous': {'title': '更正前的旧标题'},
            },
          ],
        },
      ]);
      await _pumpPage(tester, const FeedPage(), host: host);

      expect(find.text('阳江今日天气与出行提示'), findsOneWidget);
      expect(find.text('旧闻更正版'), findsOneWidget);
      expect(find.text('为什么推荐：你关注本地天气与出行'), findsNWidgets(2));
      expect(find.text('已核实'), findsOneWidget);
      expect(find.text('已更正'), findsOneWidget);
      expect(find.text('背景资料'), findsOneWidget);
      expect(find.text('更正前：更正前的旧标题'), findsOneWidget);
      expect(find.text('示例来源'), findsNWidgets(2));
      final field = tester.widget<TextField>(find.byKey(const ValueKey('home-feed-interest')));
      expect(field.controller?.text, '关注阳江近期新闻与本地热点');

      await _tapKey(tester, 'home-feed-like-feed-0001');
      expect(host.feedItems[0]['status']['feedback'], 'like');
      expect(
        host.calls.where((c) => c.path.endsWith('/feed/items/feed-0001/feedback')).last.body?['action'],
        'like',
      );
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('home-feed-like-feed-0001')),
          matching: find.byIcon(Icons.thumb_up),
        ),
        findsOneWidget,
      );

      await _tapKey(tester, 'home-feed-dislike-feed-0002');
      expect(host.feedItems[1]['status']['feedback'], 'dislike');

      await _tapKey(tester, 'home-feed-to-idea-feed-0001');
      expect(host.ideas, hasLength(1));
      expect(host.ideas.first['title'], '阳江今日天气与出行提示');
      expect(host.feedItems[0]['linkedIdeaId'], host.ideas.first['id']);
      expect(find.text('已转成点子'), findsWidgets);
      expect(find.byKey(const ValueKey('home-feed-to-idea-feed-0001')), findsNothing);
    });

    testWidgets('服务可用但无动态时展示真实空态，手动探索生成结果后列表可读', (tester) async {
      final host = _host = await FakeZyHost.inMemory();
      await _pumpPage(tester, const FeedPage(), host: host);

      expect(find.text('还没有动态'), findsOneWidget);
      expect(find.byKey(const ValueKey('home-feed-explore')), findsOneWidget);
      expect(find.byKey(const ValueKey('zy-error-host')), findsNothing);

      host.newItemsOnExplore = 2;
      await _tapKey(tester, 'home-feed-explore');
      final explore = host.calls.lastWhere((c) => c.path.endsWith('/feed/explore'));
      expect(explore.method, 'POST');
      expect(explore.body?['maxItems'], 3);
      expect('${explore.body?['requestId']}', startsWith('zyreq-'));
      expect(find.text('探索完成，新增 2 条动态'), findsOneWidget);
      expect(find.text('新发现动态 102'), findsOneWidget);
      expect(find.text('新发现动态 101'), findsOneWidget);
      expect(find.text('还没有动态'), findsNothing);

      host.newItemsOnExplore = 0;
      await _tapKey(tester, 'home-feed-explore');
      expect(find.text('探索完成，本轮没有新的动态'), findsOneWidget);
    });

    testWidgets('已有动态同日更新时显示更新数', (tester) async {
      final host = _host = await FakeZyHost.inMemory();
      host.exploreUpdated = 1;
      host.newItemsOnExplore = 0;
      await _pumpPage(tester, const FeedPage(), host: host);
      await _tapKey(tester, 'home-feed-explore');
      expect(find.text('探索完成，更新了 1 条动态'), findsOneWidget);
      expect(find.text('探索完成，本轮没有新的动态'), findsNothing);
    });

    testWidgets('探索冲突与探索失败分别给出明确提示', (tester) async {
      final host = _host = await FakeZyHost.inMemory();
      await _pumpPage(tester, const FeedPage(), host: host);

      host.exploreConflict = true;
      await _tapKey(tester, 'home-feed-explore');
      expect(find.text('已有探索正在进行，请稍后再看'), findsOneWidget);

      host.exploreConflict = false;
      host.exploreFail = true;
      await _tapKey(tester, 'home-feed-explore');
      expect(find.textContaining('探索失败：探索生成失败：模型不可用'), findsOneWidget);
    });

    testWidgets('保存探索指令（PUT + expectedVersion）与版本冲突提示', (tester) async {
      final host = _host = await FakeZyHost.inMemory(instructionText: '旧指令');
      await _pumpPage(tester, const FeedPage(), host: host);

      final field = find.byKey(const ValueKey('home-feed-interest'));
      expect(tester.widget<TextField>(field).controller?.text, '旧指令');
      await tester.enterText(field, '关注开源 AI 与本地新闻');
      await _tapKey(tester, 'home-feed-interest-send');
      final put = host.calls.lastWhere((c) => c.path.endsWith('/feed/instruction') && c.method == 'PUT');
      expect(put.method, 'PUT');
      expect(put.body?['text'], '关注开源 AI 与本地新闻');
      expect(put.body?['expectedVersion'], 1);
      expect(host.instruction['text'], '关注开源 AI 与本地新闻');
      expect(host.instruction['version'], 2);
      expect(find.text('指令已保存，将在下一版动态生效'), findsOneWidget);

      host.saveInstructionConflict = true;
      await tester.enterText(field, '会冲突的指令');
      await _tapKey(tester, 'home-feed-interest-send');
      expect(find.textContaining('指令已被其他操作更新'), findsOneWidget);
      expect(host.instruction['text'], '关注开源 AI 与本地新闻');
    });

    testWidgets('未连接、宿主不支持与读取失败各自显示对应状态，可重试恢复', (tester) async {
      _surface(tester);
      // 未连接宿主
      await tester.pumpWidget(testApp(const FeedPage()));
      await _settle(tester);
      expect(find.byKey(const ValueKey('zy-error-host')), findsOneWidget);
      expect(find.text('未连接宿主'), findsOneWidget);
      expect(find.byKey(const ValueKey('zy-feed-empty')), findsNothing);

      // 宿主没有 zy-life/1
      final host = _host = await FakeZyHost.inMemory(feedItems: [sampleFeedItem()]);
      host.catalogMissing = true;
      await _pumpPage(tester, const FeedPage(), host: host);
      expect(find.byKey(const ValueKey('zy-error-unsupported')), findsOneWidget);
      expect(find.text('当前宿主未提供自主成长服务'), findsOneWidget);
      expect(find.byKey(const ValueKey('zy-feed-empty')), findsNothing);

      // 请求失败 + 重试恢复
      host.catalogMissing = false;
      host.feedListErrorStatus = 500;
      await _pumpPage(tester, const FeedPage(), host: host);
      expect(find.byKey(const ValueKey('zy-error-failed')), findsOneWidget);
      expect(find.textContaining('动态服务暂时不可用'), findsOneWidget);
      host.feedListErrorStatus = null;
      await _tapKey(tester, 'zy-retry');
      expect(find.text('阳江今日天气与出行提示'), findsOneWidget);
      expect(find.byKey(const ValueKey('zy-error-failed')), findsNothing);
    });
  });

  group('点子页（zy-life 真实数据）', () {
    testWidgets('展示真实点子与状态/来源，新增点子并转成目标', (tester) async {
      final host = _host = await FakeZyHost.inMemory(ideas: [
        sampleIdea(id: 'idea-0001', title: '已有想法'),
        sampleIdea(id: 'idea-0002', title: '来自动态的想法', sourceKind: 'feed', status: 'adopted'),
      ]);
      await _pumpPage(tester, const IdeasPage(), host: host);

      expect(find.text('已有想法'), findsOneWidget);
      expect(find.text('来自动态的想法'), findsOneWidget);
      expect(find.text('待考虑'), findsOneWidget);
      expect(find.text('已采纳'), findsOneWidget);
      expect(find.text('来自动态'), findsOneWidget);

      await tester.enterText(find.byKey(const ValueKey('home-ideas-title')), '新想法');
      await _tapKey(tester, 'home-ideas-add');
      final created = host.calls.lastWhere((c) => c.path.endsWith('/ideas') && c.method == 'POST');
      expect(created.body?['title'], '新想法');
      expect(host.ideas.first['title'], '新想法');
      expect(find.text('新想法'), findsOneWidget);
      expect(find.text('已添加点子'), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const ValueKey('home-ideas-title'))).controller?.text, '');

      await _tapKey(tester, 'home-idea-to-goal-idea-0001');
      expect(host.calls.any((c) => c.method == 'POST' && c.path.endsWith('/ideas/idea-0001/to-goal')), isTrue);
      expect(host.goals.any((g) => g['title'] == '已有想法'), isTrue);
      expect(host.ideas.firstWhere((i) => i['id'] == 'idea-0001')['status'], 'converted');
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('zy-idea-item-idea-0001')),
          matching: find.text('已转成目标'),
        ),
        findsOneWidget,
      );
      expect(find.byKey(const ValueKey('home-idea-to-goal-idea-0001')), findsNothing);
    });

    testWidgets('没有点子时显示真实空态；无宿主时显示未连接', (tester) async {
      final host = _host = await FakeZyHost.inMemory();
      await _pumpPage(tester, const IdeasPage(), host: host);
      expect(find.text('暂时没有点子'), findsOneWidget);
      expect(find.textContaining('记下第一个点子'), findsOneWidget);

      await _resetTree(tester);
      _surface(tester);
      await tester.pumpWidget(testApp(const IdeasPage()));
      await _settle(tester);
      expect(find.text('未连接宿主'), findsOneWidget);
      expect(find.byKey(const ValueKey('zy-ideas-empty')), findsNothing);
    });
  });

  group('目标页（zy-life 真实数据）', () {
    testWidgets('展示真实目标、证据与阶段，暂停/恢复/完成调用宿主并更新界面', (tester) async {
      final host = _host = await FakeZyHost.inMemory(goals: [
        sampleGoal(id: 'goal-0001', title: '每周跑步三次'),
        sampleGoal(
          id: 'goal-0002',
          title: '学习 Flutter 动画',
          category: 'study',
          phase: 'paused',
          stage: 'review',
          sourceKind: 'idea',
          important: true,
          nextStep: '完成动画课程第三课',
          workTaskId: 'muse-Task2',
        ),
      ]);
      await _pumpPage(tester, const GoalsPage(), host: host);

      expect(find.text('每周跑步三次'), findsOneWidget);
      expect(find.text('学习 Flutter 动画'), findsOneWidget);
      expect(find.text('已暂停'), findsOneWidget);
      expect(find.text('复核中'), findsOneWidget);
      expect(find.text('1 条证据'), findsNWidgets(2));
      expect(find.text('下一步：预约周三傍晚的 5 公里'), findsOneWidget);
      expect(find.text('已完成第一次 5 公里'), findsNWidgets(2));
      final second = find.byKey(const ValueKey('zy-goal-item-goal-0002'));
      expect(find.descendant(of: second, matching: find.text('学习')), findsOneWidget);
      expect(find.descendant(of: second, matching: find.text('来自点子')), findsOneWidget);
      expect(find.descendant(of: second, matching: find.text('已交 Work')), findsOneWidget);
      expect(find.descendant(of: second, matching: find.text('重要')), findsOneWidget);
      final first = find.byKey(const ValueKey('zy-goal-item-goal-0001'));
      expect(find.descendant(of: first, matching: find.text('健康')), findsOneWidget);
      expect(find.descendant(of: first, matching: find.text('进行中')), findsWidgets);

      await _tapKey(tester, 'home-goal-pause-goal-0001');
      expect(host.goals.firstWhere((g) => g['id'] == 'goal-0001')['phase'], 'paused');
      expect(find.byKey(const ValueKey('home-goal-resume-goal-0001')), findsOneWidget);

      await _tapKey(tester, 'home-goal-resume-goal-0001');
      expect(host.goals.firstWhere((g) => g['id'] == 'goal-0001')['phase'], 'active');

      await _tapKey(tester, 'home-goal-complete-goal-0001');
      final complete = host.goals.firstWhere((g) => g['id'] == 'goal-0001');
      expect(complete['phase'], 'completed');
      expect(complete['stage'], 'done');
      expect(find.byKey(const ValueKey('home-goal-pause-goal-0001')), findsNothing);
      expect(find.byKey(const ValueKey('home-goal-complete-goal-0001')), findsNothing);
    });

    testWidgets('创建目标读取标题与分类，空态与无宿主状态正确', (tester) async {
      final host = _host = await FakeZyHost.inMemory();
      await _pumpPage(tester, const GoalsPage(), host: host);
      expect(find.text('还没有目标'), findsOneWidget);
      expect(find.textContaining('创建第一个目标'), findsOneWidget);

      await tester.enterText(find.byKey(const ValueKey('home-goals-title')), '每周跑步三次');
      await _tapKey(tester, 'home-goal-cat-study');
      await _tapKey(tester, 'home-goals-create');
      final create = host.calls.lastWhere((c) => c.path.endsWith('/goals') && c.method == 'POST');
      expect(create.body?['title'], '每周跑步三次');
      expect(create.body?['category'], 'study');
      expect(host.goals.single['title'], '每周跑步三次');
      expect(find.text('每周跑步三次'), findsOneWidget);
      expect(find.text('已创建目标'), findsOneWidget);
      expect(find.text('计划中'), findsOneWidget);

      await _resetTree(tester);
      _surface(tester);
      await tester.pumpWidget(testApp(const GoalsPage()));
      await _settle(tester);
      expect(find.text('未连接宿主'), findsOneWidget);
      expect(find.byKey(const ValueKey('zy-goals-empty')), findsNothing);
    });

    testWidgets('目标自主推进：展示状态，开启/暂停/恢复/撤回走宿主策略接口并更新界面', (tester) async {
      final host = _host = await FakeZyHost.inMemory(goals: [
        sampleGoal(id: 'goal-0001', title: '每周跑步三次'),
        sampleGoal(
          id: 'goal-0002',
          title: '持续跟进公开文档更新',
          autonomy: {
            'protocol': 'zy-goal-autonomy/1',
            'enabled': true,
            'autoComplete': false,
            'policyVersion': 1,
            'state': 'idle',
            'blockedReason': null,
            'steps': <dynamic>[],
          },
        ),
      ]);
      await _pumpPage(tester, const GoalsPage(), host: host);

      expect(find.text('自主推进中'), findsOneWidget);
      final second = find.byKey(const ValueKey('zy-goal-item-goal-0002'));
      expect(find.descendant(of: second, matching: find.text('暂停自主')), findsOneWidget);
      expect(find.descendant(of: second, matching: find.text('撤回授权')), findsOneWidget);
      expect(find.byKey(const ValueKey('home-goal-autonomy-enable-goal-0001')), findsOneWidget);

      await _tapKey(tester, 'home-goal-autonomy-enable-goal-0001');
      expect(find.text('开启目标自主推进？'), findsOneWidget);
      await _tapKey(tester, 'home-goal-autonomy-autocomplete');
      await _tapKey(tester, 'home-goal-autonomy-enable-confirm');
      var enable = host.calls.lastWhere((c) => c.path.endsWith('/goals/goal-0001/autonomy'));
      expect(enable.body?['action'], 'enable');
      expect(enable.body?['autoComplete'], true);
      expect(enable.body?['expectedPolicyVersion'], 0);
      expect(host.goals.firstWhere((g) => g['id'] == 'goal-0001')['autonomy']['enabled'], true);
      expect(find.byKey(const ValueKey('home-goal-autonomy-pause-goal-0001')), findsOneWidget);

      await _tapKey(tester, 'home-goal-autonomy-pause-goal-0001');
      var call = host.calls.lastWhere((c) => c.path.endsWith('/goals/goal-0001/autonomy'));
      expect(call.body?['action'], 'pause');
      expect(call.body?['expectedPolicyVersion'], 1);
      expect(host.goals.firstWhere((g) => g['id'] == 'goal-0001')['autonomy']['state'], 'paused');
      expect(find.byKey(const ValueKey('home-goal-autonomy-resume-goal-0001')), findsOneWidget);

      await _tapKey(tester, 'home-goal-autonomy-resume-goal-0001');
      call = host.calls.lastWhere((c) => c.path.endsWith('/goals/goal-0001/autonomy'));
      expect(call.body?['action'], 'resume');
      expect(host.goals.firstWhere((g) => g['id'] == 'goal-0001')['autonomy']['state'], 'idle');

      await _tapKey(tester, 'home-goal-autonomy-revoke-goal-0001');
      expect(find.text('撤回自主授权？'), findsOneWidget);
      await _tapKey(tester, 'home-goal-autonomy-revoke-confirm');
      call = host.calls.lastWhere((c) => c.path.endsWith('/goals/goal-0001/autonomy'));
      expect(call.body?['action'], 'revoke');
      final revoked = host.goals.firstWhere((g) => g['id'] == 'goal-0001')['autonomy'] as Map;
      expect(revoked['enabled'], false);
      expect(revoked['state'], 'revoked');
      expect(find.text('自主已撤回'), findsOneWidget);
      expect(find.byKey(const ValueKey('home-goal-autonomy-enable-goal-0001')), findsOneWidget);
    });
  });
}
