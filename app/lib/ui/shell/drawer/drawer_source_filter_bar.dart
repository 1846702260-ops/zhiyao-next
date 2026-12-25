import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../desktop/platform.dart';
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
    final chips = <Widget>[
      for (final f in WorkSessionSourceFilter.values)
        CapsuleChoiceChip(
          key: ValueKey('drawer-source-filter-${f.name}'),
          labelPadding: const EdgeInsets.symmetric(horizontal: 2),
          label: label(f),
          selected: filter == f,
          onSelected: () => ref.read(workSessionSourceFilterProvider.notifier).set(f),
        ),
    ];
    // 桌面侧栏保持原有单行横向排布；手机左抽屉（80% 屏宽）改为自动换行，
    // 全部来源 / 主人创建 / 知遥交办 / 来源未知 完整显示，不横向截断。
    if (isDesktop) {
      return SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(10, 0, 20, 4),
        child: Row(
          children: [
            for (final (i, chip) in chips.indexed) ...[
              if (i > 0) const SizedBox(width: 4),
              chip,
            ],
          ],
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
      child: Wrap(
        spacing: 3,
        runSpacing: 6,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: chips,
      ),
    );
  }
}
