import 'package:flutter/widgets.dart';

/// Shared alpha ramp. Chat tints the surface, Work masks its wallpaper.
LinearGradient conversationGradient(
  Color color, {
  required bool top,
  required double height,
  bool protectText = false,
}) => LinearGradient(
  begin: top ? Alignment.topCenter : Alignment.bottomCenter,
  end: top ? Alignment.bottomCenter : Alignment.topCenter,
  colors: [
    color.withValues(alpha: .78),
    color.withValues(alpha: protectText ? .96 : .48),
    color.withValues(alpha: 0),
  ],
  stops: [0, protectText && height > 20 ? 1 - 20 / height : .6, 1],
);
