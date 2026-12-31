import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:io' show Platform;

import 'package:dsh_client/dsh_client.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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
import '../../state/notify_state.dart' show nativeChatSurfaceProvider, NativeChatSurfaceController;
import '../../state/settings_state.dart';
import '../../state/work_session_source_state.dart';
import '../chat/composer.dart';
import '../chat/widgets/owner_memory_approval.dart';
import 'muse_message.dart';
import '../theme/app_icons.dart';
import '../common/header_action.dart';
import '../common/session_sync_hint.dart';
import '../common/conversation_edge_glass.dart';
import '../common/conversation_controls.dart';
import '../shell/home_header.dart';
import '../features/schedules_page.dart';
import '../pets/pet_stage.dart';
import '../pets/pet_perch.dart';
import '../../state/attachments.dart';
import '../../state/artifacts.dart';
import '../chat/widgets/artifact_card.dart';
import 'muse_deliverables.dart';
import 'muse_prepared_card.dart';
import 'muse_admission.dart';
import '../chat/widgets/attachments.dart';
import '../speech/voice_call_page.dart';
import 'muse_plus.dart';

import 'package:photo_manager/photo_manager.dart' show AssetEntity;

import '../theme/theme.dart' show AppSpace, DshThemeStyle;
import 'companion_home_page.dart' show CompanionDrawerAction;
import 'companion_page.dart';
import 'muse_work_card.dart';
import 'muse_models.dart';
import 'muse_progress.dart';
import 'muse_tasks.dart';
import 'muse_browser_inline.dart';
import 'browser_viewer.dart' show BrowserState;
import 'surface_link.dart';
import 'muse_receipt_projection.dart';
import 'muse_read_receipt.dart';
import 'muse_send_journal.dart';
import 'muse_message_presentation.dart';
import 'muse_chat_session.dart';
import 'muse_main_chat_api.dart';
import 'muse_model_route.dart';
import 'muse_owner_intent.dart';
import '../pets/pet_hub_activity_detail.dart';
import '../pets/pet_hub_data.dart';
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
    this.requestId,
    this.ownerScope,
    this.steerStartSeq,
  });
  final String? requestId, ownerScope;
  final int? steerStartSeq;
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
    requestId: requestId,
    ownerScope: ownerScope, steerStartSeq: steerStartSeq,
  );
  _QueuedSend rebound(HostConnection next, String currentScope) => _QueuedSend(
    raw: raw, drafts: drafts, hostKey: hostKey, chatId: chatId,
    connection: next, generation: next.client.mux.generation, scope: currentScope,
    feed: feed, requestId: requestId, ownerScope: ownerScope, steerStartSeq: steerStartSeq,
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
const _browserAutoHistory = 'muse.browser.auto-opened.v1';
final _browserAutoKeysProvider = Provider((ref) => <String>{});

/// A derived copy of the native immutable durable prefix. Retain only while
/// LiveChatItems proves prefix identity and the receipt projection is unchanged.
class _MuseDisplayPrefix {
  const _MuseDisplayPrefix(this.items, this.fallbacks, this.rows, this.ids, this.media, this.receipts, this.times, this.timeGroups, this.lastKnownTime, this.cursor);
  final LiveChatItems items;
  final List<MuseReceiptFallback> fallbacks;
  final List<(bool, String)> rows;
  final List<String> ids;
  final Map<int, Widget> media;
  final Map<int, MuseReceiptFallback> receipts;
  final List<DateTime?> times;
  final Set<int> timeGroups;
  final DateTime? lastKnownTime;
  final int cursor;
}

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
  (String, int?)? _stoppedActivity;
  Object? _legacyAwaitingGeneration;
  String? error;
  // One persisted idempotency key per confirmed work offer; reused on retry.
  String? pendingRequestId;
  String? pendingGoal;
  // The Chat tab's own DSH session (no tools) and its live state.
  String? _chatSessionId;
  final Object _nativeChatSurfaceOwner = Object();
  late final NativeChatSurfaceController _nativeChatSurface;

  void _publishNativeChatSurface() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final host = ref.read(activeHostProvider);
      if (workSessionHostKey(host) != widget.hostKey) return;
      _nativeChatSurface.attach(_nativeChatSurfaceOwner, host,
        _mainPointer?.status == MuseMainChatStatus.bound ? _mainPointer!.sessionId :
        _mainPointer == null && _dshChat && !_previewMain ? _chatSessionId : null);
    });
  }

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
  MuseMainChat? _mainPointer;
  bool _mainKnown = false, _mainFailed = false, _mainLoading = false, _mainMutating = false;
  bool _previewMain = false;
  Object? _mainGeneration;
  Future<bool>? _mainRead;
  int _resumeTicket = 0;
  StreamSubscription<DshConnectionState>? _mainMuxSub;
  DshClient? _mainMuxClient;
  bool _mainPreviouslySupported = false;
  String? _mainCreateRequest;
  String? _localMigrationId;
  final _scroll = ScrollController();
  final _awayFromBottom = ValueNotifier<bool>(false);
  Object? _preparingGeneration;
  String? _preparingSession;
  bool get _mainUnavailable => !_mainKnown || _mainFailed ||
      (_mainPointer != null && (_mainPointer!.status != MuseMainChatStatus.bound || _previewMain));

  // Per-connection-generation verification cache (session + explicit model).
  Object? _verifiedModelGeneration;
  String? _verifiedModelSession;
  String? _verifiedModelIdentity;
  // Short bounded discovery window for a live browser entry after a send.
  DateTime? _controlDiscoveryUntil;
  DateTime? _controlCatchUpUntil;
  bool _controlRefreshInFlight = false;
  bool _controlRefreshQueued = false;
  String _browserAutoKey(MuseTask task, BrowserState browser) =>
    sha256.convert(utf8.encode(jsonEncode([widget.hostKey,_chatSessionId,task.taskId,browser.id]))).toString();

  Future<bool> _reserveAutoBrowser(String key) async {
    final seen = ref.read(_browserAutoKeysProvider);
    if (seen.contains(key)) return false;
    seen.add(key);
    try {
      final prefs = await SharedPreferences.getInstance();
      final list = prefs.getStringList(_browserAutoHistory) ?? [];
      if (list.contains(key)) return false;
      final next = [...list, key];
      await prefs.setStringList(_browserAutoHistory, next.length > 128 ? next.sublist(next.length - 128) : next);
    } catch (_) {
      // At most one attempt in this app session, even if prefs unavailable.
    }
    return true;
  }
  bool _browserOpening = false;
  Object? _nativeDeliveryProjectionKey;
  Map<String,List<MuseDeliveryGroup>> _nativeDeliveryProjection = const {};
  Map<int,List<String>> _nativeAdmissionProjection = const {};
  void _refreshNativeDeliveryProjection(ChatState? chatState,List<String> ids,List<(bool,String)> display, Iterable<SessionLogEvent> events) {
    final id = _chatSessionId;
    if (!_control || id == null || chatState == null || _mainUnavailable || _previewMain) {
      _nativeDeliveryProjectionKey = null;
      _nativeDeliveryProjection = const {}; _nativeAdmissionProjection = const {};
      return;
    }
    final direct = ref.watch(sessionArtifactsProvider(id));
    final eventVersion = events is SessionLogView ? (events.epoch,events.newestSeq) : null;
    final k = (widget.hostKey,id,events,eventVersion,
      ids.length,ids.firstOrNull,ids.lastOrNull,_controlPresentationRevision,
      direct.map((d)=>(d.turn,d.endSeq,d.files.length)).join('|'));
    if (eventVersion != null && k == _nativeDeliveryProjectionKey) return;
    _nativeDeliveryProjectionKey = k;
    _nativeDeliveryProjection = museDeliveryGroups(chatId:id,items:chatState.items,turns:chatState.turns,
      direct:direct,tasks:_controlTasks.values,visible:ids.toSet(),events:events);
    _nativeAdmissionProjection = museAdmissionReplies(chatId:id,ids:ids,rows:display,
      events:events,tasks:_controlTasks.values);
  }
  final _pendingSends = <_QueuedSend>[];
  List<MuseUnconfirmedSend> _sendJournalRows = const [];
  String? _sendJournalSession;
  Object? _journalSignal;
  bool _journalReconcileBusy = false, _journalReconcileAgain = false;

  MuseSendJournal _sendJournal(String session, String? owner) =>
      MuseSendJournal(widget.hostKey, owner ?? '', session);

  void _saveUnconfirmed(_QueuedSend d) {
    if (d.requestId != null && _savedDrafts.any((old) => old.requestId == d.requestId)) return;
    _savedDrafts.add(d.asDraft());
  }

  Future<void> _reconcileSendJournal(String sessionId) async {
    if (!mounted || _chatSessionId != sessionId) return;
    if (_journalReconcileBusy) {
      _journalReconcileAgain = true;
      return;
    }
    final owner = _mainPointer?.scopeId;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final generation = connection?.client.mux.generation;
    // A verified owner pointer can be read over HTTP before the WS mux
    // creates its generation. The local journal may already be displayed;
    // its retry still requires the current native connection.
    if (connection == null) return;
    final controller = ref.read(chatProvider(sessionId).notifier);
    final events = controller.events;
    final signal = events is SessionLogView
      ? (sessionId, owner, generation, events, events.epoch, events.newestSeq, controller.projections.asOfSeq, ref.read(chatProvider(sessionId)).controlReady)
      : null;
    if (signal != null && signal == _journalSignal) return;
    _journalSignal = signal;
    _journalReconcileBusy = true;
    try {
      final journal = _sendJournal(sessionId, owner);
      final rows = await journal.read();
      if (!mounted || _chatSessionId != sessionId || !identical(connection, ref.read(activeConnectionProvider).asData?.value) ||
          !identical(generation, connection.client.mux.generation) || _mainPointer?.scopeId != owner) {
        return;
      }
      final unresolved = <MuseUnconfirmedSend>[];
      for (final row in rows) {
        if (controller.promptAccepted(row.id)) {
          await journal.settle(row.id);
          _savedDrafts.removeWhere((d) => d.requestId == row.id);
        } else {
          unresolved.add(row);
        }
      }
      if (mounted && _chatSessionId == sessionId && _mainPointer?.scopeId == owner &&
          (_sendJournalSession != sessionId || !listEquals(_sendJournalRows.map((row) => row.id).toList(),
              unresolved.map((row) => row.id).toList()))) {
        setState(() { _sendJournalRows = unresolved; _sendJournalSession = sessionId; });
      }
    } catch (_) {
      _journalSignal = null;
    } finally {
      _journalReconcileBusy = false;
      if (_journalReconcileAgain) {
        _journalReconcileAgain = false;
        if (mounted && _chatSessionId != null) unawaited(_reconcileSendJournal(_chatSessionId!));
      }
    }
  }
  late final List<_QueuedSend> _savedDrafts;
  Timer? _eventTail;
  int _sendEpoch = 0;
  bool _scheduled = false;
  DateTime? _chatEventRefreshAt;
  // Native log versions change only for durable events, not text deltas.
  Object? _lastTaskRefreshSignal;
  int _controlPresentationRevision = 0;
  Object? _receiptProjectionKey;
  List<MuseReceiptFallback> _receiptProjection = const [];
  _MuseDisplayPrefix? _displayPrefix;
  MuseReadReceiptIndex _readReceipts = MuseReadReceiptIndex();
  // Reuse the exact immutable message widget for unchanged history, even
  // when the streaming tail or an unrelated task update rebuilds this page.
  final _messageWidgets = <(String?, String), ({String text, bool mine, bool streaming, String? reaction, DateTime? time, Widget widget})>{};
  // zy-control-v1: Chat is the master controller and never routes a Muse
  // message into a Work dialog or a legacy submit.
  bool _control = false;
  HostConnection? _controlConnection;
  Timer? _controlPoll;
  final _controlSeen = <String>{};
  final _controlTasks = <String, MuseTask>{};
  // Preparation authorization can change without a task stateSeq. Never
  // merge this fresh HTTP projection into durable receipt/history caches.
  List<MuseTask> _preparedTasks = const [];
  HostConnection? _preparedConnection;
  Object? _preparedGeneration;
  DateTime? _nextPreparedPoll;
  bool _preparedObserved = false;
  Object? _preparedProjectionKey;
  Map<String,List<MuseTask>> _preparedProjection=const {};

  Map<String,List<MuseTask>> _preparedGroupsFor(ChatState? chat,List<String> ids,
      Iterable<SessionLogEvent> events,HostConnection? connection) {
    final id=_chatSessionId;
    if(!_control || chat==null || id==null || _mainUnavailable || _previewMain ||
        connection==null || !identical(connection,_preparedConnection) ||
        !identical(connection.client.mux.generation,_preparedGeneration) ||
        _preparedTasks.isEmpty) {
      _preparedProjectionKey=null;
      _preparedProjection=const {};
      return _preparedProjection;
    }
    final v=events is SessionLogView ? (events.epoch,events.newestSeq) : null;
    final key=(id,events,v,ids.length,ids.firstOrNull,ids.lastOrNull,
        _preparedTasks.map((t)=>(t.taskId,t.requestId,t.workSessionId,t.preparation!.identity)).join('|'));
    if(v!=null && key==_preparedProjectionKey)return _preparedProjection;
    _preparedProjectionKey=key;
    return _preparedProjection=musePreparedGroups(chatId:id,items:chat.items,
      tasks:_preparedTasks,visible:ids.toSet(),events:events);
  }
  String? _workflowCoverage;
  Set<String> _latestWorkflowIds=const {};
  final _ownerIntentIndex = MuseOwnerIntentIndex();
  String get storageKey => 'muse.work.v1.${widget.scope}';
  String get chatStorageKey => 'muse.chat.session.v1.${widget.hostKey}';
  String get pendingKey => 'muse.work.pending.v1.${widget.hostKey}';

  @override
  void initState() {
    super.initState();
    _nativeChatSurface = ref.read(nativeChatSurfaceProvider.notifier);
    _publishNativeChatSurface();
    _savedDrafts = ref.read(_savedDraftsProvider);
    _scroll.addListener(() {
      final away = _scroll.hasClients && _scroll.position.pixels > 96;
      if (_awayFromBottom.value != away) _awayFromBottom.value = away;
    });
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
    ref.listenManual(museMainChatReturnProvider, (_, _) {
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (connection == null) return;
      unawaited(_returnMain(connection));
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
        unawaited(_connected(connection).then((_) {
          if (!mounted) return;
          final pendingOpen = ref.read(museChatOpenProvider);
          if (pendingOpen != null) unawaited(_openChatRequest(pendingOpen));
        }));
      }
    } on Object {
      if (mounted) setState(() => error = context.l10n.museUnknown);
    }
  }

  bool _mainOwns(HostConnection connection, Object? generation) =>
      mounted && identical(ref.read(activeConnectionProvider).asData?.value, connection) &&
      identical(connection.client.mux.generation, generation);

  Future<bool> _resolveMain(HostConnection connection, {bool refresh = false}) async {
    final generation = connection.client.mux.generation;
    if (!ready || !_mainOwns(connection, generation)) return false;
    while (_mainRead != null) {
      await _mainRead!;
      if (!_mainOwns(connection, generation)) return false;
      if (!refresh && identical(_mainGeneration, generation) && _mainKnown && !_mainFailed) return true;
    }
    if (!refresh && _mainKnown && !_mainFailed && identical(_mainGeneration, generation)) return true;
    final completer = Completer<bool>();
    _mainRead = completer.future;
    final visibleLoading = !_mainKnown || _mainPointer == null || _mainFailed;
    if (visibleLoading) setState(() { _mainLoading = true; _mainFailed = false; });
    var ok = false;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!_mainOwns(connection, generation)) return false;
      _localMigrationId ??= prefs.getString(chatStorageKey);
      _mainPreviouslySupported = _mainPreviouslySupported || prefs.getBool('$chatStorageKey.mainPointer') == true;
      final pointer = await MuseMainChatApi(connection.client).read(previouslySupported: _mainPreviouslySupported || _mainPointer != null);
      if (pointer != null && _mainOwns(connection, generation)) {
        _mainPreviouslySupported = true;
        if (prefs.getBool('$chatStorageKey.mainPointer') != true) {
          await prefs.setBool('$chatStorageKey.mainPointer', true);
        }
      }
      if (!_mainOwns(connection, generation)) return false;
      // A modern Host owns the binding, regardless of device address, app
      // reinstall, saved phone id or recent session order.
      if (_mainPointer != null && pointer == null) throw StateError('main chat endpoint disappeared');
      final oldPointer = _mainPointer;
      final previousChat = _chatSessionId;
      final wasPreview = _previewMain;
      final wasMissing = _restoreMissing;
      if (pointer != null && oldPointer != null && pointer.scopeId != oldPointer.scopeId) {
        throw StateError('main chat owner scope changed');
      }
      if (pointer?.status == MuseMainChatStatus.bound) {
        // Local id is only a migration hint/cache; the server remains true.
        final boundId = pointer!.sessionId!;
        if (prefs.getString(chatStorageKey) != boundId) await prefs.setString(chatStorageKey, boundId);
        if (!_mainOwns(connection, generation)) return false;
        if (!_previewMain || _chatSessionId == pointer.sessionId) {
          if (_chatSessionId != pointer.sessionId) _attachChatSession(pointer.sessionId!);
          _previewMain = false;
        }
        _pendingChatRestore = null;
        _restoreMissing = false;
      } else if (pointer != null) {
        _pendingChatRestore = null;
        // Never promote or silently create when an owner must decide.
        if (!_previewMain && _chatSessionId != null) _previewMain = true;
      }
      final unchanged = !visibleLoading && oldPointer?.status == MuseMainChatStatus.bound &&
          pointer?.status == MuseMainChatStatus.bound && oldPointer?.sessionId == pointer?.sessionId &&
          oldPointer?.revision == pointer?.revision && identical(_mainGeneration, generation) &&
          !wasPreview && !wasMissing && previousChat == _chatSessionId;
      if (!unchanged) {
        setState(() {
          _mainPointer = pointer;
          _mainKnown = true;
          _mainGeneration = generation;
          _mainFailed = false;
        });
      }
      if (pointer != null) _publishNativeChatSurface();
      if (_chatSessionId case final session?) unawaited(_reconcileSendJournal(session));
      ok = true;
      return true;
    } on Object {
      if (_mainOwns(connection, generation)) setState(() { _mainFailed = true; _mainKnown = false; });
      return false;
    } finally {
      if (identical(_mainRead, completer.future)) _mainRead = null;
      if (_mainLoading && _mainOwns(connection, generation)) setState(() => _mainLoading = false);
      completer.complete(ok);
    }
  }

  Future<void> _returnMain(HostConnection connection) async {
    _previewMain = false;
    final ok = await _resolveMain(connection, refresh: true);
    if (!ok || !mounted) return;
    if (_mainPointer != null && _mainPointer!.status != MuseMainChatStatus.bound) {
      _saveComposer();
      _retireSends();
      _chatSub?.close();
      _chatSub = null;
      _clearControlPresentation();
      setState(() {
        _previewMain = false;
        _chatSessionId = null;
        _dshChat = false;
        input.clear();
        _drafts = const [];
      });
      _publishNativeChatSurface();
    }
  }

  Future<void> _setMain(HostConnection connection, {String? sessionId, bool create = false}) async {
    if (_mainMutating || _mainPointer == null) return;
    final pointer = _mainPointer!;
    final generation = connection.client.mux.generation;
    final confirmed = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: Text(create ? context.l10n.museMainCreateTitle : context.l10n.museMainBind),
      content: Text(create ? context.l10n.museMainCreateConfirm
          : context.l10n.museMainBindConfirm),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.l10n.commonCancel)),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(context.l10n.museMainConfirm)),
      ],
    ));
    if (confirmed != true || !_mainOwns(connection, generation) || _mainPointer != pointer) return;
    setState(() => _mainMutating = true);
    try {
      final api = MuseMainChatApi(connection.client);
      final id = _mainCreateRequest ??= base64Url.encode(List.generate(18, (_) => Random.secure().nextInt(256)));
      if (create) {
        await api.create(pointer, id);
      } else {
        await api.bind(pointer, sessionId!);
      }
      if (!_mainOwns(connection, generation)) return;
      _previewMain = false;
      await _resolveMain(connection, refresh: true);
      final selected = _mainPointer;
      if (selected?.status == MuseMainChatStatus.bound && (create || selected?.sessionId == sessionId)) {
        _mainCreateRequest = null;
      }
    } on Object {
      if (_mainOwns(connection, generation)) {
        await _resolveMain(connection, refresh: true);
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.museMainUnconfirmed)));
      }
    } finally {
      if (mounted) setState(() => _mainMutating = false);
    }
  }

  Future<void> _retryMain(HostConnection connection) async {
    if (await _resolveMain(connection, refresh: true)) {
      await _restorePendingChat(connection, refreshAfter: false);
      await _refreshTasks(connection);
    }
  }

  Widget _mainChatBanner(HostConnection connection) {
    final pointer = _mainPointer;
    // Temporary connectivity/recovery belongs to the compact status overlay;
    // this measured footer contains only explicit owner choices.
    if (_mainFailed || !_mainKnown || _mainLoading && pointer == null) return const SizedBox.shrink();
    if (pointer == null) return const SizedBox.shrink();
    if (_previewMain) {
      return Wrap(alignment: WrapAlignment.center, children: [
      Text(context.l10n.museMainPreview),
      TextButton(onPressed: () => _returnMain(connection), child: Text(context.l10n.museMainReturn)),
      if (_chatSessionId != null)
        TextButton(onPressed: _mainMutating ? null : () => _setMain(connection, sessionId: _chatSessionId), child: Text(context.l10n.museMainBind)),
    ]);
    }
    if (pointer.status == MuseMainChatStatus.bound) return const SizedBox.shrink();
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Text(pointer.status == MuseMainChatStatus.missing ? context.l10n.museMainMissing : context.l10n.museMainChoose),
      if (pointer.hasCandidates)
        TextButton(onPressed: _mainMutating ? null : () async {
          final generation = connection.client.mux.generation;
          final selected = await showModalBottomSheet<String>(
            context: context,
            isScrollControlled: true,
            builder: (_) => _MainChatCandidatesSheet(
              pointer: pointer,
              api: MuseMainChatApi(connection.client),
              localMigrationId: _localMigrationId,
              isCurrent: () => _mainOwns(connection, generation) && _mainPointer == pointer,
            ),
          );
          if (selected != null && _mainOwns(connection, generation) && _mainPointer == pointer) {
            setState(() => _previewMain = true);
            _attachChatSession(selected);
          }
        }, child: Text(context.l10n.museMainCandidates)),
      if (pointer.pendingCreate || (pointer.status != MuseMainChatStatus.bound && !pointer.hasCandidates))
        TextButton(onPressed: _mainMutating ? null : () => _setMain(connection, create: true), child: Text(pointer.pendingCreate ? context.l10n.museMainResumeCreate : context.l10n.museMainCreate)),
    ]);
  }

  /// Reattach the persisted DSH Chat session once the Host confirms it. The
  /// saved id is never replaced here: a transient failure schedules a bounded
  /// single-flight retry, and a permanent loss waits for an explicit new Chat.
  Future<void> _restorePendingChat(HostConnection connection, {bool refreshAfter = true}) async {
    if (!await _resolveMain(connection)) { _scheduleRestoreRetry(); return; }
    if (_mainPointer != null) return;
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
        if (refreshAfter) unawaited(_refreshTasks(connection));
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
    if (!await _resolveMain(connection, refresh: true)) return;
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
    if (_mainPointer != null) {
      // Old chat links are read-only previews, never device-local binding.
      _previewMain = _mainPointer?.sessionId != request.chatSessionId;
      _attachChatSession(request.chatSessionId);
      if (!_previewMain) await _ensureReturnedTask(connection, request);
      if (mounted) ref.read(museChatOpenProvider.notifier).consume(request);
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
  /// Work session that requested the return. In control mode Chat only tracks
  /// the task for its live browser entry; it never adds a receipt card.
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
        if (_mergeControlTask(link, task)) setState(() {});
        if (_controlSeen.add(key)) _markTaskOrigin(task);
        return;
      }
      if (links.contains(link)) return;
      final prefs = await SharedPreferences.getInstance();
      if (!owns() || !await prefs.setStringList(storageKey, [...links, link])) return;
      if (!owns() || links.contains(link)) return;
      setState(() {
        links.add(link);
        positions[link] = _displayCount();
      });
    } on Object {
      if (mounted) setState(() => error = context.l10n.museUnknown);
    }
  }

  void _attachChatSession(String sessionId) {
    if (_chatSessionId != sessionId) {
      _awayFromBottom.value = false;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _chatSessionId == sessionId && _scroll.hasClients) {
          _scroll.jumpTo(_scroll.position.minScrollExtent);
        }
      });
    }
    if (_chatSessionId != null && _chatSessionId != sessionId) {
      _saveComposer();
      _retireSends();
      _clearControlPresentation();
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
    _lastTaskRefreshSignal = null;
    _chatSub?.close();
    _chatSub = ref.listenManual(chatProvider(sessionId), (previous, next) {
      if (_stoppedActivity != null &&
          (_stoppedActivity?.$1 != sessionId ||
              (next.controlReady && !next.loading && !next.resyncing &&
                  next.connection == DshConnectionState.connected &&
                  (!next.running || (next.runningTurn != null && _stoppedActivity?.$2 != next.runningTurn?.startSeq))))) {
        _stoppedActivity = null;
      }
      if (mounted && _chatSessionId == sessionId) unawaited(_reconcileSendJournal(sessionId));
      if (!mounted || !_control || _chatSessionId != sessionId) return;
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (connection == null) return;
      // The same native SessionLogView survives all stream chunks, with a
      // new epoch on replacement/prepend. Refresh on durable changes or
      // lifecycle/turn boundaries, not on every typed delta. Untyped event
      // sources retain the conservative previous behavior.
      final events = ref.read(chatProvider(sessionId).notifier).events;
      if (events is SessionLogView) {
        final turn = next.turns.lastOrNull;
        final signal = (
          events, events.epoch, events.newestSeq,
          turn?.turn, turn?.startSeq, turn?.endSeq, next.running,
          next.loading, next.syncing, next.resyncing, next.streamLost,
          next.connection, connection.client.mux.generation,
        );
        if (_lastTaskRefreshSignal == signal) return;
        _lastTaskRefreshSignal = signal;
      } else {
        _lastTaskRefreshSignal = null;
      }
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
        _journalSignal = null;
        _sendJournalRows = const [];
        _sendJournalSession = null;
        _dshChat = true;
      });
      _publishNativeChatSurface();
    }
  }

  Future<void> _connected(HostConnection connection) async {
    _restoreAttempts = 0;
    if (!identical(_mainMuxClient, connection.client)) {
      await _mainMuxSub?.cancel();
      _mainMuxClient = connection.client;
      _mainMuxSub = connection.client.mux.states.listen((state) {
        if (state == DshConnectionState.connected && mounted &&
            identical(ref.read(activeConnectionProvider).asData?.value, connection)) {
          unawaited(_resolveMain(connection, refresh: true));
        }
      });
    }
    _controlCatchUpUntil = DateTime.now().add(const Duration(seconds: 20));
    await _restorePendingChat(connection, refreshAfter: false);
    await _refreshTasks(connection);
    if (_chatSessionId case final id?) await _reconcileSendJournal(id);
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
    final ticket = ++_resumeTicket;
    if (state != AppLifecycleState.resumed || !mounted) return;
    _recent?.invalidateAlbum();
    if (_plus && _recent != null) setState(() {});
    // Let the first interactive frame and transport recovery go first.
    unawaited(_resumeChat(ticket));
  }

  Future<void> _resumeChat(int ticket) async {
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || ticket != _resumeTicket) return;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    if (connection == null) return;
    _restoreAttempts = 0;
    final generation = connection.client.mux.generation;
    final pending = _mainRead;
    if (pending != null) await pending;
    if (!mounted || ticket != _resumeTicket || !_mainOwns(connection, generation)) return;
    if (pending == null || !_mainKnown || !identical(_mainGeneration, generation)) {
      if (!await _resolveMain(connection, refresh: true)) {
        if (mounted && ticket == _resumeTicket && _mainOwns(connection, generation)) {
          _scheduleRestoreRetry();
        }
        return;
      }
    }
    if (!mounted || ticket != _resumeTicket || !_mainOwns(connection, generation)) return;
    await _restorePendingChat(connection, refreshAfter: false);
    if (!mounted || ticket != _resumeTicket || !_mainOwns(connection, generation)) return;
    _controlCatchUpUntil = null;
    // One snapshot for an idle chat. Running tasks and newly dispatched work
    // keep their own discovery window and live updates.
    await _refreshTasks(connection);
  }

  void _clearControlPresentation() {
    _controlTasks.clear();
    _preparedTasks=const [];
    _preparedConnection=null;
    _preparedGeneration=null;
    _nextPreparedPoll=null;
    _preparedObserved=false;
    _preparedProjectionKey=null;
    _preparedProjection=const {};
    _workflowCoverage=null;
    _latestWorkflowIds=const {};
    _controlPresentationRevision++;
    _receiptProjectionKey = null;
    _receiptProjection = const [];
    _displayPrefix = null;
    _readReceipts = MuseReadReceiptIndex();
    _messageWidgets.clear();
  }

  // Only values used for receipt projection or the browser affordance need
  // trigger a page rebuild. Still retain the newest complete DTO for guards
  // and subsequent reads, including native stateSeq.
  Object _controlPresentation(MuseTask task) {
    final browser = task.browser, receipt = task.receipt;
    return (
      task.taskId, task.requestId, task.chatSessionId, task.chatScope,
      task.originChatMessageId, task.workSessionId, task.status,
      task.nativeWorkflowId, task.nativeWorkflowJobId, task.workflowState, task.nativeRunning, task.outcome, task.controlState,
      task.admissionPhase,task.lastError,task.nativePromptDurable,
      task.reviewState ?? task.control?.review, task.reviewMode,
      task.deliveredMessageId, task.receiptEventSeq, task.surfaces.length, task.surfaceReplySeq, task.deliverableReplySeq,
      task.deliverables.map((d)=>d.identity.toString()).join("|"),
      browser == null ? null : (browser.id, browser.task, browser.host, browser.epoch, browser.state, browser.seq,
        browser.readOnly, browser.workFinished, browser.ownerOnlyControl, browser.manual, browser.mode, browser.requestedMode, browser.modeAuthority, browser.width, browser.height,
        browser.domain, browser.actionLabel, browser.previewAvailable, browser.shareUrl,
        browser.presentationIntent,browser.retainUntil,browser.frameAcked),
      receipt == null ? null : (receipt.state, receipt.verified, receipt.summary, receipt.needsConclusion,
        receipt.reviewMode, receipt.reviewId, receipt.resultRefWorkSessionId, receipt.resultRefLink, receipt.eventSeq),
    );
  }

  bool _mergeControlTask(String link, MuseTask task) {
    final previousTask = _controlTasks[link];
    if (previousTask?.receiptEventSeq != null &&
        task.receiptEventSeq != null &&
        task.receiptEventSeq! < previousTask!.receiptEventSeq! &&
        task.reviewMode != 'model') {
      return false;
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
      if (previousTask.isTerminal && !task.isTerminal &&
          !(task.isNativeWorkflow && task.outcome=='unavailable')) {
        return false;
      }
      if (previousTask.stateSeq != null && (task.stateSeq ?? -1) < previousTask.stateSeq!) {
        return false;
      }
      final review = previousTask.reviewState ?? previousTask.control?.review;
      final nextReview = task.reviewState ?? task.control?.review;
      if (review == 'delivered' &&
          (nextReview != 'delivered' || (previousTask.reviewMode == 'model' && task.reviewMode != 'model'))) {
        return false;
      }
    }
    final previous = previousTask?.browser;
    final next = task.browser;
    final newerTask = task.stateSeq != null && previousTask?.stateSeq != null &&
        task.stateSeq! > previousTask!.stateSeq!;
    if (previous != null) {
      if (next == null) {
        // An authenticated terminal projection may remove an expired retained
        // viewer. Never keep a stale active entry forever after its removal.
        if (!task.isTerminal && !newerTask) return false;
      } else if (next.id == previous.id) {
        if (next.seq < previous.seq || next.epoch < previous.epoch) return false;
      } else if (!newerTask) {
        // A genuinely newer task revision can replace a browser generation,
        // but an old receipt/late HTTP result must not change its identity.
        return false;
      }
    }
    final changed = previousTask == null || _controlPresentation(previousTask) != _controlPresentation(task);
    _controlTasks[link] = task;
    if (changed) _controlPresentationRevision++;
    return changed;
  }

  void _pollControl() {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (!mounted || !_control || (lifecycle != null && lifecycle != AppLifecycleState.resumed)) return;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final chat = _chatSessionId;
    if (connection == null || chat == null) return;
    final now = DateTime.now();
    final running = ref.read(chatProvider(chat)).running;
    final activeTask = _controlTasks.values.any((task) => !task.isTerminal || task.browser?.active == true);
    // A task accepted during/after a send may not be known yet: keep a short
    // bounded discovery window for its live browser entry.
    final discovering = _controlDiscoveryUntil != null && now.isBefore(_controlDiscoveryUntil!);
    final catchingUp = _controlCatchUpUntil != null && now.isBefore(_controlCatchUpUntil!);
    final preparedDue=_preparedObserved &&
      (_nextPreparedPoll==null || !now.isBefore(_nextPreparedPoll!));
    if (running || activeTask || discovering || catchingUp || preparedDue) {
      unawaited(_refreshControlTasks(connection));
    }
  }

  /// Refresh the bridge task view for this Chat only to track a live browser
  /// entry and task provenance. Chat never renders technical receipt cards;
  /// tasks, progress and details live in Work/the task entry.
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
      final snapshot = await listMuseTaskSnapshot(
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
      final tasks=snapshot.tasks;
      final prepared=tasks.where((t)=>t.chatSessionId==chatId &&
          t.chatScope=='zy-life' && const {'verified','unverified','revoked'}.contains(t.preparationDeliveryState)).toList();
      final nextPrepared=prepared.where((t)=>t.preparation!=null).toList();
      String preparedKey(List<MuseTask> value)=>value.map((t)=>
          (t.taskId,t.requestId,t.workSessionId,t.preparation!.identity)).join('|');
      final changedPrepared=!identical(_preparedConnection,connection) ||
        !identical(_preparedGeneration,generation) ||
        preparedKey(nextPrepared)!=preparedKey(_preparedTasks);
      _preparedTasks=nextPrepared;
      _preparedObserved=_preparedObserved || prepared.isNotEmpty;
      _preparedConnection=connection;
      _preparedGeneration=generation;
      _nextPreparedPoll=DateTime.now().add(const Duration(seconds:20));
      final latestWorkflowIds=tasks.where((t)=>t.isNativeWorkflow).map((t)=>t.taskId).toSet();
      // A host can report unknown coverage before ever running a workflow.
      // Do not add a permanent Chat banner without an observed workflow.
      final knownWorkflow=latestWorkflowIds.isNotEmpty || snapshot.nativeWorkflowObserved || _workflowCoverage!=null;
      final coverage=knownWorkflow ? snapshot.nativeWorkflowCoverage ?? 'unknown' : null;
      final changedWorkflow=coverage!=_workflowCoverage ||
          latestWorkflowIds.length!=_latestWorkflowIds.length ||
          !_latestWorkflowIds.containsAll(latestWorkflowIds);
      _workflowCoverage=coverage;
      _latestWorkflowIds=latestWorkflowIds;
      final updates = <String, MuseTask>{};
      final marks = <MuseTask>[];
      for (final task in tasks) {
        if (task.chatSessionId != chatId ||
              task.chatScope=='zy-life' && const {'verified','unverified','revoked'}.contains(task.preparationDeliveryState)) {
          continue;
        }
        final link = 'T${task.taskId}';
        updates[link] = task;
        final key = '${widget.hostKey}|$chatId|${task.taskId}';
        if (_controlSeen.add(key)) marks.add(task);
      }
      var presentationChanged = changedWorkflow || changedPrepared;
      for (final entry in updates.entries) {
        if (_mergeControlTask(entry.key, entry.value)) presentationChanged = true;
      }
      if (mounted && presentationChanged) setState(() {});
      for (final task in marks) {
        _markTaskOrigin(task);
      }
    } on Object {
      // Legacy Work cache remains available. A failed native index read is
      // no proof the last child is still running or that there are none.
      if (mounted && current(connection) && _chatSessionId==chatId &&
          identical(generation,connection.client.mux.generation)) {
        final changedPrepared=_preparedTasks.isNotEmpty;
        final changedWorkflow=_workflowCoverage!=null &&
            (_workflowCoverage!='unknown' || _latestWorkflowIds.isNotEmpty);
        _nextPreparedPoll=DateTime.now().add(const Duration(seconds:20));
        if(changedPrepared || changedWorkflow) {
          setState((){
            _preparedTasks=const [];
            if(changedWorkflow){
              _workflowCoverage='unknown';
              _latestWorkflowIds=const {};
            }
          });
        }
      }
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
      if (_mergeControlTask('T${task.taskId}', task)) setState(() {});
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

  /// The durable receipt fold is unchanged during a pure stream update.
  List<MuseReceiptFallback> _currentReceipts(ChatState state, Iterable<SessionLogEvent>? snapshot) {
    final sessionId = _chatSessionId;
    if (!_control || sessionId == null) return const [];
    final events = snapshot ?? ref.read(chatProvider(sessionId).notifier).events;
    // The production event source exposes an epoch and cursor. Unknown
    // sources are not assumed immutable and take the full correctness path.
    final key = events is SessionLogView
        ? (sessionId, events, events.epoch, events.newestSeq, _controlPresentationRevision, state.hasMoreHistory)
        : null;
    if (key != null && key == _receiptProjectionKey) return _receiptProjection;
    final projection = projectMuseReceipts(
      chatSessionId: sessionId,
      events: events,
      tasks: _controlTasks.values,
      hasMoreHistory: state.hasMoreHistory,
    );
    _receiptProjectionKey = key;
    _receiptProjection = projection;
    return projection;
  }

  /// Plain text bubbles; persona marks must not leak into the conversation.
  List<(bool, String)> _dshDisplay(ChatState state, [List<String>? ids, Map<int, Widget>? media, Map<int, MuseReceiptFallback>? receipts, List<DateTime?>? times, Set<int>? timeGroups, Set<int>? streamingRows, Iterable<SessionLogEvent>? snapshot]) {
    final out = <(bool, String)>[];
    final fallbacks = _currentReceipts(state, snapshot);
    var cursor = 0;
    var start = 0;
    DateTime? previousTime;
    final items = state.items;
    final prefix = _displayPrefix;
    if (items is! LiveChatItems) _displayPrefix = null;
    if (_control && items is LiveChatItems &&
        prefix != null && items.sharesDurablePrefix(prefix.items) && identical(fallbacks, prefix.fallbacks)) {
      out.addAll(prefix.rows);
      ids?.addAll(prefix.ids);
      media?.addAll(prefix.media);
      receipts?.addAll(prefix.receipts);
      times?.addAll(prefix.times);
      timeGroups?.addAll(prefix.timeGroups);
      previousTime = prefix.lastKnownTime;
      cursor = prefix.cursor;
      start = items.durableLength;
    }
    void rememberPrefix() {
      if (!_control || items is! LiveChatItems || ids == null || media == null || receipts == null || times == null || timeGroups == null) return;
      _displayPrefix = _MuseDisplayPrefix(
        items, fallbacks, List.of(out), List.of(ids), Map.of(media), Map.of(receipts), List.of(times), Set.of(timeGroups), previousTime, cursor,
      );
    }
    void appendTime(DateTime? source) {
      final time = validMuseTime(source);
      if (times != null && time != null) {
        if (museTimeStartsGroup(time, previousTime)) timeGroups?.add(times.length);
        previousTime = time;
      }
      times?.add(time);
    }
    void insertReceiptsBefore(int? seq) {
      while (cursor < fallbacks.length && (seq == null || fallbacks[cursor].seq < seq)) {
        final fallback = fallbacks[cursor++];
        ids?.add('receipt:${fallback.taskId}');
        receipts?[out.length] = fallback;
        appendTime(fallback.time);
        out.add((false, fallback.text(english: AppLocale.isEnglish)));
      }
    }
    for (var index = start; index < items.length; index++) {
      // The prefix contains only committed items/receipts. Pending input
      // and live drafts always use today's data and keep their keys.
      if (start == 0 && items is LiveChatItems && index == items.durableLength) rememberPrefix();
      final item = items[index];
      if (item is UserChatItem || item is AssistantChatItem) {
        insertReceiptsBefore(item is UserChatItem ? item.seq : (item as AssistantChatItem).seq);
      }
      if (item is UserChatItem && item.sourceKind == 'user') {
        ids?.add('u:${item.messageId ?? item.requestId ?? item.seq}');
        if (media != null && (item.images.isNotEmpty || item.files.isNotEmpty)) {
          media[out.length] = SentAttachments.echoed(
            sessionId: _chatSessionId!,
            messageScope: (item.messageId ?? item.requestId ?? item.seq).toString(),
            images: item.images,
            files: item.files,
          );
        }
        appendTime(item.time);
        out.add((true, item.text));
      } else if (item is AssistantChatItem) {
        final text = companionWithoutMarks(item.text, streaming: item.streaming);
        if (text.isNotEmpty) {
          if (item.streaming) streamingRows?.add(out.length);
          ids?.add('a:${item.rowKey ?? item.id}');
          appendTime(item.time);
          out.add((false, text));
        }
      }
    }
    insertReceiptsBefore(null);
    for (final pending in state.pending) {
      if (pending.sourceKind == 'plugin:dsh-go-bridge' || pending.isAutomatic) continue;
      ids?.add('u:${pending.requestId}');
      if (media != null && pending.attachments.isNotEmpty) {
        media[out.length] = SentAttachments.pending(pending.attachments);
      }
      appendTime(null); // Optimistic device time is not a durable Host timestamp.
      out.add((true, pending.text));
    }
    return out;
  }

  Future<void> _showNativeWorkflowTask(MuseTask task) async {
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final generation = connection?.client.mux.generation;
    if (!mounted || connection == null || generation == null ||
        !current(connection) || !task.isNativeWorkflow ||
        task.chatSessionId != _chatSessionId) { return; }
    final host = ref.read(activeHostProvider);
    // Read-only detail uses the same owner/host and authenticates the actual
    // native child identity before reading its bounded log. Never select the
    // child in Work or as the canonical Chat.
    await showModalBottomSheet<HubActivityAction>(
      context:context, useSafeArea:true, isScrollControlled:true, showDragHandle:true,
      builder:(_) => HubActivityDetail(
        row:HubActivityRow(source:HubActivitySource.nativeWorkflow,
          when:hubDate(task.createdAtMs) ?? DateTime.fromMillisecondsSinceEpoch(0),task:task),
        client:connection.client, boundHost:host, ownerGeneration:generation),
    );
  }

  /// Reopen recovery: read the bridge's own task list for this Chat session, so
  /// a task the Host already accepted comes back with the same taskId and is
  /// never dispatched a second time. Read-only; a failure leaves the persisted
  /// request id in place, which still makes the next confirmation idempotent.
  void _markTaskOrigin(MuseTask task) {
    if (task.isNativeWorkflow) return; // read-only child is not a new manual Work session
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
      final found = [for (final task in tasks) if (!task.isNativeWorkflow) 'T${task.taskId}'].where((link) => !links.contains(link)).toList();
      // The confirmed goal reached the Host before the app left: its request id
      // is spent, so a later confirmation of the same words is a new task.
      final settled = pendingRequestId != null && tasks.any((task) => !task.isNativeWorkflow && task.requestId == pendingRequestId);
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
    // Detach after the widget tree update; a newer mounted surface owns its
    // own token and cannot be cleared by this one.
    final surface = _nativeChatSurface;
    final owner = _nativeChatSurfaceOwner;
    scheduleMicrotask(() => surface.detach(owner));
    _retireSends();
    WidgetsBinding.instance.removeObserver(this);
    _restoreTimer?.cancel();
    _restoreTimer = null;
    _controlPoll?.cancel();
    unawaited(_mainMuxSub?.cancel());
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
    _scroll.dispose();
    _awayFromBottom.dispose();
    input.dispose();
    focus.dispose();
    super.dispose();
  }

  void drawer() async {
    if (ref.read(homeTabProvider) != HomeTab.companion) return;
    if (widget.parent.drawerAction.value.$1 == CompanionDrawerAction.openSchedules) {
      final host = ref.read(activeHostProvider);
      await Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => SchedulesPage(
          boundHost: host,
          chatSessionId: _chatSessionId,
          resolveCreateSession: () async {
            if (!mounted || ref.read(activeHostProvider) != host) return null;
            final connection = ref.read(activeConnectionProvider).asData?.value;
            if (connection == null || !current(connection)) return null;
            final id = await _chatReference(connection);
            if (!current(connection) || !_dshChat || id != _chatSessionId) return null;
            return id; // never use the legacy selected Work conversation
          },
        ),
      ));
      return;
    }
    if (busy) return;
    if (_mainPointer != null && widget.parent.drawerAction.value.$1 != CompanionDrawerAction.openRoom) {
      final connection = ref.read(activeConnectionProvider).asData?.value;
      if (connection != null) await _resolveMain(connection, refresh: true);
      return;
    }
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
        _clearControlPresentation();
        _lastTaskRefreshSignal = null;
        _eventTail?.cancel();
        _chatEventRefreshAt = null;
        _chatSub?.close();
        _chatSub = null;
        _recovered.clear();
        if (mounted) {
          setState(() {
            _chatSessionId = null;
            _dshChat = false;
            messages.clear();
            _reactions.clear();
            links.clear();
            positions.clear();
            error = null;
            _drafts = const [];
            input.clear();
          });
          _publishNativeChatSurface();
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
    setState(() { busy = false; _legacyAwaitingGeneration = null; _preparingGeneration = null; _preparingSession = null; });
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
    _legacyAwaitingGeneration = null;
    _preparingGeneration = null;
    _preparingSession = null;
    _sendEpoch++;
    for (final d in _pendingSends) { _saveUnconfirmed(d); }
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

  Future<void> send({bool query = false, _QueuedSend? snapshot, int? steerStartSeq}) async {
    // Native main Chat owns an explicit send intent from the instant of the
    // tap, before model probing or host I/O. A second tap of the emptied
    // composer is inert; independently typed text is a new intent.
    if (!query && snapshot == null && _chatSessionId != null && (_mainPointer != null || _control)) {
      final raw = input.text.trim(), drafts = _drafts;
      final connection = ref.read(activeConnectionProvider).asData?.value;
      final session = _chatSessionId;
      if ((raw.isEmpty && drafts.isEmpty) || !ready || _mainUnavailable || _picking ||
          connection == null || !current(connection) || session == null) {
        return;
      }
      snapshot = _QueuedSend(raw: raw, drafts: List.unmodifiable(drafts),
          hostKey: widget.hostKey, chatId: session, connection: connection,
          generation: connection.client.mux.generation, scope: widget.scope,
          feed: _feedDraft, requestId: newMuseSendId(), ownerScope: _mainPointer?.scopeId,
          steerStartSeq: steerStartSeq);
      input.clear();
      setState(() => _drafts = const []);
      final intent = snapshot;
      // Commit the accepted composer intent before the busy queue or any
      // potentially long model probe. No native delivery if persistence fails.
      try {
        await _sendJournal(session, intent.ownerScope).record(MuseUnconfirmedSend(
          id: intent.requestId!, digest: museSendDigest(intent.raw, intent.drafts),
          hasAttachments: intent.drafts.isNotEmpty, feedKey: intent.feed?.key, steerStartSeq: intent.steerStartSeq));
      } catch (_) {
        if (mounted) setState(() { _saveUnconfirmed(intent); error = '无法保存发送记录，消息未发送。请重试原消息。'; });
        return;
      }
      if (!mounted) return;
      if (!identical(connection, ref.read(activeConnectionProvider).asData?.value) ||
          !identical(intent.generation, connection.client.mux.generation) ||
          intent.chatId != _chatSessionId || intent.ownerScope != _mainPointer?.scopeId) {
        setState(() => _saveUnconfirmed(intent));
        return;
      }
    }
    final raw = snapshot?.raw ?? input.text.trim();
    final attachments = snapshot?.drafts ?? _drafts;
    if (busy || _probing || (snapshot == null && _pendingSends.isNotEmpty)) {
      if (!query && (raw.isNotEmpty || attachments.isNotEmpty)) {
        final connection = ref.read(activeConnectionProvider).asData?.value;
        if (connection == null || !current(connection) || _picking) return;
        _pendingSends.add(
          snapshot ?? _QueuedSend(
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
        if (snapshot == null) {
          input.clear();
          setState(() => _drafts = const []);
        }
      }
      return;
    }
    if (_mainUnavailable || (!query && _picking && attachments.isNotEmpty && snapshot == null)) {
      if (snapshot != null) _saveUnconfirmed(snapshot);
      return;
    }
    if (!ready || (!query && raw.isEmpty && attachments.isEmpty) || ref.read(homeTabProvider) != HomeTab.companion) {
      if (snapshot != null) _saveUnconfirmed(snapshot);
      return;
    }
    final l = context.l10n;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final host = ref.read(activeHostProvider);
    if (connection == null || connection.kind != host.kind || (!host.isLocal && connection.hostId != host.id)) {
      if (snapshot != null) _saveUnconfirmed(snapshot);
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
    if (!query && generationAtTap != null) {
      setState(() {
        _preparingGeneration = generationAtTap;
        _preparingSession = _chatSessionId;
        error = null;
      });
    }
    bool valid() =>
        epoch == _sendEpoch && current(connection) && identical(generationAtTap, connection.client.mux.generation);
    void uncertain() {
      if (!query &&
          (snapshot != null ||
              !mounted ||
              input.text.trim() != raw ||
              (attachments.isNotEmpty && !identical(_drafts, attachments)))) {
        _saveUnconfirmed(original);
      }
      _retireSends();
      if (mounted) setState(() => error = '发送结果未确认，请先查看原对话');
    }

    // This is a verified pre-send failure, not an uncertain delivery.
    // Restore an emptied composer (or retain a separate draft if the owner
    // has already typed something new). No model request was emitted.
    void modelUnverified() {
      if (mounted && valid()) {
        if (input.text.trim().isEmpty) {
          input.text = raw;
          input.selection = TextSelection.collapsed(offset: input.text.length);
          setState(() => _drafts = attachments);
        } else if (input.text.trim() != raw || (attachments.isNotEmpty && !identical(_drafts, attachments))) {
          _saveUnconfirmed(original);
        }
        final zh = Localizations.localeOf(context).languageCode == 'zh';
        setState(() => error = zh
            ? '聊天模型路线未核实，本消息尚未发送。请检查所选模型或重连后再试。'
            : 'Chat model route unverified. Message not sent; check the selection or reconnect.');
      } else {
        _saveUnconfirmed(original);
      }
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
      } on MuseModelUnverified {
        modelUnverified();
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
    if (support == MuseControlSupport.available || _mainPointer != null) {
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
      } on MuseModelUnverified {
        modelUnverified();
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
    } on MuseModelUnverified {
      modelUnverified();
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
    if (!await _resolveMain(connection) || _mainUnavailable) return null;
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
    if (!await _resolveMain(connection, refresh: true) || _mainUnavailable) throw StateError('main Chat not confirmed');
    final reuse =
        generation != null && identical(_verifiedGeneration, generation) && _chatSessionId != null && _dshChat;
    final support = reuse ? MuseChatSupport.available : await museDshChatSupport(client);
    if (support == MuseChatSupport.unknown) throw StateError('chat preset probe failed');
    if ((_control || _mainPointer != null || attachments.isNotEmpty) && support != MuseChatSupport.available) {
      throw StateError('control chat preset unavailable');
    }
    if (support == MuseChatSupport.available) {
      if (!currentChat()) throw StateError('retired Chat');
      // Within one verified connection generation the Chat session id and its
      // Chat preset were already confirmed; only re-probe after a new session,
      // reconnect, or lost verification. Authorization is never cached.
      final sessionId = _mainPointer?.sessionId ?? (reuse
          ? _chatSessionId!
          : await ensureMuseChatSession(
              client,
              storageKey: chatStorageKey,
              current: currentChat,
              preserveSaved: true,
              knownSupport: MuseChatSupport.available,
            ));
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
      // Follow the currently selected Work model by reading its projection;
      // this is exactly the same resolver used by the model pill and drawer.
      // A host/Work selection change cannot reuse an older reconciliation.
      ModelSelection? work;
      if (explicit == null && widget.session != null && catalog != null) {
        try {
          work = (await client.projections(widget.session!))?.nextModel;
        } on Object {
          // The Work route could not be sampled. Do not claim it is selected.
          catalog = null;
        }
        if (!currentChat()) throw StateError('retired Chat');
        ref.invalidate(museWorkModelProvider(widget.session!));
      }
      final route = explicit ?? museModelDefault(catalog, work);
      // With no independent model choice and no selected Work session,
      // transient catalogue loss must not disable an otherwise-live native
      // Chat. Keep its own existing route unchanged and report it unverified
      // until the actual request header arrives. A chosen/followed Work route
      // must never silently be replaced by another provider.
      if (_control && route == null && widget.session != null) {
        throw const MuseModelUnverified();
      }
      final identity = route == null ? null : jsonEncode([explicit != null, route.toJson()]);
      final projectedChat = ref.read(chatProvider(sessionId));
      final modelVerified =
          identity != null &&
          projectedChat.controlReady && !projectedChat.loading &&
          projectedChat.connection == DshConnectionState.connected &&
          sameMuseModel(projectedChat.model, route) &&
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
          work: work,
          currentChat: currentChat,
        );
        if (!currentChat()) throw StateError('retired Chat');
        // An older host with neither the Chat route setter nor a usable
        // projection may still use its own default. That is not verification.
        // Never send on an unconfirmed explicit or followed Work model, or on
        // the modern owner-bound Chat path.
        if (!modelChecked && (_control || explicit != null || sameMuseModel(route, work))) {
          throw const MuseModelUnverified();
        }
        if (modelChecked) {
          _verifiedModelGeneration = generation;
          _verifiedModelSession = sessionId;
          _verifiedModelIdentity = identity;
        }
      }
      final id = snapshot?.requestId;
      final owner = snapshot?.ownerScope;
      if (id != null && (snapshot!.chatId != sessionId || snapshot.hostKey != widget.hostKey ||
          owner != _mainPointer?.scopeId)) {
        throw StateError('send intent scope changed');
      }
      final feed = snapshot == null ? _feedDraft : snapshot.feed;
      if (feed != null && feed.session != sessionId) throw StateError('动态讨论会话已切换');
      final message = feed == null ? raw : '【动态讨论 ${feed.key}】${raw.substring(_feedLabel.trimRight().length).trim()}';
      final journal = id == null ? null : _sendJournal(sessionId, owner);
      if (id != null) {
        await journal!.record(MuseUnconfirmedSend(id: id,
          digest: museSendDigest(snapshot!.raw, snapshot.drafts), hasAttachments: attachments.isNotEmpty,
          feedKey: feed?.key, steerStartSeq: snapshot.steerStartSeq));
        if (!currentChat()) throw StateError('retired Chat');
      }
      final steer = snapshot?.steerStartSeq;
      bool sameTurn() => steer == null || ref.read(chatProvider(sessionId)).runningTurn?.startSeq == steer;
      // Ordinary chat always queues a NEW native turn; only an explicit owner
      // supplement to the exact current turn may use steer.
      if (!sameTurn() && (id == null || !ref.read(chatProvider(sessionId).notifier).promptAccepted(id))) {
        throw StateError('original supplement turn no longer active');
      }
      final ok = await ref
          .read(chatProvider(sessionId).notifier)
          .send(message, attachments: attachments, verbatim: true,
            mode: steer == null ? SendMode.queue : SendMode.steer,
            originalRequestId: id, deliveryAllowed: () {
              final allowed = currentChat() && sameTurn();
              if (allowed && mounted && _preparingGeneration != null) {
                setState(() { _preparingGeneration = null; _preparingSession = null; });
              }
              return allowed;
            });
      _verifiedGeneration = ok && currentChat() ? generation : null;
      if (!ok) throw StateError('chat send failed');
      if (id != null) {
        await journal!.settle(id);
        _savedDrafts.removeWhere((draft) => draft.requestId == id);
        if (mounted) setState(() => _sendJournalRows = _sendJournalRows.where((row) => row.id != id).toList());
      }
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

    if (snapshot?.requestId != null) throw StateError('native intent cannot fall back');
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
      onSent: () {
        if (mounted && currentChat()) setState(() { _legacyAwaitingGeneration = generation; _preparingGeneration = null; _preparingSession = null; });
      },
      onUsage: (_) {},
      onText: (fragment) {
        if (fragment.trim().isNotEmpty && _legacyAwaitingGeneration != null && mounted && currentChat()) {
          setState(() => _legacyAwaitingGeneration = null);
        }
      },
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

  bool _draftBelongs(_QueuedSend d) => d.requestId == null
      ? d.scope == widget.scope && (d.chatId == null || d.chatId == _chatSessionId)
      : d.hostKey == widget.hostKey && d.chatId == _chatSessionId && d.ownerScope == _mainPointer?.scopeId;

  void _retryIntent(_QueuedSend draft) {
    final connection = ref.read(activeConnectionProvider).asData?.value;
    if (!mounted || busy || _probing || !ready || connection == null || !current(connection) ||
        !_draftBelongs(draft)) {
      return;
    }
    setState(() => _savedDrafts.remove(draft));
    unawaited(send(snapshot: draft.rebound(connection, widget.scope)));
  }

  void _retryColdIntent(MuseUnconfirmedSend row) {
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final session = _chatSessionId;
    if (!mounted || busy || _probing || !ready || connection == null || !current(connection) ||
        session == null || _sendJournalSession != session) {
      return;
    }
    final raw = input.text.trim(), drafts = _drafts;
    if (museSendDigest(raw, drafts) != row.digest) {
      setState(() => error = '请重新填入上次原文字与原附件，再点重试；普通发送会创建新消息。');
      return;
    }
    final draft = _QueuedSend(raw: raw, drafts: List.unmodifiable(drafts),
      hostKey: widget.hostKey, chatId: session, generation: connection.client.mux.generation,
      scope: widget.scope, connection: connection, requestId: row.id, ownerScope: _mainPointer?.scopeId,
      feed: row.feedKey == null ? null : (session: session, key: row.feedKey!),
      steerStartSeq: row.steerStartSeq);
    input.clear();
    setState(() => _drafts = const []);
    unawaited(send(snapshot: draft));
  }

  Future<void> _chooseSupplement() async {
    final id = _chatSessionId;
    if (id == null || !_control) return;
    final turn = ref.read(chatProvider(id)).runningTurn?.startSeq;
    if (turn == null) return;
    final chosen = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('发送到当前对话？'),
      content: const Text('普通发送会开启独立的新一轮。仅在这里选择补充时才交给当前正在处理的对话；不会自动发送给其他任务。'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
        TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('补充当前对话')),
      ],
    ));
    if (chosen == true && mounted && _chatSessionId == id &&
        ref.read(chatProvider(id)).runningTurn?.startSeq == turn) {
      unawaited(send(steerStartSeq: turn));
    }
  }

  Future<void> _stopChat() async {
    if (_mainUnavailable) return;
    final connection = ref.read(activeConnectionProvider).asData?.value;
    final id = _chatSessionId;
    setState(() {
      _retireSends();
      if (id != null) _stoppedActivity = (id, ref.read(chatProvider(id)).runningTurn?.startSeq);
    });
    if (connection == null || id == null) return;
    try {
      await connection.client.cancel(id);
    } on Object {
      if (mounted && _chatSessionId == id && current(connection)) {
        setState(() => error = context.l10n.stateChatStopFailed);
      }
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
    final receipts = <int, MuseReceiptFallback>{};
    final times = <DateTime?>[];
    final timeGroups = <int>{};
    // Read an unversioned source once per build. Do not cache mutable host
    // events across frames. Native logs retain their epoch/cursor fast path.
    final source = chatState == null ? null : ref.read(chatProvider(_chatSessionId!).notifier).events;
    final events = source is SessionLogView ? source : source?.toList(growable: false) ?? const <SessionLogEvent>[];
    final streamingRows = <int>{};
    final display = chatState == null ? messages : _dshDisplay(chatState, ids, media, receipts, times, timeGroups, streamingRows, events);
    if (chatState == null) times.addAll(List<DateTime?>.filled(display.length, null));
    final connection = ref.watch(activeConnectionProvider).asData?.value;
    // A bounded transcript alone cannot prove there are no pending proposals.
    // Hydrate the same owner/host canonical snapshot, then fold actual native
    // intent events and Work status without locking the composer.
    final intentSurface = _control && !_previewMain && _chatSessionId != null && chatState != null;
    final readSnapshot = intentSurface
        ? ref.watch(museOwnerIntentSnapshotProvider(_chatSessionId!)).asData?.value
        : null;
    final pointer = _mainPointer;
    final snapshot = pointer == null || readSnapshot?.scopeId == pointer.scopeId &&
        readSnapshot?.mainRevision == pointer.revision ? readSnapshot : null;
    final nativeIntents = intentSurface
        ? _ownerIntentIndex.update((widget.hostKey,_chatSessionId), events, snapshot)
        : const <MuseOwnerIntent>[];
    final workActivity = intentSurface ? _controlTasks.values.where((task) =>
        task.chatSessionId == _chatSessionId && (!task.isNativeWorkflow || _latestWorkflowIds.contains(task.taskId))).toList(growable: false) : const <MuseTask>[];
    final intentPill = MuseNativeActivityPill(
      intents: nativeIntents,
      tasks: workActivity,
      workflowCoverage: intentSurface ? _workflowCoverage : null,
      current: connection != null && current(connection) && chatState?.controlReady == true &&
          chatState?.connection == DshConnectionState.connected,
      onWork: (id) => openMuseWork(ref,id),
      onNativeTask: (task) => unawaited(_showNativeWorkflowTask(task)),
    );
    final nativeActivity = chatState != null
        ? museReplyActivity(chatState,
            stopped: _stoppedActivity == (_chatSessionId, chatState.runningTurn?.startSeq),
            connected: connection != null && current(connection) && error == null)
        : (_legacyAwaitingGeneration != null && connection != null && current(connection) &&
            identical(_legacyAwaitingGeneration, connection.client.mux.generation) && error == null
            ? MuseReplyActivity.typing : MuseReplyActivity.none);
    final preparing = !_previewMain && connection != null && current(connection) &&
        connection.client.mux.state == DshConnectionState.connected &&
        _preparingGeneration != null && identical(_preparingGeneration, connection.client.mux.generation) &&
        (_preparingSession == null || _preparingSession == _chatSessionId) && error == null;
    final activity = _previewMain || _mainUnavailable ? MuseReplyActivity.none :
        preparing && (nativeActivity == MuseReplyActivity.none || nativeActivity == MuseReplyActivity.typing) &&
          !(chatState?.running ?? false)
          ? MuseReplyActivity.preparing : nativeActivity;
    final liveHint = _previewMain || _mainUnavailable
        ? null
        : museLiveHint(
            chatState,
            compacting: _dshChat && _chatSessionId != null
                ? ref.watch(petCompactingProvider(_chatSessionId!))
                : false,
            activity: activity,
            connected: connection != null && current(connection) && error == null,
            stopped: _stoppedActivity == (_chatSessionId, chatState?.runningTurn?.startSeq),
          );
    // Only the latest actual human bubble/group gets the small receipt line.
    // It is a sibling of text and attachment rows so an attachment-only
    // message has exactly the same treatment. The row's height stays fixed
    // when pending -> accepted -> read (no device-time guessing).
    final latestHuman = chatState == null ? -1 : display.lastIndexWhere((row) => row.$1);
    MuseReadStatus? readStatus;
    if (latestHuman >= 0 && _chatSessionId != null && chatState != null) {
      final latestId = ids[latestHuman];
      for (final prompt in chatState.pending.reversed) {
        if (prompt.sourceKind == 'user' && latestId == 'u:${prompt.requestId}') {
          readStatus = MuseReadReceiptIndex.pendingStatus(prompt);
          break;
        }
      }
      if (readStatus == null) {
        for (final item in chatState.items.reversed) {
          if (item is UserChatItem && item.sourceKind == 'user' &&
              latestId == 'u:${item.messageId ?? item.requestId ?? item.seq}') {
            if (item.messageId != null) {
              _readReceipts.update(
                sessionId: _chatSessionId!,
                events: events,
              );
              readStatus = _readReceipts.statusFor(item);
            } else {
              readStatus = MuseReadStatus.received;
            }
            break;
          }
        }
      }
    }
    final outputs = surfaceReplies(_chatSessionId, _controlTasks.values, chatState?.items ?? const []);
    _refreshNativeDeliveryProjection(chatState, ids, display, events);
    final deliveryGroups = _nativeDeliveryProjection;
    final preparedConnection=ref.watch(activeConnectionProvider).asData?.value;
    final preparedGroups=_preparedGroupsFor(chatState,ids,events,preparedConnection);
    final admissions = _nativeAdmissionProjection;
    final visibleMessageKeys = {
      for (var index = 0; index < display.length; index++)
        if (!receipts.containsKey(index)) (_chatSessionId, chatState == null ? 'local:$index' : ids[index]),
    };
    _messageWidgets.removeWhere((key, _) => !visibleMessageKeys.contains(key));
    Widget message(int index) {
      final (mine, text) = display[index];
      final id = (_chatSessionId, chatState == null ? 'local:$index' : ids[index]);
      if (receipts[index] case final fallback?) {
        return Align(
          key: ValueKey(id),
          alignment: Alignment.centerLeft,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SelectableText(text),
                Tooltip(
                  message: times[index] == null
                      ? l.navChat : museTimeLabel(times[index]!, now: DateTime.now(), full: true),
                  child: TextButton(
                    key: ValueKey('muse-fallback-work-${fallback.taskId}'),
                    onPressed: () => openMuseWork(ref, fallback.workSessionId),
                    child: Text(Localizations.localeOf(context).languageCode == 'zh' ? '查看工作' : 'View work'),
                  ),
                ),
              ],
            ),
          ),
        );
      }
      final reaction = _reactions[id];
      final streaming = streamingRows.contains(index);
      final cached = _messageWidgets[id];
      if (cached != null && cached.streaming == streaming && cached.text == text && cached.mine == mine && cached.reaction == reaction && cached.time == times[index]) {
        return cached.widget;
      }
      final bubble = MuseMessage(
        streaming: streaming,
        key: ValueKey(id),
        text: text,
        mine: mine,
        reaction: reaction,
        time: times[index],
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
      _messageWidgets[id] = (streaming: streaming, text: text, mine: mine, reaction: reaction, time: times[index], widget: bubble);
      return bubble;
    }

    // zy-control: Chat never renders task/receipt cards. Native tasks, real
    // progress and details stay in Work; Chat shows the companion reply,
    // or a plain, explicitly unreviewed native result when no reply arrived.
    final visibleLinks = _control ? const <String>[] : links;
    int? linkPosition(String link) => _control ? null : (positions[link] ?? display.length);
    final running = !_mainUnavailable && (chatState?.running ?? false);
    final syncId = _dshChat ? _chatSessionId : null;
    final syncHost = ref.watch(activeHostProvider);
    final syncPhase = sessionSyncPhase(
      hasSession: syncId != null && chatState != null,
      syncing: chatState?.syncing ?? false,
      resyncing: chatState?.resyncing ?? false,
      streamLost: chatState?.streamLost ?? false,
      loading: chatState?.loading ?? false,
      loadingOlder: chatState?.loadingOlder ?? false,
    );
    // One connection/recovery hint, whichever actually has priority. A bound
    // pointer refresh by itself isn't a reason to hide otherwise-live Chat.
    final mainRecovering = connection != null && (_mainFailed || !_mainKnown || _mainLoading && _mainPointer == null);
    final muxState = connection?.client.mux.state;
    final reconnecting = muxState == DshConnectionState.reconnecting ||
        chatState?.connection == DshConnectionState.reconnecting;
    final connecting = !reconnecting && muxState == DshConnectionState.connecting;
    final linkRecovering = connection != null && (reconnecting || connecting);
    final statusPhase = linkRecovering
        ? SessionSyncPhase.syncing
        : mainRecovering
            ? (_mainFailed ? SessionSyncPhase.interrupted : SessionSyncPhase.syncing)
            : syncPhase;
    final statusHint = SessionSyncHint(
      key: ValueKey(('chat-status', syncHost, syncId, mainRecovering && !linkRecovering)),
      phase: statusPhase,
      recoveringLink: linkRecovering,
      syncLabel: linkRecovering ? (reconnecting ? l.museStatusReconnect : l.chatConnecting)
          : mainRecovering ? l.museStatusMainRecover : l.museStatusSync,
      interruptedLabel: mainRecovering ? l.museStatusMainFailed : l.museStatusSyncInterrupted,
      retryLabel: mainRecovering ? l.museMainRetry : null,
      reason: mainRecovering && _mainFailed ? l.museMainUnavailable : chatState?.syncError,
      onRetry: connection == null ? null :
          mainRecovering && !linkRecovering
              ? (!_mainLoading ? () { if (current(connection)) unawaited(_retryMain(connection)); } : null)
              : syncId != null && !(chatState?.resyncing ?? false)
                  ? () {
                      if (_chatSessionId == syncId && ref.read(activeHostProvider) == syncHost && current(connection)) {
                        unawaited(ref.read(chatProvider(syncId).notifier).resync());
                      }
                    }
                  : linkRecovering ? () { if (current(connection)) connection.client.mux.reconnect(); } : null,
    );
    final nativeSyncError = chatState?.streamLost == true &&
        (chatState?.error == chatState?.syncError || chatState?.error == l.stateChatSyncInterrupted);
    final shownError = error ?? (_restoreMissing ? '原聊天记录已不可用（已保留原记录）；如需继续请点左上角开始新聊天' : null) ??
        (nativeSyncError ? null : chatState?.error);
    ref.listen(homeTabProvider, (_, next) {
      if (next != HomeTab.companion) {
        focus.unfocus();
        _closePlus();
      }
    });
    final overlap = HomeHeader.overlapOf(context);
    final top = MediaQuery.paddingOf(context).top + HomeHeader.of(context);
    final baseTitle = Theme.of(context).textTheme.titleMedium;
    final titleStyle = baseTitle == null ? null : DshThemeStyle.of(context).headerTitleTextStyle(baseTitle);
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
                      ? Center(child: Text('知遥', textAlign: TextAlign.center, style: titleStyle))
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
    MuseTask? liveBrowser;
    // Real, current main Chat only. No browser card is created by model text
    // or a historical receipt, and a new host never displays a cached frame.
    if (_control && !_previewMain && !_mainUnavailable && connection != null &&
        current(connection) && ref.watch(homeTabProvider) == HomeTab.companion) {
      for (final task in _controlTasks.values) {
        final b = task.browser;
        if (task.chatSessionId == _chatSessionId && b != null && (b.active || b.opening)) {
          // New live previews require the actual connected native generation.
          // Old bridges can still open the original verified HTTP entry with
          // a fresh task read; they never display a speculative thumbnail.
          final connected = connection.client.mux.state == DshConnectionState.connected;
          if (connected || (!b.supportsModes && chatState?.connection == DshConnectionState.connected)) {
            liveBrowser = task;
            break;
          }
        }
      }
    }
    final browserTask = liveBrowser;
    final browserAnchor = browserConversationAnchor(ids, display, browserTask?.originChatMessageId);
    Widget? browserPreview;
    final browser = browserTask?.browser;
    if (browserTask != null && browser != null && connection != null) {
      final auto = _browserAutoKey(browserTask,browser);
      final autoSeen = ref.read(_browserAutoKeysProvider);
      if (browser.presentationIntent == 'show' && browser.active &&
          !autoSeen.contains(auto) && !_browserOpening &&
          input.text.isEmpty && _drafts.isEmpty && !focus.hasFocus &&
          browserAnchor != null) {
        WidgetsBinding.instance.addPostFrameCallback((_) async {
          if (!mounted || _browserOpening || autoSeen.contains(auto) ||
              !current(connection) || _chatSessionId != browserTask.chatSessionId ||
              ref.read(homeTabProvider) != HomeTab.companion || input.text.isNotEmpty ||
              _drafts.isNotEmpty || focus.hasFocus || !(ModalRoute.of(context)?.isCurrent ?? true) ||
              (WidgetsBinding.instance.lifecycleState ?? AppLifecycleState.resumed) != AppLifecycleState.resumed) {
            return;
          }
          final latest = _controlTasks['T${browserTask.taskId}'];
          if (latest?.browser?.id != browser.id || latest?.browser?.active != true) return;
          _browserOpening = true;
          try {
            if (!await _reserveAutoBrowser(auto) || !mounted || !context.mounted || !current(connection) ||
                _chatSessionId != browserTask.chatSessionId || focus.hasFocus || input.text.isNotEmpty ||
                !(ModalRoute.of(context)?.isCurrent ?? true)) {
              return;
            }
            await openMuseBrowser(context, ref, latest!);
          } finally {
            _browserOpening = false;
          }
        });
      }
      browserPreview = MuseBrowserInline(
        key: ValueKey(('chat-browser', _chatSessionId, browser.id)),
        connection: connection.client.connection,
        browser: browser,
        current: true,
        onOpen: () {
          if (mounted && current(connection) && _chatSessionId == browserTask.chatSessionId && !_previewMain) {
            focus.unfocus();
            unawaited(_reserveAutoBrowser(auto));
            unawaited(openMuseBrowser(context, ref, browserTask));
          }
        },
      );
    }
    final showPlus = _plus && MediaQuery.viewInsetsOf(context).bottom == 0;
    // Only a live native owner-forget waterfall can surface this card. A
    // technical receipt, quoted message or historical event cannot create it.
    final forgetApproval = chatState?.approvals.where((r) => r.isOwnerMemoryForget &&
        r.sessionId == _chatSessionId && !(chatState.autoAnswered.contains(r.eventId))).firstOrNull;
    final footer = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (!_previewMain && connection != null && current(connection) &&
            connection.client.mux.state == DshConnectionState.connected && forgetApproval != null)
          OwnerMemoryApprovalCard(key: ValueKey((connection, forgetApproval.sessionId, forgetApproval.eventId)),
            request: forgetApproval, onDecision: (request, decision) {
              if (!mounted || !current(connection) || _previewMain || request.sessionId != _chatSessionId) {
                throw const DshProtocolException('owner-memory/stale-or-unavailable');
              }
              return ref.read(chatProvider(request.sessionId).notifier).respond(request, decision);
            }),
        if (_savedDrafts.any(_draftBelongs) || (_sendJournalSession == _chatSessionId && _sendJournalRows.isNotEmpty))
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final d in _savedDrafts)
                  if (_draftBelongs(d))
                    ActionChip(
                      label: Text(d.requestId == null ? '草稿 · ${d.raw.isEmpty ? "附件" : d.raw}' : '待确认 · 重试原消息', maxLines: 1),
                      onPressed: d.requestId != null ? () => _retryIntent(d) : () => setState(() {
                        input.text = [input.text, d.raw].where((v) => v.isNotEmpty).join('\n');
                        _drafts = [..._drafts, ...d.drafts];
                        if (d.feed != null) _feedDraft = d.feed;
                        _savedDrafts.remove(d);
                      }),
                    ),
                if (_sendJournalSession == _chatSessionId)
                  for (final row in _sendJournalRows)
                    if (!_savedDrafts.any((d) => d.requestId == row.id))
                      ActionChip(
                        label: const Text('上次发送待确认 · 重试原消息'),
                        onPressed: () => _retryColdIntent(row),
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
        if (connection != null && !mainRecovering && (_mainPointer?.status != MuseMainChatStatus.bound && _mainPointer != null || _previewMain))
          _mainChatBanner(connection),
        if (shownError != null) Text(shownError, style: TextStyle(color: colors.error)),
        Wrap(
          alignment: WrapAlignment.center,
          children: [
            if (!_control && _mainPointer == null)
              TextButton.icon(
                key: const ValueKey('muse-session'),
                onPressed: busy ? null : chooseSession,
                icon: const Icon(AppIcons.files),
                label: Text(l.museSession),
              ),
            // zy-control 聊天页不再展示「任务进度」入口（主人反馈移除）；
            // 旧的非控制聊天保留原有进度按钮。
            if (!_control && _mainPointer == null)
              TextButton.icon(
                key: const ValueKey('muse-progress'),
                onPressed: busy || !ready ? null : () => send(query: true),
                icon: const Icon(AppIcons.todo),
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
                    sessionReady: ready && !_mainUnavailable,
                    // The retry/status overlay explains recovery exactly
                    // once; the original sessionReady lock is unchanged.
                    notReadyHint: connection == null ? l.museOffline :
                        mainRecovering || linkRecovering ? '' :
                        _previewMain ? l.museMainPreviewReadOnly :
                        _mainPointer != null && _mainPointer!.status != MuseMainChatStatus.bound
                            ? l.museMainChoose : null,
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
                    runningHint: _control && running ? '正在处理 · 新消息会独立排队，长按发送可补充本轮' : null,
                    onSendOptions: _control && running ? _chooseSupplement : null,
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
                    chatState?.loading == true && display.isEmpty && visibleLinks.isEmpty && browserPreview == null
                        ? const Center(child: CircularProgressIndicator())
                        : display.isEmpty && visibleLinks.isEmpty && activity == MuseReplyActivity.none && browserPreview == null
                        ? _control
                              ? const SizedBox.shrink()
                              : Center(
                                  child: Padding(
                                    padding: const EdgeInsets.all(32),
                                    child: Text(l.museHint, textAlign: TextAlign.center),
                                  ),
                                )
                        : ListView(
                            controller: _scroll,
                            reverse: true,
                            padding: EdgeInsets.fromLTRB(12, top + 12, 12, bottom + 12),
                            children: [
                              MuseReplyOutlet(activity: liveHint == null ? activity : MuseReplyActivity.none),
                              if (browserPreview != null && browserAnchor == null) browserPreview,
                              for (var i = display.length; i >= 0; i--) ...[
                                if (browserPreview != null && browserAnchor == i - 1) browserPreview,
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
                                if (i - 1 == latestHuman && readStatus != null)
                                  MuseReadReceiptLabel(
                                    key: const ValueKey('muse-latest-read-status'),
                                    status: readStatus,
                                    reserveSpace: true,
                                  ),
                                if (media[i - 1] case final tray?)
                                  Align(alignment: Alignment.centerRight, child: times[i - 1] == null
                                    ? tray : Tooltip(message: museTimeLabel(times[i - 1]!, now: DateTime.now(), full: true), child: tray)),
                                if (i > 0 && (!media.containsKey(i - 1) || display[i - 1].$2.isNotEmpty))
                                  message(i - 1),
                                if (i > 0 && i <= ids.length)
                                  if (outputs[ids[i - 1]] case final task?)
                                    for (final proof in task.surfaces)
                                      SurfaceLink(task: task, proof: proof, hostKey: widget.hostKey),
                                if (i > 0 && admissions.containsKey(i-1))
                                  Padding(
                                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                                    child: Align(alignment: Alignment.centerLeft,
                                      child: Text(admissions[i-1]!.toSet().join('\n'),
                                        style: Theme.of(context).textTheme.bodyMedium)),
                                  ),
                                if (i > 0 && i <= ids.length)
                                  for (final delivery in deliveryGroups[ids[i-1]] ?? const <MuseDeliveryGroup>[])
                                    ArtifactCard(key: ValueKey((widget.hostKey,delivery.session,delivery.task,delivery.group.endSeq)),
                                      sessionId: delivery.session, group: delivery.group, scoped: true),
                                if (i > 0 && i <= ids.length)
                                  for (final prepared in preparedGroups[ids[i-1]] ?? const <MuseTask>[])
                                    MusePreparedCard(key:ValueKey((widget.hostKey,prepared.taskId,prepared.preparation!.identity)),
                                      task:prepared),
                                if (i > 0 && timeGroups.contains(i - 1) && times[i - 1] != null)
                                  MuseTimeDivider(key: ValueKey(('muse-time', chatState == null ? i : ids[i - 1])), time: times[i - 1]!),
                              ],
                            ],
                          ),

                    Positioned(
                      top: 0,
                      left: 0,
                      right: 0,
                      child: ConversationEdgeGlass(top: true, height: top + ConversationEdgeGlass.topFade),
                    ),
                    if (!showPlus)
                      Positioned(
                        bottom: 0,
                        left: 0,
                        right: 0,
                        child: ConversationEdgeGlass(
                          top: false,
                          height: bottom + ConversationEdgeGlass.bottomFade,
                          protectText: !_control || shownError != null,
                        ),
                      ),
                    // Scaffold supplies the measured footer in its body
                    // padding when extendBody is on. Place the hint above it
                    // in the existing bottom glass; it never changes history,
                    // footer, keyboard or scroll geometry.
                    Positioned(
                      left: 12,
                      right: 12,
                      top: top + 8,
                      bottom: bottom + 12,
                      child: ValueListenableBuilder<bool>(
                        valueListenable: _awayFromBottom,
                        builder: (context, away, _) => Padding(
                          // Reserve space for the arrow only when it is
                          // actually visible. At the end, both hints can
                          // share one row even on a narrow phone.
                          padding: EdgeInsets.symmetric(horizontal: away && display.isNotEmpty ? 44 : 0),
                          child: LayoutBuilder(
                            builder: (context, limits) {
                              final scale = MediaQuery.textScalerOf(context).scale(12) / 12;
                              final chinese = Localizations.localeOf(context).languageCode == 'zh';
                              final hasConnectionHint = statusPhase != SessionSyncPhase.none;
                              // On a very short viewport (keyboard open)
                              // allow two rows only if the measured space
                              // fits; otherwise give the actionable native
                              // sync/retry status priority until it ends.
                              final together = limits.maxWidth >= (chinese ? 240 : 320) * scale ||
                                  limits.maxHeight >= 86 * scale;
                              final showLive = liveHint != null && !mainRecovering && !linkRecovering &&
                                  (!hasConnectionHint || together);
                              final showNativeIntent = intentPill.hasActivity && !mainRecovering &&
                                  !linkRecovering && (!hasConnectionHint || together) &&
                                  (!showLive || together);
                              return Align(
                                alignment: Alignment.bottomCenter,
                                child: ClipRect(
                                  child: PetAvoid(
                                    active: hasConnectionHint || showLive || showNativeIntent,
                                    child: Wrap(
                                      key: const ValueKey('muse-composer-status'),
                                      alignment: WrapAlignment.center,
                                      crossAxisAlignment: WrapCrossAlignment.center,
                                      spacing: 6,
                                      runSpacing: 4,
                                      children: [
                                        if (hasConnectionHint) statusHint,
                                        if (showLive) MuseLiveHintPill(hint: liveHint),
                                        if (showNativeIntent) intentPill,
                                      ],
                                    ),
                                  ),
                                ),
                              );
                            },
                          ),
                        ),
                      ),
                    ),
                    Positioned(
                      right: AppSpace.floatInset, bottom: bottom + ConversationBottomButton.gap,
                      child: ValueListenableBuilder<bool>(
                        valueListenable: _awayFromBottom,
                        builder: (context, away, _) => IgnorePointer(
                          ignoring: !away || display.isEmpty,
                          child: AnimatedOpacity(
                            duration: const Duration(milliseconds: 160), opacity: away && display.isNotEmpty ? 1 : 0,
                            child: Tooltip(
                              message: l.museJumpBottom,
                              child: ConversationBottomButton(
                                key: const ValueKey('muse-scroll-bottom'),
                                onTap: () {
                                  if (!_scroll.hasClients) return;
                                  HapticFeedback.selectionClick();
                                  unawaited(returnToLatest(context, _scroll.position, reversed: true));
                                },
                              ),
                            ),
                          ),
                        ),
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

/// This read-only picker pages the actual Host directory as requested by the
/// owner. Selecting any row is still a history preview, never a binding.
class _MainChatCandidatesSheet extends StatefulWidget {
  const _MainChatCandidatesSheet({
    required this.pointer,
    required this.api,
    required this.localMigrationId,
    required this.isCurrent,
  });

  final MuseMainChat pointer;
  final MuseMainChatApi api;
  final String? localMigrationId;
  final bool Function() isCurrent;

  @override
  State<_MainChatCandidatesSheet> createState() => _MainChatCandidatesSheetState();
}

class _MainChatCandidatesSheetState extends State<_MainChatCandidatesSheet> {
  late final _items = [...widget.pointer.candidates];
  late String? _cursor = widget.pointer.nextCursor;
  bool _loading = false;
  bool _failed = false;

  Future<void> _more() async {
    final cursor = _cursor;
    if (_loading || cursor == null || !widget.isCurrent()) return;
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final page = await widget.api.readPage(widget.pointer, cursor);
      if (!mounted) return;
      if (!widget.isCurrent()) throw const MuseMainChatConflict();
      setState(() {
        final ids = _items.map((item) => item.sessionId).toSet();
        _items.addAll(page.candidates.where((item) => ids.add(item.sessionId)));
        _cursor = page.nextCursor;
      });
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.70),
        child: ListView.builder(
          key: const ValueKey('muse-main-candidate-list'),
          shrinkWrap: true,
          itemCount: _items.length + (_cursor == null ? 0 : 1),
          itemBuilder: (ctx, index) {
            if (index < _items.length) {
              final item = _items[index];
              return ListTile(
                title: Text(item.title ?? l.museMainHistory),
                subtitle: Text([
                  if (item.sessionId == widget.localMigrationId) l.museMainPreviousDevice,
                  if (item.updatedAt != null) item.updatedAt!,
                ].join(' · ')),
                onTap: () {
                  if (widget.isCurrent()) Navigator.pop(ctx, item.sessionId);
                },
              );
            }
            return ListTile(
              title: _failed ? Text(l.zyLoadMoreFailed) : null,
              trailing: _loading
                  ? const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2))
                  : TextButton(
                      key: const ValueKey('muse-main-candidate-more'),
                      onPressed: widget.isCurrent() ? _more : null,
                      child: Text(_failed ? l.commonRetry : l.zyLoadMore),
                    ),
            );
          },
        ),
      ),
    );
  }
}
