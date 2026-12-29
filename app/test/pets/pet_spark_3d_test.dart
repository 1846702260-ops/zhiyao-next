import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/pets/pet_mood.dart';
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_pack_validator.dart';
import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/pets/pet_sprite.dart';
import 'package:dsh_app/ui/pets/pet_stage.dart';
import 'package:dsh_app/ui/shell/home_header.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';

const id = 'spark-3d';
final folder = PetPack.folder(id);
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    PetSheets.enabled = true;
    PetSheets.instance.clear();
    SharedPreferences.setMockInitialValues({});
  });
  tearDown(() {
    PetSheets.instance.clear();
  });

  test('actual bundled 3D pack validates native overlay and all real unique transparent frame sheets', () async {
    final raw = jsonDecode(await rootBundle.loadString('$folder/pack.json')) as Map<String, Object?>;
    final sheets = <String, Uint8List>{};
    final pack = await PetPack.load(id);
    expect(pack.id, id);
    expect(pack.pixelArt, isFalse);
    expect(pack.animations.length, 19);
    expect(pack.states.length, PetStateName.values.length);
    expect(pack.reactions.keys, containsAll(['content', 'tickle', 'tapLeft', 'tapRight', 'annoyed', 'drag', 'drop']));
    expect(overlayPackProblem(raw), isNull, reason: 'Kotlin native strict cell/scale/box contract');
    for (final a in pack.animations.values) {
      final b = await rootBundle.load('$folder/${a.sheet}');
      sheets[a.sheet] = b.buffer.asUint8List(b.offsetInBytes, b.lengthInBytes);
    }
    final validated = PetPackValidator.validateParts(raw, sheets);
    expect(validated.pack.id, id);
    expect(sheets.values.fold<int>(0, (sum, b) => sum + b.length), lessThan(4 * 1024 * 1024));
    final observed = <String, List<int>>{};
    for (final anim in pack.animations.values) {
      final codec = await ui.instantiateImageCodec(sheets[anim.sheet]!);
      final image = (await codec.getNextFrame()).image;
      codec.dispose();
      expect(image.width * image.height * 4, lessThanOrEqualTo(1152 * 384 * 4));
      final pixel = (await image.toByteData())!;
      final hashes = <int>[];
      for (final frame in anim.frames) {
        final rect = anim.sourceRect(frame.i);
        final x = rect.left.toInt(), y = rect.top.toInt();
        int offset(int col, int row) => ((y + row) * image.width + x + col) * 4;
        expect(pixel.getUint8(offset(0, 0) + 3), 0, reason: 'transparent cell corner');
        var h = 2166136261;
        for (var ry = 3; ry < anim.frameHeight; ry += 5) {
          for (var rx = 3; rx < anim.frameWidth; rx += 5) {
            h = ((h ^ pixel.getUint32(offset(rx, ry))) * 16777619) & 0xffffffff;
          }
        }
        hashes.add(h);
      }
      expect(hashes.toSet().length, greaterThanOrEqualTo(3), reason: '${anim.name} actually changes rendered pixels');
      observed[anim.name] = hashes;
      image.dispose();
    }
    expect(observed['content'], isNot(observed['tickle']));
    PetSheets.instance.pin(pack, pack.animFor(PetStateName.idle));
    for (final anim in pack.animations.values) {
      final image = await PetSheets.instance.load(pack, anim, rootBundle);
      image.dispose();
    }
    var allocated = 0, count = 0;
    for (final anim in pack.animations.values) {
      if (PetSheets.instance.peek(pack, anim) case final image?) {
        count++;
        allocated += image.width * image.height * 4;
        image.dispose();
      }
    }
    expect(count, lessThanOrEqualTo(4));
    expect(allocated, lessThanOrEqualTo(4 * 1152 * 384 * 4));
    debugPrint(
      'SPARK3D_METRICS sheets=${sheets.length} frames=${observed.values.fold<int>(0, (a, b) => a + b.length)} bytes=${sheets.values.fold<int>(0, (a, b) => a + b.length)} cached=$count decodedBytes=$allocated',
    );
  });

  testWidgets('native PetSprite plays real changing frames for all 11 states', (tester) async {
    final pack = (await tester.runAsync(() => PetPack.load(id)))!;
    final selected = ValueNotifier(PetStateName.idle);
    addTearDown(selected.dispose);
    await tester.runAsync(() async {
      final a = pack.animFor(PetStateName.idle);
      final image = await PetSheets.instance.load(pack, a, rootBundle);
      image.dispose();
    });
    await tester.pumpWidget(
      testApp(
        Center(
          child: ValueListenableBuilder(
            valueListenable: selected,
            builder: (context, state, _) => PetSprite(
              pack: pack,
              anim: pack.animFor(state),
              scale: petScale(pack, PetSize.custom, 2, customHeight: 54),
            ),
          ),
        ),
      ),
    );
    for (final v in PetStateName.values) {
      selected.value = v;
      await tester.pump();
      await tester.runAsync(() async {
        final image = await PetSheets.instance.load(pack, pack.animFor(v), rootBundle);
        image.dispose();
        await Future<void>.delayed(const Duration(milliseconds: 35));
      });
      await tester.pump(const Duration(milliseconds: 20));
      final sprite = tester.state<PetSpriteState>(find.byType(PetSprite));
      expect(sprite.shown?.name, pack.animFor(v).name, reason: v.name);
      final frame = sprite.frame;
      await tester.pump(const Duration(milliseconds: 240));
      expect(sprite.frame, isNot(frame), reason: 'native animation advances');
    }
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('180% actual new pack fits the small-screen Chat header and old Spark stays selectable', (tester) async {
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(640, 1280);
    tester.view.padding = const FakeViewPadding(top: 48, bottom: 32);
    tester.view.viewPadding = const FakeViewPadding(top: 48, bottom: 32);
    addTearDown(tester.view.reset);
    final pack = (await tester.runAsync(() => PetPack.load(id)))!;
    final legacy = (await tester.runAsync(() => PetPack.load('spark')))!;
    await tester.runAsync(() async {
      for (final p in [pack, legacy]) {
        final image = await PetSheets.instance.load(p, p.animFor(PetStateName.idle), rootBundle);
        image.dispose();
      }
    });
    final drawer = ValueNotifier((CompanionDrawerAction.newChat, 0));
    addTearDown(drawer.dispose);
    final capture = GlobalKey();
    await tester.pumpWidget(
      testApp(
        RepaintBoundary(
          key: capture,
          child: Consumer(
            builder: (context, ref, _) => HomeHeader(
              height: HomeHeader.measure(context, ref),
              child: Scaffold(
                body: MuseChat(onOpenLeft: () {}, onOpenRight: () {}, drawerAction: drawer),
              ),
            ),
          ),
        ),
        overrides: [
          activeConnectionProvider.overrideWithValue(const AsyncData(null)),
          petOverlayBridgeProvider.overrideWith((ref) {}),
          // Both are exact validated rootBundle packs (real assets); avoid fake-time asset I/O.
          petPackProvider.overrideWith((_, selected) async => selected == 'spark' ? legacy : pack),
          petSignalsProvider.overrideWith((ref) => PetSignals(lastInteraction: DateTime.now())),
        ],
      ),
    );
    await pumpFrames(tester, 12);
    final ctx = tester.element(find.byType(MuseChat));
    final c = ProviderScope.containerOf(ctx);
    final prefs = c.read(petPrefsProvider);
    expect(prefs.packId, id);
    expect(prefs.bodyHeight, 54);
    final sprite = find.byType(PetSprite);
    expect(sprite, findsOneWidget);
    final active = tester.widget<PetSprite>(sprite);
    expect(active.pack.id, id);
    expect(active.scale * active.pack.contentBox.height, 54);
    final body = tester.getRect(find.byKey(const ValueKey('pet-body')));
    final visibleTop = body.top + active.pack.contentBox.top * active.scale;
    expect(visibleTop, greaterThanOrEqualTo(24));
    expect(body.left, greaterThanOrEqualTo(0));
    expect(body.right, lessThanOrEqualTo(320));
    expect(tester.takeException(), isNull);
    final out = Platform.environment['SPARK3D_SCREENSHOTS'];
    if (out != null) {
      final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(capture));
      await tester.runAsync(() async {
        final img = await boundary.toImage(pixelRatio: 2);
        final b = await img.toByteData(format: ui.ImageByteFormat.png);
        Directory(out).createSync(recursive: true);
        File('$out/spark3d-small-chat.png').writeAsBytesSync(b!.buffer.asUint8List());
        img.dispose();
      });
    }
    await c.read(petPrefsProvider.notifier).setChatPack('spark');
    await pumpFrames(tester, 12);
    expect(tester.widget<PetSprite>(find.byType(PetSprite)).pack.id, 'spark');
    expect(c.read(petPrefsProvider).packId, id);
    await c.read(petPrefsProvider.notifier).setChatPack(null);
    await pumpFrames(tester, 12);
    expect(tester.widget<PetSprite>(find.byType(PetSprite)).pack.id, id);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
