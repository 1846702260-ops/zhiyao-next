import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/spaces/space_api.dart';
import 'package:dsh_app/ui/spaces/space_chat_reference.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

const fixtureId = 'space-0123456789abcdef0123456789abcdef';
Map<String, Object?> fixtureSpace({int revision = 1, bool checked = false, String title = '旅行规划'}) => {
  'id': fixtureId,
  'title': title,
  'description': '合成数据',
  'revision': revision,
  'viewVersion': 1,
  'dataRevision': revision,
  'status': 'active',
  'pinned': false,
  'order': 0,
  'updatedAt': '2026-12-30T12:00:00Z',
  'createdAt': '2026-12-30T11:00:00Z',
  'permissions': {'chatEdit': true, 'workEdit': false, 'refreshEnabled': false},
  'activeWorkGrants': 0,
  'refresh': {'mode': 'off', 'status': 'disabled', 'scheduleId': null},
  'blocks': [
    {'id': 'note', 'title': '说明', 'type': 'text', 'text': '不运行网页'},
    {
      'id': 'todo',
      'title': '待办',
      'type': 'checklist',
      'items': [
        {'id': 'trip', 'text': '准备行程', 'checked': checked},
      ],
    },
    {'id': 'money', 'title': '预算', 'type': 'metric', 'value': 500, 'unit': '元'},
    {
      'id': 'table',
      'title': '路线',
      'type': 'table',
      'columns': [
        {'id': 'day', 'label': '日期'},
      ],
      'rows': [
        {
          'id': 'row1',
          'values': {'day': '周一'},
        },
      ],
    },
    {
      'id': 'chart',
      'title': '趋势',
      'type': 'chart',
      'points': [
        {'label': '一月', 'value': 12},
        {'label': '二月', 'value': 20},
      ],
    },
  ],
};

class _RealHttp extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('strict native Chat reference only; preserve ordinary Markdown and untrusted code', () {
    const original = '  普通聊天  ';
    expect(SpaceChatReferences.parse(original).text, original);
    final text = '已为你建好\n```dsh-space\n{"spaceId":"$fixtureId","label":"不可信标题"}\n```\n继续规划';
    final parsed = SpaceChatReferences.parse(text);
    expect(parsed.ids, [fixtureId]);
    expect(parsed.text, contains('继续规划'));
    expect(parsed.text, isNot(contains('不可信标题')));
    for (final bad in [
      '```dsh-space\n{"spaceId":"https://example.test"}\n```',
      '```dsh-space\n{"spaceId":"../private"}\n```',
      '```dsh-space\n{"spaceId":"$fixtureId","url":"https://example.test"}\n```',
      '```dsh-app\n{"spaceId":"$fixtureId"}\n```',
      '```dsh-space\n{"spaceId":"$fixtureId"}',
    ]) {
      expect(SpaceChatReferences.parse(bad).ids, isEmpty);
      expect(SpaceChatReferences.parse(bad).text, bad);
    }
  });
  test('typed host projection rejects duplicates, invalid IDs and unsupported executable content', () {
    final space = OwnerSpace.decode(fixtureSpace());
    expect(space.blocks.length, 5);
    expect(space.blocks[1].items.single.checked, false);
    expect(space.blocks[3].rows.single.values['day'], '周一');
    expect(space.blocks[4].points[1].value, 20);
    final duplicate = fixtureSpace();
    duplicate['blocks'] = [(duplicate['blocks'] as List)[0], (duplicate['blocks'] as List)[0]];
    expect(() => OwnerSpace.decode(duplicate), throwsFormatException);
    final executable = fixtureSpace();
    executable['blocks'] = [
      {'id': 'x', 'title': 'x', 'type': 'html', 'text': '<script>bad</script>'},
    ];
    expect(() => OwnerSpace.decode(executable), throwsA(anything));
  });
  test(
    'actual HTTP: authenticated same-origin CAS, two clients, reconnect readback, old host, redirect refusal',
    () async {
      await HttpOverrides.runWithHttpOverrides(() async {
        final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        final other = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        int externalRequests = 0, rev = 1, writes = 0;
        var checked = false, redirected = false, old = false, offline = false;
        final requests = <String>{};
        final base = Uri.parse('http://127.0.0.1:${server.port}');
        other.listen((req) async {
          externalRequests++;
          await req.response.close();
        });
        server.listen((req) async {
          final res = req.response..headers.contentType = ContentType.json;
          void reply(Object data, [int code = 200]) {
            res.statusCode = code;
            res.write(jsonEncode(data));
          }

          if (req.headers.value(HttpHeaders.cookieHeader) != 'dsh-auth-space=test-key') {
            reply({
              'error': {'code': 'unauthorized'},
            }, 401);
          } else if (redirected) {
            res.statusCode = 307;
            res.headers.set('location', 'http://127.0.0.1:${other.port}/wrong');
          } else if (offline) {
            reply({
              'error': {'code': 'unavailable'},
            }, 503);
          } else if (old) {
            reply({
              'v': 1,
              'error': {'code': 'zy/route-not-found'},
            }, 404);
          } else if (req.method == 'POST' && req.uri.path == spacesRoute) {
            expect(req.headers.value('origin'), base.origin);
            final map = jsonDecode(await utf8.decoder.bind(req).join()) as Map;
            final request = map['requestId'] as String;
            if (requests.contains(request)) {
              reply({'v': 1, 'ok': true, 'space': fixtureSpace(revision: rev, checked: checked)});
            } else if (map['expectedRevision'] != rev) {
              reply({
                'v': 1,
                'error': {'code': 'zy/space-stale'},
              }, 409);
            } else {
              expect(map['action'], 'toggle');
              writes++;
              requests.add(request);
              rev++;
              checked = map['checked'] as bool;
              reply({'v': 1, 'ok': true, 'space': fixtureSpace(revision: rev, checked: checked)});
            }
          } else if (req.uri.path == spacesRoute) {
            reply({
              'v': 1,
              'ok': true,
              'spaces': [fixtureSpace(revision: rev, checked: checked)],
            });
          } else if (req.uri.path == '$spacesRoute/$fixtureId') {
            reply({'v': 1, 'ok': true, 'space': fixtureSpace(revision: rev, checked: checked)});
          } else {
            reply({
              'v': 1,
              'error': {'code': 'zy/space-not-found'},
            }, 404);
          }
          await res.close();
        });
        DshClient client() => DshClient(
          DshConnection(
            base,
            cookie: DshCookie(name: 'dsh-auth-space', value: 'test-key', authority: base.authority),
          ),
        );
        final c1 = client(), c2 = client(), unauth = DshClient(DshConnection(base));
        try {
          final a = SpacesApi(c1), b = SpacesApi(c2);
          final first = (await a.list()).single;
          final op = {
            'requestId': newSpaceRequestId(),
            'action': 'toggle',
            'spaceId': first.id,
            'expectedRevision': first.revision,
            'blockId': 'todo',
            'itemId': 'trip',
            'checked': true,
          };
          expect((await a.action(op)).revision, 2);
          expect((await b.read(first.id)).blocks[1].items.single.checked, true);
          expect((await a.action(op)).revision, 2);
          expect(writes, 1);
          await expectLater(
            b.action({...op, 'requestId': newSpaceRequestId()}),
            throwsA(isA<SpaceException>().having((e) => e.conflict, 'conflict', true)),
          );
          final c3 = client();
          try {
            expect((await SpacesApi(c3).list()).single.revision, 2);
          } finally {
            await c3.close();
          }
          await expectLater(SpacesApi(unauth).list(), throwsA(isA<SpaceException>()));
          await expectLater(
            a.read('space-ffffffffffffffffffffffffffffffff'),
            throwsA(isA<SpaceException>().having((e) => e.missing, 'missing', true)),
          );
          old = true;
          await expectLater(a.list(), throwsA(isA<SpaceException>().having((e) => e.unsupported, 'unsupported', true)));
          old = false;
          offline = true;
          await expectLater(
            a.list(),
            throwsA(isA<SpaceException>().having((e) => e.unsupported, 'unsupported', false)),
          );
          offline = false;
          redirected = true;
          await expectLater(a.list(), throwsA(isA<SpaceException>()));
          await expectLater(
            a.action({...op, 'expectedRevision': 2, 'requestId': newSpaceRequestId()}),
            throwsA(isA<SpaceException>()),
          );
          expect(externalRequests, 0);
          expect(writes, 1);
        } finally {
          await c1.close();
          await c2.close();
          await unauth.close();
          await server.close(force: true);
          await other.close(force: true);
        }
      }, _RealHttp());
    },
  );
}
