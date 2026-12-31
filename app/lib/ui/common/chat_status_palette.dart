import 'package:flutter/material.dart';

import '../theme/semantic_colors.dart';

/// One semantic color language for composer, message receipts and history
/// search. Labels/indicators still communicate every state without color.
enum ChatStatusTone { reply, info, compression, warning, failure, success, neutral }

class ChatStatusPalette {
  const ChatStatusPalette(this.background, this.foreground, this.accent);
  final Color background, foreground, accent;
}

DshColors chatSemanticColors(BuildContext context) {
  final theme = Theme.of(context);
  return theme.extension<DshColors>() ?? (theme.brightness == Brightness.dark ? DshColors.dark : DshColors.light);
}

/// Preserve the supplied hue whenever readable; a theme pack or animated
/// theme transition can change the actual pair. Darken/lighten only as far as
/// necessary to keep the small status text at WCAG AA contrast.
Color chatContrastColor(Color foreground, Color background) {
  double contrast(Color a, Color b) {
    final x = Color.alphaBlend(a, b).computeLuminance(), y = b.computeLuminance();
    return (x > y ? x + 0.05 : y + 0.05) / (x > y ? y + 0.05 : x + 0.05);
  }

  if (contrast(foreground, background) >= 4.5) return foreground;
  final end = contrast(Colors.black, background) >= contrast(Colors.white, background) ? Colors.black : Colors.white;
  var low = 0.0, high = 1.0;
  for (var i = 0; i < 12; i++) {
    final mid = (low + high) / 2;
    final mixed = Color.lerp(foreground, end, mid)!;
    if (contrast(mixed, background) >= 4.5) {
      high = mid;
    } else {
      low = mid;
    }
  }
  final candidate = Color.lerp(foreground, end, high)!;
  return contrast(candidate, background) >= 4.5 ? candidate : end;
}

ChatStatusPalette chatStatusPalette(BuildContext context, ChatStatusTone tone) {
  final theme = Theme.of(context);
  final colors = theme.colorScheme;
  final semantic = chatSemanticColors(context);
  final purple = semantic.tool(ToolTone.search);
  // Use each theme's tested foreground/container pair, not arbitrary alpha
  // text or color-only warning. These containers keep text readable even over
  // a wallpaper or a custom accent theme.
  final raw = switch (tone) {
    ChatStatusTone.reply => ChatStatusPalette(colors.primaryContainer, colors.onPrimaryContainer, colors.primary),
    ChatStatusTone.info => ChatStatusPalette(semantic.infoContainer, semantic.onInfoContainer, semantic.info),
    ChatStatusTone.compression => ChatStatusPalette(purple.$1, purple.$2, purple.$2),
    ChatStatusTone.warning => ChatStatusPalette(
      semantic.warningContainer,
      semantic.onWarningContainer,
      semantic.warning,
    ),
    ChatStatusTone.failure => ChatStatusPalette(semantic.dangerContainer, semantic.onDangerContainer, semantic.danger),
    ChatStatusTone.success => ChatStatusPalette(
      semantic.successContainer,
      semantic.onSuccessContainer,
      semantic.success,
    ),
    ChatStatusTone.neutral => ChatStatusPalette(
      colors.surfaceContainerHigh,
      colors.onSurfaceVariant,
      semantic.textTertiary,
    ),
  };
  final bg = Color.alphaBlend(raw.background, colors.surface);
  return ChatStatusPalette(bg, chatContrastColor(raw.foreground, bg), chatContrastColor(raw.accent, colors.surface));
}
