import 'package:flutter/material.dart';

import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// Chat is reversed. Work measures from the start of its history.
Future<void> returnToLatest(BuildContext context, ScrollPosition position, {required bool reversed}) async {
  final target = reversed ? position.minScrollExtent : position.maxScrollExtent;
  final duration = AppMotion.of(context, const Duration(milliseconds: 300));
  if (duration == Duration.zero) {
    position.jumpTo(target);
  } else {
    await position.animateTo(target, duration: duration, curve: Curves.easeOutCubic);
  }
}

class ConversationBottomButton extends StatelessWidget {
  const ConversationBottomButton({super.key, required this.onTap});

  final VoidCallback onTap;
  static const size = 44.0;
  static const gap = 24.0;

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: size,
    child: GlassSurface(
      tier: GlassTier.chrome,
      blur: false,
      circle: true,
      onTap: onTap,
      child: Center(child: Icon(AppIcons.scrollToBottom, size: 22, color: Theme.of(context).colorScheme.onSurface)),
    ),
  );
}
