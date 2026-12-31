import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../../state/chat_state.dart';
import '../common/chat_status_palette.dart';

const museReadReceiptType = 'plugin:dsh-go-bridge/chat-read';

/// Transport delivery and verified model consumption are separate facts.
enum MuseReadStatus { unsent, sending, queued, failed, received, read }

/// One in-memory projection per currently displayed native session. No polling,
/// timestamps, request-id guessing, or local durable shadow store.
class MuseReadReceiptIndex {
  String? _session;
  SessionLogView? _view;
  int? _epoch, _cursor;
  final Map<String, int> _users = {};
  final Set<String> _read = {};

  void update({required String? sessionId, required Iterable<SessionLogEvent> events}) {
    final view = events is SessionLogView ? events : null;
    final same = sessionId == _session && view != null && identical(view, _view) && view.epoch == _epoch;
    final newest = view?.newestSeq;
    if (same && newest == _cursor) return;
    final append = same && _cursor != null && newest != null && newest > _cursor!;
    if (!append) {
      _users.clear();
      _read.clear();
    }
    _session = sessionId;
    _view = view;
    _epoch = view?.epoch;
    if (sessionId == null || sessionId.isEmpty) {
      _cursor = newest;
      return;
    }
    // Unknown iterable sources have no immutable identity/epoch contract.
    // Sort once during full rebuild rather than relying on iteration order.
    final rows = append
        ? view.eventsAfter(_cursor!)
        : view ?? (events.toList()..sort((a, b) => a.seq.compareTo(b.seq)));
    for (final event in rows) {
      if (event is UserMessageEvent && event.isHumanPrompt && event.message.id.isNotEmpty) {
        final id = event.message.id;
        final previous = _users[id];
        if (previous != null && previous != event.seq) _read.remove(id);
        _users[id] = event.seq;
      } else if (event is UnknownEvent && event.type == museReadReceiptType) {
        final body = event.data;
        final ids = body['messageIds'];
        final turn = body['turn'], step = body['step'];
        if (body['v'] is! int ||
            body['v'] != 1 ||
            body['sessionId'] != sessionId ||
            turn is! int ||
            turn < 0 ||
            step is! int ||
            step < 0 ||
            ids is! List ||
            ids.isEmpty ||
            ids.any((id) => id is! String || id.isEmpty)) {
          continue;
        }
        for (final id in ids.cast<String>()) {
          final seq = _users[id];
          if (seq != null && event.seq > seq) _read.add(id);
        }
      }
    }
    _cursor = newest;
  }

  MuseReadStatus statusFor(UserChatItem item) {
    final id = item.messageId;
    return id != null && _users[id] == item.seq && _read.contains(id) ? MuseReadStatus.read : MuseReadStatus.received;
  }

  static MuseReadStatus pendingStatus(PendingPrompt pending) {
    if (pending.failed) return MuseReadStatus.failed;
    if (pending.queued) return MuseReadStatus.queued;
    if (pending.inboxId != null || pending.slot != null) return MuseReadStatus.received;
    return MuseReadStatus.sending;
  }
}

/// Place as the separate trailing group child, not inside the speech bubble.
/// The slot's height stays constant when the receipt arrives; font scaling is
/// retained for accessibility and does not depend on the current status.
class MuseReadReceiptLabel extends StatelessWidget {
  const MuseReadReceiptLabel({super.key, required this.status, this.reserveSpace = true, this.showUnconfirmed = true});

  final MuseReadStatus status;
  final bool reserveSpace;
  final bool showUnconfirmed;

  @override
  Widget build(BuildContext context) {
    final visible = status == MuseReadStatus.read || showUnconfirmed;
    if (!visible && !reserveSpace) return const SizedBox.shrink();
    final en = (Localizations.maybeLocaleOf(context) ?? AppLocale.current).languageCode == 'en';
    final text = switch (status) {
      MuseReadStatus.unsent => en ? 'Not sent' : '未发送',
      MuseReadStatus.sending => en ? 'Sending' : '发送中',
      MuseReadStatus.queued => en ? 'Queued' : '排队中',
      MuseReadStatus.failed => en ? 'Not delivered' : '未送达',
      MuseReadStatus.received => en ? 'Delivered' : '已送达',
      MuseReadStatus.read => en ? 'Read' : '已读',
    };
    final height = MediaQuery.textScalerOf(context).scale(12) + 6;
    final color = chatStatusPalette(context, switch (status) {
      MuseReadStatus.unsent || MuseReadStatus.queued => ChatStatusTone.warning,
      MuseReadStatus.failed => ChatStatusTone.failure,
      MuseReadStatus.sending => ChatStatusTone.info,
      MuseReadStatus.received => ChatStatusTone.success,
      MuseReadStatus.read => ChatStatusTone.neutral,
    }).accent;
    return SizedBox(
      height: height,
      child: Align(
        alignment: AlignmentDirectional.centerEnd,
        child: Padding(
          padding: const EdgeInsetsDirectional.only(end: 4),
          child: visible
              ? Text(
                  text,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 10, height: 1, color: color),
                )
              : const SizedBox.shrink(),
        ),
      ),
    );
  }
}
