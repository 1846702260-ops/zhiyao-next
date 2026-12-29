// ignore_for_file: depend_on_referenced_packages
import 'dart:convert';

import 'package:dsh_app/pets/pet_page_pet.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:dsh_app/ui/companion/browser_viewer.dart';
import 'package:dsh_app/ui/companion/muse_browser_inline.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import '../chat/support/harness.dart';
import '../web/support/fake_webview.dart';

Map<String, Object?> browserRaw({
  String mode = 'desktop',
  String requested = 'auto',
  String state = 'agent',
  bool manual = false,
  String? url = 'https://example.org/real-public-page',
  int epoch = 1,
  int seq = 1,
}) => {
  'taskId': 'task-browser',
  'browserId': 'browser-native',
  'origin': 'https://example.org',
  'domain': 'example.org',
  'state': state,
  'mode': mode,
  'requestedMode': requested,
  'width': mode == 'mobile' ? 480 : 1024,
  'height': mode == 'mobile' ? 840 : 768,
  'controlEpoch': epoch,
  'seq': seq,
  'actionLabel': state == 'agent' ? '查看公开网页' : '等待主人',
  'manual': manual,
  'shareUrl': url,
  'previewAvailable': false,
};

class _Simulation extends DshConnection {
  _Simulation({bool manual = false})
    : raw = browserRaw(manual: manual, state: manual ? 'waiting_user' : 'agent'),
      super(Uri.parse('http://127.0.0.1:9'));
  Map<String, Object?> raw;
  BrowserState get state => BrowserState.parse(raw, 'task-browser')!;
  final actions = <Map<String, dynamic>>[];
  bool rejectMode = false;

  @override
  Future<DshHttpResponse> getBounded(
    String path, {
    Map<String, String>? query,
    required int maxBytes,
    bool autoUncompress = false,
    Duration timeout = const Duration(seconds: 30),
  }) async => DshHttpResponse(503, 'text/plain', Uint8List(0));

  @override
  Future<DshHttpResponse> postOwnerBrowserControl(Object? body) async {
    final request = Map<String, dynamic>.from(body as Map);
    actions.add(request);
    expect(request['taskId'], 'task-browser');
    expect(request['browserId'], 'browser-native');
    expect(request['epoch'], raw['controlEpoch']);
    DshHttpResponse answer(int code, Object data) =>
        DshHttpResponse(code, 'application/json', Uint8List.fromList(utf8.encode(jsonEncode(data))));
    if (request['action'] == 'mode' && rejectMode) return answer(409, {});
    final action = request['action'] as String;
    final mode = request['mode'] as String?;
    final nextMode = mode == null
        ? state.mode!
        : mode == 'auto'
        ? 'desktop'
        : mode;
    final nextState = switch (action) {
      'take' || 'recover' => 'human',
      'give' => 'agent',
      'stop' => 'stopped',
      _ => state.state,
    };
    raw = browserRaw(
      mode: nextMode,
      requested: mode ?? state.requestedMode!,
      state: nextState,
      epoch: state.epoch + 1,
      seq: state.seq + 1,
      manual: state.manual,
      url: nextState == 'agent' ? 'https://example.org/real-public-page' : null,
    );
    return answer(200, {'state': raw, if (nextState == 'human') 'lease': 'fixture-lease'});
  }
}

void main() {
  test('safe browser metadata and exact natural-chat anchor; no speculative legacy mode or share link', () {
    final state = BrowserState.parse(browserRaw(), 'task-browser')!;
    expect(state.mode, 'desktop');
    expect(state.requestedMode, 'auto');
    expect(
      BrowserState.parse({
        ...browserRaw(mode: 'mobile', requested: 'mobile'),
        'modeAuthority': 'agent',
      }, 'task-browser')!.ownerMode,
      'auto',
    );
    expect(
      BrowserState.parse({
        ...browserRaw(mode: 'mobile', requested: 'mobile'),
        'modeAuthority': 'owner',
      }, 'task-browser')!.ownerMode,
      'mobile',
    );
    expect(state.shareUrl, Uri.parse('https://example.org/real-public-page'));
    for (final url in [
      'https://example.org/?token=secret',
      'https://example.org/#secret',
      'https://user:pass@example.org/path',
      'https://127.0.0.1/news',
      'https://another.org/path',
    ]) {
      expect(BrowserState.parse(browserRaw(url: url), 'task-browser')!.shareUrl, isNull);
    }
    expect(BrowserState.parse({...browserRaw(), 'width': 99999}, 'task-browser')!.supportsModes, isFalse);
    expect(BrowserState.parse({...browserRaw(), 'mode': 'invented'}, 'task-browser')!.supportsModes, isFalse);
    final ids = ['u:old', 'a:unrelated', 'u:owner-1', 'receipt:1', 'a:first', 'a:later', 'u:owner-2', 'a:other'];
    final rows = [
      (true, 'old'),
      (false, 'old reply'),
      (true, 'request'),
      (false, 'tech'),
      (false, 'natural'),
      (false, 'later'),
      (true, 'other'),
      (false, 'other reply'),
    ];
    expect(browserConversationAnchor(ids, rows, 'owner-1'), 4);
    expect(browserConversationAnchor(ids.take(3).toList(), rows.take(3).toList(), 'owner-1'), 2);
    expect(browserConversationAnchor(ids, rows, 'unknown'), isNull);
  });

  Future<_Simulation> mount(WidgetTester t, Size screen, {bool manual = false}) async {
    SharedPreferences.setMockInitialValues({'pet.pack': 'none'});
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = screen;
    addTearDown(t.view.reset);
    final conn = _Simulation(manual: manual);
    addTearDown(conn.close);
    WebViewPlatform.instance = FakeWebViewPlatform();
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => BrowserViewer(connection: conn, initial: conn.state, latest: () async => conn.state),
                ),
              ),
              child: const Text('打开真实身份'),
            ),
          ),
        ),
        overrides: [petPagePackProvider(petPageChat).overrideWithValue(null)],
      ),
    );
    await t.tap(find.text('打开真实身份'));
    await t.pumpAndSettle();
    return conn;
  }

  for (final screen in [const Size(320, 720), const Size(390, 844), const Size(945 / 2.4, 2048 / 2.4)]) {
    testWidgets('browser actual modes, stale response, rotation, close/reopen ${screen.width}', (t) async {
      final conn = await mount(t, screen);
      final menu = find.byKey(const ValueKey('browser-mode-menu'));
      final label = find.byKey(const ValueKey('browser-actual-mode'));
      expect(find.text('应用内浏览器'), findsOneWidget);
      expect(find.text('查看公开网页'), findsOneWidget);
      expect(t.widget<Text>(label).data, '自动 · 电脑');
      await t.tap(menu);
      await t.pumpAndSettle();
      expect(find.byKey(const ValueKey('browser-mode-auto')), findsOneWidget);
      await t.tap(find.byKey(const ValueKey('browser-mode-mobile')));
      await t.pumpAndSettle();
      expect(conn.actions.single['mode'], 'mobile');
      expect(t.widget<Text>(label).data, '手机');
      expect(find.textContaining('480 × 840'), findsOneWidget);
      final previous = conn.state.epoch;
      conn.rejectMode = true;
      await t.tap(menu);
      await t.pumpAndSettle();
      await t.tap(find.byKey(const ValueKey('browser-mode-desktop')));
      await t.pumpAndSettle();
      expect(t.widget<Text>(label).data, '手机');
      expect(conn.state.epoch, previous);
      conn.rejectMode = false;
      await t.tap(menu);
      await t.pumpAndSettle();
      await t.tap(find.byKey(const ValueKey('browser-mode-auto')));
      await t.pumpAndSettle();
      expect(t.widget<Text>(label).data, '自动 · 电脑');
      expect(find.textContaining('1024 × 768'), findsOneWidget);
      final calls = conn.actions.length;
      t.view.physicalSize = Size(screen.height, screen.width);
      await t.pumpAndSettle();
      expect(conn.actions, hasLength(calls));
      expect(t.takeException(), isNull);
      await t.tap(find.byKey(const ValueKey('browser-close-route')));
      await t.pumpAndSettle();
      expect(conn.actions, hasLength(calls));
      await t.tap(find.text('打开真实身份'));
      await t.pumpAndSettle();
      expect(t.widget<Text>(label).data, '自动 · 电脑');
      expect(conn.actions, hasLength(calls));
      await t.pumpWidget(const SizedBox());
      await t.pump();
    });
  }
  testWidgets('agent take and give retain same real browser; manual never offers AI return', (t) async {
    var conn = await mount(t, const Size(390, 844));
    final action = find.byKey(const ValueKey('browser-take-or-give'));
    expect(find.text('接管'), findsOneWidget);
    await t.tap(action);
    await t.pumpAndSettle();
    expect(find.text('交还'), findsOneWidget);
    expect(find.text('你正在使用浏览器'), findsOneWidget);
    await t.tap(action);
    await t.pumpAndSettle();
    expect(find.text('接管'), findsOneWidget);
    expect(conn.actions.map((a) => a['action']).toList(), ['take', 'give']);
    await t.pumpWidget(const SizedBox());
    await t.pump();
    conn = await mount(t, const Size(390, 844), manual: true);
    await t.tap(action);
    await t.pumpAndSettle();
    expect(find.text('你正在使用浏览器'), findsOneWidget);
    expect(action, findsNothing);
    expect(conn.actions.single['action'], 'take');
    await t.pumpWidget(const SizedBox());
    await t.pump();
  });

  testWidgets('share only current owner-verified link, never stale page URL', (t) async {
    final conn = await mount(t, const Size(390, 844));
    final share = find.byKey(const ValueKey('browser-share-public'));
    final calls = <MethodCall>[];
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(const MethodChannel('dev.fluttercommunity.plus/share'), (call) async {
      calls.add(call);
      return 'dev.fluttercommunity.plus/share/unavailable';
    });
    addTearDown(() => messenger.setMockMethodCallHandler(const MethodChannel('dev.fluttercommunity.plus/share'), null));
    await t.tap(share);
    await t.pumpAndSettle();
    expect(calls, hasLength(1));
    expect(calls.single.arguments['text'], 'https://example.org/real-public-page');
    conn.raw = browserRaw(url: null, seq: 2);
    await t.tap(share);
    await t.pumpAndSettle();
    expect(calls, hasLength(1));
    expect(share, findsNothing);
    await t.pumpWidget(const SizedBox());
    await t.pump();
  });
}
