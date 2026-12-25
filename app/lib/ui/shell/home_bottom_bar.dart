import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../../state/shell_skin_state.dart';
import '../theme/theme.dart';
import 'home_tabs_row.dart';

/// 手机主导航：聊天、工作、动态、点子、目标。
///
/// 五页都留在树上，切页只换可见页，草稿、滚动与运行中的回复不重建。
/// 两套视觉由 [shellSkinProvider] 即时切换：
/// * 经典主题：开放式五图标，无外胶囊，选中项圆润高亮；
/// * 玻璃主题：悬浮半透明磨砂胶囊 + 细高光边缘，内部独立选中胶囊。
class HomeBottomBar extends ConsumerWidget {
  const HomeBottomBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final glass = ref.watch(glassSkinProvider);
    return glass ? const _GlassBottomBar() : const _ClassicBottomBar();
  }
}

class _TabsRow extends ConsumerWidget {
  const _TabsRow({required this.style});

  final _TabStyle style;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final current = ref.watch(homeTabProvider);
    return Row(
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
                borderRadius: BorderRadius.circular(style.radius),
                onTap: () => ref.read(homeTabProvider.notifier).select(tab),
                child: SizedBox(
                  height: style.height,
                  child: Center(
                    child: AnimatedContainer(
                      duration: AppMotion.of(context, AppMotion.quick),
                      curve: AppMotion.std,
                      height: style.pillHeight,
                      width: style.pillWidth,
                      decoration: BoxDecoration(
                        color: tab == current
                            ? theme.colorScheme.primary.withValues(alpha: style.selectedAlpha)
                            : null,
                        borderRadius: BorderRadius.circular(style.pillHeight / 2),
                        border: style.selectedHairline && tab == current
                            ? Border.all(color: theme.colorScheme.primary.withValues(alpha: 0.22), width: 0.6)
                            : null,
                      ),
                      child: Icon(
                        HomeTabsRow.iconOf(tab),
                        size: 22,
                        color: tab == current ? theme.colorScheme.primary : colors.textTertiary,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _TabStyle {
  const _TabStyle({
    required this.height,
    required this.pillHeight,
    required this.pillWidth,
    required this.radius,
    required this.selectedAlpha,
    this.selectedHairline = false,
  });

  final double height;
  final double pillHeight;
  final double pillWidth;
  final double radius;
  final double selectedAlpha;
  final bool selectedHairline;
}

/// 经典开放式底栏：通栏贴底、顶部细分割线，无统一外胶囊。
class _ClassicBottomBar extends ConsumerWidget {
  const _ClassicBottomBar();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    return ColoredBox(
      color: theme.colorScheme.surface,
      child: SafeArea(
        top: false,
        child: DecoratedBox(
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: theme.dividerColor.withValues(alpha: 0.55), width: 0.5)),
          ),
          child: Padding(
            key: const ValueKey('home-bottom-bar'),
            padding: const EdgeInsets.fromLTRB(6, 3, 6, 3),
            child: const _TabsRow(
              style: _TabStyle(
                height: 50,
                pillHeight: 34,
                pillWidth: 56,
                radius: 20,
                selectedAlpha: 0.12,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 玻璃主题悬浮胶囊底栏：整体悬浮、真实背景模糊、细高光边缘，内部独立选中胶囊。
class _GlassBottomBar extends ConsumerWidget {
  const _GlassBottomBar();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SafeArea(
      top: false,
      child: Padding(
        key: const ValueKey('home-bottom-bar'),
        padding: const EdgeInsets.fromLTRB(14, 6, 14, 8),
        child: GlassSurface(
          tier: GlassTier.chrome,
          stadium: true,
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 5),
          child: const _TabsRow(
            style: _TabStyle(
              height: 44,
              pillHeight: 36,
              pillWidth: 58,
              radius: 22,
              selectedAlpha: 0.20,
              selectedHairline: true,
            ),
          ),
        ),
      ),
    );
  }
}
