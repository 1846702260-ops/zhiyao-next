// What the distribution actually carries (ASSETS.md, #7624127225).
//
// The upstream brand art and mascots are outside AGPL-3.0, so a fork may not
// redistribute them: the pubspec stops listing them, and this test reads the
// bundle's own asset manifest to prove they are gone. It also proves the
// replacement (our own pet) is really there, so the pet system still has a
// default instead of silently showing nothing.

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late List<String> bundled;

  setUpAll(() async {
    final manifest = await AssetManifest.loadFromAssetBundle(rootBundle);
    bundled = manifest.listAssets();
  });

  Iterable<String> under(String prefix) => bundled.where((a) => a.startsWith(prefix));

  test('the upstream mascot packs are not in the bundle', () {
    for (final id in const ['deepy-whale', 'whale-girl', 'pink-fish']) {
      expect(under('assets/pets/$id/'), isEmpty, reason: '$id 的素材不在 AGPL 内，不能随发行包分发');
    }
  });

  test('the upstream star stickers are not in the bundle', () {
    expect(under('assets/star/'), isEmpty, reason: '鲸娘贴纸不在 AGPL 内，求 Star 插图已改为代码绘制');
  });

  test('both original pets are in the bundle and parse', () async {
    for (final id in ['spark', 'spark-3d']) {
      expect(under('assets/pets/$id/'), contains('assets/pets/$id/idle.png'));
      final pack = await rootBundle.loadString('assets/pets/$id/pack.json');
      expect(pack, contains('"id": "$id"'));
    }
  });
}
