import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
// ignore: depend_on_referenced_packages
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'webkit_surface.dart';

import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../chat/support/harness.dart';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

class _BrowserBinding extends LiveTestWidgetsFlutterBinding {
  @override
  bool get overrideHttpClient => false;
}

void main() {
  final env = Platform.environment;
  if (env['ZY_TEST_TLS'] != null) _BrowserBinding();
  testWidgets('owner Chat reads live browser task and opens authenticated WSS', (tester) async {
    final base = Uri.parse(env['ZY_TEST_TLS']!);
    SecurityContext.defaultContext.setTrustedCertificatesBytes(File(env['ZY_TEST_CERT']!).readAsBytesSync());
    final context = SecurityContext()..setTrustedCertificatesBytes(File(env['ZY_TEST_CERT']!).readAsBytesSync());
    final conn = DshConnection(
      base,
      httpClient: HttpClient(context: context),
      hostHeader: env['ZY_TEST_HOST'],
    );
    await conn.login(env['ZY_TEST_LOGIN']!);
    final client = DshClient(conn);
    try {
      final live = env['ZY_PUBLIC_VIEW'] == '1';
      Future<MuseTask> latest() async {
        final deadline = DateTime.now().add(const Duration(seconds: 110));
        while (true) {
          final tasks = await listMuseTasks(client, chatSessionId: env['ZY_TEST_CHAT']!);
          if (!live || tasks.any((t) => t.browser?.readOnly == true)) return tasks.single;
          if (DateTime.now().isAfter(deadline)) throw StateError('no held browser');
          await tester.pump(const Duration(milliseconds: 600));
        }
      }

      final task = await latest();
      expect(task.control?.mode, 'analysis');
      final b = task.browser!;
      expect(b.state, live ? 'agent' : 'waiting_user');
      if (env['ZY_GTK_CAPTURE'] != null) {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
      }
      final surfaceKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: surfaceKey,
          child: testApp(
            Scaffold(
              body: MuseTaskCard(taskId: task.taskId, session: task.workSessionId!, control: true, task: task),
            ),
            overrides: [
              activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            ],
          ),
        ),
      );
      await tester.pump();
      expect(find.textContaining(b.label), findsOneWidget);
      final viewer = tester.widget<OutlinedButton>(find.byKey(const ValueKey('muse-open-browser')));
      expect(viewer.onPressed, isNotNull);
      if (env['ZY_GTK_CAPTURE'] case final String path) {
        final process = await Process.start(
          '/usr/bin/python3',
          ['test/companion/webkit_surface.py'],
          includeParentEnvironment: false,
          environment: {
            for (final k in ['DISPLAY', 'XAUTHORITY', 'HOME', 'XDG_RUNTIME_DIR', 'LANG', 'PATH'])
              if (env[k] != null) k: env[k]!,
          },
        );
        final surface = GtkSurface(process);
        WebViewPlatform.instance = surface;
        try {
          await tester.tap(find.byKey(const ValueKey('muse-open-browser')));
          for (var i = 0; i < 140 && surface.pixels.value == null; i++) {
            await tester.pump(const Duration(milliseconds: 100));
          }
          expect(surface.pixels.value, isNotNull);
          if (live) {
            debugPrint('Flutter WebKit first pixels ${DateTime.now().millisecondsSinceEpoch} ${task.taskId} ${b.id}');
          }
          await tester.pump(const Duration(milliseconds: 950));
          await tester.pump();
          expect(find.byType(CircularProgressIndicator), findsNothing);
          final boundary = surfaceKey.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 1.5);
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          await File(path).writeAsBytes(bytes!.buffer.asUint8List());
          image.dispose();
          if (live) {
            await tester.tap(find.byIcon(Icons.close));
            await tester.pumpAndSettle();
            expect(find.byKey(const ValueKey('muse-open-browser')), findsOneWidget);
            debugPrint('Flutter viewer closed ${DateTime.now().millisecondsSinceEpoch}');
            return;
          }
        } finally {
          await tester.pumpWidget(const SizedBox.shrink());
          process.kill();
        }
      }
      await tester.pumpWidget(const SizedBox.shrink());
      final page = await conn.getBounded('/dsh-go/v1/browser/screen', maxBytes: 400000);
      expect(page.statusCode, 200);
      final result = await conn.postJson('/dsh-go/v1/browser/control', {
        'action': 'ticket',
        'browserId': b.id,
        'taskId': task.taskId,
        'epoch': b.epoch,
      });
      expect(result.statusCode, 200);
      final ticket = jsonDecode(utf8.decode(result.body))['ticket'] as String;
      final ws = await conn.connectWebSocket('/dsh-go/v1/browser/live');
      ws.add(ticket);
      final header = await ws.first.timeout(const Duration(seconds: 6));
      expect(ascii.decode(header as List<int>), 'RFB 003.008\n');
      await ws.close();
    } finally {
      await client.close();
    }
  }, skip: env['ZY_TEST_TLS'] == null);
}
