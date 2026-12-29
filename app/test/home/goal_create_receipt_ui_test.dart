// B25 owner-size screenshots and real entry-point receipt checks. All data
// belongs to a synthetic isolated Host. Set GOAL_RECEIPT_SCREENSHOTS to save
// actual rendered screenshots; no screenshot assets are routinely committed.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/home/goals_page.dart';
import 'package:dsh_app/ui/wallpaper/wallpaper_backdrop.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../zy_life/fake_zy_host.dart';

class _TestActiveHost extends ActiveHostController {
  @override
  HostRef build() => HostRef.local;
  @override
  void select(HostRef host) => state = host;
}

void main() {
  testWidgets('switching host after POST never leaks a draft or inserts another Host result', (t) async {
    SharedPreferences.setMockInitialValues({});
    usePhoneView(t);
    final a = await FakeZyHost.inMemory();
    final b = await FakeZyHost.inMemory();
    a.goalCreateDelay = const Duration(seconds:2);
    addTearDown(a.close);addTearDown(b.close);
    await t.pumpWidget(testApp(const GoalsPage(), overrides:[
      activeHostProvider.overrideWith(_TestActiveHost.new),
      activeConnectionProvider.overrideWith((ref)=>AsyncData(
        ref.watch(activeHostProvider).isLocal ? a.hostConnection : b.hostConnection,
      )),
    ]));
    await pumpFrames(t);
    final container=ProviderScope.containerOf(t.element(find.byType(GoalsPage)));
    final controller=container.read(activeHostProvider.notifier);
    final title=find.byKey(const ValueKey('home-goals-title'));
    final button=find.byKey(const ValueKey('home-goals-create'));
    await t.enterText(title,'合成A目标');
    await t.tap(button);
    await t.pump();
    expect(a.calls.where((c)=>c.method=='POST'&&c.path.endsWith('/goals')),hasLength(1));
    controller.select(const HostRef.ssh('fixture-b'));
    await pumpFrames(t);
    expect(t.widget<TextField>(title).controller!.text,isEmpty);
    await t.pump(const Duration(seconds:3));
    await pumpFrames(t);
    expect(a.goals,hasLength(1));
    expect(b.goals,isEmpty);
    expect(find.text('合成A目标'),findsNothing);
    expect(find.text('已创建目标'),findsNothing);
    controller.select(HostRef.local);
    await pumpFrames(t);
    expect(t.widget<TextField>(title).controller!.text,'合成A目标');
    await t.tap(button);
    await pumpFrames(t);
    expect(a.goals,hasLength(1));
    expect(a.calls.where((c)=>c.method=='POST'&&c.path.endsWith('/goals')),hasLength(1));
    expect(a.calls.where((c)=>c.method=='GET'&&c.path.endsWith('/goals/${a.goals.single['id']}')),hasLength(1));
    expect(find.text('已创建目标'),findsOneWidget);
    expect(t.takeException(),isNull);
    await t.pumpWidget(const SizedBox.shrink());await t.pump();
  });

  for (final brightness in Brightness.values) {
    testWidgets('goal form receipt fits owner-size screen, ${brightness.name}', (t) async {
      SharedPreferences.setMockInitialValues({});
      const dpr = 945 / 390;
      t.view.devicePixelRatio = dpr;
      t.view.physicalSize = const Size(945, 2048);
      t.view.padding = FakeViewPadding(top: 59*dpr, bottom:34*dpr);
      t.view.viewPadding = FakeViewPadding(top:59*dpr,bottom:34*dpr);
      addTearDown(t.view.reset);
      final boundary = GlobalKey();
      final host = await FakeZyHost.inMemory();
      host.goalDropFirstCreateResponse=true;
      host.growthModelAvailable=false;
      addTearDown(host.close);
      await t.pumpWidget(RepaintBoundary(
        key: boundary,
        child: testApp(const WallpaperBackdrop.scene(picture:null,child:GoalsPage()), brightness: brightness, overrides:[
          activeConnectionProvider.overrideWithValue(AsyncData(host.hostConnection)),
        ]),
      ));
      await pumpFrames(t);
      final create = find.byKey(const ValueKey('home-goals-create'));
      final title = find.byKey(const ValueKey('home-goals-title'));
      Future<void> capture(String key) async {
        final out = Platform.environment['GOAL_RECEIPT_SCREENSHOTS'];
        if (out == null) return;
        final box = t.renderObject<RenderRepaintBoundary>(find.byKey(boundary));
        await t.runAsync(() async {
          final img = await box.toImage(pixelRatio:dpr);
          final bytes = await img.toByteData(format:ui.ImageByteFormat.png);
          Directory(out).createSync(recursive:true);
          File('$out/goal-${brightness.name}-$key.png').writeAsBytesSync(bytes!.buffer.asUint8List());
          img.dispose();
        });
      }

      // Empty title must be a visible validation, not a lost click.
      await t.tap(create); await pumpFrames(t);
      expect(find.text('请输入目标标题'), findsOneWidget);
      await capture('required');

      await t.enterText(title,'合成目标：每周阅读三次');
      await t.tap(create); await pumpFrames(t);
      expect(find.text('重试确认'), findsOneWidget);
      expect(host.goals, hasLength(1));
      expect(t.getRect(find.byKey(const ValueKey('home-goals-create-receipt'))).bottom,
          lessThan(t.view.physicalSize.height / dpr - 34));
      await capture('retry');
      await t.tap(create); await pumpFrames(t);
      expect(find.text('已创建目标'), findsOneWidget);
      final receipt = find.byKey(const ValueKey('home-goals-create-receipt'));
      expect(t.getRect(receipt).bottom, lessThan(t.view.physicalSize.height / dpr - 34));
      expect(find.text('合成目标：每周阅读三次'), findsOneWidget);
      expect(host.goals, hasLength(1));
      await capture('verified');
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
      await t.pump();
    });
  }
}
