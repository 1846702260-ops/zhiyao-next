import 'package:dsh_app/ui/home/growth_budget_preflight.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> preflight(int calls, bool ok, {int? remaining = 2}) => {
  'ok': ok,
  'purpose': 'growth',
  'requiredCalls': calls,
  'remainingCalls': remaining,
  'reservedCalls': 1,
  'code': ok ? null : 'daily-limit',
  'resetAt': '2026-12-31T00:00:00Z',
  'resetTimezone': 'UTC',
};

void main() {
  test('unknown allowance is not converted to free/unlimited', () {
    final unknown = GrowthBudgetPreflight.fromJson(preflight(3, false, remaining: null));
    expect(unknown?.remainingCalls, isNull);
    expect(unknown?.ok, isFalse);
    expect(unknown?.resetTimezone, 'UTC');
    expect(unknown?.denialLabel(true), contains('需要 3 次 · 剩余待核实'));
    expect(unknown?.denialLabel(true), contains('UTC 00:00'));
    expect(GrowthBudgetPreflight.fromJson(preflight(2, true))?.denialLabel(true), isNull);
    expect(GrowthBudgetPreflight.fromJson({'ok': true, 'purpose': 'work', 'requiredCalls': 3}), isNull);
  });
  for (final width in [319.0, 390.0, 430.0]) {
    for (final brightness in Brightness.values) {
      testWidgets('two stage pass, three stage rejected without losing budget details $width $brightness', (
        tester,
      ) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = Size(width, 568);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await tester.pumpWidget(
          MaterialApp(
            theme: ThemeData(brightness: brightness),
            home: Scaffold(
              body: SingleChildScrollView(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: GrowthBudgetPreflightCard(
                    projection: {
                      'oneCall': preflight(1, true),
                      'feedTwoStage': preflight(2, true),
                      'feedThreeStage': preflight(3, false),
                    },
                  ),
                ),
              ),
            ),
          ),
        );
        expect(find.text('Three-stage discovery · Needs 3 calls · Daily call allowance insufficient'), findsOneWidget);
        expect(find.textContaining('Physical calls remaining: 2 · Reserved: 1'), findsOneWidget);
        expect(find.textContaining('00:00 UTC'), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }
  testWidgets('old host reports preflight unverified, not healthy', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Scaffold(body: GrowthBudgetPreflightCard(projection: null))));
    expect(find.textContaining('remaining calls are unverified'), findsOneWidget);
    expect(find.textContaining('Preflight passed'), findsNothing);
  });
}
