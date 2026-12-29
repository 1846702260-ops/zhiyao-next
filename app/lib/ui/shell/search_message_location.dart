import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../companion/companion_reply.dart';
import '../../l10n/l10n.dart';
import '../../state/chat_reveal.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/work_session_source_state.dart';
import '../../state/workspaces_state.dart';
import '../companion/muse_main_chat_api.dart';
import '../companion/muse_tasks.dart';

/// Native message location, never a search-index excerpt or reconstructed reply.
class SearchMessageLocation {
  const SearchMessageLocation(this.sessionId, this.seq, this.message, this.isUser, this.time, this.context);
  final String sessionId;
  final int seq;
  final Message message;
  final bool isUser;
  final DateTime time;
  final List<SessionLogEvent> context;
}

Message? visibleSearchMessage(SessionLogEvent event) => switch (event) {
  UserMessageEvent(:final message) when event.isHumanPrompt => message,
  AssistantMessageEvent(:final message) => message,
  _ => null,
};

/// Read a bounded native page ending at the exact indexed sequence. Never
/// approximate a mismatched message ID, or use a search result's text as proof.
Future<SearchMessageLocation> readSearchMessageLocation(
  DshClient client, {
  required String sessionId,
  required int seq,
  required String messageId,
}) async {
  if (sessionId.isEmpty || seq < 0 || messageId.isEmpty) throw const FormatException('invalid message location');
  final page = await client.history(sessionId, throughSeq: seq, maxMessages: 6);
  final exact = page.events.where((event) => event.seq == seq).toList();
  if (exact.length != 1) throw const FormatException('native message unavailable');
  final event = exact.single;
  final message = visibleSearchMessage(event);
  if (message == null || message.id != messageId) throw const FormatException('native message mismatch');
  return SearchMessageLocation(
    sessionId,
    seq,
    message,
    event is UserMessageEvent,
    event.time,
    page.events.where((e) => e.seq <= seq && visibleSearchMessage(e) != null).toList()
      ..sort((a, b) => a.seq.compareTo(b.seq)),
  );
}

/// Search is read-only until the owner explicitly opens the original session.
/// Returns true only after verified navigation; callers then close the search
/// route without interpreting a main Chat id as a Work session.
Future<bool> openSearchMessageLocation(
  BuildContext context,
  WidgetRef ref, {
  required String sessionId,
  required int seq,
  required String messageId,
  required bool mainChat,
  required HostRef expectedHost,
  required DshClient expectedClient,
  MuxGeneration? expectedGeneration,
  bool archived = false,
}) async {
  final generation = expectedGeneration ?? expectedClient.mux.generation;
  final en = (Localizations.maybeLocaleOf(context) ?? AppLocale.current).languageCode == 'en';
  String t(String zh, String english) => en ? english : zh;
  bool current() =>
      context.mounted &&
      generation != null &&
      ref.read(activeHostProvider) == expectedHost &&
      identical(ref.read(activeConnectionProvider).asData?.value?.client, expectedClient) &&
      expectedClient.mux.state == DshConnectionState.connected &&
      identical(expectedClient.mux.generation, generation);
  if (!current()) return false;
  void unavailable() {
    if (context.mounted) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        SnackBar(
          content: Text(
            t('原消息或当前连接未核实，请刷新搜索。', 'Original message or current connection could not be verified. Refresh search.'),
          ),
        ),
      );
    }
  }

  Future<MuseMainChat?> authorize() async {
    if (!current()) throw StateError('connection changed');
    if (mainChat) {
      final pointer = await MuseMainChatApi(expectedClient).read();
      if (!current() || pointer?.status != MuseMainChatStatus.bound || pointer?.sessionId != sessionId) {
        throw StateError('main Chat changed');
      }
      return pointer;
    }
    final rows = await expectedClient.listSessions();
    if (!current()) throw StateError('connection changed');
    final row = rows.where((s) => s.sessionId == sessionId).firstOrNull;
    if (row == null ||
        row.isSubagent ||
        row.parentSessionId != null ||
        const {'dsh-go-companion', 'dsh-go-companion-full'}.contains(row.projections.agentPreset) ||
        !drawerWorkVisible(drawerWorkSource(row, ref.read(workSessionOriginsProvider)))) {
      throw StateError('Work unavailable');
    }
    return null;
  }

  try {
    final initialPointer = await authorize();
    final location = await readSearchMessageLocation(
      expectedClient,
      sessionId: sessionId,
      seq: seq,
      messageId: messageId,
    );
    if (!current()) return false;
    // Re-read the authoritative binding or Work source before exposing the
    // requested message, not only before navigation.
    final confirmed = await authorize();
    if (!current() ||
        (mainChat &&
            (confirmed?.scopeId != initialPointer?.scopeId || confirmed?.revision != initialPointer?.revision))) {
      throw StateError('main Chat changed');
    }
    if (!context.mounted) return false;
    final open = await showModalBottomSheet<bool>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheet) => Consumer(
        builder: (ctx, scoped, _) => StreamBuilder<DshConnectionState>(
          stream: expectedClient.mux.states,
          builder: (ctx, _) {
            final valid =
                scoped.watch(activeHostProvider) == expectedHost &&
                identical(scoped.watch(activeConnectionProvider).asData?.value?.client, expectedClient) &&
                expectedClient.mux.state == DshConnectionState.connected &&
                identical(expectedClient.mux.generation, generation);
            if (!valid) {
              return Padding(
                padding: const EdgeInsets.all(24),
                child: Text(t('连接已变化，请重新搜索。', 'Connection changed. Search again.')),
              );
            }
            final readOnly = archived || scoped.watch(workspacesProvider).archivedSessionIds.contains(sessionId);
            return FractionallySizedBox(
              heightFactor: .80,
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            t('原消息定位', 'Original message location'),
                            style: Theme.of(ctx).textTheme.titleLarge,
                          ),
                        ),
                        IconButton(
                          key: const ValueKey('search-location-close'),
                          icon: const Icon(Icons.close),
                          onPressed: () => Navigator.pop(sheet, false),
                        ),
                      ],
                    ),
                  ),
                  Expanded(
                    child: ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        for (final e in location.context.reversed) ...[
                          Card(
                            key: ValueKey('search-location-message-${e.seq}'),
                            color: e.seq == seq ? Theme.of(ctx).colorScheme.primaryContainer : null,
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    e.seq == seq
                                        ? t('匹配的原消息', 'Exact matching message')
                                        : e is UserMessageEvent
                                        ? t('更早 · 主人', 'Earlier · You')
                                        : t('更早 · 回复', 'Earlier · Reply'),
                                    style: Theme.of(ctx).textTheme.labelMedium,
                                  ),
                                  Text(e.time.toLocal().toString()),
                                  const SizedBox(height: 8),
                                  SelectableText(
                                    mainChat
                                        ? companionWithoutMarks(visibleSearchMessage(e)!.text)
                                        : visibleSearchMessage(e)!.text,
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: FilledButton(
                      key: const ValueKey('search-location-open'),
                      onPressed: readOnly ? null : () => Navigator.pop(sheet, true),
                      child: Text(
                        readOnly
                            ? t('归档记录仅查看，不自动恢复', 'Archived · read-only, no restore')
                            : !mainChat && location.isUser
                            ? t('打开并定位原请求', 'Open and locate original prompt')
                            : t('打开原会话', 'Open original conversation'),
                      ),
                    ),
                  ),
                ],
              ),
            );
          },
        ),
      ),
    );
    if (open != true || !current() || archived || ref.read(workspacesProvider).archivedSessionIds.contains(sessionId)) {
      return false;
    }
    // Read back the exact message first; final authorization is last to
    // avoid navigating by an earlier binding/source snapshot.
    await readSearchMessageLocation(expectedClient, sessionId: sessionId, seq: seq, messageId: messageId);
    final finalPointer = await authorize();
    if (!current() ||
        (mainChat &&
            (finalPointer?.scopeId != initialPointer?.scopeId || finalPointer?.revision != initialPointer?.revision))) {
      throw StateError('main Chat changed');
    }
    if (archived || ref.read(workspacesProvider).archivedSessionIds.contains(sessionId)) return false;
    if (mainChat) {
      // Do not bind/create or select Work; the mounted main Chat resolves its
      // existing native pointer.
      ref.read(museMainChatReturnProvider.notifier).open();
      ref.read(homeTabProvider.notifier).select(HomeTab.companion);
    } else {
      openMuseWork(ref, sessionId);
      if (location.isUser) {
        ref.read(chatRevealProvider.notifier).reveal(sessionId, promptSeq: seq, toTurn: true);
      }
    }
    return true;
  } catch (_) {
    unavailable();
    return false;
  }
}
