import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/balance_state.dart';
import 'package:dsh_app/state/models_state.dart';
import 'package:dsh_app/state/read_list_cache.dart';
import 'package:dsh_app/state/read_list_identity.dart';
import 'package:dsh_app/ui/home/feed_page.dart';
import 'package:dsh_app/ui/features/owner_model_budget_page.dart';
import 'package:dsh_app/ui/home/feed_settings.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/home/ideas_page.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../zy_life/fake_zy_host.dart';

const _selected = ModelSelection(provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high');
final _catalog = ModelCatalog(
  defaultSelection: _selected,
  routableProviders: const ['deepseek-official', 'workbuddy'],
  groups: [
    ...testCatalog.groups,
    const ProviderGroup('workbuddy', 'WorkBuddy', [
      ModelInfo(
        provider: 'workbuddy',
        id: 'hy4flash-free',
        name: 'Hy4 Flash',
        efforts: [ReasoningEffort('high', 'High', null)],
        defaultEffort: 'high',
      ),
    ]),
  ],
  failures: const [],
);
const _boundaryKey = ValueKey('growth-ui-capture');
const _pickKey = ValueKey('growth-model-picker');
const _saveKey = ValueKey('growth-settings-save');

List<Override> _overrides(FakeZyHost host, {HostConnection? live, bool offline = false, Object? scope}) => [
  activeConnectionProvider.overrideWithValue(AsyncData(host.hostConnection)),
  readListLiveConnectionProvider.overrideWithValue(offline ? null : live ?? host.hostConnection),
  modelCatalogProvider.overrideWith((ref) async => _catalog),
  modelListViewProvider.overrideWithValue(ReadListView(value: _catalog)),
  modelSelectionScopeProvider.overrideWithValue(scope ?? Object()),
];

Future<void> _settle(WidgetTester tester) async {
  await pumpFrames(tester, 8);
  await tester.pump(const Duration(milliseconds: 300));
  await pumpFrames(tester, 5);
}

Future<void> _open(WidgetTester tester, FakeZyHost host, {Object? scope, bool offline = false}) async {
  usePhoneView(tester);
  await tester.pumpWidget(
    testApp(
      RepaintBoundary(
        key: _boundaryKey,
        child: FeedSettings(api: ZyLifeApi(host.client)),
      ),
      overrides: _overrides(host, scope: scope, offline: offline),
    ),
  );
  await _settle(tester);
}

Future<void> _tapVisible(WidgetTester tester, Finder finder) async {
  if (finder.hitTestable().evaluate().isEmpty) {
    await tester.scrollUntilVisible(finder, 180, scrollable: find.byType(Scrollable).first);
  }
  await tester.ensureVisible(finder);
  await _settle(tester);
  await tester.tap(finder);
  await _settle(tester);
}

Future<void> _capture(WidgetTester tester, String label) async {
  final dir = Platform.environment['ZY_GROWTH_TEST_SHOTS'];
  if (dir == null) return;
  final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(_boundaryKey));
  await tester.runAsync(() async {
    final img = await boundary.toImage(pixelRatio: 2);
    final bytes = await img.toByteData(format: ui.ImageByteFormat.png);
    await Directory(dir).create(recursive: true);
    await File('$dir/$label.png').writeAsBytes(bytes!.buffer.asUint8List());
    img.dispose();
  });
}

Iterable<ZyCall> _puts(FakeZyHost host) => host.calls.where((c) => c.method == 'PUT' && c.path.endsWith('/schedule'));
class _UnauthorizedGrowthApi extends ZyLifeApi {
  const _UnauthorizedGrowthApi(super.client);
  @override
  Future<Map<String,Object?>> schedule({String? action, Map<String,Object?>? patch}) async {
    final result=await super.schedule(action:action,patch:patch);
    return {...result,'growthModelStatus':{...result['growthModelStatus'] as Map,'automationAuthorized':false}};
  }
}

class _GrowthStatusApi extends ZyLifeApi {
  _GrowthStatusApi(super.client);
  Map<String,Object?> metadata = {'automationAuthorized': false, 'authorizationReason': 'effort-mismatch',
    'authorizedOtherEfforts': ['off']};
  int reads = 0;
  bool failRead = false;
  @override
  Future<Map<String,Object?>> schedule({String? action, Map<String,Object?>? patch}) async {
    final result=await super.schedule(action:action,patch:patch);
    if (patch == null && action == null) {
      reads++;
      if (failRead) throw const ZyLifeException('zy/unavailable','fixture response unavailable');
    }
    return {...result,'growthModelStatus':{...result['growthModelStatus'] as Map,...metadata}};
  }
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  setUpAll(loadTestFonts);
  testWidgets('同组目标先展示四项，展开和收起不写入宿主', (tester) async {
    final host = await FakeZyHost.inMemory(goals: [
      for (var i = 1; i <= 5; i++) sampleGoal(id: 'goal-$i', title: '阅读计划 $i'),
    ]);
    addTearDown(host.close);
    usePhoneView(tester);
    await tester.pumpWidget(testApp(const GoalsPage(), overrides: _overrides(host)));
    await _settle(tester);
    final more = find.byKey(const ValueKey('goals-more-personal'));
    expect(find.text('阅读计划 5'), findsNothing);
    await _tapVisible(tester, more);
    expect(find.text('阅读计划 5'), findsOneWidget);
    await _tapVisible(tester, more);
    expect(find.text('阅读计划 5'), findsNothing);
    expect(host.calls.where((call) => call.method == 'POST' || call.method == 'PUT'), isEmpty);
  });

  for (final brightness in Brightness.values) {
    testWidgets('目标分组、展开详情和新建分类 ${brightness.name}', (tester) async {
      final host = await FakeZyHost.inMemory();
      addTearDown(host.close);
      final rows = [
        ('work', '完成知遥手机版体验优化', '界面已调整，下一步在手机上验证滚动和消息渐显。'),
        ('study', '每周整理一份 AI 开源周报', '已收集 6 个项目，周五挑选 3 个做上手体验。'),
        ('health', '每周跑步三次', '周三傍晚沿海滨绿道跑 5 公里。'),
        ('finance', '为春季旅行存一笔钱', '整理本月支出，确定下个月的储蓄计划。'),
        ('other', '记录海边的四季', '挑选本月拍摄的照片。'),
        ('study', '学习摄影构图', '完成第一章。'),
      ];
      for (final (i, row) in rows.indexed) {
        host.goals.add({
          ...sampleGoal(
            id: 'goal-demo-$i', category: row.$1, title: row.$2, nextStep: row.$3,
            description: '让常用页面的交互更轻松、更一致。',
            phase: i == 4 ? 'paused' : i == 5 ? 'completed' : 'active',
            stage: i == 5 ? 'done' : i == 3 ? 'planned' : 'in_progress',
            latestEvidence: i == 0 ? '已完成浅色与深色界面对比。' : null,
            important: i == 0,
            autonomy: i < 2 ? {'enabled': true, 'state': 'idle', 'policyVersion': 1} : null,
          ),
          if (i < 2) 'followup': {
            'state': i == 0 ? 'scheduled' : 'blocked',
            'reason': i == 0 ? 'not-due' : 'growth-model-purpose-not-authorized',
            'enabled': true, 'globalEnabled': true, 'budgetRemaining': 12, 'modelCostClass': 'free',
            if (i == 0) 'nextEvaluateAt': '2026-12-30T11:30:00Z',
          },
        });
      }
      usePhoneView(tester);
      await tester.pumpWidget(testApp(
        RepaintBoundary(key: _boundaryKey, child: Material(child: GoalsPage(onOpenLeft: () {}))),
        brightness: brightness, overrides: _overrides(host),
      ));
      await _settle(tester);
      expect(find.text('追踪'), findsOneWidget);
      expect(find.text('普通目标'), findsOneWidget);
      expect(find.text('后台模型尚未获得此用途授权。'), findsOneWidget);
      await _capture(tester, 'goals-${brightness.name}');
      final scroll = tester.state<ScrollableState>(find.byType(Scrollable).first).position;
      scroll.jumpTo(scroll.maxScrollExtent);
      await _settle(tester);
      await _capture(tester, 'goal-archive-${brightness.name}');
      scroll.jumpTo(0);
      await _settle(tester);
      final details = find.byKey(const ValueKey('goal-details-goal-demo-0'));
      await tester.tap(details);
      await _settle(tester);
      expect(find.textContaining('计划检查：'), findsOneWidget);
      await _capture(tester, 'goal-detail-${brightness.name}');
      await tester.tap(details);
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('goals-new')));
      await _settle(tester);
      await tester.enterText(find.byKey(const ValueKey('home-goals-title')), '每周读完一本书');
      await tester.tap(find.byKey(const ValueKey('home-goal-cat-study')));
      FocusManager.instance.primaryFocus?.unfocus();
      await _settle(tester);
      await _capture(tester, 'goal-create-${brightness.name}');
      tester.view.physicalSize = const Size(640, 1440);
      tester.platformDispatcher.textScaleFactorTestValue = 1.35;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('goals-new')));
      await _settle(tester);
      await tester.tap(details);
      await _settle(tester);
      expect(tester.takeException(), isNull);
      expect(host.calls.where((call) => call.method == 'POST' || call.method == 'PUT'), isEmpty);
    });
  }
  for (final brightness in Brightness.values) {
    testWidgets('动态信息流与推荐详情 ${brightness.name}', (tester) async {
      final host = await FakeZyHost.inMemory(
        instructionText: '关注周末出行、城市活动和开源工具',
        feedItems: [
          {
            ...sampleFeedItem(
              title: '沿着海岸线，找一条周末骑行路线',
              summary: '从海滨公园出发，沿绿道向西骑到灯塔。前半程有树荫，后半程紧贴海岸，适合傍晚慢慢骑，在栈桥看日落。',
              whyCreated: '你想找一条不赶时间、沿途能看海的周末短途路线。',
            ),
            'source': {'url': 'https://example.org/coast', 'title': '城市骑行指南 · 海滨绿道地图'},
            'photos': ["0-${'a' * 64}"],
          },
          {
            ...sampleFeedItem(
              id: 'feed-0002',
              title: '把闲置的小主机变成家庭相册',
              summary: '用开源工具整理手机照片，按拍摄时间归档，在家里的电脑和平板上都能浏览。',
              whyCreated: '你关注家庭存储和开源工具。',
            ),
            'createdAt': '2026-12-26T00:20:00Z',
            'source': {'url': 'https://example.org/photos', 'title': '开源手册 · 本地相册'},
          },
        ],
      );
      addTearDown(host.close);
      host.feedImage = File('test/wallpaper/fixtures/bright.jpg').readAsBytesSync();
      usePhoneView(tester);
      await tester.pumpWidget(testApp(
        RepaintBoundary(key: _boundaryKey, child: Material(child: FeedPage(onOpenLeft: () {}))),
        brightness: brightness,
        overrides: _overrides(host),
      ));
      await _settle(tester);
      await tester.runAsync(() async {
        await precacheImage(tester.widget<Image>(find.byType(Image).first).image, tester.element(find.byType(FeedPage)));
      });
      await _settle(tester);
      await _capture(tester, 'stream-${brightness.name}');
      await _tapVisible(tester, find.byKey(const ValueKey('feed-why-feed-0001')));
      expect(find.textContaining('你想找一条'), findsOneWidget);
      expect(find.textContaining('你关注家庭'), findsNothing);
      await _capture(tester, 'reason-${brightness.name}');
      tester.view.physicalSize = const Size(640, 1440);
      tester.platformDispatcher.textScaleFactorTestValue = 1.35;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await _settle(tester);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('窄屏大字可选择结束时间，保存前不提交', (tester) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    usePhoneView(tester);
    tester.view.physicalSize = const Size(640, 1440);
    await tester.pumpWidget(testApp(
      Builder(builder: (context) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.35)),
        child: FeedSettings(api: ZyLifeApi(host.client)),
      )),
      overrides: _overrides(host),
    ));
    await _settle(tester);
    await _tapVisible(tester, find.byKey(const ValueKey('1.timeWindow.endHour')));
    await _tapVisible(tester, find.text('24:00').last);
    expect(_puts(host), isEmpty);
    await _tapVisible(tester, find.byKey(_saveKey));
    expect((host.growthSchedule['timeWindow'] as Map)['endHour'], 24);
    expect(tester.takeException(), isNull);
  });

  for (final brightness in Brightness.values) {
    testWidgets('探索设置分区与展开限制 ${brightness.name}', (tester) async {
      final host = await FakeZyHost.inMemory();
      addTearDown(host.close);
      host.growthSchedule.addAll({
        'mode': 'balanced',
        'enabled': true,
        'growthModelSelection': _selected.toJson(),
        'runsToday': {'modelUnits': 6, 'reservedUnits': 2},
        'budget': {'maxModelUnitsPerDay': 30, 'maxRunsPerDay': 8, 'maxItemsPerRun': 3},
        'effective': {'intervalMinutes': 120, 'maxRunsPerDay': 8, 'maxItemsPerRun': 3},
        'nextRunAt': '2026-12-30T10:00:00Z',
        'proactivePreparation': {'enabled': false, 'version': 0},
        'ideas': {'enabled': true, 'refreshMinutes': 360},
        'approvals': {'unattendedRun': true},
      });
      final api = _GrowthStatusApi(host.client)
        ..metadata = {
          'automationAuthorized': true,
          'costClass': 'free',
          'authorizationGrant': {'status': 'approved', 'callsToday': 6, 'maxCallsPerDay': 30},
        };
      usePhoneView(tester);
      await tester.pumpWidget(testApp(
        const Scaffold(),
        brightness: brightness,
        overrides: _overrides(host),
      ));
      await _settle(tester);
      tester.state<NavigatorState>(find.byType(Navigator).first).push(
        MaterialPageRoute<void>(builder: (_) => RepaintBoundary(key: _boundaryKey, child: FeedSettings(api: api))),
      );
      await tester.pumpAndSettle();
      expect(find.text('自动探索已开启'), findsOneWidget);
      await _capture(tester, 'feed-${brightness.name}');
      final scroll = tester.state<ScrollableState>(find.byType(Scrollable).first).position;
      final top = tester.getTopLeft(find.byType(ListView).first).dy;
      scroll.jumpTo(tester.getTopLeft(find.text('探索计划')).dy - top - 22);
      await _settle(tester);
      await _capture(tester, 'options-${brightness.name}');
      await _tapVisible(tester, find.byType(ExpansionTile).first);
      expect(find.text('每轮搜索'), findsOneWidget);
      await _capture(tester, 'limits-${brightness.name}');
      expect(_puts(host), isEmpty);
      await _tapVisible(tester, find.byType(ExpansionTile).first);
      scroll.jumpTo(scroll.maxScrollExtent);
      await _settle(tester);
      await _capture(tester, 'more-${brightness.name}');
    });
  }


  testWidgets('picker uses Work catalog and supported efforts, save only changes independent background selection', (
    tester,
  ) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    host.growthSchedule['growthModelSelection'] = _selected.toJson();
    host.growthSchedule['approvals'] = {'paidModel': true, 'unknownCost': true, 'unattendedRun': true};
    host.growthSchedule['budget'] = {'maxModelUnitsPerDay': 8, 'maxRunsPerDay': 6, 'maxItemsPerRun': 3};
    host.growthSchedule['goals'] = {'enabled': false};
    host.growthCostClass = 'unknown';
    await _open(tester, host);
    expect(find.text('当前宿主在线'), findsOneWidget);
    expect(find.text('可用 · 费率未知'), findsOneWidget);
    expect(find.text('宿主服务商标识'), findsNothing);
    expect(find.text('模型标识'), findsNothing);
    await _capture(tester, 'a1-growth-model-picker-initial');
    await _tapVisible(tester, find.byKey(_pickKey));
    expect(find.text('选择独立后台模型'), findsOneWidget);
    expect(find.text('V41 Flash'), findsOneWidget);
    await tester.tap(find.text('V41 Flash'));
    await _settle(tester);
    await tester.tap(find.text('低'));
    await _settle(tester);
    expect(_puts(host), isEmpty);
    await _tapVisible(tester, find.text('保存'));
    expect(find.text('待保存 · 费率尚未核实，不会自动调用'), findsOneWidget);
    expect(_puts(host), isEmpty);
    await tester.fling(find.byType(Scrollable).first, const Offset(0, 1000), 2400);
    await _settle(tester);
    await _capture(tester, 'a1-growth-model-picker-draft');
    await _tapVisible(tester, find.byKey(_saveKey));
    final patch = _puts(host).single.body!;
    expect(patch['growthModelSelection'], {
      'provider': 'deepseek-official',
      'model': 'deepseek-flash',
      'reasoningEffort': 'low',
    });
    expect(patch['mode'], 'off');
    expect(patch['budget']['maxModelUnitsPerDay'], 8);
    expect(patch['approvals']['paidModel'], false);
    expect(patch['approvals']['unknownCost'], false);
    expect(patch['approvals']['unattendedRun'], true);
    expect(patch.containsKey('goals'), isFalse);
    expect(host.calls.where((c) => c.method == 'POST'), isEmpty);
    expect((host.growthSchedule['growthModelSelection'] as Map)['model'], 'deepseek-flash');
    // Clearing is explicit, not an implicit adoption of Work's default.
    await tester.fling(find.byType(Scrollable).first, const Offset(0, 1000), 2400);
    await _settle(tester);
    await _tapVisible(tester, find.byKey(const ValueKey('growth-model-clear')));
    await _tapVisible(tester, find.byKey(_saveKey));
    expect(_puts(host).last.body!.containsKey('growthModelSelection'), isTrue);
    expect(host.growthSchedule['growthModelSelection'], isNull);
  });

  testWidgets('native automatic invalid-request block is visible but never changes or calls the model', (tester) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    host.growthSchedule['growthModelSelection'] = _selected.toJson();
    host.growthSchedule['enabled'] = true;
    host.growthSchedule['mode'] = 'balanced';
    host.growthSchedule['growthAutomaticBlock'] = {
      'reason': 'growth-request-invalid-await-owner',
      'diagnostic': {'httpStatus':400, 'providerRequestHash':'synthetic-diagnostic-secret'},
    };
    await _open(tester, host);
    expect(find.text('自动探索待处理'), findsOneWidget);
    expect(find.byKey(const ValueKey('growth-automatic-block')), findsOneWidget);
    expect(find.textContaining('synthetic-diagnostic-secret'), findsNothing);
    expect(host.calls.where((c)=>c.method=='POST'||c.method=='PUT'), isEmpty);
    host.growthSchedule['growthAutomaticBlock'] = null;
    await tester.tap(find.byTooltip('刷新状态'));
    await _settle(tester);
    expect(find.byKey(const ValueKey('growth-automatic-block')), findsNothing);
  });

  testWidgets('configured but unauthorized growth model offers owner budget link without saving the growth draft', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.growthSchedule['growthModelSelection']=_selected.toJson();
    usePhoneView(tester);
    await tester.pumpWidget(testApp(FeedSettings(api:_UnauthorizedGrowthApi(host.client)),overrides:_overrides(host)));
    await _settle(tester);
    final link=find.byKey(const ValueKey('growth-model-purpose-authorization'));
    expect(find.textContaining('请授权当前模型和思考档位'),findsOneWidget);
    await _tapVisible(tester,find.text('关闭'));
    await _tapVisible(tester,find.text('节省').last);
    await tester.fling(find.byType(Scrollable).first,const Offset(0,1500),2200);
    await _settle(tester);
    await _tapVisible(tester,link);
    expect(find.byType(OwnerModelBudgetPage),findsOneWidget);
    final page = tester.widget<OwnerModelBudgetPage>(find.byType(OwnerModelBudgetPage));
    expect(page.initialSelection?.toJson(), _selected.toJson());
    expect(page.initialPurpose, 'growth');
    expect(_puts(host),isEmpty);
    Navigator.of(tester.element(find.byType(OwnerModelBudgetPage))).pop();
    await _settle(tester);
    // The form remained mounted behind the owner budget route. Reveal the
    // stored draft rather than relying on a lazy ListView row being on screen.
    await tester.scrollUntilVisible(find.text('节省'),160,scrollable:find.byType(Scrollable).first);
    expect(find.text('节省'),findsOneWidget);
    expect(host.growthSchedule['mode'],'off');
    expect(_puts(host),isEmpty);
    expect(host.growthSchedule['growthModelSelection'],_selected.toJson());
  });

  testWidgets('missing persisted route stays visibly selected but is never replaced by default', (tester) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    host.growthSchedule['growthModelSelection'] = {
      'provider': 'missing-host',
      'model': 'missing-model',
      'reasoningEffort': 'high',
    };
    host.growthModelAvailable = false;
    await _open(tester, host);
    expect(find.text('已保存模型不在当前宿主目录，请重新选择'), findsOneWidget);
    expect(find.text('missing-model'), findsOneWidget);
    await _tapVisible(tester, find.byKey(_saveKey));
    expect(_puts(host).single.body!.containsKey('growthModelSelection'), isFalse);
    expect(host.growthSchedule['growthModelSelection']['provider'], 'missing-host');
  });

  testWidgets('a stale host page cannot save model or budget after current host is switched', (tester) async {
    final host = await FakeZyHost.inMemory();
    final other = await FakeZyHost.inMemory();
    addTearDown(host.close);
    addTearDown(other.close);
    final scope = Object();
    await _open(tester, host, scope: scope);
    final container = ProviderScope.containerOf(tester.element(find.byType(FeedSettings)));
    container.updateOverrides([
      accountWalletBalanceProvider.overrideWithValue(null),
      ..._overrides(host, live: other.hostConnection, scope: Object()),
    ]);
    await _settle(tester);
    expect(find.text('当前宿主未连接或已经切换'), findsOneWidget);
    expect(tester.widget<ListTile>(find.byKey(_pickKey)).onTap, isNull);
    expect(tester.widget<FilledButton>(find.byKey(_saveKey)).onPressed, isNull);
    expect(_puts(host), isEmpty);
    expect(_puts(other), isEmpty);
  });

  testWidgets('verified fee class and model-supported reasoning are shown without activating automation', (
    tester,
  ) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    host.growthSchedule['growthModelSelection'] = {
      'provider': 'workbuddy',
      'model': 'hy4flash-free',
      'reasoningEffort': 'high',
    };
    host.growthCostClass = 'free';
    await _open(tester, host);
    expect(find.text('Hy4 Flash'), findsOneWidget);
    expect(find.text('可选深度：高'), findsOneWidget);
    expect(find.text('可用 · 免费'), findsOneWidget);
    await _tapVisible(tester, find.byKey(const ValueKey('growth-model-picker')));
    expect(find.text('选择独立后台模型'), findsOneWidget);
    // Opening a model selector never authorizes usage or modifies the saved configuration.
    expect(_puts(host), isEmpty);
    expect(host.calls.where((c) => c.method == 'POST'), isEmpty);
  });

  testWidgets('Goals global scheduling remains an explicit owner switch, not a mode side effect', (tester) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    host.growthSchedule['goals'] = {'enabled': false};
    await _open(tester, host);
    final toggle = find.byKey(const ValueKey('settings-goals-enabled'));
    await _tapVisible(tester, toggle);
    expect(_puts(host), isEmpty);
    await _tapVisible(tester, find.byKey(_saveKey));
    final patch = _puts(host).single.body!;
    expect(patch['goals'], {'enabled': true});
    expect(patch['mode'], 'off');
    expect(patch.containsKey('growthModelSelection'), isFalse);
    expect(host.calls.where((c) => c.method == 'POST'), isEmpty);
  });

  testWidgets('Feed Ideas and Goals open one shared independent model settings page', (tester) async {
    final host = await FakeZyHost.inMemory();
    addTearDown(host.close);
    for (final (page, tab) in const [(FeedPage(), 'feed'), (IdeasPage(), 'ideas'), (GoalsPage(), 'goals')]) {
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      await tester.pumpWidget(testApp(page, overrides: _overrides(host)));
      await _settle(tester);
      await tester.tap(find.byKey(ValueKey('home-$tab-growth-settings')));
      await _settle(tester);
      expect(find.byType(FeedSettings), findsOneWidget);
      expect(find.byKey(_pickKey), findsOneWidget);
      expect(find.text('不影响聊天和工作的模型'), findsOneWidget);
      await tester.tap(find.byType(BackButton));
      await _settle(tester);
    }
    expect(_puts(host), isEmpty);
  });
  testWidgets('blocked state and precise grant reason, auto refresh after authorization route without writing draft', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.growthSchedule['growthModelSelection']=_selected.toJson();
    host.growthSchedule['mode']='balanced';host.growthSchedule['enabled']=true;
    host.growthSchedule['budget']={'maxModelUnitsPerDay':0,'maxRunsPerDay':6,'maxItemsPerRun':5};
    final api=_GrowthStatusApi(host.client);
    usePhoneView(tester);
    await tester.pumpWidget(testApp(RepaintBoundary(key:_boundaryKey,child:FeedSettings(api:api)),overrides:_overrides(host)));
    await _settle(tester);
    expect(find.text('自动探索待处理'),findsOneWidget);
    expect(find.textContaining('手动探索也没有可用额度'),findsOneWidget);
    expect(find.textContaining('同一模型已授权：不思考'),findsOneWidget);
    await _capture(tester,'a1-growth-settings-blocked');
    final link=find.byKey(const ValueKey('growth-model-purpose-authorization'));
    await _tapVisible(tester,link);
    expect(api.reads,1);
    api.metadata={'automationAuthorized':true,'authorizationReason':'authorized',
      'authorizationGrant':{'status':'approved','callsToday':0,'maxCallsPerDay':5},'costClass':'paid'};
    Navigator.of(tester.element(find.byType(OwnerModelBudgetPage))).pop();
    await _settle(tester);
    expect(api.reads,2);
    expect(find.textContaining('已授权 · 今日已用 0/5 次'),findsOneWidget);
    await tester.fling(find.byType(Scrollable).first,const Offset(0,1400),2200);
    await _settle(tester);
    expect(find.textContaining('探索额度不足'),findsOneWidget);
    expect(_puts(host),isEmpty);
    final grantStatuses = {
      'revoked':'已撤销','expired':'已过期','daily-grant-exhausted':'今日次数已用完','budget-stopped':'预算已停止',
    };
    for(final entry in grantStatuses.entries){
      api.metadata={'automationAuthorized':false,'authorizationReason':entry.key,
        'authorizationGrant':{'status':'approved','callsToday':5,'maxCallsPerDay':5}};
      await tester.tap(find.byTooltip('刷新状态'));await _settle(tester);
      expect(find.textContaining(entry.value),findsOneWidget);
    }
    expect(_puts(host),isEmpty);
  });

  testWidgets('compact small dark display, keyboard and safe footer: accepted settings are saved, no hidden permission', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.growthSchedule['growthModelSelection']=_selected.toJson();
    host.growthSchedule['mode']='balanced';host.growthSchedule['enabled']=true;
    host.growthSchedule['budget']={'maxModelUnitsPerDay':5,'maxRunsPerDay':6,'maxItemsPerRun':5};
    host.growthSchedule['approvals']={'paidModel':true,'unknownCost':false,'unattendedRun':true};
    final api=_GrowthStatusApi(host.client)..metadata={'automationAuthorized':true,'costClass':'paid',
      'authorizationReason':'authorized','authorizationGrant':{'status':'approved','callsToday':0,'maxCallsPerDay':5}};
    usePhoneView(tester);
    tester.view.physicalSize=const Size(640,1136);
    await tester.pumpWidget(testApp(RepaintBoundary(key:_boundaryKey,child:FeedSettings(api:api)),
      brightness:Brightness.dark,overrides:_overrides(host)));
    await _settle(tester);
    expect(find.text('自动探索已开启'),findsOneWidget);
    await _capture(tester,'a1-growth-settings-small-dark');
    final amount=find.byWidgetPredicate((w)=>w is TextFormField && (w.key?.toString().contains('budget.maxModelUnitsPerDay')??false));
    await _tapVisible(tester,amount);
    await tester.enterText(amount,'8');
    tester.view.viewInsets=const FakeViewPadding(bottom:440);
    await _settle(tester);
    expect(tester.getBottomRight(find.byKey(_saveKey)).dy,lessThanOrEqualTo(568-220));
    expect(tester.takeException(),isNull);
    await _capture(tester,'a1-growth-settings-small-keyboard');
    tester.view.viewInsets=const FakeViewPadding();
    await _settle(tester);
    await _tapVisible(tester,find.byKey(_saveKey));
    expect(_puts(host).single.body!['budget']['maxModelUnitsPerDay'],8);
    expect(_puts(host).single.body!['approvals']['paidModel'],true);
    expect(_puts(host).single.body!['approvals']['unattendedRun'],true);
    expect(_puts(host).single.body!.containsKey('growthModelSelection'),isFalse);
    expect(tester.takeException(),isNull);
  });

  testWidgets('host local next check and overnight window survive settings save without changing timezone or authorization', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.growthSchedule.addAll({
      'mode':'balanced','enabled':true,'growthModelSelection':_selected.toJson(),
      'timeWindow':{'startHour':22,'endHour':6},'timezone':'America/New_York',
      'nextRunAt':'2026-12-31T03:00:00Z','nextRunLocal':'2026-12-30 22:00',
      'budget':{'maxModelUnitsPerDay':5,'maxRunsPerDay':6,'maxItemsPerRun':5},
      'approvals':{'paidModel':true,'unknownCost':false,'unattendedRun':true},
    });
    final api=_GrowthStatusApi(host.client)..metadata={'automationAuthorized':true,'costClass':'paid',
      'authorizationReason':'authorized','authorizationGrant':{'status':'approved','callsToday':0,'maxCallsPerDay':5}};
    usePhoneView(tester);
    await tester.pumpWidget(testApp(FeedSettings(api:api),overrides:_overrides(host)));
    await _settle(tester);
    expect(find.textContaining('12-30 22:00  America/New_York'),findsOneWidget);
    await _tapVisible(tester,find.byKey(_saveKey));
    final sent=_puts(host).single.body!;
    expect(sent['timeWindow'],{'startHour':22,'endHour':6});
    expect(sent.containsKey('timezone'),isFalse);
    expect(sent['approvals']['paidModel'],true);
    expect(tester.takeException(),isNull);
  });

  testWidgets('exploration failure opens relevant settings without retry or implicit authorization', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.exploreBlockedCode='zy/model-purpose-not-authorized';
    usePhoneView(tester);
    await tester.pumpWidget(testApp(const FeedPage(),overrides:_overrides(host)));
    await _settle(tester);
    await _tapVisible(tester,find.byKey(const ValueKey('home-feed-explore')));
    expect(find.textContaining('后台用途授权未生效'),findsOneWidget);
    await _tapVisible(tester,find.text('去设置'));
    expect(find.byType(FeedSettings),findsOneWidget);
    expect(host.calls.where((c)=>c.method=='POST'&&c.path.endsWith('/feed/explore')),hasLength(1));
    expect(_puts(host),isEmpty);
  });

  testWidgets('failed authorization readback never displays an earlier approval as current', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.growthSchedule['growthModelSelection']=_selected.toJson();
    host.growthSchedule['enabled']=true;host.growthSchedule['mode']='balanced';
    final api=_GrowthStatusApi(host.client)..metadata={'automationAuthorized':true,'costClass':'paid'};
    usePhoneView(tester);
    await tester.pumpWidget(testApp(FeedSettings(api:api),overrides:_overrides(host)));
    await _settle(tester);
    await _tapVisible(tester, find.byKey(const ValueKey('growth-model-purpose-authorization')));
    api.failRead=true;
    Navigator.of(tester.element(find.byType(OwnerModelBudgetPage))).pop();
    await _settle(tester);
    expect(find.text('授权状态待核实，请刷新'),findsOneWidget);
    expect(find.text('已授权'),findsNothing);
    expect(tester.widget<FilledButton>(find.byKey(_saveKey)).onPressed,isNull);
    expect(_puts(host),isEmpty);
    api.failRead=false;
    api.metadata={'automationAuthorized':false,'authorizationReason':'revoked'};
    await tester.tap(find.byTooltip('刷新状态'));
    await _settle(tester);
    expect(find.textContaining('已撤销'),findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(_saveKey)).onPressed,isNotNull);
  });

}
