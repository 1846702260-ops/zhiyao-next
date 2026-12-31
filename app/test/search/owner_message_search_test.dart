import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/owner_message_search.dart';
import 'package:dsh_app/state/session_search.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/ui/shell/session_search_page.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../pets/pet_hub_test.dart' show waitUntil;
import '../shell/golden_harness.dart';
import 'support.dart';

Map<String, Object?> hit(
  String scope,
  String session,
  String id,
  int seq,
  String text, {
  String source = 'unknown',
  String? title,
  bool archived = false,
}) => {
  'scope': scope,
  'sessionId': session,
  'messageId': id,
  'seq': seq,
  'role': scope == 'chat' ? 'assistant' : 'owner',
  'time': 1700000000000 + seq,
  'snippet': text,
  'source': source,
  'title': ?title,
  'archived': archived,
};
Map<String, Object?> response(
  List<Map<String, Object?>> hits, {
  String? cursor,
  bool partial = false,
  int revision = 3,
  String? main = 'main',
}) => {
  'v': 1,
  'ok': true,
  'scopeId': 'fixture-owner-scope',
  'mainRevision': revision,
  'mainSessionId': main,
  'hits': hits,
  'hasMore': cursor != null,
  'partial': partial,
  'cursor': cursor,
};

void main() {
  test('owner page rejects cross-session matches, scope mismatches and old revisions', () {
    final page = OwnerMessagePage.decode(
      response([hit('chat', 'main', 'old', 5, 'old text')], cursor: 'next'),
      OwnerSearchScope.all,
    );
    expect(page.hits.single.messageId, 'old');
    expect(
      () => OwnerMessagePage.decode(response([hit('chat', 'other', 'bad', 5, 'other')]), OwnerSearchScope.all),
      throwsFormatException,
    );
    expect(
      () => OwnerMessagePage.decode(response([hit('work', 'main', 'bad', 5, 'other')]), OwnerSearchScope.all),
      throwsFormatException,
    );
    expect(
      () => OwnerMessagePage.decode(response([hit('work', 'manual', 'bad', 5, 'other')]), OwnerSearchScope.chat),
      throwsFormatException,
    );
    final replay = OwnerMessagePage.decode(
      response([hit('chat', 'main', 'old', 5, 'old text'), hit('chat', 'main', 'older', 2, 'older text')]),
      OwnerSearchScope.all,
    );
    expect(page.append(replay).hits.map((h) => h.messageId), ['old', 'older']);
    expect(
      () => page.append(OwnerMessagePage.decode(response([], revision: 4), OwnerSearchScope.all)),
      throwsFormatException,
    );
  });

  testWidgets('actual owner HTTP searches main and Work separately, pages old messages and fences errors/IME', (
    t,
  ) async {
    usePhoneSurface(t);
    SharedPreferences.setMockInitialValues({});
    final old = HttpOverrides.current;
    HttpOverrides.global = CompanionOfflineHttpOverrides();
    addTearDown(() => HttpOverrides.global = old);
    final host = (await t.runAsync(FakeDsh.start))!;
    final requests = <Map<String, dynamic>>[];
    final gate = Completer<void>();
    bool deny = false;
    host.customOwnerHttp = (req) async {
      if (req.uri.path != '/dsh-go/v1/zy/message-search') return false;
      expect(req.method, 'POST');
      expect(req.uri.hasQuery, isFalse);
      expect(req.headers.value('origin'), isNotNull);
      final args = jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
      requests.add(args);
      final q = args['query'];
      if (q == '迟到') await gate.future;
      final scope = args['scope'];
      final page = args['cursor'];
      Map<String, Object?> result;
      req.response.headers.contentType = ContentType.json;
      if (deny) {
        req.response.statusCode = 503;
        result = {
          'v': 1,
          'ok': false,
          'error': {'code': 'native-unavailable'},
        };
      } else if (q == '共同') {
        if (page != null) {
          expect(page, 'cursor-1');
          result = response([hit('chat', 'main', 'older', 4, '共同 更早原始消息')]);
        } else if (scope == 'chat') {
          result = response([hit('chat', 'main', 'old', 7, '共同 主聊天很久以前的原文')]);
        } else if (scope == 'work') {
          result = response([hit('work', 'manual', 'work-a', 25, '共同 Work真正正文', source: 'owner', title: '普通工作')]);
        } else {
          result = response(
            [
              hit('chat', 'main', 'old', 7, '共同 主聊天很久以前的原文'),
              hit('work', 'manual', 'work-a', 25, '共同 Work真正正文', source: 'owner', title: '普通工作'),
              hit('work', 'automatic', 'hidden', 28, '共同 自动任务不应显示', title: '自动任务'),
            ],
            cursor: 'cursor-1',
            partial: true,
          );
        }
      } else if (q == '迟到') {
        result = response([hit('chat', 'main', 'late', 5, '迟到错误回执')]);
      } else {
        result = response([]);
      }
      req.response.write(jsonEncode(result));
      await req.response.close();
      return true;
    };
    final client = (await t.runAsync(() async {
      final conn = DshConnection(host.baseUri);
      await conn.login(FakeDsh.token);
      final c = DshClient(conn);
      await c.mux.ready();
      return c;
    }))!;
    final work = searchSession('manual', '共同 工作标题', searchNow);
    final auto = SessionSummary(
      sessionId: 'automatic',
      updatedAt: searchNow,
      running: true,
      blank: false,
      agentAvailable: true,
      projections: SessionProjections(1, {'title': '共同 自动任务', 'agentPreset': 'standard', 'workSource': 'zhiyao'}),
    );
    final boundary = GlobalKey();
    await t.pumpWidget(
      goldenApp(
        home: RepaintBoundary(key: boundary, child: const SessionSearchPage()),
        brightness: Brightness.light,
        overrides: [
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          sessionsProvider.overrideWith(() => SearchSessions([work, auto])),
          currentSessionProvider.overrideWith(() => FakeCurrentSession('manual')),
        ],
      ),
    );
    await t.pump();
    await t.enterText(find.byType(TextField), '共同');
    await t.pump(const Duration(milliseconds: 100));
    expect(requests, isEmpty);
    await waitUntil(t, () => find.text('继续查找历史').evaluate().isNotEmpty);
    expect(requests.length, 1);
    expect(find.textContaining('共同 主聊天很久以前的原文', findRichText: true), findsOneWidget);
    expect(find.textContaining('共同 Work真正正文', findRichText: true), findsOneWidget);
    expect(find.text('会话标题'), findsOneWidget);
    expect(find.textContaining('自动任务不应显示', findRichText: true), findsNothing);
    expect(find.textContaining('共同 自动任务', findRichText: true), findsNothing);
    final output = Platform.environment['ZY_OWNER_SEARCH_SCREEN'];
    if (output != null) {
      final bytes = await t.runAsync(() async {
        final box = boundary.currentContext!.findRenderObject() as RenderRepaintBoundary;
        final image = await box.toImage(pixelRatio: 2);
        final data = await image.toByteData(format: ui.ImageByteFormat.png);
        image.dispose();
        return data!.buffer.asUint8List();
      });
      File(output).writeAsBytesSync(bytes as Uint8List);
    }
    await t.ensureVisible(find.byKey(const ValueKey('owner-search-more')));
    await t.tap(find.byKey(const ValueKey('owner-search-more')));
    await waitUntil(t, () => find.textContaining('共同 更早原始消息', findRichText: true).evaluate().isNotEmpty);
    expect(requests.last['cursor'], 'cursor-1');
    await t.tap(find.widgetWithText(ChoiceChip, '工作'));
    await waitUntil(
      t,
      () =>
          requests.last['scope'] == 'work' &&
          find.textContaining('共同 Work真正正文', findRichText: true).evaluate().isNotEmpty,
    );
    expect(find.textContaining('共同 主聊天很久以前的原文', findRichText: true), findsNothing);
    await t.tap(find.widgetWithText(ChoiceChip, '主聊天'));
    await waitUntil(
      t,
      () =>
          requests.last['scope'] == 'chat' &&
          find.textContaining('共同 主聊天很久以前的原文', findRichText: true).evaluate().isNotEmpty,
    );
    expect(find.text('会话标题'), findsNothing);
    // Composing IME text never makes a new HTTP call.
    final n = requests.length;
    t.testTextInput.updateEditingValue(const TextEditingValue(text: 'pinyin', composing: TextRange(start: 0, end: 6)));
    await t.pump(const Duration(milliseconds: 500));
    expect(requests.length, n);
    await t.enterText(find.byType(TextField), '迟到');
    await waitUntil(t, () => requests.last['query'] == '迟到');
    await t.enterText(find.byType(TextField), '不匹配');
    await waitUntil(t, () => find.text('未找到匹配记录').evaluate().isNotEmpty);
    gate.complete();
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 200)));
    await t.pump();
    expect(find.textContaining('迟到错误回执', findRichText: true), findsNothing);
    deny = true;
    await t.enterText(find.byType(TextField), '读取失败');
    await waitUntil(t, () => find.text('消息读取失败，未确认搜索结果。').evaluate().isNotEmpty);
    expect(find.text('未找到匹配记录'), findsNothing);
    await t.pumpWidget(const SizedBox());
    await t.runAsync(() async {
      await client.close();
      await host.close();
    });
  });
  testWidgets('real isolated native host: a fresh install searches bound Chat and Work then reads the exact original', (
    t,
  ) async {
    usePhoneSurface(t);
    SharedPreferences.setMockInitialValues({});
    final prior = HttpOverrides.current;
    HttpOverrides.global = CompanionOfflineHttpOverrides();
    addTearDown(() => HttpOverrides.global = prior);
    final launch = Uri.parse(Platform.environment['ZY_SEARCH_TEST_LAUNCH_URL']!);
    final client = (await t.runAsync(() async {
      final conn = DshConnection(Uri.parse(launch.origin));
      await conn.login(launch.queryParameters['token']!);
      final c = DshClient(conn);
      await c.mux.ready();
      return c;
    }))!;
    final scopeId = Platform.environment['ZY_SEARCH_TEST_SESSION_ID']!;
    final msgId = Platform.environment['ZY_SEARCH_TEST_MESSAGE_ID']!;
    final seq = int.parse(Platform.environment['ZY_SEARCH_TEST_MESSAGE_SEQ']!);
    // The client has no local main Chat pointer or transcript after a clean install.
    await t.pumpWidget(
      goldenApp(
        home: const SessionSearchPage(),
        brightness: Brightness.dark,
        overrides: [
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          sessionsProvider.overrideWith(() => SearchSessions(const [])),
          currentSessionProvider.overrideWith(() => FakeCurrentSession(null)),
        ],
      ),
    );
    await t.pump();
    await t.enterText(find.byType(TextField), '真实回查同词');
    await waitUntil(
      t,
      () =>
          find.textContaining('真实回查同词 主聊天', findRichText: true).evaluate().isNotEmpty &&
          find.textContaining('真实回查同词 工作', findRichText: true).evaluate().isNotEmpty,
    );
    final state = ProviderScope.containerOf(t.element(find.byType(SessionSearchPage))).read(sessionSearchProvider);
    expect(state.ownerPage!.mainSessionId, scopeId);
    expect(state.ownerPage!.hits.any((x) => x.sessionId == scopeId && x.messageId == msgId && x.seq == seq), isTrue);
    expect(find.textContaining('真实回查同词 旧聊天', findRichText: true), findsNothing);
    await t.tap(find.byKey(ValueKey('$scopeId\u0000$msgId\u0000$seq')));
    await waitUntil(t, () => find.byKey(ValueKey('search-location-message-$seq')).evaluate().isNotEmpty);
    expect(find.text('真实回查同词 主聊天'), findsWidgets);
    await t.pump(const Duration(milliseconds: 400));
    await t.tap(find.byKey(const ValueKey('search-location-close')).hitTestable());
    await t.pumpAndSettle();
    expect(find.byType(SessionSearchPage), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.runAsync(client.close);
  }, skip: Platform.environment['ZY_SEARCH_TEST_LAUNCH_URL'] == null);
}
