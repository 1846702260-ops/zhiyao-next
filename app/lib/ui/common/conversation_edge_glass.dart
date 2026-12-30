import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/settings_state.dart';
import '../theme/conversation_gradient.dart';
import 'progressive_blur.dart';

/// The same full-height glass over Chat and Work, including the safe area.
class ConversationEdgeGlass extends ConsumerWidget {
  const ConversationEdgeGlass({super.key, required this.top, required this.height, this.protectText = false});
  static const topFade = 22.0;
  static const bottomFade = 20.0;
  final bool top;
  final double height;
  final bool protectText;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final blur = ref.watch(settingsProvider.select((s) => s.headerBlur));
    final surface = Theme.of(context).colorScheme.surface;
    return IgnorePointer(
      child: ProgressiveBlur(
        direction: top ? AxisDirection.up : AxisDirection.down,
        height: height,
        enabled: blur,
        child: Container(
          height: height,
          decoration: BoxDecoration(
            gradient: conversationGradient(surface, top: top, height: height, protectText: protectText),
          ),
        ),
      ),
    );
  }
}
