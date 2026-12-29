// Measure wall time to the end of a Flutter test frame, not phone raster time.
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:dsh_app/state/surface_snapshot.dart';

import 'package:dsh_app/ui/chat/render/interactive_deliverable.dart';
import 'package:dsh_app/ui/chat/render/surface_document.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'interactive_deliverable_test.dart' show sample;

void main() {
  testWidgets('50 rows cold surface, fresh opens and edits', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final store = await SharedPreferences.getInstance();
    final input = sample(true);
    input['messages'][2]['updateDataModel']['value']['rows'] = List.generate(
      50,
      (i) => {'name': '项目$i', 'cents': 1299 + i, 'count': 1},
    );
    final bytes = utf8.encode(jsonEncode(input));
    await tester.runAsync(() async {
      final dir = await Directory.systemTemp.createTemp();
      final cache = SurfaceCache(() async => dir);
      final proof = SurfaceProof('bench.zysurface', sha256.convert(bytes).toString(), bytes.length);
      try {
        for (final cold in [true, false]) {
          final times = <int>[];
          for (var i = 0; i < 20; i++) {
            final elapsed = Stopwatch()..start();
            await cache.load(
              host: 'one',
              session: 'work',
              task: 'task$i',
              path: proof.path,
              proof: proof,
              read: cold ? () async => bytes : null,
            );
            times.add(elapsed.elapsedMicroseconds);
          }
          times.sort();
          debugPrint('cache write=$cold p50=${times[9]} p95=${times[18]} us');
        }
        final size = dir.listSync(recursive: true).whereType<File>().fold<int>(0, (n, f) => n + f.lengthSync());
        debugPrint('cache payload+metadata bytes/entry=${size / 20}');
      } finally {
        await dir.delete(recursive: true);
      }
    });
    final open = <int>[], edit = <int>[];
    for (int i = 0; i < 21; i++) {
      final watch = Stopwatch()..start();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: InteractiveDeliverable(
              key: UniqueKey(),
              document: SurfaceDocument.parse(bytes),
              revision: 'bench$i',
              store: store,
            ),
          ),
        ),
      );
      open.add(watch.elapsedMicroseconds);
      final field = find.byType(TextFormField).first;
      await tester.showKeyboard(field);
      watch.reset();
      tester.testTextInput.enterText('2');
      await tester.pump();
      edit.add(watch.elapsedMicroseconds);
      expect(find.textContaining('674.74'), findsOneWidget);
    }
    for (final samples in [open, edit]) {
      final first = samples.removeAt(0);
      samples.sort();
      debugPrint(
        'surface ${samples == open ? "open" : "edit"} us first=$first p50=${samples[9]} p95=${samples[18]} bytes=${bytes.length}',
      );
    }
  });
}
