// EC0.14 视觉证据：五页 / 经典与玻璃双主题 / 左抽屉 / 键盘收起底栏。
// 这些是 Flutter 测试引擎渲染的界面截图（真实 widget 树 + 真实字体），
// 不是 iOS/Android 真机截图；真机验收仍需主人在设备上确认。

import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_signals.dart' show petPackProvider;
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/shell_skin_state.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../pets/support.dart' show deepy;
import 'golden_harness.dart';

const _out = 'build/ec014-shots';

Future<void> _shot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(key));
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 2);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    final dir = Directory(_out);
    if (!dir.existsSync()) dir.createSync(recursive: true);
    File('$_out/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  });
}

class _LoadedPet extends PetPrefsController {
  @override
  PetPrefs build() => const PetPrefs(loaded: true);
}

void main() {
  final key = GlobalKey();

  setUp(() => SharedPreferences.setMockInitialValues({}));

  Future<void> pumpShell(WidgetTester tester, {Brightness brightness = Brightness.light}) async {
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(390 * 2, 844 * 2);
    tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
    tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: goldenApp(
        home: const HomeShell(),
        brightness: brightness,
        animations: true,
        overrides: [
          localRuntimeProvider.overrideWith(
            () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
          ),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
          sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
          petPrefsProvider.overrideWith(_LoadedPet.new),
          petPackProvider.overrideWith((_, _) async => deepy),
        ],
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 450));
    // PetLayer settles its perch after a few geometry frames.
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 60));
    }
  }

  Future<void> tapTab(WidgetTester tester, HomeTab tab) async {
    await tester.tap(find.byKey(ValueKey('home-bottom-${tab.id}')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 450));
  }

  testWidgets('classic five pages and glass skin', (tester) async {
    await pumpShell(tester);
    expect(find.byKey(const ValueKey('pet-body')), findsOneWidget, reason: 'chat page should show the migrated pet');
    await _shot(tester, key, '01-classic-chat');

    await tapTab(tester, HomeTab.chat);
    await _shot(tester, key, '02-classic-work');
    await tapTab(tester, HomeTab.feed);
    await _shot(tester, key, '03-classic-feed');
    await tapTab(tester, HomeTab.ideas);
    await _shot(tester, key, '04-classic-ideas');
    await tapTab(tester, HomeTab.goals);
    await _shot(tester, key, '05-classic-goals');

    // 左抽屉（全局）
    await tester.dragFrom(const Offset(12, 420), const Offset(240, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '06-classic-drawer');
    await tester.tapAt(const Offset(380, 200));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    // 即时切到玻璃主题
    final container = ProviderScope.containerOf(tester.element(find.byType(HomeShell)));
    await container.read(shellSkinProvider.notifier).select(ShellSkin.glass);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 450));
    await _shot(tester, key, '07-glass-goals');

    await tapTab(tester, HomeTab.feed);
    await _shot(tester, key, '08-glass-feed');
    await tapTab(tester, HomeTab.companion);
    await _shot(tester, key, '09-glass-chat');

    await tester.dragFrom(const Offset(12, 420), const Offset(240, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '10-glass-drawer');
  });

  testWidgets('glass skin on dark', (tester) async {
    SharedPreferences.setMockInitialValues({'appearance.shell_skin': 'glass'});
    await pumpShell(tester, brightness: Brightness.dark);
    await tester.pump(const Duration(milliseconds: 200));
    await _shot(tester, key, '11-glass-dark-chat');
  });

  testWidgets('keyboard inset hides the bottom bar', (tester) async {
    await pumpShell(tester);
    tester.view.viewInsets = const FakeViewPadding(bottom: 300 * 2);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await _shot(tester, key, '12-classic-keyboard-open');
  });
}
