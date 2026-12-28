// EC0.14 视觉证据：五页 / 经典与玻璃双主题 / 左抽屉。
// （键盘升降与输入框贴底间距由 ec014_feedback_test 做几何断言，不在此截图。）
// 这些是 Flutter 测试引擎渲染的界面截图（真实 widget 树 + 真实字体），
// 不是 iOS/Android 真机截图；真机验收仍需主人在设备上确认。

import 'dart:io';
import 'dart:ui' as ui;

import 'package:dsh_app/pets/pet_prefs.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/pets/pet_state.dart';
import 'package:dsh_app/pets/pet_signals.dart' show petPackProvider;
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/home_tabs_state.dart';
import 'package:dsh_app/state/session_attention_state.dart';
import 'package:dsh_app/state/sessions_state.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/shell_skin_state.dart';
import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:dsh_app/ui/shell/home_shell.dart';
import 'package:dsh_app/ui/shell/home_header.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart' show rootBundle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../drawer/support.dart' show FixedPending;
import '../pets/support.dart' show deepy;
import 'golden_harness.dart';

const _out = 'build/ec014-shots';

Future<void> _shot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(key));
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 2);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    final dir = Directory(_out);
    if (!dir.existsSync()) dir.createSync(recursive: true);
    File('$_out/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  });
}

class _LoadedPet extends PetPrefsController {
  @override
  PetPrefs build() => const PetPrefs(loaded: true);
}

/// Static zy-life fixtures for the screenshot harness: no host connection is
/// opened, so the chat transport stays out of the shell render.
class _ShotZyApi extends ZyLifeApi {
  _ShotZyApi() : super(null);

  @override
  Future<ZyLifeCatalog> catalog() async => const ZyLifeCatalog(
    contract: 'zy-life/1',
    capabilities: {'feed-items', 'feed-instruction', 'feed-feedback', 'feed-to-idea', 'ideas', 'goals'},
    mediaSupported: false,
  );

  @override
  Future<ZyFeedInstruction> readFeedInstruction() async =>
      const ZyFeedInstruction(text: '关注阳江本地天气与开源 AI 动态', version: 1);

  @override
  Future<ZyPage<ZyFeedItem>> listFeed({String? cursor, int limit = 30}) async => ZyPage(
    items: [
      ZyFeedItem(
        id: 'feed-0001',
        title: '阳江今日天气与出行提示',
        summary: '受冷空气影响，今日气温下降并有阵雨，出门记得带伞。',
        whyCreated: '你关注本地天气与出行',
        verification: 'verified',
        freshness: 'fresh',
        read: false,
        linkedGoalIds: const [],
        linkedTaskIds: const [],
        sourceTitle: '本地天气',
        sourceUrl: 'https://example.com/weather',
        createdAt: DateTime(2026, 12, 26),
      ),
      ZyFeedItem(
        id: 'feed-0002',
        title: '开源 AI 工具本周更新',
        summary: '几款常用本地推理工具发布新版本，支持更长的上下文。',
        whyCreated: '近期对话里多次提到开源 AI',
        verification: 'unverified',
        freshness: 'fresh',
        read: false,
        linkedGoalIds: const [],
        linkedTaskIds: const [],
        sourceTitle: '开源周报',
        sourceUrl: 'https://example.com/ai',
        createdAt: DateTime(2026, 12, 26),
      ),
    ],
    nextCursor: null,
  );

  @override
  Future<ZyPage<ZyIdea>> listIdeas({String? cursor, int limit = 30, String? status, String? source}) async => ZyPage(
    items: [
      ZyIdea(
        id: 'idea-0001',
        title: '整理一份本地出行清单',
        description: '结合天气与交通信息整理可执行的出行建议。',
        status: 'open',
        sourceKind: 'manual',
        createdAt: DateTime(2026, 12, 26),
      ),
      ZyIdea(
        id: 'idea-0002',
        title: '调研本地开源 AI 活动',
        description: '看看近期是否有可以参加的技术交流。',
        status: 'adopted',
        sourceKind: 'feed',
        relatedFeedId: 'feed-0002',
        createdAt: DateTime(2026, 12, 26),
      ),
    ],
    nextCursor: null,
  );

  @override
  Future<ZyPage<ZyGoal>> listGoals({String? cursor, int limit = 30}) async => ZyPage(
    items: [
      ZyGoal(
        id: 'goal-0001',
        title: '每周跑步三次',
        description: '坚持有氧运动。',
        category: 'health',
        phase: 'active',
        stage: 'in_progress',
        nextStep: '预约周三傍晚的 5 公里',
        important: false,
        evidenceCount: 1,
        latestEvidence: '已完成第一次 5 公里',
        sourceKind: 'manual',
      ),
      ZyGoal(
        id: 'goal-0002',
        title: '学习 Flutter 动画',
        description: '掌握隐式与显式动画。',
        category: 'study',
        phase: 'paused',
        stage: 'review',
        nextStep: '完成动画课程第三课',
        important: false,
        evidenceCount: 2,
        latestEvidence: '完成前两课并做了笔记',
        sourceKind: 'idea',
      ),
    ],
    nextCursor: null,
  );
}

void main() {
  final key = GlobalKey();

  setUp(() => SharedPreferences.setMockInitialValues({}));

  Future<void> pumpShell(WidgetTester tester, {Brightness brightness = Brightness.light}) async {
    final enabled = PetSheets.enabled;
    PetSheets.enabled = true;
    addTearDown(() {
      PetSheets.instance.clear();
      PetSheets.enabled = enabled;
    });
    await tester.runAsync(() async {
      final image = await PetSheets.instance.load(deepy, deepy.animFor(PetStateName.idle), rootBundle);
      image.dispose();
    });
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(390 * 2, 844 * 2);
    tester.view.padding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
    tester.view.viewPadding = const FakeViewPadding(top: 59 * 2, bottom: 34 * 2);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: goldenApp(
        home: const HomeShell(),
        brightness: brightness,
        animations: true,
        overrides: [
          localRuntimeProvider.overrideWith(
            () => FakeRuntime(const LocalRuntimeState(loaded: true, status: runningStatus)),
          ),
          settingsProvider.overrideWith(() => FakeSettings(const AppSettings(loaded: true))),
          sessionsProvider.overrideWith(() => FakeSessions(sampleSessions())),
          if (brightness == Brightness.dark) ...[
            pendingInteractionsProvider.overrideWith(() => FixedPending({'s2': PendingKind.approval})),
            unreadSessionIdsProvider.overrideWithValue({'s3'}),
          ],
          petPrefsProvider.overrideWith(_LoadedPet.new),
          petPackProvider.overrideWith((_, _) async => deepy),
          zyLifeApiProvider.overrideWithValue(_ShotZyApi()),
        ],
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 450));
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 80));
    }
    // PetLayer settles its perch after a few geometry frames.
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 60));
    }
  }

  Future<void> tapTab(WidgetTester tester, HomeTab tab) async {
    await tester.tap(find.byKey(ValueKey('home-bottom-${tab.id}')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 450));
    // Allow the newly visible stage to measure its perch and paint the sprite.
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 60));
    }
  }

  testWidgets('five pages align below the status bar with a centered pet', (tester) async {
    await pumpShell(tester);
    final expected = tester.getRect(find.byType(HomePetBar));
    expect(expected.top, 59);
    Rect action(String key) => tester.getRect(find.byKey(ValueKey(key)));
    final menu = action('companion-drawer-open');
    final settings = action('companion-panel-open');
    expect(menu.size, const Size.square(44));
    expect(settings.size, menu.size);
    expect(settings.center.dy, menu.center.dy);
    expect(expected.right - settings.right, menu.left - expected.left);
    for (final tab in HomeTab.values) {
      if (tab != HomeTab.companion) await tapTab(tester, tab);
      final bar = tab == HomeTab.chat ? find.byKey(const ValueKey('chat-header-bar')) : find.byType(HomePetBar);
      if (tab == HomeTab.chat) expect(action('chat-menu'), menu);
      final rect = tester.getRect(bar);
      expect(rect.top, expected.top, reason: tab.id);
      expect(rect.height, expected.height, reason: tab.id);
      final pet = find.byKey(const ValueKey('pet-body'));
      expect(pet, findsOneWidget, reason: tab.id);
      expect(tester.getCenter(pet).dx, closeTo(rect.center.dx, 12), reason: tab.id);
      expect(tester.getCenter(pet).dy, inInclusiveRange(rect.top, rect.bottom), reason: tab.id);
    }
  });

  testWidgets('classic five pages and glass skin', (tester) async {
    await pumpShell(tester);
    expect(find.byKey(const ValueKey('pet-body')), findsOneWidget, reason: 'chat page should show the migrated pet');
    await _shot(tester, key, '01-classic-chat');

    await tapTab(tester, HomeTab.chat);
    await _shot(tester, key, '02-classic-work');
    await tapTab(tester, HomeTab.feed);
    await _shot(tester, key, '03-classic-feed');
    await tapTab(tester, HomeTab.ideas);
    await _shot(tester, key, '04-classic-ideas');
    await tapTab(tester, HomeTab.goals);
    await _shot(tester, key, '05-classic-goals');

    // 左抽屉（全局）
    await tester.dragFrom(const Offset(12, 420), const Offset(240, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '06-classic-drawer');
    await tester.tapAt(const Offset(380, 200));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    // 即时切到玻璃主题
    final container = ProviderScope.containerOf(tester.element(find.byType(HomeShell)));
    await container.read(shellSkinProvider.notifier).select(ShellSkin.glass);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 450));
    await _shot(tester, key, '07-glass-goals');

    await tapTab(tester, HomeTab.feed);
    await _shot(tester, key, '08-glass-feed');
    await tapTab(tester, HomeTab.companion);
    await _shot(tester, key, '09-glass-chat');

    await tester.dragFrom(const Offset(12, 420), const Offset(240, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await _shot(tester, key, '10-glass-drawer');
  });

  testWidgets('glass skin on dark', (tester) async {
    SharedPreferences.setMockInitialValues({'appearance.shell_skin': 'glass'});
    await pumpShell(tester, brightness: Brightness.dark);
    await tester.pump(const Duration(milliseconds: 200));
    await _shot(tester, key, '11-glass-dark-chat');
    await tapTab(tester, HomeTab.feed);
    await tester.pump(const Duration(milliseconds: 450));
    await tester.tap(find.byKey(const ValueKey('home-feed-menu')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump(const Duration(milliseconds: 450));
    await tester.pump(const Duration(milliseconds: 450));
    expect(tester.getSize(find.byKey(const ValueKey('drawer-source-filter-all'))).height, greaterThan(0));
    await _shot(tester, key, '12-glass-dark-drawer');
  });
}
