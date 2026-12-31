import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:dsh_client/dsh_client.dart' show DshTransportException, DshHttpException;

const surfaceLimit = 128 * 1024;
String _digest(Object value) => sha256.convert(utf8.encode(jsonEncode(value))).toString();

class SurfaceProof {
  const SurfaceProof(this.path, this.sha, this.bytes);
  final String path, sha;
  final int bytes;

  static List<SurfaceProof> verified(Object? evidence) {
    if (evidence case {'coverage': 'complete', 'facts': List facts}) {
      return [
        for (final fact in facts)
          if (fact case {
            'kind': 'file-write',
            'readback': {
              'status': 'matches-write',
              'artifactPath': String path,
              'sha256': String sha,
              'bytes': int size,
            },
          })
            if (RegExp(r'^[\p{L}\p{N}_-]{1,80}\.zysurface$', unicode: true).hasMatch(path) &&
                RegExp(r'^[a-f0-9]{64}$').hasMatch(sha) &&
                size >= 0)
              SurfaceProof(path, sha, size),
      ];
    }
    return const [];
  }
}

typedef SurfaceSnapshot = ({String revision, Uint8List bytes, bool cached});

class SurfaceCache {
  SurfaceCache(this.root);
  final Future<Directory> Function() root;

  // Local index names are derived from the same identity as the bytes.
  // Entries never act as download instructions.
  Future<List<({String session, String task, SurfaceProof proof})>> local(String host, String session) async {
    final directory = Directory('${(await root()).path}/artifacts/surfaces/${_digest([host, session])}');
    final entries = <({String session, String task, SurfaceProof proof})>[];
    if (!await directory.exists()) return entries;
    await for (final file in directory.list(followLinks: false)) {
      if (file is! File || !file.path.endsWith('.json')) continue;
      try {
        if (await file.length() > 4096) continue;
        if (jsonDecode(await file.readAsString()) case [String task, String path, String hash, int size]) {
          final revision = _digest([host, session, task, path, hash]);
          if (file.path.endsWith('/$revision.json') && await File('${directory.path}/$revision').exists()) {
            entries.add((session: session, task: task, proof: SurfaceProof(path, hash, size)));
          }
        }
      } on FormatException {
        continue;
      } on FileSystemException {
        continue;
      }
    }
    return entries;
  }

  Future<SurfaceSnapshot> load({
    required String host,
    required String session,
    required String task,
    required String path,
    required SurfaceProof? proof,
    required Future<Uint8List> Function()? read,
  }) async {
    if (proof != null && (proof.path != path || proof.bytes > surfaceLimit)) {
      throw const FormatException('原件不匹配或超过 128 KiB');
    }
    String key(String hash) => _digest([host, session, task, path, hash]);
    final dir = Directory('${(await root()).path}/artifacts/surfaces/${_digest([host, session])}');
    File file(String hash) => File('${dir.path}/${key(hash)}');
    final expected = proof == null ? null : file(proof.sha);
    Future<void> invalidate() async {
      for (final item in await local(host, session)) {
        if (item.proof.path == path) {
          final snapshot = File('${dir.path}/${_digest([host, session, item.task, path, item.proof.sha])}');
          if (await snapshot.exists()) await snapshot.delete();
          final meta = File('${snapshot.path}.json');
          if (await meta.exists()) await meta.delete();
        }
      }
    }

    Uint8List bytes;
    if (read == null) {
      if (expected == null || !await expected.exists()) throw const FormatException('离线且未缓存此版本，请连接原宿主');
      if (await expected.length() > surfaceLimit) throw const FormatException('缓存异常');
      bytes = await expected.readAsBytes();
    } else {
      try {
        bytes = await read();
      } on DshTransportException {
        return load(host: host, session: session, task: task, path: path, proof: proof, read: null);
      } on DshHttpException catch (error) {
        await invalidate();
        if (error.isUnauthorized || error.isForbidden) throw const FormatException('宿主拒绝访问，授权可能已撤回');
        rethrow;
      } catch (_) {
        await invalidate();
        rethrow;
      }
    }
    if (bytes.length > surfaceLimit) throw const FormatException('文件超过 128 KiB');
    final hash = sha256.convert(bytes).toString();
    if (proof != null && (hash != proof.sha || bytes.length != proof.bytes)) {
      await invalidate();
      throw const FormatException('原件已变化，请重新打开最新成果');
    }
    if (read != null) {
      final target = file(hash);
      await dir.create(recursive: true);
      final tmp = await dir.createTemp();
      try {
        await (await File('${tmp.path}/new').writeAsBytes(bytes)).rename(target.path);
        await (await File('${tmp.path}/meta').writeAsString(jsonEncode([task, path, hash, bytes.length])))
            .rename('${target.path}.json');
      } finally {
        await tmp.delete(recursive: true);
      }
    }
    return (revision: key(hash), bytes: bytes, cached: read == null);
  }
}
