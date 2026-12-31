import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../../state/work_session_source_state.dart';
import '../theme/app_icons.dart';

/// Quiet source marker for Work conversations: a small icon and low-contrast
/// text. A 知遥交办 marker can optionally open the original Chat session.
class WorkSourceBadge extends StatelessWidget {
  const WorkSourceBadge({super.key, required this.source, this.onReturn});

  final WorkSessionSource source;
  final VoidCallback? onReturn;

  @override
  Widget build(BuildContext context) {
    if (source == WorkSessionSource.autonomous) return const SizedBox.shrink();
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final (icon, label) = switch (source) {
      WorkSessionSource.owner => (AppIcons.profile, l.workSourceOwner),
      WorkSessionSource.zhiyao => (AppIcons.bot, l.workSourceZhiyao),
      WorkSessionSource.unknown => (AppIcons.question, l.workSourceUnknown),
      WorkSessionSource.autonomous => (AppIcons.bot, l.workSourceUnknown),
    };
    final color = colors.onSurfaceVariant.withValues(alpha: 0.72);
    final content = Padding(
      padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 2),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: color),
          const SizedBox(width: 3),
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
              fontSize: 10.5,
              height: 1.1,
              color: color,
            ),
          ),
        ],
      ),
    );
    // Return-to-Chat belongs to the task association, not to the creation
    // source: an owner-created Work session can later receive a Chat handoff.
    final canReturn = onReturn != null;
    return Semantics(
      label: canReturn ? '$label · ${l.workSourceReturnHint}' : label,
      button: canReturn,
      excludeSemantics: true,
      child: Tooltip(
        message: canReturn ? l.workSourceReturnChat : label,
        child: canReturn
            ? InkWell(
                onTap: onReturn,
                borderRadius: BorderRadius.circular(8),
                child: content,
              )
            : content,
      ),
    );
  }
}
