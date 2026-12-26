import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';

import '../../desktop/platform.dart';
import '../../l10n/l10n.dart';
import '../chat/widgets/message_actions.dart' show copyMessage;
import '../chat/widgets/message_menu.dart' show showSelectTextSheet;
import '../common/guarded_selectable_text.dart';
import '../theme/theme.dart';

enum _Action { reply, copy, select, share, more }

const _emojiFonts = ['Apple Color Emoji', 'Noto Color Emoji', 'Segoe UI Emoji'];
const _quick = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '🎉'];
const _extra = [
  '👏',
  '😍',
  '🤔',
  '😊',
  '🥹',
  '🤣',
  '👌',
  '💯',
  '👀',
  '🤝',
  '💪',
  '🫶',
  '🌹',
  '✨',
  '🤗',
  '😅',
  '😎',
  '😡',
  '😭',
  '😴',
  '👎',
  '✅',
  '💡',
  '🚀',
];

class MuseMessage extends StatelessWidget {
  const MuseMessage({
    super.key,
    required this.text,
    required this.mine,
    required this.reaction,
    required this.onReact,
    required this.onReply,
  });
  final String text;
  final bool mine;
  final String? reaction;
  final ValueChanged<String?> onReact;
  final ValueChanged<String> onReply;

  Widget _bubble(BuildContext context, {bool preview = false}) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(18),
        color: mine ? colors.primaryContainer : colors.surfaceContainerHigh,
      ),
      child: isDesktop && !preview ? GuardedSelectableText(text) : Text(text),
    );
  }

  Future<void> _open(BuildContext context) async {
    final box = context.findRenderObject()! as RenderBox;
    final anchor = box.localToGlobal(Offset.zero) & box.size;
    final l = context.l10n;
    HapticFeedback.selectionClick();
    FocusScope.of(context).unfocus();
    final result = await showGeneralDialog<Object>(
      context: context,
      barrierDismissible: true,
      barrierLabel: MaterialLocalizations.of(context).modalBarrierDismissLabel,
      barrierColor: Colors.black54,
      transitionDuration: AppMotion.of(context, const Duration(milliseconds: 160)),
      pageBuilder: (ctx, _, _) => SafeArea(
        child: Material(
          type: MaterialType.transparency,
          child: CustomSingleChildLayout(
            delegate: _MenuPosition(anchor.top - MediaQuery.paddingOf(ctx).top, mine),
            child: LayoutBuilder(
              builder: (context, limits) {
                final narrow = limits.maxHeight < 340;
                final edge = mine ? CrossAxisAlignment.end : CrossAxisAlignment.start;
                void pick(Object value) => Navigator.pop(ctx, value);
                return Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: edge,
                  children: [
                    GlassSurface(
                      tier: GlassTier.chrome,
                      stadium: true,
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      child: Row(
                        children: [
                          for (final emoji in _quick)
                            Expanded(
                              child: InkWell(
                                onTap: () => pick(emoji),
                                child: Container(
                                  height: 50,
                                  alignment: Alignment.center,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: reaction == emoji ? Theme.of(ctx).colorScheme.primaryContainer : null,
                                  ),
                                  child: FittedBox(
                                    child: Text(
                                      emoji,
                                      style: const TextStyle(fontSize: 23, fontFamilyFallback: _emojiFonts),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          IconButton(
                            tooltip: l.commonMore,
                            icon: const Icon(Icons.add_circle_outline),
                            onPressed: () => pick(_Action.more),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                    if (!narrow) ...[
                      Flexible(child: SingleChildScrollView(child: _bubble(ctx, preview: true))),
                      const SizedBox(height: 8),
                    ],
                    ConstrainedBox(
                      constraints: BoxConstraints(
                        maxWidth: 250,
                        maxHeight: math.max(0, math.min(210, limits.maxHeight - (narrow ? 60 : 120))),
                      ),
                      child: GlassSurface(
                        tier: GlassTier.chrome,
                        borderRadius: BorderRadius.circular(24),
                        child: SingleChildScrollView(
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              for (final (action, icon, label) in [
                                (_Action.reply, Icons.reply_rounded, l.commonReply),
                                (_Action.copy, Icons.copy_rounded, l.commonCopy),
                                (_Action.select, Icons.select_all, l.chatSelectText),
                                (_Action.share, Icons.ios_share, l.commonShare),
                              ])
                                InkWell(
                                  onTap: () => pick(action),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                                    child: Row(
                                      children: [
                                        Icon(icon, size: 20),
                                        const SizedBox(width: 12),
                                        Expanded(child: Text(label)),
                                      ],
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
    if (!context.mounted) return;
    if (result is String) {
      onReact(result == reaction ? null : result);
      return;
    }
    switch (result) {
      case _Action.reply:
        onReply(text);
      case _Action.copy:
        await copyMessage(context, text);
      case _Action.select:
        await showSelectTextSheet(context, text, onQuote: onReply);
      case _Action.share:
        try {
          final screen = Offset.zero & MediaQuery.sizeOf(context);
          final rect = anchor.intersect(screen);
          await SharePlus.instance.share(ShareParams(text: text, sharePositionOrigin: rect.isEmpty ? screen : rect));
        } catch (_) {
          if (context.mounted) {
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.commonFailedTryAgain)));
          }
        }
      case _Action.more:
        final selected = await showModalBottomSheet<String>(
          context: context,
          useSafeArea: true,
          builder: (ctx) => SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Wrap(
                alignment: WrapAlignment.center,
                children: [
                  for (final emoji in [..._quick, ..._extra])
                    InkWell(
                      onTap: () => Navigator.pop(ctx, emoji),
                      child: SizedBox.square(
                        dimension: 48,
                        child: Center(
                          child: Text(emoji, style: const TextStyle(fontSize: 25, fontFamilyFallback: _emojiFonts)),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
        if (context.mounted && selected != null) onReact(selected == reaction ? null : selected);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
      children: [
        GestureDetector(
          onLongPress: () => _open(context),
          onSecondaryTap: () => _open(context),
          child: _bubble(context),
        ),
        if (reaction != null)
          ActionChip(
            label: Text(reaction!, style: const TextStyle(fontFamilyFallback: _emojiFonts)),
            onPressed: () => onReact(null),
            visualDensity: VisualDensity.compact,
          ),
      ],
    ),
  );
}

class _MenuPosition extends SingleChildLayoutDelegate {
  const _MenuPosition(this.y, this.mine);
  final double y;
  final bool mine;
  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) =>
      BoxConstraints(maxWidth: math.min(480, constraints.maxWidth - 24), maxHeight: constraints.maxHeight - 16);
  @override
  Offset getPositionForChild(Size size, Size childSize) => Offset(
    mine ? size.width - childSize.width - 12 : 12,
    (y - 53).clamp(8.0, math.max(8.0, size.height - childSize.height - 8)),
  );
  @override
  bool shouldRelayout(_MenuPosition old) => old.y != y || old.mine != mine;
}
