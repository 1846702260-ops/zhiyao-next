import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/pets/pet_overlay_bridge.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/sessions_state.dart';
import '../pets/support.dart' as pets;
import 'package:dsh_app/state/artifacts.dart';
import 'package:dsh_app/state/artifact_files.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/ui/spaces/library_page.dart';
import 'package:dsh_app/ui/spaces/space_api.dart';
import 'package:dsh_app/ui/spaces/spaces_page.dart';
import 'package:dsh_app/ui/spaces/space_record_editor.dart';
import 'package:dsh_app/ui/spaces/space_drawer_entry.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:dsh_app/ui/companion/muse_message.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../chat/support/harness.dart';
import 'spaces_api_test.dart' show fixtureId, fixtureSpace;

class _Host extends ActiveHostController {
  @override
  HostRef build() => const HostRef.ssh('synthetic-space');
  @override
  void select(HostRef host) => state = host;
}

class _Api extends SpacesApi {
  _Api() : super(null);
  int reads = 0, writes = 0, revision = 1;
  bool checked = false, conflict = false, archived = false, pinned = false, unavailable = false, unknown = false;
  String title = '旅行规划';
  Map<String, Object?>? refresh;
  final payloads = <Map<String, Object?>>[];
  final extra = <OwnerSpace>[];
  OwnerSpace snapshot() => OwnerSpace.decode({
    ...fixtureSpace(revision: revision, checked: checked, title: title),
    'status': archived ? 'archived' : 'active',
    'pinned': pinned,
    if (refresh != null) 'refresh': refresh,
  });
  @override
  Future<List<OwnerSpace>> list() async {
    reads++;
    if (unavailable) throw const SpaceException('zy/route-not-found', status: 404);
    return [snapshot(), ...extra];
  }

  @override
  Future<OwnerSpace> read(String id) async {
    reads++;
    if (id == fixtureId) return snapshot();
    return extra.firstWhere((e) => e.id == id);
  }

  @override
  Future<List<SpaceVersion>> versions(String id) async => [
    SpaceVersion(revision: revision, dataRevision: revision, viewVersion: 1, title: title),
    const SpaceVersion(revision: 1, dataRevision: 1, viewVersion: 1, title: '历史标题'),
  ];
  @override
  Future<OwnerSpace> export(String id) async => snapshot();

  @override
  Future<OwnerSpace> action(Map<String, Object?> data) async {
    writes++;
    payloads.add(data);
    if (conflict || data['action'] != 'create' && data['expectedRevision'] != revision) {
      revision++;
      checked = !checked;
      conflict = false;
      throw const SpaceException('zy/space-stale', status: 409);
    }
    if (unknown) {
      unknown = false;
      throw StateError('lost reply');
    }
    switch (data['action']) {
      case 'toggle':
        checked = data['checked'] as bool;
      case 'archive':
        archived = true;
      case 'restore':
        archived = false;
      case 'reorder':
        pinned = data['pinned'] as bool? ?? pinned;
      case 'create':
        title = data['title'] as String;
      case 'update':
        title = data['title'] as String? ?? title;
      case 'restore-version':
        title = '历史标题';
    }
    revision++;
    return snapshot();
  }
}

Finder by(String key) => find.byKey(ValueKey(key));
Future<void> settle(WidgetTester t) async {
  await t.pump();
  await t.pump(const Duration(milliseconds: 350));
  await t.pump();
}

Future<void> capture(WidgetTester t, GlobalKey key, String file) async {
  final dir = Platform.environment['SPACES_SCREENSHOTS'];
  if (dir == null) return;
  final box = t.renderObject<RenderRepaintBoundary>(find.byKey(key));
  await t.runAsync(() async {
    final image = await box.toImage(pixelRatio: 2);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    Directory(dir).createSync(recursive: true);
    File('$dir/$file.png').writeAsBytesSync(data!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  test('library preserves separate turns at the same path and prefers authentic receipts', () async {
    const older = Artifact(path: 'notes.txt', origin: ArtifactOrigin.delivered, turn: 1);
    const latest = Artifact(path: 'notes.txt', origin: ArtifactOrigin.delivered, turn: 2);
    const receipt = Artifact(path: 'notes.txt', origin: ArtifactOrigin.delivered, turn: 2, presentedBytes: 23);
    final c = ProviderContainer(overrides: [
      activeHostProvider.overrideWith(_Host.new),
      activeConnectionProvider.overrideWithValue(AsyncData(fakeConnection)),
      currentSessionProvider.overrideWith(() => FixedSession('work-1')),
      sessionArtifactsProvider('work-1').overrideWith((ref) => [
        TurnArtifacts(turn: 1, endSeq: 2, files: [older]),
        TurnArtifacts(turn: 2, endSeq: 4, files: [latest]),
      ]),
      libraryMainChatProvider.overrideWith((ref) async => null),
      libraryTasksProvider.overrideWith((ref) async => [(session: 'work-1', file: receipt)]),
    ]);
    addTearDown(c.dispose);
    final sub = c.listen(libraryFilesProvider, (_, _) {});
    addTearDown(sub.close);
    await c.read(libraryTasksProvider.future);
    expect(c.read(libraryFilesProvider).map((row) => row.file), [receipt, older]);
  });

  testWidgets('library separates media from files and opens actual spaces', (t) async {
    usePhoneView(t);
    final api = _Api();
    final key = GlobalKey();
    final pack = pets.diskPack('spark-3d');
    await pets.warmSheets(t, pack);
    addTearDown(() => PetSheets.enabled = false);
    final covers = {
      for (final name in ['files.webp', 'workspace.webp', 'community.webp'])
        name: MemoryImage(File('assets/tiles/glassy/$name').readAsBytesSync()),
    };
    final files = [
      for (final path in ['行前准备.md', '行程安排.pdf', '预算清单.xlsx', '拍摄计划.txt', 'files.webp', 'workspace.webp', 'community.webp', '旅途随记.mp3', '海边日落.mp4', '出行提示.wav'])
        (session: 'work-1', file: Artifact(path: path, origin: ArtifactOrigin.delivered, turn: 1)),
    ];
    await t.pumpWidget(testApp(
      RepaintBoundary(key: key, child: const LibraryPage()),
      overrides: [
        activeHostProvider.overrideWith(_Host.new),
        activeConnectionProvider.overrideWithValue(AsyncData(fakeConnection)),
        spacesApiProvider.overrideWithValue(api),
        petOverlayBridgeProvider.overrideWith((ref) {}),
        ...pets.petOverrides(pack: pack, clock: pets.TestClock()),
        currentSessionProvider.overrideWith(() => FixedSession('work-1')),
        sessionArtifactsProvider('work-1').overrideWith((ref) => [
          TurnArtifacts(turn: 1, endSeq: 2, files: files.map((entry) => entry.file).toList()),
        ]),
        libraryMainChatProvider.overrideWith((ref) async => null),
        libraryTasksProvider.overrideWith((ref) async => [files.first]),
        for (final cover in covers.entries)
          turnArtifactThumbnailProvider(('work-1', cover.key, 1)).overrideWith((ref) async => cover.value),
      ],
    ));
    await settle(t);
    expect(find.text('行前准备.md'), findsOneWidget);
    expect(find.text('旅途随记.mp3'), findsNothing);
    await settle(t);
    await capture(t, key, 'library-files');
    await t.runAsync(() async {
      for (final image in covers.values) {
        await precacheImage(ResizeImage(image, width: 360), t.element(find.byType(LibraryPage)));
      }
    });
    await t.tap(find.text('影音内容'));
    await settle(t);
    expect(find.text('旅途随记.mp3'), findsOneWidget);
    expect(find.text('海边日落.mp4'), findsOneWidget);
    expect(find.text('行前准备.md'), findsNothing);
    expect(find.descendant(of: find.byType(GridView), matching: find.byType(Image)), findsNWidgets(3));
    await capture(t, key, 'library-media');
    await t.tap(find.text('文件'));
    await settle(t);
    await t.tap(find.text(api.title));
    await settle(t);
    expect(find.byType(OwnerSpacesPage), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets(
    'owner edits an existing checklist item, adds and removes individual records, preserves identity/check state',
    (t) async {
      usePhoneView(t);
      SpaceBlock? result;
      const original = SpaceBlock(
        id: 'list',
        title: '购物',
        type: SpaceBlockType.checklist,
        items: [SpaceItem('existing', '旧名称', true), SpaceItem('remove', '删除这一行', false)],
      );
      await t.pumpWidget(
        testApp(
          Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () async {
                  result = await showDialog<SpaceBlock>(
                    context: context,
                    builder: (_) => const SpaceRecordEditor(type: SpaceBlockType.checklist, original: original),
                  );
                },
                child: const Text('打开编辑'),
              ),
            ),
          ),
        ),
      );
      await t.tap(find.text('打开编辑'));
      await settle(t);
      await t.enterText(by('space-record-existing'), '改名保留状态');
      await t.tap(find.byTooltip('移除记录').last);
      await settle(t);
      await t.tap(by('space-record-add'));
      await settle(t);
      final fields = find.byType(TextFormField);
      await t.enterText(fields.last, '新增项目');
      await t.tap(by('space-record-save'));
      await settle(t);
      expect(result?.id, 'list');
      expect(result!.items.map((e) => e.text), ['改名保留状态', '新增项目']);
      expect(result!.items.first.id, 'existing');
      expect(result!.items.first.checked, true);
      expect(result!.items.last.checked, false);
      expect(result!.items.last.id, isNot('existing'));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('pinned Host shortcuts are lazy while drawer hidden and open actual Space', (t) async {
    usePhoneView(t);
    final api = _Api()..pinned = true;
    final visible = ValueNotifier(false);
    addTearDown(visible.dispose);
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: ValueListenableBuilder<bool>(
            valueListenable: visible,
            builder: (_, show, child) => TickerMode(enabled: show, child: child!),
            child: SpaceDrawerEntry(onClose: () => visible.value = false),
          ),
        ),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    await t.pump(const Duration(seconds: 16));
    await settle(t);
    expect(api.reads, 0);
    visible.value = true;
    await settle(t);
    expect(by('drawer-space-$fixtureId'), findsOneWidget);
    expect(api.reads, 1);
    await t.tap(by('drawer-space-$fixtureId'));
    await settle(t);
    expect(find.byType(OwnerSpacesPage), findsOneWidget);
    expect(find.text('仅主人'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('native list/detail, typed visuals, owner checkbox CAS, conflict and archive restore', (t) async {
    usePhoneView(t);
    final api = _Api();
    final key = GlobalKey();
    await t.pumpWidget(
      testApp(
        RepaintBoundary(key: key, child: const OwnerSpacesPage()),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(find.text('我的空间'), findsOneWidget);
    expect(by('space-row-$fixtureId'), findsOneWidget);
    await capture(t, key, 'spaces-list');
    await t.tap(by('space-row-$fixtureId'));
    await settle(t);
    expect(find.text('仅主人'), findsOneWidget);
    await capture(t, key, 'spaces-detail');
    final checkbox = by('space-check-trip');
    await t.scrollUntilVisible(checkbox, 180, scrollable: find.byType(Scrollable).first);
    expect(t.widget<CheckboxListTile>(checkbox).value, false);
    await t.tap(checkbox);
    await settle(t);
    expect(t.widget<CheckboxListTile>(checkbox).value, true);
    expect(api.writes, 1);
    expect(api.payloads.last['expectedRevision'], 1);
    expect(find.text('已保存并从宿主确认'), findsOneWidget);
    api.conflict = true;
    await t.tap(checkbox);
    await settle(t);
    expect(find.textContaining('空间已在其他设备更新'), findsOneWidget);
    expect(api.writes, 2);
    expect(t.widget<CheckboxListTile>(checkbox).value, false);
    await t.ensureVisible(by('space-menu'));
    await t.tap(by('space-menu'));
    await settle(t);
    await t.tap(find.text('归档空间'));
    await settle(t);
    await t.tap(find.text('归档'));
    await settle(t);
    await t.scrollUntilVisible(find.text('已归档'), -180, scrollable: find.byType(Scrollable).first);
    expect(find.text('已归档'), findsOneWidget);
    await t.tap(by('space-menu'));
    await settle(t);
    await t.tap(find.text('恢复空间'));
    await settle(t);
    expect(find.text('已归档'), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('host change discards private UI; polling sees external update, hidden route does not poll', (t) async {
    usePhoneView(t);
    final api = _Api();
    await t.pumpWidget(
      testApp(
        const OwnerSpacesPage(initialSpaceId: fixtureId),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(find.text('旅行规划'), findsWidgets);
    api.title = '宿主实时更新';
    await t.pump(const Duration(seconds: 9));
    await settle(t);
    expect(find.text('宿主实时更新'), findsWidgets);
    final context = t.element(find.byType(OwnerSpacesPage));
    final container = ProviderScope.containerOf(context);
    final reads = api.reads;
    unawaitedNavigator(context);
    await settle(t);
    await t.pump(const Duration(seconds: 18));
    await settle(t);
    expect(api.reads, reads);
    Navigator.of(t.element(find.text('覆盖页'))).pop();
    await settle(t);
    container.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    await settle(t);
    expect(find.textContaining('宿主已切换'), findsOneWidget);
    expect(find.text('宿主实时更新'), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('narrow 320px dark layout and actual native chart/table/metric projections render', (t) async {
    t.view.devicePixelRatio = 2;
    t.view.physicalSize = const Size(640, 1136);
    addTearDown(t.view.reset);
    final api = _Api();
    final key = GlobalKey();
    await t.pumpWidget(
      testApp(
        RepaintBoundary(
          key: key,
          child: const OwnerSpacesPage(initialSpaceId: fixtureId),
        ),
        brightness: Brightness.dark,
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    await capture(t, key, 'spaces-320-dark');
    final table = by('space-block-table');
    await t.scrollUntilVisible(table, 200, scrollable: find.byType(Scrollable).first);
    await settle(t);
    expect(find.text('路线'), findsWidgets);
    await capture(t, key, 'spaces-320-dark-table');
    final chart = by('space-block-chart');
    await t.scrollUntilVisible(chart, 200, scrollable: find.byType(Scrollable).first);
    await settle(t);
    expect(find.text('趋势'), findsWidgets);
    await capture(t, key, 'spaces-320-dark-chart');
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Chat reference reads authoritative title; no model-supplied title or auto navigation', (t) async {
    usePhoneView(t);
    final api = _Api();
    await t.pumpWidget(
      testApp(
        Scaffold(
          body: MuseMessage(
            text: '已创建\n```dsh-space\n{"spaceId":"$fixtureId","label":"虚假标题"}\n```',
            mine: false,
            reaction: null,
            onReact: (_) {},
            onReply: (_) {},
          ),
        ),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(find.text('旅行规划'), findsOneWidget);
    expect(find.textContaining('虚假标题'), findsNothing);
    expect(find.byType(OwnerSpacesPage), findsNothing);
    await t.tap(by('chat-space-$fixtureId'));
    await settle(t);
    expect(find.byType(OwnerSpacesPage), findsOneWidget);
    expect(find.text('仅主人'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets(
    'version rollback requires confirmation, latest export omits auth, refresh failure retains previous success',
    (t) async {
      usePhoneView(t);
      final api = _Api()
        ..revision = 3
        ..refresh = {
          'status': 'failed',
          'mode': 'scheduled',
          'lastError': 'zy/space-invalid',
          'lastAttemptAt': '2026-12-30T13:00:00Z',
          'lastSuccessAt': '2026-12-30T12:00:00Z',
        };
      final copied = <String>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') copied.add((call.arguments as Map)['text'] as String);
          return null;
        },
      );
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      await t.pumpWidget(
        testApp(
          const OwnerSpacesPage(initialSpaceId: fixtureId),
          overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
        ),
      );
      await settle(t);
      expect(find.textContaining('刷新失败'), findsWidgets);
      expect(find.textContaining('最近成功刷新'), findsOneWidget);
      await t.tap(by('space-menu'));
      await settle(t);
      await t.tap(find.text('版本记录'));
      await settle(t);
      await t.tap(find.text('v1 · 历史标题'));
      await settle(t);
      expect(api.writes, 0);
      await t.tap(find.text('确认恢复'));
      await settle(t);
      expect(api.payloads.single['action'], 'restore-version');
      expect(api.payloads.single['versionRevision'], 1);
      expect(find.text('历史标题'), findsWidgets);
      await t.tap(by('space-menu'));
      await settle(t);
      await t.tap(find.text('复制空间数据'));
      await settle(t);
      expect(copied, isEmpty);
      await t.tap(find.text('复制'));
      await settle(t);
      expect(copied.single, contains('历史标题'));
      expect(copied.single, isNot(contains('lastError')));
      expect(copied.single, isNot(contains('permissions')));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('host switch retires an open editor dialog before any mutation', (t) async {
    usePhoneView(t);
    final api = _Api();
    await t.pumpWidget(
      testApp(
        const OwnerSpacesPage(),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    final container = ProviderScope.containerOf(t.element(find.byType(OwnerSpacesPage)));
    await t.tap(by('space-add'));
    await settle(t);
    await t.enterText(by('space-title-input'), '旧主机草稿');
    container.read(activeHostProvider.notifier).select(const HostRef.ssh('other'));
    await settle(t);
    expect(find.text('连接已切换'), findsOneWidget);
    expect(find.text('旧主机草稿'), findsNothing);
    expect(api.writes, 0);
    await t.tap(find.text('关闭'));
    await settle(t);
    expect(find.textContaining('宿主已切换'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('legacy route shows unsupported rather than empty or create; uncertain retry same request', (t) async {
    usePhoneView(t);
    final api = _Api()..unavailable = true;
    await t.pumpWidget(
      testApp(
        const OwnerSpacesPage(),
        overrides: [spacesApiProvider.overrideWithValue(api), activeHostProvider.overrideWith(_Host.new)],
      ),
    );
    await settle(t);
    expect(find.text('此版本的宿主暂不支持空间。'), findsOneWidget);
    expect(t.widget<IconButton>(by('space-add')).onPressed, isNull);
    api.unavailable = false;
    await t.tap(by('space-refresh'));
    await settle(t);
    await t.tap(by('space-add'));
    await settle(t);
    await t.enterText(by('space-title-input'), '新建测试空间');
    api.unknown = true;
    await t.tap(by('space-title-save'));
    await settle(t);
    expect(find.textContaining('未能确认写入结果'), findsOneWidget);
    await t.tap(find.text('重试同一请求'));
    await settle(t);
    expect(api.payloads.length, 2);
    expect(api.payloads[0], api.payloads[1]);
    expect(find.text('新建测试空间'), findsWidgets);
    await t.pumpWidget(const SizedBox.shrink());
  });
}

void unawaitedNavigator(BuildContext context) {
  Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('覆盖页'))));
}
