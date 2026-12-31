import 'package:flutter/material.dart';

import '../theme/theme.dart';

/// Shared circular actions at the edges of the Chat and Work bars.
class HeaderAction extends StatelessWidget {
  const HeaderAction({super.key, required this.icon, required this.tooltip, required this.onTap});

  final IconData icon;
  final String tooltip;
  final VoidCallback? onTap;

  static double inset(double width, bool desktop) => desktop && width.isFinite
      ? ((width - AppSpace.readingWidth - 240) / 2).floorToDouble().clamp(12.0, double.infinity)
      : 12.0;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return SizedBox.square(
      dimension: 44,
      child: GlassSurface(
        tier: GlassTier.chrome,
        style: DshThemeStyle.of(context).headerGlass(colors),
        circle: true,
        grouped: true,
        onTap: onTap,
        child: Tooltip(
          message: tooltip,
          child: Center(child: Icon(icon, size: 22, color: colors.onSurface)),
        ),
      ),
    );
  }
}
