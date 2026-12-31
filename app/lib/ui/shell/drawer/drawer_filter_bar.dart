// The drawer's one compact Work filter: All, Running, Work, and a shortcut to Spaces.

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../desktop/platform.dart';
import '../../../desktop/ui/desktop_bits.dart';
import '../../../feel/feel.dart';
import '../../../l10n/l10n.dart';
import '../../../state/drawer_view_state.dart';
import '../../../state/hosts_state.dart';
import '../../../state/notify_state.dart' show viewedChatProvider;
import '../../../state/read_list_cache.dart' show ReadListStatus;
import '../../../state/session_attention_state.dart';
import '../../../state/work_session_source_state.dart';
import '../../common/capsule_chip.dart';
import '../../common/read_list_status.dart';
import '../../theme/app_icons.dart';
import '../../spaces/spaces_page.dart';
import '../../theme/theme.dart';

/// One row of filter capsules, the first one's edge on the drawer's 10 line.
/// Scrolls sideways when a large text size needs it. Without the Spaces shortcut, hide when
/// the list is empty and nothing is filtered.
class DrawerFilterBar extends ConsumerStatefulWidget {
  const DrawerFilterBar({super.key, this.onOpenSpaces});
  final VoidCallback? onOpenSpaces;

  /// Gap between capsules.
  static const gap = 4.0;

  /// Compact gap on desktop so all four filters fit cleanly inside a 256px sidebar.
  static const desktopGap = 4.0;

  @override
  ConsumerState<DrawerFilterBar> createState() => _DrawerFilterBarState();
}

typedef _Activity = (DrawerFilter, String, Object?);

class _DrawerFilterBarState extends ConsumerState<DrawerFilterBar> {
  final _seen = <_Activity>{};
  final _overviewSeen = <_Activity>{};

  @override
  Widget build(BuildContext context) {
    ref.listen(activeHostProvider, (_, _) {
      _seen.clear();
      _overviewSeen.clear();
    });
    final l10n = context.l10n;
    final desktop = isDesktop;
    final openSpaces = widget.onOpenSpaces;
    String label(DrawerFilter f) => f == DrawerFilter.running && !desktop ? spText(context, '运行', 'Running') : f.label;
    final work = desktop ? l10n.workSourceOwner : l10n.modeWork;
    final filter = ref.watch(drawerFilterProvider);
    final sourceFilter = ref.watch(workSessionSourceFilterProvider);
    final scope =
        ref.watch(drawerScopeProvider) ??
        (openSpaces == null ? null : const DrawerScope(sessions: [], bots: [], scoped: false, readOnly: true));
    final origins = ref.watch(workSessionOriginsProvider);
    final visibleSessions = scope?.sessions.where((s) => drawerWorkVisible(drawerWorkSource(s, origins)));
    if (scope == null ||
        (visibleSessions!.isEmpty &&
            openSpaces == null &&
            filter == DrawerFilter.all &&
            sourceFilter == WorkSessionSourceFilter.all)) {
      return const SizedBox(width: double.infinity);
    }
    final requests = scope.readOnly ? const <String, PendingKind>{} : ref.watch(pendingInteractionsProvider);
    final unreadIds = scope.readOnly ? const <String>{} : ref.watch(unreadSessionIdsProvider);
    final activity = <_Activity>{};
    if (!scope.readOnly) {
      for (final session in visibleSessions) {
        final id = session.sessionId;
        if (session.running) activity.add((DrawerFilter.running, id, null));
        if (requests[id] case final kind?) activity.add((DrawerFilter.pending, id, kind));
        if (unreadIds.contains(id)) activity.add((DrawerFilter.unread, id, session.updatedAt));
      }
    }
    // Acknowledging an indicator never mutates the underlying unread or approval state.
    _seen.retainAll(activity);
    _overviewSeen.retainAll(activity);
    final viewed = ref.watch(viewedChatProvider);
    if (viewed != null && viewed.host == ref.watch(activeHostProvider)) {
      _seen.addAll(activity.where((event) => event.$2 == viewed.sessionId));
    }
    void select(DrawerFilter f) {
      setState(() {
        if (f == DrawerFilter.all) {
          _overviewSeen.addAll(activity);
        } else {
          _seen.addAll(activity.where((event) => event.$1 == f));
        }
      });
      ref.read(workSessionSourceFilterProvider.notifier).set(WorkSessionSourceFilter.all);
      ref.read(drawerFilterProvider.notifier).set(f);
    }

    void selectSource(WorkSessionSourceFilter f) {
      ref.read(drawerFilterProvider.notifier).set(DrawerFilter.all);
      ref.read(workSessionSourceFilterProvider.notifier).set(f);
    }

    final unseen = activity.difference(_seen);
    Widget? indicator(DrawerFilter f) {
      final visible = f == DrawerFilter.all
          ? unseen.any((event) => !_overviewSeen.contains(event))
          : unseen.any((event) => event.$1 == f);
      if (!visible) return null;
      final dark = Theme.of(context).brightness == Brightness.dark;
      final color = switch (f) {
        DrawerFilter.all => dark ? const Color(0xffc4a7ff) : const Color(0xff8154cc),
        DrawerFilter.running => dark ? const Color(0xff50e3aa) : const Color(0xff00865e),
        DrawerFilter.pending => dark ? const Color(0xffffbe59) : const Color(0xffb66800),
        DrawerFilter.unread => dark ? const Color(0xff6bbcff) : const Color(0xff1970c8),
      };
      return _ActivityLight(key: ValueKey('drawer-activity-${f.name}'), color: color);
    }

    // Stale cached data is shown as a quiet ring around the selected filter
    // instead of lengthening its capsule with status words; the words remain
    // on the accessibility label.
    final stale = scope.readOnly && scope.status != ReadListStatus.current;
    // On the drawer's glass the chips' opaque canvas would hide their faint
    // fill (the capsule clears it only in dark mode).
    final chips = <Widget>[
      for (final f in [DrawerFilter.all, DrawerFilter.running])
        Semantics(
          label: l10n.shellFilterLabel(
            f == filter && sourceFilter == WorkSessionSourceFilter.all && stale
                ? readListHeading(label(f), scope.status)
                : label(f),
          ),
          selected: f == filter && sourceFilter == WorkSessionSourceFilter.all,
          excludeSemantics: true,
          button: true,
          onTap: () => select(f),
          child: _StatusHalo(
            key: ValueKey('drawer-filter-halo-${f.name}'),
            active: f == filter && sourceFilter == WorkSessionSourceFilter.all && stale,
            child: desktop
                ? _DesktopFilterChip(
                    key: ValueKey('drawer-filter-${f.name}'),
                    label: label(f),
                    selected: f == filter && sourceFilter == WorkSessionSourceFilter.all,
                    onSelected: () => select(f),
                  )
                : CapsuleChoiceChip(
                    segment: DrawerSegment.status,
                    indicator: indicator(f),
                    label: label(f),
                    selected: f == filter && sourceFilter == WorkSessionSourceFilter.all,
                    onSelected: () => select(f),
                  ),
          ),
        ),
      for (final source in [WorkSessionSourceFilter.owner])
        Semantics(
          selected: sourceFilter == source,
          button: true,
          excludeSemantics: true,
          label: l10n.shellFilterLabel(sourceFilter == source && stale ? readListHeading(work, scope.status) : work),
          onTap: () => selectSource(source),
          child: _StatusHalo(
            key: ValueKey('drawer-source-filter-${source.name}'),
            active: sourceFilter == source && stale,
            child: desktop
                ? _DesktopFilterChip(
                    label: work,
                    selected: sourceFilter == source,
                    onSelected: () => selectSource(source),
                  )
                : CapsuleChoiceChip(
                    segment: DrawerSegment.status,
                    label: work,
                    selected: sourceFilter == source,
                    onSelected: () => selectSource(source),
                  ),
          ),
        ),
      if (openSpaces != null)
        CapsuleChoiceChip(
          key: const ValueKey('drawer-owner-spaces'),
          segment: DrawerSegment.status,
          label: spText(context, '空间', 'Spaces'),
          selected: false,
          onSelected: openSpaces,
        ),
    ];
    return DrawerSegments(children: chips);
  }
}

/// Compact frosted filter capsule sized so all four filters fit inside the 256px desktop sidebar.
class _DesktopFilterChip extends StatelessWidget {
  const _DesktopFilterChip({super.key, required this.label, required this.selected, required this.onSelected});

  final String label;
  final bool selected;
  final VoidCallback onSelected;

  static const _radius = BorderRadius.all(Radius.circular(999));
  static const _hoverDuration = Duration(milliseconds: 120);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    final surfaces = DshSurfaces.maybeOf(context);
    final hairline = surfaces?.card.hairline ?? scheme.onSurface.withValues(alpha: dark ? 0.08 : 0.07);
    final rest = selected
        ? scheme.onSurface
        : surfaces != null
        ? surfaces.pill.fill.withValues(alpha: dark ? 0.055 : 0.48)
        : (dark ? Colors.white.withValues(alpha: 0.055) : scheme.onSurface.withValues(alpha: 0.045));
    final border = selected ? BorderSide(color: scheme.onSurface, width: 0.5) : BorderSide(color: hairline, width: 0.5);
    final hoverBorder = BorderSide(color: scheme.onSurface.withValues(alpha: dark ? 0.16 : 0.13), width: 0.5);
    return DesktopHover(
      onTap: () => Feel.unlessFelt(onSelected, Haptic.tick),
      selected: selected,
      borderRadius: _radius,
      rest: rest,
      border: border,
      hoverBorder: hoverBorder,
      duration: _hoverDuration,
      cursor: SystemMouseCursors.click,
      child: SizedBox(
        height: 26,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8.5),
          child: Center(
            widthFactor: 1,
            child: Text(
              label,
              maxLines: 1,
              softWrap: false,
              style: theme.textTheme.labelMedium?.copyWith(
                fontSize: 12,
                height: 1.1,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                color: selected ? scheme.surface : scheme.onSurfaceVariant,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 「对话列表」 options: a round key at the end of the workspace row, its
/// visible circle ending on the 10 line.
class DrawerViewButton extends StatelessWidget {
  const DrawerViewButton({super.key, required this.onTap});

  final VoidCallback onTap;

  /// Visible circle and tap target (the workspace row's height).
  static const size = 36.0;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return Tooltip(
      message: l10n.shellChatList,
      child: Semantics(
        button: true,
        label: l10n.shellChatList,
        onTap: onTap,
        excludeSemantics: true,
        child: Material(
          type: MaterialType.transparency,
          shape: const CircleBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: SizedBox.square(
              dimension: size,
              child: Icon(AppIcons.more, size: 20, color: DshColors.of(context).textTertiary),
            ),
          ),
        ),
      ),
    );
  }
}

/// A quiet breathing ring around the selected filter while the list is only
/// showing a cached / not-yet-updated result. It paints inside the chip's own
/// bounds, so it changes no layout, hit area or text contrast, and it stays
/// static (no ticker) to avoid a continuous repaint budget.
class _StatusHalo extends StatelessWidget {
  const _StatusHalo({super.key, required this.active, required this.child});

  final bool active;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (!active) return child;
    final color = Theme.of(context).colorScheme.primary;
    return CustomPaint(
      key: const ValueKey('drawer-filter-halo-ring'),
      foregroundPainter: _StatusHaloPainter(color),
      child: child,
    );
  }
}

class _StatusHaloPainter extends CustomPainter {
  const _StatusHaloPainter(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = (Offset.zero & size).deflate(0.75);
    if (rect.width <= 0 || rect.height <= 0) return;
    final rrect = RRect.fromRectAndRadius(rect, Radius.circular(size.height / 2));
    final glow = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3.4
      ..color = color.withValues(alpha: 0.20)
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2.2);
    canvas.drawRRect(rrect, glow);
    final ring = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.4
      ..color = color.withValues(alpha: 0.76);
    canvas.drawRRect(rrect, ring);
  }

  @override
  bool shouldRepaint(_StatusHaloPainter oldDelegate) => oldDelegate.color != color;
}

/// Keep the two filters on the same grid, including narrow phones and large type.
class DrawerSegments extends StatelessWidget {
  const DrawerSegments({super.key, required this.children, this.source = false});
  final List<Widget> children;
  final bool source;

  @override
  Widget build(BuildContext context) {
    const gap = DrawerFilterBar.gap;
    return Padding(
      padding: EdgeInsets.fromLTRB(10, source ? 2 : 4, 10, source ? 8 : 2),
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: source ? Colors.transparent : Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.045),
          borderRadius: BorderRadius.circular(12),
        ),
        child: LayoutBuilder(
          builder: (context, box) {
            final english = Localizations.localeOf(context).languageCode == 'en';
            // Four compact segments fit normal Chinese phones. Longer
            // translated labels get a two-column layout without clipping.
            final minWidth = MediaQuery.textScalerOf(context).scale(12) * (english ? 7.8 : 4) + 8;
            final columns = box.maxWidth >= minWidth * 4 + gap * 3
                ? 4
                : box.maxWidth >= minWidth * 2 + gap
                ? 2
                : 1;
            final width = (box.maxWidth - gap * (columns - 1)) / columns;
            return Wrap(
              spacing: gap,
              runSpacing: gap,
              children: [for (final child in children) SizedBox(width: width, child: child)],
            );
          },
        ),
      ),
    );
  }
}

class _ActivityLight extends StatefulWidget {
  const _ActivityLight({super.key, required this.color});
  final Color color;

  @override
  State<_ActivityLight> createState() => _ActivityLightState();
}

class _ActivityLightState extends State<_ActivityLight> with SingleTickerProviderStateMixin {
  late final _pulse = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600));
  late final _opacity = _pulse.drive(CurveTween(curve: Curves.easeInOut)).drive(Tween(begin: 0.55, end: 1.0));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (AppMotion.reduced(context) || !TickerMode.valuesOf(context).enabled) {
      _pulse.stop();
      _pulse.value = 1;
    } else if (!_pulse.isAnimating) {
      _pulse.repeat(reverse: true);
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FadeTransition(
    opacity: _opacity,
    child: Container(
      width: 6,
      height: 6,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: widget.color,
        boxShadow: [BoxShadow(color: widget.color.withValues(alpha: .35), blurRadius: 4)],
      ),
    ),
  );
}
