// Muse Chat→Work task bridge (client side, ZY-MUSE-MVP-01).
//
// Talks to the D-side `muse-tasks` bridge mounted under `/dsh-go/v1/muse/tasks`
// (contract: docs/design/muse-tasks-bridge.md). This is a thin, strictly
// validated client: it never fakes progress, never approves on the user's
// behalf, and never stores chat text beyond the goal the user confirmed.
//
// Safety follows the existing in-repo bridge clients (see muse_progress.dart):
// loopback-only, bounded bodies, allow-listed statuses, and no redirects.

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/sessions_state.dart';

/// Stable task status values from the bridge (D contract §5).
enum MuseTaskStatus { pending, running, waitingApproval, completed, failed }

MuseTaskStatus? _status(String? value) => switch (value) {
  'pending' => MuseTaskStatus.pending,
  'running' => MuseTaskStatus.running,
  'waiting_approval' => MuseTaskStatus.waitingApproval,
  'completed' => MuseTaskStatus.completed,
  'failed' => MuseTaskStatus.failed,
  _ => null,
};

/// A validated view of one bridge task. Only fields E actually needs are kept.
class MuseTask {
  const MuseTask({
    required this.taskId,
    required this.requestId,
    required this.chatSessionId,
    required this.goal,
    required this.status,
    this.outcome,
    this.detail,
    this.workSessionId,
    this.workLink,
    this.workCreated,
    this.summary,
    this.pendingApproval = false,
  });

  final String taskId;
  final String requestId;
  final String chatSessionId;
  final String goal;
  final MuseTaskStatus status;
  final String? outcome;
  final String? detail;
  final String? workSessionId;
  final String? workLink;
  /// The bridge's `work.created` value: true proves this handoff created the
  /// Work session; false means it attached an existing session; null means the
  /// bridge did not report it. Never infer a new session from a top-level
  /// submit `created` or from a missing field.
  final bool? workCreated;
  final String? summary;

  /// True when the native Host is waiting on an approval. The bridge never
  /// approves; E must point the user back to the Work session to decide.
  final bool pendingApproval;

  bool get isTerminal =>
      status == MuseTaskStatus.completed || status == MuseTaskStatus.failed;
}

final _requestId = RegExp(r'^[A-Za-z0-9_-]{8,128}$');
final _sessionId = RegExp(r'^[ -~]{1,200}$');
final _taskId = RegExp(r'^muse-[A-Za-z0-9_-]{1,64}$');
const _maxBody = 256 * 1024;

Object? _jsonBody(List<int> bytes) {
  if (bytes.length > _maxBody) throw const FormatException('too large');
  return jsonDecode(utf8.decode(bytes));
}

DshConnection _connection(DshClient client) {
  if (!client.canReachDshGo) throw StateError('dsh-go unavailable');
  final connection = client.connection;
  // The bridge is owner-authenticated (Host login cookie + same-origin
  // Origin). Loopback keeps working as before; a remote Host is accepted only
  // over HTTPS with that owner cookie, so a goal and its receipt never travel
  // in clear text or anonymously.
  final loopback = ['127.0.0.1', '::1'].contains(connection.baseUri.host);
  if (!loopback && (connection.baseUri.scheme != 'https' || !connection.hasCookie)) {
    throw StateError('scope');
  }
  return connection;
}

/// What the capability probe learned about `muse-tasks` on this Host.
enum MuseTasksSupport {
  /// The Host declares the capability.
  available,

  /// The Host answered and does not declare it (an older bridge).
  absent,

  /// The probe itself failed. This is not "absent": falling back to the legacy
  /// Work path here would report success for a task that never reached the
  /// bridge.
  unknown,
}

Future<MuseTasksSupport> museTasksSupport(DshClient client) async {
  try {
    final caps = await client.readDshGoBridgeCapabilities();
    if (caps == null) return MuseTasksSupport.absent;
    return caps.capabilities.contains('muse-tasks') ? MuseTasksSupport.available : MuseTasksSupport.absent;
  } catch (_) {
    return MuseTasksSupport.unknown;
  }
}

/// Whether the connected Host exposes the `muse-tasks` capability. Older
/// Hosts simply lack the name and the Chat-side task affordance stays off.
/// Callers that must not silently take the legacy path use
/// [museTasksSupport] instead.
Future<bool> museTasksAvailable(DshClient client) async =>
    (await museTasksSupport(client)) == MuseTasksSupport.available;

/// Validate one `task` object from the bridge into [MuseTask].
MuseTask _task(Map<String, dynamic> map) {
  final taskId = map['taskId'] as String?;
  final requestId = map['requestId'] as String?;
  final chat = map['chat'];
  final chatSessionId = chat is Map ? chat['sessionId'] as String? : null;
  final goal = map['goal'] as String?;
  final status = _status(map['status'] as String?);
  if (taskId == null || !_taskId.hasMatch(taskId) ||
      requestId == null || !_requestId.hasMatch(requestId) ||
      chatSessionId == null || !_sessionId.hasMatch(chatSessionId) ||
      goal == null || goal.isEmpty || goal.length > 8000 ||
      status == null) {
    throw const FormatException('invalid task');
  }
  final work = map['work'];
  String? workSessionId, workLink;
  bool? workCreated;
  if (work is Map) {
    final s = work['sessionId'] as String?;
    if (s != null && s.isNotEmpty) workSessionId = s;
    final link = work['link'] as String?;
    if (link != null && link.startsWith('dsh-work://session/')) workLink = link;
    final created = work['created'];
    if (created is bool) workCreated = created;
  }
  final receipt = map['receipt'];
  String? summary;
  if (status == MuseTaskStatus.completed && receipt is Map) {
    final text = receipt['summary'] as String?;
    if (text != null && text.isNotEmpty) summary = text;
  }
  final pending = (map['pendingInput'] as List?)?.isNotEmpty == true;
  return MuseTask(
    taskId: taskId,
    requestId: requestId,
    chatSessionId: chatSessionId,
    goal: goal,
    status: status,
    outcome: map['outcome'] as String?,
    detail: map['detail'] as String?,
    workSessionId: workSessionId,
    workLink: workLink,
    workCreated: workCreated,
    summary: summary,
    pendingApproval: pending,
  );
}

/// Result of a submit: the task plus whether this call created it (201).
class MuseTaskSubmit {
  const MuseTaskSubmit(this.task, this.created);
  final MuseTask task;
  final bool created;
}

/// Submit a confirmed goal. [requestId] MUST be persisted by the caller and
/// reused for every retry of the same confirmation; it is the idempotency key.
/// The bridge may attach to an existing Work session via [workSessionId], or
/// (recommended) create a fresh isolated Work session when it is null.
Future<MuseTaskSubmit> submitMuseTask(
  DshClient client, {
  required String requestId,
  required String chatSessionId,
  String? chatScope,
  required String goal,
  String? title,
  String? workSessionId,
}) async {
  if (!_requestId.hasMatch(requestId) ||
      !_sessionId.hasMatch(chatSessionId) ||
      goal.trim().isEmpty || goal.length > 8000) {
    throw const FormatException('invalid submit');
  }
  final chat = <String, Object>{'sessionId': chatSessionId};
  if (chatScope != null && chatScope.isNotEmpty) chat['scope'] = chatScope;
  final work = <String, Object>{};
  if (workSessionId != null && workSessionId.isNotEmpty) {
    work['sessionId'] = workSessionId;
  }
  final body = <String, Object>{
    'v': 1,
    'requestId': requestId,
    'chat': chat,
    'goal': goal,
    'work': work,
  };
  if (title != null && title.isNotEmpty) body['title'] = title;

  final response = await _connection(client).postJson(
    '/dsh-go/v1/muse/tasks',
    body,
    timeout: const Duration(seconds: 20),
  );
  if (response.statusCode != 200 && response.statusCode != 201) {
    throw StateError('submit failed: ${response.statusCode}');
  }
  final data = _jsonBody(response.body) as Map<String, dynamic>;
  if (data['v'] != 1 || data['task'] is! Map) throw const FormatException('bad submit body');
  return MuseTaskSubmit(_task(data['task'] as Map<String, dynamic>), response.statusCode == 201);
}

/// Read the live state of one task. Throws when the Host is offline so the
/// caller shows "waiting for host" instead of a stale cached status.
Future<MuseTask> readMuseTask(DshClient client, String taskId) async {
  if (!_taskId.hasMatch(taskId)) throw const FormatException('bad taskId');
  final response = await _connection(client).get(
    '/dsh-go/v1/muse/tasks/$taskId',
    timeout: const Duration(seconds: 15),
  );
  if (response.statusCode != 200) throw StateError('read failed: ${response.statusCode}');
  final data = _jsonBody(response.body) as Map<String, dynamic>;
  if (data['v'] != 1 || data['task'] is! Map) throw const FormatException('bad task body');
  return _task(data['task'] as Map<String, dynamic>);
}

/// Status questions never submit work or send a prompt.
bool museStatusQuestion(String raw) => RegExp(
  r'^(?:查到(?:了)?(?:没(?:有)?|吗)|查得怎么样了?|有结果了?吗|进展如何|做完了?吗|完成了?吗|结果呢|查好了吗)[？?！!。]*$',
).hasMatch(raw.trim());

Future<MuseTask?> latestMuseTask(DshClient client, String chat, {String? scope}) async {
  // The Host orders by creation time, including after reconnect.
  final tasks = await listMuseTasks(client, chatSessionId: chat, scope: scope, limit: 1);
  if (tasks.isEmpty) return null;
  if (tasks.first.chatSessionId != chat) throw const FormatException('unrelated task');
  return tasks.first;
}

/// Find tasks for a Chat session after the app reopens.
Future<List<MuseTask>> listMuseTasks(
  DshClient client, {
  required String chatSessionId,
  String? scope,
  int limit = 20,
}) async {
  if (!_sessionId.hasMatch(chatSessionId)) throw const FormatException('bad chatSessionId');
  if (limit < 1 || limit > 50) throw const FormatException('bad limit');
  final query = <String, String>{'chatSessionId': chatSessionId, 'limit': '$limit'};
  if (scope != null && scope.isNotEmpty) query['scope'] = scope;
  final response = await _connection(client).get(
    '/dsh-go/v1/muse/tasks',
    query: query,
    timeout: const Duration(seconds: 15),
  );
  if (response.statusCode != 200) throw StateError('list failed: ${response.statusCode}');
  final data = _jsonBody(response.body) as Map<String, dynamic>;
  if (data['v'] != 1 || data['tasks'] is! List) throw const FormatException('bad list body');
  return [
    for (final item in data['tasks'] as List)
      if (item is Map) _task(Map<String, dynamic>.from(item)),
  ];
}

/// Build the idempotency key for one confirmed Chat work offer. The caller
/// persists it and MUST reuse it on every retry of that same confirmation.
String newMuseRequestId() {
  final random = Random.secure();
  return 'chatreq-${base64Url.encode(List.generate(18, (_) => random.nextInt(256)))}';
}

/// Submit a confirmed Chat work offer through the D-side `muse-tasks` bridge.
/// Returns the bridge taskId (persist as `T<taskId>`) or null when this Host
/// does not expose `muse-tasks` (caller falls back to the legacy path). The
/// goal is the confirmed sentence verbatim: no "工作：" prefix is added —
/// prefix parsing belongs to the Chat side only (D contract §6).
Future<String?> dispatchMuseTask(
  DshClient client, {
  required String requestId,
  required String chatSessionId,
  required String goal,
  String? chatScope,
  String? workSessionId,
}) async {
  if (!await museTasksAvailable(client)) return null;
  final result = await submitMuseTask(
    client,
    requestId: requestId,
    chatSessionId: chatSessionId,
    chatScope: chatScope,
    goal: goal,
    workSessionId: workSessionId,
  );
  return result.task.taskId;
}

/// Open the real Work session behind a Muse task/receipt card. Selecting the
/// session first and then switching to the Chat/Work tab is the same path the
/// overview "recent" rows use, so the Work page never shows a stale session.
/// [ref] is a WidgetRef (from a Consumer widget), never a bare ProviderContainer.
void openMuseWork(WidgetRef ref, String session) {
  ref.read(currentSessionProvider.notifier).select(session);
  ref.read(homeTabProvider.notifier).select(HomeTab.chat);
}

/// Live view of one submitted task, read from the bridge on every watch so the
/// card never presents a stale local status as the real one. When the Host is
/// offline the read throws and the card shows "waiting for host" instead of a
/// fake completion.
final museTaskProvider = FutureProvider.family<MuseTask, String>((ref, taskId) async {
  final client = ref.watch(activeConnectionProvider).asData?.value?.client;
  if (client == null) throw StateError('offline');
  return readMuseTask(client, taskId);
});

String _statusLabel(MuseTaskStatus status, L10n l) => switch (status) {
  MuseTaskStatus.pending => l.musePending,
  MuseTaskStatus.running => l.museRunning,
  MuseTaskStatus.waitingApproval => l.activityWaitingApproval,
  MuseTaskStatus.completed => l.museCompleted,
  MuseTaskStatus.failed => l.museFailed,
};

class MuseTaskCard extends ConsumerStatefulWidget {
  const MuseTaskCard({super.key, required this.taskId, required this.session});
  final String taskId;
  final String session;

  @override
  ConsumerState<MuseTaskCard> createState() => _MuseTaskCardState();
}

class _MuseTaskCardState extends ConsumerState<MuseTaskCard> with WidgetsBindingObserver {
  static const _refreshEvery = Duration(seconds: 2);
  Timer? _refresh;
  MuseTask? _last;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _refresh?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refreshTask();
  }

  void _refreshTask() {
    if (!mounted) return;
    ref.invalidate(museTaskProvider(widget.taskId));
  }

  void _poll(MuseTask? task) {
    final shouldPoll = task != null && !task.isTerminal;
    if (shouldPoll) {
      _refresh ??= Timer.periodic(_refreshEvery, (_) => _refreshTask());
    } else {
      _refresh?.cancel();
      _refresh = null;
    }
  }

  Future<void> _showDetails(L10n l, MuseTask? task) {
    final lines = <String>[
      '${l.museSession} · ${task?.workSessionId ?? widget.session}',
      if (task != null) '${l.museReceipt} · ${task.requestId}',
      'ID · ${widget.taskId}',
    ];
    return showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.commonDetails),
        content: SingleChildScrollView(child: SelectableText(lines.join('\n'))),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text(MaterialLocalizations.of(ctx).okButtonLabel),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final asyncTask = ref.watch(museTaskProvider(widget.taskId));
    final value = asyncTask.asData?.value;
    if (value != null) _last = value;
    final task = value ?? _last;
    _poll(task);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (task != null)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      _statusLabel(task.status, l),
                      style: TextStyle(color: colors.primary, fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (!task.isTerminal)
                    const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                ],
              ),
            if (task != null && !task.isTerminal)
              const Padding(
                padding: EdgeInsets.only(top: 6),
                child: LinearProgressIndicator(minHeight: 2),
              ),
            if (task == null && asyncTask.isLoading)
              Text(l.musePending, style: TextStyle(color: colors.onSurfaceVariant)),
            if (task == null && asyncTask.hasError) Text(l.museOffline),
            if (task != null && asyncTask.hasError) Text(l.museOffline),
            if (task?.summary != null) SelectableText(task!.summary!),
            if (task?.detail != null) SelectableText(task!.detail!),
            const SizedBox(height: 6),
            Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                if (task != null)
                  OutlinedButton.icon(
                    key: const ValueKey('muse-open-work'),
                    onPressed: () {
                      final target = task.workSessionId;
                      if (target != null && target.isNotEmpty) openMuseWork(ref, target);
                    },
                    icon: const Icon(Icons.open_in_new, size: 16),
                    label: Text(l.navChat),
                  ),
                TextButton(
                  key: const ValueKey('muse-task-details'),
                  onPressed: () => _showDetails(l, task),
                  child: Text(l.commonDetails),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
