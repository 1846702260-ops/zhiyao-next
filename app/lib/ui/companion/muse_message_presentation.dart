// Presentation only: the native Chat state and durable log remain authoritative.
import 'dart:math' as math;

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';

import '../../companion/companion_reply.dart';
import '../../state/chat_state.dart';
import '../../l10n/l10n.dart';
import '../common/text_shimmer.dart';
import '../common/chat_status_palette.dart';
import '../theme/motion.dart';

enum MuseReplyActivity { none, preparing, typing, processing, waitingOwner }

/// A pending local prompt may be shown immediately, but not a queued/failed
/// prompt, a synthetic message or unrelated background Work. A running turn
/// must contain a human prompt before it can claim to be replying.
MuseReplyActivity museReplyActivity(ChatState? chat, {bool stopped = false, bool connected = true}) {
  if (!connected ||
      stopped ||
      chat == null ||
      chat.connection != DshConnectionState.connected ||
      chat.loading ||
      chat.syncing ||
      chat.resyncing ||
      chat.streamLost ||
      chat.stopping ||
      chat.error != null) {
    return MuseReplyActivity.none;
  }
  final pending = chat.pending.any((p) => p.sourceKind == 'user' && !p.failed && !p.queued && p.mode == SendMode.now);
  if (!chat.running) return pending ? MuseReplyActivity.typing : MuseReplyActivity.none;
  final turn = chat.runningTurn;
  // The opening of older paged-out turns is not evidence of a human request.
  if (turn == null) return MuseReplyActivity.none;
  final spans = turn.spans;
  if (chat.approvals.isNotEmpty ||
      chat.questions.isNotEmpty ||
      spans.any((s) => s.open && (s.kind == TraceKind.approval || s.kind == TraceKind.question))) {
    return MuseReplyActivity.waitingOwner;
  }
  var human = false, replied = false, worked = false, toolActive = false, waitingOnTool = false;
  // Native rows preserve event order. Only inspect the current turn's tail,
  // not the full permanent-chat history on every streaming token.
  for (var i = chat.items.length - 1; i >= 0; i--) {
    final row = chat.items[i];
    final seq = switch (row) {
      UserChatItem() => row.seq,
      AssistantChatItem() => row.seq,
      ToolChatItem() => row.callSeq ?? row.seq,
      NoticeChatItem() => row.seq,
    };
    if (seq != null && seq < turn.startSeq) break;
    if (seq == null) {
      final origin = switch (row) {
        AssistantChatItem() => (row.draftTurn, row.draftStartedAfterSeq),
        ToolChatItem() => (row.draftTurn, row.draftStartedAfterSeq),
        _ => (null, null),
      };
      // A live frame has the actual turn/cursor of AssistantStreamStarted.
      // Old unscoped synthetic/historical rows cannot suppress typing or
      // invent a tool state for this turn.
      if (origin.$1 != turn.turn || origin.$2 == null || origin.$2! < turn.startSeq) continue;
    }
    switch (row) {
      case UserChatItem():
        human = human || row.sourceKind == 'user';
      case AssistantChatItem():
        replied = replied || companionWithoutMarks(row.text, streaming: row.streaming).trim().isNotEmpty;
      case ToolChatItem():
        worked = true;
        waitingOnTool = waitingOnTool || row.status == ToolStatus.awaitingApproval;
        toolActive = toolActive || row.status == ToolStatus.streaming || row.status == ToolStatus.running;
      case NoticeChatItem():
        break;
    }
  }
  if (waitingOnTool) return MuseReplyActivity.waitingOwner;
  if (toolActive || spans.any((s) => s.open && s.kind == TraceKind.tool)) {
    return MuseReplyActivity.processing;
  }
  // The first visible body fragment is the end of typing, even if another
  // model step follows in this same turn. A real tool can still show its own
  // processing status when it starts.
  if (replied) return MuseReplyActivity.none;
  if (human && (worked || spans.any((s) => s.kind == TraceKind.tool))) {
    return MuseReplyActivity.processing;
  }
  // turn/start can precede the human echo by seconds; a concrete nonqueued
  // human prompt already sent by this controller is sufficient provenance.
  // Steers and background Work prompts never impersonate a reply.
  return human || pending ? MuseReplyActivity.typing : MuseReplyActivity.none;
}

/// The one non-layout live hint above the Chat composer. Work already uses
/// RunPulse for actual compaction; the same session's pulse supplies this
/// boolean. A pending reply and a visible, native streaming reply are
/// different stages of one hint, never two indicators.
enum MuseLiveHint {
  compacting,
  sending,
  preparing,
  awaitingReply,
  streamingReply,
  preparingTool,
  memory,
  search,
  task,
  tool,
  afterTool,
  waitingOwner,
  waitingAnswer,
}

bool _liveChatReady(ChatState? chat) =>
    chat != null &&
    chat.connection == DshConnectionState.connected &&
    !chat.loading &&
    !chat.syncing &&
    !chat.resyncing &&
    !chat.streamLost;

// The tool class comes from the native current-turn call, never its arguments
// or model-supplied narration. Unknown tools get the honest generic wording.
MuseLiveHint _toolHint(String? name) => switch (name) {
  'memos_search' || 'history-search' || 'history_search' || 'memory_search' => MuseLiveHint.memory,
  'zy_search' || 'zy_web_read' || 'web_search' || 'web_fetch' => MuseLiveHint.search,
  'zy_dispatch' || 'zy_work' || 'subagent' || 'subagent_fork' => MuseLiveHint.task,
  _ => MuseLiveHint.tool,
};

MuseLiveHint? museLiveHint(
  ChatState? chat, {
  required bool compacting,
  required MuseReplyActivity activity,
  required bool connected,
  bool stopped = false,
}) {
  if (!connected) return null;
  // Compaction may also be manual, with no running conversation turn.
  // Only the authoritative current follow can advertise its live state.
  if (compacting && _liveChatReady(chat)) return MuseLiveHint.compacting;
  if (stopped) return null;
  if (activity == MuseReplyActivity.preparing) return MuseLiveHint.preparing;
  // Legacy Chat has no native ChatState but still uses the guarded
  // generation-based awaiting signal from MuseChat.
  if (activity == MuseReplyActivity.typing && chat == null) return MuseLiveHint.awaitingReply;
  if (!_liveChatReady(chat) || chat!.stopping || chat.error != null) return null;
  if (activity == MuseReplyActivity.waitingOwner) {
    return chat.questions.isNotEmpty ? MuseLiveHint.waitingAnswer : MuseLiveHint.waitingOwner;
  }
  if (activity == MuseReplyActivity.typing && !chat.running) return MuseLiveHint.sending;
  final turn = chat.runningTurn;
  if (turn == null) return null;
  if (activity == MuseReplyActivity.typing) return MuseLiveHint.awaitingReply;
  // A visible current-turn native draft is proof of streaming, not merely
  // 'running' (which may be an unrelated tool or approval). Inspect only
  // the live tail, never the permanent conversation's complete history.
  for (var i = chat.items.length - 1; i >= 0; i--) {
    final row = chat.items[i];
    final seq = switch (row) {
      UserChatItem() => row.seq,
      AssistantChatItem() => row.seq,
      ToolChatItem() => row.callSeq ?? row.seq,
      NoticeChatItem() => row.seq,
    };
    if (seq != null && seq < turn.startSeq) break;
    if (activity == MuseReplyActivity.processing && row is ToolChatItem) {
      if (seq == null && (row.draftTurn != turn.turn || (row.draftStartedAfterSeq ?? -1) < turn.startSeq)) {
        continue;
      }
      if (row.status == ToolStatus.streaming) return MuseLiveHint.preparingTool;
      if (row.status == ToolStatus.running) return _toolHint(row.name);
    }
    if (activity == MuseReplyActivity.none &&
        row is AssistantChatItem &&
        row.streaming &&
        row.seq == null &&
        row.draftTurn == turn.turn &&
        (row.draftStartedAfterSeq ?? -1) >= turn.startSeq &&
        companionWithoutMarks(row.text, streaming: true).trim().isNotEmpty) {
      return MuseLiveHint.streamingReply;
    }
  }
  if (activity == MuseReplyActivity.processing) {
    for (final span in turn.spans.reversed) {
      if (span.kind == TraceKind.tool && span.open) return _toolHint(span.toolName);
    }
    return MuseLiveHint.afterTool;
  }
  return null;
}

String museLiveHintLabel(L10n l, MuseLiveHint hint) => switch (hint) {
  MuseLiveHint.compacting => l.museStatusCompacting,
  MuseLiveHint.sending || MuseLiveHint.preparing => l.museStatusSending,
  MuseLiveHint.awaitingReply || MuseLiveHint.afterTool => l.museStatusWaitingModel,
  MuseLiveHint.streamingReply => l.chatReplying,
  MuseLiveHint.preparingTool => l.museStatusPreparingTool,
  MuseLiveHint.memory => l.museStatusMemory,
  MuseLiveHint.search => l.museStatusSearch,
  MuseLiveHint.task => l.museStatusTask,
  MuseLiveHint.tool => l.activityToolCall,
  MuseLiveHint.waitingOwner => l.activityWaitingApproval,
  MuseLiveHint.waitingAnswer => l.activityWaitingAnswer,
};

/// Theme-aware, accessible and non-interactive. TextShimmer already respects
/// the display's performance/reduced-motion policy and stops when disposed.
/// The animation is decorative only: it never decides the live state.
class MuseLiveHintPill extends StatelessWidget {
  const MuseLiveHintPill({super.key, required this.hint});
  final MuseLiveHint hint;

  @override
  Widget build(BuildContext context) {
    final label = museLiveHintLabel(context.l10n, hint);
    final value = switch (hint) {
      MuseLiveHint.compacting => 'muse-context-compacting',
      MuseLiveHint.sending || MuseLiveHint.awaitingReply => 'muse-reply-typing',
      MuseLiveHint.preparing => 'muse-reply-preparing',
      MuseLiveHint.streamingReply => 'muse-reply-streaming',
      MuseLiveHint.waitingOwner || MuseLiveHint.waitingAnswer => 'muse-reply-waitingOwner',
      _ => 'muse-reply-processing',
    };
    final theme = Theme.of(context);
    final palette = chatStatusPalette(context, switch (hint) {
      MuseLiveHint.compacting => ChatStatusTone.compression,
      MuseLiveHint.memory || MuseLiveHint.search => ChatStatusTone.info,
      MuseLiveHint.waitingOwner || MuseLiveHint.waitingAnswer => ChatStatusTone.warning,
      _ => ChatStatusTone.reply,
    });
    return IgnorePointer(
      child: Semantics(
        label: label,
        liveRegion: true,
        child: ExcludeSemantics(
          child: Container(
            key: ValueKey(value),
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 5),
            decoration: BoxDecoration(
              color: palette.background,
              border: Border.all(color: palette.accent.withValues(alpha: 0.32), width: 0.7),
              borderRadius: BorderRadius.circular(20),
            ),
            child: TweenAnimationBuilder<double>(
              key: ValueKey(hint),
              tween: Tween(begin: 0.72, end: 1.0),
              duration: AppMotion.of(context, AppMotion.quick),
              builder: (context, opacity, child) => Opacity(opacity: opacity, child: child),
              child: TextShimmer(
                label,
                active: TickerMode.valuesOf(context).enabled,
                exclusive: true,
                style: theme.textTheme.labelMedium?.copyWith(color: palette.foreground, letterSpacing: 0.35),
                baseColor: palette.foreground,
                highlightColor: chatContrastColor(
                  Color.lerp(palette.foreground, theme.colorScheme.onSurface, 0.55)!,
                  palette.background,
                ),
                lead: const Duration(milliseconds: 250),
                sweep: const Duration(milliseconds: 1300),
                period: const Duration(milliseconds: 2500),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The protocol's missing timestamp sentinel (epoch 0) is not a message time.
/// The device's receipt/reconnect time is never substituted.
DateTime? validMuseTime(DateTime? time) => time != null && time.millisecondsSinceEpoch > 0 ? time : null;

bool _sameDay(DateTime a, DateTime b) => a.year == b.year && a.month == b.month && a.day == b.day;

/// Times remain chronological in transcript order, not sorted by time. A
/// missing time cannot manufacture a group. A backwards clock/date change is
/// a visible boundary instead of silently moving a message.
bool museTimeStartsGroup(DateTime time, DateTime? prior, {Duration interval = const Duration(minutes: 5)}) {
  final at = time.toLocal(), previous = prior?.toLocal();
  if (previous == null || !_sameDay(at, previous)) return true;
  final gap = at.difference(previous);
  return gap.isNegative || gap >= interval;
}

Set<int> museTimeGroups(List<DateTime?> times, {Duration interval = const Duration(minutes: 5)}) {
  final groups = <int>{};
  DateTime? previous;
  for (var i = 0; i < times.length; i++) {
    final at = validMuseTime(times[i]);
    if (at == null) continue;
    if (museTimeStartsGroup(at, previous, interval: interval)) groups.add(i);
    previous = at;
  }
  return groups;
}

String _pad(int n) => n.toString().padLeft(2, '0');

String museTimeLabel(DateTime time, {required DateTime now, bool full = false}) {
  final at = time.toLocal(), today = now.toLocal();
  final clock = '${_pad(at.hour)}:${_pad(at.minute)}';
  if (!full && _sameDay(at, today)) return clock;
  final date = '${at.year}-${_pad(at.month)}-${_pad(at.day)}';
  return full ? '$date $clock:${_pad(at.second)}' : '$date $clock';
}

class MuseTimeDivider extends StatelessWidget {
  const MuseTimeDivider({super.key, required this.time});
  final DateTime time;
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 13, 4, 5),
        child: Text(
          museTimeLabel(time, now: DateTime.now()),
          style: Theme.of(context).textTheme.labelSmall
              ?.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
        ),
      ),
    );
  }
}

/// This outlet always has the same height, so typing/processing/first token
/// cannot resize the composer or change the scroll position. It is at the
/// newest end of the existing reverse list, and scrolls out with the messages.
class MuseReplyOutlet extends StatelessWidget {
  const MuseReplyOutlet({super.key, required this.activity});
  final MuseReplyActivity activity;
  static const height = 32.0;
  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final label = switch (activity) {
      MuseReplyActivity.none => '',
      MuseReplyActivity.preparing => context.l10n.musePreparing,
      MuseReplyActivity.typing => context.l10n.museTyping,
      MuseReplyActivity.processing => context.l10n.museProcessing,
      MuseReplyActivity.waitingOwner => context.l10n.museWaitingOwner,
    };
    return SizedBox(
      key: const ValueKey('muse-reply-outlet'),
      height: math.max(height, MediaQuery.textScalerOf(context).scale(14) + 14),
      child: activity == MuseReplyActivity.none
          ? null
          : Align(
              alignment: Alignment.centerLeft,
              child: Semantics(
                label: label,
                liveRegion: true,
                child: Container(
                  key: ValueKey('muse-reply-${activity.name}'),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  decoration: BoxDecoration(
                    color: colors.surfaceContainerHigh,
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: ExcludeSemantics(
                    child: activity == MuseReplyActivity.typing
                        ? const _TypingDots()
                        : Text(
                            label,
                            style: Theme.of(context).textTheme.labelMedium?.copyWith(color: colors.onSurfaceVariant),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                  ),
                ),
              ),
            ),
    );
  }
}

class _TypingDots extends StatefulWidget {
  const _TypingDots();
  @override
  State<_TypingDots> createState() => _TypingDotsState();
}

class _TypingDotsState extends State<_TypingDots> with SingleTickerProviderStateMixin {
  late final AnimationController _pulse = AnimationController(vsync: this, duration: const Duration(milliseconds: 960));
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (TickerMode.valuesOf(context).enabled && !MediaQuery.disableAnimationsOf(context)) {
      if (!_pulse.isAnimating) _pulse.repeat();
    } else {
      _pulse.stop();
      _pulse.value = 0;
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.onSurfaceVariant;
    return AnimatedBuilder(
      animation: _pulse,
      builder: (_, _) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < 3; i++) ...[
            if (i > 0) const SizedBox(width: 5),
            Opacity(
              opacity: MediaQuery.disableAnimationsOf(context) || !TickerMode.valuesOf(context).enabled
                  ? .9
                  : .35 + .65 * (1 - (((_pulse.value - i / 3) % 1) * 2 - 1).abs()),
              child: SizedBox.square(
                dimension: 6,
                child: DecoratedBox(
                  decoration: BoxDecoration(color: color, shape: BoxShape.circle),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
