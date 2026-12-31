import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';

import '../../desktop/platform.dart';
import '../../l10n/l10n.dart';
import '../chat/render/markdown_body.dart';
import '../chat/widgets/message_actions.dart' show copyMessage;
import '../chat/widgets/theme_message_style.dart';
import '../chat/widgets/theme_role_tag.dart';
import '../../state/shell_skin_state.dart' show ShellSkinScope;
import '../common/guarded_selectable_text.dart';
import '../common/smooth_size.dart';
import '../theme/theme.dart';
import '../theme/app_icons.dart';
import 'muse_stream_text.dart';
import 'muse_message_presentation.dart';
import '../spaces/space_chat_reference.dart';

enum _Action { reply, copy, select, share, more }

class _PartialAction {
  const _PartialAction(this.text, {required this.quote});
  final String text;
  final bool quote;
}

final _richSyntax = RegExp(
  r'(^|\n)\s*(#{1,6} |[-*+] |\d+\. |>|\x60{3}|\|)|\*\*|__|\x60|\[[^\]]+\]\(|!\[|\*[^*\n]+\*|~~|<details>',
);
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
    this.time,
    this.streaming = false,
  });
  final String text;
  final bool mine;
  final bool streaming;
  final String? reaction;
  final ValueChanged<String?> onReact;
  final ValueChanged<String> onReply;
  final DateTime? time;

  Widget _bubble(
    BuildContext context, {
    bool preview = false,
    bool selecting = false,
    ValueChanged<TextSelection>? onSelectionChanged,
  }) {
    final colors = Theme.of(context).colorScheme;
    final theme = DshThemeStyle.of(context);
    final themed = theme.pack != null;
    final glass = ShellSkinScope.glassOf(context);
    final useNativeUser = mine && (themed || glass);
    final assistantColor = themed && !mine ? theme.onAssistantBubble ?? colors.onSurface : null;
    final baseText = themed || useNativeUser
        ? AppType.chatBody(context, color: useNativeUser ? themeUserBubbleTextColor(context) : assistantColor)
        : null;
    final style = baseText != null && !mine && theme.components.useReadingFontForReply
        ? theme.readingTextStyle(baseText)
        : baseText;
    final reference = !mine && !selecting && !preview
        ? SpaceChatReferences.parse(text)
        : SpaceChatReferences(text, const []);
    final shown = reference.text;
    final live = streaming && !mine && !preview && !selecting && !AppMotion.reduced(context);
    final body = !mine && !selecting && !preview && _richSyntax.hasMatch(shown)
        ? _MuseMarkdown(text: shown, live: live)
        : selecting || (isDesktop && !preview)
        ? GuardedSelectableText(
            shown,
            key: selecting ? const ValueKey('muse-preview-selectable') : null,
            style: style,
            onSelectionChanged: onSelectionChanged,
          )
        : !mine && !preview
        ? MuseStreamText(shown, style: style, streaming: live)
        : Text(shown, style: style);
    final content = reference.ids.isEmpty
        ? body
        : Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (shown.isNotEmpty) body,
              for (final id in reference.ids) SpaceChatCard(key: ValueKey(id), spaceId: id),
            ],
          );
    if (useNativeUser) {
      final decoration = themeUserBubbleDecoration(context);
      final bubble = Container(
        padding: themed
            ? EdgeInsets.symmetric(horizontal: theme.shapes.bubblePadH, vertical: theme.shapes.bubblePadV)
            : const EdgeInsets.all(14),
        decoration: decoration,
        child: content,
      );
      // The dialog is over a dimmed scene, so even minimal/transparent
      // themes need a legible copy/select preview.
      return preview ? ColoredBox(color: colors.surface, child: bubble) : bubble;
    }
    if (themed && !mine) {
      final body = themeAssistantBody(context, content, fullWidth: false);
      return preview ? Container(color: colors.surface, padding: const EdgeInsets.all(8), child: body) : body;
    }
    // Plain, non-pack Chat retains its compact conversation look.
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(18),
        color: mine ? colors.primaryContainer : colors.surfaceContainerHigh,
      ),
      child: content,
    );
  }

  Future<void> _open(BuildContext context) async {
    final box = context.findRenderObject()! as RenderBox;
    final anchor = box.localToGlobal(Offset.zero) & box.size;
    final l = context.l10n;
    HapticFeedback.selectionClick();
    FocusScope.of(context).unfocus();
    var selecting = false;
    var menuClosed = false;
    final selectedText = ValueNotifier('');
    Object? result;
    try {
      result = await showGeneralDialog<Object>(
        context: context,
        barrierDismissible: true,
        barrierLabel: MaterialLocalizations.of(context).modalBarrierDismissLabel,
        barrierColor: Colors.black54,
        transitionDuration: AppMotion.of(context, const Duration(milliseconds: 160)),
        pageBuilder: (ctx, _, _) => StatefulBuilder(
          builder: (ctx, setMenu) => SafeArea(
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
                        if (!selecting || !narrow)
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
                                  icon: const Icon(AppIcons.addEntry),
                                  onPressed: () => pick(_Action.more),
                                ),
                              ],
                            ),
                          ),
                        const SizedBox(height: 8),
                        if (time != null)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 4, horizontal: 8),
                            child: Text(
                              '${l.museMessageTime} · ${museTimeLabel(time!, now: DateTime.now(), full: true)}',
                              key: const ValueKey('muse-message-exact-time'),
                              style: Theme.of(ctx).textTheme.labelSmall
                                  ?.copyWith(color: Colors.white.withValues(alpha: .92)),
                            ),
                          ),
                        if (!narrow || selecting) ...[
                          Flexible(
                            child: SingleChildScrollView(
                              key: const ValueKey('muse-message-preview'),
                              child: _bubble(
                                ctx,
                                preview: true,
                                selecting: selecting,
                                onSelectionChanged: (range) {
                                  if (menuClosed) return;
                                  selectedText.value =
                                      range.isValid &&
                                          !range.isCollapsed &&
                                          range.start >= 0 &&
                                          range.end <= text.length
                                      ? range.textInside(text)
                                      : '';
                                },
                              ),
                            ),
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (selecting)
                          GlassSurface(
                            tier: GlassTier.chrome,
                            borderRadius: BorderRadius.circular(18),
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            child: ValueListenableBuilder<String>(
                              valueListenable: selectedText,
                              builder: (context, selection, _) => Wrap(
                                spacing: 4,
                                alignment: WrapAlignment.end,
                                children: [
                                  TextButton(
                                    key: const ValueKey('muse-selection-exit'),
                                    onPressed: () {
                                      selectedText.value = '';
                                      setMenu(() => selecting = false);
                                    },
                                    child: Text(l.museSelectionDone),
                                  ),
                                  TextButton(
                                    key: const ValueKey('muse-selection-reply'),
                                    onPressed: selection.isEmpty
                                        ? null
                                        : () => pick(_PartialAction(selection, quote: true)),
                                    child: Text(l.museReplySelected),
                                  ),
                                  TextButton(
                                    key: const ValueKey('muse-selection-copy'),
                                    onPressed: selection.isEmpty
                                        ? null
                                        : () => pick(_PartialAction(selection, quote: false)),
                                    child: Text(l.museCopySelected),
                                  ),
                                ],
                              ),
                            ),
                          )
                        else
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
                                      (_Action.reply, AppIcons.reply, l.commonReply),
                                      (_Action.copy, AppIcons.copy, l.commonCopy),
                                      (_Action.select, AppIcons.selectText, l.chatSelectText),
                                      (_Action.share, AppIcons.share, l.commonShare),
                                    ])
                                      InkWell(
                                        onTap: () {
                                          if (action == _Action.select) {
                                            selectedText.value = '';
                                            setMenu(() => selecting = true);
                                          } else {
                                            pick(action);
                                          }
                                        },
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
        ),
      );
    } finally {
      menuClosed = true;
      selectedText.dispose();
    }
    if (!context.mounted) return;
    if (result is _PartialAction) {
      if (result.quote) {
        onReply(result.text);
      } else {
        await copyMessage(context, result.text);
      }
      return;
    }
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
        // Selection is handled inside the original dialog, never a sheet.
        break;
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
  Widget build(BuildContext context) {
    final theme = DshThemeStyle.of(context);
    final roleTag = theme.pack == null ? null : themeRoleTag(context, theme, user: mine);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
        children: [
          ?roleTag,
          LayoutBuilder(
            builder: (context, limits) => ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: mine && theme.pack != null ? limits.maxWidth * theme.shapes.bubbleMaxWidth : limits.maxWidth,
              ),
              child: GestureDetector(
                onLongPress: () => _open(context),
                onSecondaryTap: () => _open(context),
                child: _bubble(context),
              ),
            ),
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
}

class _MuseMarkdown extends StatefulWidget {
  const _MuseMarkdown({required this.text, required this.live});
  final String text;
  final bool live;

  @override
  State<_MuseMarkdown> createState() => _MuseMarkdownState();
}

class _MuseMarkdownState extends State<_MuseMarkdown> {
  bool _reveal = false;

  @override
  Widget build(BuildContext context) {
    // Keep the rendered blocks mounted on the streaming-to-final handoff.
    _reveal = !AppMotion.reduced(context) && (_reveal || widget.live);
    final body = MarkdownBody(
      text: widget.text,
      streaming: widget.live,
      reveal: _reveal,
      passive: true,
      replyTypography: true,
      selectable: false,
    );
    if (!_reveal) return body;
    return SmoothSize(
      duration: AppMotion.replyLine,
      alignment: AlignmentDirectional.topStart,
      curve: Curves.easeOut,
      child: body,
    );
  }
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
