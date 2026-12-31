import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('cold load retains the chosen pet when numeric settings are stored as ints', () async {
    const keys = PetPrefsController.keys;
    SharedPreferences.setMockInitialValues({
      keys.pack: 'user-test-pet',
      keys.size: 'custom',
      keys.customHeight: 48,
      keys.position: 1,
    });
    final container = ProviderContainer();
    addTearDown(container.dispose);
    container.listen(petPrefsProvider, (_, _) {});
    await pumpEventQueue();

    final prefs = container.read(petPrefsProvider);
    expect(prefs.loaded, isTrue);
    expect(prefs.packId, 'user-test-pet');
    expect(prefs.size, PetSize.custom);
    expect(prefs.bodyHeight, 48.0);
    expect(prefs.position, 1.0);
  });

  test('fresh or unset defaults adopt 3D Spark at 180%, no storage rewrite', () async {
    SharedPreferences.setMockInitialValues({});
    final c = ProviderContainer();
    addTearDown(c.dispose);
    c.listen(petPrefsProvider, (_, _) {});
    await pumpEventQueue();
    final p = c.read(petPrefsProvider);
    expect(p.loaded, isTrue);
    expect(defaultPetId, 'spark-3d');
    expect(p.packId, defaultPetId);
    expect(p.packExplicit, isFalse);
    expect(p.size, PetSize.custom);
    expect(p.bodyHeight, 54);
    expect((await SharedPreferences.getInstance()).containsKey(PetPrefsController.keys.pack), isFalse);
    expect((await SharedPreferences.getInstance()).containsKey(PetPrefsController.keys.size), isFalse);
  });

  test('explicit pixel Spark, disabled pet, presets, imported and independent choices survive defaults', () async {
    const k = PetPrefsController.keys;
    Future<PetPrefs> load(Map<String, Object> values) async {
      SharedPreferences.setMockInitialValues(values);
      final c = ProviderContainer();
      c.listen(petPrefsProvider, (_, _) {});
      await pumpEventQueue();
      final prefs = c.read(petPrefsProvider);
      c.dispose();
      return prefs;
    }

    final old = await load({k.pack: 'spark', k.size: 'medium', k.chatPack: noPetId, k.workPack: 'user-test-pet'});
    expect(old.packId, 'spark');
    expect(old.packExplicit, isTrue);
    expect(old.bodyHeight, 30);
    expect(old.chatPackOverride, noPetId);
    expect(old.workPackOverride, 'user-test-pet');
    final disabled = await load({k.pack: noPetId, k.size: 'large', k.chatPack: 'spark'});
    expect(disabled.packId, noPetId);
    expect(disabled.bodyHeight, 40);
    expect(disabled.chatPackOverride, 'spark');
    final custom = await load({k.pack: 'user-original', k.size: 'custom', k.customHeight: 47.5});
    expect(custom.packId, 'user-original');
    expect(custom.bodyHeight, 47.5);
    final previousCustom = await load({k.pack: 'spark', k.size: 'custom'});
    expect(previousCustom.bodyHeight, 30);
    final previousHeight = await load({k.pack: 'spark', k.customHeight: 43.0});
    expect(previousHeight.bodyHeight, 43);
  });

  test('闲着时变淡 is on until turned off, and stays off', () async {
    SharedPreferences.setMockInitialValues({});
    final container = ProviderContainer();
    addTearDown(container.dispose);
    container.listen(petPrefsProvider, (_, _) {});
    await pumpEventQueue();
    expect(container.read(petPrefsProvider).fade, isTrue);
    await container.read(petPrefsProvider.notifier).setFade(false);
    expect(container.read(petPrefsProvider).fade, isFalse);

    final again = ProviderContainer();
    addTearDown(again.dispose);
    again.listen(petPrefsProvider, (_, _) {});
    await pumpEventQueue();
    expect(again.read(petPrefsProvider).fade, isFalse);
  });
}
