import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:archive/archive.dart';
import 'package:dsh_app/pets/owner_default_pet.dart';
import 'package:dsh_app/pets/pet_library.dart';
import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/pets/pet_sprite.dart';
import 'package:dsh_app/ui/shell/home_header.dart';
import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import 'pet_library_test.dart' show packJson, png;
import 'support.dart' show FixedPetPrefs;

class _Asset extends CachingAssetBundle {
  _Asset(this.bytes, [this.threeD]);
  final Uint8List bytes;
  final Uint8List? threeD;
  final reads = <String, int>{};
  @override
  Future<ByteData> load(String key) async {
    expect([ownerDefaultPetAsset, ownerDefaultPet3dAsset], contains(key));
    reads.update(key, (count) => count + 1, ifAbsent: () => 1);
    return ByteData.sublistView(key == ownerDefaultPetAsset ? bytes : threeD ??
      Uint8List.fromList(utf8.encode('DSH_OWNER_DEFAULT_PET_3D_PLACEHOLDER_V1\n')));
  }
}

Uint8List fixture({String name = 'Owner example', String id = 'owner-example'}) {
  final archive = Archive()
    ..add(ArchiveFile.bytes('pack.json', utf8.encode(jsonEncode(packJson(id: id, name: name)))))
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

  Future<PetPrefs> open(Uint8List bytes, {Uint8List? threeD, _Asset? bundle}) async {
    final c = ProviderContainer(overrides: [
      petLibraryProvider.overrideWithValue(library),
      ownerDefaultPetBundleProvider.overrideWithValue(bundle ?? _Asset(bytes, threeD)),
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

  test('two private slots install independently, prefer 3D, restart rereads zero ZIPs, delete fallback', () async {
    final original = fixture();
    final threeD = fixture(id: 'owner-example-3d', name: '3D owner example');
    final first = _Asset(original, threeD);
    final selected = await open(original, bundle: first);
    expect(selected.packId, 'user-owner-example-3d');
    expect(selected.bodyHeight, 54);
    expect((await library.list()).map((p) => p.id).toSet(), {id, 'user-owner-example-3d'});
    expect(first.reads, {ownerDefaultPetAsset: 1, ownerDefaultPet3dAsset: 1});
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(ownerDefaultPetInstalledKey), id);
    expect(prefs.getString(ownerDefaultPet3dInstalledKey), 'user-owner-example-3d');
    final again = _Asset(original, threeD);
    expect((await open(original, bundle: again)).packId, 'user-owner-example-3d');
    expect(again.reads, isEmpty);
    await library.remove('user-owner-example-3d');
    expect((await open(original, bundle: again)).packId, id);
    expect(again.reads, isEmpty);
    expect((await library.list()).map((p) => p.id), [id]);
    await library.remove(id);
    expect((await open(original, bundle: again)).packId, defaultPetId);
  });

  test('removing selected 3D chooses installed original; unrelated explicit choice stays intact', () async {
    final bundle = _Asset(fixture(), fixture(id: 'owner-example-3d'));
    final c = ProviderContainer(overrides: [
      petLibraryProvider.overrideWithValue(library),
      ownerDefaultPetBundleProvider.overrideWithValue(bundle),
    ]);
    addTearDown(c.dispose);
    await c.read(userPetsProvider.future);
    final prefs = c.read(petPrefsProvider.notifier);
    expect(c.read(petPrefsProvider).packId, 'user-owner-example-3d');
    await c.read(userPetsProvider.notifier).remove('user-owner-example-3d');
    expect(c.read(petPrefsProvider).packId, id);
    await prefs.setPack(noPetId);
    await c.read(userPetsProvider.notifier).remove(id);
    expect(c.read(petPrefsProvider).packId, noPetId);
    expect(prefs.defaultExcluding(null), defaultPetId);
    final saved = await SharedPreferences.getInstance();
    expect(saved.getString(ownerDefaultPet3dInstalledKey), 'user-owner-example-3d');
    expect(saved.getString(ownerDefaultPetInstalledKey), id);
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

  final private3dPath = Platform.environment['OWNER_DEFAULT_PET_3D_TEST_ZIP'];
  test('private original and 3D native packs remain available; 3D default', () async {
    final p = await open(File(privatePath!).readAsBytesSync(), threeD: File(private3dPath!).readAsBytesSync());
    expect(p.packId, 'user-zhiyao-headphone-dango-3d');
    expect(p.bodyHeight, 54);
    expect((await library.list()).map((p) => p.id).toSet(),
      {'user-zhiyao-headphone-dango', 'user-zhiyao-headphone-dango-3d'});
    final pack = await library.load(p.packId);
    expect(pack.states.length, PetStateName.values.length);
    expect(pack.animations.length, 19);
  }, skip: privatePath == null || private3dPath == null);

  for (final use3d in [false, true]) {
  testWidgets('private native ${use3d ? "3D" : "original"} pack really renders 54dp in small Chat', (tester) async {
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(640, 1280);
    tester.view.padding = const FakeViewPadding(top: 48, bottom: 32);
    tester.view.viewPadding = const FakeViewPadding(top: 48, bottom: 32);
    addTearDown(tester.view.reset);
    PetSheets.instance.clear();
    PetSheets.enabled = true;
    addTearDown(PetSheets.instance.clear);
    final asset = _Asset(File(privatePath!).readAsBytesSync(), use3d ? File(private3dPath!).readAsBytesSync() : null);
    // Do actual async native library and preference work outside fake time.
    final (prefs, pack) = (await tester.runAsync(() async {
      final c = ProviderContainer(overrides: [
        petLibraryProvider.overrideWithValue(library),
        ownerDefaultPetBundleProvider.overrideWithValue(asset),
      ]);
      try {
        c.listen(petPrefsProvider, (_, _) {});
        await c.read(petPrefsProvider.notifier).ready;
        final prefs = c.read(petPrefsProvider);
        final pack = await library.load(prefs.packId);
        final image = await PetSheets.instance.load(pack, pack.animFor(PetStateName.idle), rootBundle);
        image.dispose();
        return (prefs, pack);
      } finally {
        c.dispose();
      }
    }))!;
    final drawer = ValueNotifier((CompanionDrawerAction.newChat, 0));
    addTearDown(drawer.dispose);
    final capture = GlobalKey();
    await tester.pumpWidget(testApp(
      RepaintBoundary(key: capture, child: Consumer(builder: (context, ref, _) => HomeHeader(
        height: HomeHeader.measure(context, ref),
        child: Scaffold(body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: drawer)),
      ))),
      overrides: [
        activeConnectionProvider.overrideWithValue(const AsyncData(null)),
        petOverlayBridgeProvider.overrideWith((ref) {}),
        petLibraryProvider.overrideWithValue(library),
        petPrefsProvider.overrideWith(() => FixedPetPrefs(prefs)),
        // Exact native installed pack preloaded above, not a fake drawing.
        petPackProvider.overrideWith((_, selected) async => selected == pack.id ? pack : PetPack.load(selected)),
        petSignalsProvider.overrideWith((ref) => PetSignals(lastInteraction: DateTime.now())),
      ],
    ));
    final scope = ProviderScope.containerOf(tester.element(find.byType(MuseChat)));
    await pumpFrames(tester, 12);
    expect(scope.read(petPrefsProvider).packId, prefs.packId);
    final sprite = tester.widget<PetSprite>(find.byType(PetSprite));
    expect(sprite.pack.id, prefs.packId);
    expect(sprite.scale * sprite.pack.contentBox.height, 54);
    final rect = tester.getRect(find.byKey(const ValueKey('pet-body')));
    expect(rect.top + sprite.pack.contentBox.top * sprite.scale, greaterThanOrEqualTo(24));
    expect(rect.left, greaterThanOrEqualTo(0));
    expect(rect.right, lessThanOrEqualTo(320));
    final shown = tester.state<PetSpriteState>(find.byType(PetSprite));
    expect(shown.shown?.name, pack.animFor(PetStateName.idle).name);
    final initialFrame = shown.frame;
    await tester.pump(Duration(milliseconds: pack.animFor(PetStateName.idle).frames.first.ms + 20));
    expect(shown.frame, isNot(initialFrame));
    expect(tester.takeException(), isNull);
    final out = Platform.environment['OWNER_DEFAULT_PET_SCREENSHOTS'];
    if (out != null) {
      final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(capture));
      await tester.runAsync(() async {
        final image = await boundary.toImage(pixelRatio: 2);
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        Directory(out).createSync(recursive: true);
        File('$out/owner-default-${use3d ? '3d' : 'original'}-small-chat.png').writeAsBytesSync(bytes!.buffer.asUint8List());
        image.dispose();
      });
    }
    await tester.pumpWidget(const SizedBox.shrink());
  }, skip: privatePath == null || (use3d && private3dPath == null));
  }
}
