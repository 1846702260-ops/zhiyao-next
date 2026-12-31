import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../feel/feel.dart';
import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../../state/quick_panel_state.dart';
import '../settings/quick_panel_items_sheet.dart';
import '../shell/drawer/drawer_destination.dart';
import '../shell/quick_panel.dart' show DrawerDestinationLook;
import '../theme/app_icons.dart';
import '../theme/theme.dart';

import 'drawer_drag.dart';

class QuickPillsBar extends ConsumerWidget {
  const QuickPillsBar({super.key, required this.onOpen, this.editing = false, this.onEdit});
  final bool editing;
  final VoidCallback? onEdit;

  final ValueChanged<DrawerDestination> onOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final items = ref.watch(quickPanelProvider.select((p) => p.items));
    final add = Semantics(
      button: true,
      label: l10n.navQuickPillsAdd,
      child: GlassSurface(
        key: const ValueKey('quick-pills-add'),
        tier: GlassTier.pill,
        stadium: true,
        onTap: onEdit ?? () => showQuickPanelItems(context),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(AppIcons.add, size: 15, color: colors.textTertiary),
              const SizedBox(width: 4),
              Text(
                items.isEmpty ? l10n.navQuickPillsAdd : '',
                style: theme.textTheme.labelMedium?.copyWith(color: colors.textTertiary),
              ),
            ],
          ),
        ),
      ),
    );

    return SizedBox(
      height: 34,
      child: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          Flexible(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              reverse: true,
              padding: const EdgeInsets.symmetric(horizontal: 2),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final destination in items)
                    Padding(
                      padding: const EdgeInsets.only(left: 8),
                      child: GlassSurface(
                        key: ValueKey('quick-pill-${destination.name}'),
                        tier: GlassTier.pill,
                        stadium: true,
                        onTap: () => onOpen(destination),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(destination.icon, size: 15, color: colors.textTertiary),
                              const SizedBox(width: 5),
                              Text(destination.label(l10n), style: theme.textTheme.labelMedium),
                            ],
                          ),
                        ),
                      ),
                    ),
                  if (items.isEmpty && !editing)
                    Center(child: Text(l10n.navHoldToAdd, style: theme.textTheme.labelMedium)),

                  const SizedBox(width: 2),
                ],
              ),
            ),
          ),
          if (editing) add,
        ],
      ),
    );
  }
}

/// Keep the editor mounted as the toolbar opens, closes or changes sessions.
class SwipeQuickTools extends ConsumerStatefulWidget {
  const SwipeQuickTools({
    super.key,
    required this.sessionId,
    required this.onOpen,
    required this.input,
    required this.child,
  });
  final String? sessionId;
  final ValueChanged<DrawerDestination>? onOpen;
  final TextEditingController input;
  final Widget child;

  @override
  ConsumerState<SwipeQuickTools> createState() => _SwipeQuickToolsState();
}

class _SwipeQuickToolsState extends ConsumerState<SwipeQuickTools> {
  Timer? _idle;
  bool _visible = false, _editing = false, _menu = false;
  final _held = <int>{};
  PointerDownEvent? _start;
  int _epoch = 0;

  @override
  void initState() {
    super.initState();
    widget.input.addListener(_arm);
  }

  @override
  void didUpdateWidget(SwipeQuickTools old) {
    super.didUpdateWidget(old);
    if (old.input != widget.input) {
      old.input.removeListener(_arm);
      widget.input.addListener(_arm);
    }
    if (old.sessionId != widget.sessionId || widget.onOpen == null) _reset();
  }

  @override
  void dispose() {
    widget.input.removeListener(_arm);
    _idle?.cancel();
    super.dispose();
  }

  void _reset() {
    _epoch++;
    _idle?.cancel();
    _held.clear();
    _start = null;
    _visible = _editing = _menu = false;
  }

  void _arm() {
    _idle?.cancel();
    if (!_visible || _held.isNotEmpty || _menu) return;
    _idle = Timer(const Duration(seconds: 5), () {
      if (ModalRoute.of(context)?.isCurrent == false || !widget.input.selection.isCollapsed) {
        _arm();
        return;
      }
      setState(_reset);
    });
  }

  Future<void> _add() async {
    final epoch = _epoch;
    _menu = true;
    _idle?.cancel();
    try {
      await showQuickPanelItems(context);
    } finally {
      if (mounted && epoch == _epoch) {
        _menu = false;
        _arm();
      }
    }
  }

  void _up(PointerEvent e) {
    if (_start?.pointer == e.pointer) _start = null;
    if (_held.remove(e.pointer)) _arm();
  }

  void _move(PointerMoveEvent e) {
    final start = _start;
    if (start == null || e.pointer != start.pointer) return;
    final d = e.position - start.position;
    if (e.timeStamp - start.timeStamp >= kLongPressTimeout || d.dx.abs() > 18 || d.dy > 12) {
      _start = null;
    } else if (d.dy <= -28) {
      _start = null;
      if (!_visible) setState(() => _visible = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final enabled =
        widget.onOpen != null &&
        ref.watch(quickPanelProvider.select((p) => p.toolbar)) &&
        ref.watch(homeTabProvider) == HomeTab.chat;
    if (!enabled && (_visible || _held.isNotEmpty)) _reset();
    return Listener(
      onPointerDown: enabled
          ? (e) {
              _held.add(e.pointer);
              _idle?.cancel();
              if (_held.length > 1) _start = null;
            }
          : null,
      onPointerUp: _up,
      onPointerCancel: _up,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_visible)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Listener(
                onPointerDown: claimToolbarPointer,
                behavior: HitTestBehavior.opaque,
                child: NotificationListener<ScrollNotification>(
                  onNotification: (n) {
                    _arm();
                    return false;
                  },
                  child: RawGestureDetector(
                    key: const ValueKey('quick-toolbar'),
                    behavior: HitTestBehavior.opaque,
                    gestures: {
                      LongPressGestureRecognizer: GestureRecognizerFactoryWithHandlers<LongPressGestureRecognizer>(
                        () => LongPressGestureRecognizer(duration: const Duration(seconds: 2)),
                        (g) => g.onLongPress = () {
                          if (_editing || !_visible || _held.length != 1) return;
                          setState(() => _editing = true);
                          Feel.tick();
                        },
                      ),
                    },
                    child: QuickPillsBar(onOpen: widget.onOpen!, editing: _editing, onEdit: _add),
                  ),
                ),
              ),
            ),
          Listener(
            key: const ValueKey('quick-swipe-area'),
            behavior: HitTestBehavior.translucent,
            onPointerDown: enabled
                ? (e) {
                    if (_held.isEmpty) _start = e;
                  }
                : null,
            onPointerMove: _move,
            child: widget.child,
          ),
        ],
      ),
    );
  }
}
