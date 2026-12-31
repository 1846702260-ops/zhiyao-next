import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/ui/companion/muse_main_chat_api.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('actual HTTP owner pointer read/confirmed CAS, conflicts, and trusted route refusal', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final host = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final base = Uri.parse('http://127.0.0.1:${host.port}');
      var rev = 2, writes = 0;
      String? main = 'first';
      var healthy = true, advertised = true, routePresent = true;
      Map<String, Object?> pointer() => {
        'scopeId': 'synthetic-owner-scope',
        'revision': rev,
        'status': main == null ? 'unbound' : 'bound',
        'sessionId': main,
        'updatedAt': null,
        'pendingCreate': false,
        'candidates': [
          {'sessionId': 'first', 'title': 'First Chat', 'updatedAt': 1792700000000, 'blank': false},
          {'sessionId': 'second', 'title': 'Second Chat', 'updatedAt': 1792800000000, 'blank': false},
        ],
      };
      Future<void> respond(HttpRequest request) async {
        final response = request.response..headers.contentType = ContentType.json;
        void json(Object body, {int status = 200}) {
          response.statusCode = status;
          response.write(jsonEncode(body));
        }

        if (request.uri.path == '/dsh-go/v1/capabilities') {
          json({
            'v': 1,
            'bridge': 'synthetic',
            'capabilities': [if (advertised) 'zy-main-chat-v1'],
          });
        } else if (request.uri.path == museMainChatRoute && !routePresent) {
          json({'error':{'code':'zy/route-not-found'}},status:404);
        } else if (request.uri.path == museMainChatRoute) {
          if (request.headers.value(HttpHeaders.cookieHeader) != 'dsh-auth-test=synthetic-token') {
            json({
              'error': {'code': 'unauthorized'},
            }, status: 401);
          } else if (!healthy) {
            json({
              'error': {'code': 'unavailable'},
            }, status: 503);
          } else if (request.method == 'POST') {
            expect(request.headers.value('origin'), base.origin);
            final payload = jsonDecode(await utf8.decoder.bind(request).join()) as Map;
            writes++;
            if (payload['expectedRevision'] != rev) {
              json({
                'error': {'code': 'revision-conflict'},
              }, status: 409);
            } else {
              expect(payload['confirm'], isTrue);
              expect(payload['action'], 'bind');
              main = payload['sessionId'] as String;
              rev++;
              json({'v': 1, 'ok': true, 'mainChat': pointer()});
            }
          } else {
            json({'v': 1, 'ok': true, 'mainChat': pointer()});
          }
        } else {
          json({
            'error': {'code': 'route-not-found'},
          }, status: 404);
        }
        await response.close();
      }

      host.listen(respond);
      final cookie = DshCookie(name: 'dsh-auth-test', value: 'synthetic-token', authority: base.authority);
      final c = DshClient(DshConnection(base, cookie: cookie));
      final unauthed = DshClient(DshConnection(base));
      try {
        final api = MuseMainChatApi(c);
        final original = (await api.read())!;
        expect(original.sessionId, 'first');
        expect(original.candidates.length, 2);
        expect(original.revision, 2);
        expect(writes, 0);
        expect((await api.bind(original, 'second')).sessionId, 'second');
        expect((await api.read(previouslySupported: true))!.sessionId, 'second');
        await expectLater(api.bind(original, 'first'), throwsA(isA<MuseMainChatConflict>()));
        expect((await api.read(previouslySupported: true))!.sessionId, 'second');
        healthy = false;
        await expectLater(api.read(previouslySupported: true), throwsA(isA<StateError>()));
        healthy = true;
        advertised = false;
        routePresent = false;
        expect(await api.read(), isNull);
        await expectLater(api.read(previouslySupported:true),throwsA(isA<StateError>()));
        routePresent = true;
        expect((await api.read(previouslySupported:true))!.sessionId,'second');
        advertised = true;
        await expectLater(MuseMainChatApi(unauthed).read(), throwsA(isA<StateError>()));
        expect(writes, 2);
      } finally {
        await c.close();
        await unauthed.close();
        await host.close(force: true);
      }
    }, _RealHttp());
  });
}

class _RealHttp extends HttpOverrides {}
