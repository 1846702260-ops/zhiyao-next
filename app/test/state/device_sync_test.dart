import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/secrets/secure_storage.dart';
import 'package:dsh_app/state/device_sync.dart';
import 'package:dsh_app/state/private_memory.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:http/testing.dart';

class TestStorage implements AppSecureStorage {
  @override
  Future<Map<String, String>> readAll() async => Map.of(values);
  final values = <String, String>{'zhiyao.private.session.v1': 'legacy'};
  @override
  Future<String?> read({required String key}) async => values[key];
  @override
  Future<void> write({required String key, required String? value}) async {
    values[key] = value!;
  }

  @override
  Future<void> delete({required String key}) async {
    values.remove(key);
  }

  @override
  Future<void> recover({required bool confirmed}) async => throw UnsupportedError('test');
}

void main() {
  test('no session means no request', () async {
    await http.runWithClient(() async {
      final client = DeviceSync(storage: TestStorage());
      await client.restore();
      await client.pull();
      expect(client.origin, isNull);
      await expectLater(client.login('http://example.org', 'a', 'b'), throwsA(isA<MemoryFailure>()));
    }, () => MockClient((_) async => throw StateError('unexpected traffic')));
  });
  final fixture = Platform.environment['DEVICE_SYNC_FIXTURE'];
  test(
    'two app clients, real service, revoke and restore',
    () async {
      final process = await Process.start(Platform.environment['DEVICE_SYNC_PYTHON']!, [fixture!]);
      final lines = StreamIterator(process.stdout.transform(utf8.decoder).transform(const LineSplitter()));
      final errors = process.stderr.transform(utf8.decoder).join();
      Future<MemoryMap> step([String? action]) async {
        if (action != null) process.stdin.writeln(action);
        if (!await lines.moveNext()) throw StateError('fixture ended: ${await errors}');
        return jsonDecode(lines.current) as MemoryMap;
      }

      final io = IOClient();
      try {
        final setup = await step();
        var target = Uri.parse(setup['url'] as String);
        var requests = 0;
        var offline = false;
        var loseReceipt = false;
        var writes = 0;
        final mock = MockClient((request) async {
          expect(request.url.host, 'test.invalid');
          expect(request.url.path.startsWith('/api/'), isTrue);
          expect(request.body.contains('chat-canary'), isFalse);
          expect(request.headers['Authorization'], isNot('legacy'));
          requests++;
          if (offline) throw const SocketException('offline');
          final forwarded =
              http.Request(
                  request.method,
                  target.resolve(request.url.path + (request.url.hasQuery ? '?${request.url.query}' : '')),
                )
                ..headers.addAll(request.headers)
                ..bodyBytes = request.bodyBytes;
          final response = await http.Response.fromStream(await io.send(forwarded));
          if (request.url.path == '/api/zy/save') {
            writes++;
            if (loseReceipt) throw const SocketException('reply lost');
          }
          return response;
        });
        await http.runWithClient(() async {
          final storage = TestStorage();
          final a = DeviceSync(storage: storage);
          final b = DeviceSync(storage: TestStorage());
          const origin = 'https://test.invalid';
          await a.login(origin, 'a@example.org', setup['a'] as String);
          await b.login(origin, 'b@example.org', setup['b'] as String);
          await a.scopes(theme: true, memory: true);
          await a.save('dark', slot: 'theme');
          loseReceipt = true;
          await expectLater(a.save('manual'), throwsA(isA<SocketException>()));
          loseReceipt = false;
          expect(a.pending, isTrue);
          await expectLater(a.save('manual'), throwsA(isA<DeviceDenied>()));
          await a.pull(full: true);
          expect(a.records.length, 2);
          expect(writes, 2);
          await a.acknowledge();
          final before = requests;
          await b.pull();
          expect(requests, before);
          expect(b.records, isEmpty);
          await b.scopes(theme: true, memory: false);
          await b.pull();
          expect(b.records.keys, ['theme']);
          await b.scopes(theme: true, memory: true);
          await b.pull();
          expect(b.records.values.map((row) => row['value']), ['dark', 'manual']);
          expect((await step('snapshot'))['hostRead'], isTrue);
          offline = true;
          await expectLater(b.pull(), throwsA(isA<SocketException>()));
          offline = false;
          await b.pull();
          expect((await step('revoke'))['hostDenied'], isTrue);
          await a.save('light', slot: 'theme');
          final note = a.records.keys.firstWhere((key) => key.startsWith('memo-'));
          await a.save('updated', slot: note);
          final updated = await step('updated');
          expect(updated['updated'], isTrue);
          expect(updated['hostDenied'], isTrue);
          await a.save('', slot: note, remove: true);
          final oldB = TestStorage()..values.addAll((b.storage as TestStorage).values);
          await expectLater(b.pull(), throwsA(isA<DeviceRevoked>()));
          expect(b.records, isEmpty);
          expect(b.origin, isNull);
          final restored = await step('restore');
          target = Uri.parse(restored['url'] as String);
          expect(restored['hostDenied'], isTrue);
          final replay = DeviceSync(storage: oldB);
          await replay.restore();
          await expectLater(replay.pull(full: true), throwsA(isA<DeviceRevoked>()));
          final recovered = DeviceSync(storage: storage);
          await recovered.restore();
          await recovered.pull(full: true);
          expect(recovered.records.keys, ['theme']);
          expect(recovered.records['theme']!['value'], 'dark');
          await recovered.save('light', slot: 'theme');
          expect(recovered.records['theme']!['value'], 'light');
          await recovered.logout();
          expect(storage.values, {'zhiyao.private.session.v1': 'legacy'});
          process.stdin.writeln('stop');
          expect(await process.exitCode, 0);
        }, () => mock);
      } finally {
        await process.stdin.close();
        await lines.cancel();
        io.close();
        await process.exitCode.timeout(
          const Duration(seconds: 10),
          onTimeout: () {
            process.kill();
            return -1;
          },
        );
      }
    },
    skip: fixture == null,
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
