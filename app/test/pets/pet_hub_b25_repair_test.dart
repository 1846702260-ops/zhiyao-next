import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:dsh_app/ui/pets/pet_hub_tabs.dart';
import 'package:flutter/services.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/pets/pet_hub.dart';
import 'package:dsh_app/ui/pets/pet_hub_data.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../../../tooling/companion/offline_http.dart';
import '../chat/support/harness.dart';
import 'pet_identity_profile_test.dart' show IdentityFixture;
import 'pet_hub_test.dart' show tab, waitUntil, reveal;

import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';

const at = 1798537000000;
Map<String, Object?> record(int seq, String type, Map<String, Object?> data) => {
  'type': 'event',
  'event': {'seq': seq, 'time': at + seq, 'type': type, 'data': data},
};
Map<String, Object?> summary(String id, String title, String preset, int seq) => {
  'sessionId': id,
  'running': false,
  'blank': false,
  'agentAvailable': true,
  'updatedAt': at + seq,
  'projections': {
    'asOfSeq': seq,
    'values': {'title': title, 'agentPreset': preset},
  },
};
Map<String, Object?> user(String text) => {
  'id': 'human',
  'role': 'user',
  'source': {'kind': 'user'},
  'content': [
    {'type': 'text', 'text': text},
  ],
};
Map<String, Object?> assistant(String text) => {
  'turn': 1,
  'step': 1,
  'message': {
    'id': 'reply',
    'role': 'assistant',
    'source': {'kind': 'model'},
    'content': [
      {'type': 'text', 'text': text},
      {'type': 'reasoning', 'text': 'synthetic hidden reasoning'},
    ],
  },
};

class Fixture {
  Fixture({this.emptyApprovals = false});
  final bool emptyApprovals;
  final identity = IdentityFixture();
  final pages = <String>[];
  final bindingPosts = <Map<String, Object?>>[];
  String binding = 'chat-main';
  int revision = 1;
  bool failOlder = false;
  bool growthBlocked = true;
  Map<String, Object?> get task => {
    'taskId': 'muse-b25-test',
    'requestId': 'request-fixture-123',
    'goal': '合成任务标题',
    'chat': {'sessionId': 'chat-old'},
    'status': 'waiting_approval',
    'work': {'sessionId': 'work-1', 'created': true},
    'native': {'turn': 2, 'running': true},
    'createdAtMs': at + 9,
    'detail': '合成任务正在等待确认',
  };
  Map<String, Object?> get pointer => {
    'v': 1,
    'ok': true,
    'mainChat': {
      'scopeId': 'synthetic-owner',
      'revision': revision,
      'status': 'bound',
      'sessionId': binding,
      'candidates': [
        for (final id in ['chat-main', 'chat-old'])
          {'sessionId': id, 'title': id, 'updatedAt': '2026-12-29T10:00:00Z', 'blank': false},
      ],
    },
  };
  Future<bool> owner(HttpRequest r) async {
    Future<bool> respond(Map<String, Object?> data, {int code = 200}) async {
      r.response.statusCode = code;
      r.response.headers.contentType = ContentType.json;
      r.response.write(jsonEncode(data));
      await r.response.close();
      return true;
    }

    if (r.uri.path == '/dsh-go/v1/zy/schedule') {
      expect(r.method, 'GET');
      return respond({
        'v': 1,
        'ok': true,
        'schedule': {
          'scheduled': true,
          'growthAutomaticBlock': growthBlocked
              ? {
                  'reason': 'growth-request-invalid-await-owner',
                  'at': at,
                  'diagnostic': {'httpStatus': 400, 'providerRequestHash': 'synthetic-private-hash'},
                }
              : null,
        },
      });
    }
    if (r.uri.path == '/dsh-go/v1/zy/schedule/runs') return respond({'v': 1, 'ok': true, 'items': []});
    if (r.uri.path == '/dsh-go/v1/muse/tasks') {
      return respond({
        'v': 1,
        'tasks': [task],
      });
    }
    if (r.uri.path == '/dsh-go/v1/muse/tasks/muse-b25-test') return respond({'v': 1, 'task': task});
    if (r.uri.path == '/dsh-go/v1/zy/main-chat') {
      if (r.method == 'POST') {
        final body = Map<String, Object?>.from(jsonDecode(await utf8.decoder.bind(r).join()));
        bindingPosts.add(body);
        if (body['expectedRevision'] != revision) return respond({'v': 1, 'ok': false}, code: 409);
        expect(body['confirm'], true);
        binding = body['sessionId'] as String;
        revision++;
      }
      return respond(pointer);
    }
    if (r.uri.path == '/dsh-go/v1/zy/approval-history') {
      final q = r.uri.queryParameters, id = q['sessionId']!, before = q['beforeSeq'];
      pages.add('$id:$before');
      if (emptyApprovals || id != 'work-1') {
        return respond({
          'v': 1,
          'ok': true,
          'sessionId': id,
          'cursor': 20,
          'hasMore': !emptyApprovals && before == null,
          'nextBeforeSeq': !emptyApprovals && before == null ? 8 : null,
          'records': [],
        });
      }
      if (before != null && failOlder) return respond({'v': 1, 'ok': false}, code: 503);
      final records = before == null
          ? [
              record(10, 'approval/decided', {'id': 'old-approval', 'outcome': 'allowed-once'}),
              record(11, 'tool/call', {
                'turn': 2,
                'step': 1,
                'callId': 'pending-call',
                'name': 'zy_browser',
                'arguments': '{"action":"open","url":"https://example.test/report?token=synthetic-secret-123"}',
              }),
              record(12, 'approval/asked', {
                'id': 'pending-approval',
                'toolName': 'zy_browser',
                'callId': 'pending-call',
                'reason': '合成浏览核验',
              }),
            ]
          : [
              record(5, 'tool/call', {
                'turn': 1,
                'step': 1,
                'callId': 'old-call',
                'name': 'write',
                'arguments':
                    '{"path":"report.txt","content":"synthetic hidden content","apiKey":"synthetic-secret-456"}',
              }),
              record(6, 'approval/asked', {
                'id': 'old-approval',
                'toolName': 'write',
                'callId': 'old-call',
                'reason': '合成文件核验',
              }),
            ];
      return respond({
        'v': 1,
        'ok': true,
        'sessionId': id,
        'cursor': 12,
        'hasMore': before == null,
        'nextBeforeSeq': before == null ? 8 : null,
        'records': records,
      });
    }
    return identity.handle(r);
  }

  void handlers(FakeDsh host) {
    host.handlers['session/list'] = (_) => {
      'ok': true,
      'value': {
        'items': [
          summary('chat-old', '合成旧聊天', 'dsh-go-companion', 30),
          summary('chat-main', '合成现主聊天', 'dsh-go-companion', 20),
          summary('work-1', '合成工作', 'standard', 10),
        ],
      },
    };
    host.handlers['session/events'] = (args) => {
      'ok': true,
      'value': {
        'cursor': 9,
        'hasMore': true,
        'records': [record(8, 'user/message', user('合成最近问题')), record(9, 'assistant/message', assistant('合成最近结果'))],
      },
    };
    host.handlers['session/page'] = (args) {
      final req = Map<String, Object?>.from(args['request'] as Map);
      expect(req['throughSeq'], 9);
      expect(req['beforeSeq'], 8);
      return {
        'ok': true,
        'value': {
          'hasMore': false,
          'records': [
            record(1, 'turn/start', {'turn': 1}),
            record(2, 'user/message', user('合成更早问题')),
            record(3, 'assistant/message', assistant('合成更早结果')),
          ],
        },
      };
    };
    if (!emptyApprovals)
      host.pendingWaterfalls.add({
        'type': 'waterfall',
        'event': 'approval/request',
        'eventId': 'fixture-pending',
        'agentId': 'work-1',
        'request': {'toolName': 'zy_browser', 'callId': 'pending-call', 'reason': '合成浏览核验'},
      });
    host.customOwnerHttp = owner;
    host.onOpen = (socket, id, endpoint, payload) {
      if (endpoint == 'session/control') {
        socket.item(id, {
          'type': 'baseline',
          'value': {'projections': {}},
        });
      }
    };
  }
}

final imageKey = GlobalKey();
Future<void> capture(WidgetTester t, String name) async {
  final path = Platform.environment['PET_HUB_SCREENSHOTS'];
  if (path == null) return;
  await t.pump(const Duration(milliseconds: 300));
  await t.runAsync(() async {
    final render = imageKey.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await render.toImage(pixelRatio: t.view.devicePixelRatio);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$path/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  setUpAll(loadTestFonts);
  test('preview redacts credentials and scoped payloads, retains action evidence', () {
    final raw = hubSafeArguments(
      '{"action":"open","url":"https://example.test/?token=synthetic-secret-123","headers":{"Authorization":"Bearer synthetic-secret-abc"},"path":"report.txt","content":"hidden-inner-text"}',
    );
    expect(raw, contains('report.txt'));
    expect(raw, contains('open'));
    expect(raw, isNot(contains('synthetic-secret')));
    expect(raw, isNot(contains('hidden-inner-text')));
    expect(jsonDecode(raw), isA<Map>());
  });
  testWidgets('Empty approvals are compact and do not promise unread history', (t) async {
    usePhoneView(t);
    t.view.physicalSize = const Size(640, 1400);
    t.platformDispatcher.textScaleFactorTestValue = 1.4;
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
    SharedPreferences.setMockInitialValues({});
    final previous = HttpOverrides.current;
    HttpOverrides.global = CompanionOfflineHttpOverrides();
    addTearDown(() => HttpOverrides.global = previous);
    final host = (await t.runAsync(FakeDsh.start))!;
    final fixture = Fixture(emptyApprovals: true);
    fixture.handlers(host);
    final client = (await t.runAsync(() async {
      final conn = DshConnection(host.baseUri);
      await conn.login(FakeDsh.token);
      final c = DshClient(conn);
      await c.mux.ready();
      return c;
    }))!;
    await t.pumpWidget(
      RepaintBoundary(
        key: imageKey,
        child: testApp(
          Scaffold(
            body: HubApprovalsTab(client: client, boundHost: HostRef.local),
          ),
          overrides: [
            activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
          ],
        ),
      ),
    );
    await waitUntil(t, () => find.text('已读范围中暂无已处理审批。').evaluate().isNotEmpty);
    expect(find.text('当前没有收到原生权限审批。'), findsOneWidget);
    expect(find.byKey(const ValueKey('approval-load-more')), findsNothing);
    expect(t.takeException(), isNull);
    await capture(t, 'pet-approval-empty-320-scaled');
    await t.pumpWidget(const SizedBox.shrink());
    await t.runAsync(() async {
      await client.close();
      await host.close();
    });
  });
  for (final size in ['320', '390', '945']) {
    testWidgets('B25 pet fixed tab geometry, identity cards and explicit activity binding $size', (t) async {
      usePhoneView(t);
      final dark = size != '390';
      if (size == '320') t.view.physicalSize = const Size(640, 1400);
      if (size == '945') {
        t.view.devicePixelRatio = 2.4;
        t.view.physicalSize = const Size(945, 2048);
      }
      SharedPreferences.setMockInitialValues({});
      final previous = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = previous);
      final host = (await t.runAsync(FakeDsh.start))!;
      final fixture = Fixture();
      fixture.handlers(host);
      final client = (await t.runAsync(() async {
        final conn = DshConnection(host.baseUri);
        await conn.login(FakeDsh.token);
        final c = DshClient(conn);
        await c.mux.ready();
        return c;
      }))!;
      final pack = (await t.runAsync(() => PetPack.load('spark')))!;
      final previousSheets = PetSheets.enabled;
      PetSheets.enabled = true;
      addTearDown(() {
        PetSheets.instance.clear();
        PetSheets.enabled = previousSheets;
      });
      await t.runAsync(() async {
        final sprite = await PetSheets.instance.load(pack, pack.animFor(PetStateName.idle), rootBundle);
        sprite.dispose();
      });
      await t.pumpWidget(
        RepaintBoundary(
          key: imageKey,
          child: testApp(
            PetHub(pack: pack),
            brightness: dark ? Brightness.dark : Brightness.light,
            overrides: [
              activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            ],
          ),
        ),
      );
      final header = find.byKey(const ValueKey('pet-hub-header'));
      final strip = find.byKey(const ValueKey('pet-hub-tab-strip'));
      await t.pump();
      final h = t.getRect(header), r = t.getRect(strip);
      for (var i = 0; i < 5; i++) {
        await tab(t, i);
        expect(t.getRect(header), h);
        expect(t.getRect(strip), r);
        expect(t.takeException(), isNull);
      }
      expect(find.byType(HubSkeletonCard), findsWidgets);
      await waitUntil(t, () => find.text('合成人物-知遥').evaluate().isNotEmpty);
      final soul = find.byKey(const ValueKey('identity-soul-card')),
          mem = find.byKey(const ValueKey('identity-memory-card'));
      expect(t.getRect(soul).height, t.getRect(mem).height);
      expect(t.getRect(soul).top, t.getRect(mem).top);
      expect(t.getRect(soul).right, lessThan(t.getRect(mem).left));
      // Synthetic UI dimensions only; no user data.
      // ignore: avoid_print
      print('geometry $size: header=$h strip=$r cards=${t.getRect(soul)} / ${t.getRect(mem)}');
      expect(find.textContaining('# 合成人设'), findsNothing);
      await capture(t, 'pet-identity-$size');
      await tab(t, 0);
      final taskTile = find.byKey(const ValueKey('activity-task-muse-b25-test'));
      await waitUntil(t, () => taskTile.evaluate().isNotEmpty);
      await t.tap(taskTile);
      await t.pump(const Duration(milliseconds: 350));
      await waitUntil(t, () => find.text('合成任务正在等待确认').evaluate().isNotEmpty);
      expect(find.byKey(const ValueKey('pet-hub-activity-detail')), findsOneWidget);
      expect(fixture.bindingPosts, isEmpty);
      await t.tap(find.byKey(const ValueKey('pet-hub-activity-close')));
      await t.pump(const Duration(milliseconds: 350));
      final activity = find.byKey(const ValueKey('activity-session-chat-old'));
      await waitUntil(t, () => activity.evaluate().isNotEmpty);
      await t.tap(activity);
      await t.pump(const Duration(milliseconds: 350));
      await waitUntil(t, () => find.text('合成最近结果').evaluate().isNotEmpty);
      expect(fixture.bindingPosts, isEmpty);
      expect(find.byKey(const ValueKey('pet-hub-activity-detail')), findsOneWidget);
      expect(find.textContaining('synthetic hidden reasoning'), findsNothing);
      await capture(t, 'pet-activity-$size');
      final older = find.byKey(const ValueKey('pet-hub-activity-load-older'));
      await reveal(t, older);
      await t.tap(older);
      await waitUntil(t, () => find.text('合成更早结果').evaluate().isNotEmpty);
      expect(fixture.binding, 'chat-main');
      final setMain = find.byKey(const ValueKey('pet-hub-set-main-chat'));
      await reveal(t, setMain);
      await t.tap(setMain);
      await t.pump(const Duration(milliseconds: 350));
      expect(fixture.bindingPosts, isEmpty);
      await t.tap(find.text('确认设为主聊天'));
      await t.pump(const Duration(milliseconds: 350));
      await waitUntil(t, () => find.text('当前主聊天').evaluate().isNotEmpty);
      expect(fixture.binding, 'chat-old');
      expect(fixture.bindingPosts.length, 1);
      expect(find.byKey(const ValueKey('pet-hub-activity-detail')), findsOneWidget);
      await t.tap(find.byKey(const ValueKey('pet-hub-activity-close')));
      await waitUntil(
        t,
        () => find.byKey(const ValueKey('pet-hub-activity-detail')).evaluate().isEmpty,
        label: 'closed activity sheet',
      );
      await tab(t, 1);
      await waitUntil(t, () => find.byKey(const ValueKey('approval-history-work-1-10')).evaluate().isNotEmpty);
      expect(find.textContaining('已允许本次'), findsOneWidget);
      expect(find.textContaining('原生动作尚未关联'), findsOneWidget);
      expect(find.textContaining('合成浏览核验'), findsWidgets);
      expect(find.textContaining('合成任务标题'), findsWidgets);
      await capture(t, 'pet-approval-pending-$size');
      final page = find.byKey(const ValueKey('approval-load-more'));
      await reveal(t, page);
      await waitUntil(t, () => page.evaluate().isNotEmpty && t.widget<OutlinedButton>(page).onPressed != null);
      expect(page, findsOneWidget);
      expect(find.textContaining('加载更早审批 ·'), findsNothing);
      fixture.failOlder = true;
      final priorReads = fixture.pages.length;
      await reveal(t, page);
      await capture(t, 'pet-approval-more-single-$size');
      await t.tap(page);
      await waitUntil(t, () => fixture.pages.skip(priorReads).where((p) => p.endsWith(':8')).length == 3);
      await reveal(t, page);
      await waitUntil(t, () => page.evaluate().isNotEmpty && t.widget<OutlinedButton>(page).onPressed != null);
      final failure = find.textContaining('部分历史读取失败');
      await t.drag(find.byType(Scrollable).first, const Offset(0, 180));
      await t.pump();
      await reveal(t, failure);
      expect(failure, findsOneWidget);
      final history = find.byKey(const ValueKey('approval-history-work-1-10'));
      await reveal(t, history);
      expect(history, findsOneWidget);
      expect(fixture.pages.skip(priorReads).where((p) => p.endsWith(':8')).toSet(), {
        'work-1:8',
        'chat-main:8',
        'chat-old:8',
      });
      fixture.failOlder = false;
      await reveal(t, page);
      expect(page, findsOneWidget);
      await t.tap(page);
      await waitUntil(t, () => find.textContaining('合成文件核验').evaluate().isNotEmpty);
      expect(find.textContaining('写入文件'), findsWidgets);
      expect(find.textContaining('synthetic-secret'), findsNothing);
      expect(find.textContaining('synthetic hidden content'), findsNothing);
      expect(page, findsNothing);
      expect(find.byKey(const ValueKey('approval-history-work-1-10')), findsOneWidget);
      t.platformDispatcher.textScaleFactorTestValue = 1.4;
      await t.pump();
      expect(t.takeException(), isNull);
      await capture(t, 'pet-approval-scaled-$size');
      t.platformDispatcher.clearTextScaleFactorTestValue();
      await t.pump();
      await capture(t, 'pet-approval-$size');
      await tab(t, 3);
      await waitUntil(t, () => find.text('自动探索已暂停 · 等待确认').evaluate().isNotEmpty);
      expect(find.textContaining('HTTP 400'), findsOneWidget);
      expect(find.textContaining('synthetic-private-hash'), findsNothing);
      expect(find.text('有计划运行'), findsNothing);
      await capture(t, 'pet-schedule-blocked-$size');
      fixture.growthBlocked = false;
      await tab(t, 2);
      await tab(t, 3);
      await waitUntil(t, () => find.text('有计划运行').evaluate().isNotEmpty);
      expect(find.text('自动探索已暂停 · 等待确认'), findsNothing);
      expect(t.takeException(), isNull);
      expect(host.rpcCalls.where((x) => x['method'] == 'session/prompt' || x['method'] == 'session/create'), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
      await t.runAsync(() async {
        await client.close();
        await host.close();
      });
      await t.pump(const Duration(seconds: 25));
    });
  }
}
