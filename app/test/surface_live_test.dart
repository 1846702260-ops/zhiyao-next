// Opt-in replay of a private isolated Work export, never construct model output here.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/artifact_files.dart';
import 'package:dsh_app/state/artifacts.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/ui/companion/surface_link.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Host extends ActiveHostController {
  @override
  HostRef build() => HostRef.local;
}

class _NetworkBinding extends AutomatedTestWidgetsFlutterBinding {
  @override
  bool get overrideHttpClient => false;
}

void main() {
  final dir = Platform.environment['ZY_SURFACE_EXPORT'];
  if (dir == null) return;
  final base = Platform.environment['ZY_SURFACE_BASE'];
  if (base != null) _NetworkBinding();
  const host = '["local","local"]';
  for (int i = 1; i <= 3; i++) {
    final export = File('$dir/case$i.json');
    if (!export.existsSync()) continue;
    testWidgets('verified original Chat link $i', (tester) async {
      final data = jsonDecode(export.readAsStringSync());
      final task = decodeMuseTask(data['task']);
      expect(task.deliveredMessageId, data['reply']['data']['message']['id']);
      expect(task.surfaceReplySeq, data['reply']['seq']);
      final item = AssistantChatItem(
        id: 'a${task.surfaceReplySeq}',
        text: data['reply']['data']['message']['content'].last['text'],
        reasoning: '',
        seq: data['reply']['seq'],
      );
      expect(surfaceReplies('other', [task], [item]), isEmpty);
      final linked = surfaceReplies(task.chatSessionId, [task], [item])['a:${item.id}']!;
      final proof = linked.surfaces.single;
      final cache = Directory(dir);
      final original = File('$dir/home/work/${proof.path}').readAsBytesSync();
      expect(original, base64Decode(data['bytes']));
      if (base != null) {
        await tester.runAsync(() async {
          final conn = DshConnection(Uri.parse(base));
          await conn.login(Platform.environment['ZY_SURFACE_LOGIN']!);
          final client = DshClient(conn);
          try {
            final live = (await listMuseTasks(
              client,
              chatSessionId: task.chatSessionId,
            )).singleWhere((t) => t.taskId == task.taskId);
            expect(live.surfaceReplySeq, task.surfaceReplySeq);
            final files = ArtifactFiles(
              connection: HostConnection(client: client, isLocal: true),
              channel: const FilesChannel(),
              cacheRoot: () async => cache,
            );
            final snapshot = await files.surfaceSnapshot(
              host,
              live.workSessionId!,
              live.taskId,
              live.surfaces.single.path,
              live.surfaces.single,
            );
            expect(snapshot.bytes, original);
          } finally {
            await client.close();
          }
        });
      }
      SharedPreferences.setMockInitialValues({});
      tester.view.physicalSize = const Size(410, 880);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final boundary = GlobalKey();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            activeHostProvider.overrideWith(_Host.new),
            artifactFilesProvider.overrideWithValue(
              ArtifactFiles(connection: null, channel: const FilesChannel(), cacheRoot: () async => cache),
            ),
          ],
          child: RepaintBoundary(
            key: boundary,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              home: Scaffold(
                body: SafeArea(
                  child: Column(
                    children: [
                      Text(data['reply']['data']['message']['content'].last['text']),
                      SurfaceLink(task: linked, proof: proof, hostKey: host),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      Future<void> capture(String name) async {
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          final image = await (boundary.currentContext!.findRenderObject() as RenderRepaintBoundary).toImage(
            pixelRatio: 2,
          );
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$dir/$i-$name.png').writeAsBytesSync(png!.buffer.asUint8List());
          image.dispose();
        });
      }

      Future<void> open() async {
        await tester.tap(find.text(proof.path));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
        for (int k = 0; k < 30 && find.text('查看原件').evaluate().isEmpty; k++) {
          await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 15)));
          await tester.pump();
        }
        expect(find.text('离线 · 已缓存版本'), findsOneWidget);
      }

      await capture('chat');
      await open();
      await capture('open');
      if (i == 1) {
        expect(find.byType(FilterChip), findsNWidgets(2));
        await tester.tap(find.byType(FilterChip).first);
        await tester.pumpAndSettle();
        expect(tester.widget<FilterChip>(find.byType(FilterChip).first).selected, isFalse);
      } else {
        expect(find.text(i == 2 ? '合计 ¥300.70' : '合计 ¥127.05'), findsOneWidget);
        await tester.enterText(find.byType(TextFormField).first, '3');
        await tester.pumpAndSettle();
        expect(find.textContaining(i == 2 ? '421.20' : '101.65'), findsOneWidget);
      }
      await capture('changed');
      await tester.pageBack();
      await tester.pumpAndSettle();
      await open();
      if (i == 2) expect(find.textContaining('421.20'), findsOneWidget);
      await tester.ensureVisible(find.text('重置'));
      await tester.tap(find.text('重置'));
      await tester.pumpAndSettle();
      if (i == 2) expect(find.textContaining('300.70'), findsOneWidget);
    });
  }
}
