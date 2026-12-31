import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_pack.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:dsh_app/ui/pets/pet_sprite.dart';
import 'package:dsh_app/ui/pets/pet_hub.dart';
import 'package:dsh_app/state/connection_state.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/ui/pets/pet_hub_identity_api.dart';
import 'package:dsh_app/ui/pets/pet_hub_identity_home.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../tooling/companion/offline_http.dart';
import '../../../packages/dsh_client/test/support/fake_dsh.dart';
import '../chat/support/harness.dart';

const stamp = '2026-12-29T07:00:00Z';

class IdentityFixture {
  int revision = 1;
  String name = '合成人物-知遥';
  Object? avatar = {'kind': 'builtin', 'id': 'spark'};
  String soul = '# 合成人设\n温柔但有独立判断。\n只使用主人授权的来源。';
  String source = 'source-pending';
  bool growth = false;
  bool conflict = false;
  bool missing = false;
  final posts = <Map<String, Object?>>[];
  final history = <Map<String, Object?>>[];
  final proposals = <Map<String, Object?>>[
    {
      'id': 'prop-1',
      'type': 'core',
      'proposal': '合成建议：保留核心人格，增加测试兴趣。',
      'sourceRef': 'synthetic',
      'createdAt': stamp,
      'status': 'pending',
    },
  ];
  final traits = <Map<String, Object?>>[];
  final entries = <Map<String, Object?>>[
    {
      'id': 'mem-fact',
      'version': 'v1',
      'category': 'fact',
      'text': '合成事实：喜欢观察星空',
      'source': {'kind': 'owner', 'sessionId': 'synthetic'},
      'observedAt': stamp,
      'reliability': 'owner-exact',
    },
    {
      'id': 'mem-pref',
      'version': 'v1',
      'category': 'preference',
      'text': '合成偏好：喜欢简短汇报',
      'source': {'kind': 'owner'},
      'observedAt': stamp,
      'reliability': 'owner-exact',
    },
    {
      'id': 'mem-commit',
      'version': 'v1',
      'category': 'commitment',
      'text': '合成约定：下周整理项目资料',
      'source': {'kind': 'owner'},
      'observedAt': stamp,
      'reliability': 'owner-exact',
    },
  ];
  Map<String, Object?> get profile => {
    'revision': revision,
    'displayName': name,
    'avatarRef': avatar,
    'soulMarkdown': soul,
    'source': {'status': source, 'version': 'v$revision', 'sourceRef': 'synthetic'},
    'growth': {'enabled': growth, 'proposals': proposals, 'history': history, 'traits': traits},
    'updatedAt': stamp,
  };
  Future<bool> handle(HttpRequest r) async {
    if (!const [personaRoute, curatedMemoryRoute].contains(r.uri.path)) return false;
    final res = r.response;
    Future<bool> jsonBody(Map<String, Object?> v, {int status = 200}) async {
      res.statusCode = status;
      res.headers.contentType = ContentType.json;
      res.write(jsonEncode(v));
      await res.close();
      return true;
    }

    Future<bool> err(String code, int status) => jsonBody({
      'v': 1,
      'ok': false,
      'error': {'code': code, 'message': 'synthetic'},
    }, status: status);
    if (missing) return err('identity-http-404', 404);
    if (r.method == 'GET') {
      if (r.uri.path == personaRoute) {
        return jsonBody({
          'v': 1,
          'ok': true,
          'profile': profile,
          'ownerRules': {'configured': true, 'revision': 1},
          'applies': 'next-turn',
        });
      }
      final filter = r.uri.queryParameters['category'] ?? 'all';
      final selected = entries.where((x) => filter == 'all' || x['category'] == filter).toList();
      final start = r.uri.queryParameters['cursor'] == 'n2' ? 2 : 0;
      final page = selected.skip(start).take(2).toList();
      return jsonBody({
        'v': 1,
        'ok': true,
        'memory': {
          'entries': page,
          'nextCursor': start + 2 < selected.length ? 'n2' : null,
          'updatedAt': stamp,
          'source': 'native-memos',
          'markdown': '# MEMORY.md\n${page.map((x) => '- ${x['text']}').join('\n')}',
        },
      });
    }
    expect(r.method, 'POST');
    expect(r.headers.value('origin'), 'http://${r.headers.value('host')}');
    final raw = await utf8.decoder.bind(r).join();
    final b = Map<String, Object?>.from(jsonDecode(raw));
    posts.add(b);
    if (b['action'] == 'list.durable') {
      expect(r.uri.query, isEmpty);
      final detail = b['detailId'];
      if (detail != null) {
        final row = entries.where((x) => x['id'] == detail).firstOrNull;
        if (row == null) return err('not-found', 404);
        return jsonBody({'v':1,'ok':true,'memory':{'view':'durable','source':'native-memos','detail':row}});
      }
      final q = (b['q'] as String? ?? '').toLowerCase();
      final filter=b['category']??'all';
      final selected=entries.where((x) => (filter=='all'||x['category']==filter)&&(x['text'] as String).toLowerCase().contains(q)).toList();
      final start = b['cursor']=='n2'?2:0;
      return jsonBody({'v':1,'ok':true,'memory':{'view':'durable','source':'native-memos','entries':selected.skip(start).take(2).toList(),'nextCursor':start+2<selected.length?'n2':null,'updatedAt':stamp,'markdown':''}});
    }
    if (conflict) {
      conflict = false;
      return err('version-conflict', 409);
    }
    if (r.uri.path == personaRoute) {
      if (b['expectedRevision'] != revision) return err('version-conflict', 409);
      switch (b['action']) {
        case 'profile.save':
          name = b['displayName'] as String;
          avatar = b['avatarRef'];
        case 'soul.save':
          expect(b['confirm'], isTrue);
          soul = b['soulMarkdown'] as String;
          source = 'owner-confirmed';
        case 'growth.configure':
          growth = b['growthEnabled'] == true;
        case 'proposal.review':
          expect(b['confirm'], isTrue);
          final proposal = proposals.singleWhere((x) => x['id'] == b['proposalId']);
          proposal['status'] = b['decision'] == 'accept' ? 'accepted' : 'rejected';
          if (b['decision'] == 'reject') traits.removeWhere((x) => x['proposalId'] == proposal['id']);
      }
      revision++;
      history.add({'revision': revision, 'action': b['action'], 'changedAt': stamp});
      return jsonBody({'v': 1, 'ok': true, 'profile': profile});
    }
    expect(b['confirm'], isTrue);
    final row = entries.singleWhere((x) => x['id'] == b['id']);
    if (row['version'] != b['expectedVersion']) return err('version-conflict', 409);
    if (b['action'] == 'entry.forget') {
      entries.remove(row);
      return jsonBody({'v': 1, 'ok': true, 'deletedId': b['id'], 'verified': true});
    }
    final replacedId = row['id'];
    if (row['category']=='uncategorized' && b['category']!=null) {
      expect(b['text'],row['text']); row['category']=b['category']; row['version']='v2';
      return jsonBody({'v':1,'ok':true,'entry':row,'replacedId':replacedId,'verified':true});
    }
    row['text'] = b['text'];
    row['version'] = 'v2';
    row['id'] = '$replacedId-edited';
    return jsonBody({'v': 1, 'ok': true, 'entry': row, 'replacedId': replacedId, 'verified': true});
  }
}

Future<void> until(WidgetTester t, bool Function() condition, [String label = 'identity UI']) async {
  for (var i = 0; i < 120; i++) {
    await t.pump(const Duration(milliseconds: 50));
    if (condition()) return;
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 70)));
  }
  fail('Timed out: $label');
}

Future<void> visibleTap(WidgetTester t, Finder f) async {
  if (f.evaluate().isEmpty) {
    await t.scrollUntilVisible(f, 180, scrollable: find.byType(Scrollable).last, maxScrolls: 16);
  } else {
    await t.ensureVisible(f);
  }
  await t.pump(const Duration(milliseconds: 500));
  await until(t, () => f.hitTestable().evaluate().isNotEmpty, 'tap target');
  await t.tap(f.hitTestable());
  await t.pump(const Duration(milliseconds: 400));
}

final pictureKey = GlobalKey();
Future<void> capture(WidgetTester t, String label) async {
  final path = Platform.environment['IDENTITY_SCREENSHOTS'];
  if (path == null) return;
  await t.pump(const Duration(milliseconds: 650));
  await t.runAsync(() async {
    final img = await (pictureKey.currentContext!.findRenderObject() as RenderRepaintBoundary).toImage(pixelRatio: 2);
    final bytes = await img.toByteData(format: ui.ImageByteFormat.png);
    File('$path/$label.png').writeAsBytesSync(bytes!.buffer.asUint8List());
    img.dispose();
  });
}

Future<({IdentityFixture data, FakeDsh host, DshClient client})> mount(
  WidgetTester t, {
  bool dark = false,
  bool missing = false,
}) async {
  usePhoneView(t);
  if (dark) t.view.physicalSize = const Size(640, 1400);
  SharedPreferences.setMockInitialValues({});
  final old = HttpOverrides.current;
  HttpOverrides.global = CompanionOfflineHttpOverrides();
  addTearDown(() => HttpOverrides.global = old);
  final data = IdentityFixture()..missing = missing;
  final host = (await t.runAsync(FakeDsh.start))!;
  host.customOwnerHttp = data.handle;
  final client = (await t.runAsync(() async {
    final conn = DshConnection(host.baseUri);
    await conn.login(FakeDsh.token);
    final c = DshClient(conn);
    await c.mux.ready();
    return c;
  }))!;
  addTearDown(() async {
    await client.close();
    await host.close();
  });
  await t.pumpWidget(
    RepaintBoundary(
      key: pictureKey,
      child: testApp(
        Scaffold(
          body: HubIdentityTab(client: client, boundHost: HostRef.local),
        ),
        brightness: dark ? Brightness.dark : Brightness.light,
        overrides: [
          activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
        ],
      ),
    ),
  );
  await until(t, () => find.byKey(const ValueKey('identity-soul-card')).evaluate().isNotEmpty);
  return (data: data, host: host, client: client);
}

void main() {
  setUpAll(loadTestFonts);
  test('native profile and memory parser reject unsafe avatar and fake source', () {
    expect(() => checkedAvatarRef({'kind': 'pet', 'id': 'https://invalid'}), throwsFormatException);
    expect(
      () => checkedCuratedMemory({'source': 'client-cache', 'entries': [], 'markdown': ''}),
      throwsFormatException,
    );
  });
  testWidgets('profile, raw SOUL, explicit save, growth and version history over real owner loopback', (t) async {
    final f = await mount(t);
    final data = f.data;
    await until(t, () => find.text('合成人物-知遥').evaluate().isNotEmpty, 'native identity');
    await capture(t, 'identity-home-light');
    await visibleTap(t, find.byKey(const ValueKey('identity-profile-edit')));
    await t.enterText(find.byKey(const ValueKey('identity-name-input')), '新的合成知遥');
    await visibleTap(t, find.byKey(const ValueKey('identity-profile-save')));
    await until(
      t,
      () => data.name == '新的合成知遥' && find.byKey(const ValueKey('identity-name-input')).evaluate().isEmpty,
      'host profile write',
    );
    await until(t, () => find.text('新的合成知遥').evaluate().isNotEmpty);
    expect(data.name, '新的合成知遥');
    expect(data.posts.single['expectedRevision'], 1);
    await visibleTap(t, find.byKey(const ValueKey('identity-soul-card')));
    await until(t, () => find.byKey(const ValueKey('identity-markdown')).evaluate().isNotEmpty);
    await capture(t, 'identity-soul-light');
    await visibleTap(t, find.byKey(const ValueKey('identity-soul-edit')));
    final newSoul = '# 新的合成人设\n保留原主人规则。';
    await t.enterText(find.byKey(const ValueKey('identity-soul-markdown-input')), newSoul);
    await visibleTap(t, find.byKey(const ValueKey('identity-soul-save')));
    expect(data.posts.length, 1);
    await visibleTap(t, find.text('确认并保存'));
    await until(t, () => find.text('主人已确认').evaluate().isNotEmpty);
    expect(data.soul, newSoul);
    expect(data.posts.last['confirm'], true);
    await until(t, () => find.byKey(const ValueKey('identity-growth-switch')).evaluate().isNotEmpty);
    await visibleTap(
      t,
      find.descendant(of: find.byKey(const ValueKey('identity-growth-switch')), matching: find.byType(Switch)),
    );
    await visibleTap(t, find.text('确认'));
    await until(
      t,
      () =>
          data.growth &&
          find.byType(AlertDialog).evaluate().isEmpty &&
          find
              .descendant(of: find.byKey(const ValueKey('identity-growth-switch')), matching: find.byType(Switch))
              .evaluate()
              .isNotEmpty,
    );
    await until(t, () {
      final accept = find.widgetWithText(FilledButton, '确认采用');
      return accept.evaluate().isNotEmpty && t.widget<FilledButton>(accept).onPressed != null;
    }, 'growth readback complete');
    await visibleTap(t, find.text('确认采用'));
    await visibleTap(t, find.text('确认'));
    await until(t, () => data.proposals.single['status'] == 'accepted');
    expect(data.history.map((x) => x['action']), ['profile.save', 'soul.save', 'growth.configure', 'proposal.review']);
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.runAsync(f.client.close);
    await t.pump(const Duration(seconds: 26));
  });
  testWidgets('curated memory filters, document view, CAS editing and native forget on narrow dark screen', (t) async {
    final f = await mount(t, dark: true);
    final data = f.data;
    await until(t, () => find.text('合成人物-知遥').evaluate().isNotEmpty);
    await capture(t, 'identity-home-320-dark');
    await visibleTap(t, find.byKey(const ValueKey('identity-memory-card')));
    await until(t, () => find.byKey(const ValueKey('identity-curated-mem-fact')).evaluate().isNotEmpty);
    await capture(t, 'identity-memory-320-dark');
    await visibleTap(t, find.byKey(const ValueKey('identity-memory-more')));
    await until(t, () => find.byKey(const ValueKey('identity-curated-mem-commit')).evaluate().isNotEmpty);
    await visibleTap(t, find.byKey(const ValueKey('identity-memory-markdown')));
    await until(t, () => find.byKey(const ValueKey('identity-markdown')).evaluate().isNotEmpty);
    await capture(t, 'identity-memory-document-320-dark');
    Navigator.of(t.element(find.byKey(const ValueKey('identity-markdown')))).pop();
    await t.pump(const Duration(milliseconds: 500));
    await visibleTap(t, find.byKey(const ValueKey('identity-memory-category-preference')));
    final row = find.byKey(const ValueKey('identity-curated-mem-pref'));
    await until(t, () => row.evaluate().isNotEmpty);
    expect(find.byKey(const ValueKey('identity-curated-mem-fact')), findsNothing);
    await visibleTap(t, find.descendant(of: row, matching: find.text('编辑')));
    await t.enterText(find.byKey(const ValueKey('identity-memory-edit-input')), '合成修改：喜欢实证汇报');
    await visibleTap(t, find.byKey(const ValueKey('identity-memory-edit-save')));
    await until(t, () => data.entries.any((x) => x['text'] == '合成修改：喜欢实证汇报'));
    await until(t, () => find.text('合成修改：喜欢实证汇报').evaluate().isNotEmpty);
    expect(data.posts.last['expectedVersion'], 'v1');
    final replacedRow = find.byKey(const ValueKey('identity-curated-mem-pref-edited'));
    await until(t, () {
      final button = find.descendant(of: replacedRow, matching: find.widgetWithText(TextButton, '遗忘'));
      return button.evaluate().isNotEmpty && t.widget<TextButton>(button).onPressed != null;
    });
    await visibleTap(t, find.descendant(of: replacedRow, matching: find.text('遗忘')));
    expect(data.entries.length, 3);
    await visibleTap(t, find.text('确认遗忘'));
    await until(t, () => data.entries.length == 2);
    await until(t, () => find.text('当前分类没有符合条件的精选记忆。').evaluate().isNotEmpty);
    expect(data.posts.last['expectedVersion'], 'v2');
    expect(data.posts.last['action'], 'entry.forget');
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.runAsync(f.client.close);
    await t.pump(const Duration(seconds: 26));
  });
  testWidgets('durable owner archive private search and exact readback with explicit classification and forget', (t) async {
    final f=await mount(t, dark: true);
    final data=f.data;
    data.entries.add({'id':'mem-legacy','version':'v1','category':'uncategorized','text':'合成未分类星云','source':{'kind':'owner'},'observedAt':stamp,'reliability':'owner-exact'});
    await until(t,()=>find.text('合成人物-知遥').evaluate().isNotEmpty);
    await visibleTap(t,find.byKey(const ValueKey('identity-durable-memory')));
    await until(t,()=>find.byKey(const ValueKey('identity-durable-mem-fact')).evaluate().isNotEmpty);
    await visibleTap(t,find.byKey(const ValueKey('identity-memory-more')));
    final row=find.byKey(const ValueKey('identity-durable-mem-legacy'));
    await until(t,()=>row.evaluate().isNotEmpty);
    await capture(t,'durable-memory-320-dark');
    await visibleTap(t,row);
    await until(t,()=>find.text('当前版本：v1').evaluate().isNotEmpty);
    await visibleTap(t,find.text('确认分类'));
    await visibleTap(t,find.widgetWithText(SimpleDialogOption,'事实'));
    await until(t,()=>data.entries.singleWhere((x)=>x['id']=='mem-legacy')['category']=='fact');
    await until(t,()=>find.byKey(const ValueKey('identity-durable-search')).evaluate().isNotEmpty);
    await t.enterText(find.byKey(const ValueKey('identity-durable-search')),'星云');
    await t.testTextInput.receiveAction(TextInputAction.search); await t.pump();
    await until(t,()=>row.evaluate().isNotEmpty);
    expect(find.byKey(const ValueKey('identity-durable-mem-fact')),findsNothing);
    await visibleTap(t,row);
    await until(t,()=>find.text('当前版本：v2').evaluate().isNotEmpty);
    await visibleTap(t,find.text('永久遗忘'));
    expect(find.textContaining('合成未分类星云'),findsWidgets);
    expect(data.entries.any((x)=>x['id']=='mem-legacy'),isTrue);
    await visibleTap(t,find.text('确认遗忘'));
    await until(t,()=>!data.entries.any((x)=>x['id']=='mem-legacy'));
    await until(t,()=>find.text('当前查询没有符合条件的长期记忆。').evaluate().isNotEmpty);
    final action=data.posts.lastWhere((x)=>x['action']=='entry.forget');
    expect(action['expectedVersion'],'v2');expect(action['view'],'durable');expect(action['confirm'],isTrue);
    expect(t.takeException(),isNull);
    await t.pumpWidget(const SizedBox.shrink()); await t.runAsync(f.client.close); await t.pump(const Duration(seconds:26));
  });
  testWidgets('older or unauthorized Host cannot create a fake persona; original settings remains accessible', (
    t,
  ) async {
    final f = await mount(t, missing: true);
    await until(t, () => find.textContaining('此宿主尚未提供').evaluate().isNotEmpty);
    expect(find.byKey(const ValueKey('identity-profile-edit')), findsNothing);
    expect(find.byKey(const ValueKey('identity-advanced-memory')), findsOneWidget);
    expect(f.data.posts, isEmpty);
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.runAsync(f.client.close);
    await t.pump(const Duration(seconds: 26));
  });
  testWidgets(
    'real isolated native profile and curated memory owner UI',
    (t) async {
      usePhoneView(t);
      t.view.physicalSize = const Size(640, 1400);
      SharedPreferences.setMockInitialValues({});
      final base = Uri.parse(Platform.environment['ZY_PERSONA_BASE_URL']!);
      expect(base.host, '127.0.0.1');
      final old = HttpOverrides.current;
      HttpOverrides.global = CompanionOfflineHttpOverrides();
      addTearDown(() => HttpOverrides.global = old);
      final client = (await t.runAsync(
        () => DshClient.connect(
          launchUrl: base
              .replace(path: '/', queryParameters: {'token': Platform.environment['ZY_PERSONA_TEST_TOKEN']!})
              .toString(),
        ),
      ))!;
      addTearDown(client.close);
      final api = HubIdentityApi(client);
      final initial = (await t.runAsync(api.profile))!;
      final initialMemory = (await t.runAsync(() => api.memories(category: 'fact')))!;
      final fact = (initialMemory['entries'] as List).first as Map;
      expect(fact['text'], isNotEmpty);
      final pack = (await t.runAsync(() => PetPack.load('spark')))!;
      final previousSheets = PetSheets.enabled;
      PetSheets.enabled = true;
      addTearDown(() {
        PetSheets.instance.clear();
        PetSheets.enabled = previousSheets;
      });
      // Test config normally disables pet imagery for non-pet UI tests.
      // Here load the actual bundled avatar, not an illustrative substitute.
      await t.runAsync(() async {
        final image = await PetSheets.instance.load(pack, pack.animFor(PetStateName.idle), rootBundle);
        image.dispose();
      });
      await t.pumpWidget(
        RepaintBoundary(
          key: pictureKey,
          child: testApp(
            PetHub(pack: pack),
            brightness: Brightness.dark,
            overrides: [
              activeConnectionProvider.overrideWithValue(AsyncData(HostConnection(client: client, isLocal: true))),
            ],
          ),
        ),
      );
      await visibleTap(t, find.byKey(const ValueKey('pet-hub-tab-4')));
      await until(
        t,
        () =>
            find.byKey(const ValueKey('identity-profile-edit')).evaluate().isNotEmpty &&
            !find.byType(LinearProgressIndicator).evaluate().isNotEmpty,
        'real identity',
      );
      await until(
        t,
        () => find.byType(PetSprite).evaluate().any((element) {
          final state = (element as StatefulElement).state;
          return state is PetSpriteState && state.shown != null;
        }),
        'actual bundled avatar decoded and rendered',
      );
      await capture(t, 'identity-native-home-320-dark');
      await visibleTap(t, find.byKey(const ValueKey('identity-profile-edit')));
      await t.enterText(find.byKey(const ValueKey('identity-name-input')), 'Synthetic A1 profile');
      await visibleTap(t, find.byKey(const ValueKey('identity-avatar-picker')));
      await visibleTap(t, find.text('未设置').last);
      await visibleTap(t, find.byKey(const ValueKey('identity-profile-save')));
      await until(
        t,
        () =>
            find.text('Synthetic A1 profile').evaluate().isNotEmpty &&
            find.byKey(const ValueKey('identity-name-input')).evaluate().isEmpty,
        'native profile readback',
      );
      final renamed = (await t.runAsync(api.profile))!;
      expect(renamed['revision'], isNot(initial['revision']));
      expect(renamed['displayName'], 'Synthetic A1 profile');
      expect(renamed['avatarRef'], isNull);
      await until(t, () {
        final editButton = find.byKey(const ValueKey('identity-profile-edit'));
        return editButton.hitTestable().evaluate().isNotEmpty &&
            t.widget<OutlinedButton>(editButton).onPressed != null &&
            find.byType(BottomSheet).evaluate().isEmpty;
      });
      await visibleTap(t, find.byKey(const ValueKey('identity-profile-edit')));
      await until(
        t,
        () => find.byKey(const ValueKey('identity-avatar-picker')).evaluate().isNotEmpty,
        'profile editor reopened',
      );
      await visibleTap(t, find.byKey(const ValueKey('identity-avatar-picker')));
      await until(t, () => find.text('内置宠物 · spark').hitTestable().evaluate().isNotEmpty);
      await visibleTap(t, find.text('内置宠物 · spark').last);
      await visibleTap(t, find.byKey(const ValueKey('identity-profile-save')));
      await until(
        t,
        () =>
            find.byKey(const ValueKey('identity-avatar-picker')).evaluate().isEmpty &&
            !find.byType(LinearProgressIndicator).evaluate().isNotEmpty,
      );
      final avatarRestored = (await t.runAsync(api.profile))!;
      expect(avatarRestored['avatarRef'], {'kind': 'builtin', 'id': 'spark'});
      expect(avatarRestored['revision'], isNot(renamed['revision']));
      await visibleTap(t, find.byKey(const ValueKey('identity-soul-card')));
      await until(t, () => find.byKey(const ValueKey('identity-markdown')).evaluate().isNotEmpty);
      await capture(t, 'identity-native-soul-320-dark');
      await visibleTap(t, find.byKey(const ValueKey('identity-soul-edit')));
      const newSoul = '# Synthetic A1 owner persona\nOnly isolated test.';
      await t.enterText(find.byKey(const ValueKey('identity-soul-markdown-input')), newSoul);
      await capture(t, 'identity-native-soul-edit-320-dark');
      await visibleTap(t, find.byKey(const ValueKey('identity-soul-save')));
      await visibleTap(t, find.text('确认并保存'));
      await until(
        t,
        () =>
            find.byKey(const ValueKey('identity-soul-markdown-input')).evaluate().isEmpty &&
            find.byKey(const ValueKey('identity-markdown')).evaluate().isNotEmpty,
        'SOUL native save',
      );
      final p = (await t.runAsync(api.profile))!;
      expect(p['soulMarkdown'], newSoul);
      expect(p['revision'], isNot(renamed['revision']));
      Navigator.of(t.element(find.byKey(const ValueKey('identity-markdown')))).pop();
      await t.pump(const Duration(milliseconds: 500));
      await until(t, () => find.byKey(const ValueKey('identity-memory-card')).hitTestable().evaluate().isNotEmpty);
      await visibleTap(t, find.byKey(const ValueKey('identity-memory-card')));
      await until(t, () => find.byKey(const ValueKey('identity-memory-category-fact')).evaluate().isNotEmpty);
      await visibleTap(t, find.byKey(const ValueKey('identity-memory-category-fact')));
      final row = find.byKey(ValueKey('identity-curated-${fact['id']}'));
      await until(t, () => row.evaluate().isNotEmpty, 'native fact entry');
      await capture(t, 'identity-native-memory-320-dark');
      await visibleTap(t, find.descendant(of: row, matching: find.text('编辑')));
      const updated = 'Synthetic A1 revised exact memory';
      await t.enterText(find.byKey(const ValueKey('identity-memory-edit-input')), updated);
      await visibleTap(t, find.byKey(const ValueKey('identity-memory-edit-save')));
      await until(t, () => find.text(updated).evaluate().isNotEmpty && row.evaluate().isEmpty, 'native replacement ID');
      final fresh = (await t.runAsync(() => api.memories(category: 'fact')))!;
      final newEntry = (fresh['entries'] as List).singleWhere((x) => x['text'] == updated) as Map;
      expect(newEntry['id'], isNot(fact['id']));
      expect(newEntry['version'], isNot(fact['version']));
      final newRow = find.byKey(ValueKey('identity-curated-${newEntry['id']}'));
      await until(t, () {
        final forget = find.descendant(of: newRow, matching: find.widgetWithText(TextButton, '遗忘'));
        return forget.evaluate().isNotEmpty &&
            t.widget<TextButton>(forget).onPressed != null &&
            find.byType(AlertDialog).evaluate().isEmpty;
      }, 'native replacement row enabled');
      await capture(t, 'identity-native-memory-updated-320-dark');
      await visibleTap(t, find.descendant(of: newRow, matching: find.text('遗忘')));
      await visibleTap(t, find.text('确认遗忘'));
      await until(t, () => newRow.evaluate().isEmpty && find.byType(AlertDialog).evaluate().isEmpty, 'native forget');
      final after = (await t.runAsync(() => api.memories(category: 'fact')))!;
      expect((after['entries'] as List).any((x) => x['id'] == newEntry['id'] || x['id'] == fact['id']), false);
      await capture(t, 'identity-native-memory-forget-320-dark');
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
      await t.runAsync(client.close);
      await t.pump(const Duration(seconds: 26));
    },
    skip: Platform.environment['ZY_PERSONA_BASE_URL'] == null,
    timeout: const Timeout(Duration(minutes: 5)),
  );
  testWidgets('profile and SOUL conflict never repeat a stale write; long drafts are not silently truncated', (
    t,
  ) async {
    final f = await mount(t);
    final data = f.data;
    await until(t, () => find.text('合成人物-知遥').evaluate().isNotEmpty);
    await visibleTap(t, find.byKey(const ValueKey('identity-profile-edit')));
    final tooLong = 'x' * 81;
    final nameInput = find.byKey(const ValueKey('identity-name-input'));
    await t.enterText(nameInput, tooLong);
    expect(
      t.widget<EditableText>(find.descendant(of: nameInput, matching: find.byType(EditableText))).controller.text,
      tooLong,
    );
    expect(t.widget<FilledButton>(find.byKey(const ValueKey('identity-profile-save'))).onPressed, isNull);
    Navigator.of(t.element(nameInput)).pop();
    await until(t, () => nameInput.evaluate().isEmpty);
    await visibleTap(t, find.byKey(const ValueKey('identity-soul-card')));
    await until(t, () => find.byKey(const ValueKey('identity-markdown')).evaluate().isNotEmpty);
    await visibleTap(t, find.byKey(const ValueKey('identity-soul-edit')));
    final editInput = find.byKey(const ValueKey('identity-soul-markdown-input'));
    final oversized = 'x' * 24001;
    await t.enterText(editInput, oversized);
    expect(
      t
          .widget<EditableText>(find.descendant(of: editInput, matching: find.byType(EditableText)))
          .controller
          .text
          .length,
      24001,
    );
    expect(t.widget<FilledButton>(find.byKey(const ValueKey('identity-soul-save'))).onPressed, isNull);
    await t.enterText(editInput, '未保存合成草稿');
    data.conflict = true;
    await visibleTap(t, find.byKey(const ValueKey('identity-soul-save')));
    await visibleTap(t, find.text('确认并保存'));
    await until(t, () => find.textContaining('宿主版本已变化').evaluate().isNotEmpty);
    expect(data.posts.length, 1);
    expect(data.source, 'source-pending');
    expect(
      t.widget<EditableText>(find.descendant(of: editInput, matching: find.byType(EditableText))).controller.text,
      '未保存合成草稿',
    );
    expect(t.widget<FilledButton>(find.byKey(const ValueKey('identity-soul-save'))).onPressed, isNull);
    await t.pumpWidget(const SizedBox.shrink());
    await t.runAsync(f.client.close);
    await t.pump(const Duration(seconds: 26));
  });
}
