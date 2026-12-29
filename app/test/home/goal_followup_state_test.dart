import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../zy_life/fake_zy_host.dart';

Map<String, Object?> followup({
  String state = 'blocked',
  String? reason = 'growth-model-purpose-not-authorized',
  bool global = true,
  int units = 2,
}) => {
  'state': state,
  'reason': reason,
  'enabled': true,
  'globalEnabled': global,
  'nextEvaluateAt': '2026-12-30T01:00:00Z',
  'nextSchedulerAt': '2026-12-30T00:58:00Z',
  'budgetRemaining': units,
  'modelCostClass': 'free',
};

void main() {
  test('goal followup parses only verified fields and does not manufacture timing', () {
    final g = ZyGoal.tryParse({...sampleGoal(), 'followup': followup()})!;
    expect(g.followup!.state, 'blocked');
    expect(g.followup!.budgetRemaining, 2);
    expect(g.followup!.nextEvaluateAt, DateTime.parse('2026-12-30T01:00:00Z'));
    expect(
      ZyGoal.tryParse({
        ...sampleGoal(),
        'followup': {...followup(), 'state': 'guess'},
      })!.followup,
      isNull,
    );
    expect(
      ZyGoal.tryParse({
        ...sampleGoal(),
        'followup': {...followup(), 'budgetRemaining': -1},
      })!.followup,
      isNull,
    );
    expect(ZyGoal.tryParse(sampleGoal())!.followup, isNull);
  });
  for (final brightness in Brightness.values) {
    testWidgets(
      'actual goal host followup display is truthful, keeps manual controls and refreshes ${brightness.name}',
      (t) async {
        SharedPreferences.setMockInitialValues({});
        t.view.devicePixelRatio = 2;
        t.view.physicalSize = const Size(780, 2400);
        addTearDown(t.view.reset);
        final host = await FakeZyHost.inMemory();
        addTearDown(host.close);
        host.goals.add({
          ...sampleGoal(
            id: 'goal-follow',
            title: '合成目标',
            autonomy: {'enabled': true, 'state': 'idle', 'policyVersion': 1},
          ),
          'followup': followup(),
        });
        await t.pumpWidget(
          testApp(
            const GoalsPage(),
            brightness: brightness,
            overrides: [activeConnectionProvider.overrideWithValue(AsyncData(host.hostConnection))],
          ),
        );
        await pumpFrames(t);
        expect(find.byKey(const ValueKey('goal-global-followup')), findsOneWidget);
        expect(find.text('后台模型尚未获得此用途授权。'), findsOneWidget);
        expect(find.textContaining('计划检查：'), findsOneWidget);
        expect(find.text('今日剩余额度： 2 · 免费模型'), findsOneWidget);
        expect(find.text('正在推进'), findsNothing);
        expect(host.calls.where((x) => x.method == 'POST' || x.method == 'PUT'), isEmpty);
        final notifier = ProviderScope.containerOf(t.element(find.byType(GoalsPage))).read(zyGoalsProvider.notifier);
        host.goals.single['followup'] = followup(state: 'scheduled', reason: 'not-due');
        notifier.refresh();
        await pumpFrames(t);
        expect(find.text('等待检查'), findsOneWidget);
        expect(find.text('尚未到计划检查时间。'), findsOneWidget);
        host.goals.single['followup'] = followup(state: 'disabled', reason: 'goals-disabled', global: false, units: 0);
        notifier.refresh();
        await pumpFrames(t);
        expect(find.text('目标自动推进开关未开启'), findsOneWidget);
        expect(find.text('目标自动推进总开关未开启。'), findsOneWidget);
        expect(find.byKey(const ValueKey('home-goal-autonomy-pause-goal-follow')), findsOneWidget);
        expect(t.takeException(), isNull);
        await t.pumpWidget(const SizedBox());
        await t.pump();
      },
    );
  }
}
