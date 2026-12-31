import 'package:dsh_app/ui/companion/muse_runtime_capabilities.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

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

  test('sandbox catalog scopes and actual launch verification are not interchangeable', () {
    final row = {'id':'commands','scope':'isolated-scratch','available':true,'state':'available',
      'hostEffects':false,'verifiedAt':'2026-12-31T22:49:00+08:00','admission':'per-request'};
    expect(ZyRuntimeCapability.tryParse(row)?.state,ZyRuntimeState.available);
    expect(ZyRuntimeCapability.tryParse({...row,'scope':'current-host'}),isNull);
    expect(ZyRuntimeCapability.tryParse({...row,'hostEffects':true})?.state,ZyRuntimeState.unknown);
    expect(ZyRuntimeCapability.tryParse({...row,'verifiedAt':null})?.state,ZyRuntimeState.unknown);
    expect(ZyRuntimeCapability.tryParse({...row,'admission':null})?.state,ZyRuntimeState.unknown);
    final script = {'id':'script-workflows','scope':'model-script','state':'unavailable','available':false,
      'reason':'ptc-isolation-unverified','hostEffects':false,'configured':true};
    expect(ZyRuntimeCapability.tryParse(script)?.state,ZyRuntimeState.unavailable);
    expect(ZyRuntimeCapability.tryParse({...script,'scope':'isolated-scratch'}),isNull);
    expect(ZyRuntimeCapability.tryParse({...script,'state':'available','available':true})?.state,ZyRuntimeState.unknown);
    // Future genuinely isolated script launches are not frozen out by the UI.
    expect(ZyRuntimeCapability.tryParse({...script,'state':'available','available':true,
        'verifiedAt':'2026-12-31T22:49:00+08:00','admission':'per-request'})?.state,ZyRuntimeState.available);
  });
  for(final (state,reason,expected) in [
    ('available',null,'隔离执行已核验 · 每次启动独立核验'),
    ('unknown','isolated-command-not-yet-verified','待核实 · 隔离环境尚未真实启动核验'),
    ('unavailable','isolated-command-runner-unavailable','不可用 · 隔离执行器当前不可用'),
    ('unavailable','isolated-command-platform-unavailable','不可用 · 当前平台不支持此隔离方式'),
  ]) {
    testWidgets('command catalog truthful narrow zh: $state $reason', (tester) async {
      tester.view.devicePixelRatio=1;
      tester.view.physicalSize=const Size(319,660);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final caps = ZyRuntimeCapabilities.tryParse({
        'v':1,'verifiedAt':'2026-12-31T22:49:00+08:00',
        'items':[
          {'id':'standard-work','scope':'current-host','state':'available','available':true,'admission':'per-request'},
          {'id':'commands','scope':'isolated-scratch','state':state,
            'available':state=='unknown'?null:state=='available','reason':reason,'hostEffects':false,
            'configured':true,
            if(state=='available') ...{'verifiedAt':'2026-12-31T22:49:00+08:00','admission':'per-request'}},
          {'id':'script-workflows','scope':'model-script','state':'unavailable','available':false,
           'reason':'ptc-isolation-unverified','configured':true,'hostEffects':false},
        ],
      })!;
      final data = ZyLifeCatalog(contract:zyLifeContract,capabilities:const {},mediaSupported:false,runtimeCapabilities:caps);
      await tester.pumpWidget(ProviderScope(
        overrides:[museRuntimeCatalogProvider.overrideWith((ref)async => data)],
        child:MaterialApp(
          locale:const Locale('zh'),supportedLocales:const [Locale('zh'),Locale('en')],
          localizationsDelegates:const [GlobalMaterialLocalizations.delegate,GlobalWidgetsLocalizations.delegate,GlobalCupertinoLocalizations.delegate],
          theme:ThemeData.dark(),home:const Scaffold(body:MuseRuntimeCapabilitiesSheet()),
        ),
      ));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.byKey(const ValueKey('muse-capability-commands')),150);
      await tester.pumpAndSettle();
      expect(find.text('隔离命令执行'),findsOneWidget);
      expect(find.textContaining(expected), findsOneWidget);
      expect(find.textContaining('仅限隔离临时目录，不可任意操作宿主'),findsOneWidget);
      await tester.scrollUntilVisible(find.byKey(const ValueKey('muse-capability-script-workflows')),120);
      await tester.pumpAndSettle();
      expect(find.text('脚本工作流'),findsOneWidget);
      expect(find.text('不可用 · 脚本执行尚无等价隔离保障 · 此限制不影响原生 Work 和子代理'),findsOneWidget);
      expect(tester.takeException(),isNull);
    });
  }

}
