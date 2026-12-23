import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../l10n/l10n.dart';
import '../../../state/drawer_view_state.dart';
import '../../../state/work_session_source_state.dart';
import '../../common/capsule_chip.dart';

/// A second, independent filter row: source of the Work conversation. The
/// status filter above stays untouched and both apply together.
class DrawerSourceFilterBar extends ConsumerWidget {
  const DrawerSourceFilterBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final scope = ref.watch(drawerScopeProvider);
    final filter = ref.watch(workSessionSourceFilterProvider);
    if (scope == null || scope.sessions.isEmpty) return const SizedBox(width: double.infinity);
    String label(WorkSessionSourceFilter f) => switch (f) {
      WorkSessionSourceFilter.all => l.workSourceAll,
      WorkSessionSourceFilter.owner => l.workSourceOwner,
      WorkSessionSourceFilter.zhiyao => l.workSourceZhiyao,
      WorkSessionSourceFilter.unknown => l.workSourceUnknown,
    };
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.fromLTRB(10, 0, 20, 4),
      child: Row(
        children: [
          for (final (i, f) in WorkSessionSourceFilter.values.indexed) ...[
            if (i > 0) const SizedBox(width: 4),
            CapsuleChoiceChip(
              key: ValueKey('drawer-source-filter-${f.name}'),
              label: label(f),
              selected: filter == f,
              onSelected: () => ref.read(workSessionSourceFilterProvider.notifier).set(f),
            ),
          ],
        ],
      ),
    );
  }
}
