import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:io' show Platform;

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../companion/companion_reply.dart';
import '../../companion/companion_state.dart';
import '../../l10n/l10n.dart';
import '../../pets/pet_page_pet.dart';
import '../../pets/pet_signals.dart';
import '../../pets/pet_prefs.dart';
import '../../state/chat_state.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/sessions_state.dart';
import '../../state/settings_state.dart';
import '../../state/work_session_source_state.dart';
import '../chat/composer.dart';
import 'muse_message.dart';
import '../theme/app_icons.dart';
import '../common/header_action.dart';
import '../common/progressive_blur.dart';
import '../shell/home_header.dart';
import '../pets/pet_stage.dart';
import '../../state/attachments.dart';
import '../chat/widgets/attachments.dart';
import '../speech/voice_call_page.dart';
import 'muse_plus.dart';

import 'package:photo_manager/photo_manager.dart' show AssetEntity;

import '../theme/theme.dart' show AppSpace;
import 'companion_home_page.dart' show CompanionDrawerAction;
import 'companion_page.dart';
import 'muse_work_card.dart';
import 'muse_models.dart';
import 'muse_progress.dart';
import 'muse_tasks.dart';
import 'muse_chat_session.dart';
import 'muse_model_route.dart';
import 'muse_intent.dart';

/// Snapshot of an explicit follow-up send entered while the previous send was
/// still in flight. Scoped to the original Host/Chat/connection generation so
/// it can never leak a private draft across scopes or be auto-sent on reconnect.
class _QueuedSend {
  const _QueuedSend({
    required this.raw,
    required this.drafts,
    required this.hostKey,
    required this.chatId,
    required this.generation,
    required this.scope,
    required this.connection,
    this.feed,
  });
  final HostConnection? connection;
  _QueuedSend asDraft() => _QueuedSend(
    raw: raw,
    drafts: drafts,
    hostKey: hostKey,
    chatId: chatId,
    generation: null,
    scope: scope,
    connection: null,
    feed: feed,
  );
  final ({String session, String key})? feed;
  final String raw;
  final List<DraftAttachment> drafts;
  final String hostKey;
  final String? chatId;
  final Object? generation;
  final String scope;
}

// In-memory only. Retired sends can be edited, never replayed automatically.
final _savedDraftsProvider = Provider((ref) => <_QueuedSend>[]);

class MuseChat extends ConsumerWidget {
  const MuseChat({super.key, required this.onOpenLeft, required this.onOpenRight, required this.drawerAction});
  final VoidCallback onOpenLeft, onOpenRight;
  final ValueListenable<(CompanionDrawerAction, int)> drawerAction;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final host = ref.watch(activeHostProvider);
    final session = ref.watch(currentSessionProvider);
    final scope = jsonEncode([host.kind.name, host.id, session]);
    final hostKey = jsonEncode([host.kind.name, host.id]);
    return _Conversation(key: ValueKey(scope), scope: scope, hostKey: hostKey, session: session, parent: this);
  }
}

class _Conversation extends ConsumerStatefulWidget {
  const _Conversation({
    super.key,
    required this.scope,
    required this.hostKey,
    required this.session,
    required this.parent,
  });
  final String scope;
  final String hostKey;
  final String? session;
  final MuseChat parent;
  @override
  ConsumerState<_Conversation> createState() => _ConversationState();
}

class _ConversationState extends ConsumerState<_Conversation> with WidgetsBindingObserver {
  final _recent = Platform.isIOS || Platform.isAndroid ? RecentPhotos() : null;
  bool _plus = false, _picking = false;
  List<DraftAttachment> _drafts = const [];

  void _closePlus() {
    if (_plus) setState(() => _plus = false);
  }

  Future<void> _choose(MuseAction action, [AssetEntity? photo]) async {
    if (_picking || (action == MuseAction.call && (busy || _probing))) return;
    final session = _chatSessionId;
    bool owns() => mounted && session == _chatSessionId && ref.read(homeTabProvider) == HomeTab.companion;
    final l = context.l10n;
    _picking = true;
    try {
      if (action == MuseAction.call) {
        _closePlus();
        final connection = ref.read(activeConnectionProvider).asData?.value;
        if (connection == null) {
          setState(() => error = l.museOffline);
          return;
        }
        final id = await _chatReference(connection);
        if (!current(connection) || !mounted) return;
        if (id == null || !_dshChat || _chatSessionId != id) {
          setState(() => error = '当前宿主不支持聊天通话');
          return;
        }
        await openChatCall(
          context,
          title: '知遥',
          session: () async => current(connection) && _chatSessionId == id ? id : null,
        );
        return;
      }
      final room = maxAttachments - _drafts.length;
      if (room <= 0) {
        setState(() => error = l.chatAttachmentLimit(maxAttachments));
        return;
      }
      final picker = ref.read(attachmentPickerProvider);
      final PickedAttachments picked;
      if (photo != null) {
        final file = await photo.file;
        if (file == null || await file.length() > maxImageBytes) {
          if (owns()) setState(() => error = '无法读取照片或照片过大，请从相册重新选择');
          return;
        }
        picked = PickedAttachments([DraftAttachment.sniff(file.uri.pathSegments.last, await file.readAsBytes())]);
      } else {
        picked = switch (action) {
          MuseAction.gallery => PickedAttachments(await picker.pickImages(limit: room)),
          MuseAction.camera => PickedAttachments([?await picker.takePhoto()]),
          MuseAction.files => await picker.pickFiles(limit: room, heldBytes: totalAttachmentBytes(_drafts)),
          MuseAction.call => throw StateError('call'),
        };
      }
      if (!owns()) return;
      final (:ok, :problem) = admitDrafts(_drafts, picked.attachments, problem: picked.problem);
      setState(() {
        _drafts = [..._drafts, ...ok];
        error = problem;
      });
    } on Object {
      if (owns()) setState(() => error = action == MuseAction.call ? '无法启动聊天通话' : l.chatOpenAttachmentFailed);
    } finally {
      _picking = false;
    }
  }

  final input = TextEditingController();
  final focus = FocusNode();
  final abort = DshHttpAbort();
  final _reactions = <(String?, String), String>{};
  final messages = <(bool, String)>[];
  // Persist only the source action and the original Work request id.
  final links = <String>[];
  final positions = <String, int>{};
  bool busy = false, ready = false;
  String? error;
  // One persisted idempotency key per confirmed work offer; reused on retry.
  String? pendingRequestId;
  String? pendingGoal;
  // The Chat tab's own DSH session (no tools) and its live state.
  String? _chatSessionId;
  ({String session, String key})? _feedDraft;
  static const _feedLabel = '讨论动态 · ';
  bool _dshChat = false;
  bool _probing = false;
  Object? _verifiedGeneration;
  ProviderSubscription<ChatState>? _chatSub;
  ProviderSubscription<MuseChatOpenRequest?>? _openSub;
  final _recovered = <String>{};
  // Cold-start restore: the saved Chat id stays here until the Host confirms
  // it; transient failures retry this same id and never create a new session.
  String? _pendingChatRestore;
  Timer? _restoreTimer;
  bool _restoring = false;
  bool _restoreQueued = false;
  int _restoreAttempts = 0;
  int _chatEpoch = 0;
  bool _restoreMissing = false;
  // Per-connection-generation verification cache (session + explicit model).
  Object? _verifiedModelGeneration;
  String? _verifiedModelSession;
  String? _verifiedModelIdentity;
  // Only exact, server-provided message ids may anchor a task to a Chat
  // message; anything else stays in the dedicated live/history region.
  DateTime? _controlDiscoveryUntil;
  DateTime? _controlCatchUpUntil;
  final _anchors = <String, String>{};
  bool _controlRefreshInFlight = false;
  bool _controlRefreshQueued = false;
  final _pendingSends = <_QueuedSend>[];
  late final List<_QueuedSend> _savedDrafts;
  Timer? _eventTail;
  int _sendEpoch = 0;
  bool _scheduled = false;
  DateTime? _chatEventRefreshAt;
  final _settleDeadlines = <String, DateTime>{};
  // zy-control-v1: Chat is the master controller and never routes a Muse
  // message into a Work dialog or a legacy submit.
  bool _control = false;
  HostConnection? _controlConnection;
  Timer? _controlPoll;
  final _controlSeen = <String>{};
  final _controlTasks = <String, MuseTask>{};
  String get storageKey => 'muse.work.v1.${widget.scope}';
  String get chatStorageKey => 'muse.chat.session.v1.${widget.hostKey}';
  String get pendingKey => 'muse.work.pending.v1.${widget.hostKey}';

  @override
  void initState() {
    super.initState();
    _savedDrafts = ref.read(_savedDraftsProvider);
    input.addListener(() {
      if (!input.text.startsWith(_feedLabel)) _feedDraft = null;
    });
    focus.addListener(() {
      if (focus.hasFocus) _closePlus();
    });
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_recent?.warmUp(context));
    });
    widget.parent.drawerAction.addListener(drawer);
    ref.listenManual(activeConnectionProvider, (_, next) {
      final connection = next.asData?.value;
      if (connection != null) unawaited(_connected(connection));
    });
    _openSub = ref.listenManual(museChatOpenProvider, (_, next) {
      if (next != null) unawaited(_openChatRequest(next));
    });
    final pendingOpen = ref.read(museChatOpenProvider);
    if (pendingOpen != null) unawaited(_openChatRequest(pendingOpen));
    restore();
  }

  Future<void> restore() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final savedChat = prefs.getString(chatStorageKey);
      final savedPending = prefs.getString(pendingKey);
      if (savedPending != null) {
        try {
          final decoded = jsonDecode(savedPending);
          if (decoded is Map && decoded['requestId'] is String && decoded['goal'] is String) {
            pendingRequestId = decoded['requestId'] as String;
            pendingGoal = decoded['goal'] as String;
          }
        } on Object {
          // A malformed pending marker is ignored; a new confirmation gets a
          // fresh idempotency key.
        }
      }
      if (mounted) {
        setState(() {
          links.addAll(
            (prefs.getStringList(storageKey) ?? const <String>[])
                .where(
                  (key) =>
                      key.length > 1 &&
                      (key.startsWith('W') || key.startsWith('R') || key.startsWith('P') || key.startsWith('T')),
                )
                .toSet(),
          );
          ready = true;
        });
      }
      if (savedChat != null && savedChat.isNotEmpty) {
        // Remember the persisted id. Restore itself runs against the live
        // connection and retries without blocking the first frame.
        _pendingChatRestore = savedChat;
      }
      if (!mounted) return;
      // The connection may already be there before this state is ready, so no
      // connection event would follow to drive the reopen recovery.
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (connection != null) {
        unawaited(_restorePendingChat(connection));
        unawaited(_connected(connection));
      }
    } on Object {
      if (mounted) setState(() => error = context.l10n.museUnknown);
    }
  }

  /// Reattach the persisted DSH Chat session once the Host confirms it. The
  /// saved id is never replaced here: a transient failure schedules a bounded
  /// single-flight retry, and a permanent loss waits for an explicit new Chat.
  Future<void> _restorePendingChat(HostConnection connection) async {
    final sessionId = _pendingChatRestore;
    if (sessionId == null || !mounted || _chatSessionId != null) return;
    if (_restoring) {
      _restoreQueued = true;
      return;
    }
    final generation = connection.client.mux.generation;
    final epoch = _chatEpoch;
    _restoring = true;
    MuseChatRestore result;
    try {
      result = await restoreMuseChatSession(connection.client, storageKey: chatStorageKey);
    } on Object {
      result = MuseChatRestore(MuseChatRestoreStatus.transient, sessionId);
    } finally {
      _restoring = false;
    }
    // Discard a late lookup after the person switched Chat/Host, started a new
    // Chat, or a newer connection generation took over. A reconnect that
    // happened while this single-flight was running must be retried.
    final stillPending = mounted && _chatEpoch == epoch && _pendingChatRestore == sessionId;
    final sameTarget = result.sessionId == null || result.sessionId == sessionId;
    if (!stillPending || !sameTarget || _chatSessionId != null) {
      _flushRestoreQueue();
      return;
    }
    if (!identical(ref.read(activeConnectionProvider).asData?.value, connection) ||
        !identical(generation, connection.client.mux.generation)) {
      _restoreQueued = true;
      _flushRestoreQueue();
      return;
    }
    switch (result.status) {
      case MuseChatRestoreStatus.restored:
        _pendingChatRestore = null;
        _restoreAttempts = 0;
        if (_restoreMissing) setState(() => _restoreMissing = false);
        _attachChatSession(sessionId);
        unawaited(_connected(connection));
      case MuseChatRestoreStatus.transient:
        _scheduleRestoreRetry();
      case MuseChatRestoreStatus.invalid:
        // Keep the saved id: the person explicitly starts a new Chat instead.
        _pendingChatRestore = null;
        setState(() => _restoreMissing = true);
      case MuseChatRestoreStatus.absent:
      case MuseChatRestoreStatus.none:
        _pendingChatRestore = null;
    }
    _flushRestoreQueue();
  }

  void _flushRestoreQueue() {
    if (!mounted || !_restoreQueued) return;
    _restoreQueued = false;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    if (connection != null && _pendingChatRestore != null && _chatSessionId == null && !_restoring) {
      unawaited(_restorePendingChat(connection));
    }
  }

  void _scheduleRestoreRetry() {
    if (!mounted || _restoreTimer != null) return;
    _restoreAttempts += 1;
    if (_restoreAttempts > 6) return; // bounded; reconnect/resume resets it.
    final step = min(_restoreAttempts - 1, 3);
    final delay = Duration(milliseconds: 800 * (1 << step));
    _restoreTimer = Timer(delay, () {
      _restoreTimer = null;
      if (!mounted) return;
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (connection != null) unawaited(_restorePendingChat(connection));
    });
  }

  /// Return to the original Chat session from a Work header. This reuses the
  /// same DSH Chat preset and restores tasks for that Chat; it never creates a
  /// Work task or adopts a non-Chat session.
  Future<void> _openChatRequest(MuseChatOpenRequest request) async {
    if (!mounted || request.hostKey != widget.hostKey) return;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    if (connection == null) return;
    final generation = connection.client.mux.generation;
    try {
      final projections = await connection.client.projections(request.chatSessionId);
      if (projections?.agentPreset != museChatPresetId) return;
    } on Object {
      return;
    }
    if (!mounted || !identical(ref.read(activeConnectionProvider).asData?.value, connection)) return;
    final prefs = await SharedPreferences.getInstance();
    if (!current(connection) ||
        !identical(generation, connection.client.mux.generation) ||
        !identical(ref.read(museChatOpenProvider), request)) {
      return;
    }
    final discussion = request.discussionKey;
    final browser = request.browserSource;
    if (discussion != null || browser != null) {
      if (!mounted ||
          !identical(ref.read(museChatOpenProvider), request) ||
          prefs.getString(chatStorageKey) != request.chatSessionId) {
        return;
      }
      ref.read(museChatOpenProvider.notifier).consume(request);
      if (input.text.trim().isNotEmpty || _drafts.isNotEmpty || pendingRequestId != null) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('已保留当前草稿或待办，处理后请从动态页重试')));
        return;
      }
      if (_chatSessionId != request.chatSessionId) _attachChatSession(request.chatSessionId);
      if (browser != null) {
        if (browser.scheme != 'https' ||
            browser.host.isEmpty ||
            browser.userInfo.isNotEmpty ||
            browser.hasPort ||
            browser.hasQuery ||
            browser.hasFragment) {
          return;
        }
        input.text = '请用受控浏览器只读查看 $browser 的原文和发布日期。遇到登录或确认时停下等我操作。';
      } else if (discussion != null) {
        _feedDraft = (session: request.chatSessionId, key: discussion);
        input.text = '$_feedLabel这条动态对我有什么影响？';
      }
      input.selection = TextSelection.collapsed(offset: input.text.length);
      return;
    }
    if (!await prefs.setString(chatStorageKey, request.chatSessionId)) return;
    if (!mounted) return;
    pendingRequestId = null;
    pendingGoal = null;
    await prefs.remove(pendingKey);
    if (!mounted) return;
    setState(() {
      links.removeWhere((link) => link.startsWith('T'));
      positions.removeWhere((key, _) => key.startsWith('T'));
    });
    _recovered.remove(request.chatSessionId);
    _attachChatSession(request.chatSessionId);
    await _refreshTasks(connection);
    if (!mounted) return;
    await _ensureReturnedTask(connection, request);
    ref.read(museChatOpenProvider.notifier).consume(request);
  }

  /// Verify the requested task really belongs to both the opened Chat and the
  /// Work session that requested the return, then make sure its card exists.
  /// `native.anchorSeq` is a Work event sequence and is deliberately not used
  /// as a Chat message position; the card is restored, not the old scroll.
  Future<void> _ensureReturnedTask(HostConnection connection, MuseChatOpenRequest request) async {
    final generation = connection.client.mux.generation;
    bool owns() =>
        current(connection) &&
        identical(generation, connection.client.mux.generation) &&
        _chatSessionId == request.chatSessionId;
    final taskId = request.taskId;
    if (taskId == null || taskId.isEmpty) return;
    final link = 'T$taskId';
    try {
      final task = await readMuseTask(connection.client, taskId);
      if (!mounted || !identical(ref.read(activeConnectionProvider).asData?.value, connection)) return;
      if (!owns()) return;
      if ((task.chatScope != null && task.chatScope != request.chatSessionId) ||
          task.chatSessionId != request.chatSessionId ||
          (request.workSessionId != null && task.workSessionId != request.workSessionId)) {
        setState(() => error = context.l10n.museUnknown);
        return;
      }
      if (_control) {
        final key = '${widget.hostKey}|${task.chatSessionId}|${task.taskId}';
        if (_controlSeen.add(key)) _markTaskOrigin(task);
      }
      if (links.contains(link)) {
        if (_control) {
          setState(() {
            _mergeControlTask(link, task);
            if (_bindAnchorsFromTasks([task], request.chatSessionId)) {
              unawaited(_persistAnchors(request.chatSessionId));
            }
          });
        }
        return;
      }
      final prefs = await SharedPreferences.getInstance();
      if (!owns() || !await prefs.setStringList(storageKey, [...links, link])) return;
      if (!owns() || links.contains(link)) return;
      setState(() {
        if (_control) {
          _mergeControlTask(link, task);
          _bindAnchorsFromTasks([task], request.chatSessionId);
        }
        links.add(link);
        if (!_control) positions[link] = _displayCount();
      });
      if (_control) unawaited(_persistAnchors(request.chatSessionId));
    } on Object {
      if (mounted) setState(() => error = context.l10n.museUnknown);
    }
  }

  void _attachChatSession(String sessionId) {
    if (_chatSessionId != null && _chatSessionId != sessionId) {
      _saveComposer();
      _retireSends();
      _controlTasks.clear();
      _anchors.clear();
      links.clear();
      positions.clear();
    }
    _verifiedGeneration = null;
    _verifiedModelGeneration = null;
    _verifiedModelSession = null;
    _verifiedModelIdentity = null;
    _controlCatchUpUntil = DateTime.now().add(const Duration(seconds: 20));
    _eventTail?.cancel();
    _chatEventRefreshAt = null;
    _chatSub?.close();
    _chatSub = ref.listenManual(chatProvider(sessionId), (previous, next) {
      if (!mounted || !_control || _chatSessionId != sessionId) return;
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (connection == null) return;
      // Native turn-end, task-receipt and projection changes all publish a new
      // ChatState; refresh the task view promptly instead of waiting for a
      // discovery/settle window or the next user message.
      final now = DateTime.now();
      final elapsed = now.difference(_chatEventRefreshAt ?? DateTime(1970));
      _eventTail?.cancel();
      void refresh() {
        if (!mounted || !_control || _chatSessionId != sessionId || !current(connection)) return;
        _chatEventRefreshAt = DateTime.now();
        unawaited(_refreshControlTasks(connection));
      }

      const interval = Duration(milliseconds: 250);
      if (elapsed < interval) {
        _eventTail = Timer(interval - elapsed, refresh);
      } else {
        refresh();
      }
    }, fireImmediately: true);
    if (mounted) {
      setState(() {
        if (_chatSessionId != null && _chatSessionId != sessionId) _drafts = const [];
        _chatSessionId = sessionId;
        _dshChat = true;
      });
    }
    unawaited(_loadAnchors(sessionId));
  }

  String _anchorStorageKey(String chatId) => 'muse.work.anchors.v1.${widget.hostKey}|$chatId';

  Future<void> _loadAnchors(String chatId) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_anchorStorageKey(chatId));
      if (raw == null || raw.isEmpty) return;
      final decoded = jsonDecode(raw);
      if (!mounted || _chatSessionId != chatId || decoded is! Map) return;
      setState(() {
        for (final entry in decoded.entries) {
          final key = entry.key;
          final value = entry.value;
          if (key is String && key.startsWith('T') && value is String && value.isNotEmpty) {
            _anchors[key] = value;
          }
        }
      });
    } on Object {
      // Anchors are an ordering hint only; tasks still render when absent.
    }
  }

  Future<void> _persistAnchors(String chatId) async {
    try {
      final payload = jsonEncode(_anchors);
      final prefs = await SharedPreferences.getInstance();
      if (mounted && _chatSessionId == chatId) await prefs.setString(_anchorStorageKey(chatId), payload);
    } on Object {
      // Best-effort persistence.
    }
  }

  /// Bind a task to a Chat message only when a server-provided origin message
  /// id exactly matches a native message identity in this transcript. Never
  /// guess from the last bubble, raw array index or Work `anchorSeq`.
  bool _bindAnchorsFromTasks(Iterable<MuseTask> tasks, String chatId) {
    final ids = <String>[];
    _dshDisplay(ref.read(chatProvider(chatId)), ids);
    final messages = ids.toSet();
    var changed = false;
    for (final task in tasks) {
      final origin = task.originChatMessageId;
      if (origin == null || origin.isEmpty) continue;
      final link = 'T${task.taskId}';
      final candidate = messages.contains('u:$origin')
          ? 'u:$origin'
          : messages.contains(origin)
          ? origin
          : null;
      if (candidate == null) continue;
      if (_anchors[link] != candidate) {
        _anchors[link] = candidate;
        changed = true;
      }
    }
    return changed;
  }

  Future<void> _connected(HostConnection connection) async {
    _restoreAttempts = 0;
    _controlCatchUpUntil = DateTime.now().add(const Duration(seconds: 20));
    await _restorePendingChat(connection);
    await _refreshTasks(connection);
  }

  Future<MuseControlSupport> _probeControl(HostConnection connection) async {
    if (_control && identical(_controlConnection, connection)) {
      return MuseControlSupport.available;
    }
    final support = await museControlSupport(connection.client);
    if (!mounted || !identical(ref.read(activeConnectionProvider).asData?.value, connection)) {
      return support;
    }
    final available = support == MuseControlSupport.available;
    if (_control != available) setState(() => _control = available);
    if (available) {
      _controlConnection = connection;
      _controlPoll ??= Timer.periodic(const Duration(seconds: 2), (_) => _pollControl());
    } else {
      _controlConnection = null;
      _controlPoll?.cancel();
      _controlPoll = null;
    }
    return support;
  }

  Future<void> _refreshTasks(HostConnection connection) async {
    final support = await _probeControl(connection);
    if (!mounted || !identical(ref.read(activeConnectionProvider).asData?.value, connection)) return;
    if (support == MuseControlSupport.available) {
      await _refreshControlTasks(connection);
    } else {
      await _recoverTasks(connection);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed || !mounted) return;
    if (_recent != null) {
      setState(() => _recent.clear());
      unawaited(_recent.warmUp(context));
    }
    final connection = ref.read(activeConnectionProvider).asData?.value;
    if (connection == null) return;
    _restoreAttempts = 0;
    _controlCatchUpUntil = DateTime.now().add(const Duration(seconds: 20));
    unawaited(_restorePendingChat(connection));
    unawaited(_refreshTasks(connection));
  }

  void _mergeControlTask(String link, MuseTask task) {
    final previousTask = _controlTasks[link];
    if (previousTask?.receiptEventSeq != null &&
        task.receiptEventSeq != null &&
        task.receiptEventSeq! < previousTask!.receiptEventSeq! &&
        task.reviewMode != 'model') {
      return;
    }
    if (previousTask?.receipt?.eventSeq != null &&
        (task.receiptEventSeq ?? -1) <= previousTask!.receipt!.eventSeq! &&
        task.reviewMode != 'model') {
      // A DTO read that predates the receipt event must not erase a receipt
      // that was already observed and merged from the native session log.
      task = task.withReceiptEvent(previousTask.receipt!);
    }
    if (previousTask != null) {
      // Monotonic guards: an older read must never regress a terminal task,
      // a delivered review, or the server's stateSeq (which covers native
      // live state, terminal state and delivery, not only browser frames).
      if (previousTask.isTerminal && !task.isTerminal) return;
      if (previousTask.stateSeq != null && (task.stateSeq ?? -1) < previousTask.stateSeq!) {
        return;
      }
      final review = previousTask.reviewState ?? previousTask.control?.review;
      final nextReview = task.reviewState ?? task.control?.review;
      if (review == 'delivered' &&
          (nextReview != 'delivered' || (previousTask.reviewMode == 'model' && task.reviewMode != 'model'))) {
        return;
      }
    }
    final previous = previousTask?.browser;
    final next = task.browser;
    if (previous != null && (next == null || next.id != previous.id || next.seq < previous.seq)) return;
    _controlTasks[link] = task;
    // A terminal task may still be waiting for its deterministic receipt or
    // model review to land in the original Chat; keep polling for it briefly.
    if (task.isTerminal && task.receiptEventSeq == null && task.reviewState != 'delivered') {
      _settleDeadlines.putIfAbsent(link, () => DateTime.now().add(const Duration(seconds: 45)));
    } else if (task.receiptEventSeq != null || task.reviewState == 'delivered') {
      _settleDeadlines.remove(link);
    }
  }

  /// Native `plugin:dsh-go-bridge/task-receipt` records from the Chat session
  /// log, keyed by taskId. Merged by taskId/reviewId with the task DTO; same
  /// task stays one card and an older event never overwrites a newer one.
  Map<String, MuseTaskReceipt> _receiptEventsForChat(String chatId) {
    final out = <String, MuseTaskReceipt>{};
    try {
      final controller = ref.read(chatProvider(chatId).notifier);
      for (final event in controller.events) {
        if (event is! UnknownEvent || event.seq < 0 || event.type != taskReceiptEventType) continue;
        final raw = event.rawData ?? event.data;
        final receipt = parseTaskReceiptEvent(raw, eventSeq: event.seq);
        if (receipt == null || raw is! Map) continue;
        final taskId = raw['taskId'];
        if (taskId is! String ||
            taskId.isEmpty ||
            raw['chatSessionId'] != chatId ||
            raw['reviewId'] != 'rcpt-$taskId' ||
            raw['reviewMode'] != 'receipt' ||
            (raw['verified'] == true) != (raw['state'] == 'verified')) {
          continue;
        }
        final existing = out[taskId];
        if (existing != null && (existing.eventSeq ?? -1) >= (receipt.eventSeq ?? -1)) continue;
        out[taskId] = receipt;
      }
    } on Object {
      // Receipt records are optional; the task DTO fields still render.
    }
    return out;
  }

  void _pollControl() {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (!mounted || !_control || (lifecycle != null && lifecycle != AppLifecycleState.resumed)) return;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final chat = _chatSessionId;
    if (connection == null || chat == null) return;
    final now = DateTime.now();
    final running = ref.read(chatProvider(chat)).running;
    final activeTask = links.any((link) => link.startsWith('T') && (_controlTasks[link]?.isTerminal == false || _controlTasks[link]?.browser?.active == true));
    // A task accepted during/after a send may not be linked yet: keep a short
    // bounded discovery window so the card appears without another message.
    final discovering = _controlDiscoveryUntil != null && now.isBefore(_controlDiscoveryUntil!);
    final catchingUp = _controlCatchUpUntil != null && now.isBefore(_controlCatchUpUntil!);
    final awaitingSettle = _settleDeadlines.values.any((deadline) => now.isBefore(deadline));
    if (running || activeTask || discovering || catchingUp || awaitingSettle) {
      unawaited(_refreshControlTasks(connection));
    }
  }

  /// Refresh the bridge task view for this Chat. Chat renders only the task
  /// list/read DTO; it never creates an analysis task from here. Entries are
  /// keyed by host, Chat session and task, because a reused Work session can
  /// carry tasks from more than one Chat.
  Future<void> _refreshControlTasks(HostConnection connection) async {
    final chatId = _chatSessionId;
    if (!ready || !mounted || !_control || chatId == null || chatId.isEmpty) return;
    if (_controlRefreshInFlight) {
      _controlRefreshQueued = true;
      return;
    }
    _controlRefreshInFlight = true;
    final generation = connection.client.mux.generation;
    try {
      final tasks = await listMuseTasks(
        connection.client,
        chatSessionId: chatId,
        scope: _dshChat ? chatId : widget.scope,
        limit: 50,
      );
      if (!mounted ||
          !current(connection) ||
          !identical(generation, connection.client.mux.generation) ||
          _chatSessionId != chatId ||
          !_control) {
        return;
      }
      final updates = <String, MuseTask>{};
      final added = <String>[];
      final keys = <String>[];
      final marks = <MuseTask>[];
      for (final task in tasks) {
        if (task.chatSessionId != chatId) continue;
        final link = 'T${task.taskId}';
        updates[link] = task;
        if (!links.contains(link)) added.add(link);
        final key = '${widget.hostKey}|$chatId|${task.taskId}';
        if (_controlSeen.contains(key)) continue;
        keys.add(key);
        marks.add(task);
      }
      if (added.isNotEmpty) {
        try {
          final prefs = await SharedPreferences.getInstance();
          await prefs.setStringList(storageKey, [...links, ...added]);
        } on Object {
          // Keep the live cards even when local persistence is unavailable.
        }
        if (!mounted ||
            !current(connection) ||
            !identical(generation, connection.client.mux.generation) ||
            _chatSessionId != chatId ||
            !_control) {
          return;
        }
      }
      final receiptEvents = _receiptEventsForChat(chatId);
      if (receiptEvents.isNotEmpty) {
        for (final entry in receiptEvents.entries) {
          final link = 'T${entry.key}';
          final current = updates[link] ?? _controlTasks[link];
          if (current != null) updates[link] = current.withReceiptEvent(entry.value);
        }
      }
      var anchorsChanged = false;
      if (mounted) {
        setState(() {
          updates.forEach(_mergeControlTask);
          if (_bindAnchorsFromTasks(_controlTasks.values, chatId)) anchorsChanged = true;
          for (final link in added) {
            if (links.contains(link)) continue;
            links.add(link);
          }
          _controlSeen.addAll(keys);
        });
      }
      if (anchorsChanged) unawaited(_persistAnchors(chatId));
      for (final task in marks) {
        _markTaskOrigin(task);
      }
    } on Object {
      // The next foreground/turn-end refresh retries; cards keep their last
      // live view rather than inventing a status.
    } finally {
      _controlRefreshInFlight = false;
      if (mounted && _controlRefreshQueued) {
        _controlRefreshQueued = false;
        final latest = ref.read(activeConnectionProvider).asData?.value;
        if (mounted && latest != null && _control) unawaited(_refreshControlTasks(latest));
      }
    }
  }

  /// A follow-up/progress read uses the single-task route for the task
  /// already shown in this Chat. It never creates or resubmits work.
  Future<void> _refreshControlFollowup(HostConnection connection) async {
    if (!ready || !mounted || !_control || _chatSessionId == null) return;
    final link = links.reversed.firstWhere(
      (item) => item.startsWith('T') && _controlTasks.containsKey(item),
      orElse: () => '',
    );
    if (link.isEmpty) {
      await _refreshControlTasks(connection);
      return;
    }
    final chatId = _chatSessionId;
    if (chatId == null) return;
    final generation = connection.client.mux.generation;
    try {
      final task = await readMuseTask(connection.client, link.substring(1));
      if (!mounted ||
          !current(connection) ||
          !identical(generation, connection.client.mux.generation) ||
          _chatSessionId != chatId ||
          !_control) {
        return;
      }
      if (task.taskId != link.substring(1)) return;
      if (task.chatSessionId != chatId || (task.chatScope != null && task.chatScope != chatId)) return;
      setState(() {
        _mergeControlTask('T${task.taskId}', task);
        if (_bindAnchorsFromTasks([task], chatId)) unawaited(_persistAnchors(chatId));
      });
    } on Object {
      // Keep the last live view; the single-task read never invents a result.
    }
  }

  int _displayCount() {
    if (_dshChat && _chatSessionId != null) {
      return _dshDisplay(ref.read(chatProvider(_chatSessionId!))).length;
    }
    return messages.length;
  }

  /// The Chat transcript as plain text bubbles. Persona stage marks
  /// (`[表情:…]`/`[动作:…]`) are removed here: the three-page Chat tab has no
  /// stage, and the raw marks must not leak into the conversation.
  List<(bool, String)> _dshDisplay(ChatState state, [List<String>? ids, Map<int, Widget>? media]) {
    final out = <(bool, String)>[];
    for (final item in state.items) {
      if (item is UserChatItem && item.sourceKind == 'user') {
        ids?.add('u:${item.messageId ?? item.requestId ?? item.seq}');
        if (media != null && (item.images.isNotEmpty || item.files.isNotEmpty)) {
          media[out.length] = SentAttachments.echoed(
            sessionId: _chatSessionId!,
            images: item.images,
            files: item.files,
          );
        }
        out.add((true, item.text));
      } else if (item is AssistantChatItem) {
        final text = companionWithoutMarks(item.text, streaming: item.streaming);
        if (text.isNotEmpty) {
          ids?.add('a:${item.rowKey ?? item.id}');
          out.add((false, text));
        }
      }
    }
    for (final pending in state.pending) {
      if (pending.sourceKind == 'plugin:dsh-go-bridge') continue;
      ids?.add('u:${pending.requestId}');
      if (media != null && pending.attachments.isNotEmpty) {
        media[out.length] = SentAttachments.pending(pending.attachments);
      }
      out.add((true, pending.text));
    }
    return out;
  }

  /// Reopen recovery: read the bridge's own task list for this Chat session, so
  /// a task the Host already accepted comes back with the same taskId and is
  /// never dispatched a second time. Read-only; a failure leaves the persisted
  /// request id in place, which still makes the next confirmation idempotent.
  void _markTaskOrigin(MuseTask task) {
    final workSessionId = task.workSessionId;
    if (workSessionId == null || workSessionId.isEmpty || task.chatSessionId.isEmpty) return;
    final chatSessionId = task.chatSessionId;
    final taskId = task.taskId;
    final createdNewWork = task.workCreated;
    unawaited(() async {
      try {
        await ref
            .read(workSessionOriginsProvider.notifier)
            .markZhiyao(workSessionId, chatSessionId: chatSessionId, taskId: taskId, createdNewWork: createdNewWork);
      } catch (_) {
        // Source labels are best-effort; the task bridge stays authoritative.
      }
    }());
  }

  Future<void> _recoverTasks(HostConnection connection) async {
    final chatRef = _chatSessionId ?? widget.session;
    if (!ready || !mounted || chatRef == null || chatRef.isEmpty || _recovered.contains(chatRef)) return;
    try {
      final support = await museTasksSupport(connection.client);
      if (support != MuseTasksSupport.available) {
        if (support == MuseTasksSupport.absent) _recovered.add(chatRef);
        return;
      }
      final tasks = await listMuseTasks(
        connection.client,
        chatSessionId: chatRef,
        scope: _dshChat ? chatRef : widget.scope,
        limit: 50,
      );
      _recovered.add(chatRef);
      if (!mounted || !identical(ref.read(activeConnectionProvider).asData?.value, connection)) return;
      for (final task in tasks) {
        _markTaskOrigin(task);
      }
      final found = [for (final task in tasks) 'T${task.taskId}'].where((link) => !links.contains(link)).toList();
      // The confirmed goal reached the Host before the app left: its request id
      // is spent, so a later confirmation of the same words is a new task.
      final settled = pendingRequestId != null && tasks.any((task) => task.requestId == pendingRequestId);
      if (found.isEmpty && !settled) return;
      final prefs = await SharedPreferences.getInstance();
      if (found.isNotEmpty && !await prefs.setStringList(storageKey, [...links, ...found])) return;
      if (settled && !await prefs.remove(pendingKey)) return;
      if (settled) {
        pendingRequestId = null;
        pendingGoal = null;
      }
      if (mounted) {
        setState(() {
          for (final link in found) {
            links.add(link);
            positions[link] = _displayCount();
          }
        });
      }
    } on Object {
      // Not marked recovered: the next connection event tries again.
    }
  }

  @override
  void dispose() {
    _retireSends();
    WidgetsBinding.instance.removeObserver(this);
    _restoreTimer?.cancel();
    _restoreTimer = null;
    _settleDeadlines.clear();
    _controlPoll?.cancel();
    _pendingChatRestore = null;
    _verifiedModelGeneration = null;
    _verifiedModelSession = null;
    _verifiedModelIdentity = null;
    widget.parent.drawerAction.removeListener(drawer);
    _verifiedGeneration = null;
    _openSub?.close();
    _eventTail?.cancel();
    _chatEventRefreshAt = null;
    _chatSub?.close();
    abort.abort();
    _recent?.clear();
    input.dispose();
    focus.dispose();
    super.dispose();
  }

  void drawer() async {
    if (busy || ref.read(homeTabProvider) != HomeTab.companion) return;
    if (widget.parent.drawerAction.value.$1 == CompanionDrawerAction.openRoom) {
      await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const CompanionPage(sections: true)));
    } else if (ready) {
      setState(() => busy = true);
      try {
        final prefs = await SharedPreferences.getInstance();
        if (!await prefs.remove(storageKey)) throw StateError('mapping');
        // New Chat: detach the old DSH session; it stays on the Host for
        // history. The next send creates/attaches a fresh Chat session.
        if (!await prefs.remove(chatStorageKey)) throw StateError('mapping');
        if (!await prefs.remove(pendingKey)) throw StateError('mapping');
        pendingRequestId = null;
        pendingGoal = null;
        _verifiedGeneration = null;
        _verifiedModelGeneration = null;
        _verifiedModelSession = null;
        _verifiedModelIdentity = null;
        // An explicit new Chat wins over any in-flight restore of the old id.
        _chatEpoch += 1;
        _pendingChatRestore = null;
        _restoreQueued = false;
        _restoreTimer?.cancel();
        _restoreTimer = null;
        _restoreMissing = false;
        _controlDiscoveryUntil = null;
        _controlCatchUpUntil = null;
        _saveComposer();
        _retireSends();
        _controlTasks.clear();
        _settleDeadlines.clear();
        _eventTail?.cancel();
        _chatEventRefreshAt = null;
        _chatSub?.close();
        _chatSub = null;
        _recovered.clear();
        if (mounted) {
          setState(() {
            _chatSessionId = null;
            _dshChat = false;
            _anchors.clear();
            messages.clear();
            _reactions.clear();
            links.clear();
            positions.clear();
            error = null;
            _drafts = const [];
            input.clear();
          });
        }
      } on Object {
        if (mounted) setState(() => error = context.l10n.museUnknown);
      } finally {
        if (mounted) setState(() => busy = false);
      }
    }
  }

  bool current(HostConnection connection) =>
      mounted &&
      ref.read(homeTabProvider) == HomeTab.companion &&
      ref.read(currentSessionProvider) == widget.session &&
      identical(ref.read(activeConnectionProvider).asData?.value, connection);

  Future<bool> remember(String id, HostConnection connection, {bool dispatch = false}) async {
    if (!current(connection) || !ready) return false;
    final link = dispatch ? 'W$id' : 'R$id';
    if (links.contains('W$id') || links.contains('R$id')) return true;
    final key = storageKey;
    final prefs = await SharedPreferences.getInstance();
    if (!current(connection) || !await prefs.setStringList(key, [...links, link])) return false;
    if (mounted) {
      setState(() {
        links.add(link);
        positions[link] = _displayCount();
      });
    }
    return current(connection);
  }

  Future<void> chooseSession() async {
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final l = context.l10n;
    if (connection == null) {
      setState(() => error = l.museOffline);
      return;
    }
    final session = await showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Consumer(
          builder: (context, ref, _) {
            final sessions = ref.watch(sessionsProvider);
            final rows = sessions.asData?.value ?? const <SessionSummary>[];
            return ListView(
              shrinkWrap: true,
              children: [
                ListTile(title: Text(l.museSession), subtitle: Text(connection.label)),
                if (sessions.isLoading)
                  const LinearProgressIndicator()
                else if (rows.isEmpty)
                  ListTile(title: Text(sessions.hasError ? l.museOffline : l.museNoTask)),
                for (final (index, row) in rows.indexed)
                  ListTile(
                    title: Text(row.title ?? '${l.museSession} ${index + 1}'),
                    subtitle: row.cwd == null ? null : Text(row.cwd!),
                    selected: row.sessionId == widget.session,
                    onTap: () => Navigator.pop(ctx, row.sessionId),
                  ),
              ],
            );
          },
        ),
      ),
    );
    if (session != null &&
        current(connection) &&
        session != widget.session &&
        ref.read(sessionsProvider).asData?.value.any((s) => s.sessionId == session) == true) {
      ref.read(currentSessionProvider.notifier).select(session);
    }
  }

  void _finishSend() {
    if (!mounted) return;
    setState(() => busy = false);
    _flushQueuedSend();
  }

  void _saveComposer() {
    if (input.text.trim().isEmpty && _drafts.isEmpty) return;
    _savedDrafts.add(
      _QueuedSend(
        raw: input.text,
        drafts: _drafts,
        hostKey: widget.hostKey,
        chatId: _chatSessionId,
        connection: null,
        generation: null,
        scope: widget.scope,
        feed: _feedDraft,
      ),
    );
    _drafts = const [];
    input.clear();
  }

  void _retireSends() {
    _sendEpoch++;
    _savedDrafts.addAll(_pendingSends.map((d) => d.asDraft()));
    _pendingSends.clear();
  }

  void _flushQueuedSend() {
    if (!mounted || busy || _probing || _scheduled || _pendingSends.isEmpty) return;
    _scheduled = true;
    scheduleMicrotask(() {
      _scheduled = false;
      if (!mounted || busy || _probing || _pendingSends.isEmpty) return;
      final next = _pendingSends.first;
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (!ready ||
          connection == null ||
          !current(connection) ||
          !identical(connection, next.connection) ||
          next.hostKey != widget.hostKey ||
          next.scope != widget.scope ||
          (next.chatId != null && next.chatId != _chatSessionId) ||
          !identical(next.generation, connection.client.mux.generation)) {
        setState(_retireSends);
        return;
      }
      _pendingSends.removeAt(0);
      unawaited(send(snapshot: next));
    });
  }

  Future<void> send({bool query = false, _QueuedSend? snapshot}) async {
    final raw = snapshot?.raw ?? input.text.trim();
    final attachments = snapshot?.drafts ?? _drafts;
    if (busy || _probing || (snapshot == null && _pendingSends.isNotEmpty)) {
      if (!query && (raw.isNotEmpty || attachments.isNotEmpty)) {
        final connection = ref.read(activeConnectionProvider).asData?.value;
        if (connection == null || !current(connection) || _picking) return;
        _pendingSends.add(
          _QueuedSend(
            raw: raw,
            drafts: List.of(attachments),
            hostKey: widget.hostKey,
            chatId: _chatSessionId,
            connection: connection,
            feed: _feedDraft,
            generation: connection.client.mux.generation,
            scope: widget.scope,
          ),
        );
        input.clear();
        setState(() => _drafts = const []);
      }
      return;
    }
    if (!ready || (!query && raw.isEmpty && attachments.isEmpty) || ref.read(homeTabProvider) != HomeTab.companion) {
      return;
    }
    final l = context.l10n;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final host = ref.read(activeHostProvider);
    if (connection == null || connection.kind != host.kind || (!host.isLocal && connection.hostId != host.id)) {
      if (snapshot != null) _savedDrafts.add(snapshot.asDraft());
      setState(() => error = l.museOffline);
      return;
    }
    final original =
        snapshot ??
        _QueuedSend(
          raw: raw,
          drafts: attachments,
          hostKey: widget.hostKey,
          chatId: _chatSessionId,
          connection: connection,
          feed: _feedDraft,
          generation: connection.client.mux.generation,
          scope: widget.scope,
        );
    final epoch = _sendEpoch;
    final generationAtTap = connection.client.mux.generation;
    bool valid() =>
        epoch == _sendEpoch && current(connection) && identical(generationAtTap, connection.client.mux.generation);
    void uncertain() {
      if (!query &&
          (snapshot != null ||
              !mounted ||
              input.text.trim() != raw ||
              (attachments.isNotEmpty && !identical(_drafts, attachments)))) {
        _savedDrafts.add(original.asDraft());
      }
      _retireSends();
      if (mounted) setState(() => error = '发送结果未确认，请先查看原对话');
    }

    if (!query && attachments.isNotEmpty) {
      if (_picking && snapshot == null) return;
      if (snapshot == null) {
        _drafts = const [];
        input.clear();
      }
      setState(() {
        busy = true;
        error = null;
        _plus = false;
      });
      try {
        await _sendToChat(raw, connection, host, attachments: attachments, snapshot: snapshot);
      } on Object {
        uncertain();
      } finally {
        _finishSend();
      }
      return;
    }
    _probing = true;
    late MuseControlSupport support;
    try {
      support = await _probeControl(connection);
    } finally {
      _probing = false;
    }
    if (!valid()) {
      uncertain();
      return;
    }
    if (support == MuseControlSupport.available) {
      setState(() {
        busy = true;
        error = null;
      });
      try {
        if (query) {
          await _refreshControlFollowup(connection);
          return;
        }
        // zy-control-v1: every Chat input stays on the original Chat
        // session/prompt. The bridge creates the analysis task from that
        // prompt; E must not open a Work dialog or POST muse/tasks itself.
        await _sendToChat(raw, connection, host, snapshot: snapshot);
        if (valid()) unawaited(_refreshControlTasks(connection));
      } on Object {
        uncertain();
      } finally {
        _finishSend();
      }
      return;
    }
    final session = widget.session;
    final prefix = RegExp(r'^(?:工作|work)\s*[:：]\s*', caseSensitive: false);
    final fresh = !query && raw == '帮我查一下当前项目进展';
    final body = raw.replaceFirst(prefix, '').trim();
    final check = query || body == '查项目进展' || body.toLowerCase() == 'check project progress';
    final explicit = prefix.hasMatch(raw);
    final statusQuestion = !query && museStatusQuestion(raw);
    final natural = !query && !explicit && !check && !fresh && !statusQuestion && museNaturalWorkIntent(raw);
    final work = fresh || check || explicit || natural;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (statusQuestion) {
        final chat = _chatSessionId ?? (await SharedPreferences.getInstance()).getString(chatStorageKey) ?? session;
        if (!current(connection)) return;
        if (chat == null || chat.isEmpty) {
          setState(() => error = l.museNoTask);
          return;
        }
        final generation = connection.client.mux.generation;
        final task = await latestMuseTask(
          connection.client,
          chat,
          scope: chat == session && !_dshChat ? widget.scope : null,
        );
        if (!current(connection) || !identical(generation, connection.client.mux.generation)) return;
        if (task == null) {
          setState(() => error = l.museNoTask);
          return;
        }
        final link = 'T${task.taskId}';
        ref.invalidate(museTaskProvider(task.taskId));
        setState(() {
          links.remove(link);
          links.add(link);
          positions[link] = _displayCount();
          if (input.text.trim() == raw) input.clear();
        });
        return;
      }
      if (work) {
        if ((check || fresh) && (session == null || session.isEmpty)) {
          setState(() => error = l.museOffline);
          return;
        }
        final offer = fresh ? await progressOffer(connection.client, session!) : null;
        if (!mounted || !current(connection)) return;
        if (fresh && offer == null) {
          setState(() => error = l.museUnavailable);
          return;
        }
        if (!check && body.isEmpty) return;
        final choice = await showDialog<String>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(check ? l.museProgress : l.museSend),
            scrollable: true,
            content: Text(
              '${check
                  ? l.museCheck
                  : natural
                  ? l.museNaturalConfirm
                  : fresh
                  ? l.museFixedConfirm
                  : l.museConfirm}\n\n${connection.label}${check ? '' : '\n\n$body'}',
            ),
            actions: [
              TextButton(
                key: const ValueKey('muse-cancel'),
                onPressed: () => Navigator.pop(ctx, natural ? 'chat' : null),
                child: Text(natural ? l.museKeepChat : MaterialLocalizations.of(ctx).cancelButtonLabel),
              ),
              FilledButton(
                key: const ValueKey('muse-confirm'),
                onPressed: () => Navigator.pop(ctx, 'work'),
                child: Text(check ? l.museProgress : l.museSend),
              ),
            ],
          ),
        );
        if (!mounted || !current(connection)) return;
        if (choice == 'chat') {
          // A natural-language offer the person kept in Chat is ordinary chat.
          await _sendToChat(raw, connection, host, snapshot: snapshot);
          return;
        }
        if (choice != 'work') return;
        // An explicit or natural-language work offer becomes a real DSH Work
        // task through the muse-tasks bridge. `check`/`fresh` are read-only
        // progress queries and keep their existing path below.
        if (!check && offer == null && body.isNotEmpty) {
          // The Chat session is only created or attached once the person has
          // confirmed; a cancelled offer leaves the Host untouched.
          final chatRef = await _chatReference(connection);
          if (!mounted || !current(connection)) return;
          if (chatRef == null || chatRef.isEmpty) {
            setState(() => error = l.museOffline);
            return;
          }
          // One idempotency key per confirmation; reused on every retry,
          // including across an app restart for the same goal.
          if (pendingRequestId == null || pendingGoal != body) {
            pendingRequestId = newMuseRequestId();
            pendingGoal = body;
            final prefs = await SharedPreferences.getInstance();
            if (!await prefs.setString(pendingKey, jsonEncode({'requestId': pendingRequestId, 'goal': body}))) {
              throw StateError('mapping');
            }
          }
          final support = await museTasksSupport(connection.client);
          // A failed probe is not "old Host": reporting the legacy path as
          // success would hide that the confirmed goal never reached the bridge.
          if (support == MuseTasksSupport.unknown) throw StateError('muse-tasks probe failed');
          if (support == MuseTasksSupport.available) {
            final submitted = await submitMuseTask(
              connection.client,
              requestId: pendingRequestId!,
              chatSessionId: chatRef,
              chatScope: _dshChat ? null : widget.scope,
              goal: body,
            );
            final link = 'T${submitted.task.taskId}';
            final prefs = await SharedPreferences.getInstance();
            if (!current(connection)) return;
            final workSessionId = submitted.task.workSessionId;
            if (workSessionId != null && workSessionId.isNotEmpty && submitted.task.chatSessionId.isNotEmpty) {
              final chatSessionId = submitted.task.chatSessionId;
              final taskId = submitted.task.taskId;
              final createdNewWork = submitted.task.workCreated;
              unawaited(() async {
                try {
                  await ref
                      .read(workSessionOriginsProvider.notifier)
                      .markZhiyao(
                        workSessionId,
                        chatSessionId: chatSessionId,
                        taskId: taskId,
                        createdNewWork: createdNewWork,
                      );
                } catch (_) {
                  // Source labels are best-effort; the task bridge stays authoritative.
                }
              }());
            }
            if (!await prefs.setStringList(storageKey, [...links, link])) throw StateError('mapping');
            if (!await prefs.remove(pendingKey)) throw StateError('mapping');
            pendingRequestId = null;
            pendingGoal = null;
            if (mounted) {
              setState(() {
                links.add(link);
                positions[link] = _displayCount();
              });
            }
            if (mounted && !query && input.text.trim() == raw) input.clear();
            return;
          }
          // Host without `muse-tasks`: fall through to the legacy Work path.
          if (session == null || session.isEmpty) {
            setState(() => error = l.museOffline);
            return;
          }
        }
        if (offer != null) {
          final prefs = await SharedPreferences.getInstance();
          final link = 'P$offer';
          if (!current(connection) || links.contains(link)) return;
          if (!await prefs.setStringList(storageKey, [...links, link])) throw StateError('mapping');
          if (!current(connection)) return;
          try {
            await progressReceipt(connection.client, session!, offer, start: true);
            if (mounted && input.text.trim() == raw) input.clear();
          } finally {
            if (mounted) {
              setState(() {
                links.add(link);
                positions[link] = _displayCount();
              });
            }
          }
          return;
        }
        if (session == null || session.isEmpty) {
          setState(() => error = l.museOffline);
          return;
        }
        final state = ref.read(chatProvider(session));
        if (!museSnapshotReady(state)) {
          setState(() => error = l.museUnknown);
          return;
        }
        if (check) {
          // Work already follows this session. Reading its projection cannot run a tool.
          final last = state.items
              .whereType<UserChatItem>()
              .where((u) => u.sourceKind == 'user' && u.seq >= 0)
              .lastOrNull;
          if (last == null) {
            setState(() => error = l.museNoTask);
            return;
          }
          final id = last.requestId;
          if (id == null || id.isEmpty || !await remember(id, connection)) throw StateError('missing receipt');
        } else {
          final sent = await ref
              .read(chatProvider(session).notifier)
              .send(
                body,
                beforeDeliver: (id) => remember(id, connection, dispatch: true),
                deliveryAllowed: () => current(connection),
              );
          if (!sent) throw StateError('unverified');
          final prefs = await SharedPreferences.getInstance();
          if (!await prefs.remove(pendingKey)) throw StateError('mapping');
          pendingRequestId = null;
          pendingGoal = null;
        }
        if (mounted && !query && input.text.trim() == raw) input.clear();
        return;
      }

      await _sendToChat(raw, connection, host, snapshot: snapshot);
    } on Object {
      if (snapshot != null || _pendingSends.isNotEmpty) {
        uncertain();
      } else if (mounted) {
        setState(() => error = work || statusQuestion ? l.museUnknown : l.museError);
      }
    } finally {
      if (mounted) _finishSend();
    }
  }

  /// Stable reference for a Chat-originated Work task: the DSH Chat session
  /// when available, otherwise the selected Work session (legacy path).
  Future<String?> _chatReference(HostConnection connection) async {
    if (_chatSessionId != null && _chatSessionId!.isNotEmpty) return _chatSessionId;
    final support = await museDshChatSupport(connection.client);
    if (support == MuseChatSupport.unknown) throw StateError('chat preset probe failed');
    if (support == MuseChatSupport.available) {
      if (!mounted) return null;
      final id = await ensureMuseChatSession(
        connection.client,
        storageKey: chatStorageKey,
        current: () => mounted && identical(ref.read(activeConnectionProvider).asData?.value, connection),
        preserveSaved: true,
      );
      if (!mounted) return null;
      if (_chatSessionId != id) _attachChatSession(id);
      unawaited(_refreshTasks(connection));
      return id;
    }
    return widget.session;
  }

  /// Ordinary Chat: a real DSH session with the no-tool `dsh-go-companion`
  /// preset; hosts without it keep the auxiliary path.
  Future<void> _sendToChat(
    String raw,
    HostConnection connection,
    HostRef host, {
    _QueuedSend? snapshot,
    List<DraftAttachment> attachments = const [],
  }) async {
    final client = connection.client;
    final generation = client.mux.generation;
    final epoch = _sendEpoch;
    bool currentChat() => epoch == _sendEpoch && current(connection) && identical(client.mux.generation, generation);
    final reuse =
        generation != null && identical(_verifiedGeneration, generation) && _chatSessionId != null && _dshChat;
    final support = reuse ? MuseChatSupport.available : await museDshChatSupport(client);
    if (support == MuseChatSupport.unknown) throw StateError('chat preset probe failed');
    if ((_control || attachments.isNotEmpty) && support != MuseChatSupport.available) {
      throw StateError('control chat preset unavailable');
    }
    if (support == MuseChatSupport.available) {
      if (!currentChat()) throw StateError('retired Chat');
      // Within one verified connection generation the Chat session id and its
      // Chat preset were already confirmed; only re-probe after a new session,
      // reconnect, or lost verification. Authorization is never cached.
      final sessionId = reuse
          ? _chatSessionId!
          : await ensureMuseChatSession(
              client,
              storageKey: chatStorageKey,
              current: currentChat,
              preserveSaved: true,
              knownSupport: MuseChatSupport.available,
            );
      if (!currentChat()) throw StateError('retired Chat');
      if (_chatSessionId != sessionId || !_dshChat) _attachChatSession(sessionId);
      if (!_control) unawaited(_recoverTasks(connection));
      final explicit = await ref.read(museModelPreferenceProvider(museModelHostKey(host)).future);
      if (!currentChat()) throw StateError('retired Chat');
      // The default can change without a reconnect. Sample its identity, but
      // avoid replaying projections and selection when the route is unchanged.
      ModelCatalog? catalog;
      if (explicit == null) {
        try {
          catalog = await client.listModels();
        } on Object {
          // Older hosts can still receive a prompt with their current route.
        }
        if (!currentChat()) throw StateError('retired Chat');
      }
      final route = explicit ?? catalog?.defaultSelection;
      final identity = route == null ? null : jsonEncode([explicit != null, route.toJson()]);
      final modelVerified =
          identity != null &&
          generation != null &&
          identical(_verifiedModelGeneration, generation) &&
          _verifiedModelSession == sessionId &&
          _verifiedModelIdentity == identity;
      if (!modelVerified && route != null) {
        final modelChecked = await reconcileMuseChatModel(
          client,
          sessionId,
          explicit,
          catalog: catalog,
          currentChat: currentChat,
        );
        if (!currentChat()) throw StateError('retired Chat');
        if (modelChecked) {
          _verifiedModelGeneration = generation;
          _verifiedModelSession = sessionId;
          _verifiedModelIdentity = identity;
        }
      }
      final feed = snapshot == null ? _feedDraft : snapshot.feed;
      if (feed != null && feed.session != sessionId) throw StateError('动态讨论会话已切换');
      final message = feed == null ? raw : '【动态讨论 ${feed.key}】${raw.substring(_feedLabel.trimRight().length).trim()}';
      final ok = await ref
          .read(chatProvider(sessionId).notifier)
          .send(message, attachments: attachments, verbatim: true, deliveryAllowed: currentChat);
      _verifiedGeneration = ok && currentChat() ? generation : null;
      if (!ok) throw StateError('chat send failed');
      if (_control) {
        // Fallback discovery window only: D's accepted event / task DTO will
        // bind the task precisely; never anchor to a guessed bubble here.
        _controlDiscoveryUntil = DateTime.now().add(const Duration(seconds: 20));
        _controlCatchUpUntil = _controlDiscoveryUntil;
      }
      if (!currentChat()) return;
      if (mounted && identical(attachments, _drafts) && snapshot == null) {
        setState(() => _drafts = const []);
      }
      if (mounted && attachments.isEmpty && input.text.trim() == raw && snapshot == null) input.clear();
      return;
    }

    // Fallback: the existing auxiliary companion channel on older Hosts.
    final explicit = await ref.read(museModelPreferenceProvider(museModelHostKey(host)).future);
    if (!currentChat()) throw StateError('retired Chat');
    final cap = await museChatCapability(
      client: client,
      companion: ref.read(companionSessionsProvider.notifier),
      workSession: widget.session,
      explicit: explicit,
      current: currentChat,
    );
    if (!currentChat()) throw StateError('retired Chat');
    if (cap == null || !cap.agentSupported) {
      setState(() => error = context.l10n.museChatUnavailable);
      return;
    }
    final random = Random.secure();
    final result = await client.callCompanionAgent(
      cap,
      requestId: base64Url.encode(List.generate(18, (_) => random.nextInt(256))),
      input: CompanionAgentInput(
        system: 'You are 知遥. Chat only. You cannot perform work or use tools.',
        messages: [
          for (final (mine, text) in messages) {'role': mine ? 'user' : 'assistant', 'content': text},
          {'role': 'user', 'content': raw},
        ],
        tools: const [],
      ),
      maxTokens: 1600,
      abort: abort,
      onDispatchUncertain: () {},
      onSent: () {},
      onUsage: (_) {},
      onText: (_) {},
    );
    if (!currentChat()) throw StateError('retired Chat');
    final message = result.message;
    if (!result.complete || message == null || message['stopReason'] != 'end_turn') throw StateError('incomplete');
    final reply = [
      for (final block in message['content'] as List)
        if (block['type'] == 'text') block['text'] as String,
    ].join('\n');
    if (reply.trim().isEmpty) throw StateError('empty');
    setState(() {
      messages.addAll([(true, raw), (false, reply)]);
      if (input.text.trim() == raw && snapshot == null) input.clear();
    });
  }

  Future<void> _stopChat() async {
    setState(_retireSends);
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final id = _chatSessionId;
    if (connection == null || id == null) return;
    try {
      await connection.client.cancel(id);
    } on Object {
      // The next state refresh shows the real turn status.
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final pet = ref.watch(petPagePackProvider(petPageChat));
    final showTitle = pet == null || !ref.watch(petPrefsProvider).enabled;
    final chatState = _dshChat && _chatSessionId != null ? ref.watch(chatProvider(_chatSessionId!)) : null;
    final ids = <String>[];
    final media = <int, Widget>{};
    final display = chatState == null ? messages : _dshDisplay(chatState, ids, media);
    Widget message(int index) {
      final (mine, text) = display[index];
      final id = (_chatSessionId, chatState == null ? 'local:$index' : ids[index]);
      return MuseMessage(
        key: ValueKey(id),
        text: text,
        mine: mine,
        reaction: _reactions[id],
        onReact: (emoji) => setState(() {
          if (emoji == null) {
            _reactions.remove(id);
          } else {
            _reactions[id] = emoji;
          }
        }),
        onReply: (quoted) {
          final quote = quoted.split('\n').map((line) => '> $line').join('\n');
          final draft = '$quote\n\n${input.text}';
          input.value = TextEditingValue(
            text: draft,
            selection: TextSelection.collapsed(offset: draft.length),
          );
          focus.requestFocus();
        },
      );
    }

    // zy-control: legacy Work receipts (W/R/P) are not part of the Chat
    // transcript; analysis tasks surface only through their T cards.
    final visibleLinks = _control
        ? [
            for (final link in links)
              if (link.startsWith('T')) link,
          ]
        : links;
    // Control tasks render at their durable message anchor when one exists.
    // Tasks without a reliable anchor (older history) are collapsed at the top
    // instead of piling up at the end; live tasks stay pinned at the bottom.
    final anchoredPositions = <String, int>{};
    final pinnedLinks = <String>[];
    final historyLinks = <String>[];
    if (_control) {
      for (final link in visibleLinks) {
        final anchor = _anchors[link];
        final idx = anchor == null ? -1 : ids.indexOf(anchor);
        if (idx >= 0) {
          anchoredPositions[link] = idx + 1;
        } else if (_controlTasks[link] == null || _controlTasks[link]?.isTerminal == false) {
          pinnedLinks.add(link);
        } else {
          historyLinks.add(link);
        }
      }
    }
    int? linkPosition(String link) => _control
        ? (anchoredPositions[link] ?? (pinnedLinks.contains(link) ? display.length : null))
        : (positions[link] ?? display.length);
    final running = chatState?.running ?? false;
    final shownError = error ?? (_restoreMissing ? '原聊天记录已不可用（已保留原记录）；如需继续请点左上角开始新聊天' : null) ?? chatState?.error;
    ref.listen(homeTabProvider, (_, next) {
      if (next != HomeTab.companion) {
        focus.unfocus();
        _closePlus();
      }
    });
    final overlap = HomeHeader.overlapOf(context);
    final top = MediaQuery.paddingOf(context).top + HomeHeader.of(context);
    final blur = ref.watch(settingsProvider.select((s) => s.headerBlur));
    final header = SafeArea(
      bottom: false,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          HomePetBar(
            child: Row(
              children: [
                HeaderAction(
                  key: const ValueKey('companion-drawer-open'),
                  onTap: widget.parent.onOpenLeft,
                  icon: AppIcons.menu,
                  tooltip: l.companionLogTitle,
                ),
                Expanded(
                  child: showTitle
                      ? Text('知遥', textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium)
                      : const SizedBox.shrink(),
                ),
                HeaderAction(
                  key: const ValueKey('companion-panel-open'),
                  onTap: widget.parent.onOpenRight,
                  icon: AppIcons.configure,
                  tooltip: l.navCompanion,
                ),
              ],
            ),
          ),
          const PetHeaderSlot(activity: null),
        ],
      ),
    );
    final liveBrowser = _control ? _controlTasks.values.where((task) =>
        task.chatSessionId == _chatSessionId && task.browser?.active == true).firstOrNull : null;
    final showPlus = _plus && MediaQuery.viewInsetsOf(context).bottom == 0;
    final footer = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (liveBrowser != null && !showPlus)
          museBrowserButton(context, ref, liveBrowser, key: const ValueKey('chat-live-browser')),
        if (_savedDrafts.any((d) => d.scope == widget.scope && (d.chatId == null || d.chatId == _chatSessionId)))
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final d in _savedDrafts)
                  if (d.scope == widget.scope && (d.chatId == null || d.chatId == _chatSessionId))
                    ActionChip(
                      label: Text('草稿 · ${d.raw.isEmpty ? "附件" : d.raw}', maxLines: 1),
                      onPressed: () => setState(() {
                        input.text = [input.text, d.raw].where((v) => v.isNotEmpty).join('\n');
                        _drafts = [..._drafts, ...d.drafts];
                        if (d.feed != null) _feedDraft = d.feed;
                        _savedDrafts.remove(d);
                      }),
                    ),
              ],
            ),
          ),
        if (_drafts.isNotEmpty)
          ComposerTray(
            items: _drafts,
            onRemove: (a) {
              if (!busy) setState(() => _drafts = [..._drafts]..remove(a));
            },
          ),
        if (shownError != null) Text(shownError, style: TextStyle(color: colors.error)),
        if (busy || running) const LinearProgressIndicator(),
        Wrap(
          alignment: WrapAlignment.center,
          children: [
            if (!_control)
              TextButton.icon(
                key: const ValueKey('muse-session'),
                onPressed: busy ? null : chooseSession,
                icon: const Icon(Icons.folder_outlined),
                label: Text(l.museSession),
              ),
            // zy-control 聊天页不再展示「任务进度」入口（主人反馈移除）；
            // 旧的非控制聊天保留原有进度按钮。
            if (!_control)
              TextButton.icon(
                key: const ValueKey('muse-progress'),
                onPressed: busy || !ready ? null : () => send(query: true),
                icon: const Icon(Icons.fact_check_outlined),
                label: Text(l.museProgress),
              ),
          ],
        ),
        SafeArea(
          top: false,
          left: false,
          right: false,
          // 底部安全区由壳底栏槽位消费；这里只留与工作页一致的 8dp 贴底间距。
          minimum: const EdgeInsets.only(top: 6, bottom: 8),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: AppSpace.floatingWidth),
                child: SizedBox(
                  width: double.infinity,
                  child: Composer(
                    key: const ValueKey('companion-composer'),
                    controller: input,
                    focusNode: focus,
                    connected: true,
                    running: running,
                    busy: busy && !_control && !_dshChat,
                    sessionReady: ready,
                    leading: AttachButton(
                      key: const ValueKey('muse-plus'),
                      open: _plus,
                      onPressed: () {
                        focus.unfocus();
                        setState(() => _plus = !_plus);
                      },
                    ),
                    hasAttachments: _drafts.isNotEmpty,
                    onSend: send,
                    onStop: running ? () => unawaited(_stopChat()) : () {},
                    sendSound: false,
                    maxLines: Composer.linesFor(context),
                    keyboardInset: MediaQuery.viewInsetsOf(context).bottom,
                    hardwareEnterSends: ref.watch(settingsProvider.select((s) => s.hardwareEnterSends)),
                    placeholder: l.companionInputHint('知遥'),
                  ),
                ),
              ),
            ),
          ),
        ),
        if (showPlus)
          MusePlus(
            key: const ValueKey('recent-photos'),
            photos: _recent,
            onAction: _choose,
            onPhoto: (asset) => _choose(MuseAction.gallery, asset),
          ),
        SizedBox(height: overlap),
      ],
    );
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () {
        focus.unfocus();
        _closePlus();
      },
      key: const ValueKey('companion-home-page'),
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: PetStage(
          sessionId: _chatSessionId,
          page: petPageChat,
          child: Scaffold(
            backgroundColor: Colors.transparent,
            resizeToAvoidBottomInset: false,
            extendBody: !showPlus,
            bottomNavigationBar: footer,
            body: Builder(
              builder: (context) {
                // Scaffold measures the composer, including multiline text and the tab slot.
                final bottom = MediaQuery.paddingOf(context).bottom;
                return Stack(
                  fit: StackFit.expand,
                  children: [
                    chatState?.loading == true && display.isEmpty && visibleLinks.isEmpty
                        ? const Center(child: CircularProgressIndicator())
                        : display.isEmpty && visibleLinks.isEmpty
                        ? _control
                              ? const SizedBox.shrink()
                              : Center(
                                  child: Padding(
                                    padding: const EdgeInsets.all(32),
                                    child: Text(l.museHint, textAlign: TextAlign.center),
                                  ),
                                )
                        : ListView(
                            reverse: true,
                            padding: EdgeInsets.fromLTRB(12, top + 12, 12, bottom + 12),
                            children: [
                              for (var i = display.length; i >= 0; i--) ...[
                                for (final link in visibleLinks.reversed)
                                  if (linkPosition(link) == i)
                                    if (link.startsWith('T'))
                                      MuseTaskCard(
                                        key: ValueKey(link),
                                        session: widget.session ?? _chatSessionId ?? '',
                                        taskId: link.substring(1),
                                        control: _control,
                                        inline: _control,
                                        task: _control ? _controlTasks[link] : null,
                                      )
                                    else if (widget.session case final session?)
                                      if (link.startsWith('P'))
                                        MuseProgressCard(key: ValueKey(link), session: session, link: link.substring(1))
                                      else
                                        MuseWorkCard(
                                          key: ValueKey(link),
                                          session: session,
                                          request: link.substring(1),
                                          dispatched: link.startsWith('W'),
                                        ),
                                if (media[i - 1] case final tray?) Align(alignment: Alignment.centerRight, child: tray),
                                if (i > 0 && (!media.containsKey(i - 1) || display[i - 1].$2.isNotEmpty))
                                  message(i - 1),
                              ],
                              if (_control && historyLinks.isNotEmpty)
                                _TaskHistory(
                                  key: const ValueKey('muse-task-history'),
                                  links: historyLinks,
                                  tasks: _controlTasks,
                                  session: widget.session ?? _chatSessionId ?? '',
                                ),
                            ],
                          ),

                    Positioned(
                      top: 0,
                      left: 0,
                      right: 0,
                      child: _EdgeGlass(top: true, height: top + 22, blur: blur),
                    ),
                    if (!showPlus)
                      Positioned(
                        bottom: 0,
                        left: 0,
                        right: 0,
                        child: _EdgeGlass(
                          top: false,
                          height: bottom + 20,
                          blur: blur,
                          protectText: !_control || shownError != null,
                        ),
                      ),
                    Positioned(top: 0, left: 0, right: 0, child: header),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

/// Collapsed holder for control task cards that have no durable message
/// anchor. They stay reachable without pretending a Chat position or piling
/// completed cards at the end of the conversation.
class _TaskHistory extends StatelessWidget {
  const _TaskHistory({super.key, required this.links, required this.tasks, required this.session});
  final List<String> links;
  final Map<String, MuseTask> tasks;
  final String session;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: ExpansionTile(
        key: const ValueKey('muse-task-history-tile'),
        initiallyExpanded: false,
        title: Text('任务记录 (${links.length})'),
        childrenPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        children: [
          for (final link in links)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: MuseTaskCard(
                key: ValueKey(link),
                session: session,
                taskId: link.substring(1),
                control: true,
                task: tasks[link],
              ),
            ),
        ],
      ),
    );
  }
}

class _EdgeGlass extends StatelessWidget {
  const _EdgeGlass({required this.top, required this.height, required this.blur, this.protectText = false});
  final bool top;
  final double height;
  final bool blur;
  final bool protectText;

  @override
  Widget build(BuildContext context) {
    final surface = Theme.of(context).colorScheme.surface;
    return IgnorePointer(
      child: ProgressiveBlur(
        direction: top ? AxisDirection.up : AxisDirection.down,
        height: height,
        enabled: blur,
        child: Container(
          height: height,
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: top ? Alignment.topCenter : Alignment.bottomCenter,
              end: top ? Alignment.bottomCenter : Alignment.topCenter,
              colors: [
                surface.withValues(alpha: 0.78),
                surface.withValues(alpha: protectText ? 0.96 : 0.48),
                surface.withValues(alpha: 0),
              ],
              stops: protectText ? [0, 1 - 20 / height, 1] : const [0, 0.6, 1],
            ),
          ),
        ),
      ),
    );
  }
}
