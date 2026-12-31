// Actual Flutter widgets with synthetic, expressly labelled native projections.
// Optional screenshot export only when the caller supplies an evidence folder.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/ui/companion/muse_model_route.dart';
import 'package:dsh_app/ui/companion/muse_models.dart';
import 'package:dsh_app/ui/companion/muse_owner_intent.dart';
import 'package:dsh_app/ui/pets/pet_hub_data.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:dsh_app/ui/companion/muse_runtime_capabilities.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/home/growth_budget_preflight.dart';
import 'package:dsh_app/state/models_state.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../support/test_fonts.dart';

class _Actual extends MuseRequestedModelController {
  @override
  MuseRequestedModel? build() => museRequestedModelFromEvent(
    UnknownEvent(17, DateTime.utc(2026, 12, 31), 'request/header', {
      'header': {
        'config': {'provider': 'antdigital-maas', 'model': 'deepseek-v4.1-flash-1214', 'reasoningEffort': 'off'},
      },
    }),
  );
}

final cap = ZyRuntimeCapabilities.tryParse({
  'v': 1,
  'verifiedAt': '2026-12-31T01:00:00Z',
  'items': [
    for (final id in ZyRuntimeCapability.ids)
      {
        'id': id,
        'scope': 'current-host',
        'state': id == 'research'
            ? 'not-authorized'
            : id == 'browser-work'
            ? 'unknown'
            : 'available',
        'available': id == 'research'
            ? false
            : id == 'browser-work'
            ? null
            : true,
        'reason': id == 'research'
            ? 'grant-missing'
            : id == 'browser-work'
            ? 'unknown'
            : null,
      },
  ],
});
final runtime = ZyLifeCatalog(
  contract: zyLifeContract,
  capabilities: const {'spaces-v1'},
  mediaSupported: false,
  runtimeCapabilities: cap,
  chatToolBudget: const ZyChatToolBudget(16, null),
);
const chosen = ModelSelection(provider: 'custom-q4', model: 'Qwen4-35B', reasoningEffort: 'high');

Map<String, Object?> pre(int n, bool ok) => {
  'ok': ok,
  'purpose': 'growth',
  'requiredCalls': n,
  'remainingCalls': 2,
  'reservedCalls': 1,
  'code': ok ? null : 'daily-limit',
  'resetAt': '2027-01-01T00:00:00Z',
  'resetTimezone': 'UTC',
};

Future<void> capture(WidgetTester tester, GlobalKey boundary, String filename) async {
  final dir = Platform.environment['DSH_A2_UI_EVIDENCE'];
  if (dir == null || dir.isEmpty) return;
  await tester.runAsync(() async {
    final render = boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await render.toImage(pixelRatio: 2);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await File('$dir/$filename').writeAsBytes(bytes!.buffer.asUint8List(), flush: true);
    image.dispose();
  });
}

void main() {
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({}));
  for (final size in [const Size(319, 568), const Size(390, 844), const Size(430, 932)]) {
    for (final brightness in Brightness.values) {
      testWidgets('actual native UI evidence ${size.width} ${brightness.name}', (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = size;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final messenger = tester.binding.defaultBinaryMessenger;
        for (final name in ['dev.fluttercommunity.plus/connectivity_status', 'dsh/runtime/events']) {
          final channel = MethodChannel(name);
          messenger.setMockMethodCallHandler(channel, (_) async => null);
          addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
        }
        final key = GlobalKey();
        final proposal = MuseOwnerIntent.decode({
          'v': 1,
          'intentId': 'synthetic-intent',
          'phase': 'proposed',
          'label': '创建生活记录空间',
          'expiresAtMs': DateTime.utc(2099).millisecondsSinceEpoch,
        }, 8)!;
        const task = MuseTask(
          taskId: 'fixture-task',
          requestId: 'fixture-request',
          chatSessionId: 'fixture-chat',
          goal: '整理后台资料',
          status: MuseTaskStatus.running,
          nativeRunning: true,
          workSessionId: 'fixture-work',
        );
        final suffix = '${size.width.toInt()}-${brightness.name}';
        Future<void> pump(Widget child) async {
          await tester.pumpWidget(
            RepaintBoundary(
              key: key,
              child: ProviderScope(
                overrides: [
                  museEffectiveModelProvider.overrideWithValue((selection: chosen, source: MuseModelSource.work)),
                  museRequestedModelProvider.overrideWith(_Actual.new),
                  currentModelCatalogProvider.overrideWithValue(null),
                  museRuntimeCatalogProvider.overrideWith((ref) async => runtime),
                ],
                child: MaterialApp(
                  debugShowCheckedModeBanner: false,
                  locale: const Locale('zh'),
                  localizationsDelegates: L10n.localizationsDelegates,
                  supportedLocales: L10n.supportedLocales,
                  theme: ThemeData(brightness: brightness),
                  home: Scaffold(body: child),
                ),
              ),
            ),
          );
          await tester.pumpAndSettle();
        }

        await pump(
          ListView(
            padding: const EdgeInsets.all(12),
            children: [
              const Text('主Chat · 真实状态（合成夹具）'),
              const MuseModelTile(),
              const MuseRuntimeCapabilitiesTile(),
              const Divider(),
              const SizedBox(height: 18),
              const Text('自然交流输入仍可使用'),
              const TextField(decoration: InputDecoration(hintText: '继续聊天…')),
            ],
          ),
        );
        expect(tester.takeException(), isNull);
        await capture(tester, key, 'chat-truth-$suffix.png');
        await tester.tap(find.byKey(const ValueKey('muse-runtime-capabilities')));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        await capture(tester, key, 'runtime-capabilities-$suffix.png');
        Navigator.of(tester.element(find.byType(MuseRuntimeCapabilitiesSheet))).pop();
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('muse-native-intent-status')),findsNothing);
        await pump(ListView(children:[
          const Text('宠物 · 审批与活动（合成夹具）'),
          HubIntentCard(intent:proposal,now:DateTime.utc(2026),approval:true,onOriginalChat:(){}),
          HubActivityCard(row:HubActivityRow(source:HubActivitySource.assigned,when:DateTime.utc(2026),task:task)),
        ]));
        expect(tester.takeException(), isNull);
        await capture(tester, key, 'owner-intent-$suffix.png');
        await pump(
          ListView(
            padding: const EdgeInsets.all(16),
            children: [
              const Text('后台模型授权（合成夹具）'),
              const SizedBox(height: 12),
              GrowthBudgetPreflightCard(
                projection: {'oneCall': pre(1, true), 'feedTwoStage': pre(2, true), 'feedThreeStage': pre(3, false)},
              ),
            ],
          ),
        );
        expect(tester.takeException(), isNull);
        await capture(tester, key, 'growth-preflight-$suffix.png');
      });
    }
  }
}
