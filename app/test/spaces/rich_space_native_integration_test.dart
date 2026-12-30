// Actual owner HTTP/WS against explicitly isolated synthetic native Host.
// Refuse any production address/port or broad credentials.
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/spaces/rich_space_api.dart';
import 'package:dsh_app/ui/spaces/space_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

class _RealHttp extends HttpOverrides {}

const source = '<h1>Travel</h1><button onclick="Space.getSnapshot().then(console.log)">Read records</button>';
final schema = {
  'collections': [
    {
      'id': 'trip',
      'label': '行程',
      'fields': [
        {'id': 'place', 'label': '地点', 'type': 'string', 'required': true},
        {'id': 'price', 'label': '预算', 'type': 'number', 'required': true},
      ],
    },
  ],
};
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final path = Platform.environment['RICH_SPACE_NATIVE_FIXTURE'];
  test('real rich owner Host: publish, permission, CAS, two WS clients, migration and rollback', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final file = File(path!);
      if ((await file.stat()).mode & 0x3f != 0) throw StateError('fixture manifest must be private');
      final m = jsonDecode(await file.readAsString()) as Map;
      final base = Uri.parse(m['baseUri'] as String);
      if (!const {'isolated-native-space-client', 'isolated-native-rich-space-client'}.contains(m['fixture']) ||
          base.scheme != 'http' ||
          base.host != '127.0.0.1' ||
          base.port == 3081 ||
          base.port == 3108 ||
          base.userInfo.isNotEmpty ||
          base.hasQuery ||
          base.hasFragment)
        throw StateError('refusing non-isolated fixture');
      DshConnection connection() => DshConnection(
        base,
        cookie: DshCookie(
          name: m['cookieName'] as String,
          value: m['cookieValue'] as String,
          authority: base.authority,
        ),
      );
      final first = DshClient(connection()), second = DshClient(connection());
      final a = SpacesApi(first), b = SpacesApi(second);
      String? created;
      Map<String, Object?> action(RichSpaceApp app, String kind, Map<String, Object?> fields) => {
        'action': kind,
        'requestId': newSpaceRequestId(),
        'expectedRevision': app.space.revision,
        'expectedAppRevision': app.appRevision,
        ...fields,
      };
      try {
        await first.mux.ready(timeout: const Duration(seconds: 20));
        await second.mux.ready(timeout: const Duration(seconds: 20));
        final initial = await a.action({
          'action': 'create',
          'requestId': newSpaceRequestId(),
          'title': 'Rich synthetic Dart',
          'description': 'fixture',
          'blocks': [],
        });
        created = initial.id;
        final published = await a.actionRich(created, {
          'action': 'publish',
          'requestId': newSpaceRequestId(),
          'expectedRevision': initial.revision,
          'expectedAppRevision': 0,
          'source': source,
          'schema': schema,
          'initialRecords': {
            'trip': [
              {
                'id': 'one',
                'values': {'place': 'Tokyo', 'price': 500},
              },
            ],
          },
        });
        var app = RichSpaceApp.decode(published);
        expect(app.source, source);
        expect(app.interactiveWrite, false);
        expect(app.records['trip']!.single.values['place'], 'Tokyo');
        final same = RichSpaceApp.decode(await b.readRich(created));
        expect(same.appRevision, app.appRevision);
        final ops = [
          {
            'op': 'update',
            'collectionId': 'trip',
            'recordId': 'one',
            'values': {'price': 600},
          },
        ];
        await expectLater(
          a.actionRich(created, action(app, 'mutate', {'interactive': true, 'operations': ops})),
          throwsA(isA<SpaceException>().having((e) => e.status, 'status', 403)),
        );
        app = RichSpaceApp.decode(
          await a.actionRich(
            created,
            action(app, 'configure', {
              'permissions': {'interactiveWrite': true},
            }),
          ),
        );
        final pending = action(app, 'mutate', {'interactive': true, 'operations': ops});
        app = RichSpaceApp.decode(await a.actionRich(created, pending));
        final replay = RichSpaceApp.decode(await a.actionRich(created, pending));
        expect(replay.dataRevision, app.dataRevision);
        expect(RichSpaceApp.decode(await b.readRich(created)).records['trip']!.single.values['price'], 600);
        await expectLater(
          b.actionRich(created, action(same, 'mutate', {'interactive': false, 'operations': ops})),
          throwsA(isA<SpaceException>().having((e) => e.status, 'status', 409)),
        );
        final firstCode = app.appRevision;
        app = RichSpaceApp.decode(
          await a.actionRich(
            created,
            action(app, 'publish', {'source': '$source<section>追加页</section>', 'schema': schema}),
          ),
        );
        expect(app.appRevision, greaterThan(firstCode));
        expect(app.records['trip']!.single.values['price'], 600);
        app = RichSpaceApp.decode(await a.actionRich(created, action(app, 'rollback', {'versionRevision': firstCode})));
        expect(app.source, source);
        expect(app.records['trip']!.single.values['price'], 600);
        app = RichSpaceApp.decode(
          await a.actionRich(
            created,
            action(app, 'configure', {
              'permissions': {'interactiveWrite': false},
            }),
          ),
        );
        await expectLater(
          a.actionRich(created, action(app, 'mutate', {'interactive': true, 'operations': ops})),
          throwsA(isA<SpaceException>().having((e) => e.status, 'status', 403)),
        );
        expect((await b.read(created)).app?['appRevision'], app.appRevision);
      } finally {
        if (created != null) {
          try {
            final s = await a.read(created);
            await a.action({
              'action': 'archive',
              'requestId': newSpaceRequestId(),
              'spaceId': s.id,
              'expectedRevision': s.revision,
            });
          } catch (_) {}
        }
        await first.close();
        await second.close();
      }
    }, _RealHttp());
  }, skip: path == null);
}
