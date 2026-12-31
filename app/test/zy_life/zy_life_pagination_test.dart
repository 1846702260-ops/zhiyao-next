import 'dart:async';

import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_zy_host.dart';

ZyGoal _goal(String id) => ZyGoal.tryParse(sampleGoal(id: id))!;
ZyPage<ZyGoal> _page(List<String> ids, [String? cursor]) =>
    ZyPage(items: ids.map(_goal).toList(), nextCursor: cursor);

class _PagedApi extends ZyLifeApi {
  _PagedApi(this.first) : super(null);
  ZyPage<ZyGoal> first;
  final pages = <Completer<ZyPage<ZyGoal>>>[];
  @override
  Future<ZyLifeCatalog> catalog() async => const ZyLifeCatalog(
      contract: 'zy-life/1', capabilities: {'goals'}, mediaSupported: false);
  @override
  Future<ZyPage<ZyGoal>> listGoals({String? cursor, int limit = 30}) async {
    if (cursor == null) return first;
    final result = Completer<ZyPage<ZyGoal>>();
    pages.add(result);
    return result.future;
  }
}

class _ActiveApi extends Notifier<ZyLifeApi> {
  _ActiveApi(this.initial);
  final ZyLifeApi initial;
  @override
  ZyLifeApi build() => initial;
  void switchTo(ZyLifeApi api) => state = api;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('delayed page from old host cannot overwrite new host generation', () async {
    final a = _PagedApi(_page(['A-1'], 'A-next'));
    final b = _PagedApi(_page(['B-1'], 'B-next'));
    final active = NotifierProvider<_ActiveApi, ZyLifeApi>(() => _ActiveApi(a));
    final container = ProviderContainer(overrides: [
      zyLifeApiProvider.overrideWith((ref) => ref.watch(active)),
    ]);
    addTearDown(container.dispose);
    final sub = container.listen(zyGoalsProvider, (_, _) {});
    addTearDown(sub.close);
    expect((await container.read(zyGoalsProvider.future)).items.map((g) => g.id), ['A-1']);
    final pending = container.read(zyGoalsProvider.notifier).loadMore();
    expect(a.pages, hasLength(1));
    container.read(active.notifier).switchTo(b);
    expect((await container.read(zyGoalsProvider.future)).items.map((g) => g.id), ['B-1']);
    a.pages.single.complete(_page(['A-late']));
    await pending;
    final current = container.read(zyGoalsProvider).value!;
    expect(current.items.map((g) => g.id), ['B-1']);
    expect(current.nextCursor, 'B-next');
    expect(current.loadingMore, false);
  });

  test('refresh supersedes in-flight loadMore; repeated rows dedupe by id', () async {
    final api = _PagedApi(_page(['old'], 'first'));
    final container = ProviderContainer(overrides: [zyLifeApiProvider.overrideWithValue(api)]);
    addTearDown(container.dispose);
    final sub = container.listen(zyGoalsProvider, (_, _) {});
    addTearDown(sub.close);
    await container.read(zyGoalsProvider.future);
    final stale = container.read(zyGoalsProvider.notifier).loadMore();
    expect(api.pages, hasLength(1));
    api.first = _page(['new'], 'fresh');
    await container.read(zyGoalsProvider.notifier).refresh();
    final fresh = container.read(zyGoalsProvider.notifier).loadMore();
    expect(api.pages, hasLength(2));
    api.pages.first.complete(_page(['late-old']));
    await stale;
    expect(container.read(zyGoalsProvider).value!.loadingMore, true);
    api.pages.last.complete(_page(['new', 'more']));
    await fresh;
    final current = container.read(zyGoalsProvider).value!;
    expect(current.items.map((g) => g.id), ['new', 'more']);
    expect(current.nextCursor, isNull);
    expect(current.loadingMore, false);
  });
}
