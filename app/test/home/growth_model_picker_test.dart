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

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  setUpAll(loadTestFonts);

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
    expect(find.text('已保存模型可用 · 费率未知'), findsOneWidget);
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

  testWidgets('configured but unauthorized growth model offers owner budget link without saving the growth draft', (tester) async {
    final host=await FakeZyHost.inMemory();addTearDown(host.close);
    host.growthSchedule['growthModelSelection']=_selected.toJson();
    usePhoneView(tester);
    await tester.pumpWidget(testApp(FeedSettings(api:_UnauthorizedGrowthApi(host.client)),overrides:_overrides(host)));
    await _settle(tester);
    final link=find.byKey(const ValueKey('growth-model-purpose-authorization'));
    expect(find.text('后台模型已配置，但未批准后台用途'),findsOneWidget);
    await _tapVisible(tester,find.text('关闭'));
    await _tapVisible(tester,find.text('节省').last);
    await tester.fling(find.byType(Scrollable).first,const Offset(0,1500),2200);
    await _settle(tester);
    await _tapVisible(tester,link);
    expect(find.byType(OwnerModelBudgetPage),findsOneWidget);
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
    expect(find.text('支持档位：高'), findsOneWidget);
    expect(find.text('已保存模型可用 · 免费'), findsOneWidget);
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
      expect(find.text('未配置，不会使用聊天或工作模型'), findsOneWidget);
      await tester.tap(find.byType(BackButton));
      await _settle(tester);
    }
    expect(_puts(host), isEmpty);
  });
}
