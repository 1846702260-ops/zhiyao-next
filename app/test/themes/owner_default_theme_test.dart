import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:dsh_app/state/appearance_state.dart';
import 'package:dsh_app/themes/theme_library.dart';
import 'package:dsh_app/themes/theme_pack_validator.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

Uint8List fixture([String name = 'Owner Fixture']) {
  final bytes = utf8.encode(jsonEncode({
    'schema': 1, 'id': 'owner-fixture', 'name': name,
    'palette': {'seed': '#315B83'},
  }));
  return Uint8List.fromList(ZipEncoder().encode(Archive()
    ..addFile(ArchiveFile('theme.json', bytes.length, bytes))));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory root;
  late ThemeLibrary library;
  late int reads;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    root = await Directory.systemTemp.createTemp('theme-test-');
    library = ThemeLibrary(() async => root);
    reads = 0;
  });
  tearDown(() async => root.delete(recursive: true));

  ProviderContainer container(Uint8List data) {
    final c = ProviderContainer(overrides: [
      themeLibraryProvider.overrideWithValue(library),
      ownerDefaultThemeAssetProvider.overrideWithValue(() async {
        reads++;
        return ByteData.sublistView(data);
      }),
    ]);
    addTearDown(c.dispose);
    return c;
  }

  Future<AppearanceSettings> loaded(ProviderContainer c) async {
    for (var i = 0; i < 300; i++) {
      final state = c.read(appearanceProvider);
      if (state.loaded) return state;
      await Future<void>.delayed(const Duration(milliseconds: 20));
    }
    throw StateError('appearance loading timed out');
  }

  test('fresh installation uses actual archive, restart avoids rereading and explicit reset persists', () async {
    final c = container(fixture());
    expect((await loaded(c)).themePackId, 'user-owner-fixture');
    expect((await library.load('user-owner-fixture')).name, 'Owner Fixture');
    expect(reads, 1);
    final restart = container(fixture('Other'));
    expect((await loaded(restart)).themePackId, 'user-owner-fixture');
    expect(reads, 1);
    await restart.read(appearanceProvider.notifier).selectThemePack(null);
    expect((await loaded(container(fixture()))).themePackId, isNull);
    expect(reads, 1);
  });

  test('legacy default or preset and existing explicit selection preserved', () async {
    SharedPreferences.setMockInitialValues({'onboarding_welcome_seen': true});
    expect((await loaded(container(fixture()))).themePackId, isNull);
    SharedPreferences.setMockInitialValues({'appearance.theme_pack': 'paper'});
    expect((await loaded(container(fixture()))).themePackId, 'paper');
    SharedPreferences.setMockInitialValues({'appearance.preset': 'daiqing'});
    expect((await loaded(container(fixture()))).presetId, 'daiqing');
    expect(reads, 0);
  });

  test('existing locally edited same-id theme survives', () async {
    final file = await File('${root.path}/seed.zip').writeAsBytes(fixture('Edited'));
    await library.install(file);
    expect((await loaded(container(fixture()))).themePackId, 'user-owner-fixture');
    expect((await library.load('user-owner-fixture')).name, 'Edited');
  });

  test('inert/corrupt assets safely fall back, user choice made while loading wins', () async {
    expect((await loaded(container(Uint8List.fromList([1, 2, 3])))).themePackId, isNull);
    expect((await loaded(container(Uint8List.fromList([80, 75, 3, 4, 0])))).themePackId, isNull);
    final c = container(fixture());
    await c.read(appearanceProvider.notifier).selectThemePack('paper');
    expect(c.read(appearanceProvider).themePackId, 'paper');
  });

  final privateFixture = Platform.environment['DSH_PRIVATE_THEME_TEST_ZIP'];
  if (privateFixture != null) {
    test('private owner archive passes native validation and library first load', () async {
      final bytes = await File(privateFixture).readAsBytes();
      final timer = Stopwatch()..start();
      final parsed = ThemePackValidator.validateArchive(bytes);
      final c = container(bytes);
      expect((await loaded(c)).themePackId, 'user-${parsed.pack.id}');
      final id = c.read(appearanceProvider).themePackId!;
      final pack = await library.load(id);
      expect(pack.referencedFonts.length, parsed.pack.referencedFonts.length);
      expect(pack.referencedImages.length, parsed.pack.referencedImages.length);
      // Ignore local actual metadata; output timing only.
      // ignore: avoid_print
      print('actual private archive fully validated and installed in ${timer.elapsedMilliseconds}ms');
    });
  }
}
