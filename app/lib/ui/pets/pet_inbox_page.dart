import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/hosts_state.dart';
import '../../state/sessions_state.dart';
import '../../state/pet_inbox.dart';
import '../companion/muse_tasks.dart';

class PetInboxPage extends ConsumerStatefulWidget {
  const PetInboxPage({super.key});
  @override
  ConsumerState<PetInboxPage> createState() => _PetInboxPageState();
}

class _PetInboxPageState extends ConsumerState<PetInboxPage> {
  bool onlyUnread = false;
  @override
  Widget build(BuildContext context) {
    final host = ref.watch(activeHostProvider);
    final messages = ref.watch(hostInboxProvider);
    final titles = messages.any((e) => e.title.isEmpty)
        ? ref.watch(sessionsProvider.select((value) => value.asData?.value))
        : null;
    final sessionTitles = {
      if (titles != null)
        for (final row in titles) row.sessionId: row.title,
    };
    final inbox = ref.read(petInboxProvider.notifier);
    final l = context.l10n;
    final unread = messages.where((e) => e.unread).toList();
    final rows = onlyUnread ? unread : messages;
    final theme = Theme.of(context);
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Row(
            children: [
              Expanded(child: Text(l.featuresPetInbox, style: theme.textTheme.titleLarge)),
              TextButton(onPressed: unread.isEmpty ? null : () => inbox.read(host), child: Text(l.featuresPetReadAll)),
            ],
          ),
        ),
        SegmentedButton<bool>(
          showSelectedIcon: false,
          segments: [
            ButtonSegment(value: false, label: Text(l.stateDrawerAll)),
            ButtonSegment(value: true, label: Text('${l.stateDrawerUnread} (${unread.length})')),
          ],
          selected: {onlyUnread},
          onSelectionChanged: (v) => setState(() => onlyUnread = v.single),
        ),
        Expanded(
          child: rows.isEmpty
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Text(onlyUnread ? l.featuresPetRead : l.featuresPetEmpty, textAlign: TextAlign.center),
                  ),
                )
              : ListView.builder(
                  key: ValueKey((host, onlyUnread)),
                  itemCount: rows.length,
                  itemBuilder: (context, index) {
                    final item = rows[index];
                    final title = item.title.isEmpty
                        ? (sessionTitles[item.id.session] ?? l.commonUntitledChat)
                        : item.title;
                    final preview = item.text.isEmpty ? item.kind.publicText : item.text;
                    final time = MaterialLocalizations.of(context);
                    final stamp =
                        '${time.formatShortDate(item.at)} · ${time.formatTimeOfDay(TimeOfDay.fromDateTime(item.at))}';
                    return Dismissible(
                      key: ValueKey(item.id),
                      direction: DismissDirection.endToStart,
                      background: Container(
                        color: theme.colorScheme.errorContainer,
                        alignment: AlignmentDirectional.centerEnd,
                        padding: const EdgeInsets.all(20),
                        child: Icon(Icons.delete_outline, semanticLabel: l.commonDelete),
                      ),
                      onDismissed: (_) => inbox.remove(host, session: item.id.session, key: item.id.key),
                      child: ListTile(
                        leading: Badge(
                          isLabelVisible: item.unread,
                          child: Icon(
                            item.kind.attention
                                ? Icons.pending_actions
                                : item.unread
                                ? Icons.mail_outline
                                : Icons.drafts_outlined,
                          ),
                        ),
                        title: Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontWeight: item.unread ? FontWeight.bold : FontWeight.normal),
                        ),
                        subtitle: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(preview, maxLines: 2, overflow: TextOverflow.ellipsis),
                            Text(stamp, style: theme.textTheme.labelSmall),
                          ],
                        ),
                        onTap: () async {
                          inbox.read(host, session: item.id.session, key: item.id.key);
                          final open = await showModalBottomSheet<bool>(
                            context: context,
                            useSafeArea: true,
                            showDragHandle: true,
                            builder: (context) => Consumer(
                              builder: (context, ref, _) {
                                if (!ref.watch(hostInboxProvider).any((m) => m.id == item.id)) {
                                  return const SizedBox.shrink();
                                }
                                return SafeArea(
                                  child: SingleChildScrollView(
                                    padding: const EdgeInsets.all(20),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(title, style: theme.textTheme.titleMedium),
                                        Text(stamp),
                                        const SizedBox(height: 16),
                                        SelectableText(preview),
                                        const SizedBox(height: 20),
                                        FilledButton(
                                          onPressed: () => Navigator.pop(context, true),
                                          child: Text(l.featuresPetOpen),
                                        ),
                                      ],
                                    ),
                                  ),
                                );
                              },
                            ),
                          );
                          if (open == true &&
                              mounted &&
                              ref.read(activeHostProvider) == host &&
                              ref.read(hostInboxProvider).any((m) => m.id == item.id)) {
                            openMuseWork(ref, item.id.session);
                            if (mounted) Navigator.of(this.context).pop();
                          }
                        },
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }
}
