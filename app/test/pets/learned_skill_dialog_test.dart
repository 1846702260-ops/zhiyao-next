import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/pets/pet_hub_identity.dart';
import 'package:dsh_app/ui/pets/pet_hub_data.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import '../support/test_fonts.dart';
import 'pet_hub_test.dart' show waitUntil, reveal;

void main() {
  setUpAll(loadTestFonts);
  for (final size in [const Size(319, 568), const Size(430, 932)]) {
    testWidgets('native learned skill management, separate quota and precise CAS $size', (t) async {
      usePhoneView(t);
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = size;
      final original = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = original);
      final host = (await t.runAsync(FakeDsh.start))!;
      var item = <String, Object?>{
        'id': 'sk-native-synthetic',
        'name': '安全文件核验',
        'status': 'candidate',
        'version': 1,
        'revision': 'a' * 64,
        'source': 'native-learned',
        'workspaceId': 'synthetic',
        'guide': '按当前权限写入并核对后交付',
        'sourcePolicyIds': ['policy-native-1'],
        'support': 2,
        'trialsAttempted': 0,
        'trialsPassed': 0,
        'reusable': true,
        'hasPrevious': false,
      };
      var gets = 0, posts = 0;
      host.customOwnerHttp = (r) async {
        if (r.uri.path != '/dsh-go/v1/zy/skill-learning') return false;
        Map<String, Object?> body;
        if (r.method == 'GET') {
          gets++;
          body = {
            'v': 1,
            'ok': true,
            'total': 1,
            'runtime': {
              'state': 'ready',
              'limits': {'maxCalls': 24, 'maxTokens': 300000},
              'physicalRequests': 3,
              'reservedTokens': 12000,
              'reportedTokens': 1400,
              'unknownUsage': 1,
            },
            'items': [item],
          };
        } else {
          posts++;
          final data = hubMap(jsonDecode(await utf8.decoder.bind(r).join()));
          if (data['action'] != 'archive' ||
              data['confirm'] != true ||
              data['id'] != item['id'] ||
              data['expectedRevision'] != item['revision']) {
            r.response.statusCode = 409;
            await r.response.close();
            return true;
          }
          item = {...item, 'status': 'archived', 'revision': 'b' * 64, 'reusable': false};
          body = {'v': 1, 'ok': true, 'item': item};
        }
        r.response.headers.contentType = ContentType.json;
        r.response.write(jsonEncode(body));
        await r.response.close();
        return true;
      };
      final client = (await t.runAsync(() async {
        final c = DshConnection(host.baseUri);
        await c.login(FakeDsh.token);
        final d = DshClient(c);
        await d.mux.ready();
        return d;
      }))!;
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () => showDialog<void>(
                  context: context,
                  builder: (_) => LearnedSkillDialog(host: PetHubHost(client), stillCurrent: () => true),
                ),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      );
      await t.tap(find.text('open'));
      await t.pump();
      await waitUntil(t, () => find.text('安全文件核验').evaluate().isNotEmpty);
      expect(gets, 1);
      expect(posts, 0);
      expect(find.textContaining('3/24'), findsOneWidget);
      expect(find.textContaining('1400'), findsOneWidget);
      await reveal(t, find.text('安全文件核验'));
      await t.tap(find.text('安全文件核验'));
      await t.pumpAndSettle();
      await reveal(t, find.text('停用'));
      await t.tap(find.text('停用'));
      await t.pumpAndSettle();
      expect(posts, 0);
      await t.tap(find.text('确认'));
      await t.pump();
      await waitUntil(t, () => find.textContaining('已停用').evaluate().isNotEmpty);
      expect(posts, 1);
      expect(gets, 2);
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
      await t.runAsync(() async {
        await client.close();
        await host.close();
      });
    });
  }
}
