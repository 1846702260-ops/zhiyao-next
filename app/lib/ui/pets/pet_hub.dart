import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../pets/pet_pack.dart';
import '../../pets/pet_state.dart';
import '../../state/connection_state.dart';
import '../../state/drawer_view_state.dart';
import '../../state/work_session_source_state.dart';
import '../../state/pet_inbox.dart';
import 'pet_inbox_page.dart';
import '../companion/companion_persona_page.dart';
import '../companion/companion_tasks_page.dart';
import '../companion/muse_tasks.dart';
import '../files/files_page.dart';
import '../settings/private_memory_page.dart';
import '../shell/sessions_drawer.dart' show sessionTitle;
import 'pet_sprite.dart';

class PetHub extends ConsumerStatefulWidget {
  const PetHub({super.key, required this.pack});
  final PetPack pack;
  @override
  ConsumerState<PetHub> createState() => _PetHubState();
}

class _PetHubState extends ConsumerState<PetHub> {
  int tab = 0;
  void push(Widget page) => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => page));

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final connected = ref.watch(activeConnectionProvider.select((c) => c.asData?.value != null));
    final labels = [
      l.workSourceZhiyao,
      l.companionTasksTitle,
      l.hubTabFiles,
      l.companionMenuPersona,
      l.featuresPetInbox,
    ];
    const icons = [
      Icons.format_list_bulleted,
      Icons.task_alt,
      Icons.desktop_windows_outlined,
      Icons.auto_stories_outlined,
      Icons.mail_outline,
    ];
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Stack(
              alignment: Alignment.topCenter,
              children: [
                const Align(alignment: AlignmentDirectional.topStart, child: CloseButton()),
                Column(
                  children: [
                    SizedBox.square(
                      dimension: 72,
                      child: FittedBox(
                        child: PetSprite(pack: widget.pack, anim: widget.pack.animFor(PetStateName.idle), scale: 1),
                      ),
                    ),
                    Text(widget.pack.name, style: Theme.of(context).textTheme.titleLarge),
                    Text(
                      connected ? l.navHostConnected : l.navHostNotConnected,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ],
            ),
            Padding(
              padding: const EdgeInsets.all(16),
              child: Material(
                color: colors.surfaceContainerLow,
                shape: const StadiumBorder(),
                child: Row(
                  children: [
                    for (var i = 0; i < icons.length; i++)
                      Expanded(
                        child: IconButton(
                          tooltip: labels[i],
                          isSelected: tab == i,
                          style: IconButton.styleFrom(backgroundColor: tab == i ? colors.secondaryContainer : null),
                          onPressed: () => setState(() => tab = i),
                          icon: i == 4
                              ? Badge(
                                  isLabelVisible: ref.watch(
                                    hostInboxProvider.select((items) => items.any((e) => e.unread)),
                                  ),
                                  child: Icon(icons[i], size: 21),
                                )
                              : Icon(icons[i], size: 21),
                        ),
                      ),
                  ],
                ),
              ),
            ),
            Expanded(
              child: switch (tab) {
                1 => const CompanionTasksPage(allSessions: true),
                3 => ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    for (final entry in [
                      (Icons.person_outline, l.companionMenuPersona, const CompanionPersonaPage()),
                      (Icons.favorite_outline, l.companionMemoryTitle, const PrivateMemoryPage()),
                    ])
                      Card(
                        child: ListTile(
                          leading: Icon(entry.$1),
                          title: Text(entry.$2),
                          trailing: const Icon(Icons.chevron_right),
                          onTap: () => push(entry.$3),
                        ),
                      ),
                  ],
                ),
                4 => const PetInboxPage(),
                _ => AssignedSessions(key: ValueKey(tab), files: tab == 2),
              },
            ),
          ],
        ),
      ),
    );
  }
}

class AssignedSessions extends ConsumerWidget {
  const AssignedSessions({super.key, this.files = false});
  final bool files;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scope = ref.watch(drawerScopeProvider);
    final origins = ref.watch(workSessionOriginsProvider);
    if (scope == null) return const Center(child: CircularProgressIndicator());
    final tasks = scope.sessions
        .where((s) => resolveWorkSessionOrigin(s, origins).source == WorkSessionSource.zhiyao)
        .toList();
    if (tasks.isEmpty) return Center(child: Text(context.l10n.workSourceNone));
    return ListView.builder(
      itemCount: tasks.length,
      itemBuilder: (context, i) {
        final s = tasks[i];
        return ListTile(
          key: ValueKey('assigned-${s.sessionId}'),
          leading: Icon(files ? Icons.folder_outlined : Icons.forum_outlined),
          title: Text(sessionTitle(s)),
          trailing: const Icon(Icons.chevron_right),
          onTap: scope.readOnly
              ? null
              : () {
                  if (files) {
                    Navigator.of(context).push(WorkspaceFilesPage.route(s.sessionId));
                    return;
                  }
                  openMuseWork(ref, s.sessionId);
                  Navigator.of(context).pop();
                },
        );
      },
    );
  }
}
