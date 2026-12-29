// ignore_for_file: depend_on_referenced_packages
import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_app/ui/companion/browser_viewer.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:dsh_app/pets/pet_page_pet.dart';
import 'package:dsh_app/pets/pet_signals.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import '../chat/support/harness.dart';
import '../web/support/fake_webview.dart';

class _FixtureConnection extends DshConnection {
  _FixtureConnection() : super(Uri.parse('http://127.0.0.1:9'));
  final actions = <Map<String, dynamic>>[];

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
    actions.add(Map<String, dynamic>.from(body as Map));
    return DshHttpResponse(
      200,
      'application/json',
      Uint8List.fromList(
        utf8.encode(
          jsonEncode({
            'state': {
              'taskId': 'task-example',
              'browserId': 'browser-example',
              'origin': 'http://127.0.0.1',
              'seq': 2,
              'controlEpoch': 2,
              'state': 'stopped',
            },
          }),
        ),
      ),
    );
  }
}

void main() {
  final close = find.byKey(const ValueKey('browser-close-view'));
  final stop = find.byKey(const ValueKey('browser-stop-task'));
  final confirm = find.byKey(const ValueKey('browser-confirm-stop'));
  Future<_FixtureConnection> show(WidgetTester t, {required bool readOnly}) async {
    SharedPreferences.setMockInitialValues({});
    final conn = _FixtureConnection();
    addTearDown(conn.close);
    WebViewPlatform.instance = FakeWebViewPlatform();
    final view = BrowserState('browser-example', 'task-example', 'example.org', 1, 'agent', 1, readOnly: readOnly);
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => BrowserViewer(connection: conn, initial: view, latest: () async => view),
                ),
              ),
              child: const Text('打开画面'),
            ),
          ),
        ),
        overrides: [petPagePackProvider(petPageChat).overrideWithValue(null)],
      ),
    );
    await t.tap(find.text('打开画面'));
    await t.pumpAndSettle();
    expect(find.byType(BrowserViewer), findsOneWidget);
    return conn;
  }

  testWidgets('read-only close only leaves viewer; reopening does not stop the host', (t) async {
    final conn = await show(t, readOnly: true);
    expect(close, findsOneWidget);
    expect(stop, findsNothing);
    await t.tap(close);
    await t.pumpAndSettle();
    expect(find.byType(BrowserViewer), findsNothing);
    expect(conn.actions, isEmpty);
    await t.tap(find.text('打开画面'));
    await t.pumpAndSettle();
    expect(find.byType(BrowserViewer), findsOneWidget);
    await t.tap(find.byType(CloseButton));
    await t.pumpAndSettle();
    expect(conn.actions, isEmpty);
  });

  testWidgets('active control: closing and refusing stop never cancel; confirm sends only one exact stop', (t) async {
    final conn = await show(t, readOnly: false);
    expect(close, findsNothing);
    expect(stop, findsOneWidget);
    await t.tap(stop);
    await t.pumpAndSettle();
    expect(confirm, findsOneWidget);
    expect(conn.actions, isEmpty);
    await t.tap(find.text('取消'));
    await t.pumpAndSettle();
    expect(conn.actions, isEmpty);
    await t.tap(find.byType(CloseButton));
    await t.pumpAndSettle();
    expect(conn.actions, isEmpty);
    await t.tap(find.text('打开画面'));
    await t.pumpAndSettle();
    await t.tap(stop);
    await t.pumpAndSettle();
    await t.tap(confirm);
    await t.pumpAndSettle();
    expect(conn.actions, [
      {'taskId': 'task-example', 'browserId': 'browser-example', 'epoch': 1, 'action': 'stop'},
    ]);
    expect(find.byType(BrowserViewer), findsNothing);
  });
}
