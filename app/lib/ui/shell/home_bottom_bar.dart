import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../theme/theme.dart';
import 'home_tabs_row.dart';

/// 手机主导航：聊天、工作、动态、点子、目标。
///
/// 五页都留在树上，切页只换可见页，草稿、滚动与运行中的回复不重建。
class HomeBottomBar extends ConsumerWidget {
  const HomeBottomBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final current = ref.watch(homeTabProvider);
    return SafeArea(
      top: false,
      child: Padding(
        key: const ValueKey('home-bottom-bar'),
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
        child: GlassSurface(
        tier: GlassTier.chrome,
        borderRadius: AppShape.radiusXl,
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
        child: Row(
          children: [
            for (final tab in HomeTab.values)
              Expanded(
                child: Semantics(
                  button: true,
                  selected: tab == current,
                  label: HomeTabsRow.labelOf(l10n, tab),
                  excludeSemantics: true,
                  child: InkWell(
                    key: ValueKey('home-bottom-${tab.id}'),
                    borderRadius: BorderRadius.circular(AppShape.md),
                    onTap: () => ref.read(homeTabProvider.notifier).select(tab),
                    child: AnimatedContainer(
                      duration: AppMotion.of(context, AppMotion.quick),
                      curve: AppMotion.std,
                      height: 48,
                      decoration: BoxDecoration(
                        color: tab == current
                            ? theme.colorScheme.primary.withValues(alpha: 0.13)
                            : null,
                        borderRadius: BorderRadius.circular(AppShape.md),
                      ),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(
                            HomeTabsRow.iconOf(tab),
                            size: 21,
                            color: tab == current
                                ? theme.colorScheme.primary
                                : colors.textTertiary,
                          ),
                          const SizedBox(height: 2),
                          Text(
                            HomeTabsRow.labelOf(l10n, tab),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.labelSmall?.copyWith(
                              fontSize: 11,
                              color: tab == current
                                  ? theme.colorScheme.primary
                                  : colors.textTertiary,
                              fontWeight: tab == current
                                  ? FontWeight.w600
                                  : FontWeight.w500,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
        ),
      ),
    );
  }
}
