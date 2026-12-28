import 'dart:io';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/companion/companion_home_page.dart' show CompanionDrawerAction;
import 'package:dsh_app/ui/companion/muse_chat.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';

class _Binding extends LiveTestWidgetsFlutterBinding {
  @override
  bool get overrideHttpClient => false;
}

void main() {
  final env = Platform.environment;
  final phase = env['ZY_UNIFIED_PHASE'];
  if (phase != 'submit' && phase != 'restore') return;
  _Binding();
  testWidgets('real companion receipts and Chat cards $phase', (tester) async {
    for (final name in ['dev.fluttercommunity.plus/connectivity_status', 'dsh/runtime/events']) {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(MethodChannel(name), (call) async => null);
    }
    final base = Uri.parse(env['ZY_TEST_TLS']!);
    expect(base.host, '127.0.0.1');
    SecurityContext.defaultContext.setTrustedCertificatesBytes(File(env['ZY_TEST_CERT']!).readAsBytesSync());
    final conn = DshConnection(base, hostHeader: env['ZY_TEST_HOST']);
    await conn.login(env['ZY_TEST_LOGIN']!);
    final client = DshClient(conn);
    final id = env['ZY_TEST_CHAT']!;
    expect((await client.projections(id))?.agentPreset, 'dsh-go-companion');
    final records = <int, UnknownEvent>{};
    final users = <String>{};
    final sub = client.watch(id).listen((event) {
      for (final e in event is SessionSnapshotEvent ? event.events : [if (event is SessionLogEvent) event]) {
        if (e is UserMessageEvent && e.requestId != null) users.add(e.message.id);
        if (e is UnknownEvent && e.type == taskReceiptEventType) records[e.seq] = e;
      }
    });
    addTearDown(() async {
      await sub.cancel();
      await client.close();
    });
    Future<void> until(bool Function() ok) async {
      for (var i = 0; i < 240 && !ok(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
      expect(ok(), isTrue, reason: 'users=${users.length}, receipts=${records.length}');
    }

    if (phase == 'submit') {
      for (final label in ['unifiedA', 'unifiedB']) {
        final n = records.length;
        await client.prompt(id, '合成验证，执行命令复制 fixture.txt 到 $label.txt 并读取', requestId: 'req-$label');
        await until(() => records.length > n);
      }
    }
    await until(() => records.length == 2);
    final tasks = await listMuseTasks(client, chatSessionId: id, scope: id);
    expect(tasks, hasLength(2));
    for (final task in tasks) {
      expect(users, contains(task.originChatMessageId));
      final event = records[task.receiptEventSeq]!;
      final data = (event.rawData ?? event.data) as Map;
      expect(data['chatSessionId'], id);
      expect(data['reviewId'], 'rcpt-${task.taskId}');
      expect(data['summary'], task.receipt?.summary);
      expect(task.reviewState, 'delivered');
      expect((await client.projections(task.workSessionId!))?.agentPreset, 'standard');
    }
    SharedPreferences.setMockInitialValues({'muse.chat.session.v1.["local","local"]': id});
    await tester.pumpWidget(
      testApp(
        Scaffold(
          body: MuseChat(
            onOpenLeft: () {},
            onOpenRight: () {},
            drawerAction: ValueNotifier((CompanionDrawerAction.newChat, 0)),
          ),
        ),
        overrides: [
          settingsProvider.overrideWith(() => TestSettings(const AppSettings(loaded: true))),
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          currentSessionProvider.overrideWith(() => FixedSession('project-A')),
        ],
      ),
    );
    for (var i = 0; i < 40; i++) {
      await tester.pump(const Duration(milliseconds: 150));
      if (find.byKey(const ValueKey('muse-open-work')).evaluate().length == 2 &&
          (await SharedPreferences.getInstance()).getString('muse.work.anchors.v1.["local","local"]|$id') != null) {
        break;
      }
    }
    for (final t in tasks) {
      expect(find.byKey(ValueKey('T${t.taskId}')), findsOneWidget);
      expect(find.text(t.receipt!.summary!), findsOneWidget);
    }
    expect(find.byKey(const ValueKey('muse-open-work')), findsNWidgets(2));
    final prefs = await SharedPreferences.getInstance();
    final anchors = prefs.getString('muse.work.anchors.v1.["local","local"]|$id');
    for (final t in tasks) {
      expect(anchors, contains('u:${t.originChatMessageId}'));
    }
    await tester.pumpWidget(const SizedBox.shrink());
  }, timeout: const Timeout(Duration(seconds: 90)));
}
