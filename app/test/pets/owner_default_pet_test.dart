import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:dsh_app/pets/owner_default_pet.dart';
import 'package:dsh_app/pets/pet_library.dart';
import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pet_library_test.dart' show packJson, png;

class _Asset extends CachingAssetBundle {
  _Asset(this.bytes);
  final Uint8List bytes;
  @override
  Future<ByteData> load(String key) async {
    expect(key, ownerDefaultPetAsset);
    return ByteData.sublistView(bytes);
  }
}

Uint8List fixture({String name = 'Owner example'}) {
  final archive = Archive()
    ..add(ArchiveFile.bytes('pack.json', utf8.encode(jsonEncode(packJson(id: 'owner-example', name: name)))))
    ..add(ArchiveFile.bytes('idle.png', png(32, 16)));
  return Uint8List.fromList(ZipEncoder().encode(archive));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory temp;
  late PetLibrary library;
  const id = 'user-owner-example';
  setUp(() {
    temp = Directory.systemTemp.createTempSync('owner-default-test');
    library = PetLibrary(() async => Directory('${temp.path}/pets'));
    SharedPreferences.setMockInitialValues({});
  });
  tearDown(() => temp.deleteSync(recursive: true));

  Future<PetPrefs> open(Uint8List bytes) async {
    final c = ProviderContainer(overrides: [
      petLibraryProvider.overrideWithValue(library),
      ownerDefaultPetBundleProvider.overrideWithValue(_Asset(bytes)),
    ]);
    c.listen(petPrefsProvider, (_, _) {});
    await c.read(petPrefsProvider.notifier).ready;
    final p = c.read(petPrefsProvider);
    c.dispose();
    return p;
  }

  test('public sentinel and malformed private ZIP stay on real built-in', () async {
    for (final bytes in [
      Uint8List.fromList(utf8.encode('DSH_OWNER_DEFAULT_PET_PLACEHOLDER_V1\n')),
      Uint8List.fromList([0x50, 0x4b, 3, 4, 0]),
    ]) {
      final p = await open(bytes);
      expect(p.packId, defaultPetId);
      expect(p.bodyHeight, 54);
      expect(await library.list(), isEmpty);
      expect((await SharedPreferences.getInstance()).containsKey(ownerDefaultPetInstalledKey), isFalse);
    }
  });

  test('actual serialized native import defaults at 180%, persists no explicit choice, removal stays removed', () async {
    final first = await open(fixture());
    expect(first.packId, id);
    expect(first.bodyHeight, 54);
    expect(first.packExplicit, isFalse);
    expect((await library.load(id)).name, 'Owner example');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(ownerDefaultPetInstalledKey), id);
    expect(prefs.containsKey(PetPrefsController.keys.pack), isFalse);
    expect((await open(fixture(name: 'Changed injected bundle'))).packId, id);
    expect((await library.load(id)).name, 'Owner example');
    await library.remove(id);
    expect((await open(fixture())).packId, defaultPetId);
    expect(await library.list(), isEmpty);
  });

  test('same-id manually edited pack is preserved and explicit settings never overwritten', () async {
    final manual = File('${temp.path}/manual.zip')..writeAsBytesSync(fixture(name: 'Owner edited'));
    await library.install(manual);
    const k = PetPrefsController.keys;
    for (final choice in [noPetId, 'spark', 'spark-3d', 'user-other']) {
      SharedPreferences.setMockInitialValues({k.pack: choice, k.size: 'medium', k.chatPack: 'spark-3d', k.workPack: noPetId});
      final p = await open(fixture());
      expect(p.packId, choice);
      expect(p.packExplicit, isTrue);
      expect(p.bodyHeight, 30);
      expect(p.chatPackOverride, 'spark-3d');
      expect(p.workPackOverride, noPetId);
      expect((await library.load(id)).name, 'Owner edited');
      expect((await SharedPreferences.getInstance()).getString(k.pack), choice);
    }
  });

  test('first picker listing waits for installed default, then native total', () async {
    final c = ProviderContainer(overrides: [
      petLibraryProvider.overrideWithValue(library),
      ownerDefaultPetBundleProvider.overrideWithValue(_Asset(fixture())),
    ]);
    addTearDown(c.dispose);
    expect((await c.read(userPetsProvider.future)).map((p) => p.id), [id]);
    expect(c.read(petPrefsProvider).packId, id);
  });

  final privatePath = Platform.environment['OWNER_DEFAULT_PET_TEST_ZIP'];
  test('authorized private ZIP passes the real native importer and exposes actual animated states', () async {
    final p = await open(File(privatePath!).readAsBytesSync());
    expect(p.packId, 'user-zhiyao-headphone-dango');
    expect(p.bodyHeight, 54);
    final pack = await library.load(p.packId);
    expect(pack.name, '知遥·耳机团子');
    expect(pack.animations.length, 8);
    expect(pack.states.length, 6);
    expect(pack.animFor(PetStateName.working).frames.length, 8);
    for (final state in PetStateName.values) {
      expect(pack.animFor(state).frames, isNotEmpty);
    }
    expect(File('${pack.dir}/dango.png').lengthSync(), 559458);
  }, skip: privatePath == null ? 'Private asset is intentionally unavailable in public source' : false);
}
