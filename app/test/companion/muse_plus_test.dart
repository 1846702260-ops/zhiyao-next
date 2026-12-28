import 'package:dsh_app/ui/companion/muse_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:photo_manager/photo_manager.dart';

void main() {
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
