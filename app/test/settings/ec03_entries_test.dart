// EC0.3 合并后的两条线必须同时在：EC0.2 的「知遥账号与共享记忆」入口，和
// NAV-01 的「设置 › 界面 › 快捷入口」。两个入口都能点开，互不覆盖。

import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/settings/interface_page.dart';
import 'package:dsh_app/ui/settings/private_memory_page.dart';
import 'package:dsh_app/ui/settings/settings_screen.dart';
import 'package:dsh_app/ui/settings/settings_widgets.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../phone/support.dart' show FixedActiveHost, FixedHosts;
import '../shell/golden_harness.dart';

Future<void> _pumpSettings(WidgetTester tester) async {
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(390 * 2, 2600 * 2);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    goldenApp(
      home: const SettingsScreen(),
      brightness: Brightness.light,
      overrides: [
        activeHostProvider.overrideWith(() => FixedActiveHost(HostRef.local)),
        hostsProvider.overrideWith(FixedHosts.new),
        localRuntimeProvider.overrideWith(
          () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
        ),
        settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
      ],
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _open(WidgetTester tester, String title) async {
  final tile = find.widgetWithText(SettingsTile, title);
  await tester.scrollUntilVisible(tile, 200, scrollable: find.byType(Scrollable).first);
  await tester.tap(tile);
  // 这两个页面进来就有异步读盘/转圈：pumpAndSettle 会一直等下去。
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  testWidgets('Hermes settings open in place without enabling chat', (tester) async {
    await _pumpSettings(tester);
    await _open(tester, 'Hermes 聊天');
    expect(find.byKey(const ValueKey('hermes-enable')), findsOneWidget);
    expect(find.byKey(const ValueKey('hermes-disable')), findsNothing);
  });

  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('账号入口与界面入口同在一个设置页', (tester) async {
    await _pumpSettings(tester);

    expect(find.widgetWithText(SettingsTile, '知遥账号与共享记忆'), findsOneWidget, reason: 'EC0.2 的账号入口');
    expect(find.widgetWithText(SettingsTile, '界面'), findsOneWidget, reason: 'NAV-01 的界面入口');
    expect(find.widgetWithText(SettingsTile, '隐私与分享'), findsOneWidget, reason: '旧入口没被挤掉');
  });

  testWidgets('账号入口打开的是共享记忆页', (tester) async {
    await _pumpSettings(tester);
    await _open(tester, '知遥账号与共享记忆');
    expect(find.byType(PrivateMemoryPage), findsOneWidget);
  });

  testWidgets('界面入口里仍有快捷入口这一行', (tester) async {
    await _pumpSettings(tester);
    await _open(tester, '界面');
    expect(find.byType(InterfacePage), findsOneWidget);

    // 列表是懒建的：往下拖到出现为止。「快捷入口」是这一段的标题。
    final row = find.text('快捷入口');
    for (var i = 0; i < 30 && row.evaluate().isEmpty; i++) {
      await tester.drag(find.byType(InterfacePage), const Offset(0, -240));
      await tester.pump(const Duration(milliseconds: 120));
    }
    expect(row, findsOneWidget);
  });
}
