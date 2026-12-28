// App-side state for the host's zy-life/1 autonomous-growth service.
//
// Every page reads real host data through [ZyLifeApi]; the provider errors
// keep "no host" / "host lacks zy-life/1" / "request failed" distinct so the
// pages show honest service states instead of fake content.

import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../zy_life/zy_life_api.dart';
import 'connection_state.dart';
import 'hosts_state.dart';

import 'package:shared_preferences/shared_preferences.dart';

final zyLifeApiProvider = Provider<ZyLifeApi>((ref) {
  final client = ref.watch(activeConnectionProvider).value?.client;
  return ZyLifeApi(client);
});

/// Probes `GET /dsh-go/v1/zy/catalog` once per host connection.
final zyLifeCatalogProvider = FutureProvider<ZyLifeCatalog>((ref) async {
  final api = ref.watch(zyLifeApiProvider);
  return api.catalog();
}, retry: (_, _) => null);

final zyFeedInstructionProvider = FutureProvider<ZyFeedInstruction>((ref) async {
  await ref.watch(zyLifeCatalogProvider.future);
  final api = ref.watch(zyLifeApiProvider);
  return api.readFeedInstruction();
}, retry: (_, _) => null);

class ZyLifeListState<T> {
  const ZyLifeListState({required this.items, this.nextCursor, this.loadingMore = false, this.loadMoreError});

  final List<T> items;
  final String? nextCursor;
  final bool loadingMore;
  final Object? loadMoreError;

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
  );
}

abstract class ZyLifeListController<T> extends AsyncNotifier<ZyLifeListState<T>> {
  Future<ZyPage<T>> fetchPage(ZyLifeApi api, {String? cursor});

  /// Stable identity used to merge pages by id (never append a duplicate row).
  String idOf(T item);

  /// Logical view generation: bumps on every rebuild/refresh so a delayed page response from
  /// an old host/owner/refresh can never mutate the current list.
  int _generation = 0;

  @override
  Future<ZyLifeListState<T>> build() async {
    _generation += 1;
    // Availability first: a missing host or an older host surfaces as its
    // own typed error, never as an empty list.
    await ref.watch(zyLifeCatalogProvider.future);
    final api = ref.watch(zyLifeApiProvider);
    final page = await fetchPage(api);
    return ZyLifeListState<T>(items: page.items, nextCursor: page.nextCursor);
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
    if (current == null || current.loadingMore || current.nextCursor == null) return;
    final generation = _generation;
    final api = ref.read(zyLifeApiProvider);
    final cursor = current.nextCursor;
    state = AsyncData(current.copyWith(loadingMore: true, clearLoadMoreError: true));
    try {
      final page = await fetchPage(api, cursor: cursor);
      if (!ref.mounted || generation != _generation) return;
      // Host/owner or connection changed while the page was in flight: drop the stale response.
      if (!identical(api, ref.read(zyLifeApiProvider))) return;
      final latest = state.value;
      if (latest == null || latest.nextCursor != cursor) return;
      final seen = latest.items.map(idOf).toSet();
      final merged = [...latest.items];
      for (final item in page.items) {
        final id = idOf(item);
        if (seen.add(id)) merged.add(item);
      }
      state = AsyncData(ZyLifeListState<T>(items: merged, nextCursor: page.nextCursor));
    } catch (error) {
      if (!ref.mounted || generation != _generation) return;
      if (!identical(api, ref.read(zyLifeApiProvider))) return;
      final latest = state.value;
      if (latest == null || latest.nextCursor != cursor) return;
      state = AsyncData(latest.copyWith(loadingMore: false, loadMoreError: error));
    }
  }
}

class ZyFeedController extends ZyLifeListController<ZyFeedItem> {
  @override
  String idOf(ZyFeedItem item) => item.id;

  @override
  Future<ZyPage<ZyFeedItem>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listFeed(cursor: cursor);

  void replaceItem(ZyFeedItem item) {
    final current = state.value;
    if (current == null) return;
    final index = current.items.indexWhere((existing) => existing.id == item.id);
    if (index < 0) return;
    final next = [...current.items];
    next[index] = item;
    state = AsyncData(current.copyWith(items: next));
  }
}

class ZyIdeasController extends ZyLifeListController<ZyIdea> {
  @override
  String idOf(ZyIdea item) => item.id;

  @override
  Future<ZyPage<ZyIdea>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listIdeas(cursor: cursor);
}

class ZyGoalsController extends ZyLifeListController<ZyGoal> {
  @override
  String idOf(ZyGoal item) => item.id;

  @override
  Future<ZyPage<ZyGoal>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listGoals(cursor: cursor);

  void replaceItem(ZyGoal goal) {
    final current = state.value;
    if (current == null) return;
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

  Future<ZyGoal> createGoal(String title, {String? category}) async {
    final goal = await _api.createGoal(title: title, category: category, requestId: newZyRequestId());
    _ref.invalidate(zyGoalsProvider);
    return goal;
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
