import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:dsh_app/state/artifact_files.dart';
import 'package:dsh_app/state/artifacts.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/chat/artifact_preview.dart';
import 'package:dsh_app/ui/companion/muse_deliverables.dart';
import 'package:dsh_app/ui/companion/muse_prepared_card.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../pets/pet_hub_test.dart' show waitUntil;

import '../chat/support/harness.dart';

const chat = 'chat-main', work = 'work-readback', report = 'native-assistant-message-id';
Map<String, dynamic> file({
  String path = 'review-plan.md',
  int bytes = 499,
  String? sha,
  String source = 'preparation-verified',
}) => {'path': path, 'bytes': bytes, 'sha256': sha ?? 'a' * 64, 'source': source};
Map<String, dynamic> dto() => {
  'taskId': 'muse-preparation',
  'requestId': 'request-preparation-1',
  'goal': '合成准备',
  'status': 'completed',
  'chat': {'sessionId': chat, 'scope': 'zy-life'},
  'work': {'sessionId': work, 'created': true, 'link': 'dsh-work://session/$work'},
  'workSessionId': work,
  'reportMessageId': report,
  'reportSeq': 29,
  'reportState': 'model-delivered',
  'native': {'turn': 1, 'endSeq': 14, 'running': false},
  'stateSeq': 6,
  'preparedDeliverables': [file()],
  'preparationDeliveryState': 'verified',
};
SessionLogEvent reply(String id, int seq, {bool interrupted = false}) => SessionLogEvent.fromJson({
  'seq': seq,
  'time': 1798600000000,
  'type': 'assistant/message',
  'data': {
    'turn': 3,
    'step': 2,
    'interrupted': interrupted,
    'message': {
      'id': id,
      'role': 'assistant',
      'source': {'kind': 'model'},
      'content': [
        {'type': 'text', 'text': '合成成果已核实'},
      ],
    },
  },
});
void main() {
  setUpAll(loadTestFonts);
  test('separate authenticated prep proof, never native present', () {
    final t = decodeMuseTask(dto());
    expect(t.deliverables, isEmpty);
    expect(t.preparation!.files.single.artifact(1).origin, ArtifactOrigin.written);
    expect(t.preparation!.files.single.artifact(1).presentedBytes, 499);
    expect(t.preparation!.files.single.artifact(1).presentedSha256, 'a' * 64);
    for (final state in ['none', 'revoked', 'unverified', 'unknown']) {
      expect(decodeMuseTask({...dto(), 'preparationDeliveryState': state}).preparation, isNull);
    }
  });
  test('bad path/hash/source or work/owner scope cannot create a card', () {
    for (final f in [
      file(path: '../secret'),
      file(path: '/etc/passwd'),
      file(path: 'file:%2f'),
      file(path: 'other.zysurface'),
      file(bytes: 262145),
      file(bytes: -1),
      file(sha: 'bad'),
      file(source: 'native-present'),
    ]) {
      expect(
        decodeMuseTask({
          ...dto(),
          'preparedDeliverables': [f],
        }).preparation,
        isNull,
      );
    }
    expect(
      decodeMuseTask({
        ...dto(),
        'preparedDeliverables': [file(), file()],
      }).preparation,
      isNull,
    );
    expect(decodeMuseTask({...dto(), 'workSessionId': 'other'}).preparation, isNull);
    expect(
      decodeMuseTask({
        ...dto(),
        'chat': {'sessionId': chat, 'scope': 'other'},
      }).preparation,
      isNull,
    );
    expect(decodeMuseTask({...dto(), 'status': 'failed'}).preparation, isNull);
    expect(decodeMuseTask({...dto(), 'reportState': 'native-summary'}).preparation, isNull);
  });
  test('requires original real native assistant id+seq not last visible bubble', () {
    final task = decodeMuseTask(dto());
    const items = [
      AssistantChatItem(id: 'a29', rowKey: 'm3.2', seq: 29, text: 'old', reasoning: ''),
      AssistantChatItem(id: 'a40', seq: 40, text: 'new', reasoning: ''),
    ];
    Map<String, List<MuseTask>> groups(
      Iterable<SessionLogEvent> events, {
      Set<String>? visible,
      Iterable<MuseTask>? tasks,
    }) => musePreparedGroups(
      chatId: chat,
      items: items,
      tasks: tasks ?? [task],
      events: events,
      visible: visible ?? {'a:m3.2', 'a:a40'},
    );
    expect(groups([reply(report, 29), reply('new', 40)]).keys, ['a:m3.2']);
    expect(groups([reply('other', 29)]), isEmpty);
    expect(groups([reply(report, 40)]), isEmpty);
    expect(groups([reply(report, 29, interrupted: true)]), isEmpty);
    expect(groups([reply(report, 29)], visible: {'a:a40'}), isEmpty);
    expect(groups([reply(report, 29)], tasks: [task, task]).values.single, hasLength(1));
  });
  test('same stateSeq does not authorize revoked or replaced artifact', () {
    final t = decodeMuseTask(dto()), f = t.preparation!.files.single;
    expect(samePreparedFile(t, decodeMuseTask(dto()), f), isTrue);
    for (final update in [
      {'preparationDeliveryState': 'revoked', 'preparedDeliverables': []},
      {
        'preparedDeliverables': [file(sha: 'b' * 64)],
      },
      {'reportMessageId': 'different'},
      {'reportSeq': 30},
      {'requestId': 'request-preparation-other'},
      {
        'work': {'sessionId': 'other', 'created': true, 'link': 'dsh-work://session/other'},
        'workSessionId': 'other',
      },
    ]) {
      expect(samePreparedFile(t, decodeMuseTask({...dto(), ...update}), f), isFalse);
    }
  });
  for (final width in [319.0, 390.0, 430.0]) {
    for (final brightness in Brightness.values) {
      testWidgets('prepared card at $width ${brightness.name}, revoked no card', (tester) async {
        usePhoneView(tester);
        tester.view.physicalSize = Size(width * 2, 1136);
        tester.platformDispatcher.platformBrightnessTestValue = brightness;
        addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
        final t = decodeMuseTask(dto());
        await tester.pumpWidget(testApp(Scaffold(body: MusePreparedCard(task: t))));
        await pumpFrames(tester);
        expect(find.text('主动准备成果 · 已核实'), findsOneWidget);
        expect(find.text('review-plan.md'), findsOneWidget);
        expect(find.textContaining('交付了'), findsNothing);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(
          testApp(
            Scaffold(body: MusePreparedCard(task: decodeMuseTask({...dto(), 'preparationDeliveryState': 'revoked'}))),
          ),
        );
        await pumpFrames(tester);
        expect(find.text('review-plan.md'), findsNothing);
      });
    }
  }
  final actual = Platform.environment['A2_PREPARED_NATIVE_FIXTURE'];
  if (actual != null) {
    final native = jsonDecode(File(actual).readAsStringSync()) as Map<String, dynamic>;
    final verified = native['verified'] as Map<String, dynamic>;
    final revoked = native['revoked'] as Map<String, dynamic>;
    final preparedTask = decodeMuseTask(verified);
    final preparedFile = preparedTask.preparation!.files.single;
    final rawBytes = File('${File(actual).parent.path}/prepared-native-byte-identical-fixture.md').readAsBytesSync();
    test('full actual native GET and actual durable assistant event bind exact report', () {
      final event = SessionLogEvent.fromJson(native['assistantEvent']);
      final transcript = ChatTranscript()..apply(event);
      final row = transcript.items.whereType<AssistantChatItem>().single;
      expect(preparedTask.preparation, isNotNull);
      expect(preparedFile.bytes, rawBytes.length);
      expect(preparedFile.sha, sha256.convert(rawBytes).toString());
      expect(preparedTask.deliverables, isEmpty);
      final anchor = 'a:${row.rowKey ?? row.id}';
      expect(
        musePreparedGroups(
          chatId: preparedTask.chatSessionId,
          items: transcript.items,
          tasks: [preparedTask],
          visible: {anchor},
          events: [event],
        ).keys,
        [anchor],
      );
      for (final key in ['modified', 'expired', 'revoked']) {
        final next = decodeMuseTask(native[key] as Map<String, dynamic>);
        expect(next.stateSeq, preparedTask.stateSeq);
        expect(next.preparation, isNull);
        expect(samePreparedFile(preparedTask, next, preparedFile), isFalse);
      }
    });
    for (final mode in ['verified', 'revoked-before', 'revoked-after', 'same-size-wrong-bytes']) {
      testWidgets('exact scoped HTTP and bytes replay from real native capture: $mode', (tester) async {
        usePhoneView(tester);
        final previous = HttpOverrides.current;
        HttpOverrides.global = CompanionOfflineHttpOverrides();
        final host = (await tester.runAsync(FakeDsh.start))!;
        final cache = (await tester.runAsync(() => Directory.systemTemp.createTemp('a2-prepared-card-')))!;
        var exactReads = 0, binaryReads = 0, textReads = 0;
        final foreignErrors = <String>[];
        final scope = preparedTask.chatScope!;
        final session = preparedTask.workSessionId!;
        final path = preparedFile.path;
        final content = List<int>.from(rawBytes);
        if (mode == 'same-size-wrong-bytes') content[0] = content[0] ^ 1;
        host.customOwnerHttp = (r) async {
          if (r.uri.path == '/dsh-go/v1/muse/tasks') {
            // The backend preserves the child's zy-life scope while allowing
            // precisely the bound main Chat list query.
            r.response.headers.contentType = ContentType.json;
            r.response.write(
              jsonEncode({
                'v': 1,
                'tasks': [verified],
              }),
            );
            await r.response.close();
            return true;
          }
          if (r.uri.path != '/dsh-go/v1/muse/tasks/${preparedTask.taskId}') return false;
          exactReads++;
          if (r.uri.queryParameters['chatSessionId'] != preparedTask.chatSessionId ||
              r.uri.queryParameters['scope'] != scope)
            foreignErrors.add('wrong exact scope');
          final value = mode == 'revoked-before' || mode == 'revoked-after' && exactReads > 1 ? revoked : verified;
          r.response.headers.contentType = ContentType.json;
          r.response.write(jsonEncode({'v': 1, 'task': value}));
          await r.response.close();
          return true;
        };
        Map<String, Object?> stat(Map<String, Object?> args) {
          if (args['workspaceFileScopeId'] != session || (args['path'] != path && args['path'] != '/workspace/$path')) {
            foreignErrors.add('wrong Work scope/path');
          }
          return {'absolutePath': '/workspace/$path', 'version': 'replayed-exact-native', 'bytes': content.length};
        }

        host.handlers['workspaceFiles/stat'] = (args) => {'ok': true, 'value': stat(args)};
        host.handlers['workspaceFiles/readBytes'] = (args) {
          binaryReads++;
          return {
            'ok': true,
            'value': {...stat(args), 'offset': 0, 'data': content, 'eof': true},
          };
        };
        host.handlers['workspaceFiles/read'] = (args) {
          textReads++;
          return {
            'ok': false,
            'error': {'code': 'unexpected'},
          };
        };
        final client = (await tester.runAsync(() async {
          final conn = DshConnection(host.baseUri);
          await conn.login(FakeDsh.token);
          return DshClient(conn);
        }))!;
        final conn = HostConnection(client: client, isLocal: false, label: 'synth-native-replay', hostId: 'fixture');
        final files = ArtifactFiles(connection: conn, channel: const FilesChannel(), cacheRoot: () async => cache);
        try {
          final listed = await tester.runAsync(
            () => listMuseTaskSnapshot(
              client,
              chatSessionId: preparedTask.chatSessionId,
              scope: preparedTask.chatSessionId,
              limit: 50,
            ),
          );
          expect(listed!.tasks.single.preparation, isNotNull);
          await tester.pumpWidget(
            testApp(
              Scaffold(body: MusePreparedCard(task: preparedTask)),
              overrides: [
                artifactFilesProvider.overrideWithValue(files),
                activeConnectionProvider.overrideWithValue(AsyncData(conn)),
              ],
            ),
          );
          await tester.pump();
          await tester.tap(find.text(path));
          await tester.pump();
          if (mode == 'verified') {
            await waitUntil(
              tester,
              () => find.byType(ArtifactPreviewPage).evaluate().isNotEmpty,
              label: 'authorized actual file preview',
            );
            await waitUntil(
              tester,
              () => find.textContaining('旧截图整理与检索方案', findRichText: true).evaluate().isNotEmpty,
              label: 'actual hash-bound Markdown bytes rendered',
            );
            expect(exactReads, greaterThanOrEqualTo(2));
            expect(binaryReads, greaterThanOrEqualTo(1));
            expect(textReads, 0, reason: 'never issue unhashed text page read');
          } else {
            await waitUntil(
              tester,
              () => find.textContaining('暂时无法打开').evaluate().isNotEmpty,
              label: 'blocked stale/mutated proof',
            );
            expect(find.byType(ArtifactPreviewPage), findsNothing);
            if (mode == 'revoked-before')
              expect(binaryReads, 0);
            else
              expect(binaryReads, 1);
            if (mode == 'revoked-after') expect(exactReads, 2);
          }
          expect(foreignErrors, isEmpty);
          expect(tester.takeException(), isNull);
        } finally {
          await tester.pumpWidget(const SizedBox.shrink());
          await tester.runAsync(() async {
            await client.close();
            await host.close();
            await cache.delete(recursive: true);
          });
          HttpOverrides.global = previous;
        }
      });
    }
  }
}
