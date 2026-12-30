import 'dart:io';

import 'package:dsh_app/state/zy_life_state.dart';
import 'package:dsh_app/ui/chat/widgets/image_gallery.dart';
import 'package:dsh_app/ui/home/feed_photos.dart';
import 'package:dsh_app/zy_life/zy_life_api.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';
import '../zy_life/fake_zy_host.dart';

void main() {
  for (final count in [0, 1, 2, 3, 4, 6]) {
    testWidgets('feed photos $count: thumbnail layout, viewer and source', (tester) async {
      usePhoneView(tester);
      final host = await FakeZyHost.inMemory(
        feedItems: [
          {
            ...sampleFeedItem(title: '周末的海岸线', summary: '沿着海滨栈道散步，看看海上的日落。'),
            'photos': [for (int i = 0; i < count; i++) "$i-${'a' * 64}${count == 1 ? '-r' : ''}", 'invalid'],
            if (count == 1) 'photoSource': 'https://example.org/photo',
          },
        ],
      );
      addTearDown(host.close);
      host.feedImage = File('test/wallpaper/fixtures/bright.jpg').readAsBytesSync();
      final api = ZyLifeApi(host.client);
      final item = (await api.listFeed()).items.single;
      expect(item.photos, hasLength(count));
      final key = GlobalKey();
      await tester.pumpWidget(
        testApp(
          Scaffold(
            body: Center(
              child: RepaintBoundary(
                key: key,
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: FeedPhotos(item: item, onSource: () {}),
                ),
              ),
            ),
          ),
          overrides: [zyLifeApiProvider.overrideWithValue(api)],
        ),
      );
      await pumpFrames(tester, 8);
      expect(host.calls.where((c) => c.path.endsWith('/thumb')), hasLength(count > 4 ? 4 : count));
      expect(host.calls.any((c) => c.path.endsWith('/full')), isFalse);
      if (count == 0) {
        expect(find.text('主题插画'), findsOneWidget);
        return;
      }
      if (count == 1) expect(find.textContaining('相关配图'), findsOneWidget);
      if (count > 1) expect(find.text('原文配图'), findsOneWidget);
      if (count == 6) expect(find.text('+2'), findsOneWidget);
      final imgs = find.descendant(of: find.byType(FeedPhotos), matching: find.byType(Image));
      expect(imgs, findsNWidgets(count > 4 ? 4 : count));
      final rect = tester.getRect(imgs.first);
      if (count == 3) expect(rect.height, greaterThan(tester.getSize(imgs.last).height * 1.9));
      if (count == 2) expect(rect.right, lessThan(tester.getRect(imgs.last).left));
      await tester.tapAt(rect.center);
      await pumpFrames(tester, 6);
      expect(find.byType(ImagePager), findsOneWidget);
      expect(tester.widget<AppBar>(find.byType(AppBar)).titleTextStyle?.color, Colors.white);
      expect(host.calls.any((c) => c.path.endsWith('/full')), isTrue);
      expect(find.byTooltip('保存图片'), findsOneWidget);
      if (count == 1) expect(find.byTooltip('配图来源'), findsOneWidget);
      if (count > 1) {
        await tester.drag(find.byType(ImagePager), const Offset(-350, 0));
        await pumpFrames(tester, 6);
        expect(find.text('2 / $count'), findsOneWidget);
      }
      expect(tester.takeException(), isNull);
    });
  }
  test('rejects malformed/private attribution, duplicate slots, and mismatched related identifiers', () {
    final entry = sampleFeedItem(title: '公开海岸线');
    final id = "0-${'a' * 64}";
    final other = "0-${'b' * 64}";
    expect(ZyFeedItem.tryParse({...entry, 'photos': [id, other]})!.photos, [id]);
    expect(ZyFeedItem.tryParse({...entry, 'photos': ['$id-r'], 'photoSource': 'https://127.0.0.1/file'})!.photos, isEmpty);
    expect(ZyFeedItem.tryParse({...entry, 'photos': ['$id-r'], 'photoSource': 'https://example.org/photo?token=x'})!.photos, isEmpty);
    expect(ZyFeedItem.tryParse({...entry, 'photos': ['$id-r', "1-${'b' * 64}-r"], 'photoSource': 'https://example.org/photo'})!.photos, ['$id-r']);
  });
  for (final size in [const Size(319, 568), const Size(430, 932)]) {
    for (final brightness in Brightness.values) {
      testWidgets('expired thumbnail falls back on $size $brightness', (tester) async {
        usePhoneView(tester);
        tester.view.physicalSize = size * 2;
        final host = await FakeZyHost.inMemory(feedItems: [
          {...sampleFeedItem(title: '公开海岸线'), 'photos': ["0-${'a' * 64}"]},
        ]);
        addTearDown(host.close);
        final api = ZyLifeApi(host.client);
        final item = (await api.listFeed()).items.single;
        await tester.pumpWidget(testApp(
          Scaffold(body: Center(child: Padding(padding: const EdgeInsets.all(16), child: FeedPhotos(item: item)))),
          brightness: brightness,
          overrides: [zyLifeApiProvider.overrideWithValue(api)],
        ));
        await pumpFrames(tester, 10);
        expect(find.text('图片失效 · 主题插画'), findsOneWidget);
        expect(find.byType(ImagePager), findsNothing);
        expect(host.calls.where((c) => c.path.endsWith('/thumb')), hasLength(1));
        expect(tester.takeException(), isNull);
      });
    }
  }

}
