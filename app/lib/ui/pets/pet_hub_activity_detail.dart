import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../companion/companion_reply.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../companion/muse_main_chat_api.dart';
import '../companion/muse_tasks.dart';
import 'pet_hub_data.dart';
import 'pet_hub_tabs.dart';

class HubActivityAction {
  const HubActivityAction(this.sessionId, {required this.chat, this.taskId, this.workId});
  final String sessionId;
  final bool chat;
  final String? taskId, workId;
}

/// A private, scope-fenced read-only sheet, not a navigation action. It opens
/// immediately, then reads the native session log without starting its agent.
class HubActivityDetail extends ConsumerStatefulWidget {
  const HubActivityDetail({
    super.key,
    required this.row,
    required this.client,
    required this.boundHost,
    required this.ownerGeneration,
  });
  final HubActivityRow row;
  final DshClient client;
  final HostRef boundHost;
  final MuxGeneration ownerGeneration;
  @override
  ConsumerState<HubActivityDetail> createState() => _HubActivityDetailState();
}

class _HubActivityDetailState extends ConsumerState<HubActivityDetail> {
  late final api = PetHubHost(widget.client);
  late final mainApi = MuseMainChatApi(widget.client);
  MuseTask? task;
  SessionSummary? work, chat;
  MuseMainChat? pointer;
  String? logSession;
  List<SessionLogEvent> events = [];
  int? cursor, before;
  bool more = false,
      busy = true,
      readingPage = false,
      failed = false,
      logFailed = false,
      mainFailed = false,
      changing = false,
      retired = false;
  String? bindError;
  StreamSubscription<DshConnectionState>? states;
  int epoch = 0;

  bool get current =>
      mounted &&
      !retired &&
      ref.read(activeHostProvider) == widget.boundHost &&
      identical(ref.read(activeConnectionProvider).asData?.value?.client, widget.client) &&
      widget.client.mux.state == DshConnectionState.connected &&
      identical(widget.client.mux.generation, widget.ownerGeneration);

  @override
  void initState() {
    super.initState();
    states = widget.client.mux.states.listen((_) {
      if (mounted && !current) setState(() => retired = true);
    });
    unawaited(load());
  }

  @override
  void dispose() {
    unawaited(states?.cancel());
    super.dispose();
  }

  Future<void> load() async {
    if (!current) return;
    final e = ++epoch;
    setState(() {
      busy = true;
      readingPage = false;
      failed = false;
      logFailed = false;
      mainFailed = false;
      pointer = null;
    });
    final directory = HubRead.capture(api.sessions);
    final taskRead = widget.row.task == null
        ? Future.value(const HubRead<MuseTask>(null))
        : HubRead.capture(() => readMuseTask(widget.client, widget.row.task!.taskId));
    final results = (await directory, await taskRead);
    if (!current || e != epoch) return;
    final t = results.$2.value;
    final lookup = {for (final s in results.$1.value ?? <SessionSummary>[]) s.sessionId: s};
    final native = widget.row.task == null ? lookup[widget.row.session?.sessionId] : lookup[t?.workSessionId];
    final initial = widget.row.task;
    final workflow = initial?.isNativeWorkflow == true || t?.isNativeWorkflow == true;
    final workflowIdentity = workflow && initial != null && t != null &&
        initial.taskId == t.taskId && initial.nativeWorkflowId == t.nativeWorkflowId &&
        initial.nativeWorkflowJobId == t.nativeWorkflowJobId &&
        initial.workSessionId == t.workSessionId &&
        initial.chatSessionId == t.chatSessionId && hubNativeWorkflowChild(t, native);
    final c = widget.row.task == null ? native : lookup[t?.chatSessionId];
    final target = native == null || (workflow && !workflowIdentity)
        ? null
        : t == null || t.workCreated == true || t.nativeTurn != null
        ? native.sessionId
        : null;
    setState(() {
      task = workflow && !workflowIdentity ? null : t;
      work = !workflow && native != null && !hubChatSession(native) ? native : null;
      chat = c != null && hubChatSession(c) && !c.isSubagent && c.parentSessionId == null && (!workflow || workflowIdentity) ? c : null;
      failed = results.$1.failed || results.$2.failed || (widget.row.task == null && native == null) || (workflow && !workflowIdentity);
      if (target != logSession) {
        events = [];
        cursor = before = null;
        more = false;
      }
      logSession = target;
      busy = false;
    });
    if (chat != null) unawaited(readMain(e));
    if (target != null) await readPage(reset: true, operation: e);
  }

  Future<void> readMain(int e) async {
    final result = await HubRead.capture(() => mainApi.read(previouslySupported: pointer != null));
    if (!current || e != epoch) return;
    setState(() {
      pointer = result.value;
      mainFailed = result.failed;
    });
  }

  Future<void> readPage({bool reset = false, int? operation}) async {
    final target = logSession, e = operation ?? epoch;
    if (!current || target == null || readingPage || (!reset && !more)) return;
    setState(() {
      readingPage = true;
      logFailed = false;
    });
    final result = await HubRead.capture(
      () => hubSessionHistory(widget.client, target, cursor: reset ? null : cursor, beforeSeq: reset ? null : before),
    );
    if (!current || e != epoch) return;
    setState(() {
      readingPage = false;
      logFailed = result.failed;
      final value = result.value;
      if (value == null) return;
      final merged = <int, SessionLogEvent>{
        if (!reset)
          for (final event in events) event.seq: event,
        for (final event in value.events) event.seq: event,
      };
      events = merged.values.toList()..sort((a, b) => a.seq.compareTo(b.seq));
      cursor = value.cursor;
      more = value.hasMore;
      before = value.nextBeforeSeq;
    });
  }

  Future<void> setMain() async {
    final p = pointer, c = chat;
    if (!current ||
        p == null ||
        c == null ||
        changing ||
        task?.isNativeWorkflow == true ||
        !hubChatSession(c) ||
        c.isSubagent ||
        c.parentSessionId != null ||
        p.sessionId == c.sessionId) {
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(ht('设为主聊天？', 'Make this the main Chat?')),
        content: Text(
          ht(
            '以后各设备将恢复此聊天。原聊天会完整保留，不会合并或删除。',
            'All devices will resume this Chat. The previous history is retained, not merged or deleted.',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ht('取消', 'Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(ht('确认设为主聊天', 'Confirm main Chat'))),
        ],
      ),
    );
    if (ok != true || !current) return;
    setState(() {
      changing = true;
      bindError = null;
    });
    try {
      await mainApi.bind(p, c.sessionId);
      final fresh = await mainApi.read(previouslySupported: true);
      if (!current) return;
      if (fresh?.scopeId != p.scopeId || fresh?.status != MuseMainChatStatus.bound || fresh?.sessionId != c.sessionId) {
        throw const FormatException('main pointer not verified');
      }
      setState(() => pointer = fresh);
    } catch (_) {
      if (!current) return;
      setState(
        () => bindError = ht(
          '未核实切换成功。已重新读取主聊天，请确认后再操作。',
          'Binding unverified. Main Chat was re-read; check before retrying.',
        ),
      );
      await readMain(epoch);
    } finally {
      if (current) setState(() => changing = false);
    }
  }

  List<({String role, String text, DateTime time})> get visible {
    final targetTurn = task?.nativeTurn;
    int? activeTurn;
    final out = <({String role, String text, DateTime time})>[];
    for (final event in events) {
      if (event is TurnStartedEvent) activeTurn = event.turn;
      if (event is UserMessageEvent && event.isHumanPrompt && (targetTurn == null || activeTurn == targetTurn)) {
        final text = hubSafeText(event.message.text);
        if (text.trim().isNotEmpty) out.add((role: task?.isNativeWorkflow == true ? ht('子任务输入', 'Child input') : ht('主人', 'Owner'), text: text, time: event.time));
        final files =
            event.message.parts.whereType<FilePart>().length + event.message.parts.whereType<ImagePart>().length;
        if (files > 0) {
          out.add((
            role: task?.isNativeWorkflow == true ? ht('子任务输入', 'Child input') : ht('主人', 'Owner'),
            text: ht('$files 个附件（在原会话查看）', '$files attachments (open original session)'),
            time: event.time,
          ));
        }
      } else if (event is AssistantMessageEvent && (targetTurn == null || event.turn == targetTurn)) {
        final text = hubSafeText(companionWithoutMarks(event.message.text));
        if (text.trim().isNotEmpty) out.add((role: task?.isNativeWorkflow == true ? ht('子Agent', 'Sub-agent') : ht('知遥', 'ZhiYao'), text: text, time: event.time));
      } else if (event is ToolCallEvent && (targetTurn == null || event.turn == targetTurn)) {
        out.add((role: ht('原生工具', 'Native tool'), text: hubSafeText(event.name), time: event.time));
      } else if (event is ToolResultEvent &&
          !event.isSurfaceReplacement &&
          (targetTurn == null || event.turn == targetTurn)) {
        // Do not display unbounded tool stdout, file contents, hidden reasoning,
        // injected context or network responses in a compact activity sheet.
        out.add((
          role: ht('工具结果', 'Tool result'),
          text: event.isError
              ? ht('返回错误（详细内容见原会话）', 'Error returned (details in original session)')
              : ht('已返回（详细内容见原会话）', 'Returned (details in original session)'),
          time: event.time,
        ));
      }
    }
    return out.reversed.toList();
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(activeHostProvider);
    ref.watch(activeConnectionProvider.select((c) => c.asData?.value?.client));
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: .72,
      minChildSize: .4,
      maxChildSize: .95,
      builder: (context, scroll) {
        final rows = visible;
        final t = task, c = chat, w = work;
        return Column(
          key: const ValueKey('pet-hub-activity-detail'),
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Row(
                children: [
                  Expanded(child: Text(ht('活动详情', 'Activity detail'), style: Theme.of(context).textTheme.titleLarge)),
                  IconButton(
                    key: const ValueKey('pet-hub-activity-close'),
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close),
                    tooltip: ht('关闭', 'Close'),
                  ),
                ],
              ),
            ),
            Expanded(
              child: ListView(
                controller: scroll,
                padding: EdgeInsets.fromLTRB(16, 4, 16, 24 + MediaQuery.viewPaddingOf(context).bottom),
                children: [
                  if (!current)
                    HubMessage(
                      ht('宿主连接已变化，原记录已隐藏。', 'Host connection changed; previous records are hidden.'),
                      error: true,
                    )
                  else ...[
                    Text(hubSafeText(t?.goal ?? widget.row.title), style: Theme.of(context).textTheme.titleMedium),
                    Text('${hubActivitySource(widget.row.source)} · ${hubWhen(widget.row.when)}'),
                    hubRefreshProgress(busy || readingPage || changing),
                    if (busy) hubLoading(),
                    if (failed)
                      HubMessage(
                        ht('任务或会话详情未能完整读取。', 'Activity details could not be read completely.'),
                        error: true,
                        retry: load,
                      ),
                    if (t != null) ...[
                      const SizedBox(height: 10),
                      Text(hubTaskStatus(t), style: Theme.of(context).textTheme.labelLarge),
                      if ((t.receipt?.summary ?? t.summary) case final text?) SelectableText(hubSafeText(text)),
                      if (t.detail case final text?) SelectableText(hubSafeText(text)),
                      if (t.isNativeWorkflow)
                        Text(ht('此为原生工作流子任务的只读记录；不是独立聊天或手动Work，成果以父聊天真实交付为准。', 'Read-only native workflow child; not another Chat or manual Work. See the original Chat for actual delivery.')),
                      if (!t.isNativeWorkflow && t.receipt == null && t.detail == null)
                        Text(ht('暂无可核验结果回执。', 'No verified result receipt yet.')),
                      Text('${t.isNativeWorkflow ? ht('记录编号', 'Record ID') : ht('任务编号', 'Task ID')}: ${t.taskId}'),
                      if (w != null && logSession == null)
                        Text(
                          ht(
                            '关联到既有 Work，未核实本次执行轮次；仅显示此任务回执。',
                            'Reused Work; this task’s turn is unverified. Only its receipt is shown.',
                          ),
                        ),
                    ],
                    const SizedBox(height: 12),
                    if (c != null || w != null)
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        children: [
                          if (c != null)
                            OutlinedButton.icon(
                              key: const ValueKey('pet-hub-open-chat-preview'),
                              onPressed: () => Navigator.pop(
                                context,
                                HubActivityAction(c.sessionId, chat: true, taskId: t?.isNativeWorkflow == true ? null : t?.taskId, workId: w?.sessionId),
                              ),
                              icon: const Icon(Icons.chat_bubble_outline),
                              label: Text(t?.isNativeWorkflow == true ? ht('打开原主聊天', 'Open original Chat') : ht('打开聊天', 'Open Chat')),
                            ),
                          if (w != null)
                            OutlinedButton.icon(
                              key: const ValueKey('pet-hub-open-work'),
                              onPressed: () => Navigator.pop(context, HubActivityAction(w.sessionId, chat: false)),
                              icon: const Icon(Icons.terminal),
                              label: Text(ht('打开 Work', 'Open Work')),
                            ),
                          if (c != null &&
                              pointer?.status == MuseMainChatStatus.bound &&
                              pointer?.sessionId == c.sessionId)
                            Chip(
                              avatar: const Icon(Icons.check, size: 16),
                              label: Text(t?.isNativeWorkflow == true ? ht('父聊天为当前主聊天', 'Parent is main Chat') : ht('当前主聊天', 'Current main Chat')),
                            ),
                          // Bound GET omits the potentially large candidate
                          // directory. This row comes from native session/list;
                          // authenticated CAS validates the exact eligible Chat.
                          if (c != null &&
                              t?.isNativeWorkflow != true &&
                              !c.isSubagent &&
                              c.parentSessionId == null &&
                              pointer != null &&
                              pointer!.sessionId != c.sessionId)
                            FilledButton.tonal(
                              key: const ValueKey('pet-hub-set-main-chat'),
                              onPressed: changing ? null : setMain,
                              child: Text(ht('设为主聊天', 'Make main Chat')),
                            ),
                        ],
                      ),
                    if (mainFailed)
                      HubMessage(
                        ht('主聊天状态未核实，不能切换。', 'Main Chat status unverified; cannot change.'),
                        error: true,
                        retry: () => readMain(epoch),
                      ),
                    if (bindError != null) HubMessage(bindError!, error: true),
                    if (logSession != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        t?.isNativeWorkflow == true ? ht('子Agent原生记录 · 由新到旧','Native child log · newest first') : ht('原会话内容 · 由新到旧', 'Original conversation · newest first'),
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      if (readingPage && events.isEmpty) hubLoading(),
                      if (logFailed)
                        HubMessage(
                          ht('会话日志读取失败，已读记录仍保留。', 'History read failed; retrieved records remain.'),
                          error: true,
                          retry: () => readPage(reset: events.isEmpty),
                        ),
                      if (!readingPage && !logFailed && rows.isEmpty)
                        Text(ht('当前已读范围没有可展示消息。', 'No visible messages in the retrieved range.')),
                      for (final row in rows)
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${row.role} · ${hubWhen(row.time)}',
                                  style: Theme.of(context).textTheme.labelMedium,
                                ),
                                const SizedBox(height: 5),
                                SelectableText(row.text),
                              ],
                            ),
                          ),
                        ),
                      if (more)
                        TextButton(
                          key: const ValueKey('pet-hub-activity-load-older'),
                          onPressed: readingPage ? null : () => readPage(),
                          child: Text(ht('加载更早记录', 'Load older records')),
                        ),
                    ],
                  ],
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}
