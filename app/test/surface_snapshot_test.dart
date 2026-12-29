import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';

import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:dsh_app/state/surface_snapshot.dart';
import 'package:dsh_app/ui/chat/render/surface_document.dart';
import 'package:flutter_test/flutter_test.dart';

import 'interactive_deliverable_test.dart' show sample, parse;

void main() {
  test('bounded immutable bytes and revoked access', () async {
    final root = await Directory.systemTemp.createTemp();
    addTearDown(() => root.delete(recursive: true));
    final cache = SurfaceCache(() async => root);
    final bytes = utf8.encode(jsonEncode(sample(true)));
    final verified = SurfaceProof('a.zysurface', sha256.convert(bytes).toString(), bytes.length);
    Future<SurfaceSnapshot> get({
      String host = 'a',
      String work = 'w',
      String task = 't',
      SurfaceProof? proof,
      Future<Uint8List> Function()? read,
    }) => cache.load(host: host, session: work, task: task, path: verified.path, proof: proof ?? verified, read: read);
    await expectLater(get(), throwsFormatException);
    final online = await get(read: () async => bytes);
    final offline = await get();
    expect((await cache.local("a", "w")).single.proof.sha, verified.sha);
    expect(await cache.local("b", "w"), isEmpty);
    expect(offline.cached, isTrue);
    expect(offline.bytes, bytes);
    expect(offline.revision, online.revision);
    await expectLater(get(host: 'b'), throwsFormatException);
    await expectLater(get(work: 'u'), throwsFormatException);
    await expectLater(get(task: 'v'), throwsFormatException);
    await expectLater(get(proof: SurfaceProof(verified.path, '0' * 64, bytes.length)), throwsFormatException);
    await expectLater(get(read: () async => Uint8List(5)), throwsFormatException);
    await get(read: () async => bytes);
    expect((await get(read: () async => throw const DshTransportException('offline'))).cached, isTrue);
    await expectLater(get(read: () async => throw const DshHttpException(403, 'revoked')), throwsFormatException);
    expect(await cache.local('a', 'w'), isEmpty);
    await expectLater(get(), throwsFormatException);
  });
  test('only the two bounded leaf components, fixed binding and integer amounts', () {
    final doc = jsonDecode(jsonEncode(sample(true)));
    final encoded = utf8.encode(jsonEncode(doc));
    final padded = [...encoded, ...List.filled(surfaceLimit - encoded.length, 32)];
    expect(SurfaceDocument.parse(padded).calculator, isTrue);
    expect(() => SurfaceDocument.parse([...padded, 32]), throwsFormatException);
    final messages = doc['messages'];
    final nodes = messages[1]['updateComponents']['components'];
    final root = nodes.first;
    final rows = messages[2]['updateDataModel']['value']['rows'];
    for (final bad in [-1, 2.5, 1000000001, '1+1', null]) {
      rows[0]['cents'] = bad;
      expect(() => parse(doc), throwsFormatException);
    }
    rows[0]['cents'] = 1;
    root['source']['path'] = '/external';
    expect(() => parse(doc), throwsFormatException);
    root['source']['path'] = '/source';
    root['component'] = 'Image';
    expect(() => parse(doc), throwsFormatException);
    root['component'] = 'Calculator';
    root['children'] = ['root'];
    expect(() => parse(doc), throwsFormatException);
    root.remove('children');
    nodes.add(root);
    expect(() => parse(doc), throwsFormatException);
    nodes.removeLast();
    messages[0]['version'] = 'v1.0';
    expect(() => parse(doc), throwsFormatException);
  });
}
