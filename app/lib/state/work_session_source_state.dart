import 'dart:async';
import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'hosts_state.dart';

/// Where a Work conversation came from. [autonomous] is reserved for a later
/// autonomous-task path and is intentionally not shown in the UI yet.
enum WorkSessionSource { unknown, owner, zhiyao, autonomous }

enum WorkSessionSourceFilter { all, owner, zhiyao, unknown }

WorkSessionSource? parseWorkSessionSource(Object? value) {
  if (value is Map) value = value['source'] ?? value['kind'] ?? value['origin'];
  if (value is! String) return null;
  return switch (value) {
    'owner' => WorkSessionSource.owner,
    'zhiyao' => WorkSessionSource.zhiyao,
    'autonomous' => WorkSessionSource.autonomous,
    'unknown' => WorkSessionSource.unknown,
    _ => null,
  };
}

String workSessionHostKey(HostRef host) => jsonEncode([host.kind.name, host.id]);

String _prefsKey(String hostKey) => 'work.origin.v1.$hostKey';

class WorkSessionOrigin {
  const WorkSessionOrigin({
    this.source = WorkSessionSource.unknown,
    this.chatSessionId,
    this.taskId,
  });

  final WorkSessionSource source;

  /// The original Chat session and task id for a 知遥交办 Work session.
  final String? chatSessionId;
  final String? taskId;

  bool get canReturnToChat => chatSessionId != null && chatSessionId!.isNotEmpty;

  Map<String, Object?> toJson() => {
    'source': source.name,
    if (chatSessionId != null) 'chatSessionId': chatSessionId,
    if (taskId != null) 'taskId': taskId,
  };

  static WorkSessionOrigin? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final source = parseWorkSessionSource(raw['source']);
    if (source == null) return null;
    String? text(String key) {
      final value = raw[key];
      return value is String && value.isNotEmpty ? value : null;
    }

    return WorkSessionOrigin(source: source, chatSessionId: text('chatSessionId'), taskId: text('taskId'));
  }

  /// Optional Host-side metadata. There is no reliable full Work source in the
  /// current session projections; the local store stays the authority for this
  /// install, and native `workSource` is only a fallback when no local source
  /// is known.
  static WorkSessionOrigin fromNativeSession(SessionSummary session) {
    final raw = session.raw;
    final values = session.projections.values;
    Object? field(String key) => raw[key] ?? values[key];
    final source =
        parseWorkSessionSource(field('workSource')) ??
        parseWorkSessionSource(field('taskSource')) ??
        WorkSessionSource.unknown;
    String? text(String key) {
      final value = field(key);
      return value is String && value.isNotEmpty ? value : null;
    }

    return WorkSessionOrigin(
      source: source,
      chatSessionId: text('chatSessionId'),
      taskId: text('taskId'),
    );
  }
}

/// Resolve the source shown for one Work session. Unknown is explicit: a
/// historical session without a persisted actual creation path is never
/// guessed from its title or model output.
WorkSessionOrigin resolveWorkSessionOrigin(
  SessionSummary session,
  Map<String, WorkSessionOrigin> local,
) {
  final native = WorkSessionOrigin.fromNativeSession(session);
  final stored = local[session.sessionId];
  final source = stored != null && stored.source != WorkSessionSource.unknown ? stored.source : native.source;
  return WorkSessionOrigin(
    source: source,
    chatSessionId: stored?.chatSessionId ?? native.chatSessionId,
    taskId: stored?.taskId ?? native.taskId,
  );
}

/// Conflicting source evidence must not hide potentially owner-created Work.
WorkSessionSource drawerWorkSource(SessionSummary session, Map<String, WorkSessionOrigin> local) {
  final native = WorkSessionOrigin.fromNativeSession(session).source;
  final stored = local[session.sessionId]?.source;
  if (native == WorkSessionSource.owner || stored == WorkSessionSource.owner) {
    return WorkSessionSource.owner;
  }
  return resolveWorkSessionOrigin(session, local).source;
}

/// The drawer is a presentation surface for manual and unknown sessions.
/// Proven automatically created Work stays available in the owner PetHub.
bool drawerWorkVisible(WorkSessionSource source) =>
    source != WorkSessionSource.zhiyao && source != WorkSessionSource.autonomous;

bool workSourceMatchesFilter(WorkSessionSource source, WorkSessionSourceFilter filter) => switch (filter) {
  WorkSessionSourceFilter.all => true,
  WorkSessionSourceFilter.owner => source == WorkSessionSource.owner,
  WorkSessionSourceFilter.zhiyao => source == WorkSessionSource.zhiyao,
  WorkSessionSourceFilter.unknown => source == WorkSessionSource.unknown,
};

class WorkSessionOrigins extends Notifier<Map<String, WorkSessionOrigin>> {
  int _generation = 0;
  String? _hostKey;
  Future<void> _ready = Future.value();

  /// Completed after the persisted map for the current Host has been read.
  Future<void> get ready => _ready;

  @override
  Map<String, WorkSessionOrigin> build() {
    final host = ref.watch(activeHostProvider);
    final hostKey = workSessionHostKey(host);
    final generation = ++_generation;
    _hostKey = hostKey;
    _ready = _load(hostKey, generation);
    return const {};
  }

  Future<void> _load(String hostKey, int generation) async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_prefsKey(hostKey));
    if (generation != _generation || hostKey != _hostKey) return;
    if (raw == null || raw.isEmpty) return;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      final parsed = <String, WorkSessionOrigin>{};
      for (final entry in decoded.entries) {
        final key = entry.key;
        final value = WorkSessionOrigin.fromJson(entry.value);
        if (key is String && value != null) parsed[key] = value;
      }
      // A creation-path mark may have arrived while prefs were loading. It is
      // fresher than the stored map, so keep it and merge the rest around it.
      state = {...parsed, ...state};
    } on Object {
      // Keep any in-memory creation-path mark.
    }
  }

  Future<void> mark(String sessionId, WorkSessionOrigin origin) async {
    final hostKey = _hostKey;
    if (hostKey == null) return;
    state = {...state, sessionId: origin};
    await _ready;
    if (hostKey != _hostKey) return;
    final next = {...state, sessionId: origin};
    state = next;
    final prefs = await SharedPreferences.getInstance();
    if (hostKey != _hostKey) return;
    await prefs.setString(_prefsKey(hostKey), jsonEncode({for (final e in next.entries) e.key: e.value.toJson()}));
  }

  Future<void> markOwner(String sessionId) {
    final current = state[sessionId];
    return mark(
      sessionId,
      WorkSessionOrigin(source: WorkSessionSource.owner, chatSessionId: current?.chatSessionId, taskId: current?.taskId),
    );
  }

  /// Keep the Work session's creation source and its task association
  /// separate. Only `work.created === true` proves this handoff created the
  /// Work session. A false or missing value preserves the existing source
  /// (owner remains owner; unknown remains unknown) while retaining the link
  /// back to the Chat/task. The latest task association is kept for return.
  Future<void> markZhiyao(
    String sessionId, {
    required String chatSessionId,
    String? taskId,
    required bool? createdNewWork,
  }) async {
    if (createdNewWork == true) {
      await mark(
        sessionId,
        WorkSessionOrigin(source: WorkSessionSource.zhiyao, chatSessionId: chatSessionId, taskId: taskId),
      );
      return;
    }
    await _ready;
    final current = state[sessionId] ?? const WorkSessionOrigin();
    await mark(
      sessionId,
      WorkSessionOrigin(source: current.source, chatSessionId: chatSessionId, taskId: taskId),
    );
  }
}

final workSessionOriginsProvider =
    NotifierProvider<WorkSessionOrigins, Map<String, WorkSessionOrigin>>(WorkSessionOrigins.new);

class WorkSessionSourceFilterController extends Notifier<WorkSessionSourceFilter> {
  @override
  WorkSessionSourceFilter build() {
    ref.watch(activeHostProvider);
    return WorkSessionSourceFilter.all;
  }

  // Unknown remains real data in All. Automatic work has its own PetHub.
  // Retired filters never retain an unreachable selection.
  void set(WorkSessionSourceFilter filter) =>
      state = filter == WorkSessionSourceFilter.owner ? filter : WorkSessionSourceFilter.all;
}

final workSessionSourceFilterProvider =
    NotifierProvider<WorkSessionSourceFilterController, WorkSessionSourceFilter>(
      WorkSessionSourceFilterController.new,
    );

/// A one-shot request from a Work session's header to open its original Chat
/// session. The Chat page consumes it and attaches the requested session.
class MuseChatOpenRequest {
  const MuseChatOpenRequest({
    required this.hostKey,
    required this.chatSessionId,
    this.discussionKey,
    this.browserSource,
    this.taskId,
    this.workSessionId,
  });

  final String hostKey;
  final String chatSessionId;
  final String? discussionKey;
  final Uri? browserSource;
  final String? taskId;
  final String? workSessionId;
}

class MuseChatOpenController extends Notifier<MuseChatOpenRequest?> {
  @override
  MuseChatOpenRequest? build() => null;

  void open(MuseChatOpenRequest request) => state = request;

  void consume(MuseChatOpenRequest request) {
    if (identical(state, request)) state = null;
  }
}

final museChatOpenProvider =
    NotifierProvider<MuseChatOpenController, MuseChatOpenRequest?>(MuseChatOpenController.new);
