// The quiet filter capsule used where a filter has too
// many options for a SegmentedPill (plugin categories, phone brands).

import 'package:flutter/material.dart';

import '../../feel/feel.dart';
import 'pressable.dart';

enum DrawerSegment { status, source }

/// 筛选胶囊:未选是很淡的底,选中是墨色实心(筛选不是主操作,不用品牌色)。
/// 放在横向滚动的一行里,彼此间距 8。
class CapsuleChoiceChip extends StatelessWidget {
  const CapsuleChoiceChip({
    super.key,
    required this.label,
    required this.selected,
    required this.onSelected,
    this.icon,
    this.labelPadding,
    this.segment,
    this.indicator,
  });

  final DrawerSegment? segment;
  final Widget? indicator;
  final EdgeInsets? labelPadding;
  final String label;
  final bool selected;
  final VoidCallback onSelected;

  /// A small mark before the label, for a capsule of another kind in the row.
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    if (segment != null) {
      final source = segment == DrawerSegment.source;
      return Semantics(
        selected: selected,
        button: true,
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => Feel.unlessFelt(onSelected, Haptic.tick),
          child: AnimatedContainer(
            duration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 160),
            constraints: const BoxConstraints(minHeight: 36),
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
            decoration: BoxDecoration(
              color: !source && selected ? scheme.primary.withValues(alpha: 0.16) : Colors.transparent,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Stack(
              clipBehavior: Clip.none,
              alignment: Alignment.center,
              children: [
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(
                        label,
                        textAlign: TextAlign.center,
                        style: theme.textTheme.labelMedium?.copyWith(
                          fontSize: source ? 12 : 13,
                          fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                          color: selected ? scheme.primary : scheme.onSurfaceVariant,
                        ),
                      ),
                    ),
                    if (indicator != null) ...[const SizedBox(width: 4), indicator!],
                  ],
                ),
                if (source && selected)
                  Positioned(
                    bottom: -5,
                    child: Container(
                      width: 18,
                      height: 2,
                      decoration: BoxDecoration(color: scheme.primary, borderRadius: BorderRadius.circular(1)),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
    }
    final dark = theme.brightness == Brightness.dark;
    return Pressable(
      behavior: HitTestBehavior.translucent,
      child: Theme(
        // The chip's Material paints canvasColor under the fill; in dark mode
        // that opaque canvas hides the card the 7% white should sit on.
        data: dark ? theme.copyWith(canvasColor: Colors.transparent) : theme,
        child: ChoiceChip(
          label: Text(label),
          labelPadding: labelPadding,
          avatar: icon == null ? null : Icon(icon, size: 14, color: selected ? scheme.surface : scheme.primary),
          selected: selected,
          showCheckmark: false,
          onSelected: (_) => Feel.unlessFelt(onSelected, Haptic.tick),
          shape: const StadiumBorder(),
          side: BorderSide.none,
          visualDensity: VisualDensity.compact,
          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
          padding: const EdgeInsets.symmetric(horizontal: 6),
          backgroundColor: dark ? Colors.white.withValues(alpha: 0.07) : scheme.onSurface.withValues(alpha: 0.05),
          selectedColor: scheme.onSurface,
          labelStyle: theme.textTheme.labelLarge?.copyWith(
            fontSize: 13,
            color: selected ? scheme.surface : scheme.onSurfaceVariant,
          ),
        ),
      ),
    );
  }
}
