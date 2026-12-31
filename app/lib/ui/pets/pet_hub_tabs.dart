import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../state/features_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/work_session_source_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../../feel/feel.dart';
import '../companion/browser_viewer.dart';
import '../companion/browser_preview.dart';
import '../companion/browser_tasks_api.dart';
import '../chat/widgets/owner_memory_approval.dart';
import '../companion/muse_tasks.dart';
import '../companion/muse_owner_intent.dart';
import '../features/schedules_page.dart';
import '../home/feed_settings.dart';
import '../home/growth_chat.dart';
import 'pet_hub_data.dart';
import 'pet_hub_activity_detail.dart';

String ht(String zh, String en) => AppLocale.isEnglish ? en : zh;
String hubWhen(DateTime? time) {
  if (time == null || time.millisecondsSinceEpoch <= 0) return '—';
  final t = time.toLocal();
  String two(int x) => x.toString().padLeft(2, '0');
  return '${t.month}/${t.day} ${two(t.hour)}:${two(t.minute)}';
}

String hubActivitySource(HubActivitySource source) => switch (source) {
  HubActivitySource.assigned => ht('知遥交办', 'Assigned by ZhiYao'),
  HubActivitySource.attached => ht('知遥交办 · 既有会话', 'Assigned · existing session'),
  HubActivitySource.owner => ht('主人手动', 'Owner-created'),
  HubActivitySource.chat => ht('聊天会话', 'Chat session'),
  HubActivitySource.autonomous => ht('自主任务', 'Autonomous task'),
  HubActivitySource.nativeWorkflow => ht('原生子Agent', 'Native sub-agent'),
  HubActivitySource.unknown => ht('来源未核实', 'Origin unverified'),
};
String hubTaskStatus(MuseTask task) {
  if (task.admissionLabel(!AppLocale.isEnglish) case final label?) return label;
  if (task.outcome == 'unavailable') return ht('状态未核实', 'Status unverified');
  if (task.controlState == 'stopped') return ht('已停止', 'Stopped');
  if (task.isNativeWorkflow) {
    return switch (task.status) {
      MuseTaskStatus.pending => ht('等待调度', 'Queued'),
      MuseTaskStatus.running => task.nativeRunning == true ? ht('执行中', 'Running')
        : ht('执行状态待核实', 'Execution state unverified'),
      MuseTaskStatus.waitingApproval => ht('待原生审批', 'Native approval needed'),
      MuseTaskStatus.completed => ht('原生执行结束 · 成果未另行核验', 'Native execution ended · result not separately verified'),
      MuseTaskStatus.failed => ht('未完成', 'Failed'),
    };
  }
  return switch (task.status) {
    MuseTaskStatus.pending => ht('等待执行', 'Pending'),
    MuseTaskStatus.running => task.nativeRunning == true
        ? ht('进行中', 'Running') : ht('执行状态待核实', 'Execution state unverified'),
    MuseTaskStatus.waitingApproval => ht('待审批', 'Approval needed'),
    MuseTaskStatus.completed =>
      task.receipt?.verified == true ? ht('已核验完成', 'Verified complete') : ht('执行结束 · 待核验', 'Finished · unverified'),
    MuseTaskStatus.failed => ht('未完成', 'Failed'),
  };
}

/// The UI makes admission and outcome distinct. A native intent is not a
/// Work task, and a proposal is not a grant. The only action is to return to
/// the original Chat; ordinary native approvals still use their existing UI.
String hubIntentStatus(MuseOwnerIntent intent, DateTime now) => switch (intent.phase) {
  MuseIntentPhase.proposed => intent.pendingAt(now)
    ? ht('待主人确认', 'Awaiting owner confirmation')
    : ht('确认时效待核实', 'Confirmation expiry unverified'),
  MuseIntentPhase.submitting => ht('提交中 · 未确认受理', 'Submitting · acceptance unverified'),
  MuseIntentPhase.accepted => ht('宿主已受理 · 非完成', 'Host admitted · not complete'),
  MuseIntentPhase.completed => ht('宿主记录完成', 'Host recorded complete'),
  MuseIntentPhase.rejected => ht('未受理', 'Not admitted'),
  MuseIntentPhase.unknown => ht('结果待核实 · 未确认受理', 'Outcome unverified · admission unconfirmed'),
  MuseIntentPhase.revoked => intent.code == 'intent_expired'
    ? ht('确认已过期', 'Confirmation expired') : ht('已撤销／已失效', 'Revoked / superseded'),
  MuseIntentPhase.failed => ht('执行失败', 'Execution failed'),
};

class HubIntentCard extends StatelessWidget {
  const HubIntentCard({super.key, required this.intent, required this.now,
    this.onOriginalChat, this.approval = false});
  final MuseOwnerIntent intent;
  final DateTime now;
  final VoidCallback? onOriginalChat;
  final bool approval;
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), color = theme.colorScheme;
    final pending = approval && intent.pendingAt(now);
    final (tone, glyph) = switch (intent.phase) {
      MuseIntentPhase.proposed when pending => (theme.brightness == Brightness.dark
        ? const Color(0xffffba63) : const Color(0xff995100), Icons.pending_actions_outlined),
      MuseIntentPhase.rejected || MuseIntentPhase.failed => (color.error, Icons.error_outline),
      MuseIntentPhase.completed => (theme.brightness == Brightness.dark
        ? const Color(0xff95d9a8) : const Color(0xff187538), Icons.check_circle_outline),
      MuseIntentPhase.accepted || MuseIntentPhase.submitting => (color.primary, Icons.schedule_outlined),
      _ => (color.onSurfaceVariant, Icons.help_outline),
    };
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      child: Padding(
        key: ValueKey('pet-hub-intent-${intent.id}'),
        padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children:[
          Padding(padding: const EdgeInsets.only(top: 3), child: Icon(glyph, color:tone,size:20)),
          const SizedBox(width:10),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children:[
            Text(hubSafeText(intent.label), style:theme.textTheme.titleSmall,
              maxLines:3,overflow:TextOverflow.ellipsis),
            const SizedBox(height:4),
            Text(hubIntentStatus(intent,now),style:theme.textTheme.bodySmall?.copyWith(color:tone)),
            if(pending) ...[
              const SizedBox(height:5),
              Text(ht('在原聊天自然确认，不代你授权。',
                'Confirm naturally in the original Chat; no grant here.'),style:theme.textTheme.bodySmall),
            ],
          ])),
          if(onOriginalChat != null)
            IconButton(key:ValueKey('pet-hub-intent-chat-${intent.id}'),
              onPressed:onOriginalChat,
              tooltip:ht('打开原聊天','Open original Chat'),
              icon:const Icon(Icons.chat_bubble_outline,size:20)),
        ]),
      ),
    );
  }
}

/// Shared actual Activity row: state is pulled from the existing task/session
/// record, not a model claim. Tap keeps the existing read-only detail route.
class HubActivityCard extends StatelessWidget {
  const HubActivityCard({super.key, required this.row, this.onTap, this.current = true});
  final HubActivityRow row;
  final VoidCallback? onTap;
  final bool current;
  @override
  Widget build(BuildContext context) {
    final task = row.task;
    final colors = Theme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final (icon, tint) = switch (task) {
      _ when !current => (Icons.help_outline, colors.onSurfaceVariant),
      null when row.source == HubActivitySource.chat => (Icons.chat_bubble_outline, colors.onSurfaceVariant),
      null => (Icons.work_outline, colors.onSurfaceVariant),
      MuseTask t when t.admissionUnconfirmed || t.executionStateUnverified =>
        (Icons.help_outline, colors.onSurfaceVariant),
      MuseTask t when t.admissionRejected || t.status == MuseTaskStatus.failed =>
        (Icons.error_outline, colors.error),
      MuseTask t when t.admissionPreparing => (Icons.pending_actions_outlined, colors.primary),
      MuseTask t when t.pendingApproval || t.status == MuseTaskStatus.waitingApproval =>
        (Icons.pending_actions_outlined, dark ? const Color(0xffffba63) : const Color(0xff995100)),
      MuseTask t when t.status == MuseTaskStatus.completed && t.receipt?.verified == true =>
        (Icons.check_circle_outline, dark ? const Color(0xff95d9a8) : const Color(0xff187538)),
      MuseTask t when t.status == MuseTaskStatus.completed =>
        (Icons.fact_check_outlined, colors.onSurfaceVariant),
      MuseTask t when t.nativeRunning == true => (Icons.timelapse, colors.primary),
      _ => (Icons.schedule, colors.onSurfaceVariant),
    };
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      child: ListTile(
        key: ValueKey(task == null ? 'activity-session-${row.session!.sessionId}' : 'activity-task-${task.taskId}'),
        leading: Icon(icon, color: tint),
        title: Text(row.title.isEmpty ? ht('未命名会话', 'Untitled session') : hubSafeText(row.title),
          maxLines: 2, overflow: TextOverflow.ellipsis),
        subtitle: Text('${hubActivitySource(row.source)} · ${!current
          ? ht('上次记录 · 当前状态待核实','Last recorded · current state unverified')
          : task == null ? (row.session!.running ? ht('进行中', 'Running') : ht('非运行中', 'Not running')) : hubTaskStatus(task)}\n${hubWhen(row.when)}'),
        trailing: onTap == null ? null : const Icon(Icons.chevron_right), onTap: onTap,
      ),
    );
  }
}

class HubSectionTitle extends StatelessWidget {
  const HubSectionTitle(this.title, this.subtitle, {super.key, this.action});
  final String title, subtitle;
  final Widget? action;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 3),
              Text(subtitle, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
        ?action,
      ],
    ),
  );
}

class HubMessage extends StatelessWidget {
  const HubMessage(this.text, {super.key, this.icon = Icons.info_outline, this.retry, this.error = false});
  final String text;
  final IconData icon;
  final VoidCallback? retry;
  final bool error;
  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 5),
      color: error ? c.errorContainer : c.surfaceContainerLow,
      child: Padding(
        padding: const EdgeInsets.all(13),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(icon, size: 20, color: error ? c.onErrorContainer : c.onSurfaceVariant),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(text, style: TextStyle(color: error ? c.onErrorContainer : c.onSurfaceVariant)),
                ),
              ],
            ),
            if (retry != null)
              Align(
                alignment: AlignmentDirectional.centerEnd,
                child: TextButton(onPressed: retry, child: Text(ht('重试', 'Retry'))),
              ),
          ],
        ),
      ),
    );
  }
}

/// A real initial read owns these placeholders. Static, theme-aware skeletons
/// have the same outline as a loaded card and never imply success or emptiness.
class HubSkeletonCard extends StatelessWidget {
  const HubSkeletonCard({super.key, this.identity = false});
  final bool identity;
  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final fill = cs.surfaceContainerHighest;
    Widget line(double width, double height) => Container(
      width: width,
      height: height,
      decoration: BoxDecoration(color: fill, borderRadius: BorderRadius.circular(6)),
    );
    return Semantics(
      label: ht('正在读取宿主', 'Reading Host'),
      excludeSemantics: true,
      child: Card(
        margin: EdgeInsets.symmetric(horizontal: identity ? 0 : 16, vertical: 4),
        color: cs.surfaceContainerLow,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              Container(
                width: identity ? 58 : 34,
                height: identity ? 58 : 34,
                decoration: BoxDecoration(color: fill, borderRadius: BorderRadius.circular(13)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    FractionallySizedBox(widthFactor: .8, child: line(double.infinity, 13)),
                    const SizedBox(height: 10),
                    FractionallySizedBox(widthFactor: .56, child: line(double.infinity, 9)),
                  ],
                ),
              ),
              const SizedBox(width: 15),
              line(22, 9),
            ],
          ),
        ),
      ),
    );
  }
}

Widget hubLoading() => const Column(
  key: ValueKey('pet-hub-skeleton'),
  children: [HubSkeletonCard(), HubSkeletonCard(), HubSkeletonCard()],
);

Widget hubRefreshProgress(bool busy) => SizedBox(height: 2, child: busy ? const LinearProgressIndicator() : null);
Widget hubRefresh(VoidCallback? onPressed) => IconButton(
  key: const ValueKey('pet-hub-refresh'),
  onPressed: onPressed,
  tooltip: ht('刷新宿主', 'Refresh Host'),
  icon: const Icon(Icons.refresh),
);

/// A child route's reads and writes must never cross a Host or ready generation.
/// The parent keys each tab on its active Host client; this second fence also
/// protects retained routes, asynchronous dialogs and the browser viewer.
final _hubSheetMux = StreamProvider.autoDispose.family<DshConnectionState, DshClient>((ref, client) async* {
  yield client.mux.state;
  yield* client.mux.states;
});

/// A retained bottom sheet belongs to the exact Host and Mux generation it
/// was opened for, even if the tab behind it is replaced during reconnect.
class _HubScopeSheet extends ConsumerWidget {
  const _HubScopeSheet({required this.client, required this.host, required this.generation, required this.child});
  final DshClient client;
  final HostRef host;
  final MuxGeneration? generation;
  final Widget child;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ref.watch(activeConnectionProvider).asData?.value?.client;
    final selected = ref.watch(activeHostProvider);
    final state = ref.watch(_hubSheetMux(client)).asData?.value ?? client.mux.state;
    if (selected != host ||
        !identical(c, client) ||
        state != DshConnectionState.connected ||
        generation == null ||
        !identical(client.mux.generation, generation)) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 16),
        child: HubMessage(ht('宿主连接已变化，记录已隐藏。', 'Host connection changed; records are hidden.'), error: true),
      );
    }
    return child;
  }
}

abstract class HubHostTab extends ConsumerStatefulWidget {
  const HubHostTab({super.key, required this.client, required this.boundHost});
  final DshClient client;
  final HostRef boundHost;
}

abstract class HubHostState<T extends HubHostTab> extends ConsumerState<T> {
  late final api = PetHubHost(widget.client);
  DshClient get client => widget.client;
  MuxGeneration? get generation => client.mux.generation;
  bool hostCurrent() =>
      mounted &&
      ref.read(activeHostProvider) == widget.boundHost &&
      identical(ref.read(activeConnectionProvider).asData?.value?.client, client);
  bool current(MuxGeneration? g) => hostCurrent() && g != null && identical(generation, g);
  void notice(String text) {
    if (mounted) ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> push(Widget page) async {
    if (!hostCurrent()) return;
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => page));
  }

  void openSession(String id, {bool chat = false, String? taskId, String? workId}) {
    if (!hostCurrent()) return;
    if (chat) {
      ref
          .read(museChatOpenProvider.notifier)
          .open(
            MuseChatOpenRequest(
              hostKey: workSessionHostKey(widget.boundHost),
              chatSessionId: id,
              taskId: taskId,
              workSessionId: workId,
            ),
          );
      ref.read(homeTabProvider.notifier).select(HomeTab.companion);
    } else {
      openMuseWork(ref, id);
    }
    Navigator.of(context).pop();
  }
}

class HubActivityTab extends HubHostTab {
  const HubActivityTab({super.key, required super.client, required super.boundHost});
  @override
  ConsumerState<HubActivityTab> createState() => _ActivityState();
}

class _ActivityState extends HubHostState<HubActivityTab> {
  HubRead<List<MuseTask>>? tasks;
  String? workflowCoverage;
  bool get workflowUncertain=>workflowCoverage=='unknown'||workflowCoverage=='bounded';
  HubRead<List<SessionSummary>>? sessions;
  HubRead<MuseOwnerIntentSnapshot?>? intents;
  bool busy = false;
  int filter = 0;
  int show = 30;
  StreamSubscription<HostEvent>? subscription;
  Timer? timer;
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
    // Refresh only current visible activity, not every tab or every event.
    timer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (ModalRoute.of(context)?.isCurrent == true) unawaited(refresh());
    });
    subscription = client.hostEvents.where((e) => e is HostReadyEvent).listen((_) => unawaited(refresh()));
  }

  @override
  void dispose() {
    timer?.cancel();
    unawaited(subscription?.cancel());
    super.dispose();
  }

  Future<void> refresh() async {
    if (busy || !hostCurrent()) return;
    setState(() => busy = true);
    final g = generation;
    final t = HubRead.capture(api.taskSnapshot);
    final s = HubRead.capture(api.sessions);
    final i = HubRead.capture(api.ownerIntents);
    final results = (await t, await s);
    if (!mounted) return;
    setState(() {
      // A reconnect can finish the first RPC; only accept data when the
      // connection is actually current. Never leave stale rows to imply live.
      if (!hostCurrent() || generation == null || (g != null && !identical(g, generation))) {
        tasks = const HubRead(null, failed: true);
        if(workflowCoverage!=null) workflowCoverage='unknown';
        sessions = const HubRead(null, failed: true);
        intents = const HubRead(null, failed: true);
      } else {
        if(results.$1.failed) {
          // Retain ordinary old rows with the existing failure notice, but
          // don't present stale native workflow states as current activity.
          tasks=HubRead(tasks?.value?.where((t)=>!t.isNativeWorkflow).toList(),failed:true);
          if(workflowCoverage!=null)workflowCoverage='unknown';
        } else {
          final snapshot=results.$1.value;
          tasks=HubRead(snapshot?.tasks);
          workflowCoverage=snapshot?.nativeWorkflowCoverage ??
              (snapshot?.tasks.any((t)=>t.isNativeWorkflow)==true ? 'unknown' : null);
        }
        sessions = results.$2.failed ? HubRead(sessions?.value, failed: true) : results.$2;
      }
    });
    final intentResult = await i;
    if (!mounted) return;
    setState(() {
      busy = false;
      // Do not show an earlier admission as currently valid after reconnect.
      intents = current(g) ? intentResult : const HubRead(null, failed: true);
    });
  }

  Future<void> detail(HubActivityRow row) async {
    final g = generation;
    if (!current(g)) return;
    // Every activity, including plain session records, opens here read-only.
    // Navigation is a separate explicit action after the owner sees the content.
    final selected = await showModalBottomSheet<HubActivityAction>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => HubActivityDetail(row: row, client: client, boundHost: widget.boundHost, ownerGeneration: g!),
    );
    if (!current(g) || selected == null) return;
    openSession(selected.sessionId, chat: selected.chat, taskId: selected.taskId, workId: selected.workId);
  }

  @override
  Widget build(BuildContext context) {
    final origins = ref.watch(workSessionOriginsProvider);
    final rows = buildHubActivity(tasks?.value ?? [], sessions?.value ?? [], origins);
    final now = DateTime.now();
    final intentSnapshot = intents?.value;
    final intentRows = hubIntentRows(intentSnapshot, tasks?.value ?? [], approvals: false, now: now);
    final filtered = rows
        .where(
          (r) => switch (filter) {
            1 => r.task != null || r.source == HubActivitySource.assigned || r.source == HubActivitySource.autonomous,
            2 => r.source == HubActivitySource.owner,
            _ => true,
          },
        )
        .toList();
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ht('活动记录', 'Activity'),
          ht('当前宿主 · 不受工作区或抽屉过滤', 'Current Host · all workspaces'),
          action: hubRefresh(busy ? null : refresh),
        ),
        hubRefreshProgress(busy),
        if (tasks == null && sessions == null)
          hubLoading()
        else ...[
          if (tasks?.failed == true)
            HubMessage(
              ht('主控任务索引读取失败。仅列出实际取到的会话，任务数量未知。', 'Task index unavailable. Only retrieved sessions are shown.'),
              error: true,
              retry: refresh,
            ),
          if (workflowUncertain) HubMessage(ht('原生子任务索引覆盖待核实，以下仅为已读取记录。','Native workflow coverage unverified; showing retrieved records only.')),
          if (sessions?.failed == true)
            HubMessage(
              ht('会话目录读取失败。索引记录仍可查看，关联会话暂未核实。', 'Session directory unavailable. Task links are not verified.'),
              error: true,
              retry: refresh,
            ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Wrap(
              spacing: 8,
              children: [
                for (final item in [(0, ht('全部', 'All')), (1, ht('知遥任务', 'Assigned')), (2, ht('主人手动', 'Owner'))])
                  ChoiceChip(
                    label: Text(item.$2),
                    selected: filter == item.$1,
                    onSelected: (_) => setState(() {
                      filter = item.$1;
                      show = 30;
                    }),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 6),
            child: Text(
              tasks?.failed == true || sessions?.failed == true
                  ? ht('刷新未完整 · ${filtered.length} 条已读取活动', 'Refresh partial · ${filtered.length} retrieved activities')
                  : tasks?.value != null
                  ? ht(
                      '${tasks!.value!.length} 条主控索引（最近最多 50 条） · ${filtered.length} 条活动',
                      '${tasks!.value!.length} indexed tasks (latest 50) · ${filtered.length} activities',
                    )
                  : ht('主控索引数量未核实 · ${filtered.length} 条已读活动', 'Task count unverified · ${filtered.length} retrieved'),
              style: Theme.of(context).textTheme.labelMedium,
            ),
          ),
          if (filter == 0) ...[
            if (intentSnapshot?.coverage == 'bounded' && intentRows.isNotEmpty)
              HubMessage(ht('主聊天处理记录仅显示已读取范围。', 'Only retrieved Chat admission records are shown.')),
            if (intentRows.isNotEmpty) ...[
              HubSectionTitle(ht('主聊天处理记录', 'Chat admission history'),
                ht('未关联实际任务的动作状态 · 不是任务数量', 'Actions without a linked task · not task count')),
              for (final intent in intentRows)
                HubIntentCard(intent: intent, now: now,
                  onOriginalChat: () => openSession(intentSnapshot!.sessionId, chat: true)),
            ],
          ],
          if (!workflowUncertain && filtered.isEmpty && (filter != 0 || intentRows.isEmpty) &&
              tasks?.failed != true && sessions?.failed != true &&
              (filter != 0 || intentSnapshot?.coverage == 'complete'))
            HubMessage(ht('暂无符合此筛选的活动。', 'No matching activity.'), icon: Icons.history),
          for (final row in filtered.take(show))
            HubActivityCard(row: row, onTap: () => unawaited(detail(row)),
              current: row.task == null ? sessions?.failed != true : tasks?.failed != true),
          if (filtered.length > show)
            TextButton(onPressed: () => setState(() => show += 30), child: Text(ht('加载更多活动', 'Show older activity'))),
          if (filter == 0 && intents != null &&
              (intents?.failed == true || intentSnapshot == null || intentSnapshot.coverage == 'unknown'))
            HubMessage(ht('主聊天处理记录待核实，不能判断是否还有其他活动。',
              'Chat admission history is unverified; additional activity may exist.'), retry: refresh),
          if (filter == 0 && intentSnapshot?.coverage == 'bounded' && intentRows.isEmpty)
            HubMessage(ht('主聊天处理记录仅显示已读取范围。', 'Only retrieved Chat admission records are shown.')),

        ],
      ],
    );
  }
}

class HubApprovalsTab extends HubHostTab {
  const HubApprovalsTab({super.key, required super.client, required super.boundHost});
  @override
  ConsumerState<HubApprovalsTab> createState() => _ApprovalsState();
}

/// One native approval window per session. Page cursors count all native
/// events, not just approvals, and failures retain the already verified rows.
class _ApprovalWindow {
  _ApprovalWindow(this.page, this.events, {this.failed = false});
  final HubApprovalPage? page;
  final List<SessionLogEvent> events;
  final bool failed;
}

/// A cancelled waterfall may precede its durable decision event. Recheck
/// that exact session and call a bounded number of times; never infer an
/// allow/reject from the disappearance of a pending card.
class _ResolutionProbe {
  _ResolutionProbe(this.request, this.approvalId);
  final ApprovalRequest request;
  final String? approvalId;
  int remaining = 3;

  bool verified(List<SessionLogEvent> events) {
    if (approvalId != null) {
      return events.whereType<ApprovalDecidedEvent>().any((e) => e.approvalId == approvalId);
    }
    final callId = request.callId;
    if (callId == null) {
      return events.whereType<ApprovalDecidedEvent>().any((e) => e.approvalId == request.eventId);
    }
    return hubApprovalHistory(request.sessionId, events).any((r) =>
        r.asked?.callId == callId && r.asked?.toolName == request.toolName);
  }
}

class _ApprovalsState extends HubHostState<HubApprovalsTab> with WidgetsBindingObserver {
  final windows = <String, _ApprovalWindow>{};
  List<HubApprovalRecord> _historyCache = const [];
  bool _historyDirty = true;
  final sessionRows = <String, SessionSummary>{};
  List<MuseTask> indexedTasks = [];
  int limit = 6;
  bool busy = false, loaded = false, directoryFailed = false, indexFailed = false;
  String? responding;
  bool paging = false;
  String? lastPaged;
  StreamSubscription<HostEvent>? events;
  StreamSubscription<DshConnectionState>? states;
  Timer? refreshTimer, resolutionTimer, intentTimer, expiryTimer;
  MuxGeneration? loadedGeneration;
  HubRead<MuseOwnerIntentSnapshot?>? intentRead;

  final _dirtySessions = <String>{};
  final _pendingByEvent = <String, ApprovalRequest>{};
  final _resolutions = <String, _ResolutionProbe>{};
  final _removed = <String>{};
  bool _fullQueued = false, _olderQueued = false, _directoryQueued = false, _intentQueued = false;
  bool _foreground = true, _routeVisible = false, _visible = false;
  int _visibilityEpoch = 0, _directoryEpoch = 0;
  Future<void>? _draining;
  Object? _drainOwner, _pagingOwner;
  DshHttpAbort? _drainAbort, _pagingAbort;

  // A late HTTP response must not hold the next visibility/Mux generation's
  // refresh lock. Abort our owned bounded GETs; other already-issued native
  // RPCs are ignored on return and never acquire the new scope.
  void _retireReads() {
    _drainAbort?.abort();
    _pagingAbort?.abort();
    _drainAbort = _pagingAbort = null;
    _drainOwner = _pagingOwner = null;
    _draining = null;
    busy = paging = false;
  }

  List<ApprovalRequest> get pending => generation == null || !hostCurrent()
      ? []
      : client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().map((e) => e.request).toList();

  bool get _canRead => _visible && hostCurrent() && generation != null;
  bool _valid(MuxGeneration? g, int epoch) => _canRead && current(g) && epoch == _visibilityEpoch;
  bool get _queued => _fullQueued || _olderQueued || _directoryQueued || _intentQueued || _dirtySessions.isNotEmpty;

  @override
  void initState() {
    super.initState();
    _foreground = (WidgetsBinding.instance.lifecycleState ?? AppLifecycleState.resumed) == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
    loadedGeneration = generation;
    for (final request in pending) {
      _pendingByEvent[request.eventId] = request;
    }
    // A queued callback from a retired socket must not dirty the next
    // generation's cache or resurrect a cancelled waterfall.
    events = client.mux.hostEventReceipts
        .where((receipt) => receipt.provenance.current)
        .map((receipt) => receipt.event)
        .listen(_onHostEvent);
    states = client.mux.states.listen((_) {
      if (!mounted) return;
      // The old generation remains in memory only until its UI is retired.
      // A fresh generation needs a complete compensation read.
      _syncGeneration();
      if (_visible) {
        setState(() {});
        if (_canRead) _scheduleRead();
      }
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Depend on the route's current flag so an overlaid page/sheet actually
    // stops scheduled network reads, not just the PetHub tab disposal.
    _routeVisible = ModalRoute.isCurrentOf(context) ?? true;
    _updateVisibility();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _updateVisibility();
  }

  void _updateVisibility() {
    final next = _foreground && _routeVisible;
    if (next == _visible) return;
    _visible = next;
    _visibilityEpoch++;
    _fullQueued = true; // Catch up after being hidden; never trust old emptiness.
    if (!next) {
      _retireReads();
      refreshTimer?.cancel();
      refreshTimer = null;
      intentTimer?.cancel();
      intentTimer = null;
      resolutionTimer?.cancel();
      resolutionTimer = null;
      expiryTimer?.cancel();
      expiryTimer = null;
      return;
    }
    // Only the canonical owner confirmation snapshot is polled during idle.
    // No directory, task index or native history scans on the periodic tick.
    intentTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (!_canRead) return;
      _intentQueued = true;
      unawaited(_drain());
    });
    // didChangeDependencies can run while the parent is building.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_canRead) unawaited(_drain());
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _retireReads();
    refreshTimer?.cancel();
    resolutionTimer?.cancel();
    intentTimer?.cancel();
    expiryTimer?.cancel();
    unawaited(events?.cancel());
    unawaited(states?.cancel());
    super.dispose();
  }

  void _scheduleRead() {
    if (!_canRead || refreshTimer != null) return;
    // Coalesce a burst without repeatedly postponing an already queued read.
    refreshTimer = Timer(const Duration(milliseconds: 500), () {
      refreshTimer = null;
      if (_canRead) unawaited(_drain());
    });
  }

  void _syncGeneration() {
    final g = generation;
    if (identical(loadedGeneration, g)) return;
    _retireReads();
    loadedGeneration = g;
    loaded = false;
    windows.clear();
    _historyCache = const [];
    _historyDirty = true;
    lastPaged = null;
    sessionRows.clear();
    indexedTasks = [];
    intentRead = null;
    directoryFailed = indexFailed = false;
    _dirtySessions.clear();
    _resolutions.clear();
    _removed.clear();
    _directoryEpoch++;
    _pendingByEvent
      ..clear()
      ..addEntries(pending.map((p) => MapEntry(p.eventId, p)));
    _fullQueued = true;
    resolutionTimer?.cancel();
    resolutionTimer = null;
    expiryTimer?.cancel();
    expiryTimer = null;
  }

  void _onHostEvent(HostEvent event) {
    if (!mounted || !hostCurrent()) return;
    _syncGeneration();
    switch (event) {
      case HostReadyEvent():
        _fullQueued = true;
        break;
      case ApprovalRequestedEvent(:final request):
        _pendingByEvent[request.eventId] = request;
        _dirtySessions.add(request.sessionId);
        _intentQueued = true;
        // Directory/index metadata is only needed when this is a previously
        // unseen session, not on every approval or periodic poll.
        if (!sessionRows.containsKey(request.sessionId)) _directoryQueued = true;
        break;
      case HostRequestCancelledEvent(:final eventId):
        final request = _pendingByEvent.remove(eventId);
        if (request != null) {
          final asked = hubApprovalContext(request, windows[request.sessionId]?.events ?? []).asked;
          _resolutions[eventId] = _ResolutionProbe(request, asked?.approvalId);
          _dirtySessions.add(request.sessionId);
          _intentQueued = true;
        } else {
          // A question (or another client's already retired waterfall) may
          // disappear. Never invent an approval session from the event id.
          _intentQueued = true;
        }
        break;
      case UserQuestionRequestedEvent():
        _intentQueued = true;
        break;
      case SessionRemovedEvent(:final sessionId):
        _directoryEpoch++;
        _removed.add(sessionId);
        if (windows.remove(sessionId) != null) _historyDirty = true;
        sessionRows.remove(sessionId);
        _resolutions.removeWhere((_, item) => item.request.sessionId == sessionId);
        _dirtySessions.remove(sessionId);
        _directoryQueued = true;
        _intentQueued = true;
        break;
      case SessionAddedEvent(:final summary):
        _directoryEpoch++;
        _removed.remove(summary.sessionId);
        // Native directory evidence is directly available; no history scan.
        sessionRows[summary.sessionId] = summary;
        _directoryQueued = true;
        break;
      default:
        return;
    }
    if (_visible) {
      setState(() {}); // Pending native cards follow the existing mux immediately.
      _scheduleRead();
    }
  }

  List<String> callIds(String sessionId) {
    final all = windows[sessionId]?.events ?? const <SessionLogEvent>[];
    final calls = all.whereType<ToolCallEvent>().toList();
    final unresolved = all.whereType<ApprovalAskedEvent>().where(
      (asked) =>
          asked.callId != null &&
          !calls.any((call) => call.callId == asked.callId && call.name == asked.toolName && call.seq < asked.seq),
    );
    return {
      ...pending.where((p) => p.sessionId == sessionId).map((p) => p.callId).whereType<String>(),
      ..._resolutions.values.where((r) => r.request.sessionId == sessionId).map((r) => r.request.callId).whereType<String>(),
      ...unresolved.map((e) => e.callId).whereType<String>(),
    }.take(30).toList();
  }

  Future<void> refresh({bool olderSessions = false}) {
    if (olderSessions) {
      _olderQueued = true;
    } else {
      _fullQueued = true;
    }
    return _drain();
  }

  Future<void> _refreshAffected(String sessionId) {
    _dirtySessions.add(sessionId);
    _intentQueued = true;
    return _drain();
  }

  Future<void> _drain() {
    if (!mounted || !hostCurrent()) return Future<void>.value();
    _syncGeneration();
    if (_draining case final active?) return active;
    if (!_queued || !_canRead || paging) return Future<void>.value();
    final done = Completer<void>(), runOwner = Object(), abort = DshHttpAbort();
    _draining = done.future;
    _drainOwner = runOwner;
    _drainAbort = abort;
    setState(() => busy = true);
    unawaited(() async {
      try {
        while (identical(_drainOwner,runOwner) && _queued && _canRead && !paging) {
          final full = _fullQueued;
          final olderSessions = _olderQueued;
          final directory = _directoryQueued;
          final owner = _intentQueued;
          final affected = Set<String>.of(_dirtySessions);
          _fullQueued = _olderQueued = _directoryQueued = _intentQueued = false;
          _dirtySessions.clear();
          final g = generation, epoch = _visibilityEpoch;
          await _readBatch(g, epoch, abort, full: full, olderSessions: olderSessions,
            directory: directory, owner: owner, affected: affected);
          if (!identical(_drainOwner,runOwner)) break;
          if (!_valid(g, epoch)) {
            _fullQueued = true;
            break;
          }
        }
      } catch (_) {
        if (identical(_drainOwner,runOwner) && _canRead) {
          setState(() {
            directoryFailed = indexFailed = true;
            intentRead = const HubRead(null, failed: true);
            loaded = true;
          });
        }
      } finally {
        if (identical(_drainOwner,runOwner)) {
          _draining = null;
          _drainOwner = null;
          _drainAbort = null;
          if (mounted) setState(() => busy = false);
          if (_queued && _canRead) scheduleMicrotask(() => unawaited(_drain()));
        }
        done.complete();
      }
    }());
    return done.future;
  }

  Future<void> _readBatch(MuxGeneration? g, int epoch, DshHttpAbort abort, {
    required bool full, required bool olderSessions, required bool directory, required bool owner,
    required Set<String> affected,
  }) async {
    final directoryEpoch = _directoryEpoch;
    final readDirectory = full || olderSessions || directory;
    final readTasks = full || directory;
    // All three independent metadata reads may run together.
    final sessionFuture = readDirectory ? HubRead.capture(api.sessions) : null;
    final taskFuture = readTasks ? HubRead.capture(api.tasks) : null;
    final intentFuture = full || owner ? HubRead.capture(() => api.ownerIntents(abort:abort)) : null;
    final sessionRead = await sessionFuture, taskRead = await taskFuture, ownerRead = await intentFuture;
    if (abort.isAborted || !_valid(g, epoch)) return;

    final nextRows = Map<String, SessionSummary>.of(sessionRows);
    final nextWindows = Map<String, _ApprovalWindow>.of(windows);
    if (sessionRead?.value case final rows?) {
      nextRows
        ..clear()
        ..addEntries(rows.map((s) => MapEntry(s.sessionId, s)));
      nextWindows.removeWhere((id, _) => !nextRows.containsKey(id) && !pending.any((p) => p.sessionId == id));
    }
    final rows = nextRows.values.toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    final wanted = <String>{...pending.map((p) => p.sessionId), ...rows.take(limit).map((s) => s.sessionId)};
    final requested = <String>{
      if (full) ...[
        ...pending.map((p) => p.sessionId),
        ...rows.take(6).map((s) => s.sessionId),
        ...wanted.where((id) => nextWindows[id]?.failed == true),
        ..._resolutions.values.map((r) => r.request.sessionId),
      ],
      if (olderSessions) ...wanted.where((id) => !nextWindows.containsKey(id)),
      ...affected,
    }.where((id) => !_removed.contains(id)).toList();

    // Bound network pressure on the small host and apply all windows together.
    // No serial six-round latency and no rebuilding the page once per response.
    for (var i = 0; i < requested.length; i += 3) {
      if (abort.isAborted || !_valid(g, epoch)) return;
      final group = requested.skip(i).take(3).toList();
      final replies = await Future.wait(group.map((id) =>
          HubRead.capture(() => api.approvalPage(id, callIds: callIds(id),abort:abort))));
      if (abort.isAborted || !_valid(g, epoch)) return;
      for (var j = 0; j < group.length; j++) {
        final id = group[j], previous = nextWindows[id], page = replies[j].value;
        if (_removed.contains(id)) continue;
        if (page == null) {
          nextWindows[id] = _ApprovalWindow(previous?.page, previous?.events ?? [], failed: true);
        } else {
          final combined = combine(previous?.events ?? [], page.events);
          final expanded = previous?.page != null && previous!.events.isNotEmpty &&
              (previous.page!.nextBeforeSeq ?? -1) < (page.nextBeforeSeq ?? -1);
          nextWindows[id] = _ApprovalWindow(expanded ? previous.page : page, combined);
        }
      }
    }
    if (abort.isAborted || !_valid(g, epoch)) return;
    // Directory events during the read may have added a newer session.
    if (sessionRead?.value == null || directoryEpoch != _directoryEpoch) nextRows.addAll(sessionRows);
    for (final id in _removed) {
      nextRows.remove(id);
      nextWindows.remove(id);
    }
    if (sessionRead?.value != null && directoryEpoch == _directoryEpoch) {
      // The current complete directory has confirmed those removals.
      _removed.removeWhere((id) => !sessionRead!.value!.any((row) => row.sessionId == id));
    }
    // Cancellation is not a verified decision. If journal evidence hasn't
    // arrived, request related callIds and retry only this session, bounded.
    var later = false;
    for (final entry in _resolutions.entries.toList()) {
      final r = entry.value, id = r.request.sessionId;
      if (!requested.contains(id)) continue;
      final window = nextWindows[id];
      if (window != null && r.verified(window.events)) {
        _resolutions.remove(entry.key);
      } else {
        r.remaining--;
        if (r.remaining > 0) {
          later = true;
        } else {
          _resolutions.remove(entry.key);
          nextWindows[id] = _ApprovalWindow(window?.page, window?.events ?? [], failed: true);
        }
      }
    }

    setState(() {
      // The periodic owner-intent-only path reuses the immutable native
      // history projection instead of sorting every previously loaded page.
      final historyChanged = windows.length != nextWindows.length ||
          nextWindows.entries.any((e) => !identical(windows[e.key], e.value));
      if (historyChanged) {
        windows
          ..clear()
          ..addAll(nextWindows);
        _historyDirty = true;
      }
      sessionRows
        ..clear()
        ..addAll(nextRows);
      if (sessionRead != null) directoryFailed = sessionRead.failed;
      if (taskRead != null) {
        indexFailed = taskRead.failed;
        if (taskRead.value case final tasks?) indexedTasks = tasks;
      }
      if (ownerRead != null) intentRead = ownerRead;
      loaded = true;
    });
    _scheduleExpiry();
    if (later && resolutionTimer == null) {
      resolutionTimer = Timer(const Duration(milliseconds: 850), () {
        resolutionTimer = null;
        if (!_canRead) return;
        _dirtySessions.addAll(_resolutions.values.map((r) => r.request.sessionId));
        unawaited(_drain());
      });
    }
  }

  void _scheduleExpiry() {
    expiryTimer?.cancel();
    expiryTimer = null;
    if (!_canRead) return;
    final now = DateTime.now();
    final expiries = hubIntentRows(intentRead?.value, indexedTasks, approvals: true, now: now)
        .map((r) => r.expiresAt!).toList()..sort();
    if (expiries.isEmpty) return;
    expiryTimer = Timer(expiries.first.difference(now), () {
      expiryTimer = null;
      if (!_canRead) return;
      setState(() {}); // Hide the locally expired proposal immediately.
      _intentQueued = true;
      unawaited(_drain());
    });
  }

  List<SessionLogEvent> combine(List<SessionLogEvent> old, List<SessionLogEvent> fresh) =>
      ({for (final e in old) e.seq: e, for (final e in fresh) e.seq: e}.values.toList()
        ..sort((a, b) => a.seq.compareTo(b.seq)));

  bool canPage(_ApprovalWindow window) => window.page?.hasMore == true && window.page?.nextBeforeSeq != null;

  Future<void> older(String id, MuxGeneration? g, int epoch,DshHttpAbort abort) async {
    final previous = windows[id], page = previous?.page;
    if (abort.isAborted || !_valid(g, epoch) || previous == null || page == null || !canPage(previous)) return;
    final result = await HubRead.capture(
      () => api.approvalPage(id, cursor: page.cursor, beforeSeq: page.nextBeforeSeq, callIds: callIds(id),abort:abort),
    );
    if (abort.isAborted || !_valid(g, epoch)) return;
    setState(() {
      final currentWindow = windows[id] ?? previous;
      final fresh = result.value;
      // An unchanged/reversed older cursor is not successful pagination.
      final advances =
          fresh != null &&
          (!fresh.hasMore || (fresh.nextBeforeSeq != null && fresh.nextBeforeSeq! < page.nextBeforeSeq!));
      windows[id] = !advances
          ? _ApprovalWindow(page, currentWindow.events, failed: true)
          : _ApprovalWindow(fresh, combine(currentWindow.events, fresh.events));
      _historyDirty = true;
    });
  }

  Future<void> loadMore() async {
    final g = generation, epoch = _visibilityEpoch;
    if (!_valid(g, epoch) || busy || paging) return;
    final ids = windows.entries.where((item) => canPage(item.value)).map((item) => item.key).toList();
    // Round robin over existing sessions: one slow/long history cannot
    // permanently hide older sessions. Each click fetches at most three pages.
    final previous = ids.indexOf(lastPaged ?? '');
    final ordered = [...ids.skip(previous + 1), ...ids.take(previous + 1)];
    final owner=Object(), abort=DshHttpAbort();
    _pagingOwner=owner;
    _pagingAbort=abort;
    setState(() => paging = true);
    try {
      for (final id in ordered.take(3)) {
        if (!_valid(g, epoch)) return;
        await older(id, g, epoch,abort);
        if (!_valid(g, epoch)) return;
        lastPaged = id;
      }
    } finally {
      if (identical(_pagingOwner,owner)) {
        _pagingOwner=null;
        _pagingAbort=null;
        if (mounted) setState(() => paging = false);
        if (!_valid(g, epoch) && _canRead) unawaited(_drain());
      }
    }
    if (abort.isAborted || !_valid(g, epoch)) return;
    // Read a bounded next directory range too, using the same compact entry.
    // The current directory and existing evidence remain available on failure.
    if (sessionRows.length > limit) {
      limit += 3;
      await refresh(olderSessions: true);
    }
    if (current(g)) await _drain();
  }

  Widget compactMessage(String text, IconData icon) => Padding(
    padding: const EdgeInsets.fromLTRB(18, 3, 18, 9),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 17, color: Theme.of(context).colorScheme.onSurfaceVariant),
        const SizedBox(width: 8),
        Expanded(child: Text(text, style: Theme.of(context).textTheme.bodySmall)),
      ],
    ),
  );

  bool isPending(ApprovalRequest request) => pending.any(
    (p) =>
        p.eventId == request.eventId &&
        p.sessionId == request.sessionId &&
        p.callId == request.callId &&
        p.toolName == request.toolName,
  );

  String sessionLabel(String id) => hubSafeText(sessionRows[id]?.title ?? ht('原会话', 'Original session'));

  String? taskLabel(String id, ToolCallEvent? call) {
    if (call == null || indexFailed) return null;
    final matches = indexedTasks
        .where(
          (t) =>
              t.workSessionId == id && (t.nativeTurn == call.turn || (t.workCreated == true && t.nativeTurn == null)),
        )
        .toList();
    return matches.length == 1 ? hubSafeText(matches.first.goal) : null;
  }

  String actionLabel(String name, ToolCallEvent? call) {
    final args = call != null && call.arguments.length <= 256 * 1024 ? call.decodedArguments : null;
    final action = hubString(args?['action']) ?? hubString(args?['method']);
    final label = switch (name) {
      'bash' || 'pwsh' => ht('执行命令', 'Run command'),
      'write' => ht('写入文件', 'Write file'),
      'edit' || 'str_replace_editor' => ht('修改文件', 'Edit file'),
      'web_fetch' => ht('读取网页', 'Fetch webpage'),
      'web_search' => ht('搜索网页', 'Search web'),
      'zy_browser' => ht('浏览器操作', 'Browser action'),
      _ => hubSafeText(name),
    };
    return action == null ? label : '$label · ${hubSafeText(action, limit: 100)}';
  }

  String? reasonFor(ApprovalRequest? request, ApprovalAskedEvent? asked) {
    final text =
        request?.displayReason[AppLocale.current.languageCode] ??
        request?.displayReason['en'] ??
        request?.reason ??
        asked?.reason;
    return text == null || text.trim().isEmpty ? null : hubSafeText(text);
  }

  Future<List<SessionLogEvent>> requestEvidence(ApprovalRequest request, MuxGeneration? g) async {
    var page = await api.approvalPage(request.sessionId, callIds: [?request.callId]);
    var log = combine(windows[request.sessionId]?.events ?? [], page.events);
    // Existing pending may be older than its returned tail; advance an
    // authenticated window only until that exact request/call is located.
    for (var i = 0; i < 3 && current(g); i++) {
      final evidence = hubApprovalContext(request, log);
      if (evidence.asked != null && evidence.call != null) return log;
      if (!page.hasMore || page.nextBeforeSeq == null) break;
      page = await api.approvalPage(
        request.sessionId,
        cursor: page.cursor,
        beforeSeq: page.nextBeforeSeq,
        callIds: [?request.callId],
      );
      log = combine(log, page.events);
    }
    return log;
  }

  Future<void> decide(ApprovalRequest request) async {
    if (responding != null || !hostCurrent() || !isPending(request)) return;
    final g = generation;
    setState(() => responding = request.eventId);
    try {
      if (request.requiresExplicitOwnerDecision) {
        await showModalBottomSheet<void>(
          context: context,
          useSafeArea: true,
          isScrollControlled: true,
          builder: (sheet) => _HubScopeSheet(
            client: client,
            host: widget.boundHost,
            generation: g,
            child: Padding(
              padding: const EdgeInsets.all(10),
              child: OwnerMemoryApprovalCard(
                request: request,
                onDecision: (req, choice) async {
                  await client.respondExplicitOwnerCard(
                    req,
                    choice,
                    scopeCurrent: () => sheet.mounted && current(g) && isPending(req),
                  );
                  if (sheet.mounted) Navigator.of(sheet).pop();
                  if (current(g))
                    notice(ht('本次决定已提交，请以宿主记录核实结果。', 'Decision sent; check the host for the final result.'));
                },
              ),
            ),
          ),
        );
        if (current(g)) await _refreshAffected(request.sessionId);
        return;
      }
      final log = await requestEvidence(request, g);
      if (!mounted || !current(g) || !isPending(request)) return;
      final evidence = hubApprovalContext(request, log);
      final call = evidence.call, asked = evidence.asked;
      if (call == null || asked == null) {
        notice(ht('无法定位完整的原生审批请求，请进入对应会话处理。', 'Exact approval context unavailable; open the original session.'));
        return;
      }
      final chosen = await showModalBottomSheet<ApprovalDecision>(
        context: context,
        useSafeArea: true,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (c) => _HubScopeSheet(
          client: client,
          host: widget.boundHost,
          generation: g,
          child: DraggableScrollableSheet(
            expand: false,
            initialChildSize: .78,
            minChildSize: .4,
            maxChildSize: .95,
            builder: (ctx, scroll) => ListView(
              controller: scroll,
              padding: EdgeInsets.fromLTRB(18, 4, 18, 20 + MediaQuery.viewPaddingOf(ctx).bottom),
              children: [
                Text(ht('确认原生工具请求', 'Review exact native request'), style: Theme.of(ctx).textTheme.titleLarge),
                const SizedBox(height: 12),
                _approvalFacts(request.sessionId, call, asked, request: request, full: true),
                const SizedBox(height: 8),
                Text(
                  ht('原生参数预览（已脱敏，可能截断）', 'Native arguments preview (redacted, may be truncated)'),
                  style: Theme.of(ctx).textTheme.labelLarge,
                ),
                SelectableText(hubSafeArguments(call.arguments)),
                if (call.arguments.length > 256 * 1024 || call.decodedArguments == null)
                  HubMessage(
                    ht(
                      '参数未能完整解析，允许操作请进入原会话核实。',
                      'Arguments could not be parsed. Review the original session before allowing.',
                    ),
                    error: true,
                  ),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () {
                          Feel.tap();
                          Navigator.pop(c, ApprovalDecision.reject);
                        },
                        style: OutlinedButton.styleFrom(foregroundColor: Theme.of(ctx).colorScheme.error),
                        child: Text(ht('拒绝', 'Reject')),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: FilledButton(
                        onPressed: call.arguments.length > 256 * 1024 || call.decodedArguments == null
                            ? null
                            : () {
                                Feel.tap();
                                Navigator.pop(c, ApprovalDecision.allowOnce);
                              },
                        style: FilledButton.styleFrom(
                          backgroundColor: Theme.of(ctx).brightness == Brightness.dark
                              ? const Color(0xff95d9a8)
                              : const Color(0xff187538),
                          foregroundColor: Theme.of(ctx).brightness == Brightness.dark
                              ? const Color(0xff163b21)
                              : Colors.white,
                        ),
                        child: Text(ht('允许本次', 'Allow once')),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
      if (chosen == null || !current(g) || !isPending(request)) return;
      await client.respondApproval(request, chosen);
      ApprovalDecidedEvent? decided;
      for (var i = 0; i < 4 && current(g); i++) {
        final result = await HubRead.capture(() => api.approvalPage(request.sessionId, callIds: [?request.callId]));
        decided = result.value?.events
            .whereType<ApprovalDecidedEvent>()
            .where((e) => e.approvalId == asked.approvalId)
            .lastOrNull;
        if (decided != null) break;
        await Future<void>.delayed(const Duration(milliseconds: 350));
      }
      if (!current(g)) return;
      notice(
        decided == null
            ? ht('请求已发送，宿主决议尚未回读，请勿重复授权。', 'Sent; decision not yet verified. Do not repeat.')
            : '${ht('宿主已回读：', 'Host verified: ')}${outcomeLabel(decided.outcome)}',
      );
      await _refreshAffected(request.sessionId);
    } catch (_) {
      if (current(g)) notice(ht('审批结果未核实，请刷新真实记录。', 'Decision not verified. Refresh actual history.'));
    } finally {
      if (mounted) setState(() => responding = null);
    }
  }

  String outcomeLabel(ApprovalOutcome e) => switch (e) {
    ApprovalOutcome.allowedOnce => ht('已允许本次', 'Allowed once'),
    ApprovalOutcome.rejected => ht('已拒绝', 'Rejected'),
    ApprovalOutcome.cancelled => ht('已撤回', 'Cancelled'),
    ApprovalOutcome.unavailable => ht('不可用', 'Unavailable'),
    ApprovalOutcome.unknown => ht('未知决议', 'Unknown'),
  };

  Widget status(ApprovalOutcome? outcome) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final cs = Theme.of(context).colorScheme;
    final label = outcome == null ? ht('待审核', 'Pending review') : outcomeLabel(outcome);
    final (color, icon) = switch (outcome) {
      null => (dark ? const Color(0xffffba63) : const Color(0xff995100), Icons.pending_outlined),
      ApprovalOutcome.allowedOnce => (
        dark ? const Color(0xff95d9a8) : const Color(0xff187538),
        Icons.check_circle_outline,
      ),
      ApprovalOutcome.rejected => (cs.error, Icons.cancel_outlined),
      _ => (cs.onSurfaceVariant, Icons.info_outline),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(color: color.withValues(alpha: .14), borderRadius: BorderRadius.circular(12)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: color, size: 15),
          const SizedBox(width: 4),
          Text(
            label,
            style: TextStyle(color: color, fontSize: 12, fontWeight: FontWeight.w600),
          ),
        ],
      ),
    );
  }

  Widget _approvalFacts(
    String id,
    ToolCallEvent? call,
    ApprovalAskedEvent? asked, {
    ApprovalRequest? request,
    bool full = false,
  }) {
    final name = call?.name ?? asked?.toolName ?? request?.toolName;
    final reason = reasonFor(request, asked), goal = taskLabel(id, call);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          name == null ? ht('原生动作尚未关联', 'Native action not yet linked') : actionLabel(name, call),
          style: Theme.of(context).textTheme.titleMedium,
          maxLines: full ? null : 2,
          overflow: full ? TextOverflow.visible : TextOverflow.ellipsis,
        ),
        const SizedBox(height: 4),
        if (name != null)
          Text('${ht('工具', 'Tool')}: ${hubSafeText(name)}', style: Theme.of(context).textTheme.labelMedium),
        Text(
          '${ht('会话', 'Session')}: ${sessionLabel(id)}',
          maxLines: full ? null : 2,
          overflow: full ? TextOverflow.visible : TextOverflow.ellipsis,
        ),
        if (goal != null)
          Text(
            '${ht('任务', 'Task')}: $goal',
            maxLines: full ? null : 3,
            overflow: full ? TextOverflow.visible : TextOverflow.ellipsis,
          ),
        if (reason != null)
          Text(
            '${ht('理由', 'Reason')}: $reason',
            maxLines: full ? null : 4,
            overflow: full ? TextOverflow.visible : TextOverflow.ellipsis,
          )
        else
          Text(
            ht('宿主未提供请求理由。', 'Host did not provide a request reason.'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
        if (call != null && !full)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              hubSafeArguments(call.arguments),
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        if (asked == null || call == null)
          Text(
            ht('动作或审批上下文尚未完整读取。', 'Action or approval context not fully read.'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
      ],
    );
  }

  Future<void> openApprovalSession(String id) async {
    final g = generation;
    final result = await HubRead.capture(api.sessions);
    final s = result.value?.where((s) => s.sessionId == id).firstOrNull;
    if (!current(g)) return;
    if (s == null) {
      notice(ht('无法核实原会话', 'Original session unverified'));
      return;
    }
    final task = indexedTasks.where((t) => hubNativeWorkflowChild(t, s)).firstOrNull;
    if (task != null || (hubChatSession(s) && (s.isSubagent || s.parentSessionId != null))) {
      if (!mounted || g == null) return;
      await showModalBottomSheet<HubActivityAction>(
        context: context, useSafeArea: true, isScrollControlled: true,
        showDragHandle: true,
        builder: (_) => HubActivityDetail(
          row: HubActivityRow(source: task != null ? HubActivitySource.nativeWorkflow : HubActivitySource.unknown,
            when: s.updatedAt, task: task, session: s),
          client: client, boundHost: widget.boundHost, ownerGeneration: g),
      );
      return;
    }
    openSession(id, chat: hubChatSession(s));
  }

  Future<void> historyDetail(HubApprovalRecord record) async {
    final g = generation;
    final result = await showModalBottomSheet<bool>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => _HubScopeSheet(
        client: client,
        host: widget.boundHost,
        generation: g,
        child: DraggableScrollableSheet(
          expand: false,
          initialChildSize: .7,
          maxChildSize: .95,
          builder: (ctx, scroll) => ListView(
            controller: scroll,
            padding: EdgeInsets.fromLTRB(18, 4, 18, 24 + MediaQuery.viewPaddingOf(ctx).bottom),
            children: [
              Text(ht('原生审批记录', 'Native approval record'), style: Theme.of(ctx).textTheme.titleLarge),
              const SizedBox(height: 10),
              Align(alignment: AlignmentDirectional.centerStart, child: status(record.decision.outcome)),
              const SizedBox(height: 8),
              _approvalFacts(record.session, record.call, record.asked, full: true),
              Text(hubWhen(record.decision.time)),
              if (record.call != null) SelectableText(hubSafeArguments(record.call!.arguments)),
              OutlinedButton(
                onPressed: () => Navigator.pop(c, true),
                child: Text(ht('打开原会话', 'Open original session')),
              ),
            ],
          ),
        ),
      ),
    );
    if (result == true && current(g)) await openApprovalSession(record.session);
  }

  List<HubApprovalRecord> _resolvedHistory() {
    if (_historyDirty) {
      _historyCache = List.unmodifiable([
        for (final e in windows.entries) ...hubApprovalHistory(e.key,e.value.events),
      ]..sort((a,b) => b.decision.time.compareTo(a.decision.time)));
      _historyDirty = false;
    }
    return _historyCache;
  }

  @override
  Widget build(BuildContext context) {
    final waiting = pending, ready = generation != null;
    final questions = ready
        ? client.mux.pendingRequests.whereType<UserQuestionRequestedEvent>().map((e) => e.request).toList()
        : <UserQuestionRequest>[];
    final currentScope = ready && identical(loadedGeneration,generation) && hostCurrent();
    final currentWindows = currentScope ? windows : <String, _ApprovalWindow>{};
    final snap = currentScope ? intentRead?.value : null;
    final now = DateTime.now();
    final confirmations = hubIntentRows(snap, indexedTasks, approvals: true, now: now);
    final proposalsComplete = snap?.coverage == 'complete' && snap?.pendingCountComplete == true &&
      (snap?.pendingCount ?? -1) == confirmations.length;
    final history = currentScope ? _resolvedHistory() : const <HubApprovalRecord>[];
    final incomplete = currentWindows.values.where((w) => w.failed).length;
    final legacy = currentWindows.values.any((w) => w.page?.legacy == true);
    final canLoadMore =
        ready &&
        identical(loadedGeneration, generation) &&
        (currentWindows.values.any(canPage) || sessionRows.length > limit);
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ht('待审批', 'Approvals'),
          ht('需要主人决定的请求', 'Requests needing your decision'),
          action: hubRefresh(busy || paging ? null : refresh),
        ),
        hubRefreshProgress(busy),
        if (!ready)
          HubMessage(
            ht('连接尚未就绪，当前待审批数量未知。', 'Connection not ready; pending count unknown.'),
            error: true,
            retry: refresh,
          )
        else if (waiting.isEmpty && questions.isEmpty)
          compactMessage(ht('当前没有收到原生权限审批。', 'No native permission requests received.'), Icons.verified_user_outlined),
        for (final request in waiting)
          Builder(
            builder: (context) {
              final evidence = hubApprovalContext(request, currentWindows[request.sessionId]?.events ?? []);
              return Card(
                key: ValueKey('hub-approval-${request.eventId}'),
                margin: const EdgeInsets.fromLTRB(16, 4, 16, 4),
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      status(null),
                      const SizedBox(height: 8),
                      _approvalFacts(request.sessionId, evidence.call, evidence.asked, request: request),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        children: [
                          FilledButton.tonal(
                            onPressed: responding == null ? () => unawaited(decide(request)) : null,
                            child: Text(ht('审核并决定', 'Review & decide')),
                          ),
                          OutlinedButton(
                            onPressed: () => unawaited(openApprovalSession(request.sessionId)),
                            child: Text(ht('原会话', 'Original session')),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        for (final question in questions)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.help_outline),
              title: Text(
                hubSafeText(question.questions.firstOrNull?.header ?? ht('待主人确认', 'Owner confirmation needed')),
              ),
              subtitle: Text(
                hubSafeText(
                  question.questions.firstOrNull?.question ??
                      ht('请在原会话查看实际确认请求。', 'Review actual request in the original session.'),
                ),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => unawaited(openApprovalSession(question.sessionId)),
            ),
          ),
        if (ready) ...[
          if (confirmations.isNotEmpty)
            HubSectionTitle(ht('主聊天待确认事项', 'Chat confirmations'),
              ht('在原对话决定 · 与原生权限审批分开', 'Decide in original Chat · separate from native approvals')),
          for (final intent in confirmations)
            HubIntentCard(intent: intent, now: now, approval: true,
              onOriginalChat: () => openSession(snap!.sessionId, chat: true)),
          if (loaded && !proposalsComplete && (confirmations.isNotEmpty || waiting.isEmpty && questions.isEmpty))
            compactMessage(ht('主聊天待确认记录未完整核实，不能据此判断全部为空。',
              'Chat confirmation history is incomplete; an empty list is not proof of no pending decisions.'), Icons.info_outline),
        ],
        HubSectionTitle(
          ht('已处理', 'Resolved'),
          ht('已读取 ${currentWindows.length} 个会话', '${currentWindows.length} sessions retrieved'),
        ),
        if (!loaded) hubLoading(),
        if (directoryFailed || incomplete > 0)
          HubMessage(
            ht(
              '部分历史读取失败，已读记录仍保留；这里不是全部历史。',
              'Some history could not be retrieved. Existing records are retained; this is not the full history.',
            ),
            error: true,
            retry:
                busy ||
                    paging ||
                    (canLoadMore && !directoryFailed && !currentWindows.values.any((w) => w.failed && w.page == null))
                ? null
                : refresh,
          ),
        if (legacy)
          HubMessage(
            ht('旧宿主使用原生会话分页；审批关联可能不完整。', 'Older Host uses native session pages; approval links may be incomplete.'),
          ),
        if (ready &&
            identical(loadedGeneration, generation) &&
            loaded &&
            history.isEmpty &&
            !directoryFailed &&
            incomplete == 0)
          compactMessage(ht('已读范围中暂无已处理审批。', 'No resolved approvals in the retrieved range.'), Icons.history),
        for (final r in history)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: InkWell(
              key: ValueKey('approval-history-${r.session}-${r.decision.seq}'),
              onTap: () => unawaited(historyDetail(r)),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 12,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        status(r.decision.outcome),
                        Text(hubWhen(r.decision.time), style: Theme.of(context).textTheme.bodySmall),
                      ],
                    ),
                    const SizedBox(height: 7),
                    _approvalFacts(r.session, r.call, r.asked),
                  ],
                ),
              ),
            ),
          ),
        if (canLoadMore)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Center(
              child: OutlinedButton.icon(
                key: const ValueKey('approval-load-more'),
                onPressed: busy || paging ? null : () => unawaited(loadMore()),
                icon: const Icon(Icons.history, size: 18),
                label: Text(busy || paging ? ht('正在读取…', 'Reading…') : ht('加载更多审批', 'Load more approvals')),
              ),
            ),
          ),
        if (ready && loaded && !proposalsComplete && confirmations.isEmpty && (waiting.isNotEmpty || questions.isNotEmpty))
          compactMessage(ht('主聊天待确认记录未完整核实，不能据此判断全部为空。',
            'Chat confirmation history is incomplete; an empty list is not proof of no pending decisions.'), Icons.info_outline),
      ],
    );
  }
}

class HubComputerTab extends HubHostTab {
  const HubComputerTab({super.key, required super.client, required super.boundHost});
  @override
  ConsumerState<HubComputerTab> createState() => _ComputerState();
}

class _ComputerState extends HubHostState<HubComputerTab> with WidgetsBindingObserver {
  HubRead<List<MuseTask>>? legacyTasks;
  HubRead<List<SessionSummary>>? sessions;
  BrowserTaskList? directory;
  MuxGeneration? loadedGeneration;
  bool busy = false, loaded = false, unsupported = false, directoryFailed = false;
  bool foreground = true, opening = false;
  Timer? timer;
  StreamSubscription<DshConnectionState>? states;
  // Ambiguous create receipts stay available across pet tabs on the
  // identical authenticated carrier only. Never persist the private draft.
  static final _drafts = Expando<(Object?, _ManualBrowserDraft)>('browser-manual-retry');
  _ManualBrowserDraft? get pendingCreate {
    if (!client.canReachDshGo) return null;
    final record = _drafts[client.connection];
    return record != null && identical(record.$1, client.connection.cookie) ? record.$2 : null;
  }

  set pendingCreate(_ManualBrowserDraft? value) {
    if (!client.canReachDshGo) return;
    _drafts[client.connection] = value == null ? null : (client.connection.cookie, value);
  }

  late final BrowserTasksApi browserApi = BrowserTasksApi(api.connection);

  bool get scopeValid => current(loadedGeneration);
  bool get visible => foreground && (ModalRoute.of(context)?.isCurrent ?? true);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    unawaited(refresh());
    timer = Timer.periodic(const Duration(seconds: 10), (_) {
      if (mounted && visible) unawaited(refresh());
    });
    states = client.mux.states.listen((_) {
      if (!mounted) return;
      if (!scopeValid) setState(() {});
      if (visible && generation != null && !scopeValid) unawaited(refresh());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!mounted) return;
    setState(() => foreground = state == AppLifecycleState.resumed);
    if (foreground) unawaited(refresh());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    timer?.cancel();
    unawaited(states?.cancel());
    super.dispose();
  }

  Future<void> refresh() async {
    if (busy || !hostCurrent() || generation == null || !foreground) return;
    final g = generation;
    setState(() {
      busy = true;
      if (!identical(loadedGeneration, g)) {
        directory = null;
        legacyTasks = null;
        sessions = null;
        directoryFailed = false;
        unsupported = false;
        loaded = false;
      }
    });
    final workRead = HubRead.capture(api.sessions);
    BrowserTaskList? next;
    var oldHost = !client.canReachDshGo;
    var failed = false;
    if (!oldHost) {
      try {
        next = await browserApi.list();
      } on BrowserTasksError catch (e) {
        // Only a genuine first-route absence falls back. A supported
        // directory failing later is not proof of an old Host.
        oldHost = e.unsupported && directory == null;
        failed = !oldHost;
      } catch (_) {
        failed = true;
      }
    }
    final oldRead = oldHost ? await HubRead.capture(api.tasks) : null;
    final work = await workRead;
    if (!mounted) return;
    setState(() {
      busy = false;
      if (!current(g)) {
        loadedGeneration = null;
        directory = null;
        legacyTasks = null;
        sessions = null;
        loaded = false;
        return;
      }
      loadedGeneration = g;
      loaded = true;
      unsupported = oldHost;
      directoryFailed = failed;
      if (next != null) directory = next;
      if (oldRead != null) legacyTasks = oldRead;
      sessions = work;
    });
  }

  Future<void> viewBrowser(BrowserState expected, {required bool legacy}) async {
    final g = generation;
    if (!current(g) || opening) return;
    setState(() => opening = true);
    try {
      final browser = legacy
          ? (await readMuseTask(client, expected.task)).browser
          : (await browserApi.get(expected.task)).browser;
      if (!mounted || !current(g)) return;
      if (browser == null || browser.id != expected.id || !browser.active) {
        notice(ht('浏览器状态已变化，当前没有可打开的画面。', 'Browser changed; no current view.'));
        await refresh();
        return;
      }
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => _BoundBrowserViewer(
            client: client,
            boundHost: widget.boundHost,
            ownerGeneration: g!,
            initial: browser,
            legacy: legacy,
          ),
        ),
      );
      await refresh();
    } catch (_) {
      if (current(g)) {
        notice(ht('无法连接真实画面，请刷新后重试。', 'Actual view unavailable. Refresh.'));
      }
    } finally {
      if (mounted) setState(() => opening = false);
    }
  }

  Future<void> createManual() async {
    final g = generation;
    final draft = pendingCreate;
    // Only an exact retry can proceed when a prior ACK is ambiguous.
    // A failed directory read never enables creation of a new request.
    if (!scopeValid || unsupported || opening || (draft == null && (directoryFailed || directory?.canCreate != true))) {
      return;
    }
    final created = await showDialog<BrowserTaskItem>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _ManualBrowserDialog(
        api: browserApi,
        initial: draft,
        current: () => current(g),
        pendingChanged: (value) {
          if (current(g)) pendingCreate = value;
        },
      ),
    );
    if (!current(g)) return;
    if (created != null) {
      pendingCreate = null;
      await refresh();
      if (!current(g)) return;
      notice(ht('浏览器已创建。选择任务即可打开，接管由你决定。', 'Browser created. Open its task to decide when to take control.'));
      // Explicit opening verifies identity again; the dialog never sends
      // a take/control request or lets an agent use the manual browser.
      if (created.browser.active) {
        await viewBrowser(created.browser, legacy: false);
      }
    } else {
      await refresh();
    }
  }

  String modeLabel(BrowserState b) => switch (b.mode) {
    'mobile' => b.ownerMode == 'auto' ? ht('自动 · 手机', 'Auto · Mobile') : ht('手机模式', 'Mobile'),
    'desktop' => b.ownerMode == 'auto' ? ht('自动 · 电脑', 'Auto · Desktop') : ht('电脑模式', 'Desktop'),
    _ => ht('模式待确认', 'Mode unverified'),
  };
  String statusLabel(BrowserState b) => b.retainedLabel(!AppLocale.isEnglish) ?? (AppLocale.isEnglish
      ? switch (b.state) {
          'starting' => 'Starting',
          'agent' => 'Browsing',
          'waiting_user' => 'Waiting for you',
          'human' => 'Manual control',
          'handing_over' => 'Handing over',
          'resuming' => 'Resuming',
          'completed' => 'Completed',
          'stopped' => 'Stopped',
          'failed' => 'Interrupted',
          _ => 'Unverified',
        }
      : b.label);

  Widget browserCard(BrowserState browser, String goal, {required bool legacy, required bool available}) {
    final colors = Theme.of(context).colorScheme;
    final canOpen = available && !opening && browser.active;
    final view = available && scopeValid && visible && !legacy;
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 5),
      child: InkWell(
        key: ValueKey('computer-browser-${browser.task}'),
        borderRadius: BorderRadius.circular(12),
        onTap: canOpen ? () => unawaited(viewBrowser(browser, legacy: legacy)) : null,
        child: Padding(
          padding: const EdgeInsets.all(10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(
                width: 96,
                child: legacy
                    ? AspectRatio(
                        aspectRatio: 16 / 10,
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            color: colors.surfaceContainerHighest,
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Icon(Icons.language, color: colors.onSurfaceVariant),
                        ),
                      )
                    : BrowserPreview(
                        key: ValueKey((browser.task, browser.id)),
                        connection: client.connection,
                        browser: browser,
                        current: view,
                        aspectRatio: 16 / 10,
                      ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      hubSafeText(goal),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    const SizedBox(height: 3),
                    Text(
                      hubSafeText(browser.displayDomain),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                    const SizedBox(height: 4),
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      children: [
                        Text(
                          available ? statusLabel(browser) : ht('状态待刷新', 'Refresh required'),
                          style: Theme.of(context).textTheme.labelSmall
                              ?.copyWith(color: available && browser.active ? colors.primary : colors.onSurfaceVariant),
                        ),
                        if (!legacy) Text(modeLabel(browser), style: Theme.of(context).textTheme.labelSmall),
                        if (browser.manual) Text(ht('手动', 'Manual'), style: Theme.of(context).textTheme.labelSmall),
                      ],
                    ),
                  ],
                ),
              ),
              if (canOpen) const Padding(padding: EdgeInsets.only(top: 18), child: Icon(Icons.chevron_right, size: 20)),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(activeHostProvider);
    ref.watch(activeConnectionProvider);
    final ready = scopeValid;
    final browsers = ready && !unsupported ? directory?.items ?? const <BrowserTaskItem>[] : const <BrowserTaskItem>[];
    final legacy = ready && unsupported
        ? legacyTasks?.value?.where((t) => t.browser != null).toList() ?? <MuseTask>[]
        : <MuseTask>[];
    final available = ready && !directoryFailed && foreground;
    final work = ready
        ? sessions?.value?.where((s) => s.running && !hubChatSession(s) && !s.isSubagent).toList() ?? <SessionSummary>[]
        : <SessionSummary>[];
    final canCreate =
        ready &&
        foreground &&
        !unsupported &&
        !opening &&
        (pendingCreate != null || (!directoryFailed && directory?.canCreate == true));
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ready && loaded && !directoryFailed && !unsupported
              ? ht('${browsers.length} 个浏览器任务', '${browsers.length} browser tasks')
              : ht('浏览器任务', 'Browser tasks'),
          available && directory != null && !unsupported
              ? ht('运行中 ${directory!.active}/${directory!.max}', 'Active ${directory!.active}/${directory!.max}')
              : ht('打开后连接真实宿主画面', 'Open to connect to the live Host'),
          action: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              hubRefresh(busy ? null : refresh),
              IconButton(
                key: const ValueKey('computer-browser-add'),
                onPressed: canCreate ? () => unawaited(createManual()) : null,
                tooltip: pendingCreate != null
                    ? ht('核实未完成创建', 'Verify pending creation')
                    : ht('新建手动浏览器', 'New manual browser'),
                icon: const Icon(Icons.add_circle_outline),
              ),
            ],
          ),
        ),
        hubRefreshProgress(busy),
        if (!ready || !loaded)
          hubLoading()
        else ...[
          if (unsupported)
            HubMessage(
              ht(
                '旧宿主尚不支持手动浏览器目录，仍可打开原有工作任务画面。',
                'This Host does not support manual browser tasks yet. Existing Work browser views remain available.',
              ),
              icon: Icons.info_outline,
            ),
          if (directoryFailed || legacyTasks?.failed == true)
            HubMessage(
              ht('浏览器目录读取失败，画面状态待核实。', 'Browser directory unavailable; view state unverified.'),
              error: true,
              retry: refresh,
            ),
          if (!directoryFailed && !unsupported && directory?.canCreate == false && pendingCreate == null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 2, 16, 6),
              child: Text(
                directory?.enabled == false
                    ? ht('浏览器已停用，可在已有主人权限设置中开启。', 'Browser disabled. Enable it in existing owner permissions.')
                    : ht('浏览器正在使用中，停止当前任务后可新建。', 'Browser in use. Stop the active task before creating another.'),
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ),
          if (!directoryFailed && (unsupported ? legacyTasks?.failed != true && legacy.isEmpty : browsers.isEmpty))
            HubMessage(ht('当前暂无浏览器任务。', 'No browser tasks currently.'), icon: Icons.language),
          for (final item in browsers) browserCard(item.browser, item.goal, legacy: false, available: available),
          for (final task in legacy)
            browserCard(task.browser!, task.goal, legacy: true, available: available && legacyTasks?.failed != true),
        ],
        HubSectionTitle(
          ht('正在执行的 Work', 'Running Work'),
          ht('进入原会话查看工具、日志与控制', 'Open original sessions for tools, logs and controls'),
        ),
        if (ready && sessions?.failed == true)
          HubMessage(ht('Work 目录读取失败。', 'Work directory unavailable.'), error: true, retry: refresh)
        else if (ready && sessions != null && work.isEmpty)
          HubMessage(ht('当前没有运行中的顶层 Work。', 'No running top-level Work.'), icon: Icons.terminal),
        for (final s in work)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.terminal),
              title: Text(s.title ?? ht('未命名会话', 'Untitled session'), maxLines: 2, overflow: TextOverflow.ellipsis),
              subtitle: Text(hubWhen(s.updatedAt)),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => openSession(s.sessionId),
            ),
          ),
      ],
    );
  }
}

class _ManualBrowserDraft {
  const _ManualBrowserDraft(this.id, this.title, this.url, this.mode);
  final String id, title, url, mode;
}

class _ManualBrowserDialog extends StatefulWidget {
  const _ManualBrowserDialog({required this.api, required this.current, required this.pendingChanged, this.initial});
  final BrowserTasksApi api;
  final bool Function() current;
  final ValueChanged<_ManualBrowserDraft?> pendingChanged;
  final _ManualBrowserDraft? initial;
  @override
  State<_ManualBrowserDialog> createState() => _ManualBrowserDialogState();
}

class _ManualBrowserDialogState extends State<_ManualBrowserDialog> {
  late final title = TextEditingController(text: widget.initial?.title ?? '');
  late final url = TextEditingController(text: widget.initial?.url ?? '');
  late String mode = widget.initial?.mode ?? 'auto';
  late _ManualBrowserDraft? draft = widget.initial;
  bool busy = false;
  String? error;
  @override
  void dispose() {
    title.dispose();
    url.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (busy || !widget.current()) return;
    final target = manualBrowserUrl(url.text.trim());
    if (title.text.trim().isEmpty ||
        title.text.trim().length > 100 ||
        RegExp(r'[\x00-\x1f\x7f]').hasMatch(title.text) ||
        target == null) {
      setState(
        () => error = ht(
          '填写名称及公开 HTTPS 网址（不能带账号、查询参数或片段）。',
          'Enter a name and public HTTPS URL without credentials, query or fragment.',
        ),
      );
      return;
    }
    final request = draft ?? _ManualBrowserDraft(hubRequestId(), title.text.trim(), target.toString(), mode);
    setState(() {
      busy = true;
      draft = request;
      error = null;
    });
    widget.pendingChanged(request);
    var acknowledged = false;
    try {
      final item = await widget.api.create(
        requestId: request.id,
        title: request.title,
        url: request.url,
        mode: request.mode,
      );
      acknowledged = true;
      if (!mounted || !widget.current()) return;
      final verified = await widget.api.get(item.taskId);
      if (!mounted || !widget.current()) return;
      if (verified.browser.id != item.browser.id || verified.source != 'manual') {
        throw const FormatException('unverified browser');
      }
      widget.pendingChanged(null);
      Navigator.of(context).pop(verified);
    } on BrowserTasksError catch (e) {
      if (!mounted || !widget.current()) return;
      // A definitive capacity/rejection is actionable. After an ambiguous
      // transport failure the original fields remain locked for exact replay.
      final definite = !acknowledged && (e.status == 400 || e.status == 403 || e.status == 409 || e.status == 422);
      if (definite) {
        widget.pendingChanged(null);
        setState(() => draft = null);
      }
      setState(
        () => error = definite && e.busy
            ? ht('浏览器正在使用，返回刷新或停止当前任务后重试。', 'Browser in use. Refresh or stop the active task before retrying.')
            : definite
            ? ht('宿主拒绝本次创建，请检查网址或权限。', 'Host rejected creation. Check the URL or permission.')
            : ht('结果未核实。保留同一请求重试，不会重复创建。', 'Result unverified. Retry the same request without duplicating it.'),
      );
    } catch (_) {
      if (mounted && widget.current()) {
        setState(
          () =>
              error = ht('结果未核实。保留同一请求重试，不会重复创建。', 'Result unverified. Retry the same request without duplicating it.'),
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy,
    child: AlertDialog(
      title: Text(ht('新建浏览器任务', 'New browser task')),
      scrollable: true,
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            key: const ValueKey('manual-browser-title'),
            controller: title,
            enabled: !busy && draft == null,
            maxLength: 100,
            decoration: InputDecoration(labelText: ht('任务名称', 'Task name'), counterText: ''),
          ),
          const SizedBox(height: 8),
          TextField(
            key: const ValueKey('manual-browser-url'),
            controller: url,
            enabled: !busy && draft == null,
            keyboardType: TextInputType.url,
            autocorrect: false,
            decoration: const InputDecoration(labelText: 'HTTPS URL', hintText: 'https://example.com'),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: const ValueKey('manual-browser-mode'),
            isExpanded: true,
            initialValue: mode,
            decoration: InputDecoration(labelText: ht('浏览器模式', 'Browser mode')),
            items: [
              DropdownMenuItem(
                value: 'auto',
                child: Text(ht('自动（默认电脑）', 'Auto (desktop by default)'), maxLines: 1, overflow: TextOverflow.ellipsis),
              ),
              DropdownMenuItem(value: 'mobile', child: Text(ht('手机', 'Mobile'))),
              DropdownMenuItem(value: 'desktop', child: Text(ht('电脑', 'Desktop'))),
            ],
            onChanged: busy || draft != null
                ? null
                : (value) {
                    if (value != null) setState(() => mode = value);
                  },
          ),
          const SizedBox(height: 10),
          Text(
            ht(
              '创建后由你决定是否接管。知遥不会在此手动任务中替你操作。',
              'After creation, you decide whether to take control. ZhiYao does not operate this manual task.',
            ),
            style: Theme.of(context).textTheme.bodySmall,
          ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ),
        ],
      ),
      actions: [
        TextButton(onPressed: busy ? null : () => Navigator.of(context).pop(), child: Text(ht('返回', 'Back'))),
        FilledButton(
          key: const ValueKey('manual-browser-submit'),
          onPressed: busy ? null : () => unawaited(submit()),
          child: Text(
            busy
                ? ht('正在创建…', 'Creating…')
                : draft == null
                ? ht('创建', 'Create')
                : ht('核实并重试', 'Verify & retry'),
          ),
        ),
      ],
    ),
  );
}

/// Retire the old native viewer on scope loss or missing real browser
/// identity. A cached WebView frame must never look like the active Host.
class _BoundBrowserViewer extends ConsumerStatefulWidget {
  const _BoundBrowserViewer({
    required this.client,
    required this.boundHost,
    required this.ownerGeneration,
    required this.initial,
    this.legacy = true,
  });
  final DshClient client;
  final HostRef boundHost;
  final MuxGeneration ownerGeneration;
  final BrowserState initial;
  final bool legacy;
  @override
  ConsumerState<_BoundBrowserViewer> createState() => _BoundBrowserState();
}

class _BoundBrowserState extends ConsumerState<_BoundBrowserViewer> {
  StreamSubscription<DshConnectionState>? changes;
  bool retired = false;
  bool get current =>
      mounted &&
      ref.read(activeHostProvider) == widget.boundHost &&
      identical(ref.read(activeConnectionProvider).asData?.value?.client, widget.client) &&
      identical(widget.client.mux.generation, widget.ownerGeneration);
  @override
  void initState() {
    super.initState();
    changes = widget.client.mux.states.listen((_) {
      if (mounted && !current) setState(() => retired = true);
    });
  }

  @override
  void dispose() {
    unawaited(changes?.cancel());
    super.dispose();
  }

  Future<BrowserState?> latest() async {
    if (!current) {
      if (mounted) setState(() => retired = true);
      return null;
    }
    try {
      final state = widget.legacy
          ? (await readMuseTask(widget.client, widget.initial.task)).browser
          : (await BrowserTasksApi(PetHubHost(widget.client).connection).get(widget.initial.task)).browser;
      if (!current || state == null || state.id != widget.initial.id) {
        if (mounted) setState(() => retired = true);
        return null;
      }
      return state;
    } catch (_) {
      if (mounted) setState(() => retired = true);
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(activeHostProvider);
    ref.watch(activeConnectionProvider);
    if (retired || !current) {
      return Scaffold(
        appBar: AppBar(title: Text(ht('电脑', 'Computer'))),
        body: SafeArea(
          child: ListView(
            children: [
              HubMessage(
                ht('原浏览器连接已失效。请返回刷新宿主并重新打开。', 'Original browser connection retired. Return and refresh Host.'),
                error: true,
              ),
            ],
          ),
        ),
      );
    }
    return BrowserViewer(connection: PetHubHost(widget.client).connection, initial: widget.initial, latest: latest);
  }
}

class HubScheduleTab extends HubHostTab {
  const HubScheduleTab({super.key, required super.client, required super.boundHost});
  @override
  ConsumerState<HubScheduleTab> createState() => _ScheduleState();
}

class _ScheduleState extends HubHostState<HubScheduleTab> {
  HubRead<HubMap>? growth;
  HubRead<List<HubMap>>? runs;
  bool busy = false;
  String? changing;
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
  }

  Future<void> refresh() async {
    if (busy || !hostCurrent()) return;
    setState(() => busy = true);
    final g = generation;
    ref.invalidate(schedulesProvider);
    final a = HubRead.capture(() => ZyLifeApi(client).schedule()), b = HubRead.capture(api.growthRuns);
    final values = (await a, await b);
    if (!mounted) return;
    setState(() {
      busy = false;
      if (generation == null || !hostCurrent() || (g != null && !identical(generation, g))) {
        growth = const HubRead(null, failed: true);
        runs = const HubRead(null, failed: true);
      } else {
        growth = values.$1.failed ? HubRead(growth?.value, failed: true) : values.$1;
        runs = values.$2.failed ? HubRead(runs?.value, failed: true) : values.$2;
      }
    });
  }

  Future<void> toggle(ScheduleTask task) async {
    final g = generation;
    if (!current(g) ||
        changing != null ||
        !task.usesTargetProtocol ||
        !const {'active', 'paused'}.contains(task.status) ||
        task.updatedAt == null) {
      return;
    }
    final enable = !task.active;
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(enable ? ht('恢复定时任务', 'Resume schedule') : ht('暂停定时任务', 'Pause schedule')),
        content: Text(
          '${task.title}\n${enable ? ht('按现有定时规则恢复未来执行。', 'Resume future runs using the saved rule.') : ht('暂停未来触发；已经运行的会话不会因此停止。', 'Pause future triggers; already running work is not stopped.')}',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: Text(ht('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(ht('确认', 'Confirm'))),
        ],
      ),
    );
    if (ok != true || !current(g)) return;
    setState(() => changing = task.id);
    try {
      final result = await client.updateTargetSchedule(task, {'active': enable});
      final catalog = await client.scheduleCatalog();
      if (!current(g)) return;
      final live = catalog.where((t) => t.id == task.id).firstOrNull;
      if (result.code != null || live == null || live.status != (enable ? 'active' : 'paused')) {
        notice(ht('未核实修改成功，请刷新。任务可能已变化或没有未来触发时间。', 'Change unverified. Refresh; schedule may have changed or ended.'));
      } else {
        notice(enable ? ht('宿主已确认恢复', 'Host confirmed resume') : ht('宿主已确认暂停', 'Host confirmed pause'));
      }
      ref.invalidate(schedulesProvider);
    } catch (_) {
      notice(ht('操作结果未知，请刷新后再决定。', 'Outcome unknown; refresh before deciding.'));
    } finally {
      if (mounted) setState(() => changing = null);
    }
  }

  Future<void> manage() async {
    await push(
      SchedulesPage(
        boundHost: widget.boundHost,
        resolveCreateSession: () async {
          final g = generation;
          if (!current(g)) return null;
          final c = await growthChat(ref);
          return current(g) && c.current() ? c.chatId : null;
        },
      ),
    );
    if (mounted) await refresh();
  }

  @override
  Widget build(BuildContext context) {
    final native = ref.watch(schedulesProvider);
    final schedule = growth?.value;
    final block = hubMap(schedule?['growthAutomaticBlock']);
    final diagnostic = hubMap(block['diagnostic']);
    final modelBlocked = block['reason'] == 'growth-request-invalid-await-owner';
    final httpStatus = diagnostic['httpStatus'];
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ht('日程', 'Schedule'),
          ht('原生自动化任务与后台成长调度', 'Native automation and background schedule'),
          action: hubRefresh(busy ? null : refresh),
        ),
        hubRefreshProgress(busy),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: FilledButton.tonalIcon(
            onPressed: manage,
            icon: const Icon(Icons.calendar_month_outlined),
            label: Text(ht('管理定时任务与提醒', 'Manage tasks & reminders')),
          ),
        ),
        if (native.hasError && native.hasValue)
          HubMessage(
            ht('日程刷新失败，保留上次读取记录。', 'Schedule refresh failed; previous records retained.'),
            error: true,
            retry: refresh,
          ),
        ...switch (native) {
          AsyncValue(hasValue: true, :final value) when value == null => [
            HubMessage(ht('宿主自动化目录尚不可用。', 'Native schedule catalog unavailable.'), error: true, retry: refresh),
          ],
          AsyncValue(hasValue: true, :final value) => [
            if (value!.isEmpty) HubMessage(ht('当前没有原生定时任务。', 'No native schedules.'), icon: Icons.event_available),
            for (final task in value)
              Card(
                margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                child: ListTile(
                  key: ValueKey('hub-schedule-${task.id}'),
                  leading: const Icon(Icons.schedule),
                  title: Text(task.title.isEmpty ? ht('未命名日程', 'Untitled schedule') : task.title),
                  subtitle: Text(
                    '${task.active
                        ? ht('已启用', 'Active')
                        : task.status == 'paused'
                        ? ht('已暂停', 'Paused')
                        : ht('已结束／非活动', 'Ended/inactive')}\n${task.active ? ht('下次', 'Next') : ht('上次', 'Last')} ${hubWhen(task.active ? task.scheduledAt : task.lastDeliveredAt)}',
                  ),
                  trailing:
                      task.usesTargetProtocol &&
                          task.updatedAt != null &&
                          const {'active', 'paused'}.contains(task.status)
                      ? IconButton(
                          tooltip: task.active ? ht('暂停', 'Pause') : ht('恢复', 'Resume'),
                          icon: Icon(task.active ? Icons.pause_circle_outline : Icons.play_circle_outline),
                          onPressed: changing == null ? () => unawaited(toggle(task)) : null,
                        )
                      : const Icon(Icons.chevron_right),
                  onTap: () => push(ScheduleDetailPage(task: task, boundHost: widget.boundHost)),
                ),
              ),
          ],
          AsyncError() => [HubMessage(ht('原生定时任务读取失败。', 'Native schedule query failed.'), error: true, retry: refresh)],
          _ => [hubLoading()],
        },
        HubSectionTitle(ht('后台成长', 'Background growth'), ht('使用同一个已存在的调度器', 'Existing background scheduler')),
        if (growth == null) const HubSkeletonCard(),
        if (growth?.failed == true)
          HubMessage(ht('后台调度状态不可读取。', 'Background schedule unavailable.'), error: true, retry: refresh)
        else if (schedule != null)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.auto_awesome_outlined),
              title: Text(
                schedule['emergencyStopped'] == true
                    ? ht('紧急停止', 'Emergency stopped')
                    : modelBlocked
                    ? ht('自动探索已暂停 · 等待确认', 'Automatic exploration paused · review needed')
                    : schedule['scheduled'] == true
                    ? ht('有计划运行', 'Scheduled')
                    : ht('未计划运行', 'Not scheduled'),
              ),
              subtitle: Text(
                modelBlocked
                    ? '${ht('后台模型请求不被接受', 'The background model request was not accepted')}${httpStatus is int && httpStatus >= 400 && httpStatus <= 599 ? ' (HTTP $httpStatus)' : ''}。'
                          '${ht('请在动态设置检查模型、授权及预算，验证成功后再恢复。', 'Check model, authorization and budget in exploration settings; resume after a successful verification.')}'
                    : '${ht('下次', 'Next')} ${hubWhen(hubDate(schedule['nextRunAt']))}\n${hubString(schedule['planNote']) ?? ''}',
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () async {
                await openGrowthSettings(context, ZyLifeApi(client));
                if (mounted) await refresh();
              },
            ),
          ),
        HubSectionTitle(ht('后台执行历史', 'Background run history'), ht('最近 20 条宿主真实运行记录', 'Latest 20 actual Host runs')),
        if (runs == null) const HubSkeletonCard(),
        if (runs?.failed == true)
          HubMessage(ht('运行历史读取失败。', 'Run history unavailable.'), error: true, retry: refresh)
        else if (runs?.value?.isEmpty == true)
          HubMessage(ht('暂无后台运行记录。', 'No background run records.'), icon: Icons.history),
        for (final run in runs?.value ?? <HubMap>[])
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.history),
              title: Text(hubString(run['kind']) ?? ht('后台运行', 'Background run')),
              subtitle: Text(
                '${hubString(run['result']) ?? ht('状态未知', 'Unknown')} · ${hubWhen(hubDate(run['finishedAt'] ?? run['endedAt'] ?? run['startedAt'] ?? run['createdAt']))}\n${hubString(run['reason']) ?? ''}',
              ),
            ),
          ),
      ],
    );
  }
}
