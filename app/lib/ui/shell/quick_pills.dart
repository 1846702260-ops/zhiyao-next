// 输入框上沿的轻量快捷胶囊：抽屉里那些入口的常用几项，点一下就走。
//
// 空态只有一颗「＋ 添加入口」，点了打开 设置 › 界面 › 快捷入口 的同一张面板；
// 增减与排序都在那里，存在本地。它不是三页导航 —— 三页在抽屉里，这一排只放
// 功能入口，且没有入口时不占位。

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/quick_panel_state.dart';
import '../settings/quick_panel_items_sheet.dart';
import '../shell/drawer/drawer_destination.dart';
import '../shell/quick_panel.dart' show DrawerDestinationLook;
import '../theme/app_icons.dart';
import '../theme/theme.dart';

class QuickPillsBar extends ConsumerWidget {
  const QuickPillsBar({super.key, required this.onOpen});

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
        onTap: () => showQuickPanelItems(context),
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
            if (items.isNotEmpty) const SizedBox(width: 8),
            add,
            const SizedBox(width: 2),
          ],
        ),
      ),
    );
  }
}
