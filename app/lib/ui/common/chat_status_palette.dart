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

ChatStatusPalette chatStatusPalette(BuildContext context, ChatStatusTone tone) {
  final theme = Theme.of(context);
  final colors = theme.colorScheme;
  final semantic = chatSemanticColors(context);
  final purple = semantic.tool(ToolTone.search);
  // Use each theme's tested foreground/container pair, not arbitrary alpha
  // text or color-only warning. These containers keep text readable even over
  // a wallpaper or a custom accent theme.
  return switch (tone) {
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
}
