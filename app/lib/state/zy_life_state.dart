// App-side state for the host's zy-life/1 autonomous-growth service.
//
// Every page reads real host data through [ZyLifeApi]; the provider errors
// keep "no host" / "host lacks zy-life/1" / "request failed" distinct so the
// pages show honest service states instead of fake content.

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

  @override
  Future<ZyLifeListState<T>> build() async {
    // Availability first: a missing host or an older host surfaces as its
    // own typed error, never as an empty list.
    await ref.watch(zyLifeCatalogProvider.future);
    final api = ref.watch(zyLifeApiProvider);
    final page = await fetchPage(api);
    return ZyLifeListState<T>(items: page.items, nextCursor: page.nextCursor);
  }

  Future<void> refresh() async {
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
    state = AsyncData(current.copyWith(loadingMore: true, clearLoadMoreError: true));
    try {
      final page = await fetchPage(ref.read(zyLifeApiProvider), cursor: current.nextCursor);
      if (!ref.mounted) return;
      final latest = state.value;
      if (latest == null) return;
      state = AsyncData(ZyLifeListState<T>(items: [...latest.items, ...page.items], nextCursor: page.nextCursor));
    } catch (error) {
      if (!ref.mounted) return;
      final latest = state.value;
      if (latest == null) return;
      state = AsyncData(latest.copyWith(loadingMore: false, loadMoreError: error));
    }
  }
}

class ZyFeedController extends ZyLifeListController<ZyFeedItem> {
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
  Future<ZyPage<ZyIdea>> fetchPage(ZyLifeApi api, {String? cursor}) => api.listIdeas(cursor: cursor);
}

class ZyGoalsController extends ZyLifeListController<ZyGoal> {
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

  Future<ZyGoal> ideaToGoal(String ideaId, {int? expectedVersion}) async {
    final goal = await _api.ideaToGoal(ideaId, requestId: newZyRequestId(), expectedVersion: expectedVersion);
    _ref.invalidate(zyIdeasProvider);
    _ref.invalidate(zyGoalsProvider);
    return goal;
  }

  Future<ZyIdeaGenerateResult> generateIdeas({String? intent, String? seedIdeaId}) async {
    final result = await _api.generateIdeas(requestId: newZyRequestId(), intent: intent, seedIdeaId: seedIdeaId);
    _ref.invalidate(zyIdeasProvider);
    return result;
  }

  Future<ZyIdea> ideaFeedback(String ideaId, String action, {String? scope, String? reason, int? expectedVersion}) async {
    final idea = await _api.ideaFeedback(ideaId, action, scope: scope, reason: reason, expectedVersion: expectedVersion);
    _ref.invalidate(zyIdeasProvider);
    return idea;
  }

  Future<String> discussIdea(String ideaId, String chatId) async {
    final out = await _api.discussIdea(ideaId, chatId);
    _ref.invalidate(zyIdeasProvider);
    return out.key;
  }

  Future<String> ideaToWork(String ideaId, {String? chatId, int? expectedVersion}) async {
    final taskId = await _api.ideaToWork(
      ideaId,
      requestId: newZyRequestId(),
      chatSessionId: chatId,
      expectedVersion: expectedVersion,
    );
    _ref.invalidate(zyIdeasProvider);
    _ref.invalidate(zyGoalsProvider);
    return taskId;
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
}

final zyLifeActionsProvider = Provider<ZyLifeActions>((ref) => ZyLifeActions(ref));
