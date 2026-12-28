import 'dart:async';

import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../zy_life/fake_zy_host.dart';

ZyFeedItem feed(String id, {String? title}) =>
    ZyFeedItem.tryParse(sampleFeedItem(id: id, title: title ?? id))!;

class _ControlledApi extends ZyLifeApi {
  _ControlledApi(this.onList) : super(null);
  final Future<ZyPage<ZyFeedItem>> Function(String? cursor) onList;

  @override
  Future<ZyPage<ZyFeedItem>> listFeed({String? cursor, int limit = 30}) => onList(cursor);
}

const _catalog = ZyLifeCatalog(contract: 'zy-life/1', capabilities: {'feed'}, mediaSupported: false);

class _HostSlot extends Notifier<int> {
  @override
  int build() => 0;
  void select(int value) => state = value;
}

final _hostSlot = NotifierProvider<_HostSlot, int>(_HostSlot.new);

ProviderContainer _container(ZyLifeApi api) => ProviderContainer(overrides: [
  zyLifeCatalogProvider.overrideWith((ref) async => _catalog),
  zyLifeApiProvider.overrideWithValue(api),
]);

void main() {
  test('loadMore response after refresh is discarded, not appended to the new page', () async {
    final gate = Completer<ZyPage<ZyFeedItem>>();
    var first = feed('old-first');
    final api = _ControlledApi((cursor) {
      if (cursor == null) return Future.value(ZyPage(items: [first], nextCursor: 'next'));
      if (cursor == 'next') return gate.future;
      return Future.error(StateError('unexpected cursor $cursor'));
    });
    final container = _container(api);
    addTearDown(container.dispose);
    await container.read(zyFeedProvider.future);
    final notifier = container.read(zyFeedProvider.notifier);
    final loading = notifier.loadMore();
    await Future<void>.delayed(Duration.zero);
    first = feed('new-first');
    await notifier.refresh();
    gate.complete(ZyPage(items: [feed('stale-old')], nextCursor: null));
    await loading;
    final state = container.read(zyFeedProvider).value!;
    expect(state.items.map((e) => e.id), ['new-first']);
    expect(state.loadingMore, isFalse);
  });

  test('loadMore from the previous host does not reach the new host list', () async {
    final gateA = Completer<ZyPage<ZyFeedItem>>();
    final apiA = _ControlledApi((cursor) {
      if (cursor == null) return Future.value(ZyPage(items: [feed('a-1')], nextCursor: 'a-next'));
      if (cursor == 'a-next') return gateA.future;
      return Future.error(StateError('unexpected cursor $cursor'));
    });
    final apiB = _ControlledApi((cursor) => Future.value(ZyPage(items: [feed('b-1')], nextCursor: null)));
    final container = ProviderContainer(overrides: [
      zyLifeCatalogProvider.overrideWith((ref) async => _catalog),
      zyLifeApiProvider.overrideWith((ref) => ref.watch(_hostSlot) == 0 ? apiA : apiB),
    ]);
    addTearDown(container.dispose);
    await container.read(zyFeedProvider.future);
    final notifier = container.read(zyFeedProvider.notifier);
    final loading = notifier.loadMore();
    await Future<void>.delayed(Duration.zero);
    container.read(_hostSlot.notifier).select(1);
    await container.read(zyFeedProvider.future);
    gateA.complete(ZyPage(items: [feed('a-stale')], nextCursor: null));
    await loading;
    final state = container.read(zyFeedProvider).value!;
    expect(state.items.map((e) => e.id), ['b-1']);
    expect(state.loadingMore, isFalse);
  });

  test('loadMore merges by id, keeps a locally replaced item and drops duplicate page rows', () async {
    final gate = Completer<ZyPage<ZyFeedItem>>();
    final api = _ControlledApi((cursor) {
      if (cursor == null) return Future.value(ZyPage(items: [feed('a', title: 'A'), feed('b', title: 'B')], nextCursor: 'next'));
      if (cursor == 'next') return gate.future;
      return Future.error(StateError('unexpected cursor $cursor'));
    });
    final container = _container(api);
    addTearDown(container.dispose);
    await container.read(zyFeedProvider.future);
    final notifier = container.read(zyFeedProvider.notifier);
    final loading = notifier.loadMore();
    await Future<void>.delayed(Duration.zero);
    notifier.replaceItem(feed('b', title: 'B-updated'));
    gate.complete(ZyPage(items: [feed('b', title: 'B-old'), feed('c', title: 'C'), feed('c', title: 'C-dup')], nextCursor: 'more'));
    await loading;
    final state = container.read(zyFeedProvider).value!;
    expect(state.items.map((e) => e.id), ['a', 'b', 'c']);
    expect(state.items[1].title, 'B-updated');
    expect(state.nextCursor, 'more');
    expect(state.loadingMore, isFalse);
  });

  test('a stale loadMore error never overwrites the refreshed list', () async {
    final gate = Completer<ZyPage<ZyFeedItem>>();
    var first = feed('old-first');
    final api = _ControlledApi((cursor) {
      if (cursor == null) return Future.value(ZyPage(items: [first], nextCursor: 'next'));
      if (cursor == 'next') return gate.future;
      return Future.error(StateError('unexpected cursor $cursor'));
    });
    final container = _container(api);
    addTearDown(container.dispose);
    await container.read(zyFeedProvider.future);
    final notifier = container.read(zyFeedProvider.notifier);
    final loading = notifier.loadMore();
    await Future<void>.delayed(Duration.zero);
    first = feed('new-first');
    await notifier.refresh();
    gate.completeError(StateError('old-host-error'));
    await loading;
    final state = container.read(zyFeedProvider).value!;
    expect(state.items.map((e) => e.id), ['new-first']);
    expect(state.loadMoreError, isNull);
  });
}
