// The ordinary Chat drawer keeps its original destinations. Only a visible
// drawer reads the owner-confirmed pinned Spaces; no cold-start background read.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../theme/app_icons.dart';
import 'library_page.dart';
import 'space_api.dart';
import 'spaces_page.dart';

class SpaceDrawerEntry extends ConsumerWidget {
  const SpaceDrawerEntry({super.key, required this.onClose, this.library = false});
  final bool library;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // HomeShell hides the retained drawer with Visibility/TickerMode. This
    // branch disposes pinned polling before it subscribes to the current Host.
    if (!TickerMode.valuesOf(context).enabled) return const SizedBox.shrink();
    final api = ref.watch(spacesApiProvider);
    void open([String? id]) {
      unawaited(openOwnerSpaces(context, spaceId: id));
      onClose();
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ListTile(
            key: ValueKey(library ? 'drawer-library' : 'drawer-owner-spaces'),
            dense: true,
            leading: Icon(
              library ? AppIcons.files : Icons.dashboard_customize_outlined,
              color: Theme.of(context).colorScheme.primary,
            ),
            title: Text(library ? spText(context, '资料库', 'Library') : spText(context, '空间', 'Spaces')),
            trailing: const Icon(Icons.chevron_right_rounded, size: 20),
            onTap: library
                ? () {
                    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const LibraryPage()));
                    onClose();
                  }
                : open,
          ),
          _PinnedSpaces(key: ObjectKey(api), api: api, onOpen: open),
        ],
      ),
    );
  }
}

class _PinnedSpaces extends StatefulWidget {
  const _PinnedSpaces({super.key, required this.api, required this.onOpen});
  final SpacesApi api;
  final ValueChanged<String> onOpen;
  @override
  State<_PinnedSpaces> createState() => _PinnedSpacesState();
}

class _PinnedSpacesState extends State<_PinnedSpaces> {
  List<OwnerSpace> _pinned = const [];
  Timer? _timer;
  late final AppLifecycleListener _life;
  bool _foreground = true, _reading = false;

  @override
  void initState() {
    super.initState();
    _foreground =
        WidgetsBinding.instance.lifecycleState == null ||
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
    _life = AppLifecycleListener(
      onStateChange: (state) {
        _foreground = state == AppLifecycleState.resumed;
        if (_foreground) unawaited(_refresh());
      },
    );
    WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_refresh()));
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => unawaited(_refresh()));
  }

  @override
  void dispose() {
    _timer?.cancel();
    _life.dispose();
    super.dispose();
  }

  Future<void> _refresh() async {
    if (!mounted ||
        !_foreground ||
        _reading ||
        !TickerMode.valuesOf(context).enabled ||
        !(ModalRoute.of(context)?.isCurrent ?? true)) {
      return;
    }
    _reading = true;
    try {
      final rows = await widget.api.list();
      if (!mounted) return;
      final pinned = rows.where((s) => s.pinned && !s.archived).toList()
        ..sort((a, b) {
          final cmp = a.order.compareTo(b.order);
          return cmp == 0 ? a.id.compareTo(b.id) : cmp;
        });
      setState(() => _pinned = pinned);
    } catch (_) {
      if (mounted) setState(() => _pinned = const []);
    } finally {
      _reading = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final limit = MediaQuery.sizeOf(context).height < 650 ? 1 : 3;
    if (_pinned.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final space in _pinned.take(limit))
          InkWell(
            key: ValueKey('drawer-space-${space.id}'),
            borderRadius: BorderRadius.circular(10),
            onTap: () => widget.onOpen(space.id),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              child: Row(
                children: [
                  Icon(Icons.push_pin_outlined, color: colors.primary, size: 16),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      space.title,
                      overflow: TextOverflow.ellipsis,
                      maxLines: 1,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ),
                  const Icon(Icons.chevron_right_rounded, size: 16),
                ],
              ),
            ),
          ),
        if (_pinned.length > limit)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: Text(
              spText(context, '其余置顶空间请在空间列表查看', 'More pinned Spaces in the directory'),
              style: Theme.of(context).textTheme.labelSmall,
            ),
          ),
      ],
    );
  }
}
