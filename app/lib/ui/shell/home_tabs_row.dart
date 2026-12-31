// 抽屉里的五页入口，顺序与底部导航一致。
//
// 手势能翻页，但入口必须在抽屉里点得到 —— 不靠手势是唯一的路。点一页就切过去
// 并收起抽屉；已经在那一页时只收抽屉，不重开页面。

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../../state/shell_skin_state.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

class HomeTabsRow extends ConsumerWidget {
  const HomeTabsRow({super.key, required this.onClose});

  /// Closes the drawer once a page is chosen.
  final VoidCallback onClose;

  static IconData iconOf(HomeTab tab) => switch (tab) {
    HomeTab.companion => AppIcons.account,
    HomeTab.chat => AppIcons.newChat,
    HomeTab.feed => AppIcons.announcement,
    HomeTab.ideas => AppIcons.tip,
    HomeTab.goals => AppIcons.goal,
  };

  static String labelOf(L10n l10n, HomeTab tab) => switch (tab) {
    HomeTab.companion => l10n.navCompanion,
    HomeTab.chat => l10n.navChat,
    HomeTab.feed => l10n.navFeed,
    HomeTab.ideas => l10n.navIdeas,
    HomeTab.goals => l10n.navGoals,
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final current = ref.watch(homeTabProvider);
    final glass = ref.watch(glassSkinProvider);
    final tabs = Row(
      children: [
        for (final tab in HomeTab.values)
          Expanded(
            child: Semantics(
              button: true,
              selected: tab == current,
              child: InkWell(
                key: ValueKey('home-tab-${tab.id}'),
                borderRadius: BorderRadius.circular(AppShape.md),
                onTap: () {
                  ref.read(homeTabProvider.notifier).select(tab);
                  onClose();
                },
                child: Container(
                  height: 36,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: tab == current ? theme.colorScheme.primary.withValues(alpha: glass ? 0.20 : 0.12) : null,
                    borderRadius: BorderRadius.circular(glass ? 18 : AppShape.md),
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
    );
    if (!glass) {
      return Padding(padding: const EdgeInsets.fromLTRB(10, 0, 10, 6), child: tabs);
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
      child: GlassSurface(
        tier: GlassTier.chrome,
        stadium: true,
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
        child: tabs,
      ),
    );
  }
}
