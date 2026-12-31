import 'dart:async';
import 'dart:math' as math;

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../desktop/platform.dart';
import '../../desktop/ui/desktop_bits.dart' show desktopFocusRing, desktopHoverFill;
import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/owner_message_search.dart';
import '../../state/session_deletion_state.dart';
import '../../state/session_list_refresh.dart';
import '../../state/session_search.dart';
import '../../state/sessions_state.dart';
import '../../state/work_session_source_state.dart';
import '../common/app_sheet.dart';
import '../common/chat_status_palette.dart';
import '../common/empty_view.dart';
import '../common/fade_in.dart';
import '../common/pressable.dart';
import '../common/scroll_edge_fade.dart';
import '../common/side_insets.dart';
import '../common/status_dot.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';
import 'drawer/session_deletion.dart';
import 'page_frame.dart';
import 'search_message_location.dart';
import 'sessions_drawer.dart' show sessionSelectionColor, sessionTitle;

/// "搜索对话" at the top of the sessions drawer. Opens [SessionSearchPage];
/// picking a result opens that conversation and closes the drawer.
class SessionSearchBar extends ConsumerWidget {
  const SessionSearchBar({
    super.key,
    required this.onClose,
    this.padding = const EdgeInsets.fromLTRB(10, 2, 10, 6),
    this.trailing,
  });

  /// Closes the drawer.
  final VoidCallback onClose;
  final EdgeInsetsGeometry padding;

  /// A key beside the bar, outside it (the list's options when nothing else
  /// in the drawer has room for them).
  final Widget? trailing;

  Future<void> _open(BuildContext context, WidgetRef ref) async {
    final sessionId = await showSessionSearch(context, onLocationOpened: onClose);
    if (sessionId == null || !context.mounted) return;
    ref.read(currentSessionProvider.notifier).select(sessionId);
    ref.read(homeTabProvider.notifier).select(HomeTab.chat);
    onClose();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final tertiary = DshColors.of(context).textTertiary;
    final bar = Semantics(
      button: true,
      label: l10n.shellSearchChats,
      onTap: () => _open(context, ref),
      excludeSemantics: true,
      child: GlassSurface(
        tier: GlassTier.pill,
        stadium: true,
        onTap: () => _open(context, ref),
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 40),
          child: Row(
            children: [
              Icon(AppIcons.search, size: 20, color: tertiary),
              const SizedBox(width: 8),
              Flexible(
                child: Text(
                  l10n.shellSearchChats,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(color: tertiary),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    return Padding(
      padding: padding,
      child: trailing == null
          ? bar
          : Row(
              children: [
                Expanded(child: bar),
                trailing!,
              ],
            ),
    );
  }
}

/// Opens the search page; resolves to the picked session id, or null.
Future<String?> showSessionSearch(BuildContext context, {bool archivedOnly = false, VoidCallback? onLocationOpened}) {
  return Navigator.of(context).push<String>(
    PageRouteBuilder<String>(
      transitionDuration: AppMotion.of(context, AppMotion.standard),
      reverseTransitionDuration: AppMotion.of(context, AppMotion.quick),
      pageBuilder: (_, _, _) => SessionSearchPage(archivedOnly: archivedOnly, onLocationOpened: onLocationOpened),
      transitionsBuilder: (_, animation, _, child) {
        final curved = CurvedAnimation(parent: animation, curve: AppMotion.enter, reverseCurve: AppMotion.exit);
        return FadeTransition(
          opacity: curved,
          child: SlideTransition(
            position: Tween(begin: const Offset(0, 0.02), end: Offset.zero).animate(curved),
            child: child,
          ),
        );
      },
    ),
  );
}

/// Full-screen search over the active host's conversations: titles match as
/// you type, the Host's message-content search (when it has one) adds hits
/// with an excerpt, archived conversations come last and can be restored.
/// Pops with the picked session id.
class SessionSearchPage extends ConsumerStatefulWidget {
  const SessionSearchPage({super.key, this.now, this.archivedOnly = false, this.onLocationOpened});
  final VoidCallback? onLocationOpened;

  /// Browse archived chats without first knowing a title or search keyword.
  final bool archivedOnly;

  /// A window [width] wide centres the field over the results' reading
  /// column when that clears the back key (12 + 44 + 8 from the edge).
  static bool centresField(double width) => (width - AppSpace.floatingWidth) / 2 >= 12 + 44 + 8;

  /// The results' side padding: 12, or the reading column's edge plus 12.
  static double sideFor(double width) => math.max(12, (width - AppSpace.readingWidth) / 2 + 12);

  /// Clock override for the date labels (goldens).
  @visibleForTesting
  final DateTime? now;

  @override
  ConsumerState<SessionSearchPage> createState() => _SessionSearchPageState();
}

typedef _SearchChoice = ({String id, VoidCallback activate});

class _SessionSearchPageState extends ConsumerState<SessionSearchPage> {
  final _field = TextEditingController();
  final _focus = FocusNode();
  final _highlightedKey = GlobalKey();
  int _selectedIndex = 0;
  String _resultSignature = '';
  List<_SearchChoice> _flatResults = const [];

  @override
  void initState() {
    super.initState();
    _field.addListener(() {
      final controller = ref.read(sessionSearchProvider.notifier);
      if (widget.archivedOnly) controller.archivedOnly();
      controller.setInput(_field.value);
    });
  }

  @override
  void dispose() {
    _field.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _clear() {
    _field.clear();
    _focus.requestFocus();
  }

  int _syncResults(List<_SearchChoice> flat) {
    _flatResults = flat;
    final signature = flat.map((r) => r.id).join('\u0000');
    if (signature != _resultSignature) {
      _resultSignature = signature;
      _selectedIndex = flat.isEmpty ? -1 : 0;
    } else if (flat.isEmpty) {
      _selectedIndex = -1;
    } else if (_selectedIndex < 0 || _selectedIndex >= flat.length) {
      _selectedIndex = 0;
    }
    return _selectedIndex;
  }

  void _scrollHighlightedIntoView(bool toStart) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final ctx = _highlightedKey.currentContext;
      if (!mounted || ctx == null) return;
      unawaited(
        Scrollable.ensureVisible(
          ctx,
          alignmentPolicy: toStart
              ? ScrollPositionAlignmentPolicy.keepVisibleAtStart
              : ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
          duration: AppMotion.of(context, AppMotion.quick),
          curve: AppMotion.std,
        ),
      );
    });
  }

  void _moveSelection(int delta) {
    final count = _flatResults.length;
    if (count == 0) return;
    final base = _selectedIndex < 0 ? 0 : _selectedIndex;
    var next = (base + delta) % count;
    if (next < 0) next += count;
    setState(() => _selectedIndex = next);
    final toStart = next != base ? next < base : delta < 0;
    _scrollHighlightedIntoView(toStart);
  }

  bool _activateHighlighted() {
    if (_flatResults.isEmpty) return false;
    final index = _selectedIndex.clamp(0, _flatResults.length - 1);
    _flatResults[index].activate();
    return true;
  }

  Future<void> _openLocation(OwnerMessageHit hit, OwnerSearchAnchor anchor) async {
    final opened = await openSearchMessageLocation(
      context,
      ref,
      sessionId: hit.sessionId,
      seq: hit.seq,
      messageId: hit.messageId,
      mainChat: hit.scope == OwnerSearchScope.chat,
      expectedHost: anchor.host,
      expectedClient: anchor.client,
      expectedGeneration: anchor.generation,
      archived: hit.archived,
    );
    if (!mounted || !opened) return;
    Navigator.of(context).pop();
    widget.onLocationOpened?.call();
  }

  KeyEventResult _handleKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
    final composing = _field.value.composing;
    if (composing.isValid && !composing.isCollapsed) return KeyEventResult.ignored;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.escape) {
      if (event is KeyRepeatEvent) return KeyEventResult.handled;
      unawaited(Navigator.of(context).maybePop());
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowDown) {
      if (_flatResults.isEmpty) return KeyEventResult.ignored;
      _moveSelection(1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowUp) {
      if (_flatResults.isEmpty) return KeyEventResult.ignored;
      _moveSelection(-1);
      return KeyEventResult.handled;
    }
    if (isDesktop && (key == LogicalKeyboardKey.enter || key == LogicalKeyboardKey.numpadEnter)) {
      if (event is KeyRepeatEvent) return KeyEventResult.handled;
      return _activateHighlighted() ? KeyEventResult.handled : KeyEventResult.ignored;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final padding = MediaQuery.paddingOf(context);
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: dshSystemOverlay(theme.brightness),
      child: Focus(
        canRequestFocus: false,
        skipTraversal: true,
        onKeyEvent: _handleKey,
        child: AppBackdrop(
          child: Scaffold(
            backgroundColor: Colors.transparent,
            // A phone on its side: clear of the cutout on both sides.
            body: SideSafeArea(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  SizedBox(height: padding.top),
                  BackdropGroup(
                    child: Padding(
                      // 12 on both sides, like every page header.
                      padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
                      child: LayoutBuilder(
                        builder: (context, constraints) {
                          final back = GlassIconButton(
                            icon: AppIcons.back,
                            tooltip: l10n.commonBack,
                            onPressed: () => Navigator.of(context).maybePop(),
                          );
                          final field = _SearchField(
                            controller: _field,
                            focusNode: _focus,
                            onClear: _clear,
                            onSubmit: isDesktop
                                ? () {
                                    if (!_activateHighlighted()) _focus.requestFocus();
                                  }
                                : null,
                            autofocus: !widget.archivedOnly,
                            hint: widget.archivedOnly ? l10n.shellArchived : null,
                          );
                          // Wide: the field over the results' column, centred;
                          // the back key stays at the edge, like a page's.
                          if (SessionSearchPage.centresField(constraints.maxWidth + 24)) {
                            return Stack(
                              alignment: Alignment.center,
                              children: [
                                Align(alignment: Alignment.centerLeft, child: back),
                                ConstrainedBox(
                                  constraints: const BoxConstraints(maxWidth: AppSpace.floatingWidth),
                                  child: field,
                                ),
                              ],
                            );
                          }
                          return Row(
                            children: [
                              back,
                              const SizedBox(width: 8),
                              Expanded(child: field),
                            ],
                          );
                        },
                      ),
                    ),
                  ),
                  Expanded(
                    child: ScrollEdgeFade(
                      child: _SearchBody(
                        now: widget.now,
                        archivedOnly: widget.archivedOnly,
                        highlightedKey: _highlightedKey,
                        onResults: _syncResults,
                        onPick: (id) => Navigator.of(context).pop(id),
                        onLocation: _openLocation,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SearchField extends StatelessWidget {
  const _SearchField({
    required this.controller,
    required this.focusNode,
    required this.onClear,
    this.onSubmit,
    this.autofocus = true,
    this.hint,
  });

  final bool autofocus;
  final String? hint;

  final TextEditingController controller;
  final FocusNode focusNode;
  final VoidCallback onClear;
  final VoidCallback? onSubmit;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final tertiary = DshColors.of(context).textTertiary;
    const none = InputBorder.none;
    return GlassSurface(
      tier: GlassTier.chrome,
      stadium: true,
      grouped: true,
      // As tall as the 44 dp back button (a bare TextField takes 48); large
      // text grows it.
      child: SizedBox(
        height: math.max(44, MediaQuery.textScalerOf(context).scale(15) * 1.3 + 22),
        child: TextField(
          controller: controller,
          focusNode: focusNode,
          autofocus: autofocus,
          textInputAction: TextInputAction.search,
          inputFormatters: [LengthLimitingTextInputFormatter(200)],
          // On phones the search key hides the soft keyboard; on desktop Enter opens the highlighted result.
          onSubmitted: (_) => onSubmit != null ? onSubmit!() : focusNode.unfocus(),
          style: theme.textTheme.bodyLarge?.copyWith(fontSize: 15, height: 1.3),
          textAlignVertical: TextAlignVertical.center,
          decoration: InputDecoration(
            filled: false,
            border: none,
            enabledBorder: none,
            focusedBorder: none,
            isCollapsed: true,
            hintText: hint ?? l10n.shellSearchChats,
            hintStyle: theme.textTheme.bodyLarge?.copyWith(fontSize: 15, height: 1.3, color: tertiary),
            prefixIcon: Icon(AppIcons.search, size: 20, color: tertiary),
            prefixIconConstraints: const BoxConstraints(minWidth: 42, minHeight: 44),
            suffixIcon: ValueListenableBuilder<TextEditingValue>(
              valueListenable: controller,
              builder: (context, value, _) => value.text.isEmpty
                  ? const SizedBox.shrink()
                  : IconButton(
                      tooltip: l10n.commonClear,
                      onPressed: onClear,
                      style: IconButton.styleFrom(
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        minimumSize: const Size(40, 40),
                      ),
                      icon: Icon(AppIcons.clear, size: 18, color: tertiary),
                    ),
            ),
            suffixIconConstraints: const BoxConstraints(minWidth: 40, minHeight: 44),
          ),
        ),
      ),
    );
  }
}

enum _ArchivedAction { restore, delete }

class _SearchBody extends ConsumerWidget {
  const _SearchBody({
    required this.onPick,
    required this.onResults,
    required this.onLocation,
    this.highlightedKey,
    this.now,
    this.archivedOnly = false,
  });

  final bool archivedOnly;
  final GlobalKey? highlightedKey;
  final int Function(List<_SearchChoice>) onResults;
  final Future<void> Function(OwnerMessageHit, OwnerSearchAnchor) onLocation;

  final ValueChanged<String> onPick;
  final DateTime? now;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final view = ref.watch(sessionSearchViewProvider);
    final sessions = ref.watch(sessionsProvider);
    if ((archivedOnly || view.query.isNotEmpty) &&
        TickerMode.valuesOf(context).enabled &&
        ModalRoute.isCurrentOf(context) != false) {
      ref.watch(sessionListRefreshProvider(archivedOnly ? SessionArchiveFilter.archived : null));
    }
    final connected = ref.watch(activeConnectionProvider.select((c) => c.value != null));
    final host = ref.watch(activeHostProvider);
    final hostName =
        ref.watch(hostNameProvider(host)) ??
        (host.isLocal ? (isDesktop ? l10n.desktopThisComputer : l10n.commonThisPhone) : l10n.commonRemoteHost);

    if (connected && view.ownerHistory && view.query.isNotEmpty) {
      return _OwnerSearchBody(
        view: view,
        archivedOnly: archivedOnly,
        now: now,
        highlightedKey: highlightedKey,
        onResults: onResults,
        onPick: onPick,
        onLocation: onLocation,
      );
    }

    if (!connected && (sessions.value?.isEmpty ?? true)) {
      onResults(const []);
      return _Notice(
        icon: host.isLocal ? AppIcons.power : AppIcons.disconnected,
        title: host.isLocal ? l10n.shellEngineNotRunning : l10n.shellHostNotConnected(hostName),
        body: l10n.shellSearchAfterConnecting,
      );
    }
    if (sessions.value == null && sessions.hasError) {
      onResults(const []);
      return _Notice(
        icon: AppIcons.offline,
        title: l10n.shellChatsLoadFailed,
        action: (l10n.commonRetry, () => ref.read(sessionsProvider.notifier).refresh()),
      );
    }
    if (view.query.isEmpty && !archivedOnly) {
      onResults(const []);
      final titlesOnly = ref.watch(sessionContentSearchProvider)?.knownUnsupported ?? false;
      return _Notice(
        icon: AppIcons.search,
        title: l10n.shellSearchHostChats(hostName),
        body:
            ref.watch(sessionContentSearchProvider) is HostContentSearch &&
                (ref.watch(sessionContentSearchProvider) as HostContentSearch).prefersOwnerHistory
            ? l10n.shellOwnerHistoryHint
            : titlesOnly
            ? l10n.shellSearchTitlesHint
            : l10n.shellSearchContentHint,
      );
    }
    if (sessions.value == null) {
      onResults(const []);
      return _Notice(icon: AppIcons.loading, title: l10n.shellLoadingChatsEllipsis);
    }

    late final archived = ref.read(sessionsProvider.notifier).archivedSessions;
    final unfiltered = !archivedOnly
        ? view.results
        : SessionSearchResults(
            terms: view.results.terms,
            archived: view.query.isEmpty
                ? [for (final session in archived) SessionSearchResult(session: session, archived: true, byTitle: true)]
                : view.results.archived,
            showFolders: view.query.isEmpty ? archived.map((s) => s.cwd).toSet().length > 1 : view.results.showFolders,
          );
    final origins = ref.watch(workSessionOriginsProvider);
    bool visible(SessionSearchResult r) => drawerWorkVisible(drawerWorkSource(r.session, origins));
    final results = SessionSearchResults(
      terms: unfiltered.terms,
      active: unfiltered.active.where(visible).toList(),
      archived: unfiltered.archived.where(visible).toList(),
      showFolders: unfiltered.showFolders,
    );
    if (archivedOnly && view.query.isEmpty && archived.isEmpty) {
      onResults(const []);
      return _Notice(icon: AppIcons.archive, title: l10n.shellArchived, body: l10n.shellNoChatsYet);
    }
    if (results.isEmpty) {
      onResults(const []);
      if (view.content == ContentSearchStatus.pending) {
        return const Padding(padding: EdgeInsets.only(top: 12), child: _ContentFooter.pending());
      }
      return ListView(
        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
        padding: EdgeInsets.zero,
        children: [
          _Notice(icon: AppIcons.noResults, title: l10n.shellNoMatchingChats, body: l10n.shellSearchDifferentKeywords),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: _ContentFooter(view: view, centered: true),
          ),
        ],
      );
    }

    final flat = [...results.active, ...results.archived];
    final synced = onResults([
      for (final r in flat)
        (
          id: '${r.archived ? 'a' : 'c'}:${r.session.sessionId}',
          activate: () {
            if (r.archived) {
              unawaited(_openArchived(context, ref, r.session, onPick));
            } else {
              onPick(r.session.sessionId);
            }
          },
        ),
    ]);
    final activeHighlight = isDesktop && synced >= 0 ? synced.clamp(0, flat.length - 1) : -1;
    final current = ref.watch(currentSessionProvider);
    final clock = now ?? DateTime.now();
    Widget tile(SessionSearchResult r, int flatIndex) {
      final highlighted = flatIndex == activeHighlight;
      return SearchResultTile(
        key: highlighted ? highlightedKey : null,
        result: r,
        terms: results.terms,
        showFolder: results.showFolders,
        current: r.session.sessionId == current,
        highlighted: highlighted,
        now: clock,
        onTap: () => r.archived ? _openArchived(context, ref, r.session, onPick) : onPick(r.session.sessionId),
      );
    }

    final side = SessionSearchPage.sideFor(MediaQuery.sizeOf(context).width);
    final activeCount = results.active.length;
    final footerIndex = results.length + (results.archived.isEmpty ? 0 : 1);
    return ListView.builder(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: EdgeInsets.fromLTRB(side, 4, side, MediaQuery.paddingOf(context).bottom + 24),
      itemCount: footerIndex + 1,
      itemBuilder: (context, i) {
        if (i == footerIndex) return _ContentFooter(view: view);
        final row = i < activeCount
            ? tile(results.active[i], i)
            : i == activeCount
            ? _Eyebrow(l10n.shellArchived)
            : tile(results.archived[i - activeCount - 1], i - 1);
        return FadeSlideIn(index: i, child: row);
      },
    );
  }
}

/// The owner route returns message-level hits directly from original native
/// events, separately from quick local Work title matches. Do not collapse a
/// long main Chat into one session or mistake a title for a message.
class _OwnerSearchBody extends ConsumerWidget {
  const _OwnerSearchBody({
    required this.view,
    required this.archivedOnly,
    required this.onResults,
    required this.onPick,
    required this.onLocation,
    this.highlightedKey,
    this.now,
  });
  final SessionSearchView view;
  final bool archivedOnly;
  final int Function(List<_SearchChoice>) onResults;
  final ValueChanged<String> onPick;
  final Future<void> Function(OwnerMessageHit, OwnerSearchAnchor) onLocation;
  final GlobalKey? highlightedKey;
  final DateTime? now;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final notifier = ref.read(sessionSearchProvider.notifier);
    final host = ref.watch(activeHostProvider);
    final client = ref.watch(activeConnectionProvider).asData?.value?.client;
    final anchor = view.ownerAnchor;
    final page = anchor != null && anchor.matches(host, client) ? view.ownerPage : null;
    final origins = ref.watch(workSessionOriginsProvider);
    final sessions = ref.watch(sessionsProvider).value ?? const <SessionSummary>[];
    final archived = ref.read(sessionsProvider.notifier).archivedSessions;
    final directory = {
      for (final s in [...sessions, ...archived]) s.sessionId: s,
    };
    bool visibleWork(OwnerMessageHit hit) {
      final local = origins[hit.sessionId]?.source ?? WorkSessionSource.unknown;
      if (hit.source == 'owner' || local == WorkSessionSource.owner) return true;
      final s = directory[hit.sessionId];
      return drawerWorkVisible(s == null ? local : drawerWorkSource(s, origins));
    }

    final hits = page?.hits ?? const <OwnerMessageHit>[];
    final chat = archivedOnly || view.scope == OwnerSearchScope.work
        ? const <OwnerMessageHit>[]
        : hits.where((h) => h.scope == OwnerSearchScope.chat).toList();
    final work = view.scope == OwnerSearchScope.chat
        ? const <OwnerMessageHit>[]
        : hits
              .where((h) => h.scope == OwnerSearchScope.work && (!archivedOnly || h.archived) && visibleWork(h))
              .toList();
    final titles = view.scope == OwnerSearchScope.chat
        ? const <SessionSearchResult>[]
        : [if (!archivedOnly) ...view.results.active, ...view.results.archived]
              .where(
                (r) =>
                    r.session.sessionId != page?.mainSessionId &&
                    drawerWorkVisible(drawerWorkSource(r.session, origins)),
              )
              .toList();
    final choices = <_SearchChoice>[];
    void addMessageChoice(OwnerMessageHit h) => choices.add((
      id: 'message:${h.identity}',
      activate: () {
        if (anchor != null) unawaited(onLocation(h, anchor));
      },
    ));
    for (final h in chat) {
      addMessageChoice(h);
    }
    for (final h in work) {
      addMessageChoice(h);
    }
    for (final r in titles) {
      choices.add((
        id: 'title:${r.session.sessionId}',
        activate: () {
          if (r.archived) {
            unawaited(_openArchived(context, ref, r.session, onPick));
          } else {
            onPick(r.session.sessionId);
          }
        },
      ));
    }
    final selected = onResults(choices);
    final clock = now ?? DateTime.now();
    var index = 0;
    Widget messageTile(OwnerMessageHit h) {
      final at = index++;
      return _OwnerMessageTile(
        key: isDesktop && at == selected ? highlightedKey : ValueKey(h.identity),
        hit: h,
        title: h.scope == OwnerSearchScope.chat
            ? (h.role == 'owner' ? l10n.shellOwnerHistoryOwner : l10n.shellOwnerHistoryAssistant)
            : (h.title?.trim().isNotEmpty == true
                  ? h.title!
                  : directory[h.sessionId] == null
                  ? l10n.shellOwnerHistoryWork
                  : sessionTitle(directory[h.sessionId]!)),
        terms: view.results.terms,
        now: clock,
        highlighted: isDesktop && at == selected,
        onTap: choices[at].activate,
      );
    }

    Widget titleTile(SessionSearchResult r) {
      final at = index++;
      return SearchResultTile(
        key: isDesktop && at == selected ? highlightedKey : ValueKey('title:${r.session.sessionId}'),
        result: r,
        terms: view.results.terms,
        showFolder: view.results.showFolders,
        current: r.session.sessionId == ref.watch(currentSessionProvider),
        highlighted: isDesktop && at == selected,
        now: clock,
        onTap: choices[at].activate,
      );
    }

    final pending = view.content == ContentSearchStatus.pending;
    final failed = view.content == ContentSearchStatus.failed || (view.ownerPage != null && page == null);
    final complete = view.content == ContentSearchStatus.ready && page != null && !page.hasMore && !page.partial;
    final showChat = !archivedOnly && view.scope != OwnerSearchScope.work;
    final showWork = view.scope != OwnerSearchScope.chat;
    final muted = Theme.of(context).textTheme.bodySmall?.copyWith(color: DshColors.of(context).textTertiary);
    Widget note(String text, {ChatStatusTone tone = ChatStatusTone.neutral}) => Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 10),
      child: Text(text, style: muted?.copyWith(color: chatStatusPalette(context, tone).accent)),
    );
    final rows = <Widget>[
      if (!archivedOnly)
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
          child: Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              for (final (scope, label) in [
                (OwnerSearchScope.all, l10n.shellOwnerHistoryAll),
                (OwnerSearchScope.chat, l10n.shellOwnerHistoryChat),
                (OwnerSearchScope.work, l10n.shellOwnerHistoryWork),
              ])
                ChoiceChip(
                  label: Text(label),
                  selected: view.scope == scope,
                  onSelected: (_) => notifier.setScope(scope),
                ),
            ],
          ),
        ),
      if (showChat) ...[
        _Eyebrow(l10n.shellOwnerHistoryChat),
        for (final h in chat) messageTile(h),
        if (page != null && page.mainSessionId == null)
          note(l10n.shellOwnerHistoryUnbound)
        else if (chat.isEmpty && complete)
          note(l10n.shellOwnerHistoryNoMessages),
      ],
      if (showWork) ...[
        _Eyebrow(l10n.shellOwnerHistoryWork),
        if (work.isNotEmpty) ...[note(l10n.shellOwnerHistoryMessageMatches), for (final h in work) messageTile(h)],
        if (titles.isNotEmpty) ...[note(l10n.shellOwnerHistoryTitleMatches), for (final r in titles) titleTile(r)],
        if (work.isEmpty && titles.isEmpty && complete) note(l10n.shellOwnerHistoryNoMessages),
      ],
      if (pending) note(l10n.shellOwnerHistorySearching, tone: ChatStatusTone.info),
      if (failed)
        Padding(
          padding: const EdgeInsets.all(8),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  view.query.length > SessionSearchController.maxOwnerQueryLength
                      ? l10n.shellOwnerHistoryQueryLimit
                      : l10n.shellOwnerHistoryFailed,
                  style: muted?.copyWith(color: chatStatusPalette(context, ChatStatusTone.failure).accent),
                ),
              ),
              if (view.query.length <= SessionSearchController.maxOwnerQueryLength)
                TextButton(onPressed: notifier.retry, child: Text(l10n.commonRetry)),
            ],
          ),
        ),
      if (!pending && !failed && page?.hasMore == true) ...[
        if (page?.partial == true || choices.isEmpty) note(l10n.shellOwnerHistoryPartial, tone: ChatStatusTone.warning),
        TextButton(
          key: const ValueKey('owner-search-more'),
          onPressed: () => unawaited(notifier.loadMore()),
          child: Text(l10n.shellOwnerHistoryMore),
        ),
      ],
      if (!pending && !failed && page?.partial == true && page?.hasMore == false)
        Padding(
          padding: const EdgeInsets.all(8),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  l10n.shellOwnerHistoryIncomplete,
                  style: muted?.copyWith(color: chatStatusPalette(context, ChatStatusTone.warning).accent),
                ),
              ),
              TextButton(onPressed: notifier.retry, child: Text(l10n.commonRetry)),
            ],
          ),
        ),
    ];
    final side = SessionSearchPage.sideFor(MediaQuery.sizeOf(context).width);
    // Lazy children; the Host returns bounded pages. No historical body is kept
    // on disk; the exact preview is loaded only when a user selects a hit.
    return ListView.builder(
      padding: EdgeInsets.fromLTRB(side, 4, side, MediaQuery.paddingOf(context).bottom + 24),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      itemCount: rows.length,
      itemBuilder: (_, i) => rows[i],
    );
  }
}

class _OwnerMessageTile extends StatelessWidget {
  const _OwnerMessageTile({
    super.key,
    required this.hit,
    required this.title,
    required this.terms,
    required this.now,
    required this.highlighted,
    required this.onTap,
  });
  final OwnerMessageHit hit;
  final String title;
  final List<String> terms;
  final DateTime now;
  final bool highlighted;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n, theme = Theme.of(context);
    final muted = DshColors.of(context).textTertiary;
    final style = theme.textTheme.bodySmall!.copyWith(color: theme.colorScheme.onSurfaceVariant, height: 1.4);
    final accent = TextStyle(color: theme.colorScheme.primary, fontWeight: FontWeight.w600);
    final excerpt = excerptAround(hit.snippet, matchRanges(hit.snippet, terms));
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          decoration: highlighted
              ? BoxDecoration(
                  border: Border.all(color: desktopFocusRing(context)),
                  borderRadius: BorderRadius.circular(12),
                )
              : null,
          padding: const EdgeInsets.fromLTRB(12, 9, 12, 11),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
                    ),
                  ),
                  const SizedBox(width: 8),
                  if (hit.time != null)
                    Text(searchDateLabel(hit.time!, now), style: theme.textTheme.labelSmall?.copyWith(color: muted)),
                  if (highlighted) const SizedBox(width: 5),
                  if (highlighted) Icon(AppIcons.enterKey, size: 14, color: muted),
                ],
              ),
              if (hit.scope == OwnerSearchScope.work) ...[
                const SizedBox(height: 3),
                Text(
                  [
                    hit.role == 'owner' ? l10n.shellOwnerHistoryOwner : l10n.shellOwnerHistoryAssistant,
                    if (hit.archived) l10n.shellArchived,
                  ].join(' · '),
                  style: theme.textTheme.labelSmall?.copyWith(color: muted),
                ),
              ],
              const SizedBox(height: 3),
              HighlightedText(excerpt.text, ranges: excerpt.ranges, style: style, highlight: accent, maxLines: 3),
            ],
          ),
        ),
      ),
    );
  }
}

/// Archived conversations can't be opened as they are (the Host stops their
/// work); offer to restore before opening, or permanently delete them.
Future<void> _openArchived(
  BuildContext context,
  WidgetRef ref,
  SessionSummary session,
  ValueChanged<String> onPick,
) async {
  final container = ProviderScope.containerOf(context, listen: false);
  final owner = container.read(activeHostProvider);
  final connection = container.read(activeConnectionProvider).value;
  final generation = connection?.client.mux.generation;
  final deletionOwner = captureSessionDeletionOwner(ref);
  var retired = false;
  final hosts = container.listen(activeHostProvider, (_, next) {
    if (next != owner) retired = true;
  });
  final connections = container.listen(activeConnectionProvider, (_, next) {
    if (next.isLoading || next.hasError || !identical(next.value, connection)) retired = true;
  }, fireImmediately: true);
  bool owned() =>
      !retired && !hosts.closed && !connections.closed && identical(connection?.client.mux.generation, generation);
  try {
    final action = await showAppSheet<_ArchivedAction>(
      context,
      builder: (sheet) => SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SheetHeader(sessionTitle(session)),
            Padding(
              padding: const EdgeInsets.fromLTRB(kSheetGutter, 0, kSheetGutter, 8),
              child: Text(
                context.l10n.shellRestoreBeforeOpening,
                style: Theme.of(sheet).textTheme.bodyMedium
                    ?.copyWith(color: Theme.of(sheet).colorScheme.onSurfaceVariant),
              ),
            ),
            SheetGroup(
              children: [
                ListTile(
                  leading: const Icon(AppIcons.unarchive),
                  title: Text(context.l10n.shellRestoreAndOpen),
                  onTap: () => Navigator.pop(sheet, _ArchivedAction.restore),
                ),
                SessionDeleteTile(
                  ids: [session.sessionId],
                  owner: deletionOwner,
                  archived: true,
                  onTap: () => Navigator.pop(sheet, _ArchivedAction.delete),
                ),
              ],
            ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
    if (!context.mounted) return;
    if (action == _ArchivedAction.delete && deletionOwner != null) {
      await deleteSessionsFlow(context, ref, [session.sessionId], owner: deletionOwner, archived: true);
      return;
    }
    if (action != _ArchivedAction.restore || !owned()) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    try {
      await unarchiveSession(ref, session.sessionId);
      if (context.mounted && owned()) onPick(session.sessionId);
    } catch (_) {
      if (context.mounted && owned()) messenger?.showSnackBar(SnackBar(content: Text(appL10n.shellRestoreFailed)));
    }
  } finally {
    deletionOwner?.close();
    hosts.close();
    connections.close();
  }
}

/// One search hit: highlighted title with its date, the folder when the host's
/// conversations span several, and the Host's excerpt around a content match.
class SearchResultTile extends StatelessWidget {
  const SearchResultTile({
    super.key,
    required this.result,
    required this.terms,
    required this.showFolder,
    required this.current,
    this.highlighted = false,
    required this.now,
    required this.onTap,
  });

  final SessionSearchResult result;
  final List<String> terms;
  final bool showFolder;
  final bool current;

  /// Keyboard-selected hit on desktop (↑ / ↓ + Enter).
  final bool highlighted;
  final DateTime now;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final colors = DshColors.of(context);
    final shape = Squircle.border(
      AppShape.md,
      side: highlighted ? BorderSide(color: desktopFocusRing(context), width: 1.2) : BorderSide.none,
    );
    final session = result.session;
    final title = sessionTitle(session);
    final folder = showFolder ? folderLabel(session.cwd) : null;
    final snippet = result.snippet;
    final excerpt = snippet == null || snippet.isEmpty ? null : excerptAround(snippet, matchRanges(snippet, terms));
    final hit = TextStyle(color: scheme.primary, fontWeight: FontWeight.w600);
    final date = searchDateLabel(session.updatedAt, now);

    return Semantics(
      button: true,
      selected: current || highlighted,
      label: [
        title,
        if (session.running) l10n.shellCurrentlyRunning,
        if (result.archived) l10n.shellArchived,
        date,
        ?excerpt?.text,
      ].join(l10n.shellSemanticsSeparator),
      excludeSemantics: true,
      onTap: onTap,
      child: Pressable(
        scale: 0.985,
        behavior: HitTestBehavior.translucent,
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            onTap: onTap,
            splashFactory: rowSplash(context),
            customBorder: shape,
            child: TweenAnimationBuilder<double>(
              key: ValueKey(session.sessionId),
              tween: Tween(end: current ? 1 : 0),
              duration: AppMotion.of(context, AppMotion.quick),
              curve: AppMotion.std,
              builder: (context, t, child) {
                final base = sessionSelectionColor(context);
                final currentFill = base.withValues(alpha: base.a * t);
                final fill = highlighted ? Color.alphaBlend(desktopHoverFill(context), currentFill) : currentFill;
                return Ink(
                  decoration: ShapeDecoration(color: fill, shape: shape),
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 11),
                  child: child,
                );
              },
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: HighlightedText(
                          title,
                          ranges: session.title == null ? const [] : matchRanges(title, terms),
                          maxLines: 1,
                          style: theme.textTheme.bodyLarge!.copyWith(
                            fontSize: 15,
                            height: 1.4,
                            color: result.archived ? scheme.onSurfaceVariant : scheme.onSurface,
                            fontWeight: current || highlighted ? FontWeight.w600 : FontWeight.w500,
                          ),
                          highlight: hit,
                        ),
                      ),
                      if (session.running) ...[
                        const SizedBox(width: 8),
                        const StatusDot(tone: StatusTone.busy, size: 7),
                      ],
                      const SizedBox(width: 10),
                      Text(
                        date,
                        style: AppType.tabular(theme.textTheme.labelSmall!.copyWith(color: colors.textTertiary)),
                      ),
                      if (highlighted) ...[
                        const SizedBox(width: 8),
                        Icon(AppIcons.enterKey, size: 14, color: colors.textTertiary),
                      ],
                    ],
                  ),
                  if (folder != null) ...[
                    const SizedBox(height: 2),
                    Row(
                      children: [
                        Icon(AppIcons.workspace, size: 13, color: colors.textTertiary),
                        const SizedBox(width: 4),
                        Flexible(
                          child: HighlightedText(
                            folder,
                            ranges: matchRanges(folder, terms),
                            maxLines: 1,
                            style: theme.textTheme.bodySmall!.copyWith(color: colors.textTertiary),
                            highlight: hit,
                          ),
                        ),
                      ],
                    ),
                  ],
                  if (excerpt != null) ...[
                    const SizedBox(height: 3),
                    HighlightedText(
                      excerpt.text,
                      ranges: excerpt.ranges,
                      maxLines: 2,
                      style: theme.textTheme.bodySmall!.copyWith(
                        fontSize: 13,
                        height: 1.45,
                        color: scheme.onSurfaceVariant,
                      ),
                      highlight: hit,
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// [text] with [ranges] drawn in [highlight] over [style].
class HighlightedText extends StatelessWidget {
  const HighlightedText(
    this.text, {
    super.key,
    required this.ranges,
    required this.style,
    required this.highlight,
    this.maxLines,
  });

  final String text;
  final List<MatchRange> ranges;
  final TextStyle style;
  final TextStyle highlight;
  final int? maxLines;

  @override
  Widget build(BuildContext context) {
    final spans = <TextSpan>[];
    var at = 0;
    for (final r in ranges) {
      if (r.start < at || r.end > text.length) continue;
      if (r.start > at) spans.add(TextSpan(text: text.substring(at, r.start)));
      spans.add(TextSpan(text: text.substring(r.start, r.end), style: highlight));
      at = r.end;
    }
    if (at < text.length) spans.add(TextSpan(text: text.substring(at)));
    return Text.rich(
      TextSpan(style: style, children: spans),
      maxLines: maxLines,
      overflow: maxLines == null ? null : TextOverflow.ellipsis,
    );
  }
}

/// Short date for a result: the time today, 昨天, `M月d日` this year, else
/// `yyyy/M/d`.
String searchDateLabel(DateTime at, DateTime now) {
  final local = at.toLocal();
  // Compare calendar dates on a fixed-length day axis, including across DST.
  final today = DateTime.utc(now.year, now.month, now.day);
  final day = DateTime.utc(local.year, local.month, local.day);
  final diff = today.difference(day).inDays;
  if (diff <= 0) return '${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
  if (diff == 1) return appL10n.commonYesterday;
  if (local.year == now.year) return appL10n.monthDay(local);
  return '${local.year}/${local.month}/${local.day}';
}

/// Content-search status under the results: searching, titles only on this
/// host, a failure with retry, or the Host's 20-hit cap.
class _ContentFooter extends ConsumerWidget {
  const _ContentFooter({required this.view, this.centered = false}) : _pending = false;

  const _ContentFooter.pending() : view = const SessionSearchView(), centered = false, _pending = true;

  final SessionSearchView view;

  /// Under the "nothing found" notice: centred like it.
  final bool centered;
  final bool _pending;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final style = theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary);
    Widget line(Widget child) => Padding(
      padding: const EdgeInsets.fromLTRB(12, 14, 12, 0),
      child: centered ? Center(child: child) : child,
    );
    final status = _pending ? ContentSearchStatus.pending : view.content;
    return switch (status) {
      ContentSearchStatus.pending => line(
        Row(
          children: [
            SizedBox.square(
              dimension: 12,
              child: CircularProgressIndicator(strokeWidth: 1.6, color: colors.textTertiary),
            ),
            const SizedBox(width: 8),
            Text(l10n.shellSearchingMessages, style: style),
          ],
        ),
      ),
      ContentSearchStatus.unsupported => line(
        Text(l10n.shellHostTitleSearchOnly, textAlign: centered ? TextAlign.center : null, style: style),
      ),
      ContentSearchStatus.failed => line(
        Row(
          mainAxisSize: centered ? MainAxisSize.min : MainAxisSize.max,
          children: [
            Flexible(
              fit: centered ? FlexFit.loose : FlexFit.tight,
              child: Text(l10n.shellContentSearchFailed, style: style),
            ),
            TextButton(
              onPressed: () => ref.read(sessionSearchProvider.notifier).retry(),
              style: TextButton.styleFrom(minimumSize: const Size(0, 32), visualDensity: VisualDensity.compact),
              child: Text(l10n.commonRetry),
            ),
          ],
        ),
      ),
      ContentSearchStatus.ready when view.hasMore => line(Text(l10n.shellContentSearchLimit, style: style)),
      _ => const SizedBox.shrink(),
    };
  }
}

class _Eyebrow extends StatelessWidget {
  const _Eyebrow(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 18, 12, 6),
      child: Text(text, style: AppType.eyebrow(color: DshColors.of(context).textTertiary)),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.title, this.body, this.action});

  final IconData icon;
  final String title;
  final String? body;
  final (String, VoidCallback)? action;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 56),
      child: EmptyView(icon: icon, title: title, message: body, actionLabel: action?.$1, onAction: action?.$2),
    );
  }
}
