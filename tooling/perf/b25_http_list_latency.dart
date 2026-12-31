// Optional synthetic performance probe; never contacts a configured host.
// Run with the app's package_config: dart --packages=app/.dart_tool/package_config.json tooling/perf/b25_http_list_latency.dart
// The periodic timer gap is main-isolate scheduling latency, not GPU/FPS.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:dsh_client/dsh_client.dart';

Future<void> actualFixture(SendPort send) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  final items = List.generate(
    5000,
    (i) => {
      'sessionId': 'fixture-$i',
      'updatedAt': 1792700000000 + i,
      'running': i % 8 == 0,
      'blank': false,
      'agentAvailable': true,
      'cwd': '/synthetic',
      'projections': {
        'kind': 'cached',
        'asOfSeq': i,
        'values': {
          'title': 'Synthetic session $i',
          'future': {
            'text': List.filled(160, 'abcdef0123').join(),
            'tags': ['a', 'b', 'c'],
          },
        },
      },
    },
  );
  final body = jsonEncode({'items': items});
  final inbox = ReceivePort();
  server.listen((request) async {
    final raw = await utf8.decoder.bind(request).join();
    final rpc = jsonDecode(raw) as Map;
    if (request.uri.path != '/mounted/api/session/list' ||
        request.headers.value('host') != 'localhost:39999' ||
        request.headers.value('cookie') != 'dsh-auth-test=synthetic' ||
        rpc['method'] != 'session/list') {
      request.response.statusCode = 403;
    } else {
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        '{"type":"server-response","rpcId":${jsonEncode(rpc['rpcId'])},"result":{"ok":true,"value":$body}}',
      );
    }
    await request.response.close();
  });
  send.send([server.port, inbox.sendPort, body.length, items.length]);
  await for (final _ in inbox) {
    await server.close(force: true);
    inbox.close();
    break;
  }
}

Future<Map<String, Object?>> run(int port, bool background) async {
  final conn = DshConnection(
    Uri.parse('http://127.0.0.1:$port/mounted'),
    hostHeader: 'localhost:39999',
    cookie: const DshCookie(
      name: 'dsh-auth-test',
      value: 'synthetic',
      authority: 'localhost:39999',
    ),
  );
  final client = DshClient(conn, backgroundLists: background);
  final watch = Stopwatch()..start();
  var previous = watch.elapsedMicroseconds;
  final gaps = <int>[];
  final timer = Timer.periodic(const Duration(milliseconds: 2), (_) {
    final now = watch.elapsedMicroseconds;
    gaps.add(now - previous);
    previous = now;
  });
  final rows = await client.listSessions();
  if (rows.length != 5000 ||
      rows.first.sessionId != 'fixture-0' ||
      rows.last.sessionId != 'fixture-4999')
    throw StateError('wrong inventory');
  final done = watch.elapsedMicroseconds;
  await Future<void>.delayed(const Duration(milliseconds: 3));
  timer.cancel();
  await client.close();
  gaps.sort();
  return {
    'worker': background,
    'totalMs': done / 1000,
    'maxHeartbeatMs': gaps.last / 1000,
    'p95HeartbeatMs':
        gaps[(gaps.length * .95).floor().clamp(0, gaps.length - 1)] / 1000,
    'rows': rows.length,
  };
}

Future<void> main() async {
  final ready = ReceivePort();
  final iso = await Isolate.spawn(actualFixture, ready.sendPort);
  final data = await ready.first as List;
  ready.close();
  final port = data[0] as int;
  final closer = data[1] as SendPort;
  print('B25_PERF synthetic HTTP loopback bytes=${data[2]} rows=${data[3]}');
  try {
    await run(port, false);
    await run(port, true);
    for (final flag in [false, true, true, false, false, true]) {
      print(jsonEncode(await run(port, flag)));
    }
  } finally {
    closer.send(null);
    await Future.delayed(const Duration(milliseconds: 50));
    iso.kill();
  }
}
