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
/// * 经典主题：紧凑玻璃底栏，选中项圆润高亮；
/// * 玻璃主题：悬浮半透明磨砂胶囊 + 细高光边缘，内部独立选中胶囊。
class HomeBottomBar extends ConsumerWidget {
  const HomeBottomBar({super.key});

  /// 不含系统底部的自身高度：底栏槽位按它固定占位，键盘内边距再扣除它。
  static const classicHeight = 52.0;
  static const glassHeight = 60.0;

  // 竖屏手机借用底部留白的 12dp，至少保留 20dp 给手势条。
  // 小安全区、横屏和平板维持原位。
  static double _bottomGap(BuildContext context) {
    final inset = MediaQuery.viewPaddingOf(context).bottom;
    final size = MediaQuery.sizeOf(context);
    if (size.width >= 600 || size.width >= size.height || inset <= 20 || inset > 34) return inset;
    return (inset - 12).clamp(20.0, inset);
  }

  /// 底栏在当前屏上的完整高度（含底部留白）。`viewPadding` 不受键盘影响，
  /// 所以键盘开合时这个值保持稳定，槽位不会忽大忽小导致输入框回弹。
  static double heightOf(BuildContext context, {required bool glass}) =>
      _bottomGap(context) + (glass ? glassHeight : classicHeight);

  /// Screen-bottom distance to the five navigation icons' centre. The upper
  /// outer padding is 2dp greater than the lower in both skins.
  /// This is the same anchor used by the compact drawer action row.
  static double iconCenterFromBottomOf(BuildContext context, {required bool glass}) =>
      _bottomGap(context) + (glass ? glassHeight : classicHeight) / 2 - 1;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final glass = ref.watch(glassSkinProvider);
    return _GlassBottomBar(glass: glass);
  }
}

class _TabsRow extends ConsumerStatefulWidget {
  const _TabsRow({required this.style});
  final _TabStyle style;
  @override
  ConsumerState<_TabsRow> createState() => _TabsRowState();
}

class _TabsRowState extends ConsumerState<_TabsRow> {
  double? _dragX;

  @override
  Widget build(BuildContext context) {
    final style = widget.style;
    final l10n = context.l10n;
    final primary = Theme.of(context).colorScheme.primary;
    final colors = DshColors.of(context);
    final current = ref.watch(homeTabProvider);
    final rtl = Directionality.of(context) == TextDirection.rtl;
    const tabs = HomeTab.values;
    return LayoutBuilder(
      builder: (context, bounds) {
        final step = bounds.maxWidth / tabs.length;
        double center(HomeTab tab) => ((rtl ? tabs.length - 1 - tab.index : tab.index) + .5) * step;
        HomeTab target(double x) {
          final index = (x / step).floor().clamp(0, tabs.length - 1);
          return tabs[rtl ? tabs.length - 1 - index : index];
        }

        void preview(Offset local) => setState(() => _dragX = local.dx);
        void reset() => setState(() => _dragX = null);
        final highlighted = _dragX == null ? current : target(_dragX!);
        final width = style.pillWidth.clamp(0.0, step);
        final x = (_dragX ?? center(current)).clamp(step / 2, bounds.maxWidth - step / 2);
        // An accepted drag can end on a system cancellation. Only a real
        // pointer-up may commit the preview.
        return Listener(
          onPointerCancel: (_) => reset(),
          onPointerUp: (event) {
            if (_dragX == null) return;
            reset();
            ref.read(homeTabProvider.notifier).select(target(event.localPosition.dx));
          },
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            excludeFromSemantics: true,
            onHorizontalDragStart: (d) => preview(d.localPosition),
            onHorizontalDragUpdate: (d) => preview(d.localPosition),
            onHorizontalDragCancel: reset,
            child: Stack(
              children: [
                AnimatedPositioned(
                  duration: _dragX == null ? AppMotion.of(context, AppMotion.quick) : Duration.zero,
                  curve: AppMotion.std,
                  left: x - width / 2,
                  top: (style.height - style.pillHeight) / 2,
                  width: width,
                  height: style.pillHeight,
                  child: DecoratedBox(
                    key: const ValueKey('home-tab-indicator'),
                    decoration: BoxDecoration(
                      color: primary.withValues(alpha: style.selectedAlpha),
                      borderRadius: BorderRadius.circular(style.pillHeight / 2),
                      border: style.selectedHairline
                          ? Border.all(color: primary.withValues(alpha: .22), width: .6)
                          : null,
                    ),
                  ),
                ),
                Row(
                  children: [
                    for (final tab in tabs)
                      Expanded(
                        child: Semantics(
                          button: true,
                          selected: tab == current,
                          label: HomeTabsRow.labelOf(l10n, tab),
                          excludeSemantics: true,
                          onTap: () => ref.read(homeTabProvider.notifier).select(tab),
                          child: InkWell(
                            key: ValueKey('home-bottom-${tab.id}'),
                            borderRadius: BorderRadius.circular(style.radius),
                            onTap: () => ref.read(homeTabProvider.notifier).select(tab),
                            child: SizedBox(
                              height: style.height,
                              child: Center(
                                child: Icon(
                                  HomeTabsRow.iconOf(tab),
                                  size: 22,
                                  color: tab == highlighted ? primary : colors.textTertiary,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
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

/// 玻璃主题悬浮胶囊底栏：整体悬浮、真实背景模糊、细高光边缘，内部独立选中胶囊。
class _GlassBottomBar extends ConsumerWidget {
  const _GlassBottomBar({required this.glass});
  final bool glass;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SafeArea(
      top: false,
      bottom: false,
      minimum: EdgeInsets.only(bottom: HomeBottomBar._bottomGap(context)),
      child: Padding(
        key: const ValueKey('home-bottom-bar'),
        // 继续下移贴近屏幕底部，给输入框留下贴紧的细间距。
        padding: glass ? const EdgeInsets.fromLTRB(14, 4, 14, 2) : const EdgeInsets.fromLTRB(14, 2, 14, 0),
        child: GlassSurface(
          tier: GlassTier.chrome,
          stadium: true,
          padding: EdgeInsets.symmetric(horizontal: 4, vertical: glass ? 5 : 0),
          child: _TabsRow(
            style: !glass
                ? const _TabStyle(height: 50, pillHeight: 34, pillWidth: 56, radius: 20, selectedAlpha: 0.12)
                : const _TabStyle(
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
