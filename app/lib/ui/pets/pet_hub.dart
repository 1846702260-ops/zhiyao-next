import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../pets/pet_pack.dart';
import '../../pets/pet_state.dart';
import '../../state/connection_state.dart';
import '../../state/drawer_view_state.dart';
import '../../state/work_session_source_state.dart';
import '../../state/hosts_state.dart';
import 'pet_hub_tabs.dart';
import 'pet_hub_identity_home.dart';
import '../companion/muse_tasks.dart';
import '../files/files_page.dart';
import '../shell/sessions_drawer.dart' show sessionTitle;
import 'pet_sprite.dart';

// Observe the real mux lifecycle. On loss, retire the visible owner panel
// immediately, even if the enclosing HostConnection object is still cached.
final _petHubMuxState = StreamProvider.autoDispose.family<DshConnectionState, DshClient>((ref, client) async* {
  yield client.mux.state;
  yield* client.mux.states;
});

class PetHub extends ConsumerStatefulWidget {
  const PetHub({super.key, required this.pack});
  final PetPack pack;
  @override
  ConsumerState<PetHub> createState() => _PetHubState();
}

class _PetHubState extends ConsumerState<PetHub> {
  int tab = 0;
  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final connection = ref.watch(activeConnectionProvider).asData?.value;
    final host = ref.watch(activeHostProvider);
    final client = connection?.client;
    final ready =
        client != null &&
        (ref.watch(_petHubMuxState(client)).asData?.value ?? client.mux.state) == DshConnectionState.connected &&
        client.mux.generation != null;
    final labels = [
      ht('活动', 'Activity'),
      ht('审批', 'Approvals'),
      ht('电脑', 'Computer'),
      ht('日程', 'Schedule'),
      ht('身份', 'Identity'),
    ];
    const icons = [
      Icons.format_list_bulleted,
      Icons.verified_user_outlined,
      Icons.desktop_windows_outlined,
      Icons.schedule,
      Icons.fingerprint,
    ];
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            SizedBox(
              key: const ValueKey('pet-hub-header'),
              // A single shared header survives all tabs (including Identity).
              // Scale its two text rows together, not according to the active tab.
              height: 76 + MediaQuery.textScalerOf(context).scale(46),
              child: Stack(
                alignment: Alignment.topCenter,
                children: [
                  const Align(alignment: AlignmentDirectional.topStart, child: CloseButton()),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 46),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        SizedBox.square(
                          dimension: 60,
                          child: FittedBox(
                            child: PetSprite(pack: widget.pack, anim: widget.pack.animFor(PetStateName.idle), scale: 1),
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          widget.pack.name,
                          style: Theme.of(context).textTheme.titleLarge,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        Text(
                          !ready ? l.navHostNotConnected : connection!.label,
                          style: Theme.of(context).textTheme.bodySmall,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 5),
              child: Material(
                key: const ValueKey('pet-hub-tab-strip'),
                color: colors.surfaceContainerLow,
                borderRadius: BorderRadius.circular(22),
                child: Row(
                  children: [
                    for (var i = 0; i < icons.length; i++)
                      Expanded(
                        child: Semantics(
                          selected: tab == i,
                          button: true,
                          child: Tooltip(
                            message: labels[i],
                            child: InkWell(
                              key: ValueKey('pet-hub-tab-$i'),
                              borderRadius: BorderRadius.circular(20),
                              onTap: () => setState(() => tab = i),
                              child: Container(
                                constraints: const BoxConstraints(minHeight: 58),
                                margin: const EdgeInsets.all(3),
                                padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
                                decoration: BoxDecoration(
                                  color: tab == i ? colors.secondaryContainer : null,
                                  borderRadius: BorderRadius.circular(18),
                                ),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(
                                      icons[i],
                                      size: 22,
                                      color: tab == i ? colors.onSecondaryContainer : colors.onSurfaceVariant,
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      labels[i],
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                                        color: tab == i ? colors.onSecondaryContainer : colors.onSurfaceVariant,
                                      ),
                                    ),
                                  ],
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
            Expanded(
              child: !ready
                  ? ListView(
                      children: [
                        HubMessage(
                          ht('请先连接宿主。离线时不显示旧数据为当前状态。', 'Connect to the Host first. Cached data is not shown as live.'),
                          icon: Icons.cloud_off,
                        ),
                      ],
                    )
                  : KeyedSubtree(
                      key: ValueKey((host, client, tab)),
                      child: switch (tab) {
                        1 => HubApprovalsTab(client: client, boundHost: host),
                        2 => HubComputerTab(client: client, boundHost: host),
                        3 => HubScheduleTab(client: client, boundHost: host),
                        4 => HubIdentityTab(client: client, boundHost: host, availablePack: widget.pack),
                        _ => HubActivityTab(client: client, boundHost: host),
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Legacy drawer helper retained for callers outside the owner dashboard.
/// The five-column PetHub never uses this workspace-filtered projection.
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
