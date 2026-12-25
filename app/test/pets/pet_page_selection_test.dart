import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/pets/pet_perch.dart';
import 'package:dsh_app/ui/pets/pet_stage.dart';
import 'package:dsh_app/ui/pets/pet_settings_page.dart';
import 'package:flutter/material.dart';
import 'package:dsh_app/pets/pet_page_pet.dart';
import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/pets/pet_state.dart' show noPetId;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import 'support.dart' show deepy;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('controller selections are independent, persist, and reset immediately', () async {
    SharedPreferences.setMockInitialValues({PetPrefsController.keys.pack: defaultPetId});
    Future<ProviderContainer> open() async {
      final c = ProviderContainer();
      addTearDown(c.dispose);
      c.listen(petPrefsProvider, (_, _) {});
      await pumpEventQueue();
      expect(c.read(petPrefsProvider).loaded, isTrue);
      return c;
    }
    final first = await open();
    final setter = first.read(petPrefsProvider.notifier);
    // 宠物已迁到聊天页：未显式设置时聊天页继承全局宠物（不再默认清空）。
    expect(first.read(petPagePackIdProvider(petPageChat)), defaultPetId);
    expect(first.read(petPagePackIdProvider(petPageWork)), defaultPetId);
    await setter.setChatPack(noPetId);
    await setter.setWorkPack(noPetId);
    expect(first.read(petPagePackIdProvider(petPageChat)), noPetId);
    expect(first.read(petPagePackIdProvider(petPageWork)), noPetId);
    expect(first.read(petPrefsProvider).packId, defaultPetId);

    final reopened = await open();
    expect(reopened.read(petPagePackIdProvider(petPageChat)), noPetId);
    expect(reopened.read(petPagePackIdProvider(petPageWork)), noPetId);
    final reopenedSetter = reopened.read(petPrefsProvider.notifier);
    await reopenedSetter.setWorkPack(null);
    expect(reopened.read(petPagePackIdProvider(petPageWork)), defaultPetId);
    await reopenedSetter.setChatPack(null);
    expect(reopened.read(petPagePackIdProvider(petPageChat)), defaultPetId);
    expect(reopened.read(petPrefsProvider).packId, defaultPetId);

    await reopenedSetter.setPack(noPetId);
    await reopenedSetter.setWorkPack(defaultPetId);
    expect(reopened.read(petPagePackIdProvider(petPageWork)), defaultPetId);
    expect(reopened.read(petPagePackIdProvider(petPageChat)), noPetId);
    expect(reopened.read(petPrefsProvider).packId, noPetId);
  });

  testWidgets('page picker changes only its own setting and real Muse renders the selected pet', (tester) async {
    usePhoneView(tester);
    SharedPreferences.setMockInitialValues({PetPrefsController.keys.pack: defaultPetId});
    final drawer = ValueNotifier((CompanionDrawerAction.newChat, 0));
    addTearDown(drawer.dispose);
    await tester.pumpWidget(testApp(
      Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: drawer)),
      overrides: [
        petPackProvider.overrideWith((_, _) async => deepy),
        activeConnectionProvider.overrideWithValue(const AsyncData(null)),
      ],
    ));
    await pumpFrames(tester);
    final pet = find.byKey(const ValueKey('pet-body'));
    // 宠物已迁到聊天页：未单独关闭时聊天页默认继承全局宠物。
    expect(pet, findsOneWidget);
    final ctx = tester.element(find.byType(MuseChat));
    final c = ProviderScope.containerOf(ctx);

    // 聊天页单独选「不显示」：只改聊天页自己的设置，工作页设置不动。
    PetSettingsPage.open(ctx);
    await tester.pumpAndSettle();
    final chatSettings = find.byKey(const ValueKey('pet-setting-chat'));
    await tester.ensureVisible(chatSettings);
    await tester.tap(chatSettings);
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byType(BottomSheet), matching: find.byKey(ValueKey('pet-option-$noPetId'))));
    await tester.pumpAndSettle();
    expect(c.read(petPrefsProvider).chatPackOverride, noPetId);
    expect(c.read(petPrefsProvider).workPackOverride, isNull);
    expect(c.read(petPrefsProvider).packId, defaultPetId);
    Navigator.of(tester.element(find.byType(PetSettingsPage))).pop();
    await tester.pumpAndSettle();
    expect(pet, findsNothing);

    // 再选回真正内置宠物：真实 Muse 渲染所选宠物，并落在聊天页头部栖位。
    PetSettingsPage.open(ctx);
    await tester.pumpAndSettle();
    await tester.ensureVisible(chatSettings);
    await tester.tap(chatSettings);
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byType(BottomSheet), matching: find.byKey(const ValueKey('pet-option-spark'))));
    await tester.pumpAndSettle();
    expect(c.read(petPrefsProvider).chatPackOverride, defaultPetId);
    expect(c.read(petPrefsProvider).workPackOverride, isNull);
    expect(c.read(petPrefsProvider).packId, defaultPetId);
    Navigator.of(tester.element(find.byType(PetSettingsPage))).pop();
    await tester.pumpAndSettle();
    expect(pet, findsOneWidget);
    final layer = tester.state<PetLayerState>(find.byType(PetLayer));
    expect(layer.perch, PerchKind.header);
    expect(layer.foot?.dx, closeTo(tester.view.physicalSize.width / tester.view.devicePixelRatio / 2, 1.0));
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
