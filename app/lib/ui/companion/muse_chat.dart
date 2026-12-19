import 'dart:convert';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../companion/companion_state.dart';
import '../../l10n/l10n.dart';
import '../../pets/pet_page_pet.dart';
import '../../pets/pet_signals.dart';
import '../pets/pet_picker.dart' show PetPreview;
import '../../state/chat_state.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/sessions_state.dart';
import '../../state/settings_state.dart';
import '../chat/composer.dart';
import '../shell/adaptive/adaptive_layout.dart' show WindowClass;
import '../theme/theme.dart' show AppSpace;
import 'companion_home_page.dart' show CompanionDrawerAction;
import 'companion_page.dart';
import 'muse_work_card.dart';
import 'muse_models.dart';
import 'muse_progress.dart';
import 'muse_tasks.dart';

class MuseChat extends ConsumerWidget {
  const MuseChat({super.key, required this.onOpenLeft, required this.onOpenRight, required this.drawerAction});
  final VoidCallback onOpenLeft, onOpenRight;
  final ValueListenable<(CompanionDrawerAction, int)> drawerAction;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final host = ref.watch(activeHostProvider);
    final session = ref.watch(currentSessionProvider);
    final scope = jsonEncode([host.kind.name, host.id, session]);
    return _Conversation(key: ValueKey(scope), scope: scope, session: session, parent: this);
  }
}

class _Conversation extends ConsumerStatefulWidget {
  const _Conversation({super.key, required this.scope, required this.session, required this.parent});
  final String scope;
  final String? session;
  final MuseChat parent;
  @override
  ConsumerState<_Conversation> createState() => _ConversationState();
}

class _ConversationState extends ConsumerState<_Conversation> {
  final input = TextEditingController();
  final focus = FocusNode();
  final abort = DshHttpAbort();
  final messages = <(bool, String)>[];
  // Persist only the source action and the original Work request id.
  final links = <String>[];
  final positions = <String, int>{};
  bool busy = false, ready = false;
  String? error;
  // One persisted idempotency key per confirmed work offer; reused on retry.
  String? pendingRequestId;
  String get storageKey => 'muse.work.v1.${widget.scope}';

  @override
  void initState() {
    super.initState();
    widget.parent.drawerAction.addListener(drawer);
    restore();
  }

  Future<void> restore() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (mounted) {
        setState(() {
          links.addAll(
            (prefs.getStringList(storageKey) ?? const <String>[])
                .where((key) => key.length > 1 &&
                    (key.startsWith('W') || key.startsWith('R') || key.startsWith('P') || key.startsWith('T')))
                .toSet(),
          );
          ready = true;
        });
      }
    } on Object {
      if (mounted) setState(() => error = context.l10n.museUnknown);
    }
  }

  @override
  void dispose() {
    widget.parent.drawerAction.removeListener(drawer);
    abort.abort();
    input.dispose();
    focus.dispose();
    super.dispose();
  }

  void drawer() async {
    if (busy || ref.read(homeTabProvider) != HomeTab.companion) return;
    if (widget.parent.drawerAction.value.$1 == CompanionDrawerAction.openRoom) {
      await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const CompanionPage(sections: true)));
    } else if (ready) {
      setState(() => busy = true);
      try {
        if (!await (await SharedPreferences.getInstance()).remove(storageKey)) throw StateError('mapping');
        if (mounted) {
          setState(() {
            messages.clear();
            links.clear();
            positions.clear();
            error = null;
            input.clear();
          });
        }
      } on Object {
        if (mounted) setState(() => error = context.l10n.museUnknown);
      } finally {
        if (mounted) setState(() => busy = false);
      }
    }
  }

  bool current(HostConnection connection) =>
      mounted &&
      ref.read(homeTabProvider) == HomeTab.companion &&
      ref.read(currentSessionProvider) == widget.session &&
      identical(ref.read(activeConnectionProvider).asData?.value, connection);

  Future<bool> remember(String id, HostConnection connection, {bool dispatch = false}) async {
    if (!current(connection) || !ready) return false;
    final link = dispatch ? 'W$id' : 'R$id';
    if (links.contains('W$id') || links.contains('R$id')) return true;
    final key = storageKey;
    final prefs = await SharedPreferences.getInstance();
    if (!current(connection) || !await prefs.setStringList(key, [...links, link])) return false;
    if (mounted) {
      setState(() {
        links.add(link);
        positions[link] = messages.length;
      });
    }
    return current(connection);
  }

  Future<void> chooseSession() async {
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final l = context.l10n;
    if (connection == null) {
      setState(() => error = l.museOffline);
      return;
    }
    final session = await showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Consumer(
          builder: (context, ref, _) {
            final sessions = ref.watch(sessionsProvider);
            final rows = sessions.asData?.value ?? const <SessionSummary>[];
            return ListView(
              shrinkWrap: true,
              children: [
                ListTile(title: Text(l.museSession), subtitle: Text(connection.label)),
                if (sessions.isLoading)
                  const LinearProgressIndicator()
                else if (rows.isEmpty)
                  ListTile(title: Text(sessions.hasError ? l.museOffline : l.museNoTask)),
                for (final row in rows)
                  ListTile(
                    title: Text(row.title ?? row.sessionId),
                    subtitle: Text(row.cwd ?? row.sessionId),
                    selected: row.sessionId == widget.session,
                    onTap: () => Navigator.pop(ctx, row.sessionId),
                  ),
              ],
            );
          },
        ),
      ),
    );
    if (session != null &&
        current(connection) &&
        session != widget.session &&
        ref.read(sessionsProvider).asData?.value.any((s) => s.sessionId == session) == true) {
      ref.read(currentSessionProvider.notifier).select(session);
    }
  }

  Future<void> send({bool query = false}) async {
    final raw = input.text.trim();
    if (busy || !ready || (!query && raw.isEmpty) || ref.read(homeTabProvider) != HomeTab.companion) return;
    final l = context.l10n;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final host = ref.read(activeHostProvider);
    if (connection == null || connection.kind != host.kind || (!host.isLocal && connection.hostId != host.id)) {
      setState(() => error = l.museOffline);
      return;
    }
    final session = widget.session;
    final prefix = RegExp(r'^(?:工作|work)\s*[:：]\s*', caseSensitive: false);
    final fresh = !query && raw == '帮我查一下当前项目进展';
    final body = raw.replaceFirst(prefix, '').trim();
    final check = query || body == '查项目进展' || body.toLowerCase() == 'check project progress';
    final work = fresh || check || prefix.hasMatch(raw);
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (work) {
        if (session == null || session.isEmpty) {
          setState(() => error = l.museOffline);
          return;
        }
        final offer = fresh ? await progressOffer(connection.client, session) : null;
        if (!mounted || !current(connection)) return;
        if (fresh && offer == null) {
          setState(() => error = l.museUnavailable);
          return;
        }
        if (!check && body.isEmpty) return;
        final ok = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(check ? l.museProgress : l.museSend),
            scrollable: true,
            content: Text(
              '${check
                  ? l.museCheck
                  : fresh
                  ? l.museFixedConfirm
                  : l.museConfirm}\n\n${connection.label} · $session${check ? '' : '\n\n${offer?.split(':').first ?? body}'}',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(MaterialLocalizations.of(ctx).cancelButtonLabel),
              ),
              FilledButton(
                key: const ValueKey('muse-confirm'),
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(check ? l.museProgress : l.museSend),
              ),
            ],
          ),
        );
        if (ok != true || !current(connection)) return;
        // D-side muse-tasks bridge (ZY-MUSE-MVP-01): an explicit, ordinary work
        // offer becomes a real DSH Work task through the bridge. `check`/`fresh`
        // are read-only progress queries and keep their existing path below.
        if (!check && offer == null && body.isNotEmpty) {
          // One idempotency key per confirmation; reused on every retry.
          pendingRequestId ??= newMuseRequestId();
          final client = connection.client;
          final taskId = await dispatchMuseTask(
            client,
            requestId: pendingRequestId!,
            chatSessionId: session,
            chatScope: widget.scope,
            goal: body,
          );
          if (taskId != null) {
            final link = 'T$taskId';
            final prefs = await SharedPreferences.getInstance();
            if (!current(connection)) return;
            if (!await prefs.setStringList(storageKey, [...links, link])) throw StateError('mapping');
            if (mounted) {
              setState(() {
                links.add(link);
                positions[link] = messages.length;
                pendingRequestId = null;
              });
            }
            if (mounted && !query && input.text.trim() == raw) input.clear();
            return;
          }
          // Host without `muse-tasks`: fall through to the legacy Work path.
        }
        if (offer != null) {
          final prefs = await SharedPreferences.getInstance();
          final link = 'P$offer';
          if (!current(connection) || links.contains(link)) return;
          if (!await prefs.setStringList(storageKey, [...links, link])) throw StateError('mapping');
          if (!current(connection)) return;
          try {
            await progressReceipt(connection.client, session, offer, start: true);
            if (mounted && input.text.trim() == raw) input.clear();
          } finally {
            if (mounted) {
              setState(() {
                links.add(link);
                positions[link] = messages.length;
              });
            }
          }
          return;
        }
        final state = ref.read(chatProvider(session));
        if (!museSnapshotReady(state)) {
          setState(() => error = l.museUnknown);
          return;
        }
        if (check) {
          // Work already follows this session. Reading its projection cannot run a tool.
          final last = state.items
              .whereType<UserChatItem>()
              .where((u) => u.sourceKind == 'user' && u.seq >= 0)
              .lastOrNull;
          if (last == null) {
            setState(() => error = l.museNoTask);
            return;
          }
          final id = last.requestId;
          if (id == null || id.isEmpty || !await remember(id, connection)) throw StateError('missing receipt');
        } else {
          final sent = await ref
              .read(chatProvider(session).notifier)
              .send(
                body,
                beforeDeliver: (id) => remember(id, connection, dispatch: true),
                deliveryAllowed: () => current(connection),
              );
          if (!sent) throw StateError('unverified');
        }
        if (mounted && !query && input.text.trim() == raw) input.clear();
        return;
      }

      // Use the existing DSH model channel, never a Work prompt. Only turns
      // authored in this open chat are context. No transcript or receipt import.
      final client = connection.client;
      final generation = client.mux.generation;
      bool currentChat() => current(connection) && identical(client.mux.generation, generation);
      final explicit = await ref.read(museModelPreferenceProvider(museModelHostKey(host)).future);
      if (!currentChat()) return;
      final cap = await museChatCapability(
        client: client,
        companion: ref.read(companionSessionsProvider.notifier),
        workSession: session,
        explicit: explicit,
        current: currentChat,
      );
      if (!currentChat()) return;
      if (cap == null || !cap.agentSupported) {
        setState(() => error = l.museChatUnavailable);
        return;
      }
      final random = Random.secure();
      final result = await client.callCompanionAgent(
        cap,
        requestId: base64Url.encode(List.generate(18, (_) => random.nextInt(256))),
        input: CompanionAgentInput(
          system: 'You are 知遥. Chat only. You cannot perform work or use tools.',
          messages: [
            for (final (mine, text) in messages) {'role': mine ? 'user' : 'assistant', 'content': text},
            {'role': 'user', 'content': raw},
          ],
          tools: const [],
        ),
        maxTokens: 1600,
        abort: abort,
        onDispatchUncertain: () {},
        onSent: () {},
        onUsage: (_) {},
        onText: (_) {},
      );
      if (!currentChat()) return;
      final message = result.message;
      if (!result.complete || message == null || message['stopReason'] != 'end_turn') throw StateError('incomplete');
      final reply = [
        for (final block in message['content'] as List)
          if (block['type'] == 'text') block['text'] as String,
      ].join('\n');
      if (reply.trim().isEmpty) throw StateError('empty');
      setState(() {
        messages.addAll([(true, raw), (false, reply)]);
        if (input.text.trim() == raw) input.clear();
      });
    } on Object {
      if (mounted) setState(() => error = work ? l.museUnknown : l.museError);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final pet = ref.watch(petPagePackProvider(petPageChat));
    ref.listen(homeTabProvider, (_, next) {
      if (next != HomeTab.companion) focus.unfocus();
    });
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: focus.unfocus,
      key: const ValueKey('companion-home-page'),
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SafeArea(
          bottom: false,
          child: Column(
            children: [
              Row(
                children: [
                  IconButton(
                    key: const ValueKey('companion-drawer-open'),
                    onPressed: widget.parent.onOpenLeft,
                    icon: const Icon(Icons.menu),
                    tooltip: l.companionLogTitle,
                  ),
                  Expanded(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (pet != null) SizedBox.square(
                          key: const ValueKey('muse-chat-pet'), dimension: 48,
                          child: PetPreview(pack: pet, side: 48),
                        ),
                        Text('知遥', textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium),
                      ],
                    ),
                  ),
                  IconButton(
                    key: const ValueKey('companion-panel-open'),
                    onPressed: widget.parent.onOpenRight,
                    icon: const Icon(Icons.tune),
                    tooltip: l.navCompanion,
                  ),
                ],
              ),
              Expanded(
                child: messages.isEmpty && links.isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(32),
                          child: Text(l.museHint, textAlign: TextAlign.center),
                        ),
                      )
                    : ListView(
                        reverse: true,
                        padding: const EdgeInsets.all(12),
                        children: [
                          for (var i = messages.length; i >= 0; i--) ...[
                            if (widget.session case final session?)
                              for (final link in links.reversed)
                                if ((positions[link] ?? 0) == i)
                                  if (link.startsWith('P'))
                                    MuseProgressCard(key: ValueKey(link), session: session, link: link.substring(1))
                                  else if (link.startsWith('T'))
                                    MuseTaskCard(key: ValueKey(link), session: session, taskId: link.substring(1))
                                  else
                                    MuseWorkCard(
                                      key: ValueKey(link),
                                      session: session,
                                      request: link.substring(1),
                                      dispatched: link.startsWith('W'),
                                    ),
                            if (i > 0)
                              Align(
                                alignment: messages[i - 1].$1 ? Alignment.centerRight : Alignment.centerLeft,
                                child: Container(
                                  margin: const EdgeInsets.symmetric(vertical: 5),
                                  padding: const EdgeInsets.all(14),
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(18),
                                    color: messages[i - 1].$1 ? colors.primaryContainer : colors.surfaceContainerHigh,
                                  ),
                                  child: SelectableText(messages[i - 1].$2),
                                ),
                              ),
                          ],
                        ],
                      ),
              ),
              if (error != null) Text(error!, style: TextStyle(color: colors.error)),
              if (busy) const LinearProgressIndicator(),
              Wrap(
                alignment: WrapAlignment.center,
                children: [
                  TextButton.icon(
                    key: const ValueKey('muse-session'),
                    onPressed: busy ? null : chooseSession,
                    icon: const Icon(Icons.folder_outlined),
                    label: Text(l.museSession),
                  ),
                  TextButton.icon(
                    key: const ValueKey('muse-progress'),
                    onPressed: busy || !ready ? null : () => send(query: true),
                    icon: const Icon(Icons.fact_check_outlined),
                    label: Text(l.museProgress),
                  ),
                ],
              ),
              SafeArea(
                top: false,
                left: false,
                right: false,
                minimum: const EdgeInsets.only(top: 6, bottom: 8),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(
                        maxWidth: AppSpace.floatingWidth,
                      ),
                      child: SizedBox(
                        width: double.infinity,
                        child: Composer(
                          key: const ValueKey('companion-composer'),
                          controller: input,
                          focusNode: focus,
                          connected: true,
                          running: false,
                          busy: busy,
                          sessionReady: ready,
                          // Use the same responsive two-row geometry as Work and wire the
                          // Chat's own model pill to its independent preference.
                          footer:
                              MediaQuery.sizeOf(context).width <
                                      WindowClass.mediumMin &&
                                  MediaQuery.sizeOf(context).height >=
                                      WindowClass.compactHeight
                              ? const MuseChatModelPill()
                              : null,
                          onSend: send,
                          onStop: () {},
                          sendSound: false,
                          maxLines: Composer.linesFor(context),
                          keyboardInset: MediaQuery.viewInsetsOf(context)
                              .bottom,
                          hardwareEnterSends: ref.watch(
                            settingsProvider.select(
                              (s) => s.hardwareEnterSends,
                            ),
                          ),
                          placeholder: l.companionInputHint('知遥'),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
