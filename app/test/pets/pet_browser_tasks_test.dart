import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/companion/browser_preview.dart';
import 'package:dsh_app/ui/companion/browser_tasks_api.dart';
import 'package:dsh_app/ui/companion/browser_viewer.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import 'pet_hub_test.dart' show waitUntil;

import 'dart:ui' as ui;

final jpeg = File('test/pets/fixtures/synthetic-browser-thumbnail.jpg').readAsBytesSync();
const path = '/dsh-go/v1/browser/tasks';
Map<String, Object?> state(
  String id, {
  String mode = 'desktop',
  String phase = 'agent',
  bool manual = false,
  int epoch = 2,
  int seq = 6,
}) => {
  'taskId': id,
  'browserId': 'browser-$id',
  'origin': 'https://example.com',
  'controlEpoch': epoch,
  'seq': seq,
  'state': phase,
  'mode': mode,
  'requestedMode': mode,
  'width': mode == 'desktop' ? 1024 : 480,
  'height': mode == 'desktop' ? 768 : 840,
  'manual': manual,
  'domain': 'example.com',
  'previewAvailable': const {'agent', 'waiting_user'}.contains(phase),
};
Map<String, Object?> item(String id, {String mode = 'desktop', String phase = 'agent', bool manual = false}) => {
  'taskId': id,
  'goal': manual ? '合成手动浏览' : '合成网站查询',
  'source': manual ? 'manual' : 'work',
  'updatedAt': DateTime.now().millisecondsSinceEpoch,
  'browser': state(id, mode: mode, phase: phase, manual: manual),
};
Map<String, Object?> frame(String id, {int epoch = 2, int seq = 6, int? capturedAt}) => {
  'taskId': id,
  'browserId': 'browser-$id',
  'controlEpoch': epoch,
  'seq': seq,
  'capturedAt': capturedAt ?? DateTime.now().millisecondsSinceEpoch,
  'mode': 'desktop',
  'width': 1024,
  'height': 768,
  'previewWidth': 160,
  'previewHeight': 90,
  'mime': 'image/jpeg',
  'data': base64Encode(jpeg),
};

class Fixture {
  bool legacy = false, failed = false, noFrame = false, wrongEpoch = false;
  bool closed = false;
  bool lostAck = true, created = false, capacityFull = true;
  int previews = 0;
  final requests = <Map<String, dynamic>>[];
  final detailReads = <String>[];
  Map<String, Object?>? fixedFrame;
  Map<String, Object?> get directory => {
    'items': [
      item('work-1', phase: capacityFull ? 'agent' : 'completed'),
      item('work-2', mode: 'mobile', phase: 'completed'),
      if (created) item('manual-1', phase: 'starting', manual: true, mode: 'mobile'),
    ],
    'capacity': {'active': capacityFull || created ? 1 : 0, 'max': 1},
  };
  Future<bool> handle(HttpRequest req) async {
    Future<bool> send(Object? body, [int code = 200]) async {
      req.response.statusCode = code;
      req.response.persistentConnection = false;
      if (body != null) {
        req.response.headers.contentType = ContentType.json;
        // The native DSH HTTP wrapper actually gzips these JSON GETs. Prove
        // both the capped directory and cancellable JPEG envelope decode it.
        if (req.method == 'GET' && req.uri.path.startsWith('/dsh-go/v1/browser/')) {
          req.response.headers.set(HttpHeaders.contentEncodingHeader, 'gzip');
          req.response.add(gzip.encode(utf8.encode(jsonEncode(body))));
        } else {
          req.response.write(jsonEncode(body));
        }
      }
      await req.response.close();
      return true;
    }

    if (req.uri.path == '/api/session/list') {
      final envelope = jsonDecode(await utf8.decoder.bind(req).join()) as Map;
      return send({
        'type': 'server-response',
        'rpcId': envelope['rpcId'],
        'result': {
          'ok': true,
          'value': {
            'items': [
              {
                'sessionId': 'native-work',
                'running': true,
                'blank': false,
                'agentAvailable': true,
                'updatedAt': DateTime.now().millisecondsSinceEpoch,
                'projections': {
                  'asOfSeq': 1,
                  'values': {'title': '合成真实工作', 'agentPreset': 'standard'},
                },
              },
            ],
          },
        },
      });
    }
    if (req.uri.path == '/dsh-go/v1/browser/preview') {
      previews++;
      final q = req.uri.queryParameters;
      expect(q['taskId'], 'work-1');
      expect(q['browserId'], 'browser-work-1');
      expect(q['epoch'], '2');
      if (noFrame) return send(null, 204);
      return send(fixedFrame ?? frame('work-1', epoch: wrongEpoch ? 99 : 2));
    }
    if (req.uri.path == path) {
      if (legacy) {
        return send({
          'error': {'code': 'route-not-found'},
        }, 404);
      }
      if (failed) {
        return send({
          'error': {'code': 'unavailable'},
        }, 503);
      }
      if (req.method == 'GET') return send(directory);
      expect(req.method, 'POST');
      expect(req.headers.value('origin'), 'http://${req.headers.value('host')}');
      final body = jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
      requests.add(body);
      created = true;
      if (lostAck) {
        lostAck = false;
        return send({'error': 'ack-lost'}, 503);
      }
      expect(requests.first['requestId'], body['requestId']);
      return send(item('manual-1', mode: 'mobile', phase: 'starting', manual: true), 201);
    }
    if (req.uri.path == '$path/manual-1') {
      detailReads.add('manual-1');
      return send(item('manual-1', mode: 'mobile', phase: 'starting', manual: true));
    }
    if (req.uri.path == '/dsh-go/v1/muse/tasks') {
      return send({'v': 1, 'tasks': []});
    }
    return false;
  }
}

Future<(FakeDsh, DshConnection, DshClient)> setup(WidgetTester t, Fixture f) async {
  SharedPreferences.setMockInitialValues({});
  final overrides = HttpOverrides.current;
  HttpOverrides.global = CompanionOfflineHttpOverrides();
  addTearDown(() => HttpOverrides.global = overrides);
  final host = (await t.runAsync(FakeDsh.start))!;
  host.customOwnerHttp = f.handle;
  host.handlers['session/list'] = (_) => {
    'ok': true,
    'value': {
      'items': [
        {
          'sessionId': 'native-work',
          'running': true,
          'blank': false,
          'agentAvailable': true,
          'updatedAt': DateTime.now().millisecondsSinceEpoch,
          'projections': {
            'asOfSeq': 1,
            'values': {'title': '合成真实工作', 'agentPreset': 'standard'},
          },
        },
      ],
    },
  };
  final connection = DshConnection(host.baseUri);
  final client = (await t.runAsync(() async {
    await connection.login(FakeDsh.token);
    final c = DshClient(connection);
    await c.mux.ready();
    return c;
  }))!;
  addTearDown(() async {
    if (!f.closed) {
      f.closed = true;
      await client.close();
      await host.close();
    }
  });
  return (host, connection, client);
}

Future<void> closeFixture(WidgetTester t, Fixture f, FakeDsh host, DshClient client) async {
  await t.pumpWidget(const SizedBox.shrink());
  f.closed = true;
  await t.runAsync(() async {
    await client.close();
    await host.close();
  });
  await t.pump();
}

final shot = GlobalKey();
Future<void> screenshot(WidgetTester t, String name) async {
  final path = Platform.environment['PET_BROWSER_SCREENSHOTS'];
  if (path == null) return;
  await t.pump();
  await t.runAsync(() async {
    final render = shot.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final im = await render.toImage(pixelRatio: t.view.devicePixelRatio);
    final bytes = await im.toByteData(format: ui.ImageByteFormat.png);
    File('$path/$name.png').writeAsBytesSync(bytes!.buffer.asUint8List());
    im.dispose();
  });
}

bool hasDecodedFrame() => find.byType(RawImage).evaluate().any((e) => (e.widget as RawImage).image != null);
void main() {
  setUpAll(loadTestFonts);
  test('public manual URL validation and bounded exact JPEG provenance', () {
    expect(manualBrowserUrl('https://www.example.com/a'), isNotNull);
    for (final input in [
      'http://example.com',
      'https://127.0.0.1',
      'https://foo.local',
      'https://example.com:444',
      'https://user:pass@example.com',
      'https://example.com/?x=1',
      'https://example.com/#f',
      'https://example.com./',
      'https://example.com\\@evil.example',
    ]) {
      expect(manualBrowserUrl(input), isNull, reason: input);
    }
    final b = BrowserState.parse(state('work-1'), 'work-1')!;
    expect(BrowserPreviewFrame.parse(frame('work-1'), b).bytes, jpeg);
    for (final bad in [
      {...frame('work-1'), 'taskId': 'other'},
      {...frame('work-1'), 'controlEpoch': 3},
      {...frame('work-1'), 'seq': 1},
      {...frame('work-1'), 'previewWidth': 161},
      {
        ...frame('work-1'),
        'data': base64Encode([0, 1, 2]),
      },
      {...frame('work-1'), 'width': 480},
      {...frame('work-1'), 'mime': 'image/png'},
      {...frame('work-1'), 'data': 'A' * 102401},
    ]) {
      expect(() => BrowserPreviewFrame.parse(bad, b), throwsFormatException);
    }
  });

  testWidgets('real loopback preview retires on scope and route visibility', (t) async {
    usePhoneView(t);
    final fixture = Fixture();
    final skewed = DateTime.now().subtract(const Duration(hours: 2)).millisecondsSinceEpoch;
    fixture.fixedFrame = frame('work-1', capturedAt: skewed);
    final (host, connection, client) = await setup(t, fixture);
    final b = BrowserState.parse(state('work-1'), 'work-1')!;
    final showing = ValueNotifier(true);
    final scroll = ScrollController();
    addTearDown(showing.dispose);
    addTearDown(scroll.dispose);
    final child = ValueListenableBuilder<bool>(
      valueListenable: showing,
      builder: (context, current, _) => Column(
        children: [
          SizedBox(
            width: 180,
            child: BrowserPreview(connection: connection, browser: b, current: current),
          ),
          TextButton(
            onPressed: () =>
                Navigator.of(context)
                    .push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('covered')))),
            child: const Text('cover'),
          ),
          const SizedBox(height: 1600),
        ],
      ),
    );
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: SingleChildScrollView(controller: scroll, child: child),
        ),
      ),
    );
    await waitUntil(t, hasDecodedFrame);
    final first = fixture.previews;
    expect(first, 1);
    // Same Host capture cannot be relabelled as fresh, even with matching seq.
    await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 2)));
    await waitUntil(
      t,
      () => fixture.previews > first && find.byType(Image).evaluate().isEmpty,
      label: 'same capture rejected',
    );
    final hiddenBefore = fixture.previews;
    showing.value = false;
    await t.pump();
    expect(find.byType(Image), findsNothing);
    await t.pump(const Duration(seconds: 5));
    expect(fixture.previews, hiddenBefore);
    fixture.fixedFrame = frame('work-1', capturedAt: skewed + 1);
    showing.value = true;
    await t.pump();
    // The two-second wall clock rate limit is real; fake-pump advances timers
    // but the stopwatch also guards the actual polling interval.
    await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 2)));
    await waitUntil(t, hasDecodedFrame, label: 'fresh frame after return');
    scroll.jumpTo(1000);
    await t.pump();
    await t.pump();
    expect(find.byType(Image), findsNothing);
    final offscreen = fixture.previews;
    await t.pump(const Duration(seconds: 5));
    expect(fixture.previews, offscreen);
    fixture.fixedFrame = frame('work-1', capturedAt: skewed + 2);
    scroll.jumpTo(0);
    await t.pump();
    await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 2)));
    await waitUntil(t, hasDecodedFrame, label: 'fresh frame after scroll');
    fixture.fixedFrame = null;
    fixture.noFrame = true;
    await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 2)));
    await waitUntil(t, () => find.byType(Image).evaluate().isEmpty, label: '204 retires the frame');
    fixture.noFrame = false;
    fixture.wrongEpoch = true;
    final beforeWrong = fixture.previews;
    await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 2)));
    await waitUntil(t, () => fixture.previews > beforeWrong);
    expect(find.byType(Image), findsNothing);
    await t.tap(find.text('cover'));
    await t.pumpAndSettle();
    final hidden = fixture.previews;
    await t.pump(const Duration(seconds: 5));
    expect(fixture.previews, hidden);
    await closeFixture(t, fixture, host, client);
  });

  testWidgets('safe manual public waiting preview clears immediately on takeover', (t) async {
    usePhoneView(t);
    final fixture = Fixture();
    final (host, connection, client) = await setup(t, fixture);
    final browser = ValueNotifier(BrowserState.parse(state('work-1', phase: 'waiting_user', manual: true), 'work-1')!);
    addTearDown(browser.dispose);
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: Center(
            child: SizedBox(
              width: 180,
              child: ValueListenableBuilder<BrowserState>(
                valueListenable: browser,
                builder: (_, b, _) => BrowserPreview(connection: connection, browser: b, current: true),
              ),
            ),
          ),
        ),
      ),
    );
    await waitUntil(t, hasDecodedFrame, label: 'native-approved manual public preview');
    final count = fixture.previews;
    expect(count, 1);
    browser.value = BrowserState.parse(state('work-1', phase: 'human', manual: true, epoch: 3, seq: 7), 'work-1')!;
    await t.pump();
    expect(find.byType(Image), findsNothing);
    await t.pump(const Duration(seconds: 5));
    expect(fixture.previews, count);
    await closeFixture(t, fixture, host, client);
  });

  for (final size in [320, 390]) {
    testWidgets('browser directory, manual idempotent retry and Work $size', (t) async {
      usePhoneView(t);
      t.view.physicalSize = Size(size * 2, 1600);
      final f = Fixture();
      final (host, _, client) = await setup(t, f);
      await t.pumpWidget(
        RepaintBoundary(
          key: shot,
          child: testApp(
            Scaffold(
              body: HubComputerTab(client: client, boundHost: HostRef.local),
            ),
            brightness: size == 320 ? Brightness.dark : Brightness.light,
            overrides: [
              activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            ],
          ),
        ),
      );
      await waitUntil(t, () => find.text('2 个浏览器任务').evaluate().isNotEmpty);
      expect(find.text('电脑模式'), findsOneWidget);
      expect(find.text('手机模式'), findsOneWidget);
      await waitUntil(t, hasDecodedFrame);
      expect(find.text('合成真实工作'), findsOneWidget);
      await screenshot(t, 'browser-directory-$size');
      final add = find.byKey(const ValueKey('computer-browser-add'));
      expect(t.widget<IconButton>(add).onPressed, isNull);
      f.capacityFull = false;
      await t.tap(find.byKey(const ValueKey('pet-hub-refresh')));
      await waitUntil(t, () => t.widget<IconButton>(add).onPressed != null);
      await t.tap(add);
      await t.pumpAndSettle();
      final submit = find.byKey(const ValueKey('manual-browser-submit'));
      await t.tap(submit);
      await t.pump();
      expect(f.requests, isEmpty);
      await t.enterText(find.byKey(const ValueKey('manual-browser-title')), '合成手动浏览');
      await t.enterText(find.byKey(const ValueKey('manual-browser-url')), 'https://example.com/page');
      final mode = find.byKey(const ValueKey('manual-browser-mode'));
      await t.tap(mode);
      await t.pumpAndSettle();
      await t.tap(find.text('手机').last);
      await t.pumpAndSettle();
      await screenshot(t, 'browser-create-$size');
      await t.ensureVisible(submit);
      await t.tap(submit);
      await t.pump();
      await waitUntil(t, () => find.text('核实并重试').evaluate().isNotEmpty);
      expect(f.requests.length, 1);
      expect(t.widget<TextField>(find.byKey(const ValueKey('manual-browser-url'))).enabled, isFalse);
      await t.tap(find.text('返回'));
      await t.pumpAndSettle();
      final refresh = find.byKey(const ValueKey('pet-hub-refresh'));
      await waitUntil(
        t,
        () =>
            submit.evaluate().isEmpty &&
            t.widget<IconButton>(refresh).onPressed != null &&
            t.widget<IconButton>(add).onPressed != null,
        label: 'exact pending creation retry restored',
      );
      await t.tap(add);
      await t.pumpAndSettle();
      expect(t.widget<TextField>(find.byKey(const ValueKey('manual-browser-url'))).enabled, isFalse);
      await t.tap(submit);
      await t.pump();
      await waitUntil(
        t,
        () => submit.evaluate().isEmpty && t.widget<IconButton>(refresh).onPressed != null && f.detailReads.length == 1,
        label: 'idempotent creation verified and dialog closed',
      );
      expect(f.requests.length, 2);
      expect(f.requests[0], f.requests[1]);
      expect(f.requests[0]['mode'], 'mobile');
      expect(f.detailReads, ['manual-1']);
      expect(f.created, isTrue);
      t.platformDispatcher.textScaleFactorTestValue = 1.4;
      await t.pump();
      expect(t.takeException(), isNull);
      await screenshot(t, 'browser-created-scaled-$size');
      t.platformDispatcher.clearTextScaleFactorTestValue();
      await closeFixture(t, f, host, client);
    });
  }

  testWidgets('old Host fallback and modern failure do not invent browser state', (t) async {
    usePhoneView(t);
    final f = Fixture()..legacy = true;
    final (host, _, client) = await setup(t, f);
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: HubComputerTab(client: client, boundHost: HostRef.local),
        ),
        overrides: [
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
        ],
      ),
    );
    await waitUntil(t, () => find.textContaining('旧宿主尚不支持').evaluate().isNotEmpty);
    expect(t.widget<IconButton>(find.byKey(const ValueKey('computer-browser-add'))).onPressed, isNull);
    expect(f.previews, 0);
    expect(f.requests, isEmpty);
    f.legacy = false;
    f.failed = true;
    await t.tap(find.byKey(const ValueKey('pet-hub-refresh')));
    await t.pump();
    await waitUntil(t, () => find.textContaining('目录读取失败').evaluate().isNotEmpty);
    expect(find.textContaining('旧宿主尚不支持'), findsNothing);
    expect(t.widget<IconButton>(find.byKey(const ValueKey('computer-browser-add'))).onPressed, isNull);
    await closeFixture(t, f, host, client);
  });
}
