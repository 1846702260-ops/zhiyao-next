// App-side state for the host's zy-life/1 autonomous-growth service.
//
// Every page reads real host data through [ZyLifeApi]; the provider errors
// keep "no host" / "host lacks zy-life/1" / "request failed" distinct so the
// pages show honest service states instead of fake content.

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../zy_life/zy_life_api.dart';
import 'connection_state.dart';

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
      state = AsyncData(
        ZyLifeListState<T>(
          items: [...latest.items, ...page.items],
          nextCursor: page.nextCursor,
        ),
      );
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

final zyFeedProvider =
    AsyncNotifierProvider<ZyFeedController, ZyLifeListState<ZyFeedItem>>(
      ZyFeedController.new,
      retry: (_, _) => null,
    );
final zyIdeasProvider =
    AsyncNotifierProvider<ZyIdeasController, ZyLifeListState<ZyIdea>>(
      ZyIdeasController.new,
      retry: (_, _) => null,
    );
final zyGoalsProvider =
    AsyncNotifierProvider<ZyGoalsController, ZyLifeListState<ZyGoal>>(
      ZyGoalsController.new,
      retry: (_, _) => null,
    );

/// Mutations: talk to the host once, then refresh the affected lists.
class ZyLifeActions {
  ZyLifeActions(this._ref);

  final Ref _ref;

  ZyLifeApi get _api => _ref.read(zyLifeApiProvider);

  Future<ZyExploreResult> exploreFeed() async {
    final result = await _api.exploreFeed(requestId: newZyRequestId());
    _ref.invalidate(zyFeedProvider);
    return result;
  }

  Future<ZyFeedInstruction> saveFeedInstruction(String text, {int? expectedVersion}) async {
    final saved = await _api.saveFeedInstruction(text, expectedVersion: expectedVersion);
    _ref.invalidate(zyFeedInstructionProvider);
    return saved;
  }

  Future<ZyFeedItem> setFeedFeedback(String itemId, String action) async {
    final item = await _api.feedFeedback(itemId, action);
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

  Future<ZyGoal> ideaToGoal(String ideaId) async {
    final goal = await _api.ideaToGoal(ideaId, requestId: newZyRequestId());
    _ref.invalidate(zyIdeasProvider);
    _ref.invalidate(zyGoalsProvider);
    return goal;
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
