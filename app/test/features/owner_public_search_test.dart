import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/features/owner_policy_page.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

const path = '/dsh-go/v1/owner-policy';
const defaults = ['exa-mcp', 'tavily-keyless'];
const card = ValueKey('owner-search-routes');
const follow = ValueKey('owner-search-defaults');
const save = ValueKey('owner-policy-save');
const captureBoundary = ValueKey('owner-policy-capture');

class PolicyPeer extends HostModelRoute {
  bool oldHost = false, conflict = false, ignoreSearchWrite = false, stopped = false, ignorePolicyWrite = false;
  String mode = 'configured';
  bool memoryPolicy = false;
  int revision = 0, gets = 0;
  List<String>? providers;
  List<String> disabled = [];
  final posts = <Map<String, Object?>>[];
  Map<String, Object?> snapshot() => {
    'revision': revision,
    'mode': mode,
    'disabled': disabled,
    'browserAvailable': true,
    'sites': [],
    'rules': 'owner',
    'chatAutoReasoning': true,
    if (memoryPolicy) 'actions':['search','read','weather','env','applications','memory-search','memory-auto-store','research','standard-work'],
    if (!oldHost) ...{
      'searchProviders': providers,
      'searchRoutes': {
        'allowedProviders': ['exa-mcp', 'tavily-keyless', 'bing-rss'],
        'defaultProviders': defaults,
        'selectedProviders': providers ?? defaults,
        'available': true,
        'stopped': stopped,
        'remainingInWindow': 2,
        'states': [
          {'provider': 'exa-mcp', 'state': 'candidates-returned', 'observedAt': 1798660800000},
          {'provider': 'tavily-keyless', 'state': 'rate-limited', 'retryAt': 1798661400000},
          {'provider': 'bing-rss', 'state': 'unknown'},
        ],
        'nextAllowedAt': 1798660860000,
      },
    },
  };
  ({int status, String contentType, Stream<List<int>> body}) _json(Object v, {int status = 200}) =>
      (status: status, contentType: 'application/json', body: Stream.value(utf8.encode(jsonEncode(v))));
  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(String method, Uri uri, MemoryRow? body) {
    if (uri.path != path) return _json({}, status: 404);
    if (method == 'GET') {
      gets++;
      return _json(snapshot());
    }
    if (method != 'POST' || body == null) return _json({}, status: 400);
    posts.add(Map.of(body));
    if (conflict || body['revision'] != revision) return _json({}, status: 409);
    if (!ignoreSearchWrite && body.containsKey('searchProviders'))
      providers = (body['searchProviders'] as List?)?.cast<String>();
    if (!ignorePolicyWrite) {
      disabled = (body['disabled'] as List).cast<String>();
      mode = body['mode'] as String;
    }
    revision++;
    return _json(snapshot());
  }
}

Future<void> settle(WidgetTester tester) async {
  await pumpFrames(tester, 8);
  await tester.pump(const Duration(milliseconds: 350));
  await pumpFrames(tester, 5);
}

Future<void> open(
  WidgetTester tester,
  PolicyPeer peer, {
  double width = 390,
  double height = 844,
  Brightness brightness = Brightness.light,
}) async {
  usePhoneView(tester);
  tester.view.physicalSize = Size(width * 2, height * 2);
  final conn = HostConnection(client: DshClient(hostModelConnection(peer)), isLocal: true);
  addTearDown(conn.client.close);
  await tester.pumpWidget(
    RepaintBoundary(
      key: captureBoundary,
      child: testApp(
        const OwnerPolicyPage(),
        brightness: brightness,
        overrides: [activeConnectionProvider.overrideWithValue(AsyncData(conn))],
      ),
    ),
  );
  await settle(tester);
}

Future<void> show(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isEmpty)
    await tester.scrollUntilVisible(finder, 170, scrollable: find.byType(Scrollable).first);
  await tester.ensureVisible(finder);
  await settle(tester);
}

Future<void> tap(WidgetTester tester, Finder finder) async {
  await show(tester, finder);
  await tester.tap(finder);
  await settle(tester);
}

Future<void> screenshot(WidgetTester tester, String name) async {
  final dir = Platform.environment['DSH_PUBLIC_SEARCH_SCREENSHOT_DIR'];
  if (dir == null) return;
  await tester.runAsync(() async {
    final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(captureBoundary));
    final image = await boundary.toImage(pixelRatio: 1.5);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await File('$dir/$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({}));
  testWidgets('public browsing and ordinary search revocation are durable readback, not UI-only', (tester) async {
    final peer=PolicyPeer();
    await open(tester,peer,width:319,height:568);
    final mode=find.byKey(const ValueKey('owner-browser-mode'));
    await tap(tester,mode);
    await tester.tap(find.text('普通公网浏览').last);
    await settle(tester);
    expect(find.byKey(const ValueKey('owner-browser-public-boundary')),findsOneWidget);
    await tap(tester,find.byKey(save));
    expect(peer.mode,'public');
    expect(peer.gets,greaterThanOrEqualTo(2));
    final search=find.byKey(const ValueKey('owner-permission-search'));
    await tap(tester,search);
    await tap(tester,find.byKey(save));
    expect(peer.disabled,contains('search'));
    expect(peer.posts.last['mode'],'public');
    expect(peer.gets,greaterThanOrEqualTo(3));
    // Host ignoring a mode change must not be advertised as successfully saved.
    peer.ignorePolicyWrite=true;
    tester.state<ScrollableState>(find.byType(Scrollable).first).position.jumpTo(0);
    await settle(tester);
    await show(tester,mode);
    await tap(tester,mode);
    await tester.tap(find.text('关闭').last);
    await settle(tester);
    await tap(tester,find.byKey(save));
    expect(peer.mode,'public');
    expect(tester.widget<FilledButton>(find.byKey(save)).child, isA<Text>());
    expect((tester.widget<FilledButton>(find.byKey(save)).child as Text).data, '重试');
    expect(tester.takeException(),isNull);
  });
  testWidgets('proactive memory switch exists only when advertised and independently revocable', (tester) async {
    final peer=PolicyPeer()..memoryPolicy=true;
    await open(tester,peer);
    final control=find.byKey(const ValueKey('owner-permission-memory-auto-store'));
    await show(tester,control);
    expect(tester.widget<SwitchListTile>(control).value,true);
    await tap(tester,control);
    await tap(tester,find.byKey(save));
    expect(peer.disabled,contains('memory-auto-store'));
    expect(peer.disabled,isNot(contains('memory-search')));
    await show(tester,control);
    expect(tester.widget<SwitchListTile>(control).value,false);
    expect(peer.gets,greaterThanOrEqualTo(2));
  });
  testWidgets('old host has no search source capability and ordinary save does not add fields', (tester) async {
    final peer = PolicyPeer()..oldHost = true;
    await open(tester, peer);
    expect(find.byKey(card), findsNothing);
    expect(find.byKey(const ValueKey('owner-permission-memory-auto-store')), findsNothing);
    await tap(tester, find.byKey(save));
    expect(peer.posts.single.containsKey('searchProviders'), false);
  });
  testWidgets('default host route shows actual source state not fake available and config is unmodified absent edit', (
    tester,
  ) async {
    final peer = PolicyPeer();
    await open(tester, peer);
    await show(tester, find.byKey(card));
    await show(tester, find.byKey(const ValueKey('owner-search-state-exa-mcp')));
    expect(tester.widget<Text>(find.byKey(const ValueKey('owner-search-state-exa-mcp'))).data, contains('正文未核'));
    await show(tester, find.byKey(const ValueKey('owner-search-state-tavily-keyless')));
    expect(tester.widget<Text>(find.byKey(const ValueKey('owner-search-state-tavily-keyless'))).data, contains('限流'));
    expect(find.text('SearXNG'), findsNothing);
    expect(peer.posts, isEmpty);
    await tap(tester, find.byKey(save));
    expect(peer.posts.single.containsKey('searchProviders'), false);
  });
  testWidgets('custom order, explicit empty and restore defaults have separate exact owner CAS/GET readback', (
    tester,
  ) async {
    final peer = PolicyPeer();
    await open(tester, peer);
    await tap(tester, find.byKey(follow));
    await tap(tester, find.byKey(const ValueKey('owner-search-up-tavily-keyless')));
    await tap(tester, find.byKey(const ValueKey('owner-search-check-bing-rss')));
    expect(peer.posts, isEmpty, reason: 'owner must Save');
    await tap(tester, find.byKey(save));
    expect(peer.posts.single['searchProviders'], ['tavily-keyless', 'exa-mcp', 'bing-rss']);
    expect(peer.gets, 2, reason: 'actual independent host readback');
    expect(peer.posts.single['revision'], 0);
    await tap(tester, find.byKey(const ValueKey('owner-search-check-tavily-keyless')));
    await tap(tester, find.byKey(const ValueKey('owner-search-check-exa-mcp')));
    await tap(tester, find.byKey(const ValueKey('owner-search-check-bing-rss')));
    await tap(tester, find.byKey(save));
    expect(peer.posts.last['searchProviders'], isEmpty);
    expect(peer.gets, 3);
    await tap(tester, find.byKey(follow));
    await tap(tester, find.byKey(save));
    expect(peer.posts.last.containsKey('searchProviders'), true);
    expect(peer.posts.last['searchProviders'], isNull);
    expect(peer.gets, 4);
    expect(peer.revision, 3);
    expect(tester.widget<SwitchListTile>(find.byKey(follow)).value, true);
  });
  testWidgets('missing exact readback does not claim route saved; retry only refreshes host', (tester) async {
    final peer = PolicyPeer()..ignoreSearchWrite = true;
    await open(tester, peer);
    await tap(tester, find.byKey(follow));
    await tap(tester, find.byKey(save));
    expect(peer.posts, hasLength(1));
    expect(peer.gets, 2);
    expect(find.text('已保存'), findsNothing);
    await tap(tester, find.byKey(save));
    expect(peer.posts, hasLength(1));
    expect(peer.gets, 3);
  });
  testWidgets('existing custom route is preserved by unrelated rule and model setting save', (tester) async {
    final peer = PolicyPeer()..providers = ['tavily-keyless', 'exa-mcp'];
    await open(tester, peer);
    final rules = find.byWidgetPredicate((widget) => widget is TextField && widget.maxLength == 8000);
    await show(tester, rules);
    await tester.enterText(rules, 'owner changed only rules');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await settle(tester);
    await tap(tester, find.text('Chat 自动思考档位'));
    await tap(tester, find.byKey(save));
    expect(peer.posts.single['rules'], 'owner changed only rules');
    expect(peer.posts.single['chatAutoReasoning'], false);
    expect(peer.posts.single.containsKey('searchProviders'), false);
    expect(peer.providers, ['tavily-keyless', 'exa-mcp']);
  });
  testWidgets('owner CAS conflict does not duplicate write and reload gets actual route', (tester) async {
    final peer = PolicyPeer()..conflict = true;
    await open(tester, peer);
    await tap(tester, find.byKey(follow));
    await tap(tester, find.byKey(save));
    expect(peer.posts, hasLength(1));
    expect(peer.gets, 1);
    peer.conflict = false;
    peer.providers = ['bing-rss'];
    await tap(tester, find.byKey(save));
    expect(peer.posts, hasLength(1));
    expect(peer.gets, 2);
    await show(tester, find.byKey(const ValueKey('owner-search-check-bing-rss')));
    expect(tester.widget<Checkbox>(find.byKey(const ValueKey('owner-search-check-bing-rss'))).value, true);
  });
  for (final width in [319.0, 390.0, 430.0]) {
    for (final brightness in [Brightness.light, Brightness.dark]) {
      testWidgets('source ordering and limits visible at $width $brightness without overflow', (tester) async {
        final peer = PolicyPeer()
          ..providers = ['tavily-keyless', 'exa-mcp']
          ..stopped = brightness == Brightness.dark;
        await open(tester, peer, width: width, height: width == 319 ? 568 : 844, brightness: brightness);
        await show(tester, find.byKey(const ValueKey('owner-search-up-exa-mcp')));
        expect(tester.takeException(), isNull);
        if (width == 390 || width == 319) await screenshot(tester, 'search-routes-${width.toInt()}-${brightness.name}');
        await tap(tester, find.byKey(const ValueKey('owner-search-up-exa-mcp')));
        await show(tester, find.byKey(const ValueKey('owner-search-state-bing-rss')));
        expect(tester.takeException(), isNull);
        expect(peer.posts, isEmpty);
      });
    }
  }
}
