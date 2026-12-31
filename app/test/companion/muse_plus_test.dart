import 'dart:typed_data';

import 'package:dsh_app/ui/companion/muse_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:photo_manager/photo_manager.dart';

void main() {
  test('resume defers album I/O, revalidates access and keeps only unchanged thumbnails', () async {
    var lists = 0, reads = 0;
    int? modified = 1;
    final photos = RecentPhotos(
      list: (ask) async {
        expect(ask, isFalse);
        lists++;
        return modified == null ? null : [
          AssetEntity(id: 'p', typeInt: 1, width: 240, height: 240, modifiedDateSecond: modified),
        ];
      },
      read: (_) async => Uint8List.fromList([++reads]),
    );
    Future<int> open() async => (await photos.thumbnail((await photos.load())!.single))!.single;
    expect(await open(), 1);
    for (var i = 0; i < 3; i++) {
      photos.invalidateAlbum();
    }
    expect(lists, 1);
    expect(await open(), 1);
    expect(lists, 2);
    modified = 2;
    photos.invalidateAlbum();
    expect(await open(), 2);
    modified = null;
    photos.invalidateAlbum();
    expect(await photos.load(), isNull);
    modified = 2;
    photos.invalidateAlbum();
    expect(await open(), 3);
  });

  testWidgets('recent images are fetched once across selection, scrolling and reopening', (tester) async {
    var lists = 0;
    final reads = <String, int>{};
    final photos = RecentPhotos(
      list: (request) async {
        expect(request, isFalse);
        lists++;
        return List.generate(40, (i) => AssetEntity(id: 'p$i', typeInt: 1, width: 240, height: 240));
      },
      read: (asset) async {
        reads.update(asset.id, (n) => n + 1, ifAbsent: () => 1);
        return null;
      },
    );
    var selected = false;
    Widget panel() => MaterialApp(
      home: Scaffold(
        body: StatefulBuilder(
          builder: (context, setState) => Column(
            children: [
              if (selected) const SizedBox(height: 64),
              MusePlus(
                key: const ValueKey('grid'),
                photos: photos,
                onPhoto: (_) => setState(() => selected = !selected),
                onAction: (_) {},
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpWidget(panel());
    await tester.pumpAndSettle();
    for (var i = 0; i < 2; i++) {
      await tester.tap(find.byKey(const ValueKey('p0')));
      await tester.pumpAndSettle();
    }
    await tester.drag(find.byType(GridView), const Offset(0, -650));
    await tester.pumpAndSettle();
    expect(reads.length, greaterThan(8));
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(panel());
    await tester.pumpAndSettle();
    expect(lists, 1);
    expect(reads.values, everyElement(1));
  });
}
