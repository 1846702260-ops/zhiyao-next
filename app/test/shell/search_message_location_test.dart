import 'dart:io';
import 'dart:convert';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/shell/search_message_location.dart';
import 'package:dsh_app/ui/companion/muse_tasks.dart';
import 'package:dsh_app/state/chat_reveal.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/workspaces_state.dart';
import 'package:dsh_app/runtime/runtime_state.dart';

import 'golden_harness.dart' show FakeRuntime, runningStatus;

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import '../pets/pet_hub_test.dart' show waitUntil;

Map<String, Object?> message(String id, int seq, {String kind = 'user'}) => {
  'type': 'event',
  'event': {
    'type': 'user/message',
    'seq': seq,
    'time': 1798540000000 + seq,
    'data': {
      'id': id,
      'role': 'user',
      'source': {'kind': kind},
      'content': [
        {'type': 'text', 'text': 'Synthetic original $id'},
      ],
    },
  },
};

class _FixtureWorkspace extends WorkspacesController {
  @override
  WorkspacesState build() => const WorkspacesState(status: WorkspacesStatus.ready);
}

void main() {
  test('actual isolated native rc4 history yields exact source message by seq and id', () async {
    final previous = HttpOverrides.current;
    HttpOverrides.global = CompanionOfflineHttpOverrides();
    addTearDown(() => HttpOverrides.global = previous);
    final launch = Platform.environment['PET_HUB_LAUNCH_URL']!;
    expect(Uri.parse(launch).host, '127.0.0.1');
    final fixture = jsonDecode(Platform.environment['PET_HUB_FIXTURE_JSON']!) as Map;
    final client = await DshClient.connect(launchUrl: launch);
    try {
      final task = await readMuseTask(client, fixture['taskId'] as String);
      final work = task.workSessionId!;
      final rows = await client.rpc.call('session/events', {
        'request': {
          'address': {'kind': 'session', 'sessionId': work},
          'maxMessages': 20,
        },
      });
      final records = (rows as Map)['records'] as List;
      final source = records
          .map((r) => SessionLogEvent.fromJson((r as Map)['event']))
          .whereType<AssistantMessageEvent>()
          .last;
      final result = await readSearchMessageLocation(
        client,
        sessionId: work,
        seq: source.seq,
        messageId: source.message.id,
      );
      expect(result.seq, source.seq);
      expect(result.message.text, source.message.text);
      expect(result.message.id, source.message.id);
      await expectLater(
        readSearchMessageLocation(client, sessionId: work, seq: source.seq, messageId: 'wrong-id'),
        throwsFormatException,
      );
    } finally {
      await client.close();
    }
  }, skip: Platform.environment['PET_HUB_LAUNCH_URL'] == null);

  testWidgets(
    'native exact older page is read-only, then explicit Work prompt reveals exact seq; wrong ID/automatic refused',
    (t) async {
      usePhoneView(t);
      SharedPreferences.setMockInitialValues({});
      final previous = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = previous);
      final host = (await t.runAsync(FakeDsh.start))!;
      String bound = 'main';
      int revision = 1;
      host.customOwnerHttp = (req) async {
        if (req.uri.path != '/dsh-go/v1/zy/main-chat') return false;
        expect(req.method, 'GET');
        req.response.headers.contentType = ContentType.json;
        req.response.write(
          jsonEncode({
            'v': 1,
            'ok': true,
            'mainChat': {
              'scopeId': 'fixture-scope',
              'revision': revision,
              'status': 'bound',
              'sessionId': bound,
              'candidates': [],
              'pendingCreate': false,
            },
          }),
        );
        await req.response.close();
        return true;
      };
      final calls = <Map<String, Object?>>[];
      host.handlers['session/list'] = (_) => {
        'ok': true,
        'value': {
          'items': [
            for (final id in ['manual', 'assigned'])
              {
                'sessionId': id,
                'updatedAt': 1798540000000,
                'running': false,
                'blank': false,
                'projections': {
                  'asOfSeq': 10,
                  'values': {'title': id, 'agentPreset': 'standard', 'workSource': id == 'manual' ? 'owner' : 'zhiyao'},
                },
              },
          ],
        },
      };
      host.handlers['session/page'] = (args) {
        calls.add(Map<String, Object?>.from(args['request'] as Map));
        return {
          'ok': true,
          'value': {
            'records': [message('previous', 3), message('target', 4)],
            'hasMore': true,
          },
        };
      };
      final client = (await t.runAsync(() async {
        final connection = DshConnection(host.baseUri);
        await connection.login(FakeDsh.token);
        final c = DshClient(connection);
        await c.mux.ready();
        return c;
      }))!;
      late WidgetRef scope;
      bool? result;
      String id = 'manual', mid = 'target';
      bool main = false, archived = false;
      await t.pumpWidget(
        testApp(
          Consumer(
            builder: (context, ref, _) {
              scope = ref;
              return Scaffold(
                body: Column(
                  children: [
                    ElevatedButton(
                      onPressed: () async {
                        result = await openSearchMessageLocation(
                          context,
                          ref,
                          sessionId: id,
                          seq: 4,
                          messageId: mid,
                          mainChat: main,
                          archived: archived,
                          expectedHost: ref.read(activeHostProvider),
                          expectedClient: client,
                        );
                      },
                      child: const Text('Locate'),
                    ),
                  ],
                ),
              );
            },
          ),
          overrides: [
            activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            localRuntimeProvider.overrideWith(
              () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
            ),
            workspacesProvider.overrideWith(_FixtureWorkspace.new),
          ],
        ),
      );
      await t.tap(find.text('Locate'));
      await t.pump();
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-message-4')).evaluate().isNotEmpty);
      expect(find.text('Synthetic original target'), findsOneWidget);
      expect(calls.first['throughSeq'], 4);
      expect(scope.read(chatRevealProvider), isNull);
      await t.pump(const Duration(milliseconds: 400));
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-open')).hitTestable().evaluate().isNotEmpty);
      await t.tap(find.byKey(const ValueKey('search-location-open')).hitTestable());
      await waitUntil(t, () => result == true);
      await t.pump(const Duration(milliseconds: 400));
      expect(scope.read(currentSessionProvider), 'manual');
      expect(scope.read(homeTabProvider), HomeTab.chat);
      expect(scope.read(chatRevealProvider)?.promptSeq, 4);
      mid = 'incorrect';
      result = null;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => result == false);
      await t.pump(const Duration(milliseconds: 400));
      expect(find.byKey(const ValueKey('search-location-message-4')), findsNothing);
      id = 'assigned';
      mid = 'target';
      result = null;
      final prior = calls.length;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => result == false);
      await t.pump(const Duration(milliseconds: 400));
      expect(calls.length, prior);
      expect(scope.read(currentSessionProvider), 'manual');
      id = 'manual';
      archived = true;
      result = null;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-message-4')).evaluate().isNotEmpty);
      await t.pump(const Duration(milliseconds: 400));
      expect(t.widget<FilledButton>(find.byKey(const ValueKey('search-location-open'))).onPressed, isNull);
      await t.tap(find.byKey(const ValueKey('search-location-close')).hitTestable());
      await waitUntil(t, () => result == false);
      await t.pump(const Duration(milliseconds: 400));
      archived = false;
      main = true;
      id = 'main';
      result = null;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-message-4')).evaluate().isNotEmpty);
      bound = 'other';
      revision++;
      await t.pump(const Duration(milliseconds: 400));
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-open')).hitTestable().evaluate().isNotEmpty);
      await t.tap(find.byKey(const ValueKey('search-location-open')).hitTestable());
      await waitUntil(t, () => result == false);
      await t.pump(const Duration(milliseconds: 400));
      expect(scope.read(currentSessionProvider), 'manual');
      expect(scope.read(homeTabProvider), HomeTab.chat);
      bound = 'main';
      revision++;
      result = null;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-message-4')).evaluate().isNotEmpty);
      await t.pump(const Duration(milliseconds: 400));
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-open')).hitTestable().evaluate().isNotEmpty);
      await t.tap(find.byKey(const ValueKey('search-location-open')).hitTestable());
      await waitUntil(t, () => result == true);
      await t.pump(const Duration(milliseconds: 400));
      expect(scope.read(currentSessionProvider), 'manual');
      expect(scope.read(homeTabProvider), HomeTab.companion);
      expect(host.rpcCalls.where((c) => ['session/create', 'session/prompt'].contains(c['method'])), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
      await t.runAsync(() async {
        await client.close();
        await host.close();
      });
      await t.pump(const Duration(seconds: 26));
    },
  );
}
