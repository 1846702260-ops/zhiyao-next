// 陪聊页只是一个门口：进这一页、切前后台，它都不该自己出门。
//
// 钉住的是「没主动开社交就什么都不发」：在 shell 里点进陪聊、来回切前后台，
// 没有心跳 / 信箱 / 托管的请求，也没有打开本地社交库、没有读网络客户端。
// 最后一条是正向对照：同一套探针在分享打开时看得到心跳 POST，证明探针没瞎。

import 'package:dsh_app/companion/social/companion_social_controller.dart';
import 'package:dsh_app/companion/social/social_client.dart';
import 'package:dsh_app/companion/social/social_models.dart';
import 'package:dsh_app/companion/social/social_pulse.dart';
import 'package:dsh_app/companion/social/social_pulse_cadence.dart';
import 'package:dsh_app/companion/social/social_store.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqlite3/sqlite3.dart' show sqlite3;

import '../companion/social/social_fakes.dart';
import 'golden_harness.dart';

/// Every way the porch could leave the phone, counted.
class _Probe {
  final requests = <String>[];
  int clientReads = 0;
  int storeOpens = 0;

  List<Override> overrides({required SocialStore store}) => [
    socialClientProvider.overrideWith((ref) {
      clientReads++;
      return SocialClient(
        origin: Uri.parse('https://relay.invalid'),
        httpClient: MockClient((request) async {
          requests.add('${request.method} ${request.url.path}');
          return http.Response('{"online":1,"today":1,"at":1}', 200);
        }),
      );
    }),
    socialStoreProvider.overrideWith((ref) async {
      storeOpens++;
      return store;
    }),
  ];
}

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  testWidgets('旧库升级新增托管上限后，默认不联网', (tester) async {
    final db = sqlite3.openInMemory();
    db.execute('''CREATE TABLE settings (
      id INTEGER PRIMARY KEY, pace TEXT NOT NULL DEFAULT 'manual', days INTEGER NOT NULL DEFAULT 2,
      cap INTEGER DEFAULT 1, pulse INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
      card TEXT, wire TEXT, draft TEXT, revision INTEGER NOT NULL DEFAULT 0,
      hosting_revision INTEGER NOT NULL DEFAULT 0, hosting_dirty INTEGER NOT NULL DEFAULT 0);
      INSERT INTO settings (id,days) VALUES (1,4);''');
    final store = SocialStore(db);
    addTearDown(store.close);
    expect(store.hostDailyCap, 5);
    expect(db.select('SELECT days,pulse FROM settings').single.values.toList(), [4, 0]);
    final probe = _Probe();
    final open = await _pumpShell(tester, probe: probe, store: store);
    await _goTo(tester, open, 'companion');
    await _backgroundAndBack(tester);
    expect(probe.requests, isEmpty);
    expect(probe.clientReads, 0);
  });

  testWidgets('新装：走进陪聊、来回切前后台，都不发请求也不建库', (tester) async {
    final probe = _Probe();
    final store = SocialStore(sqlite3.openInMemory());
    addTearDown(store.close);

    final open = await _pumpShell(tester, probe: probe, store: store);
    await _goTo(tester, open, 'companion');
    expect(find.byKey(const ValueKey('companion-home-page')).hitTestable(), findsOneWidget);

    await _backgroundAndBack(tester);
    await _goTo(tester, open, 'overview');
    await _goTo(tester, open, 'companion');
    await _goTo(tester, open, 'chat');
    await _backgroundAndBack(tester);

    expect(probe.requests, isEmpty, reason: '陪聊页不发心跳、不收信箱、不托管卡片');
    expect(probe.storeOpens, 0, reason: '不打开社交库');
    expect(probe.clientReads, 0, reason: '连客户端都不该被构造');
  });

  testWidgets('旧设置：以前用过社交但分享关着、小屋收起，也不发请求', (tester) async {
    final probe = _Probe();
    final store = SocialStore(sqlite3.openInMemory())..setSharePulse(false);
    addTearDown(store.close);
    final social = FakeSocialController(const CompanionSocialState(ready: true, sharePulse: false, hidden: true));

    final open = await _pumpShell(
      tester,
      probe: probe,
      store: store,
      overrides: [companionSocialProvider.overrideWith(() => social)],
    );
    await _goTo(tester, open, 'companion');
    await _backgroundAndBack(tester);
    await _goTo(tester, open, 'chat');
    await _backgroundAndBack(tester);

    expect(probe.requests, isEmpty);
    expect(probe.storeOpens, 0);
    expect(probe.clientReads, 0);
    expect(social.calls, isEmpty, reason: '没有任何同步、托管或信箱动作');
  });

  testWidgets('对照：分享打开时，同一套探针看得到心跳 POST', (tester) async {
    final binding = TestWidgetsFlutterBinding.ensureInitialized();
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    addTearDown(() => binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed));

    final probe = _Probe();
    final store = SocialStore(sqlite3.openInMemory())..setSharePulse(true);
    addTearDown(store.close);
    final started = binding.clock.now();
    final phone = ProviderContainer(
      overrides: [
        ...probe.overrides(store: store),
        socialPulseCadenceProvider.overrideWithValue(SocialPulseCadence(() => binding.clock.now().difference(started))),
      ],
    );

    final feed = StreamProvider.autoDispose<OceanPulse?>((ref) => watchSocialPulse(ref, enabled: () => true));
    final sub = phone.listen(feed, (_, _) {});
    try {
      await tester.pump(Duration.zero);
      expect(probe.requests, contains('POST /api/ocean/v1/pulse'), reason: '探针能看到心跳');
      expect(probe.storeOpens, 1);
    } finally {
      sub.close();
      await tester.pump(Duration.zero);
      phone.dispose();
      await tester.pump(Duration.zero);
    }
  });
}

Future<VoidCallback> _pumpShell(
  WidgetTester tester, {
  required _Probe probe,
  required SocialStore store,
  List<Override> overrides = const [],
}) async {
  VoidCallback? opener;
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(390 * 2, 844 * 2);
  tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    goldenApp(
      home: HomeShell(
        chatBuilder: (open) {
          opener = open;
          return const SizedBox.expand(child: Center(child: Text('chat-body')));
        },
      ),
      brightness: Brightness.light,
      overrides: [
        localRuntimeProvider.overrideWith(
          () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
        ),
        settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
        sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
        ...probe.overrides(store: store),
        ...overrides,
      ],
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
  return opener!;
}

Future<void> _goTo(WidgetTester tester, VoidCallback open, String tab) async {
  if (find.byKey(ValueKey('home-tab-$tab')).hitTestable().evaluate().isEmpty) {
    open();
    await tester.pumpAndSettle();
  }
  await tester.tap(find.byKey(ValueKey('home-tab-$tab')));
  await tester.pumpAndSettle();
}

/// 走完整的生命周期序列（resumed → inactive → hidden → paused → 回来）：
/// 直接 inactive→paused 会被框架当成非法跳变。
Future<void> _backgroundAndBack(WidgetTester tester) async {
  Future<void> step(AppLifecycleState state) async {
    tester.binding.handleAppLifecycleStateChanged(state);
    await tester.pump(const Duration(milliseconds: 16));
  }

  await step(AppLifecycleState.inactive);
  await step(AppLifecycleState.hidden);
  await step(AppLifecycleState.paused);
  await tester.pump(const Duration(seconds: 1));
  await step(AppLifecycleState.hidden);
  await step(AppLifecycleState.inactive);
  await step(AppLifecycleState.resumed);
  await tester.pump(const Duration(seconds: 1));
}
