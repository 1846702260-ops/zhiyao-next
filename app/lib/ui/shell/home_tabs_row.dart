// 抽屉里的三页入口：总览 / 聊天 / 工作。
//
// 手势能翻页，但入口必须在抽屉里点得到 —— 不靠手势是唯一的路。点一页就切过去
// 并收起抽屉；已经在那一页时只收抽屉，不重开页面。

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

class HomeTabsRow extends ConsumerWidget {
  const HomeTabsRow({super.key, required this.onClose, this.bottom = false});

  final bool bottom;

  /// Closes the drawer once a page is chosen.
  final VoidCallback onClose;

  static IconData iconOf(HomeTab tab) => switch (tab) {
    HomeTab.overview => AppIcons.allFeatures,
    HomeTab.chat => AppIcons.newChat,
    HomeTab.companion => AppIcons.account,
  };

  static String labelOf(L10n l10n, HomeTab tab) => switch (tab) {
    HomeTab.overview => l10n.navOverview,
    HomeTab.chat => l10n.navChat,
    HomeTab.companion => l10n.navCompanion,
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final current = ref.watch(homeTabProvider);
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
      child: GlassSurface(
        tier: GlassTier.card,
        borderRadius: AppShape.radiusLg,
        padding: const EdgeInsets.all(4),
        child: Row(
          children: [
            for (final tab in HomeTab.values)
              Expanded(
                child: Semantics(
                  button: true,
                  selected: tab == current,
                  child: InkWell(
                    key: ValueKey('${bottom ? 'bottom' : 'home'}-tab-${tab.id}'),
                    borderRadius: BorderRadius.circular(AppShape.md),
                    onTap: () {
                      ref.read(homeTabProvider.notifier).select(tab);
                      onClose();
                    },
                    child: Container(
                      height: 36,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: tab == current ? theme.colorScheme.primary.withValues(alpha: 0.14) : null,
                        borderRadius: BorderRadius.circular(AppShape.md),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            iconOf(tab),
                            size: 17,
                            color: tab == current ? theme.colorScheme.primary : colors.textTertiary,
                          ),
                          const SizedBox(width: 6),
                          Flexible(
                            child: Text(
                              labelOf(l10n, tab),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.labelLarge?.copyWith(
                                fontSize: 13.5,
                                color: tab == current ? theme.colorScheme.primary : colors.textTertiary,
                                fontWeight: tab == current ? FontWeight.w600 : FontWeight.w500,
                              ),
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
    );
  }
}
