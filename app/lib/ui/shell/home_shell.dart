// SPDX-FileCopyrightText: 2026 CikeSeven
// SPDX-License-Identifier: MIT
// See THIRD_PARTY_NOTICES.md.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../desktop/platform.dart';
import '../../desktop/ui/desktop_frame.dart';
import '../../links/app_links.dart';
import '../../l10n/l10n.dart';
import '../../pets/overlay_channel.dart' show petOverlayChannelProvider;
import '../../pets/pet_overlay_bridge.dart';
import '../../state/adaptive_layout_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/android_features.dart';
import '../../state/drawer_view_state.dart' show drawerSelectionProvider;
import '../../state/hive_state.dart' show hiveAcrossBridgeProvider;
import '../../state/quick_panel_state.dart';
import '../../state/agent_backend_state.dart';
import '../../state/sessions_state.dart' show currentSessionProvider;
import '../bots/bot_alerts.dart';
import '../common/fluid_bits.dart' show FluidFadeIn;
import '../chat/agent_chat_screen.dart';
import '../chat/chat_screen.dart';
import '../companion/companion_home_page.dart' show CompanionDrawerAction;
import '../companion/muse_chat.dart';
import '../companion/muse_models.dart';
import '../overview/overview_page.dart';
import '../chat/composer_toast.dart' show composerToastGap;
import '../companion/social/social_invite_host.dart';
import '../engine/engine_screen.dart';
import '../engine/reset_outcome.dart';
import '../features/all_features_page.dart';
import '../forum/forum_link_host.dart';
import '../notify/background_net_host.dart';
import '../notify/background_pause_host.dart';
import '../notify/chat_alert_host.dart';
import '../notify/voice_model_host.dart';
import '../plugins/plugins_screen.dart';
import '../pets/pet_settings_page.dart';
import '../phone/phone_stop_watcher.dart';
import '../phone/system_actions_host.dart';
import '../remote/host_switcher.dart' show showHostSheet;
import '../remote/remote_screen.dart';
import '../safe_mode/safe_mode_notice_listener.dart';
import '../session/agent_conversation_panel.dart' show AgentDetailPanel;
import '../session/session_detail_page.dart';
import '../settings/search/settings_search_page.dart';
import '../settings/settings_screen.dart';
import '../share_code/share_code_host.dart';
import '../tavern/tavern_intake.dart';
import '../star/star_prompt_host.dart';
import '../theme/theme.dart';
import '../update/update_launch_check.dart';
import '../wallpaper/wallpaper_backdrop.dart';
import '../web/dsh_web_launcher.dart';
import 'adaptive/adaptive_layout.dart';
import 'adaptive/adaptive_rail.dart';
import 'adaptive/adaptive_scaffold.dart';
import 'drawer_drag.dart';
import 'quick_panel.dart';
import 'home_tabs_row.dart';
import '../settings/quick_panel_items_sheet.dart' show showQuickPanelItems;
import 'session_search_page.dart' show showSessionSearch;
import 'sessions_drawer.dart';
import 'system_entry_host.dart';

/// Home: the chat screen, with the sessions drawer pulled over it from the left.
///
/// The drawer is driven by one [AnimationController] that a swipe moves
/// continuously (right to open, left to push back, same finger), so the drawer
/// follows the hand instead of playing a canned animation. Only the overlay
/// rebuilds per frame; the chat underneath never does.
///
/// From 840dp wide ([AdaptiveLayout]) the list stays on screen as a rail or a
/// sidebar and 对话详情 is a column beside the chat; ≡ then folds and unfolds
/// the list, and the drawer is only pulled over when the sidebar doesn't fit.
///
/// A left swipe pulls [QuickPanel] over from the right the same way, wherever
/// the drawer's swipe works and what's under the finger has no horizontal drag
/// of its own. Each panel keeps the finger that moved it: neither becomes the
/// other mid-gesture, and open, one covers the chat and the other's swipe.
class HomeShell extends ConsumerStatefulWidget {
  const HomeShell({super.key, this.chatBuilder, this.initiallyOpen = false});

  /// Replaces [ChatScreen] (widget tests use a stand-in).
  @visibleForTesting
  final Widget Function(VoidCallback openDrawer)? chatBuilder;

  /// Starts with the drawer fully open (goldens).
  @visibleForTesting
  final bool initiallyOpen;

  @override
  ConsumerState<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends ConsumerState<HomeShell> with TickerProviderStateMixin {
  late final AnimationController _drawer = AnimationController(
    vsync: this,
    duration: AppMotion.emphasized,
    value: widget.initiallyOpen ? 1 : 0,
  );

  late final AnimationController _quickPanel = AnimationController(vsync: this, duration: AppMotion.emphasized);

  /// Mirrors "drawer at all open" so only PopScope / ExcludeSemantics update on
  /// the 0 ↔ >0 edge without rebuilding ChatScreen, WallpaperBackdrop or drawers.
  late final _drawerOpen = ValueNotifier<bool>(widget.initiallyOpen);

  /// The same for [_quickPanel].
  final _quickPanelOpen = ValueNotifier<bool>(false);
  final _companionAction = ValueNotifier((CompanionDrawerAction.newChat, 0));

  void _runCompanionAction(CompanionDrawerAction action) {
    _companionAction.value = (action, _companionAction.value.$2 + 1);
  }

  late final _openSignals = Listenable.merge([_drawerOpen, _quickPanelOpen]);

  /// The pulled-over drawer's identity bar height: its notices stand above it.
  final _identityBar = ValueNotifier<double>(0);

  /// 「宠物设置」 from the floating pet's menu (every tap, not deduplicated).
  StreamSubscription<void>? _petSettings;

  @override
  void initState() {
    super.initState();
    _drawer.addListener(() => _drawerOpen.value = _drawer.value > 0);
    _quickPanel.addListener(() => _quickPanelOpen.value = _quickPanel.value > 0);
    _petSettings = ref.read(petOverlayChannelProvider).settingsRequests.listen((_) {
      if (mounted) unawaited(PetSettingsPage.open(context));
    });
  }

  @override
  void dispose() {
    unawaited(_petSettings?.cancel());
    _drawer.dispose();
    _quickPanel.dispose();
    _drawerOpen.dispose();
    _quickPanelOpen.dispose();
    _companionAction.dispose();
    _identityBar.dispose();
    super.dispose();
  }

  /// 静止灵动岛的横向宽度（iPhone 14 Pro 起）。系统不提供轮廓，这里用一个
  /// **可验证的布局参数**：两侧抽屉的内沿分别落在岛右沿和岛左沿上，于是两边
  /// 等宽，中间只留出岛本身。它不跟岛的实时提示（接听、录屏的那段伸缩）走。
  static const islandWidth = 125.0;

  /// 两侧抽屉的起点区：屏幕左右各 10%。
  static const edgeShare = 0.10;

  bool get _hasIsland {
    final size = MediaQuery.sizeOf(context);
    final pad = MediaQuery.paddingOf(context);
    // 有岛/刘海的竖屏：顶部安全区够高，底部有手势条。
    return pad.top >= 50 && pad.bottom >= 20 && size.height > size.width;
  }

  /// 左抽屉的内沿（= 右抽屉的内沿，镜像后两侧等宽）。
  double _innerEdge(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    return _hasIsland ? size.width / 2 + islandWidth / 2 : size.width * 0.62;
  }

  /// 手机上两侧镜像：有岛的按岛沿对齐，没有岛的按 0.62 的对称比例；横过来或
  /// 更宽的窗口各用各的内容宽度，不硬拉成半屏。
  bool _mirroredSides(BuildContext context) => _hasIsland || MediaQuery.sizeOf(context).width < 600;

  /// 有岛的手机上，两个抽屉等宽（镜像）；没有岛的手机竖屏退回对称比例。
  ///
  /// 下限 244 是内容的下限：再窄，面板里的分段标题（英文 + 放大字号）就排不
  /// 下了。上限仍旧留 56 给正文。
  double _mirroredWidth(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    return _innerEdge(context).clamp(244.0, size.width - 56);
  }

  /// 左抽屉的宽度：有岛时镜像，其余屏宽用抽屉自己原来的宽度（横屏/平板的
  /// 侧栏宽度），不硬拉成半屏。
  double _drawerWidthFor(BuildContext context) {
    if (_mirroredSides(context)) return _mirroredWidth(context);
    return math.min(
      AdaptiveMetrics.sidebarWidth + MediaQuery.paddingOf(context).left,
      MediaQuery.sizeOf(context).width - 56,
    );
  }

  /// 右抽屉（快捷入口）的宽度，规则同左：有岛镜像，其余同以前。
  double _panelWidthFor(BuildContext context) {
    if (_mirroredSides(context)) return _mirroredWidth(context);
    if (ref.read(homeTabProvider) == HomeTab.companion) return _drawerWidthFor(context);
    final hasConversation =
        ref.read(currentSessionProvider) != null || ref.read(activeAgentBackendProvider) != null;
    return math.min(
      (hasConversation ? QuickPanel.conversationWidth : QuickPanel.width) +
          MediaQuery.paddingOf(context).right,
      MediaQuery.sizeOf(context).width - 56,
    );
  }

  /// 手势所在的正文区（宽度、位置都按它算，不按整个窗口）：分栏时抽屉在
  /// 正文的边沿，而不是窗口的边沿。
  final _deckKey = GlobalKey();
  final _pages = GlobalKey<_PageDeckState>();

  Rect? get _deckRect {
    final box = _deckKey.currentContext?.findRenderObject() as RenderBox?;
    if (box == null || !box.hasSize) return null;
    return box.localToGlobal(Offset.zero) & box.size;
  }

  /// 起点在左边缘的 10% 里。
  bool _fromLeftEdge(Offset position) {
    final rect = _deckRect;
    if (rect == null) return position.dx <= MediaQuery.sizeOf(context).width * edgeShare;
    return position.dx <= rect.left + rect.width * edgeShare;
  }

  /// 起点在右边缘的 10% 里。
  bool _fromRightEdge(Offset position) {
    final rect = _deckRect;
    if (rect == null) return position.dx >= MediaQuery.sizeOf(context).width * (1 - edgeShare);
    return position.dx >= rect.right - rect.width * edgeShare;
  }

  /// 起点在中间 80% 里：这一段横滑只翻页。
  bool _fromMiddle(Offset position) => !_fromLeftEdge(position) && !_fromRightEdge(position);

  void _slideOpen(AnimationController side) {
    FocusManager.instance.primaryFocus?.unfocus();
    side.animateTo(1, curve: AppMotion.glide, duration: AppMotion.of(context, AppMotion.emphasized));
  }

  void _slideClosed(AnimationController side) {
    FocusManager.instance.primaryFocus?.unfocus();
    side.animateBack(0, curve: AppMotion.glide, duration: AppMotion.of(context, AppMotion.standard));
  }

  void _openDrawer() => _slideOpen(_drawer);

  void _closeDrawer() => _slideClosed(_drawer);

  void _closeQuickPanel() => _slideClosed(_quickPanel);

  void _revealChat(bool animate) {
    for (final side in [_drawer, _quickPanel]) {
      if (side.value == 0) continue;
      if (animate) {
        _slideClosed(side);
      } else {
        side.value = 0;
      }
    }
  }

  /// The columns as last built; what ≡ does depends on them.
  AdaptiveLayout _layout = const AdaptiveLayout.compact();

  /// ≡ (the header's, or the rail's): pull the drawer over, or fold / unfold
  /// the sidebar of a wide window.
  void _onMenu() {
    final prefs = ref.read(layoutPrefsProvider.notifier);
    switch (_layout.menuAction) {
      case MenuAction.overlay:
        _openDrawer();
      case MenuAction.expand:
        prefs.setSidebarOpen(true);
      case MenuAction.collapse:
        prefs.setSidebarOpen(false);
    }
  }

  Future<void> _search() async {
    final sessionId = await showSessionSearch(context);
    if (sessionId == null || !mounted) return;
    ref.read(currentSessionProvider.notifier).select(sessionId);
  }

  void _onDragStart(AnimationController side) {
    side.stop();
    FocusManager.instance.primaryFocus?.unfocus();
  }

  /// [opening]: pixels towards fully open.
  void _onDragDelta(AnimationController side, double width, double opening) {
    if (width <= 0) return;
    side.value = (side.value + opening / width).clamp(0.0, 1.0);
  }

  /// [velocity]: pixels a second towards fully open.
  void _onDragEnd(AnimationController side, double width, double velocity) {
    if (velocity.abs() >= kMinFlingVelocity && width > 0) {
      final target = velocity > 0 ? 1.0 : 0.0;
      if (AppMotion.reduced(context)) {
        side.value = target;
        return;
      }
      // Not `fling`, which refuses a spring with any bounce. The controller's
      // bounds clip it: the bounce shapes the arrival, nothing goes past the edge.
      final spring = AppMotion.settle(AppMotion.flingSpring, side.value, target, velocity / width, landing: false);
      if (velocity > 0) {
        side.animateWith(spring);
      } else {
        side.animateBackWith(spring);
      }
      return;
    }
    if (side.value >= 0.5) {
      _slideOpen(side);
    } else {
      _slideClosed(side);
    }
  }

  void _openDestination(DrawerDestination destination) {
    final page = switch (destination) {
      // The active host's DSH Web, as every other 网页版 entry opens it.
      DrawerDestination.web => null,
      DrawerDestination.remote => const RemoteScreen(),
      DrawerDestination.plugins => const PluginsScreen(),
      DrawerDestination.engine => const EngineScreen(),
      DrawerDestination.settings => const SettingsScreen(),
      DrawerDestination.settingsSearch => const SettingsSearchPage(),
      DrawerDestination.features => const AllFeaturesPage(),
    };
    if (page == null) {
      openDshWeb(context, ref);
    } else {
      Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => page));
    }
    // Close once the new page covers us, so "back" lands on the chat.
    final tabAtOpen = ref.read(homeTabProvider);
    Future<void>.delayed(AppMotion.slow, () {
      if (!mounted || ref.read(homeTabProvider) != tabAtOpen) return;
      _drawer.value = 0;
      _quickPanel.value = 0;
    });
  }

  HomeTab? _leftDragTab;
  HomeTab? _rightDragTab;

  /// The drawer's swipe (right to open, left to push back).
  Map<Type, GestureRecognizerFactory> get _drawerGestures {
    final settings = MediaQuery.maybeGestureSettingsOf(context);
    return {
      DrawerDragRecognizer: GestureRecognizerFactoryWithHandlers<DrawerDragRecognizer>(
        () => DrawerDragRecognizer(
          isOpen: () => _drawer.value > 0,
          onStart: () {
            _leftDragTab = ref.read(homeTabProvider);
            _onDragStart(_drawer);
          },
          onDelta: (dx) {
            if (_leftDragTab == ref.read(homeTabProvider)) _onDragDelta(_drawer, _drawerWidthFor(context), dx);
          },
          onEnd: (velocity) {
            if (_leftDragTab == ref.read(homeTabProvider)) _onDragEnd(_drawer, _drawerWidthFor(context), velocity);
          },
          // 两个抽屉互斥：快捷入口开着时，左边沿的手势不另开抽屉。
          allowedFrom: (position) => _quickPanel.value == 0 && _fromLeftEdge(position),
          debugOwner: this,
        ),
        (recognizer) => recognizer.gestureSettings = settings,
      ),
    };
  }

  /// The quick panel's swipe (left to open, right to push back).
  Map<Type, GestureRecognizerFactory> get _quickPanelGestures {
    final settings = MediaQuery.maybeGestureSettingsOf(context);
    return {
      QuickPanelDragRecognizer: GestureRecognizerFactoryWithHandlers<QuickPanelDragRecognizer>(
        () => QuickPanelDragRecognizer(
          isOpen: () => _quickPanel.value > 0,
          onStart: () {
            _rightDragTab = ref.read(homeTabProvider);
            _onDragStart(_quickPanel);
          },
          onDelta: (dx) {
            if (_rightDragTab == ref.read(homeTabProvider)) {
              _onDragDelta(_quickPanel, _panelWidthFor(context), -dx);
            }
          },
          onEnd: (velocity) {
            if (_rightDragTab == ref.read(homeTabProvider)) {
              _onDragEnd(_quickPanel, _panelWidthFor(context), -velocity);
            }
          },
          allowedFrom: (position) => _drawer.value == 0 && _fromRightEdge(position),
          debugOwner: this,
        ),
        (recognizer) => recognizer.gestureSettings = settings,
      ),
    };
  }

  /// 中间 80% 的横滑：切相邻页。抽屉开、或在宽窗口的分栏里不装 —— 那时没有
  /// 翻页这回事，横滑留给内容。
  Map<Type, GestureRecognizerFactory> get _pageGestures {
    final settings = MediaQuery.maybeGestureSettingsOf(context);
    return {
      PageSwipeRecognizer: GestureRecognizerFactoryWithHandlers<PageSwipeRecognizer>(
        () => PageSwipeRecognizer(
          shouldStart: (position) => _drawer.value == 0 && _quickPanel.value == 0 && _fromMiddle(position),
          onDrag: (dx) => _pages.currentState?.drag(dx),
          onRelease: () => _pages.currentState?.settle(),
          onSwipe: (step) {
            if (_drawer.value > 0 || _quickPanel.value > 0) {
              _pages.currentState?.settle();
              return;
            }
            ref.read(homeTabProvider.notifier).step(step);
          },
          debugOwner: this,
        ),
        (recognizer) => recognizer.gestureSettings = settings,
      ),
    };
  }

  List<Widget> _backgroundHosts() => [
    // Notifications: routes taps, raises the in-app banner (draws nothing here).
    ChatAlertHost(onReveal: _revealChat),
    // Background running cut off by the phone, or on HarmonyOS suspended with the app:
    // one line under the header (draws nothing here).
    if (ref.watch(androidSystemFeaturesProvider))
      const BackgroundNetHost()
    else ...[
      const BackgroundPauseHost(),
      if (ref.watch(operatingSystemProvider) == 'ohos') ...[
        // 系统操作: its session and a handoff's prompt (draws nothing here).
        const SystemActionsHost(),
        // How a reset asked for before the app reopened came out (draws nothing).
        const ResetReceiptHost(),
      ],
    ],
    // Daily update check + install resume (draws nothing).
    const UpdateLaunchCheck(),
    // The voice model chosen during setup: download, resume, ready / failed notices (draws nothing).
    const VoiceModelHost(),
    // 公测版: once in a while, an invitation to star the project (draws nothing).
    StarPromptHost(drawer: _drawer, quickPanel: _quickPanel),
    // App links / shared files: routes them to their feature (draws nothing).
    const LinkHost(),
    // Pairing links for the companion's neighbors: asks before pairing (draws nothing).
    const SocialInviteHost(),
    // Share codes (分享码): registers its links and files with the router.
    const ShareCodeHost(),
    // Character cards opened with the app: into 酒馆.
    const TavernIntakeHost(),
    // Share sheet, launcher shortcuts, the tile: into the chat (draws nothing).
    SystemEntryHost(onReveal: _revealChat),
    // Forum links (sign-in return, topics): registers them with the router.
    const ForumLinkHost(),
    // DS Bot: keeps its feed and notifications alive with the shell.
    const BotAlertsHost(),
  ];

  @override
  Widget build(BuildContext context) {
    final desktop = isDesktop;
    final tab = ref.watch(homeTabProvider);
    final companion = tab == HomeTab.companion;
    ref.listen(homeTabProvider, (previous, next) {
      if (previous == HomeTab.companion || next == HomeTab.companion) {
        _leftDragTab = _rightDragTab = null;
        for (final side in [_drawer, _quickPanel]) {
          side.stop();
          side.value = 0;
        }
      }
    });
    final sessionId = ref.watch(currentSessionProvider);
    // An external agent engine (Claude Code, Codex…) has its own chat, and the
    // panels show its conversation, new or not, instead of the DSH one behind it;
    // opening a DSH conversation from the drawer goes back to DSH.
    final engine = ref.watch(activeAgentBackendProvider);
    final external = engine != null;
    ref.listen(currentSessionProvider, (previous, next) {
      if (next != null && next != previous && ref.read(activeAgentBackendProvider) != null) {
        unawaited(ref.read(agentBackendChoiceProvider.notifier).select(null));
      }
    });
    // Another engine is another page: an agent's eases in rather than
    // swapping under the finger that picked it.
    final chat =
        widget.chatBuilder?.call(_onMenu) ??
        KeyedSubtree(
          key: ValueKey(engine ?? ''),
          child: external
              ? FluidFadeIn(child: AgentChatScreen(onOpenDrawer: _onMenu))
              : ChatScreen(onOpenDrawer: _onMenu, backdrop: false, onQuickEntry: _openDestination),
        );
    // The floating pet outside the app hears every pet state.
    ref.listen<void>(petOverlayBridgeProvider, (_, _) {});
    // Keep the phone's cross-device HiveNode mesh link alive while connected to a paired computer.
    if (!desktop) ref.listen<void>(hiveAcrossBridgeProvider, (_, _) {});

    // A computer has its own window frame (no drawer or quick panel to pull):
    // skip mobile-only MediaQuery / adaptive-layout / drawer watches so resizing
    // the desktop window never rebuilds HomeShell or its chat subtree.
    if (desktop) {
      return SafeModeNoticeListener(
        child: PhoneStopWatcher(
          child: AnnotatedRegion<SystemUiOverlayStyle>(
            value: dshSystemOverlay(Theme.of(context).brightness),
            child: WallpaperBackdrop(
              child: Scaffold(
                backgroundColor: Colors.transparent,
                // The chat screen handles the keyboard itself.
                resizeToAvoidBottomInset: false,
                body: Stack(
                  fit: StackFit.expand,
                  children: [
                    ..._backgroundHosts(),
                    Positioned(
                      top: MediaQuery.paddingOf(context).top + 72,
                      left: 0,
                      right: 0,
                      child: const Center(child: HomeTabTitleToast()),
                    ),
                    DesktopFrame(
                      chat: chat,
                      panel: external
                          ? const AgentDetailPanel(key: ValueKey('agent-detail-panel'))
                          : sessionId == null
                          ? null
                          : SessionDetailPage.panel(key: ValueKey(sessionId), sessionId: sessionId),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
    }

    final width = _drawerWidthFor(context);
    final panelWidth = _panelWidthFor(context);
    final prefs = ref.watch(layoutPrefsProvider);
    // Multi-select in a list on screen (the open drawer, or the sidebar):
    // back ends it before anything else.
    final selecting = ref.watch(drawerSelectionProvider.select((s) => s != null));
    final layout = _layout = companion
        ? AdaptiveLayout.compact(window: MediaQuery.sizeOf(context), padding: MediaQuery.paddingOf(context))
        : AdaptiveLayout.resolve(
            window: MediaQuery.sizeOf(context),
            padding: MediaQuery.paddingOf(context),
            hasSession: sessionId != null || external,
            sidebarOpen: prefs.sidebarOpen,
            panelOpen: prefs.panelOpen,
          );
    // No quick panel beside a sidebar (the swipes are off there), or once
    // it's turned off: one left open goes, at once, as the window changes.
    final sidebar = layout.left == LeftPane.sidebar;
    // With a conversation open the panel has that to show, whatever shortcuts it lists.
    final quickPanelOn =
        companion ||
        (!sidebar &&
            ref.watch(quickPanelProvider.select((p) => p.available || (p.swipe && (sessionId != null || external)))));
    if (!quickPanelOn && _quickPanel.value > 0) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _quickPanel.value = 0;
      });
    }
    // 三页同时留在树上：切页只换 IndexedStack 的下标，草稿、滚动位置与进行中
    // 的回复都不重建。
    final deck = _PageDeck(
      key: _pages,
      tab: tab,
      children: [
        OverviewPage(onOpen: _openDestination, onOpenSettings: () => showQuickPanelItems(context)),
        MuseChat(onOpenLeft: _openDrawer, onOpenRight: () => _slideOpen(_quickPanel), drawerAction: _companionAction),
        chat,
      ],
    );
    return SafeModeNoticeListener(
      child: PhoneStopWatcher(
        child: ListenableBuilder(
          listenable: _openSignals,
          builder: (context, child) => PopScope(
            canPop: !_drawerOpen.value && !_quickPanelOpen.value && !(selecting && sidebar),
            onPopInvokedWithResult: (didPop, _) {
              if (didPop) return;
              final selection = ref.read(drawerSelectionProvider.notifier);
              if (_quickPanelOpen.value) {
                _closeQuickPanel();
              } else if (selection.active) {
                selection.end();
              } else {
                _closeDrawer();
              }
            },
            child: child!,
          ),
          child: AnnotatedRegion<SystemUiOverlayStyle>(
            value: dshSystemOverlay(Theme.of(context).brightness),
            // 首页 / 对话 and the drawer: the custom wallpaper when one is in use.
            child: WallpaperBackdrop(
              child: _DrawerNoticeTheme(
                drawer: _drawer,
                identityBar: _identityBar,
                width: width,
                child: Scaffold(
                  backgroundColor: Colors.transparent,
                  // The chat screen handles the keyboard itself.
                  resizeToAvoidBottomInset: false,
                  body: Stack(
                    fit: StackFit.expand,
                    children: [
                      ..._backgroundHosts(),
                      ListenableBuilder(
                        listenable: _openSignals,
                        builder: (context, child) =>
                            ExcludeSemantics(excluding: _drawerOpen.value || _quickPanelOpen.value, child: child!),
                        child: _SideParallax(
                          drawer: _drawer,
                          drawerWidth: width,
                          quickPanel: _quickPanel,
                          quickPanelWidth: panelWidth,
                          child: AdaptiveScaffold(
                            layout: layout,
                            // Stored choices arriving at launch snap into place.
                            animate: prefs.loaded,
                            body: ShellGestures(
                              // translucent: join the hit chain without swallowing taps
                              // meant for the chat; wraps the whole chat column so empty
                              // areas still drag. Not 对话详情 beside it: its tabs swipe.
                              // No drawer to pull while the sidebar shows.
                              behavior: HitTestBehavior.translucent,
                              gestures: {
                                if (!sidebar) ..._drawerGestures,
                                if (quickPanelOn) ..._quickPanelGestures,
                                // 分栏（侧栏或对话详情）里没有「翻页」这回事：
                                // 横滑留给内容自己的。
                                if (!sidebar && !layout.panelShown) ..._pageGestures,
                              },
                              child: KeyedSubtree(key: _deckKey, child: deck),
                            ),
                            sidebar: SessionsDrawer(
                              key: const ValueKey('persistent-sidebar'),
                              // It stays: picking a conversation just shows it.
                              onClose: () {},
                              onOpen: _openDestination,
                            ),
                            rail: AdaptiveRail(
                              onMenu: _onMenu,
                              menuTooltip: AdaptiveChrome.menuTooltipFor(layout),
                              onSearch: _search,
                              onHost: () =>
                                  showHostSheet(context, onManage: () => _openDestination(DrawerDestination.remote)),
                              onWeb: () => _openDestination(DrawerDestination.web),
                              onSettings: () => _openDestination(DrawerDestination.settings),
                            ),
                            panel: !layout.panelAvailable
                                ? null
                                : external
                                ? const AgentDetailPanel(key: ValueKey('agent-detail-panel'))
                                : sessionId == null
                                ? null
                                : SessionDetailPage.panel(key: ValueKey(sessionId), sessionId: sessionId),
                          ),
                        ),
                      ),
                      Positioned(
                        top: MediaQuery.paddingOf(context).top + 72,
                        left: 0,
                        right: 0,
                        child: const Center(child: HomeTabTitleToast()),
                      ),
                      Positioned.fill(
                        // The open drawer and its scrim take the swipe that pushes it
                        // back; closed, nothing here is hit.
                        child: RawGestureDetector(
                          behavior: HitTestBehavior.deferToChild,
                          gestures: _drawerGestures,
                          child: _DrawerOverlay(
                            animation: _drawer,
                            width: width,
                            drawer: companion
                                ? _CompanionDrawer(
                                    onClose: _closeDrawer,
                                    onNew: () {
                                      _closeDrawer();
                                      _runCompanionAction(CompanionDrawerAction.newChat);
                                    },
                                  )
                                : SessionsDrawer(
                                    onClose: _closeDrawer,
                                    onOpen: _openDestination,
                                    identityBarHeight: _identityBar,
                                    drawerMotion: _drawer,
                                  ),
                            onClose: _closeDrawer,
                          ),
                        ),
                      ),
                      Positioned.fill(
                        child: RawGestureDetector(
                          behavior: HitTestBehavior.deferToChild,
                          gestures: quickPanelOn ? _quickPanelGestures : const {},
                          child: _DrawerOverlay(
                            animation: _quickPanel,
                            width: panelWidth,
                            fromRight: true,
                            drawer: companion
                                ? _CompanionDrawer(
                                    onClose: _closeQuickPanel,
                                    onRoom: () {
                                      _closeQuickPanel();
                                      _runCompanionAction(CompanionDrawerAction.openRoom);
                                    },
                                  )
                                : ValueListenableBuilder<bool>(
                                    valueListenable: _quickPanelOpen,
                                    builder: (context, open, _) => QuickPanel(
                                      motion: _quickPanel,
                                      onOpen: _openDestination,
                                      onClose: _closeQuickPanel,
                                      sessionId: open && !external ? sessionId : null,
                                      agent: open && external,
                                    ),
                                  ),
                            onClose: _closeQuickPanel,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// While the drawer is pulled over, notices (floating SnackBars without a
/// margin of their own) stand inside it: [SessionsDrawer.contentEdge] in from
/// either side of its content and [composerToastGap] above its identity bar,
/// clear of every key. Closed, the theme's placement is untouched; in
/// between they follow the drawer. Only SnackBars depend on this, so the
/// chat underneath still never rebuilds while the drawer moves.
class _DrawerNoticeTheme extends StatelessWidget {
  const _DrawerNoticeTheme({required this.drawer, required this.identityBar, required this.width, required this.child});

  final Animation<double> drawer;
  final ValueListenable<double> identityBar;

  /// The drawer's width, its content starting after the left inset.
  final double width;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final base = SnackBarTheme.of(context);
    final closed = base.insetPadding;
    final screen = MediaQuery.sizeOf(context).width;
    final padding = MediaQuery.paddingOf(context);
    return AnimatedBuilder(
      animation: Listenable.merge([drawer, identityBar]),
      child: child,
      builder: (context, child) {
        final progress = drawer.value;
        var data = base;
        if (closed != null && progress > 0 && identityBar.value > 0) {
          // A floating SnackBar's margin lies inside the side insets (its
          // SafeArea) and stands on the bottom one, as the drawer's content does.
          final open = EdgeInsets.fromLTRB(
            SessionsDrawer.contentEdge,
            closed.top,
            math.max(0.0, screen - padding.right - width + SessionsDrawer.contentEdge),
            identityBar.value + composerToastGap,
          );
          data = base.copyWith(insetPadding: EdgeInsets.lerp(closed, open, progress));
        }
        return SnackBarTheme(data: data, child: child!);
      },
    );
  }
}

/// Scrim + drawer panel; the only part that rebuilds while the drawer moves. The
/// panel keeps its state when closed, while Visibility suppresses painting,
/// semantics and tickers until the first drag frame reveals it. [QuickPanel]
/// comes the same way, [fromRight].
/// The fluid tier: as a side panel slides over, the page below drifts a little the
/// same way. Only a translation: scaling would make its glass re-sample at a new size.
class _SideParallax extends StatelessWidget {
  const _SideParallax({
    required this.drawer,
    required this.drawerWidth,
    required this.quickPanel,
    required this.quickPanelWidth,
    required this.child,
  });

  final Animation<double> drawer;
  final double drawerWidth;
  final Animation<double> quickPanel;
  final double quickPanelWidth;
  final Widget child;

  static const _share = 0.14;
  static const _still = AlwaysStoppedAnimation<double>(0);

  @override
  Widget build(BuildContext context) {
    final fluid = AppMotion.fluid(context);
    return AnimatedBuilder(
      animation: fluid ? Listenable.merge([drawer, quickPanel]) : _still,
      child: child,
      builder: (context, child) => Transform.translate(
        offset: fluid
            ? Offset(_share * (drawer.value * drawerWidth - quickPanel.value * quickPanelWidth), 0)
            : Offset.zero,
        child: child,
      ),
    );
  }
}

/// A conversation pane never instantiates work sessions or work shortcuts.
class _CompanionDrawer extends ConsumerWidget {
  const _CompanionDrawer({required this.onClose, this.onNew, this.onRoom});

  final VoidCallback onClose;
  final VoidCallback? onNew;
  final VoidCallback? onRoom;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final left = onNew != null;
    final l = context.l10n;
    final theme = Theme.of(context);
    return ClipRRect(
      borderRadius: BorderRadius.horizontal(right: Radius.circular(left ? 24 : 0)),
      child: Material(
        key: ValueKey(left ? 'companion-left-drawer' : 'companion-right-drawer'),
        color: theme.colorScheme.surface.withAlpha(255),
        child: SafeArea(
          left: left,
          right: !left,
          child: ListView(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            children: [
              ListTile(
                title: Text(left ? l.companionLogTitle : l.navCompanion, style: theme.textTheme.titleMedium),
                trailing: IconButton(tooltip: l.commonClose, icon: const Icon(Icons.close), onPressed: onClose),
              ),
              const Divider(),
              if (left) ...[
                HomeTabsRow(onClose: onClose),
                ListTile(
                  key: const ValueKey('muse-new'),
                  leading: const Icon(Icons.add_comment_outlined),
                  title: Text(l.museNew),
                  onTap: onNew,
                ),
              ] else ...[
                ListTile(
                  key: const ValueKey('muse-route'),
                  leading: const Icon(Icons.chat_outlined),
                  title: const Text('DSH'),
                  subtitle: Text(l.museHint),
                ),
                const MuseModelTile(),
                ListTile(leading: const Icon(Icons.home_outlined), title: Text(l.companionTitle), onTap: onRoom),
                ListTile(
                  leading: const Icon(Icons.pets_outlined),
                  title: Text(l.botsPetSettings),
                  onTap: () {
                    onClose();
                    PetSettingsPage.open(context);
                  },
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _DrawerOverlay extends StatelessWidget {
  const _DrawerOverlay({
    required this.animation,
    required this.width,
    required this.drawer,
    required this.onClose,
    this.fromRight = false,
  });

  final Animation<double> animation;
  final double width;
  final Widget drawer;
  final VoidCallback onClose;
  final bool fromRight;

  @override
  Widget build(BuildContext context) {
    final scrim = DshSurfaces.of(context).scrim;
    return AnimatedBuilder(
      animation: animation,
      child: RepaintBoundary(
        child: Listener(
          behavior: HitTestBehavior.opaque,
          child: fromRight
              ? ClipRRect(
                  borderRadius: const BorderRadius.horizontal(left: Radius.circular(24)),
                  child: ColoredBox(color: Theme.of(context).colorScheme.surface.withAlpha(255), child: drawer),
                )
              : drawer,
        ),
      ),
      builder: (context, drawer) {
        final progress = animation.value;
        return Stack(
          fit: StackFit.expand,
          children: [
            Positioned.fill(
              child: IgnorePointer(
                ignoring: progress == 0,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: onClose,
                  child: ColoredBox(color: scrim.withValues(alpha: scrim.a * progress)),
                ),
              ),
            ),
            // 面板位置用 Transform 走(paint-only):每帧改 Positioned.left 会让
            // Stack 和整块抽屉重新布局,拖动时白白多一层成本。
            Positioned(
              left: fromRight ? null : 0,
              right: fromRight ? 0 : null,
              top: 0,
              bottom: 0,
              width: width,
              child: Visibility(
                visible: progress > 0,
                maintainState: true,
                child: Transform.translate(
                  offset: Offset((progress - 1) * (width + 24) * (fromRight ? -1 : 1), 0),
                  child: drawer!,
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

/// A continuous page coordinate keeps one mounted subtree per tab, even at the seam.
class _PageDeck extends StatefulWidget {
  const _PageDeck({super.key, required this.tab, required this.children});
  final HomeTab tab;
  final List<Widget> children;

  @override
  State<_PageDeck> createState() => _PageDeckState();
}

class _PageDeckState extends State<_PageDeck> with SingleTickerProviderStateMixin {
  late final _motion = AnimationController.unbounded(vsync: this, value: widget.tab.index.toDouble());
  late int _target;
  double? _dragOrigin;

  @override
  void initState() {
    super.initState();
    _target = widget.tab.index;
  }

  void drag(double dx) {
    final width = context.size!.width;
    if (width > 0 && !AppMotion.reduced(context)) {
      // A second swipe can begin before the previous snap finishes.
      // Continue from the painted position, not the first swipe's destination.
      final origin = _dragOrigin ??= _motion.value;
      _motion.value = (origin - dx / width).clamp(_target - 0.96, _target + 0.96);
    }
  }

  void settle() {
    _dragOrigin = null;
    _motion.animateTo(
      _target.toDouble(),
      duration: AppMotion.of(context, AppMotion.standard),
      curve: Curves.easeOutCubic,
    );
  }

  @override
  void didUpdateWidget(_PageDeck old) {
    super.didUpdateWidget(old);
    if (old.tab == widget.tab) return;
    _target += old.tab.adjacent(1) == widget.tab ? 1 : -1;
    settle();
  }

  @override
  void dispose() {
    _motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ClipRect(
    child: Stack(
      fit: StackFit.expand,
      children: [
        for (final (i, page) in widget.children.indexed)
          AnimatedBuilder(
            animation: _motion,
            child: RepaintBoundary(child: page),
            builder: (context, child) {
              final shift = (i - _motion.value + 1.5) % 3 - 1.5;
              final active = widget.tab.index == i;
              return Offstage(
                offstage: shift.abs() >= 1,
                child: TickerMode(
                  enabled: active || shift.abs() < 1,
                  child: IgnorePointer(
                    ignoring: !active,
                    child: ExcludeSemantics(
                      excluding: !active,
                      child: FractionalTranslation(translation: Offset(shift, 0), child: child),
                    ),
                  ),
                ),
              );
            },
          ),
      ],
    ),
  );
}


/// A brief page-name label under the pet after switching between 总览 / 聊天 /
/// 工作. It is an ignored pointer overlay (no layout shift), replaces its text
/// immediately on rapid switches, and fades away after ~1.7 s.
class HomeTabTitleToast extends ConsumerStatefulWidget {
  const HomeTabTitleToast({super.key});

  @override
  ConsumerState<HomeTabTitleToast> createState() => _HomeTabTitleToastState();
}

class _HomeTabTitleToastState extends ConsumerState<HomeTabTitleToast> {
  HomeTab? _shown;
  bool _visible = false;
  Timer? _timer;
  Timer? _fadeTimer;

  @override
  void dispose() {
    _timer?.cancel();
    _fadeTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(homeTabProvider, (previous, next) {
      if (previous == null || previous == next) return;
      _timer?.cancel();
      _fadeTimer?.cancel();
      setState(() {
        _shown = next;
        _visible = true;
      });
      _timer = Timer(const Duration(milliseconds: 1700), () {
        if (!mounted) return;
        final fade = AppMotion.of(context, AppMotion.quick);
        if (fade <= Duration.zero) {
          setState(() {
            _visible = false;
            _shown = null;
          });
          return;
        }
        setState(() => _visible = false);
        _fadeTimer = Timer(fade, () {
          if (mounted && !_visible) setState(() => _shown = null);
        });
      });
    });
    final tab = _shown;
    final label = tab == null ? '' : HomeTabsRow.labelOf(context.l10n, tab);
    return IgnorePointer(
      child: ExcludeSemantics(
        excluding: !_visible || tab == null,
        child: AnimatedOpacity(
          opacity: _visible && tab != null ? 1 : 0,
          duration: AppMotion.of(context, AppMotion.quick),
          curve: AppMotion.std,
          child: tab == null
              ? const SizedBox.shrink()
              : GlassSurface(
                  key: const ValueKey('home-tab-title'),
                  tier: GlassTier.chrome,
                  stadium: true,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  child: Semantics(
                    liveRegion: true,
                    label: label,
                    excludeSemantics: true,
                    child: RichText(
                      text: TextSpan(
                        text: label,
                        style: Theme.of(context).textTheme.labelMedium?.copyWith(
                          color: Theme.of(context).colorScheme.onSurface,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                  ),
                ),
        ),
      ),
    );
  }
}
