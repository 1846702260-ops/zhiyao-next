import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:crypto/crypto.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/chat/dsh_ui/dsh_ui_app_session.dart' show debugDshAppWebView;
import 'package:dsh_app/ui/spaces/rich_space_api.dart';
import 'package:dsh_app/ui/spaces/rich_space_document.dart';
import 'package:dsh_app/ui/spaces/rich_space_page.dart';
import 'package:dsh_app/ui/spaces/space_api.dart';
import 'package:dsh_app/ui/spaces/spaces_page.dart';
import 'package:dsh_app/ui/spaces/space_chat_reference.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../chat/support/harness.dart';
import 'spaces_api_test.dart' show fixtureId, fixtureSpace;

const _source =
    '<!doctype html><h1>Travel</h1><script>Space.getSnapshot().then(s=>document.body.dataset.rev=s.dataRevision)</script>';
final _hash = sha256.convert(utf8.encode(_source)).toString();

class _Host extends ActiveHostController {
  @override
  HostRef build() => const HostRef.ssh('synthetic-rich');
  @override
  void select(HostRef host) => state = host;
}

class _Api extends SpacesApi {
  _Api() : super(null);
  int revision = 1, appRev = 1, dataRev = 1, reads = 0;
  bool scripts = true, writable = false, workPublish = false, unknown = false, conflict = false;
  final payloads = <Map<String, Object?>>[];
  final rows = <Map<String, Object?>>[
    {
      'id': 'trip1',
      'values': {
        'name': '东京',
        'budget': 500,
        'done': false,
        'details': {'day': 1},
      },
    },
  ];
  final deleted = <String>[];
  Map<String, dynamic> raw() => {
    'v': 1,
    'ok': true,
    'space': {
      ...fixtureSpace(revision: revision),
      'app': {'appRevision': appRev, 'dataRevision': dataRev, 'status': 'published'},
    },
    'app': {
      'spaceId': fixtureId,
      'appRevision': appRev,
      'schemaRevision': 1,
      'dataRevision': dataRev,
      'sourceHash': _hash,
      'source': _source,
      'status': 'published',
      'schema': {
        'collections': [
          {
            'id': 'trips',
            'label': '旅行记录',
            'fields': [
              {'id': 'name', 'label': '地点', 'type': 'string', 'required': true},
              {'id': 'budget', 'label': '预算', 'type': 'number', 'required': true, 'default': 0},
              {'id': 'done', 'label': '完成', 'type': 'boolean', 'required': true, 'default': false},
              {'id': 'details', 'label': '详情', 'type': 'json', 'required': false},
            ],
          },
        ],
      },
      'records': {'trips': rows},
      'deletedIds': {'trips': deleted},
      'permissions': {'runScripts': scripts, 'interactiveWrite': writable, 'workPublish': workPublish},
      'versions': [
        {'appRevision': appRev, 'sourceHash': _hash, 'createdAt': '2026-12-30T00:00:00Z'},
        if (appRev > 1) {'appRevision': 1, 'sourceHash': _hash, 'createdAt': '2026-12-29T00:00:00Z'},
      ],
    },
  };
  @override
  Future<Map<String, dynamic>> readRich(String id) async {
    reads++;
    return raw();
  }

  @override
  Future<List<OwnerSpace>> list() async => [OwnerSpace.decode(raw()['space'])];
  @override
  Future<OwnerSpace> read(String id) async => OwnerSpace.decode(raw()['space']);
  @override
  Future<Map<String, dynamic>> actionRich(String id, Map<String, Object?> payload) async {
    payloads.add(Map.of(payload));
    expect(payload['expectedAppRevision'], appRev);
    if (conflict) {
      conflict = false;
      revision++;
      throw const SpaceException('rich/conflict', status: 409);
    }
    if (unknown) {
      unknown = false;
      throw StateError('simulated lost response');
    }
    expect(payload['expectedRevision'], revision);
    switch (payload['action']) {
      case 'configure':
        final p = payload['permissions'] as Map;
        scripts = p['runScripts'] as bool? ?? scripts;
        writable = p['interactiveWrite'] as bool? ?? writable;
        workPublish = p['workPublish'] as bool? ?? workPublish;
      case 'mutate':
        final op = (payload['operations'] as List).single as Map;
        if (op['op'] == 'insert') {
          rows.add({'id': 'new-row', 'values': op['values']});
        } else if (op['op'] == 'update') {
          rows.firstWhere((r) => r['id'] == op['recordId'])['values'] = op['values'];
        } else if (op['op'] == 'delete') {
          deleted.add(op['recordId'] as String);
          rows.removeWhere((r) => r['id'] == op['recordId']);
        } else if (op['op'] == 'restore') {
          deleted.remove(op['recordId']);
          rows.add({
            'id': op['recordId'],
            'values': {'name': '已恢复', 'budget': 0, 'done': false, 'details': null},
          });
        }
        dataRev++;
      case 'rollback':
        appRev++;
    }
    revision++;
    return raw();
  }
}

Future<void> settle(WidgetTester t) async {
  await t.pump();
  await t.pump(const Duration(milliseconds: 350));
  await t.pump();
}

Future<void> capture(WidgetTester t, GlobalKey key, String name) async {
  final dir = Platform.environment['RICH_SPACE_SCREENSHOTS'];
  if (dir == null) return;
  final r = t.renderObject<RenderRepaintBoundary>(find.byKey(key));
  await t.runAsync(() async {
    final image = await r.toImage(pixelRatio: 2);
    final bytes = (await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
    Directory(dir).createSync(recursive: true);
    File('$dir/$name.png').writeAsBytesSync(bytes);
    image.dispose();
  });
}

Finder by(String key) => find.byKey(ValueKey(key));
void main() {
  test('private document isolation, no owner data source, typed narrow bridge', () {
    final doc = richSpaceDocument(source: _source, nonce: 'test-nonce');
    expect(doc, contains('sandbox'));
    expect(doc, contains('allow-scripts'));
    expect(doc, isNot(contains('allow-same-origin')));
    expect(doc, isNot(contains(_source)));
    expect(doc, contains("connect-src 'none'"));
    expect(doc, contains('SpaceBridge.postMessage'));
    expect(
      () => richSpaceDocument(source: '<iframe src="about:blank"></iframe>', nonce: 'test-nonce'),
      throwsFormatException,
    );
    expect(
      richSpaceResponseScript('test-nonce', snapshot: {'name': '</script><script>alert(1)</script>'}),
      isNot(contains('</script>')),
    );
    final app = RichSpaceApp.decode(_Api().raw());
    expect(app.snapshot().keys.toSet(), {
      'appRevision',
      'dataRevision',
      'schemaRevision',
      'deletedIds',
      'schema',
      'records',
      'links',
      'canWrite',
    });
    expect(app.snapshot().containsKey('source'), false);
    final backup = ownerRichBackup({
      'format': 'zy-rich-app-backup/1',
      'catalog': {'collections': []},
      'canonicalRecords': {
        'trip': [
          {
            'id': 'hidden',
            'values': {'note': 'old'},
            'deleted': true,
          },
        ],
      },
      'codeVersions': [
        {
          'appRevision': 1,
          'schemaRevision': 1,
          'source': _source,
          'sourceHash': _hash,
          'schema': {'collections': []},
          'createdAt': '2026-12-30T00:00:00Z',
          'grant': 'must-not-export',
        },
      ],
      'grant': 'must-not-export',
    });
    expect(jsonEncode(backup), contains('hidden'));
    expect(jsonEncode(backup), isNot(contains('must-not-export')));
    expect(app.snapshot().containsKey('backup'), false);

    expect(app.snapshot()['canWrite'], false);
    expect(app.workPublish, false);
    expect(app.snapshot().containsKey('workPublish'), false);
    final linked = _Api().raw();
    (linked['space'] as Map)['links'] = [
      {
        'kind': 'goal',
        'id': 'goal-test',
        'resolved': true,
        'title': '当前目标',
        'status': 'active',
        'updatedAt': '2026-12-30T00:00:00Z',
        'secretExtra': 'must not project',
      },
    ];
    expect(RichSpaceApp.decode(linked).snapshot()['links'], [
      {
        'kind': 'goal',
        'id': 'goal-test',
        'resolved': true,
        'title': '当前目标',
        'status': 'active',
        'updatedAt': '2026-12-30T00:00:00.000Z',
      },
    ]);

    expect(
      app.operations([
        {
          'op': 'update',
          'collectionId': 'trips',
          'recordId': 'trip1',
          'values': {'budget': 700},
        },
      ]).single['recordId'],
      'trip1',
    );
    for (final bad in [
      [
        {
          'op': 'update',
          'collectionId': 'other',
          'recordId': 'trip1',
          'values': {'budget': 2},
        },
      ],
      [
        {
          'op': 'update',
          'collectionId': 'trips',
          'recordId': 'trip1',
          'spaceId': fixtureId,
          'values': {'budget': 2},
        },
      ],
      [
        {
          'op': 'update',
          'collectionId': 'trips',
          'recordId': 'trip1',
          'values': {'budget': '2'},
        },
      ],
      [
        {
          'op': 'configure',
          'collectionId': 'trips',
          'values': {'budget': 2},
        },
      ],
    ])
      expect(() => app.operations(bad), throwsFormatException);
    final wrong = _Api().raw();
    (wrong['app'] as Map)['sourceHash'] = 'fake';
    expect(() => RichSpaceApp.decode(wrong), throwsFormatException);
  });
  testWidgets('actual Flutter fallback native editor and owner permission, stable revisions and restore', (t) async {
    debugDshAppWebView = false;
    addTearDown(() => debugDshAppWebView = null);
    usePhoneView(t);
    final api = _Api(), key = GlobalKey();
    await t.pumpWidget(
      testApp(
        RepaintBoundary(
          key: key,
          child: const RichSpacePage(spaceId: fixtureId),
        ),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(find.text('原生数据 · 不执行脚本'), findsOneWidget);
    expect(find.textContaining('东京'), findsOneWidget);
    await capture(t, key, 'rich-native-records');
    await t.tap(by('rich-row-trip1'));
    await settle(t);
    await t.enterText(by('rich-field-name'), '大阪');
    await t.enterText(by('rich-field-budget'), '800');
    await t.tap(by('rich-native-save'));
    await settle(t);
    expect(find.textContaining('大阪'), findsOneWidget);
    expect(api.payloads.last['interactive'], false);
    expect(api.payloads.last['expectedRevision'], 1);
    await t.tap(find.byTooltip('删除'));
    await settle(t);
    await t.tap(find.widgetWithText(FilledButton, '删除'));
    await settle(t);
    expect(api.deleted, ['trip1']);
    await t.tap(find.text('已删除记录'));
    await settle(t);
    await t.ensureVisible(by('rich-restore-trip1'));
    await t.tap(by('rich-restore-trip1'));
    await settle(t);
    expect(api.deleted, isEmpty);
    expect(api.payloads.last['expectedRevision'], 3);
    await t.tap(find.text('小应用权限'));
    await settle(t);
    await t.ensureVisible(by('rich-write-switch'));
    await t.tap(by('rich-write-switch'));
    await settle(t);
    expect(find.text('允许小应用修改记录？'), findsOneWidget);
    await t.tap(find.widgetWithText(FilledButton, '允许'));
    await settle(t);
    expect(api.writable, true);
    await t.ensureVisible(by('rich-work-publish-switch'));
    await t.tap(by('rich-work-publish-switch'));
    await settle(t);
    expect(find.text('允许指定Work发布代码？'), findsOneWidget);
    await t.tap(find.widgetWithText(FilledButton, '允许'));
    await settle(t);
    expect(api.workPublish, true);

    expect(api.payloads.last['action'], 'configure');
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('owner unknown write retries exact request; stale conflict no overwrite and host-switch retires dialog', (
    t,
  ) async {
    debugDshAppWebView = false;
    addTearDown(() => debugDshAppWebView = null);
    usePhoneView(t);
    final api = _Api();
    await t.pumpWidget(
      testApp(
        const RichSpacePage(spaceId: fixtureId),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    api.unknown = true;
    await t.tap(by('rich-row-trip1'));
    await settle(t);
    await t.enterText(by('rich-field-name'), '京都');
    await t.tap(by('rich-native-save'));
    await settle(t);
    expect(by('rich-retry-write'), findsOneWidget);
    final first = api.payloads.last;
    await t.tap(by('rich-retry-write'));
    await settle(t);
    expect(api.payloads.last['requestId'], first['requestId']);
    expect(find.textContaining('京都'), findsOneWidget);
    api.conflict = true;
    await t.tap(by('rich-row-trip1'));
    await settle(t);
    await t.enterText(by('rich-field-name'), '冲突');
    await t.tap(by('rich-native-save'));
    await settle(t);
    expect(find.textContaining('京都'), findsOneWidget);
    expect(find.textContaining('宿主版本已更新'), findsOneWidget);
    final container = ProviderScope.containerOf(t.element(find.byType(RichSpacePage)));
    await t.tap(by('rich-row-trip1'));
    await settle(t);
    container.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    await settle(t);
    expect(find.text('连接已切换'), findsOneWidget);
    expect(by('rich-field-name'), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('existing Space detail launches its published mini app, not a separate agent', (t) async {
    debugDshAppWebView = false;
    addTearDown(() => debugDshAppWebView = null);
    usePhoneView(t);
    final api = _Api();
    await t.pumpWidget(
      testApp(
        const OwnerSpacesPage(initialSpaceId: fixtureId),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(by('open-rich-space'), findsOneWidget);
    await t.tap(by('open-rich-space'));
    await settle(t);
    expect(find.byType(RichSpacePage), findsOneWidget);
    expect(find.textContaining('东京'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('verified original Chat card opens published app directly', (t) async {
    debugDshAppWebView = false;
    addTearDown(() => debugDshAppWebView = null);
    usePhoneView(t);
    final api = _Api();
    await t.pumpWidget(
      testApp(
        const Scaffold(body: SpaceChatCard(spaceId: fixtureId)),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(find.text('小应用 · 已确认'), findsOneWidget);
    await t.tap(by('chat-space-$fixtureId'));
    await settle(t);
    expect(find.byType(RichSpacePage), findsOneWidget);
    expect(find.textContaining('东京'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });
}
