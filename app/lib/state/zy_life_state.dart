// App-side state for the host's zy-life/1 autonomous-growth service.
//
// Every page reads real host data through [ZyLifeApi]; the provider errors
// keep "no host" / "host lacks zy-life/1" / "request failed" distinct so the
// pages show honest service states instead of fake content.

import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../zy_life/zy_life_api.dart';
import 'connection_state.dart';
import 'hosts_state.dart';

import 'package:shared_preferences/shared_preferences.dart';

final zyLifeApiProvider = Provider<ZyLifeApi>((ref) {
  // A host rename/path/status update can republish HostConnection with the
  // same authenticated client. Do not restart catalog + every visited page
  // for these cosmetic changes. A real Host switch or ready mux generation
  // still retires the identity so all data and write intentions are fresh.
  ref.watch(activeHostProvider);
  final client = ref.watch(activeConnectionProvider.select((connection) => connection.asData?.value?.client));
  if (client != null) {
    final generation = client.mux.generation;
    final sub = client.mux.generations.listen((next) {
      if (ref.mounted && !identical(next, generation)) ref.invalidateSelf();
    });
    ref.onDispose(() => unawaited(sub.cancel()));
  }
  return ZyLifeApi(client);
});

/// Probes `GET /dsh-go/v1/zy/catalog` once per host connection.
final zyLifeCatalogProvider = FutureProvider<ZyLifeCatalog>((ref) async {
  final api = ref.watch(zyLifeApiProvider);
  return api.catalog();
}, retry: (_, _) => null);

final zyFeedInstructionProvider = FutureProvider<ZyFeedInstruction>((ref) async {
  final api = ref.watch(zyLifeApiProvider);
  await ref.watch(zyLifeCatalogProvider.future);
  if (!ref.mounted || !identical(api, ref.read(zyLifeApiProvider))) {
    throw const ZyLifeException('zy/recovery', '连接已切换，请刷新');
  }
  return api.readFeedInstruction();
}, retry: (_, _) => null);

class ZyLifeListState<T> {
  const ZyLifeListState({
    required this.items,
    this.nextCursor,
    this.loadingMore = false,
    this.loadMoreError,
    this.loadedHost,
  });

  final List<T> items;
  final String? nextCursor;
  final bool loadingMore;
  final Object? loadMoreError;

  /// Null is used by pre-existing synthetic/offline DTO fixtures. All genuine
  /// provider reads stamp the owner. Never present another host's retained
  /// AsyncValue while a switched host is loading.
  final HostRef? loadedHost;
  bool isForHost(HostRef host) => loadedHost == null || loadedHost == host;

  bool get hasMore => nextCursor != null;

  ZyLifeListState<T> copyWith({
    List<T>? items,
    String? nextCursor,
    bool? loadingMore,
    Object? loadMoreError,
    bool clearLoadMoreError = false,
  }) => ZyLifeListState<T>(
    items: items ?? this.items,
    nextCursor: nextCursor ?? this.nextCursor,
    loadingMore: loadingMore ?? this.loadingMore,
    loadMoreError: clearLoadMoreError ? null : (loadMoreError ?? this.loadMoreError),
    loadedHost: loadedHost,
  );
}

/// Riverpod retains previous async data during refresh. Keep it for the same
/// host (stable list geometry), but never render another host's retained rows.
AsyncValue<ZyLifeListState<T>> zyLifeVisibleList<T>(
  AsyncValue<ZyLifeListState<T>> value,
  HostRef currentHost,
) {
  if (value.value?.isForHost(currentHost) != false) return value;
  if (value.hasError) return AsyncError(value.error!, value.stackTrace ?? StackTrace.empty);
  return const AsyncLoading();
}

abstract class ZyLifeListController<T> extends AsyncNotifier<ZyLifeListState<T>> {
  Future<ZyPage<T>> fetchPage(ZyLifeApi api, {String? cursor});
  String keyOf(T item);

  int _generation = 0;
  ZyLifeApi? _loadedApi;
  HostRef? _loadedHost;

  /// Writes/pagination may use a retained list only after the current
  /// authenticated source has actually supplied it. No old cursor or rows
  /// from another host may be sent to or merged into a new host.
  bool get loadedApiIsCurrent =>
      ref.mounted &&
      identical(_loadedApi, ref.read(zyLifeApiProvider)) &&
      _loadedHost == ref.read(activeHostProvider) &&
      !state.isLoading;

  @override
  Future<ZyLifeListState<T>> build() async {
    final generation = ++_generation;
    final owner = ref;
    // Capture both dependencies before the first await. Invalidation during
    // a pending catalog must not start a page read on a different host.
    final api = owner.watch(zyLifeApiProvider);
    final host = owner.watch(activeHostProvider);
    await owner.watch(zyLifeCatalogProvider.future);
    bool current() =>
        owner.mounted &&
        generation == _generation &&
        identical(owner.read(zyLifeApiProvider), api) &&
        owner.read(activeHostProvider) == host;
    if (!current()) throw const ZyLifeException('zy/recovery', '连接已切换，请刷新');
    final page = await fetchPage(api);
    if (!current()) throw const ZyLifeException('zy/recovery', '连接已切换，请刷新');
    _loadedApi = api;
    _loadedHost = host;
    return ZyLifeListState<T>(items: page.items, nextCursor: page.nextCursor, loadedHost: host);
  }

  Future<void> refresh() async {
    _generation += 1;
    ref.invalidateSelf();
    try {
      await future;
    } catch (_) {
      // The error is in the state; callers just await the attempt.
    }
  }

  Future<void> loadMore() async {
    final current = state.value;
    if (!loadedApiIsCurrent || current == null || current.loadingMore || current.nextCursor == null) return;
    final generation = _generation;
    final api = ref.read(zyLifeApiProvider);
    final cursor = current.nextCursor;
    state = AsyncData(current.copyWith(loadingMore: true, clearLoadMoreError: true));
    try {
      final page = await fetchPage(api, cursor: cursor);
      if (!ref.mounted ||
          generation != _generation ||
          !identical(ref.read(zyLifeApiProvider), api) ||
          !current.isForHost(ref.read(activeHostProvider))) {
        return;
      }
      final latest = state.value;
      if (latest == null || latest.nextCursor != cursor) return;
      final seen = <String>{};
      final merged = <T>[];
      for (final item in [...latest.items, ...page.items]) {
        if (seen.add(keyOf(item))) merged.add(item);
      }
      state = AsyncData(ZyLifeListState<T>(items: merged, nextCursor: page.nextCursor, loadedHost: current.loadedHost));
    } catch (error) {
      if (!ref.mounted ||
          generation != _generation ||
          !identical(ref.read(zyLifeApiProvider), api) ||
          !current.isForHost(ref.read(activeHostProvider))) {
        return;
      }
      final latest = state.value;
      if (latest == null || latest.nextCursor != cursor) return;
      state = AsyncData(latest.copyWith(loadingMore: false, loadMoreError: error));
    }
  }
}

class ZyFeedController extends ZyLifeListController<ZyFeedItem> {
  @override
  Future<ZyPage<ZyFeedItem>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listFeed(cursor: cursor);
  @override
  String keyOf(ZyFeedItem item) => item.id;

  void replaceItem(ZyFeedItem item) {
    final current = state.value;
    if (!loadedApiIsCurrent || current == null) return;
    final index = current.items.indexWhere((existing) => existing.id == item.id);
    if (index < 0) return;
    final next = [...current.items];
    next[index] = item;
    state = AsyncData(current.copyWith(items: next));
  }
}

class ZyIdeasController extends ZyLifeListController<ZyIdea> {
  @override
  Future<ZyPage<ZyIdea>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listIdeas(cursor: cursor);
  @override
  String keyOf(ZyIdea item) => item.id;
}

class ZyGoalsController extends ZyLifeListController<ZyGoal> {
  @override
  Future<ZyPage<ZyGoal>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listGoals(cursor: cursor);
  @override
  String keyOf(ZyGoal item) => item.id;

  /// The item has been re-read from the Host by its ID. Avoid a cold
  /// invalidation of the visible list (and loss of already loaded pages).
  void insertVerifiedGoal(ZyGoal goal) {
    final current = state.value;
    if (!loadedApiIsCurrent || current == null || state.isLoading || state.hasError) {
      ref.invalidateSelf();
      return;
    }
    state = AsyncData(current.copyWith(items: [goal, ...current.items.where((item) => item.id != goal.id)]));
  }

  void replaceItem(ZyGoal goal) {
    final current = state.value;
    if (!loadedApiIsCurrent || current == null) return;
    final index = current.items.indexWhere((existing) => existing.id == goal.id);
    if (index < 0) return;
    final next = [...current.items];
    next[index] = goal;
    state = AsyncData(current.copyWith(items: next));
  }
}

final zyFeedProvider = AsyncNotifierProvider<ZyFeedController, ZyLifeListState<ZyFeedItem>>(
  ZyFeedController.new,
  retry: (_, _) => null,
);
final zyIdeasProvider = AsyncNotifierProvider<ZyIdeasController, ZyLifeListState<ZyIdea>>(
  ZyIdeasController.new,
  retry: (_, _) => null,
);
final zyGoalsProvider = AsyncNotifierProvider<ZyGoalsController, ZyLifeListState<ZyGoal>>(
  ZyGoalsController.new,
  retry: (_, _) => null,
);

/// Mutations: talk to the host once, then refresh the affected lists.
class ZyLifeActions {
  ZyLifeActions(this._ref);

  final Ref _ref;

  ZyLifeApi get _api => _ref.read(zyLifeApiProvider);

  bool _pending = false;
  Future<ZyExploreResult> exploreFeed({Future<bool> Function(Map<String, Object?> scope)? confirm}) async {
    if (_pending) throw const ZyLifeException('zy/running', '探索请求正在处理');
    final api = _api;
    final key = 'zy.feed.intent.v1.${_ref.read(activeHostProvider).id}';
    _pending = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(key);
      final id = saved ?? newZyRequestId();
      void checkHost() {
        if (!identical(api, _api)) throw const ZyLifeException('zy/recovery', '连接已切换，请回到原宿主查看');
      }

      try {
        checkHost();
        ZyExploreResult? result;
        if (saved != null) {
          result = await api.lookupExplore(id);
          if (result == null && prefs.getString('$key.retry') != id) {
            throw const ZyLifeException('zy/not-received', '宿主未收到上次探索，请再次点击探索');
          }
        }
        if (result == null) {
          await prefs.remove('$key.retry');
          if (!await prefs.setString(key, id)) throw const ZyLifeException('zy/storage', '无法保存请求编号');
          checkHost();
          try {
            result = await api.exploreFeed(requestId: id);
          } on ZyLifeException catch (e) {
            if (confirm == null || !['zy/model-authorization-required', 'zy/model-cost-unknown'].contains(e.code)) {
              rethrow;
            }
            final selection = e.details?['selection'];
            final cost = e.details?['costClass'];
            if (selection is! Map ||
                selection['provider'] is! String ||
                selection['model'] is! String ||
                !['paid', 'unknown'].contains(cost)) {
              rethrow;
            }
            final scope = {
              'provider': selection['provider'],
              'model': selection['model'],
              if (selection['reasoningEffort'] is String) 'reasoningEffort': selection['reasoningEffort'],
              'costClass': cost,
              'budgetUnits': 3,
            };
            checkHost();
            if (!await confirm(scope)) throw const ZyLifeException('zy/declined', '已取消探索');
            checkHost();
            result = await api.exploreFeed(requestId: id, approval: scope);
          }
        }
        await prefs.remove(key);
        _ref.invalidate(zyFeedProvider);
        return result;
      } on ZyLifeException catch (e) {
        if (e.code == 'zy/not-received') {
          // Keep the request ID for the next explicit tap.
          await prefs.setString('$key.retry', id);
        } else if (e.status == 409 ||
            e.details?['runId'] != null ||
            ['zy/declined', 'zy/run-expired'].contains(e.code)) {
          await prefs.remove(key);
        }
        rethrow;
      }
    } finally {
      _pending = false;
    }
  }

  Future<ZyFeedInstruction> saveFeedInstruction(String text, {int? expectedVersion}) async {
    final saved = await _api.saveFeedInstruction(text, expectedVersion: expectedVersion);
    _ref.invalidate(zyFeedInstructionProvider);
    return saved;
  }

  Future<ZyFeedItem> setFeedFeedback(String itemId, String action, {int? eventVersion}) async {
    final item = await _api.feedFeedback(itemId, action, eventVersion: eventVersion);
    _ref.read(zyFeedProvider.notifier).replaceItem(item);
    return item;
  }

  Future<ZyIdea> feedToIdea(String itemId) async {
    final idea = await _api.feedToIdea(itemId, requestId: newZyRequestId());
    _ref.invalidate(zyFeedProvider);
    _ref.invalidate(zyIdeasProvider);
    return idea;
  }

  Future<ZyIdea> createIdea(String title) async {
    final idea = await _api.createIdea(title: title, requestId: newZyRequestId());
    _ref.invalidate(zyIdeasProvider);
    return idea;
  }

  String get _hostId => _ref.read(activeHostProvider).id;

  String _ideaIntentKey(String intent) {
    // Stable, bounded key per host+intent (so the same intent resumes the same request id).
    final normalized = intent.trim().replaceAll(RegExp(r'\s+'), ' ');
    var hash = 2166136261;
    for (final unit in normalized.codeUnits) {
      hash ^= unit;
      hash = (hash * 16777619) & 0x7fffffff;
    }
    return 'intent-$hash';
  }

  /// Persistent, idempotent Ideas discovery. Reuses the Feed pattern: the same requestId is
  /// stored per host+intent (or seed idea), looked up before any new paid call, and retained
  /// across lost responses/cold restarts; explicit confirmation is required for paid/unknown
  /// background models and the same requestId is resent with approval scope (no extra quota).
  Future<ZyIdeaGenerateResult> generateIdeas({
    String? intent,
    String? seedIdeaId,
    Future<bool> Function(Map<String, Object?> scope)? confirm,
  }) async {
    if (_pending) throw const ZyLifeException('zy/running', '点子请求正在处理');
    final api = _api;
    final hostId = _hostId;
    final scopeKey = (seedIdeaId != null && seedIdeaId.isNotEmpty)
        ? 'seed-$seedIdeaId'
        : _ideaIntentKey(intent ?? '');
    final key = 'zy.ideas.intent.v1.$hostId.$scopeKey';
    _pending = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(key);
      final id = saved ?? newZyRequestId();
      void checkHost() {
        if (!identical(api, _api)) throw const ZyLifeException('zy/recovery', '连接已切换，请回到原宿主查看');
      }

      try {
        checkHost();
        ZyIdeaGenerateResult? result;
        if (saved != null) {
          try {
            result = await api.lookupIdeaGenerate(id);
          } on ZyLifeException catch (e) {
            // "running"/"run-expired"/... surface to the outer handler; absent maps to null.
            if (e.status == 404) {
              result = null;
            } else {
              rethrow;
            }
          }
          if (result == null && prefs.getString('$key.retry') != id) {
            throw const ZyLifeException('zy/not-received', '宿主未收到上次点子发现，请再次点击发现');
          }
        }
        if (result == null) {
          await prefs.remove('$key.retry');
          if (!await prefs.setString(key, id)) throw const ZyLifeException('zy/storage', '无法保存请求编号');
          checkHost();
          try {
            result = await api.generateIdeas(requestId: id, intent: intent, seedIdeaId: seedIdeaId);
          } on ZyLifeException catch (e) {
            if (confirm == null || !['zy/model-authorization-required', 'zy/model-cost-unknown'].contains(e.code)) rethrow;
            final selection = e.details?['selection'];
            final cost = e.details?['costClass'];
            if (selection is! Map ||
                selection['provider'] is! String ||
                selection['model'] is! String ||
                !['paid', 'unknown'].contains(cost)) {
              rethrow;
            }
            final scope = <String, Object?>{
              'provider': selection['provider'],
              'model': selection['model'],
              if (selection['reasoningEffort'] is String) 'reasoningEffort': selection['reasoningEffort'],
              'costClass': cost,
              'budgetUnits': 1,
            };
            checkHost();
            if (!await confirm(scope)) throw const ZyLifeException('zy/declined', '已取消点子发现');
            checkHost();
            // Same requestId + explicit one-time approval scope; never auto-adds quota.
            result = await api.generateIdeas(requestId: id, intent: intent, seedIdeaId: seedIdeaId, approval: scope);
          }
        }
        await prefs.remove(key);
        await prefs.remove('$key.retry');
        _ref.invalidate(zyIdeasProvider);
        return result;
      } on ZyLifeException catch (e) {
        if (e.code == 'zy/not-received') {
          await prefs.setString('$key.retry', id);
        } else if (e.status == 409 ||
            e.details?['runId'] != null ||
            ['zy/declined', 'zy/run-expired'].contains(e.code)) {
          await prefs.remove(key);
          await prefs.remove('$key.retry');
        }
        rethrow;
      }
    } finally {
      _pending = false;
    }
  }

  /// "More like this": persist the preference first (idempotent requestId), then generate with
  /// the same seed intent key so a lost response / repeated tap never starts a second paid run.
  Future<ZyIdeaGenerateResult> moreLikeIdea(
    String ideaId, {
    int? expectedVersion,
    Future<bool> Function(Map<String, Object?> scope)? confirm,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    final fbKey = 'zy.idea.more.v1.$_hostId.$ideaId';
    final genKey = 'zy.ideas.intent.v1.$_hostId.seed-$ideaId';
    var fbDone = prefs.getBool('$genKey.feedback');
    if (fbDone != true) {
      final fbId = prefs.getString(fbKey) ?? newZyRequestId();
      if (!await prefs.setString(fbKey, fbId)) throw const ZyLifeException('zy/storage', '无法保存请求编号');
      try {
        await _api.ideaFeedback(ideaId, 'more', expectedVersion: expectedVersion, requestId: fbId);
        await prefs.setBool('$genKey.feedback', true);
        await prefs.remove(fbKey);
      } on ZyLifeException catch (e) {
        if (e.status == 409 || e.code == 'zy/idea-stale' || e.code == 'zy/idea-converting') {
          await prefs.remove(fbKey);
        }
        rethrow;
      }
      fbDone = true;
    }
    try {
      final result = await generateIdeas(
        seedIdeaId: ideaId,
        intent: '基于这条建议推荐方向相近但具体交付不同的机会；已有相似或正在做的不要重复。',
        confirm: confirm,
      );
      await prefs.remove('$genKey.feedback');
      return result;
    } catch (_) {
      rethrow;
    }
  }

  Future<ZyIdea> ideaFeedback(String ideaId, String action, {String? scope, String? reason, int? expectedVersion}) async {
    final prefs = await SharedPreferences.getInstance();
    final key = 'zy.idea.fb.v1.$_hostId.$ideaId.$action';
    final saved = prefs.getString(key);
    final id = saved ?? newZyRequestId();
    if (!await prefs.setString(key, id)) throw const ZyLifeException('zy/storage', '无法保存请求编号');
    try {
      final idea = await _api.ideaFeedback(ideaId, action, scope: scope, reason: reason, expectedVersion: expectedVersion, requestId: id);
      await prefs.remove(key);
      _ref.invalidate(zyIdeasProvider);
      return idea;
    } on ZyLifeException catch (e) {
      if (e.status == 409 || ['zy/idea-stale', 'zy/idea-converting', 'zy/idea-archived', 'zy/idea-expired'].contains(e.code)) {
        await prefs.remove(key);
      }
      rethrow;
    }
  }

  Future<String> discussIdea(String ideaId, String chatId) async {
    final prefs = await SharedPreferences.getInstance();
    final key = 'zy.idea.discuss.v1.$_hostId.$ideaId';
    final id = prefs.getString(key) ?? newZyRequestId();
    if (!await prefs.setString(key, id)) throw const ZyLifeException('zy/storage', '无法保存请求编号');
    try {
      final out = await _api.discussIdea(ideaId, chatId, requestId: id);
      await prefs.remove(key);
      _ref.invalidate(zyIdeasProvider);
      return out.key;
    } on ZyLifeException catch (e) {
      if (e.status == 409 || e.code == 'zy/chat-ref-rejected' || e.code == 'zy/idea-converting') {
        await prefs.remove(key);
      }
      rethrow;
    }
  }

  /// Persistent conversion request: the same requestId/expectedVersion is reused on retry so a
  /// lost response or repeated tap cannot create a second Work/Goal or a second paid task.
  Future<T> _persistentConversion<T>({
    required String ideaId,
    required String kind,
    required int? expectedVersion,
    required Future<T> Function(String requestId, int? frozenVersion) call,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    final key = 'zy.idea.conv.v1.$_hostId.$ideaId.$kind';
    final raw = prefs.getString(key);
    String id;
    int? version = expectedVersion;
    if (raw != null) {
      try {
        final decoded = jsonDecode(raw);
        if (decoded is Map && decoded['requestId'] is String) {
          id = decoded['requestId'] as String;
          version = decoded['expectedVersion'] is int ? decoded['expectedVersion'] as int : expectedVersion;
        } else {
          id = newZyRequestId();
        }
      } catch (_) {
        id = newZyRequestId();
      }
    } else {
      id = newZyRequestId();
    }
    if (raw == null) {
      if (!await prefs.setString(key, jsonEncode({'requestId': id, 'expectedVersion': version}))) {
        throw const ZyLifeException('zy/storage', '无法保存请求编号');
      }
    }
    try {
      final out = await call(id, version);
      await prefs.remove(key);
      _ref.invalidate(zyIdeasProvider);
      if (kind == 'goal') _ref.invalidate(zyGoalsProvider);
      return out;
    } on ZyLifeException catch (e) {
      // Keep the same requestId for pending/unconfirmed/failed-retriable (replay/probe/retry).
      // Drop it for terminal refusals (stale/archived/expired/rejected) or lost races.
      if (e.status == 409 && !['zy/work-unconfirmed', 'zy/work-unavailable'].contains(e.code) && e.code != 'zy/idea-converting') {
        await prefs.remove(key);
      } else if (['zy/idea-stale', 'zy/idea-archived', 'zy/idea-expired', 'zy/idea-rejected'].contains(e.code)) {
        await prefs.remove(key);
      }
      rethrow;
    }
  }

  Future<ZyGoal> ideaToGoal(String ideaId, {String? chatId, int? expectedVersion}) async {
    return _persistentConversion<ZyGoal>(
      ideaId: ideaId,
      kind: 'goal',
      expectedVersion: expectedVersion,
      call: (requestId, version) => _api.ideaToGoal(ideaId, requestId: requestId, expectedVersion: version, chatSessionId: chatId),
    );
  }

  Future<String> ideaToWork(String ideaId, {List<String> confirmedTargets = const [], String? chatId, int? expectedVersion, bool retry = false}) async {
    return _persistentConversion<String>(
      ideaId: ideaId,
      kind: 'work',
      expectedVersion: expectedVersion,
      call: (requestId, version) => _api.ideaToWork(
        ideaId,
        confirmedTargets: confirmedTargets,
        requestId: requestId,
        chatSessionId: chatId,
        expectedVersion: version,
        retry: retry,
      ),
    );
  }

  Future<Map<String, Object?>> setIdeasEnabled(bool enabled, {int? refreshMinutes}) async {
    final schedule = await _api.schedule(patch: {
      'ideas': {
        'enabled': enabled,
        'refreshMinutes': ?refreshMinutes,
      },
    });
    _ref.invalidate(zyLifeCatalogProvider);
    return schedule;
  }

  final _goalCreates = <String>{};
  String _goalIntentKey(HostRef host, String title, String category) {
    final digest = sha256.convert(utf8.encode(jsonEncode([host.kind.name, host.id, title, category])));
    return 'zy.goal.create.v1.$digest';
  }

  /// Create does not use a growth model or a background budget. A tapped
  /// intent owns a stable request ID until the original Host confirms the
  /// actual goal by ID. A lost POST/GET response, a restarted app, or a
  /// repeated tap must not create another goal. Do not persist title text.
  Future<ZyGoal> createGoal(String title, {String? category}) async {
    final clean = title.trim();
    if (clean.isEmpty || clean.length > 140) {
      throw const ZyLifeException('zy/invalid-goal-title', '目标标题须为 1–140 个字符');
    }
    final cat = category == null || category.trim().isEmpty ? 'other' : category.trim();
    final host = _ref.read(activeHostProvider);
    final api = _api;
    final key = _goalIntentKey(host, clean, cat);
    if (!_goalCreates.add(key)) {
      throw const ZyLifeException('zy/goal-create-running', '目标创建正在确认，请稍候');
    }
    void checkHost() {
      if (!_ref.mounted || host != _ref.read(activeHostProvider) || !identical(api, _api)) {
        throw const ZyLifeException('zy/goal-create-recovery', '连接已切换，请回到原宿主核对上次创建');
      }
    }
    try {
      final prefs = await SharedPreferences.getInstance();
      checkHost();
      final saved = prefs.getString(key);
      Map<String, Object?> record;
      if (saved == null) {
        record = {'requestId': newZyRequestId()};
        if (!await prefs.setString(key, jsonEncode(record))) {
          throw const ZyLifeException('zy/storage', '无法保存请求编号，尚未创建目标');
        }
      } else {
        // A corrupt unsettled intent is not evidence nothing was submitted.
        // In particular, never replace it with a new ID automatically.
        try {
          final decoded = jsonDecode(saved);
          if (decoded is! Map<String, dynamic> || decoded['requestId'] is! String ||
              (decoded['requestId'] as String).isEmpty ||
              (decoded.containsKey('goalId') && (decoded['goalId'] is! String || (decoded['goalId'] as String).isEmpty))) {
            throw const FormatException('bad goal intent');
          }
          record = Map<String, Object?>.of(decoded);
        } on Object {
          throw const ZyLifeException('zy/goal-create-unconfirmed', '上次创建记录待核对，请刷新目标列表');
        }
      }
      final requestId = record['requestId']! as String;
      final remembered = record['goalId'] as String?;
      String goalId;
      if (remembered == null) {
        checkHost();
        try {
          final created = await api.createGoal(title: clean, category: cat, requestId: requestId);
          goalId = created.id;
        } on ZyLifeException catch (error) {
          // Clear only a proven, first-attempt input refusal. Network/5xx/
          // ambiguous replays retain the original request ID.
          if (saved == null && error.status == 400) {
            await prefs.remove(key);
          }
          if ((error.status ?? 0) >= 500) {
            throw const ZyLifeException('zy/goal-create-unconfirmed', '暂未确认宿主是否创建成功；请重试核对原请求');
          }
          rethrow;
        } on ZyLifeHostUnavailable {
          rethrow;
        } on Object {
          throw const ZyLifeException('zy/goal-create-unconfirmed', '暂未确认宿主是否创建成功；请重试核对原请求');
        }
        // Even if the user switched host while the response was in flight,
        // preserve this receipt under the original host's key. No data from
        // one host is inserted into another's list.
        if (!await prefs.setString(key, jsonEncode({...record, 'goalId': goalId}))) {
          throw const ZyLifeException('zy/goal-create-unconfirmed', '创建回执暂未保存；请重试核对原请求');
        }
      } else {
        goalId = remembered;
      }
      checkHost();
      ZyGoal verified;
      try {
        verified = await api.getGoal(goalId);
      } on Object {
        throw const ZyLifeException('zy/goal-create-unconfirmed', '宿主回执已收到，但暂未确认目标可读取；请重试核对');
      }
      checkHost();
      // The committed, verified receipt is the only success path. Keep the
      // local intent until the UI has actually presented this receipt to the
      // owner; switching Host after a write must not silently lose its proof.
      _ref.read(zyGoalsProvider.notifier).insertVerifiedGoal(verified);
      return verified;
    } finally {
      _goalCreates.remove(key);
    }
  }

  /// Retire only the exact receipt the owner has already seen. A later,
  /// intentionally identical title then represents a new create. If the app
  /// dies before showing success, the original receipt remains recoverable.
  Future<bool> acknowledgeGoalCreate({
    required HostRef host,
    required String title,
    required String category,
    required String goalId,
  }) async {
    final key = _goalIntentKey(host, title.trim(), category.trim().isEmpty ? 'other' : category.trim());
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(key);
      if (raw == null) return true;
      final record = jsonDecode(raw);
      if (record is! Map || record['goalId'] != goalId) return false;
      return await prefs.remove(key);
    } on Object {
      return false;
    }
  }

  Future<ZyGoal> goalAction(String goalId, String action) async {
    final goal = await _api.goalAction(goalId, action);
    _ref.read(zyGoalsProvider.notifier).replaceItem(goal);
    return goal;
  }

  Future<ZyGoal> updateGoalAutonomy(
    String goalId,
    String action, {
    bool? autoComplete,
    int? expectedPolicyVersion,
  }) async {
    final goal = await _api.updateGoalAutonomy(
      goalId,
      action: action,
      autoComplete: autoComplete,
      expectedPolicyVersion: expectedPolicyVersion,
    );
    _ref.read(zyGoalsProvider.notifier).replaceItem(goal);
    return goal;
  }
}

final zyLifeActionsProvider = Provider<ZyLifeActions>((ref) => ZyLifeActions(ref));
