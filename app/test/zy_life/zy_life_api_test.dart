import 'dart:convert';

import 'package:dsh_app/state/zy_life_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_zy_host.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('仅宿主正文读取受限标记可提示浏览器，旧卡片默认第 1 版', () {
    final plain = ZyFeedItem.tryParse({'id': 'post', 'verification': 'unverified'})!;
    expect(plain.needsBrowser, isFalse);
    expect(plain.eventVersion, 1);
    expect(ZyFeedItem.tryParse({'id': 'post', 'needsBrowser': true})!.needsBrowser, isTrue);
  });

  late FakeZyHost host;
  var started = false;

  Future<FakeZyHost> start({
    List<Map<String, dynamic>>? feedItems,
    List<Map<String, dynamic>>? ideas,
    List<Map<String, dynamic>>? goals,
    String instructionText = '关注阳江近期新闻与本地热点',
  }) async {
    final h = await FakeZyHost.start(
      feedItems: feedItems,
      ideas: ideas,
      goals: goals,
      instructionText: instructionText,
    );
    started = true;
    return h;
  }

  tearDown(() async {
    if (started) await host.close();
  });

  test('无宿主或不安全远程连接给出明确不可用错误', () async {
    await expectLater(const ZyLifeApi(null).catalog(), throwsA(isA<ZyLifeHostUnavailable>()));
    final remote = DshClient(DshConnection(Uri.parse('http://192.168.1.5:3080')));
    addTearDown(remote.close);
    await expectLater(ZyLifeApi(remote).catalog(), throwsA(isA<ZyLifeHostUnavailable>()));
  });

  test('能力目录：可用、宿主路由缺失、契约不符三种结果', () async {
    host = await start();
    final api = ZyLifeApi(host.client);
    final catalog = await api.catalog();
    expect(catalog.contract, 'zy-life/1');
    expect(catalog.supports('feed-explore'), isTrue);
    expect(catalog.mediaSupported, isFalse);

    host.catalogMissing = true;
    await expectLater(api.catalog(), throwsA(isA<ZyLifeUnsupported>()));

    host.catalogMissing = false;
    host.catalogContract = 'zy-life/9';
    await expectLater(api.catalog(), throwsA(isA<ZyLifeUnsupported>()));
  });

  test('动态列表解析、丢弃畸形条目并支持游标分页', () async {
    host = await start(
      feedItems: [
        sampleFeedItem(id: 'feed-0001', title: '第一条'),
        sampleFeedItem(
          id: 'feed-0002',
          title: '更正过的旧闻',
          verification: 'corrected',
          freshness: 'background',
          timeNotice: '【背景·2026-07-29】',
        ),
        sampleFeedItem(id: 'feed-0003', title: '第三条'),
      ],
    );
    host.feedItems.add({'id': ''});
    final page = await ZyLifeApi(host.client).listFeed(limit: 2);
    expect(page.items.map((e) => e.id), ['feed-0001', 'feed-0002']);
    expect(page.nextCursor, '2');
    expect(page.items[1].verification, 'corrected');
    expect(page.items[1].freshness, 'background');
    expect(page.items[1].timeNotice, '【背景·2026-07-29】');

    final next = await ZyLifeApi(host.client).listFeed(limit: 2, cursor: '2');
    expect(next.items.map((e) => e.id), ['feed-0003']);
    expect(next.nextCursor, isNull);
  });

  test('动态列表服务错误映射为结构化异常，便于页面区分失败与空态', () async {
    host = await start();
    host.feedListErrorStatus = 500;
    await expectLater(
      ZyLifeApi(host.client).listFeed(),
      throwsA(
        isA<ZyLifeException>()
            .having((e) => e.status, 'status', 500)
            .having((e) => e.code, 'code', 'zy/internal')
            .having((e) => e.message, 'message', '动态服务暂时不可用'),
      ),
    );
  });

  test('lost response survives provider restart without another POST', () async {
    SharedPreferences.setMockInitialValues({});
    host = await start();
    host.exploreFail = true;
    ProviderContainer connect() =>
        ProviderContainer(overrides: [zyLifeApiProvider.overrideWithValue(ZyLifeApi(host.client))]);
    final first = connect();
    await expectLater(first.read(zyLifeActionsProvider).exploreFeed(), throwsA(isA<ZyLifeException>()));
    first.dispose();
    final second = connect();
    addTearDown(second.dispose);
    host.exploreUpdated = 1;
    final result = await second.read(zyLifeActionsProvider).exploreFeed();
    expect(result.run.id, 'recovered');
    expect(result.run.updated, 1);
    expect(host.calls.map((c) => c.method), ['POST', 'GET']);
    expect(host.calls.last.query['requestId'], host.calls.first.body?['requestId']);
    expect(host.calls.first.body?.containsKey('authorizePaidModel'), false);
  });

  test('one-time approval sends exact model, rate class and cap', () async {
    host = await start();
    final api = ZyLifeApi(host.client);
    for (final cost in ['paid', 'unknown']) {
      final scope = {'provider': 'fixture', 'model': 'demo', 'costClass': cost, 'budgetUnits': 3};
      await api.exploreFeed(requestId: cost, approval: scope);
      final body = host.calls.last.body!;
      expect(body['approvalScope'], scope);
      expect(body['authorizeUnknownCost'], cost == 'unknown');
      expect(body['authorizePaidModel'], true);
      expect(body['budgetUnits'], 3);
      expect(body.containsKey('approvedAdditionalUnits'), false);
    }
  });

  test('手动探索发送幂等 requestId/maxItems 并返回新动态；冲突与失败分别映射', () async {
    host = await start();
    host.newItemsOnExplore = 2;
    final api = ZyLifeApi(host.client);
    final result = await api.exploreFeed(requestId: 'zyreq-test1234', maxItems: 3);
    expect(result.run.result, 'ok');
    expect(result.run.produced, 2);
    expect(result.items.map((e) => e.title), ['新发现动态 101', '新发现动态 102']);
    final call = host.calls.lastWhere((c) => c.path.endsWith('/feed/explore'));
    expect(call.body?['requestId'], 'zyreq-test1234');
    expect(call.body?['maxItems'], 3);
    final feed = await api.listFeed();
    expect(feed.items.first.id, 'feed-0102');

    host.exploreConflict = true;
    await expectLater(
      api.exploreFeed(requestId: 'zyreq-conflict'),
      throwsA(
        isA<ZyLifeException>()
            .having((e) => e.conflict, 'conflict', isTrue)
            .having((e) => e.code, 'code', 'zy/conflict'),
      ),
    );

    host.exploreConflict = false;
    host.exploreFail = true;
    await expectLater(
      api.exploreFeed(requestId: 'zyreq-fail'),
      throwsA(
        isA<ZyLifeException>()
            .having((e) => e.code, 'code', 'zy/explore-failed')
            .having((e) => e.message, 'message', contains('探索生成失败')),
      ),
    );
  });

  test('反馈（点赞切换/点踩）与转点子返回更新后的对象', () async {
    host = await start(feedItems: [sampleFeedItem(id: 'feed-0001')]);
    final api = ZyLifeApi(host.client);
    final liked = await api.feedFeedback('feed-0001', 'like');
    expect(liked.feedback, 'like');
    expect(liked.read, isTrue);
    final unliked = await api.feedFeedback('feed-0001', 'like');
    expect(unliked.feedback, isNull);

    final idea = await api.feedToIdea('feed-0001', requestId: 'zyreq-idea1');
    expect(idea.title, '阳江今日天气与出行提示');
    expect(idea.sourceKind, 'feed');
    expect(idea.relatedFeedId, 'feed-0001');
    final listed = await api.listFeed();
    expect(listed.items.single.linkedIdeaId, idea.id);
    final again = await api.feedToIdea('feed-0001', requestId: 'zyreq-idea2');
    expect(again.id, idea.id);
    expect(host.ideas, hasLength(1));
  });

  test('探索指令读取与保存（PUT + expectedVersion），版本冲突映射 409', () async {
    host = await start(instructionText: '旧指令');
    final api = ZyLifeApi(host.client);
    final before = await api.readFeedInstruction();
    expect(before.text, '旧指令');
    expect(before.version, 1);

    final saved = await api.saveFeedInstruction('关注开源 AI 与本地新闻', expectedVersion: 1);
    expect(saved.version, 2);
    expect(saved.text, '关注开源 AI 与本地新闻');
    final call = host.calls.lastWhere((c) => c.path.endsWith('/feed/instruction'));
    expect(call.method, 'PUT');
    expect(call.body?['expectedVersion'], 1);
    expect((await api.readFeedInstruction()).text, '关注开源 AI 与本地新闻');

    host.saveInstructionConflict = true;
    await expectLater(
      api.saveFeedInstruction('冲突指令', expectedVersion: 2),
      throwsA(isA<ZyLifeException>().having((e) => e.conflict, 'conflict', isTrue)),
    );
  });

  test('点子增查与转目标，目标增查与暂停/恢复/完成', () async {
    host = await start(
      ideas: [sampleIdea(id: 'idea-0001', title: '已有想法')],
      goals: [sampleGoal(id: 'goal-0001', title: '已有目标', workTaskId: 'muse-Task1')],
    );
    final api = ZyLifeApi(host.client);

    final ideas = await api.listIdeas();
    expect(ideas.items.single.title, '已有想法');

    final created = await api.createIdea(title: '新点子', description: '补充说明', requestId: 'zyreq-create');
    expect(created.status, 'open');
    expect(created.sourceKind, 'manual');
    expect(host.ideas.first['title'], '新点子');

    final goal = await api.ideaToGoal(created.id, requestId: 'zyreq-togoal');
    expect(goal.title, '新点子');
    expect(goal.sourceKind, 'idea');
    final ideasAfter = await api.listIdeas();
    expect(ideasAfter.items.first.status, 'converted');
    expect(ideasAfter.items.first.convertedKind, 'goal');

    final goals = await api.listGoals();
    expect(goals.items.first.title, '新点子');
    expect(goals.items.map((g) => g.title), contains('已有目标'));
    expect(goals.items.firstWhere((g) => g.id == 'goal-0001').workTaskId, 'muse-Task1');

    final manual = await api.createGoal(title: '每周跑步三次', category: 'health', requestId: 'zyreq-goal');
    expect(manual.category, 'health');
    expect(manual.phase, 'active');
    expect(manual.stage, 'planned');

    final paused = await api.goalAction(manual.id, 'pause');
    expect(paused.phase, 'paused');
    final resumed = await api.goalAction(manual.id, 'resume');
    expect(resumed.phase, 'active');
    final done = await api.goalAction(manual.id, 'complete');
    expect(done.phase, 'completed');
    expect(done.stage, 'done');
  });

  test('goal 字段解析：证据数、最近证据、阶段、重要标记', () async {
    host = await start(
      goals: [
        sampleGoal(
          id: 'goal-0009',
          title: '重要目标',
          phase: 'paused',
          stage: 'review',
          important: true,
          evidenceCount: 3,
          latestEvidence: 'Work 复核通过',
          nextStep: '整理结论',
        ),
      ],
    );
    final goal = (await ZyLifeApi(host.client).listGoals()).items.single;
    expect(goal.phase, 'paused');
    expect(goal.stage, 'review');
    expect(goal.important, isTrue);
    expect(goal.evidenceCount, 3);
    expect(goal.latestEvidence, 'Work 复核通过');
    expect(goal.nextStep, '整理结论');
    expect(goal.category, 'health');
  });

  test('请求带 JSON content-type 并由连接 cookie 免泄露鉴权', () async {
    host = await start();
    final api = ZyLifeApi(host.client);
    await api.createGoal(title: '带 cookie 的请求', category: 'study', requestId: 'zyreq-cookie');
    final raw = await host.connection.postJson('/dsh-go/v1/zy/ideas', {'title': '直接请求', 'requestId': 'zyreq-direct'});
    expect(raw.statusCode, 201);
    expect(jsonDecode(raw.text)['idea']['title'], '直接请求');
  });
}
