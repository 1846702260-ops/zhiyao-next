import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/connection_state.dart';
import '../../state/models_state.dart';
import 'muse_tasks.dart';

const museOwnerIntentEvent = 'plugin:dsh-go-bridge/owner-intent';

enum MuseIntentPhase { proposed, submitting, accepted, completed, rejected, unknown, revoked }

class MuseOwnerIntent {
  const MuseOwnerIntent(this.id, this.phase, this.label, this.seq, this.expiresAt);
  final String id, label;
  final MuseIntentPhase phase;
  final int seq;
  final DateTime? expiresAt;
  bool get unresolved => const {
    MuseIntentPhase.proposed,
    MuseIntentPhase.submitting,
    MuseIntentPhase.accepted,
    MuseIntentPhase.unknown,
  }.contains(phase);

  static MuseOwnerIntent? decode(Map raw, int seq) {
    if (raw['v'] != 1 || seq < 0) return null;
    final id = raw['intentId'], phase = raw['phase'], label = raw['label'], expiry = raw['expiresAtMs'];
    if (id is! String ||
        !RegExp(r'^[A-Za-z0-9_.:/-]{1,180}$').hasMatch(id) ||
        phase is! String ||
        label is! String ||
        label.trim().isEmpty ||
        label.length > 240) {
      return null;
    }
    final kind = MuseIntentPhase.values.where((p) => p.name == phase).firstOrNull;
    if (kind == null) return null;
    final expires = expiry is int && expiry > 0 && expiry < 8640000000000000
        ? DateTime.fromMillisecondsSinceEpoch(expiry)
        : null;
    return MuseOwnerIntent(id, kind, label.trim(), seq, expires);
  }
}

class MuseOwnerIntentSnapshot {
  const MuseOwnerIntentSnapshot(
    this.sessionId,
    this.coverage,
    this.items,
    this.throughSeq, {
    this.scopeId,
    this.mainRevision,
  });
  final String sessionId, coverage;
  final List<MuseOwnerIntent> items;
  final int? throughSeq, mainRevision;
  final String? scopeId;

  static MuseOwnerIntentSnapshot? decode(Object? value, String session) {
    if (value is! Map ||
        value['ok'] != true ||
        value['v'] != 1 ||
        value['sessionId'] != session ||
        !const ['bounded', 'complete', 'unknown'].contains(value['coverage']) ||
        value['items'] is! List) {
      return null;
    }
    final rows = value['items'] as List;
    if (rows.length > 256) return null;
    final items = <MuseOwnerIntent>[];
    for (final row in rows) {
      if (row is! Map || row['seq'] is! int) return null;
      final data = row['data'] is Map ? row['data'] as Map : row;
      final intent = MuseOwnerIntent.decode(data, row['seq'] as int);
      if (intent == null) return null;
      items.add(intent);
    }
    final through = value['throughSeq'];
    return MuseOwnerIntentSnapshot(
      session,
      value['coverage'] as String,
      items,
      through is int && through >= 0 ? through : null,
      scopeId: value['scopeId'] is String ? value['scopeId'] as String : null,
      mainRevision: value['mainRevision'] is int ? value['mainRevision'] as int : null,
    );
  }
}

Future<MuseOwnerIntentSnapshot?> fetchMuseOwnerIntents(DshClient client, String session) async {
  final connection = client.connection;
  if (!client.canReachDshGo ||
      !connection.hasCookie ||
      (!const ['127.0.0.1', '::1'].contains(connection.baseUri.host) && connection.baseUri.scheme != 'https')) {
    return null;
  }
  try {
    final response = await connection.get('/dsh-go/v1/zy/owner-intents', timeout: const Duration(seconds: 8));
    if (response.statusCode != 200) return null;
    return MuseOwnerIntentSnapshot.decode(jsonDecode(utf8.decode(response.body)), session);
  } on Object {
    return null;
  }
}

final museOwnerIntentSnapshotProvider = FutureProvider.autoDispose.family<MuseOwnerIntentSnapshot?, String>((
  ref,
  session,
) async {
  ref.watch(modelSelectionScopeProvider);
  final client = ref.watch(activeConnectionProvider).asData?.value?.client;
  if (client == null) return null;
  return fetchMuseOwnerIntents(client, session);
});

/// The native events are the sole fact source. A complete snapshot can
/// retire older omitted proposals; bounded/unknown reads never assert none.
class MuseOwnerIntentIndex {
  final _rows = <String, MuseOwnerIntent>{};
  Object? _scope;
  SessionLogView? _view;
  int? _epoch, _cursor;
  List<MuseOwnerIntent> update(Object scope, Iterable<SessionLogEvent> events, MuseOwnerIntentSnapshot? snapshot) {
    final view = events is SessionLogView ? events : null;
    if (_scope != scope || view == null || !identical(view, _view) || _epoch != view.epoch) {
      _scope = scope;
      _view = view;
      _epoch = view?.epoch;
      _cursor = null;
      _rows.clear();
    }
    void put(Map<String, MuseOwnerIntent> rows, MuseOwnerIntent item) {
      if ((rows[item.id]?.seq ?? -1) < item.seq) rows[item.id] = item;
    }

    final pending = view != null && _cursor != null ? view.eventsAfter(_cursor!) : events;
    for (final e in pending) {
      _cursor = e.seq;
      if (e.type != museOwnerIntentEvent) continue;
      if (MuseOwnerIntent.decode(e.data, e.seq) case final item?) put(_rows, item);
    }
    final merged = <String, MuseOwnerIntent>{};
    for (final item in snapshot?.items ?? const <MuseOwnerIntent>[]) {
      put(merged, item);
    }
    final through = snapshot?.coverage == 'complete' ? snapshot?.throughSeq : null;
    for (final item in _rows.values) {
      if (through == null || item.seq > through) put(merged, item);
    }
    final rows = merged.values.toList()..sort((a, b) => b.seq.compareTo(a.seq));
    return List.unmodifiable(rows);
  }
}

/// Chat can keep conversing while accepted Work runs. Show only native fact
/// states, not imagined running/finished based on a model promise. This is a
/// compact read-only banner, not an approval or synthetic result card.
class MuseNativeActivityPill extends StatelessWidget {
  const MuseNativeActivityPill({
    super.key,
    required this.intents,
    required this.tasks,
    required this.current,
    required this.onWork,
    this.onNativeTask,
    this.workflowCoverage,
  });
  final List<MuseOwnerIntent> intents;
  final List<MuseTask> tasks;
  final bool current;
  final ValueChanged<String> onWork;
  final ValueChanged<MuseTask>? onNativeTask;
  final String? workflowCoverage;
  bool get workflowUncertain => workflowCoverage=='bounded'||workflowCoverage=='unknown';

  bool _pending(MuseOwnerIntent i, DateTime now) =>
      i.phase == MuseIntentPhase.proposed && (i.expiresAt == null || i.expiresAt!.isAfter(now));
  bool _running(MuseTask t) => !t.isTerminal && t.nativeRunning == true && t.outcome!='unavailable' &&
      !t.admissionUnconfirmed && !t.admissionPreparing && !t.admissionRejected && !t.executionStateUnverified;
  bool get hasActivity => workflowUncertain || intents.any((i) => i.unresolved) || tasks.any((t) => !t.isTerminal || t.isNativeWorkflow);

  String _phase(MuseOwnerIntent i, bool zh, DateTime now) => switch (i.phase) {
    MuseIntentPhase.proposed => _pending(i, now) ? (zh ? '待确认' : 'Confirm') : (zh ? '确认已过期，待核实' : 'Expired, recheck'),
    MuseIntentPhase.submitting => zh ? '提交中' : 'Submitting',
    MuseIntentPhase.accepted => zh ? '已受理，非完成' : 'Accepted, not complete',
    MuseIntentPhase.completed => zh ? '宿主已记录完成' : 'Host recorded complete',
    MuseIntentPhase.rejected => zh ? '未受理' : 'Rejected',
    MuseIntentPhase.unknown => zh ? '结果待核实' : 'Outcome unknown',
    MuseIntentPhase.revoked => zh ? '已撤销' : 'Revoked',
  };

  String _taskState(MuseTask t, bool zh) {
    if (t.admissionLabel(zh,detailed:true) case final label?) return label;
    if (t.isNativeWorkflow) {
      if (t.outcome == 'unavailable') return zh ? '子Agent状态待核实' : 'Sub-agent state unverified';
      if (t.controlState == 'stopped') return zh ? '子Agent已停止' : 'Sub-agent stopped';
      if (t.isTerminal) return t.status == MuseTaskStatus.completed
          ? (zh ? '原生执行已结束 · 成果见原聊天' : 'Native execution ended · see original Chat')
          : (zh ? '子Agent未完成' : 'Sub-agent failed');
      if (_running(t)) return zh ? '子Agent执行中' : 'Sub-agent running';
      if (t.pendingApproval) return zh ? '子Agent等待原生审批' : 'Sub-agent awaiting approval';
      return zh ? '子Agent等待或进度待核实' : 'Sub-agent queued or progress unverified';
    }
    if (t.status == MuseTaskStatus.waitingApproval || t.pendingApproval) return zh ? '等待原生审批' : 'Awaiting approval';
    if (_running(t)) return zh ? '后台执行中' : 'Running in Work';
    if (t.isTerminal) return zh ? '已结束，请看原任务结果' : 'Ended; inspect result';
    if (t.controlState?.contains('unknown') == true) return zh ? '受理或结果待核实' : 'Admission/outcome unverified';
    return t.workSessionId != null
        ? (zh ? '已受理，进度待核实' : 'Accepted; progress unverified')
        : (zh ? '受理待核实' : 'Admission unverified');
  }

  @override
  Widget build(BuildContext context) {
    if (!hasActivity) return const SizedBox.shrink();
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final now = DateTime.now();
    final pending = intents.where((i) => _pending(i, now)).length;
    final activeTasks = tasks.where((t) => !t.isTerminal || t.isNativeWorkflow).toList();
    final nativeCount = activeTasks.where((t) => t.isNativeWorkflow).length;
    final running = activeTasks.where(_running).length;
    final unclear = activeTasks.where((t)=>t.admissionUnconfirmed || t.executionStateUnverified).length + intents
        .where((i) => i.phase == MuseIntentPhase.unknown || i.phase == MuseIntentPhase.proposed && !_pending(i, now))
        .length;
    final preparingTasks=activeTasks.where((t)=>t.admissionPreparing).length;
    final submitted = intents
        .where((i) => i.phase == MuseIntentPhase.submitting || i.phase == MuseIntentPhase.accepted)
        .length;
    final text = !current
        ? (zh ? '上次任务状态 · 待核实' : 'Last task state · unverified')
        : [
            if (pending > 0) zh ? '待确认 $pending' : 'Confirm $pending',
            if (running > 0) zh ? '后台 $running' : 'Work $running',
            if (unclear > 0) zh ? '未核实 $unclear' : 'Unknown $unclear',
            if (preparingTasks>0) zh?'提交中 $preparingTasks':'Submitting $preparingTasks',
            if (pending + running + unclear == 0 && submitted > 0) zh ? '受理状态' : 'Admission',
            if (nativeCount > 0 && running == 0) zh ? '子任务 $nativeCount' : 'Sub-agents $nativeCount',
            if (workflowUncertain) zh?'子任务待核实':'Sub-agents unverified',
            if (!workflowUncertain && pending + running + unclear + submitted + nativeCount + preparingTasks == 0) zh ? '查看后台' : 'Work status',
          ].join(' · ');
    final colors = Theme.of(context).colorScheme;
    return Material(
      color: colors.surfaceContainerHighest.withValues(alpha: .94),
      borderRadius: BorderRadius.circular(24),
      child: InkWell(
        key: const ValueKey('muse-native-intent-status'),
        borderRadius: BorderRadius.circular(24),
        onTap: () => showModalBottomSheet<void>(
          context: context,
          useSafeArea: true,
          isScrollControlled: true,
          showDragHandle: true,
          builder: (sheet) => SafeArea(
            top: false,
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(sheet).height * .68),
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.fromLTRB(18, 0, 18, 20),
                children: [
                  Text(zh ? '任务与确认' : 'Work and confirmations', style: Theme.of(sheet).textTheme.titleLarge),
                  const SizedBox(height: 8),
                  if (!current)
                    Text(zh ? '以下为上次宿主状态，当前待核实。' : 'Last observed host state; current status is unverified.'),
                  if (workflowUncertain) Text(zh?'仅显示本次实际获取的子任务；原生任务索引尚未完整核实。':'Only retrieved child tasks are shown; native index coverage is unverified.'),
                  if (pending > 0)
                    Text(
                      zh ? '请在原对话按自然语言确认具体事项；原生权限审批仍须单独处理。' : 'Confirm the specific action naturally in the original chat; native permission approvals remain separate.',
                    ),
                  for (final intent in intents.where((i) => i.unresolved).take(12))
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(intent.label),
                      subtitle: Text(_phase(intent, zh, now)),
                      leading: const Icon(Icons.info_outline),
                    ),
                  for (final task in activeTasks.take(12))
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(task.goal, maxLines: 2, overflow: TextOverflow.ellipsis),
                      subtitle: Text(_taskState(task, zh)),
                      leading: const Icon(Icons.work_outline),
                      trailing: current && task.workSessionId != null &&
                          (!task.isNativeWorkflow || onNativeTask != null) ? const Icon(Icons.chevron_right) : null,
                      onTap: current && task.workSessionId != null &&
                          (!task.isNativeWorkflow || onNativeTask != null)
                          ? () {
                              Navigator.of(sheet).pop();
                              if (task.isNativeWorkflow) {
                                onNativeTask?.call(task);
                              } else {
                                onWork(task.workSessionId!);
                              }
                            }
                          : null,
                    ),
                ],
              ),
            ),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(pending > 0 ? Icons.pending_outlined : Icons.work_outline, size: 15, color: colors.primary),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  text,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.labelSmall,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
