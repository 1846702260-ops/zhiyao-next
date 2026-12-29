import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/state/artifacts.dart';
import 'package:dsh_app/state/artifact_files.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/surface_snapshot.dart';
import 'package:dsh_app/ui/chat/render/surface_preview.dart';
import 'package:dsh_app/ui/chat/artifact_preview.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'interactive_deliverable_test.dart' show sample;

class _Host extends ActiveHostController {
  @override
  HostRef build() => HostRef.local;
}

class _Files extends ArtifactFiles {
  _Files() : super(connection: null, channel: const FilesChannel());
  final result = Completer<SurfaceSnapshot>();
  int reads = 0;
  @override
  Future<SurfaceSnapshot> surfaceSnapshot(String host, String session, String task, String path, SurfaceProof? proof) {
    reads++;
    return result.future;
  }
}

void main() {
  test('artifact discovery and preview', () {
    expect(isArtifactPath('报价.zysurface'), isTrue);
    expect(previewModeOf('报价.zysurface', officeToPdf: true), PreviewMode.surface);
    expect(isArtifactPath('报价.zysurface.js'), isFalse);
  });
  for (final mode in ['cancel', 'disabled', 'other host', 'unsupported', 'failed']) {
    testWidgets(mode, (tester) async {
      SharedPreferences.setMockInitialValues({});
      final files = _Files();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [activeHostProvider.overrideWith(_Host.new), artifactFilesProvider.overrideWithValue(files)],
          child: MaterialApp(
            home: Scaffold(
              body: Column(
                children: [
                  const SurfaceToggle(),
                  Expanded(
                    child: SurfacePreview(
                      session: 'work',
                      path: 'file.zysurface',
                      task: 't',
                      host: mode == 'other host' ? 'wrong' : null,
                      proof: null,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      if (mode == 'other host') {
        expect(files.reads, 0);
        expect(find.text('请切回原宿主'), findsOneWidget);
        return;
      }
      if (mode == 'cancel') await tester.pumpWidget(const SizedBox());
      if (mode == 'disabled') {
        await tester.tap(find.byType(Switch));
        await tester.pump();
      }
      final doc = sample(true);
      if (mode == 'unsupported') doc['format'] = 'zy/2';
      if (mode == 'failed') {
        files.result.completeError(StateError('failed'));
      } else {
        files.result.complete((revision: 'r', bytes: utf8.encode(jsonEncode(doc)), cached: false));
      }
      await tester.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      if (mode == 'disabled' || mode == 'unsupported') {
        expect(find.text('查看原件'), findsOneWidget);
        expect(find.text('样例'), findsOneWidget);
      }
      if (mode == 'failed') expect(find.textContaining('无法读取'), findsOneWidget);
    });
  }
}
