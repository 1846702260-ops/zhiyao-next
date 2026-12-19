import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/chat_state.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/sessions_state.dart';
import '../chat/widgets/approval_card.dart';

/// Open the real Work session behind a Muse card. Selecting the session first
/// and then switching to the Chat tab is the same path the overview "recent"
/// rows use; it never leaves a stale session selected behind the Work page.
void openMuseWork(WidgetRef ref, String session) {
  ref.read(currentSessionProvider.notifier).select(session);
  ref.read(homeTabProvider.notifier).select(HomeTab.chat);
}

/// DSH persists source.rpcId in user/message. A turn can contain more than
/// one prompt, so never guess ownership from the latest assistant message.
typedef MuseReceipt = ({UserChatItem user, TurnTrace turn, bool shared, String? answer});

// Mux connection events are broadcast without replay. A controller attached
// after ready can have a synchronized snapshot but no connection event yet.
bool museSnapshotReady(ChatState state) =>
    state.controlReady &&
    !state.loading &&
    !state.resyncing &&
    state.syncError == null &&
    (state.connection == null || state.connection == DshConnectionState.connected);

MuseReceipt? museReceipt(ChatState state, String request) {
  if (!museSnapshotReady(state)) return null;
  final users = state.items.whereType<UserChatItem>();
  final matches = users.where((u) => u.requestId == request && u.seq >= 0);
  if (matches.length != 1) return null;
  final user = matches.single;
  final turns = state.turns.where((t) => t.startSeq < user.seq && (t.endSeq == null || user.seq < t.endSeq!));
  if (turns.length != 1) return null;
  final turn = turns.single;
  final shared = users.any(
    (u) => u.seq != user.seq && u.seq > turn.startSeq && (turn.endSeq == null || u.seq < turn.endSeq!),
  );
  final answer = shared || turn.endSeq == null || turn.endReason?.kind != 'completed'
      ? null
      : state.items
            .whereType<AssistantChatItem>()
            .where(
              (m) =>
                  m.seq != null &&
                  m.seq! > user.seq &&
                  m.seq! < turn.endSeq! &&
                  !m.streaming &&
                  !m.interrupted &&
                  m.text.trim().isNotEmpty,
            )
            .lastOrNull
            ?.text;
  return (user: user, turn: turn, shared: shared, answer: answer);
}

class MuseWorkCard extends ConsumerWidget {
  const MuseWorkCard({super.key, required this.session, required this.request, required this.dispatched});
  final String session, request;
  final bool dispatched;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final connected = ref.watch(activeConnectionProvider).asData?.value;
    final state = connected != null && ref.watch(currentSessionProvider) == session
        ? ref.watch(chatProvider(session))
        : null;
    final receipt = state == null ? null : museReceipt(state, request);
    final turn = receipt?.turn;
    final pending = state?.pending.any((p) => p.requestId == request) ?? false;
    final live = turn != null && turn.running && state?.runningTurn == turn && !receipt!.shared;
    final status = switch (turn?.endReason?.kind) {
      'completed' when turn?.endSeq != null && turn?.end != null => l.museCompleted,
      'error' || 'aborted' || 'blocked' || 'max-tokens' || 'interrupted' => l.museFailed,
      _ when live => l.museRunning,
      _ when pending => l.musePending,
      _ => l.museUnknown,
    };
    final approval = dispatched && live ? state?.openApproval : null;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(status, style: Theme.of(context).textTheme.titleSmall),
            if (receipt != null) Text(receipt.user.text),
            if (receipt?.shared == true) Text(l.museShared),
            if (receipt?.answer case final result?) SelectableText(result),
            const Divider(),
            SelectableText(
              '${l.museSession} · $session\n${l.museReceipt} · $request${turn == null ? '' : ' · #${turn.turn}'}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            // Task book ZY-MUSE-MVP-01: from the Chat-side receipt card the user
            // can jump into the real Work session to see tool steps, approvals
            // and artifacts. navChat is an existing generated key, so no l10n
            // regeneration (and no ec09-l10n.sha256 change) is needed.
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton.icon(
                key: const ValueKey('muse-open-work'),
                onPressed: () => openMuseWork(ref, session),
                icon: const Icon(Icons.open_in_new, size: 16),
                label: Text(l.navChat),
              ),
            ),
            if (approval != null)
              ApprovalCard(
                request: approval,
                onRespond: (r, d) async {
                  if (context.mounted &&
                      ref.read(currentSessionProvider) == session &&
                      identical(ref.read(activeConnectionProvider).asData?.value, connected) &&
                      ref.read(chatProvider(session)).openApproval?.eventId == r.eventId) {
                    await ref.read(chatProvider(session).notifier).respond(r, d);
                  }
                },
              ),
          ],
        ),
      ),
    );
  }
}
