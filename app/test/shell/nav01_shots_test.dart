// 截图：三页、两边抽屉、快捷胶囊（空态与自定义）。
// 这些是 Flutter 测试渲染，不是真机；只用于对齐与观感核对。

import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/quick_panel_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/shell/drawer/drawer_destination.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/shell/quick_pills.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'golden_harness.dart';

/// 写在工作区的 build/ 下（不入库），拷出去给人看即可。
const _out = 'build/nav01';

Future<void> _shot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(key));
  // toImage 走真实异步：不放进 runAsync 会把泵帧的 future 卡住。
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 2);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    final dir = Directory(_out);
    if (!dir.existsSync()) dir.createSync(recursive: true);
    File('$_out/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  });
}

/// 宠物设置是异步读盘的：测试里直接给一份「已载入、用默认栖位（0.75）」的。
class _LoadedPet extends PetPrefsController {
  @override
  PetPrefs build() => const PetPrefs(loaded: true);
}

class _FakeQuick extends QuickPanelController {
  _FakeQuick(this.initial);
  final QuickPanelPrefs initial;
  @override
  QuickPanelPrefs build() => initial;
}

void main() {
  final key = GlobalKey();

  /// 从左边沿往里拉，开左抽屉（截图里点不到页内菜单时用）。
  Future<void> openDrawer(WidgetTester tester) async {
    await tester.dragFrom(const Offset(12, 420), const Offset(240, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
  }

  Future<void> pumpShell(WidgetTester tester) async {
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(390 * 2, 844 * 2);
    tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
    tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      goldenApp(
        home: RepaintBoundary(
          key: key,
          // 不传 chatBuilder：走 HomeShell 真正的对话页（含快捷胶囊与宠物）。
          child: const HomeShell(),
        ),
        brightness: Brightness.light,
        overrides: [
          localRuntimeProvider.overrideWith(() => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus))),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
          sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
          petPrefsProvider.overrideWith(_LoadedPet.new),
        ],
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
  }

  testWidgets('overview, companion, both drawers', (tester) async {
    await pumpShell(tester);
    await _shot(tester, key, '01-chat');

    await openDrawer(tester);
    await tester.tap(find.byKey(const ValueKey('home-tab-overview')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '02-overview');

    await openDrawer(tester);
    await tester.tap(find.byKey(const ValueKey('home-tab-companion')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '03-companion');

    await openDrawer(tester);
    await tester.tap(find.byKey(const ValueKey('home-tab-chat')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await openDrawer(tester);
    await _shot(tester, key, '04-drawer');

    await tester.tapAt(const Offset(380, 200));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.dragFrom(const Offset(377, 420), const Offset(-220, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '05-quick-panel');
  });

  testWidgets('composer pills: empty and custom', (tester) async {
    Future<void> pump(QuickPanelPrefs prefs) async {
      tester.view.devicePixelRatio = 2;
      tester.view.physicalSize = const Size(390 * 2, 320 * 2);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      await tester.pumpWidget(
        goldenApp(
          home: RepaintBoundary(key: key, child: const _PillsHost()),
          brightness: Brightness.light,
          overrides: [quickPanelProvider.overrideWith(() => _FakeQuick(prefs))],
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
    }

    await pump(const QuickPanelPrefs(items: []));
    await _shot(tester, key, '06-pills-empty');

    await pump(
      const QuickPanelPrefs(
        items: [DrawerDestination.remote, DrawerDestination.plugins, DrawerDestination.settings],
      ),
    );
    await _shot(tester, key, '07-pills-custom');
  });
}

class _PillsHost extends StatelessWidget {
  const _PillsHost();

  @override
  Widget build(BuildContext context) => ColoredBox(
    color: Theme.of(context).colorScheme.surface,
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Align(
        alignment: Alignment.bottomCenter,
        child: SizedBox(width: 358, child: QuickPillsBar(onOpen: _ignore)),
      ),
    ),
  );
}

void _ignore(DrawerDestination _) {}
