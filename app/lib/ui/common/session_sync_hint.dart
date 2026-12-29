import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import 'chat_status_palette.dart';

/// Only the native conversation's own follow/history state feeds this hint.
/// Model inference, turn generation and unrelated network requests are not
/// conversation synchronization.
enum SessionSyncPhase { none, syncing, interrupted }

SessionSyncPhase sessionSyncPhase({
  required bool hasSession,
  required bool syncing,
  required bool resyncing,
  required bool streamLost,
  bool loading = false,
  bool loadingOlder = false,
}) {
  if (!hasSession) return SessionSyncPhase.none;
  if (resyncing) return SessionSyncPhase.syncing;
  if (streamLost) return SessionSyncPhase.interrupted;
  if (syncing || loading || loadingOlder) return SessionSyncPhase.syncing;
  return SessionSyncPhase.none;
}

/// Hosts mount this in a fixed chrome slot or a non-layout composer overlay.
/// A short ordinary follow is silent;
/// only incomplete or interrupted history has a visible badge.
class SessionSyncHint extends StatefulWidget {
  const SessionSyncHint({
    super.key,
    required this.phase,
    this.onRetry,
    this.reason,
    this.idle,
    this.syncLabel,
    this.interruptedLabel,
    this.retryLabel,
    this.recoveringLink = false,
    this.delay = const Duration(milliseconds: 350),
    this.retryDelay = const Duration(seconds: 4),
  });
  final SessionSyncPhase phase;
  final VoidCallback? onRetry;
  final String? reason;
  final Widget? idle;

  /// Optional host/main-chat recovery wording; the timer/state contract is shared.
  final String? syncLabel, interruptedLabel, retryLabel;

  /// Actual connection lifecycle, not a test of translated label text.
  final bool recoveringLink;
  final Duration delay;
  final Duration retryDelay;

  @override
  State<SessionSyncHint> createState() => _SessionSyncHintState();
}

class _SessionSyncHintState extends State<SessionSyncHint> {
  Timer? _delay, _retryDelay;
  bool _slow = false;
  SessionSyncPhase _visible = SessionSyncPhase.none;

  @override
  void initState() {
    super.initState();
    _apply();
  }

  @override
  void didUpdateWidget(SessionSyncHint oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.phase != widget.phase) _apply();
  }

  void _apply() {
    _delay?.cancel();
    _delay = null;
    _retryDelay?.cancel();
    _retryDelay = null;
    _slow = false;
    switch (widget.phase) {
      case SessionSyncPhase.none:
        // Never show a successful-looking badge after the follow completes.
        _visible = SessionSyncPhase.none;
      case SessionSyncPhase.interrupted:
        _visible = SessionSyncPhase.interrupted;
      case SessionSyncPhase.syncing:
        // A normally progressing first snapshot never needs a retry button.
        // A long, held follow still exposes the same native recovery action.
        _retryDelay = Timer(widget.retryDelay, () {
          if (mounted && widget.phase == SessionSyncPhase.syncing) setState(() => _slow = true);
        });
        if (_visible != SessionSyncPhase.none) {
          // Immediate feedback when retrying a visible interrupted follow.
          _visible = SessionSyncPhase.syncing;
        } else {
          _delay = Timer(widget.delay, () {
            if (mounted && widget.phase == SessionSyncPhase.syncing) {
              setState(() => _visible = SessionSyncPhase.syncing);
            }
          });
        }
    }
  }

  @override
  void dispose() {
    _delay?.cancel();
    _retryDelay?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_visible == SessionSyncPhase.none) return widget.idle ?? const SizedBox.shrink();
    final l = context.l10n;
    final failed = _visible == SessionSyncPhase.interrupted;
    final label = failed
        ? widget.interruptedLabel ?? l.stateChatSyncInterrupted
        : widget.syncLabel ?? l.stateChatSynchronizing;
    final palette = chatStatusPalette(
      context,
      failed
          ? ChatStatusTone.failure
          : widget.recoveringLink
          ? ChatStatusTone.warning
          : ChatStatusTone.info,
    );
    final foreground = palette.foreground;
    final retry = (failed || _slow) ? widget.onRetry : null;
    void explain() {
      showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(label),
          content: SelectableText(widget.reason ?? label),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(MaterialLocalizations.of(context).closeButtonLabel),
            ),
          ],
        ),
      );
    }

    final body = Material(
      color: palette.background,
      elevation: 0,
      shape: StadiumBorder(side: BorderSide(color: palette.accent.withValues(alpha: .32), width: .7)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 270),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(width: 10),
            if (failed)
              Icon(Icons.sync_problem, size: 16, color: foreground)
            else
              SizedBox.square(dimension: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: foreground)),
            const SizedBox(width: 6),
            Flexible(
              child: InkWell(
                onTap: failed ? explain : null,
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 7),
                  child: Text(
                    label,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(color: foreground),
                  ),
                ),
              ),
            ),
            if (retry != null)
              TextButton(
                style: TextButton.styleFrom(
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  minimumSize: const Size(48, 48),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  foregroundColor: foreground,
                ),
                onPressed: retry,
                child: Text(widget.retryLabel ?? l.stateChatSyncRetry, style: Theme.of(context).textTheme.labelSmall),
              )
            else
              const SizedBox(width: 10),
          ],
        ),
      ),
    );
    final reason = widget.reason;
    return Semantics(
      container: true,
      liveRegion: true,
      label: failed && reason != null && reason.isNotEmpty ? reason : label,
      child: failed || retry != null
          ? Tooltip(message: reason ?? label, child: body)
          // A visible progress-only badge never intercepts a scroll/tap.
          : IgnorePointer(child: body),
    );
  }
}
