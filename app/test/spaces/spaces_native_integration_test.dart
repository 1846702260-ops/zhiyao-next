// Opt-in exclusively to a separately launched synthetic native host. This is
// never run against a user's configured host; no real credentials/model calls.
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/spaces/space_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

class _RealHttp extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final path = Platform.environment['SPACE_NATIVE_FIXTURE'];
  test('actual native host: owner HTTP+WS, 201 creation, duplicate-safe, independent clients, CAS, history/export and restore', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final manifestFile = File(path!);
      if ((await manifestFile.stat()).mode & 0x3f != 0)
        throw StateError('fixture manifest must not be group/world-readable');
      final m = jsonDecode(await manifestFile.readAsString()) as Map;
      final base = Uri.parse(m['baseUri'] as String);
      if (m['fixture'] != 'isolated-native-space-client' ||
          base.scheme != 'http' ||
          base.host != '127.0.0.1' ||
          base.port == 3081 ||
          base.port == 3108 ||
          base.userInfo.isNotEmpty ||
          base.hasQuery ||
          base.hasFragment) {
        throw StateError('refusing non-isolated native fixture');
      }
      final cookie = DshCookie(
        name: m['cookieName'] as String,
        value: m['cookieValue'] as String,
        authority: base.authority,
      );
      DshConnection connection() => DshConnection(base, cookie: cookie);
      final first = DshClient(connection()), second = DshClient(connection());
      final a = SpacesApi(first), b = SpacesApi(second);
      String? created;
      try {
        // Connect the real native WS generation used by the original DSH app.
        await first.mux.ready(timeout: const Duration(seconds: 20));
        await second.mux.ready(timeout: const Duration(seconds: 20));
        final initial = await a.list();
        expect(initial, isNotEmpty);
        final key = newSpaceRequestId();
        final create = {
          'action': 'create',
          'requestId': key,
          'title': 'Flutter 隔离空间联测',
          'description': 'synthetic native component data',
          'blocks': [
            {'id': 'note', 'type': 'text', 'title': '笔记', 'text': '合成文字'},
            {
              'id': 'todo',
              'type': 'checklist',
              'title': '清单',
              'items': [
                {'id': 'check', 'text': '核验宿主', 'checked': false},
              ],
            },
            {'id': 'metric', 'type': 'metric', 'title': '进度', 'value': 5, 'unit': '项'},
            {
              'id': 'table',
              'type': 'table',
              'title': '表格',
              'columns': [
                {'id': 'status', 'label': '状态'},
              ],
              'rows': [
                {
                  'id': 'row',
                  'values': {'status': '通过'},
                },
              ],
            },
            {
              'id': 'chart',
              'type': 'chart',
              'title': '趋势',
              'points': [
                {'label': '初始', 'value': 1},
                {'label': '当前', 'value': 2},
              ],
            },
          ],
        };
        final raw = await first.connection.postOwnerSpaceAction(create);
        expect(raw.statusCode, 201);
        final firstRead = OwnerSpace.decode((jsonDecode(raw.text) as Map)['space']);
        created = firstRead.id;
        expect(firstRead.blocks.length, 5);
        expect((await a.action(create)).id, created);
        expect((await b.list()).where((s) => s.id == created).length, 1);
        final op = {
          'action': 'toggle',
          'spaceId': created,
          'expectedRevision': firstRead.revision,
          'requestId': newSpaceRequestId(),
          'blockId': 'todo',
          'itemId': 'check',
          'checked': true,
        };
        final changed = await b.action(op);
        expect(changed.blocks[1].items.single.checked, true);
        expect((await a.read(created)).blocks[1].items.single.checked, true);
        expect((await b.action(op)).revision, changed.revision);
        await expectLater(
          a.action({...op, 'requestId': newSpaceRequestId()}),
          throwsA(isA<SpaceException>().having((e) => e.status, 'HTTP CAS', 409)),
        );
        final unauth = DshConnection(base);
        try {
          final denied = await unauth.get(spacesRoute, followRedirects: false, maxResponseBytes: 8192);
          expect([401, 403], contains(denied.statusCode));
        } finally {
          unauth.close();
        }
        final history = await a.versions(created);
        expect(history.any((x) => x.revision == firstRead.revision), true);
        final restored = await a.action({
          'action': 'restore-version',
          'spaceId': created,
          'expectedRevision': changed.revision,
          'requestId': newSpaceRequestId(),
          'versionRevision': firstRead.revision,
        });
        expect(restored.revision, greaterThan(changed.revision));
        expect(restored.blocks[1].items.single.checked, false);
        final exported = await b.export(created);
        expect(exported.revision, restored.revision);
        expect(exported.id, created);
        expect(exported.blocks.length, 5);
        final third = DshClient(connection());
        try {
          final reopened = await SpacesApi(third).read(created);
          expect(reopened.revision, restored.revision);
          expect(reopened.blocks[1].items.single.checked, false);
        } finally {
          await third.close();
        }
        final archived = await a.action({
          'action': 'archive',
          'requestId': newSpaceRequestId(),
          'spaceId': created,
          'expectedRevision': restored.revision,
        });
        expect(archived.archived, true);
        expect((await b.read(created)).archived, true);
        final revived = await b.action({
          'action': 'restore',
          'requestId': newSpaceRequestId(),
          'spaceId': created,
          'expectedRevision': archived.revision,
        });
        expect(revived.archived, false);
        await a.action({
          'action': 'archive',
          'requestId': newSpaceRequestId(),
          'spaceId': created,
          'expectedRevision': revived.revision,
        });
        // No production data, only actual synthetic native owner host state.
      } finally {
        await first.close();
        await second.close();
      }
    }, _RealHttp());
  }, skip: path == null ? 'requires explicit isolated native Space manifest' : null);
}
