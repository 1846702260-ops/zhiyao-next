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
import '../chat/tool_view.dart';
import '../chat/widgets/approval_card.dart';
import '../companion/browser_viewer.dart';
import '../companion/muse_tasks.dart';
import '../features/schedules_page.dart';
import '../home/feed_settings.dart';
import '../home/growth_chat.dart';
import 'pet_hub_data.dart';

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
  HubActivitySource.chat => ht('主控聊天', 'Main Chat'),
  HubActivitySource.autonomous => ht('自主任务', 'Autonomous task'),
  HubActivitySource.unknown => ht('来源未核实', 'Origin unverified'),
};
String hubTaskStatus(MuseTask task) {
  if (task.outcome == 'unavailable') return ht('状态未核实', 'Status unverified');
  if (task.controlState == 'stopped') return ht('已停止', 'Stopped');
  return switch (task.status) {
    MuseTaskStatus.pending => ht('等待执行', 'Pending'),
    MuseTaskStatus.running => ht('进行中', 'Running'),
    MuseTaskStatus.waitingApproval => ht('待审批', 'Approval needed'),
    MuseTaskStatus.completed =>
      task.receipt?.verified == true ? ht('已核验完成', 'Verified complete') : ht('执行结束 · 待核验', 'Finished · unverified'),
    MuseTaskStatus.failed => ht('未完成', 'Failed'),
  };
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

Widget hubLoading() => const Padding(
  padding: EdgeInsets.all(22),
  child: Center(child: CircularProgressIndicator()),
);
Widget hubRefresh(VoidCallback? onPressed) => IconButton(
  key: const ValueKey('pet-hub-refresh'),
  onPressed: onPressed,
  tooltip: ht('刷新宿主', 'Refresh Host'),
  icon: const Icon(Icons.refresh),
);

/// A child route's reads and writes must never cross a Host or ready generation.
/// The parent keys each tab on its active Host client; this second fence also
/// protects retained routes, asynchronous dialogs and the browser viewer.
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
  HubRead<List<SessionSummary>>? sessions;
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
    final t = HubRead.capture(api.tasks);
    final s = HubRead.capture(api.sessions);
    final results = (await t, await s);
    if (!mounted) return;
    setState(() {
      busy = false;
      // A reconnect can finish the first RPC; only accept data when the
      // connection is actually current. Never leave stale rows to imply live.
      if (!hostCurrent() || generation == null || (g != null && !identical(g, generation))) {
        tasks = const HubRead(null, failed: true);
        sessions = const HubRead(null, failed: true);
      } else {
        tasks = results.$1;
        sessions = results.$2;
      }
    });
  }

  Future<void> detail(HubActivityRow row) async {
    final task = row.task;
    final session = row.session;
    if (task == null) {
      if (session != null) openSession(session.sessionId, chat: hubChatSession(session));
      return;
    }
    final g = generation;
    final fresh = await HubRead.capture(() => readMuseTask(client, task.taskId));
    if (!mounted || !current(g)) return;
    if (fresh.value == null) {
      notice(ht('宿主任务状态读取失败，请刷新', 'Cannot read current task. Refresh.'));
      return;
    }
    final t = fresh.value!;
    final sessionMap = {for (final s in sessions?.value ?? <SessionSummary>[]) s.sessionId: s};
    final chatKnown = sessionMap[t.chatSessionId];
    final workKnown = sessionMap[t.workSessionId];
    final selected = await showModalBottomSheet<String>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (c) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: .65,
        minChildSize: .35,
        maxChildSize: .9,
        builder: (context, scroll) => ListView(
          controller: scroll,
          padding: const EdgeInsets.all(20),
          children: [
            Text(t.goal, style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            Text(hubTaskStatus(t)),
            if (t.receipt?.summary case final summary?) ...[const SizedBox(height: 12), SelectableText(summary)],
            if (t.detail case final detail?) ...[const SizedBox(height: 12), SelectableText(detail)],
            const SizedBox(height: 16),
            Text(ht('任务编号', 'Task ID'), style: Theme.of(context).textTheme.labelMedium),
            SelectableText(t.taskId),
            const SizedBox(height: 12),
            if (chatKnown != null && hubChatSession(chatKnown))
              OutlinedButton.icon(
                onPressed: () => Navigator.pop(c, 'chat'),
                icon: const Icon(Icons.chat_bubble_outline),
                label: Text(ht('返回原 Chat', 'Open original Chat')),
              ),
            if (workKnown != null)
              FilledButton.icon(
                onPressed: () => Navigator.pop(c, 'work'),
                icon: const Icon(Icons.terminal),
                label: Text(ht('查看真实 Work', 'Open existing Work')),
              ),
            if (chatKnown == null || (t.workSessionId != null && workKnown == null))
              Text(ht('未核实关联会话，刷新宿主后再打开。', 'Linked session not verified. Refresh Host.')),
          ],
        ),
      ),
    );
    if (!current(g)) return;
    if (selected == 'chat') openSession(t.chatSessionId, chat: true, taskId: t.taskId, workId: t.workSessionId);
    if (selected == 'work' && t.workSessionId != null) openSession(t.workSessionId!);
  }

  @override
  Widget build(BuildContext context) {
    final origins = ref.watch(workSessionOriginsProvider);
    final rows = buildHubActivity(tasks?.value ?? [], sessions?.value ?? [], origins);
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
        if (busy) const LinearProgressIndicator(),
        if (tasks == null && sessions == null)
          hubLoading()
        else ...[
          if (tasks?.failed == true)
            HubMessage(
              ht('主控任务索引读取失败。仅列出实际取到的会话，任务数量未知。', 'Task index unavailable. Only retrieved sessions are shown.'),
              error: true,
              retry: refresh,
            ),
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
              tasks?.value != null
                  ? ht(
                      '${tasks!.value!.length} 条主控索引（最近最多 50 条） · ${filtered.length} 条活动',
                      '${tasks!.value!.length} indexed tasks (latest 50) · ${filtered.length} activities',
                    )
                  : ht('主控索引数量未核实 · ${filtered.length} 条已读活动', 'Task count unverified · ${filtered.length} retrieved'),
              style: Theme.of(context).textTheme.labelMedium,
            ),
          ),
          if (filtered.isEmpty && tasks?.failed != true && sessions?.failed != true)
            HubMessage(ht('暂无符合此筛选的活动。', 'No matching activity.'), icon: Icons.history),
          for (final row in filtered.take(show))
            Card(
              margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
              child: ListTile(
                key: ValueKey(
                  row.task == null ? 'activity-session-${row.session!.sessionId}' : 'activity-task-${row.task!.taskId}',
                ),
                leading: Icon(
                  row.source == HubActivitySource.chat ? Icons.chat_bubble_outline : Icons.task_alt_outlined,
                ),
                title: Text(
                  row.title.isEmpty ? ht('未命名会话', 'Untitled session') : row.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(
                  '${hubActivitySource(row.source)} · ${row.task == null ? (row.session!.running ? ht('进行中', 'Running') : ht('非运行中', 'Not running')) : hubTaskStatus(row.task!)}\n${hubWhen(row.when)}',
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => unawaited(detail(row)),
              ),
            ),
          if (filtered.length > show)
            TextButton(onPressed: () => setState(() => show += 30), child: Text(ht('加载更多活动', 'Show older activity'))),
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

class _ApprovalsState extends HubHostState<HubApprovalsTab> {
  List<HubApprovalRecord> history = [];
  int sampled = 0, failures = 0, total = 0, limit = 8;
  bool busy = false, loaded = false;
  String? responding;
  StreamSubscription<HostEvent>? events;
  StreamSubscription<DshConnectionState>? states;
  Timer? refreshTimer;
  List<ApprovalRequest> get pending => generation == null
      ? []
      : client.mux.pendingRequests.whereType<ApprovalRequestedEvent>().map((e) => e.request).toList();
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
    events = client.hostEvents
        .where(
          (e) =>
              e is HostReadyEvent ||
              e is HostRequestCancelledEvent ||
              e is ApprovalRequestedEvent ||
              e is UserQuestionRequestedEvent,
        )
        .listen((_) {
          if (!mounted) return;
          setState(() {});
          refreshTimer?.cancel();
          refreshTimer = Timer(const Duration(milliseconds: 500), () => unawaited(refresh()));
        });
    states = client.mux.states.listen((_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    refreshTimer?.cancel();
    unawaited(events?.cancel());
    unawaited(states?.cancel());
    super.dispose();
  }

  Future<void> refresh() async {
    if (busy || !hostCurrent()) return;
    setState(() => busy = true);
    final g = generation;
    final sessions = await HubRead.capture(api.sessions);
    final rows = [...sessions.value ?? <SessionSummary>[]]..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    // Every live pending session is included, plus a bounded window of other
    // real session history. Scan sequentially to avoid 100 concurrent reads.
    final ids = <String>{...pending.map((p) => p.sessionId), ...rows.take(limit).map((s) => s.sessionId)};
    final list = <HubApprovalRecord>[];
    var errors = sessions.failed ? 1 : 0;
    for (final id in ids) {
      if (!hostCurrent() || (g != null && !identical(generation, g))) break;
      final result = await HubRead.capture(() => api.approvalEvents(id));
      if (result.value case final v?) {
        list.addAll(hubApprovalHistory(id, v));
      } else {
        errors++;
      }
    }
    if (!mounted) return;
    setState(() {
      busy = false;
      loaded = true;
      if (generation == null || (g != null && !identical(generation, g)) || !hostCurrent()) {
        history = [];
        failures = 1;
        sampled = 0;
        total = 0;
      } else {
        history = list..sort((a, b) => b.decision.time.compareTo(a.decision.time));
        failures = errors;
        sampled = ids.length;
        total = rows.length;
      }
    });
  }

  bool isPending(ApprovalRequest request) => pending.any(
    (p) =>
        p.eventId == request.eventId &&
        p.sessionId == request.sessionId &&
        p.callId == request.callId &&
        p.toolName == request.toolName,
  );

  Future<void> decide(ApprovalRequest request) async {
    if (responding != null || !hostCurrent() || !isPending(request)) return;
    final g = generation;
    setState(() => responding = request.eventId);
    try {
      final log = await api.approvalEvents(request.sessionId);
      if (!mounted || !current(g) || !isPending(request)) return;
      final evidence = hubApprovalContext(request, log);
      final call = evidence.call;
      // A decision is made only when we can show the exact tool call. A
      // generic count/reason is never sufficient to approve an unseen effect.
      if (call == null || evidence.asked == null) {
        notice(ht('无法定位完整的原生审批请求，请进入对应会话处理。', 'Exact approval context unavailable; open the original session.'));
        return;
      }
      final chosen = await showModalBottomSheet<ApprovalDecision>(
        context: context,
        useSafeArea: true,
        isScrollControlled: true,
        builder: (c) => DraggableScrollableSheet(
          expand: false,
          initialChildSize: .75,
          maxChildSize: .95,
          builder: (c, scroll) => ListView(
            controller: scroll,
            padding: const EdgeInsets.all(18),
            children: [
              Text(ht('确认原生工具请求', 'Review exact native request'), style: Theme.of(c).textTheme.titleLarge),
              const SizedBox(height: 12),
              SelectableText(request.describe(AppLocale.current.languageCode)),
              const SizedBox(height: 8),
              ApprovalCard(
                request: request,
                view: ToolView.of(
                  ToolChatItem(
                    callId: call.callId,
                    name: call.name,
                    arguments: call.arguments,
                    status: ToolStatus.awaitingApproval,
                    pendingApproval: request,
                  ),
                ),
                onRespond: (_, decision) async {
                  if (c.mounted) Navigator.of(c).pop(decision);
                },
              ),
              const SizedBox(height: 8),
              Text(ht('实际工具参数（来自当前会话）', 'Actual tool arguments'), style: Theme.of(c).textTheme.labelLarge),
              const SizedBox(height: 4),
              SelectableText(call.arguments),
            ],
          ),
        ),
      );
      if (chosen == null || !current(g) || !isPending(request)) return;
      // Revalidate generation and exact request again after the owner's choice.
      await client.respondApproval(request, chosen);
      ApprovalDecidedEvent? decided;
      for (var i = 0; i < 4 && current(g); i++) {
        final result = await HubRead.capture(() => api.approvalEvents(request.sessionId));
        decided = result.value
            ?.whereType<ApprovalDecidedEvent>()
            .where((e) => e.approvalId == evidence.asked!.approvalId)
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
      await refresh();
    } catch (_) {
      notice(ht('审批结果未核实，请刷新真实记录。', 'Decision not verified. Refresh actual history.'));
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

  Future<void> openApprovalSession(String id) async {
    final g = generation;
    final result = await HubRead.capture(api.sessions);
    final s = result.value?.where((s) => s.sessionId == id).firstOrNull;
    if (!current(g)) return;
    if (s == null) {
      notice(ht('无法核实原会话', 'Original session unverified'));
      return;
    }
    openSession(id, chat: hubChatSession(s));
  }

  @override
  Widget build(BuildContext context) {
    final waiting = pending;
    final questions = generation == null
        ? <UserQuestionRequest>[]
        : client.mux.pendingRequests.whereType<UserQuestionRequestedEvent>().map((e) => e.request).toList();
    final ready = generation != null;
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ht('待审批', 'Approvals'),
          ht('原生权限请求 · 只处理真实待办', 'Native permission requests'),
          action: hubRefresh(busy ? null : refresh),
        ),
        if (busy) const LinearProgressIndicator(),
        if (!ready)
          HubMessage(
            ht('连接尚未就绪，当前待审批数量未知。', 'Connection not ready; pending count unknown.'),
            error: true,
            retry: refresh,
          )
        else if (waiting.isEmpty && questions.isEmpty)
          HubMessage(ht('当前没有收到待处理的工具审批。', 'No pending tool approvals received.'), icon: Icons.verified_user_outlined),
        for (final request in waiting)
          Card(
            key: ValueKey('hub-approval-${request.eventId}'),
            margin: const EdgeInsets.fromLTRB(16, 4, 16, 4),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(request.toolName, style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 4),
                  Text(request.describe(AppLocale.current.languageCode)),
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
          ),
        for (final question in questions)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.help_outline),
              title: Text(question.questions.firstOrNull?.header ?? ht('待主人确认', 'Owner confirmation needed')),
              subtitle: Text(
                question.questions.firstOrNull?.question ??
                    ht('请在原会话查看实际确认请求。', 'Review actual request in the original session.'),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => unawaited(openApprovalSession(question.sessionId)),
            ),
          ),
        HubSectionTitle(
          ht('已处理', 'Resolved'),
          ht('最近 $sampled 个会话，每个最多 80 条消息的原生审批事件', 'Last $sampled sessions · up to 80 messages each'),
        ),
        if (!loaded) hubLoading(),
        if (failures > 0)
          HubMessage(
            ht('部分历史读取失败，以下不是全部历史。', 'Some history is unavailable; results are partial.'),
            error: true,
            retry: refresh,
          ),
        if (loaded && history.isEmpty && failures == 0)
          HubMessage(ht('所读取范围内暂无已处理审批。', 'No resolved approvals in this window.'), icon: Icons.history),
        for (final r in history)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              key: ValueKey('approval-history-${r.session}-${r.decision.seq}'),
              leading: const Icon(Icons.fact_check_outlined),
              title: Text(r.asked?.toolName ?? ht('审批记录', 'Approval record')),
              subtitle: Text('${outcomeLabel(r.decision.outcome)} · ${hubWhen(r.decision.time)}'),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => unawaited(openApprovalSession(r.session)),
            ),
          ),
        if (total > limit)
          TextButton(
            onPressed: busy
                ? null
                : () {
                    limit += 8;
                    unawaited(refresh());
                  },
            child: Text(ht('加载更早会话的审批', 'Scan older sessions')),
          ),
      ],
    );
  }
}

class HubComputerTab extends HubHostTab {
  const HubComputerTab({super.key, required super.client, required super.boundHost});
  @override
  ConsumerState<HubComputerTab> createState() => _ComputerState();
}

class _ComputerState extends HubHostState<HubComputerTab> {
  HubRead<List<MuseTask>>? tasks;
  HubRead<List<SessionSummary>>? sessions;
  bool busy = false;
  Timer? timer;
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
    timer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (ModalRoute.of(context)?.isCurrent == true) unawaited(refresh());
    });
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> refresh() async {
    if (busy || !hostCurrent()) return;
    setState(() => busy = true);
    final g = generation;
    final t = HubRead.capture(api.tasks), s = HubRead.capture(api.sessions);
    final result = (await t, await s);
    if (!mounted) return;
    setState(() {
      busy = false;
      if (generation == null || !hostCurrent() || (g != null && !identical(generation, g))) {
        tasks = const HubRead(null, failed: true);
        sessions = const HubRead(null, failed: true);
      } else {
        tasks = result.$1;
        sessions = result.$2;
      }
    });
  }

  Future<void> view(MuseTask task) async {
    final g = generation;
    try {
      final latest = await readMuseTask(client, task.taskId);
      if (!mounted || !current(g)) return;
      final browser = latest.browser;
      if (browser == null || browser.id != task.browser?.id || !browser.active) {
        notice(ht('浏览器状态已变化，当前没有可打开的画面。', 'Browser changed; no current view.'));
        await refresh();
        return;
      }
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) =>
              _BoundBrowserViewer(client: client, boundHost: widget.boundHost, ownerGeneration: g!, initial: browser),
        ),
      );
      await refresh();
    } catch (_) {
      notice(ht('无法连接真实画面，请刷新后重试。', 'Actual view unavailable. Refresh.'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final browsers = tasks?.value?.where((t) => t.browser != null).toList() ?? [];
    final active = browsers.where((t) => t.browser!.active).toList();
    final work = sessions?.value?.where((s) => s.running && !hubChatSession(s) && !s.isSubagent).toList() ?? [];
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ht('电脑', 'Computer'),
          ht('宿主实时浏览与工作会话', 'Live Host browser and Work'),
          action: hubRefresh(busy ? null : refresh),
        ),
        if (busy) const LinearProgressIndicator(),
        if (tasks == null)
          hubLoading()
        else ...[
          if (tasks!.failed)
            HubMessage(
              ht('浏览器索引不可用，不能确认画面状态。', 'Browser index unavailable; view state unknown.'),
              error: true,
              retry: refresh,
            ),
          if (!tasks!.failed && active.isEmpty)
            HubMessage(
              ht(
                '当前没有可观看的浏览器画面。普通任务正在执行也不代表存在可视画面。',
                'No viewable browser right now. Running Work alone does not imply a screen.',
              ),
              icon: Icons.desktop_windows_outlined,
            ),
          for (final t in browsers)
            Card(
              margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
              child: ListTile(
                key: ValueKey('computer-browser-${t.taskId}'),
                leading: const Icon(Icons.language),
                title: Text(t.goal, maxLines: 2, overflow: TextOverflow.ellipsis),
                subtitle: Text(
                  '${t.browser!.host} · ${t.browser!.label}\n${t.browser!.active ? ht('打开才会连接并验证真实画面', 'Open to verify live frames') : ht('当前不可观看', 'Not viewable now')}',
                ),
                trailing: t.browser!.active ? const Icon(Icons.chevron_right) : null,
                onTap: t.browser!.active ? () => unawaited(view(t)) : null,
              ),
            ),
        ],
        HubSectionTitle(
          ht('正在执行的 Work', 'Running Work'),
          ht('进入原会话查看真实工具、日志与控制', 'Open original session for tools, logs and controls'),
        ),
        if (sessions?.failed == true)
          HubMessage(ht('Work 目录读取失败。', 'Work directory unavailable.'), error: true, retry: refresh)
        else if (sessions != null && work.isEmpty)
          HubMessage(ht('当前没有运行中的顶层 Work。', 'No running top-level Work.'), icon: Icons.terminal),
        for (final s in work)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.terminal),
              title: Text(s.title ?? ht('未命名会话', 'Untitled session')),
              subtitle: Text(hubWhen(s.updatedAt)),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => openSession(s.sessionId),
            ),
          ),
      ],
    );
  }
}

/// Retire the old native viewer on scope loss or missing real browser
/// identity. A cached WebView frame must never look like the active Host.
class _BoundBrowserViewer extends ConsumerStatefulWidget {
  const _BoundBrowserViewer({
    required this.client,
    required this.boundHost,
    required this.ownerGeneration,
    required this.initial,
  });
  final DshClient client;
  final HostRef boundHost;
  final MuxGeneration ownerGeneration;
  final BrowserState initial;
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
      final task = await readMuseTask(widget.client, widget.initial.task);
      final state = task.browser;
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
        growth = values.$1;
        runs = values.$2;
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
    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        HubSectionTitle(
          ht('日程', 'Schedule'),
          ht('原生自动化任务与后台成长调度', 'Native automation and background schedule'),
          action: hubRefresh(busy ? null : refresh),
        ),
        if (busy) const LinearProgressIndicator(),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: FilledButton.tonalIcon(
            onPressed: manage,
            icon: const Icon(Icons.calendar_month_outlined),
            label: Text(ht('管理定时任务与提醒', 'Manage tasks & reminders')),
          ),
        ),
        ...switch (native) {
          AsyncData(:final value) when value == null => [
            HubMessage(ht('宿主自动化目录尚不可用。', 'Native schedule catalog unavailable.'), error: true, retry: refresh),
          ],
          AsyncData(:final value) => [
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
                    : schedule['scheduled'] == true
                    ? ht('有计划运行', 'Scheduled')
                    : ht('未计划运行', 'Not scheduled'),
              ),
              subtitle: Text(
                '${ht('下次', 'Next')} ${hubWhen(hubDate(schedule['nextRunAt']))}\n${hubString(schedule['planNote']) ?? ''}',
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () async {
                await openGrowthSettings(context, ZyLifeApi(client));
                if (mounted) await refresh();
              },
            ),
          ),
        HubSectionTitle(ht('后台执行历史', 'Background run history'), ht('最近 20 条宿主真实运行记录', 'Latest 20 actual Host runs')),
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
