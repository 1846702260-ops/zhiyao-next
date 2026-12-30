import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/features/owner_policy_page.dart';
import 'package:dsh_app/ui/features/owner_builtin_skills_section.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chat/support/harness.dart';
import '../support/companion_notes_peer.dart';

const path = '/dsh-go/v1/owner-policy';
const capture = ValueKey('builtin-skills-capture');
const panel = ValueKey('owner-builtin-skills');
const save = ValueKey('owner-policy-save');
const browser = 'zy-builtin-browser';
const memory = 'zy-builtin-memory';
const rows = [
  (browser, '受控浏览器', '真实浏览器、手机和电脑视口、显示与接管。'),
  ('zy-builtin-public-research', '公开信息与正文核验', '公开搜索、原文读取和来源核验。'),
  ('zy-builtin-file-delivery', '文件与附件交付', '处理附件、核验成果、原对话交付。'),
  ('zy-builtin-orchestration', '主Chat与Work调度', '复杂任务、并行执行和真实回报。'),
  ('zy-builtin-spaces', '私人空间与交互应用', '创建和修改现有知遥空间。'),
  ('zy-builtin-growth-goals', '动态、点子与目标', '长期目标与现有后台推进。'),
  (memory, '主人长期记忆', '写入纠正、检索与遗忘确认。'),
];

class Peer extends HostModelRoute {
  Peer({this.actual});
  final List<int>? actual;
  bool old = false, ignoreWrite = false, conflict = false;
  int revision = 0, gets = 0;
  List<String> disabledSkills = [];
  List<String>? routes = ['tavily-keyless', 'exa-mcp'];
  final posts = <Map<String, Object?>>[];
  Map<String, Object?> snapshot() => {
    'revision': revision,
    'mode': 'configured',
    'disabled': [],
    'sites': [],
    'rules': 'owner',
    'browserAvailable': true,
    'chatAutoReasoning': false,
    'searchProviders': routes,
    'searchRoutes': {
      'allowedProviders': ['exa-mcp', 'tavily-keyless'],
      'defaultProviders': ['exa-mcp', 'tavily-keyless'],
      'selectedProviders': routes ?? ['exa-mcp', 'tavily-keyless'],
      'states': [],
      'available': true,
      'stopped': false,
      'remainingInWindow': 2,
    },
    if (!old) ...{
      'disabledBuiltinSkills': disabledSkills,
      'builtinSkills': [
        for (final row in rows)
          {
            'id': row.$1,
            'title': row.$2,
            'description': row.$3,
            'version': '1.0.0',
            'source': 'builtin',
            'enabled': !disabledSkills.contains(row.$1),
          },
      ],
    },
  };
  ({int status, String contentType, Stream<List<int>> body}) reply(
    Object value, {
    int status = 200,
  }) => (
    status: status,
    contentType: 'application/json',
    body: Stream.value(utf8.encode(jsonEncode(value))),
  );
  @override
  ({int status, String contentType, Stream<List<int>> body}) answerUri(
    String method,
    Uri uri,
    MemoryRow? body,
  ) {
    if (uri.path != path) return reply({}, status: 404);
    if (method == 'GET') {
      gets++;
      if (actual != null)
        return (
          status: 200,
          contentType: 'application/json',
          body: Stream.value(actual!),
        );
      return reply(snapshot());
    }
    if (method != 'POST' || body == null) return reply({}, status: 400);
    posts.add(Map.of(body));
    if (conflict || body['revision'] != revision) return reply({}, status: 409);
    if (!ignoreWrite && body.containsKey('disabledBuiltinSkills'))
      disabledSkills = (body['disabledBuiltinSkills'] as List).cast<String>();
    if (body.containsKey('searchProviders'))
      routes = (body['searchProviders'] as List?)?.cast<String>();
    revision++;
    return reply(snapshot());
  }
}

Future<void> settle(WidgetTester t) async {
  await pumpFrames(t, 8);
  await t.pump(const Duration(milliseconds: 350));
  await pumpFrames(t, 4);
}

Future<void> show(WidgetTester t, Finder f) async {
  if (f.evaluate().isEmpty)
    await t.scrollUntilVisible(
      f,
      170,
      scrollable: find.byType(Scrollable).first,
    );
  await t.ensureVisible(f);
  await settle(t);
}

Future<void> tap(WidgetTester t, Finder f) async {
  await show(t, f);
  await t.tap(f);
  await settle(t);
}

Future<void> open(
  WidgetTester t,
  Peer peer, {
  double width = 390,
  double height = 844,
  Brightness brightness = Brightness.light,
}) async {
  usePhoneView(t);
  t.view.physicalSize = Size(width * 2, height * 2);
  final conn = HostConnection(
    client: DshClient(hostModelConnection(peer)),
    isLocal: true,
  );
  addTearDown(conn.client.close);
  await t.pumpWidget(
    RepaintBoundary(
      key: capture,
      child: testApp(
        const OwnerPolicyPage(),
        brightness: brightness,
        overrides: [
          activeConnectionProvider.overrideWithValue(AsyncData(conn)),
        ],
      ),
    ),
  );
  await settle(t);
}

Finder toggle(String id) => find.byKey(ValueKey('owner-builtin-skill-$id'));
Future<void> expand(WidgetTester t) async {
  await tap(t, find.text('内置技能'));
}

Future<void> screenshot(WidgetTester t, String name) async {
  final dir = Platform.environment['ZY_BUILTIN_SCREENSHOT_DIR'];
  if (dir == null) return;
  await show(t, find.byKey(panel));
  await t.runAsync(() async {
    final b = t.renderObject<RenderRepaintBoundary>(find.byKey(capture));
    final im = await b.toImage(pixelRatio: 1.5);
    final bytes = await im.toByteData(format: ui.ImageByteFormat.png);
    await File('$dir/$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    im.dispose();
  });
}

void main() {
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({}));
  testWidgets(
    'older host omits builtin settings; unrelated save never adds unsupported field',
    (t) async {
      final peer = Peer()..old = true;
      await open(t, peer);
      expect(find.byKey(panel), findsNothing);
      await tap(t, find.byKey(save));
      expect(peer.posts.single.containsKey('disabledBuiltinSkills'), false);
    },
  );
  testWidgets(
    'owner chooses individual builtin on/off and persists exact CAS via independent GET; no search or tool changes',
    (t) async {
      final peer = Peer();
      await open(t, peer);
      await show(t, find.byKey(panel));
      expect(find.textContaining('7/7'), findsOneWidget);
      await expand(t);
      await tap(t, toggle(browser));
      await tap(t, toggle(memory));
      expect(peer.posts, isEmpty);
      await tap(t, find.byKey(save));
      expect(peer.posts.single['disabledBuiltinSkills'], [browser, memory]);
      expect(peer.posts.single['revision'], 0);
      expect(peer.posts.single.containsKey('searchProviders'), false);
      expect(peer.posts.single['disabled'], isEmpty);
      expect(peer.gets, 2);
      expect(peer.routes, ['tavily-keyless', 'exa-mcp']);
      await tap(t, toggle(browser));
      await tap(t, toggle(memory));
      await tap(t, find.byKey(save));
      expect(peer.posts.last['disabledBuiltinSkills'], isEmpty);
      expect(peer.gets, 3);
    },
  );
  testWidgets(
    'failed readback and stale revision never claim saved or duplicate skill write',
    (t) async {
      final peer = Peer()..ignoreWrite = true;
      await open(t, peer);
      await expand(t);
      await tap(t, toggle(browser));
      await tap(t, find.byKey(save));
      expect(peer.posts, hasLength(1));
      expect(peer.gets, 2);
      expect(find.text('已保存'), findsNothing);
      await tap(t, find.byKey(save));
      expect(peer.posts, hasLength(1));
      expect(peer.gets, 3);
    },
  );
  testWidgets(
    'ordinary owner policy save retains existing disabled skills and search order',
    (t) async {
      final peer = Peer()..disabledSkills = [browser];
      await open(t, peer);
      await show(t, find.byKey(panel));
      expect(find.textContaining('6/7'), findsOneWidget);
      await tap(t, find.text('Chat 自动思考档位'));
      await tap(t, find.byKey(save));
      expect(peer.posts.single['chatAutoReasoning'], true);
      expect(peer.posts.single.containsKey('disabledBuiltinSkills'), false);
      expect(peer.disabledSkills, [browser]);
      expect(peer.routes, ['tavily-keyless', 'exa-mcp']);
    },
  );
  for (final width in [319.0, 390.0, 430.0]) {
    for (final brightness in [Brightness.light, Brightness.dark]) {
      testWidgets(
        'skill controls fit $width $brightness, scroll to last skill without hidden permission action',
        (t) async {
          final peer = Peer()..disabledSkills = [browser];
          await open(
            t,
            peer,
            width: width,
            height: width == 319 ? 568 : 844,
            brightness: brightness,
          );
          await expand(t);
          final browserFinder = toggle(browser);
          await show(t, browserFinder);
          expect(t.widget<SwitchListTile>(browserFinder).value, false);
          if (width == 390)
            await screenshot(t, 'builtin-skills-${brightness.name}');
          await tap(t, toggle(memory));
          expect(t.takeException(), isNull);
          expect(peer.posts, isEmpty);
        },
      );
    }
  }
  final actualDir = Platform.environment['ZY_BUILTIN_NATIVE_FIXTURES'];
  if (actualDir != null) {
    for (final name in ['initial', 'disabled', 'cold', 'restored-no-actions']) {
      testWidgets('actual native owner GET $name drives production skills UI', (
        t,
      ) async {
        final peer = Peer(
          actual: File('$actualDir/policy-$name.json').readAsBytesSync(),
        );
        await open(
          t,
          peer,
          brightness: name == 'cold' ? Brightness.dark : Brightness.light,
        );
        await expand(t);
        final section = t.widget<OwnerBuiltinSkillsSection>(
          find.byType(OwnerBuiltinSkillsSection),
        );
        expect(
          section.draft.enabledCount,
          ['disabled', 'cold'].contains(name) ? 6 : 7,
        );
        await show(t, toggle(browser));
        expect(
          t.widget<SwitchListTile>(toggle(browser)).value,
          !['disabled', 'cold'].contains(name),
        );
        await screenshot(t, 'native-builtin-$name');
        expect(peer.gets, 1);
        expect(peer.posts, isEmpty);
      });
    }
  }
}
