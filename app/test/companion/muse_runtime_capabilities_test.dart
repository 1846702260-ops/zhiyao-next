import 'package:dsh_app/ui/companion/muse_runtime_capabilities.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

ZyRuntimeCapabilities runtime() => ZyRuntimeCapabilities.tryParse({
  'v': 1,
  'verifiedAt': '2026-12-31T00:00:00Z',
  'items': [
    {'id': 'search', 'state': 'available', 'available': true, 'reason': null, 'scope': 'current-host'},
    {
      'id': 'research',
      'state': 'not-authorized',
      'available': false,
      'reason': 'grant-missing',
      'scope': 'current-host',
    },
    {
      'id': 'browser-work',
      'state': 'unavailable',
      'available': false,
      'reason': 'provider-missing',
      'scope': 'current-host',
    },
    // Contradictory evidence must not be promoted to available.
    {'id': 'space', 'state': 'available', 'available': false, 'scope': 'current-host'},
  ],
})!;

void main() {
  test('declared capability is not readiness; contradictory fields unknown', () {
    final r = runtime();
    expect(r.items.last.state, ZyRuntimeState.unknown);
    expect(r.items[1].state, ZyRuntimeState.notAuthorized);
    expect(
      ZyRuntimeCapability.tryParse({'id': 'search', 'state': 'available', 'available': true, 'scope': 'other'}),
      isNull,
    );
    expect(
      ZyModelExecution.tryParse({
        'state': 'selected',
        'source': 'unverified',
        'selection': {'provider': 'p', 'model': 'm'},
      })?.selection,
      isNull,
    );
    expect(
      ZyChatToolBudget.tryParse({
        'scope': 'turn',
        'unit': 'tool-call',
        'limit': 16,
        'remaining': null,
        'reset': 'next-turn',
      })?.remaining,
      isNull,
    );
  });
  for (final width in [319.0, 390.0, 430.0]) {
    for (final brightness in Brightness.values) {
      testWidgets('truthful capability sheet $width $brightness', (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = Size(width, 660);
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final data = ZyLifeCatalog(
          contract: zyLifeContract,
          capabilities: const {'spaces-v1'},
          mediaSupported: false,
          runtimeCapabilities: runtime(),
          chatToolBudget: const ZyChatToolBudget(16, null),
          modelExecution: ZyModelExecution.tryParse({
            'state': 'selected',
            'source': 'native-agent',
            'selection': {'provider': 'custom-q4', 'model': 'Qwen4', 'reasoningEffort': 'high'},
          }),
        );
        await tester.pumpWidget(
          ProviderScope(
            overrides: [museRuntimeCatalogProvider.overrideWith((ref) async => data)],
            child: MaterialApp(
              theme: ThemeData(brightness: brightness),
              home: const Scaffold(body: MuseRuntimeCapabilitiesSheet()),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Route configured as available · Search results unverified'), findsOneWidget);
        expect(find.text('Not authorized · Purpose authorization required'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.scrollUntilVisible(find.byKey(const ValueKey('muse-runtime-tool-guard')), 220);
        await tester.pumpAndSettle();
        expect(find.text('Turn tool guard: Unknown / 16 calls · resets next turn'), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }
  testWidgets('actual declared components do not imply provider response or native admission', (tester) async {
    final truth = ZyRuntimeCapabilities.tryParse({
      'v': 1, 'verifiedAt': '2026-12-31T22:00:00+08:00',
      'items': [
        {'id':'search','scope':'current-host','available':null,'state':'unknown',
          'reason':'provider-not-yet-verified','searchRoutes':{'state':'unknown'}},
        {'id':'browser-work','scope':'current-host','available':true,'state':'available',
          'configured':true,'admission':'per-request'},
        {'id':'standard-work','scope':'current-host','available':true,'state':'available',
          'configured':true,'admission':'selection-required'},
        {'id':'research','scope':'current-host','available':false,'state':'unavailable',
          'reason':'analysis-preset-unavailable'},
      ],
    })!;
    final data=ZyLifeCatalog(contract:zyLifeContract,capabilities:{},mediaSupported:false,runtimeCapabilities:truth);
    await tester.pumpWidget(ProviderScope(overrides:[museRuntimeCatalogProvider.overrideWith((ref)async=>data)],
      child:const MaterialApp(home:Scaffold(body:MuseRuntimeCapabilitiesSheet()))));
    await tester.pumpAndSettle();
    expect(find.text('Unverified · Search provider not yet verified'),findsOneWidget);
    expect(find.text('Unavailable · Dedicated research preset unavailable'),findsOneWidget);
    await tester.scrollUntilVisible(find.byKey(const ValueKey('muse-capability-browser-work')),160);
    expect(find.text('Route configured as available · Each admission needs verification · Launch and visual frame need verification'),findsOneWidget);
    expect(find.text('Route configured as available · Authorized execution model selection required'),findsOneWidget);
    expect(tester.takeException(),isNull);
  });
  testWidgets('old host ... declared spaces cannot appear ready', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          museRuntimeCatalogProvider.overrideWith(
            (ref) async =>
                const ZyLifeCatalog(contract: zyLifeContract, capabilities: {'spaces-v1'}, mediaSupported: false),
          ),
        ],
        child: const MaterialApp(home: Scaffold(body: MuseRuntimeCapabilitiesSheet())),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('muse-runtime-legacy')), findsOneWidget);
    expect(find.text('Route configured as available · Search results unverified'), findsNothing);
  });
}
