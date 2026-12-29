import 'dart:io';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/shell/search_message_location.dart';
import 'package:dsh_app/state/chat_reveal.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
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

void main() {
  testWidgets(
    'native exact older page is read-only, then explicit Work prompt reveals exact seq; wrong ID/automatic refused',
    (t) async {
      usePhoneView(t);
      SharedPreferences.setMockInitialValues({});
      final previous = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = previous);
      final host = (await t.runAsync(FakeDsh.start))!;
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
                          mainChat: false,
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
          ],
        ),
      );
      await t.tap(find.text('Locate'));
      await t.pump();
      await waitUntil(t, () => find.byKey(const ValueKey('search-location-message-4')).evaluate().isNotEmpty);
      expect(find.text('Synthetic original target'), findsOneWidget);
      expect(calls.first['throughSeq'], 4);
      expect(scope.read(chatRevealProvider), isNull);
      await t.tap(find.byKey(const ValueKey('search-location-open')));
      await waitUntil(t, () => result == true);
      expect(scope.read(currentSessionProvider), 'manual');
      expect(scope.read(homeTabProvider), HomeTab.chat);
      expect(scope.read(chatRevealProvider)?.promptSeq, 4);
      mid = 'incorrect';
      result = null;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => result == false);
      expect(find.byKey(const ValueKey('search-location-message-4')), findsNothing);
      id = 'assigned';
      mid = 'target';
      result = null;
      final prior = calls.length;
      await t.tap(find.text('Locate'));
      await waitUntil(t, () => result == false);
      expect(calls.length, prior);
      expect(scope.read(currentSessionProvider), 'manual');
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
