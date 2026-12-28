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
      final task = (await listMuseTasks(client, chatSessionId: env['ZY_TEST_CHAT']!)).single;
      expect(task.control?.mode, 'analysis');
      final b = task.browser!;
      expect(b.state, 'waiting_user');
      await tester.pumpWidget(
        testApp(
          Scaffold(
            body: MuseTaskCard(taskId: task.taskId, session: task.workSessionId!, control: true, task: task),
          ),
          overrides: [
            activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          ],
        ),
      );
      await tester.pump();
      expect(find.textContaining(b.label), findsOneWidget);
      final viewer = tester.widget<OutlinedButton>(find.byKey(const ValueKey('muse-open-browser')));
      expect(viewer.onPressed, isNotNull);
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
