import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dsh_app/remote/cloud/cloud_host_config.dart';
import 'package:dsh_app/remote/cloud/cloud_host_link.dart';
import 'package:dsh_app/remote/link_status.dart';
import 'package:dsh_app/remote/ssh/ssh_host_config.dart';
import 'package:dsh_app/remote/ssh/ssh_link.dart';
import 'package:dsh_app/remote/ssh/ssh_transport.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_test/flutter_test.dart';

import 'support/fake_ssh.dart';

// The SSH control plane is simulated. The local forwarder, TCP sockets,
// HTTP login, WS upgrade, native DSH and session reads are real.
class _TcpChannel implements TunnelChannel {
  _TcpChannel(this.socket, this.road);
  final _Road road;
  final Socket socket;
  @override
  Stream<Uint8List> get stream => socket.where((_) => !road.blackhole);
  @override
  StreamSink<List<int>> get sink => socket;
  @override
  void destroy() => socket.destroy();
}

class _Road extends FakeTransport {
  _Road() : super(FakeRemote());
  bool blackhole = false;
  int pings = 0;
  @override
  Future<void> ping({Duration timeout = const Duration(seconds: 10)}) async {
    pings++;
    await super.ping(timeout: timeout);
  }

  @override
  Future<TunnelChannel> openTunnel(String host, int port) async =>
      blackhole ? FakeChannel() : _TcpChannel(await Socket.connect(host, port), this);
}

void trace(String message) => debugPrint('at=${DateTime.now().toUtc().toIso8601String()} $message');

void main() {
  final env = Platform.environment;
  final home = env['ZY_ISOLATED'];
  test(
    'isolated native DSH: TLS login, frozen WSS, stalled upgrade, expired cookie, same history',
    () async {
      final config = CloudHostConfig(
        id: 'loop',
        name: 'loop',
        domain: '127.0.0.1',
        port: int.parse(env['ZY_TLS_PORT']!),
      );
      final token = env['ZY_LOGIN']!;
      final authority = env['ZY_AUTHORITY']!;
      final link = CloudHostLink(
        config: config,
        loadToken: () async => token,
        backoff: Backoff(initial: const Duration(milliseconds: 30)),
        retryFirstOpen: false,
        connectClient: ({required baseUri, required token, required hostHeader}) =>
            DshClient.connect(baseUri: baseUri, token: token, hostHeader: authority),
      );
      addTearDown(link.close);
      await expectLater(link.open(), throwsA(isA<HostLinkError>().having((e) => e.retryable, 'retryable', false)));
      SecurityContext.defaultContext.setTrustedCertificatesBytes(File('$home/cert').readAsBytesSync());
      final client = await link.open();
      final peer = await DshClient.connect(
        baseUri: config.baseUri,
        token: token,
        hostHeader: authority,
        startMux: false,
      );
      addTearDown(peer.close);
      final ids = <String>[];
      final cursors = <int>[];
      final queues = <StreamIterator<SessionSnapshotEvent>>[];
      for (var i = 0; i < 2; i++) {
        final id = (await client.createSession(cwd: home)).sessionId;
        ids.add(id);
        await client.renameSession(id, 'initial');
        final snapshots = StreamIterator(
          client.watch(id).where((e) => e is SessionSnapshotEvent).cast<SessionSnapshotEvent>(),
        );
        queues.add(snapshots);
        addTearDown(snapshots.cancel);
        expect(await snapshots.moveNext(), true);
        cursors.add(snapshots.current.cursor);
      }
      Future<void> verify(DshClient c) async {
        expect((await c.listSessions()).map((s) => s.sessionId), unorderedEquals(ids));
        await c.listModels();
        await c.permissionPresets();
        await c.watchWorkspaces().first;
        final tasks = await c.rpc.call('schedule/catalog');
        expect(tasks, hasLength(1));
        expect(tasks.toString(), contains('probe-task'));
      }

      await verify(client);
      File('$home/freeze').createSync();
      // Lose the HTTP response *after* the Host has committed the first write.
      // Never replay it. Confirm it by reading the original history after ready.
      File('$home/lose-receipt').createSync();
      await expectLater(client.renameSession(ids.first, 'advanced'), throwsA(isA<DshException>()));
      await peer.renameSession(ids.last, 'advanced');
      final elapsed = Stopwatch()..start();
      final next = client.mux.generations.first;
      link.kick();
      link.kick();
      link.retry();
      expect(link.status.phase, HostLinkPhase.reconnecting);
      await next;
      for (var i = 0; i < ids.length; i++) {
        final q = queues[i];
        expect(await q.moveNext(), true);
        expect(q.current.isResync, true);
        expect(q.current.header.id, ids[i]);
        expect(q.current.cursor, cursors[i] + 1);
        final page = await client.history(ids[i], throughSeq: q.current.cursor);
        final confirmed = page.events.whereType<TitleChangedEvent>().where((e) => e.title == 'advanced');
        expect(confirmed.single.seq, q.current.cursor);
        await q.cancel();
      }
      trace(
        'hostKind=cloud epoch=1 cause=resume handshake=ready generation=2 cursor=$cursors delta=1 elapsedMs=${elapsed.elapsedMilliseconds}',
      );
      File('$home/stall').createSync();
      elapsed.reset();
      final fresh = link.clients.first;
      link.retry();
      final second = await fresh.timeout(const Duration(seconds: 14));
      expect(second, same(link.currentClient));
      expect(second, isNot(same(client)));
      trace(
        'hostKind=cloud epoch=2 cause=manual timeout=8000 handshake=ready elapsedMs=${elapsed.elapsedMilliseconds}',
      );
      File('$home/expired').createSync();
      elapsed.reset();
      final replaced = link.clients.first;
      link.retry();
      final third = await replaced.timeout(const Duration(seconds: 6));
      expect(third, same(link.currentClient));
      expect(third, isNot(same(second)));
      await verify(third);
      for (var i = 0; i < ids.length; i++) {
        final snap = await third.watch(ids[i]).firstWhere((e) => e is SessionSnapshotEvent) as SessionSnapshotEvent;
        expect(snap.header.id, ids[i]);
        expect(snap.cursor, cursors[i] + 1);
      }
      trace(
        'hostKind=cloud epoch=3 cause=401 handshake=ready state=cold-sync elapsedMs=${elapsed.elapsedMilliseconds}',
      );
      final roads = <_Road>[];
      final ssh = SshHostLink(
        config: sampleSsh.copyWith(dshMode: SshDshMode.attachOnly, remotePort: int.parse(authority.split(':').last)),
        loadSecrets: () async => SshSecrets(attachToken: token),
        transportFactory: (params, verify) async {
          if (!await verify(FakeSshServer().hostKey)) throw StateError('identity rejected');
          final road = _Road();
          roads.add(road);
          return road;
        },
        backoff: Backoff(initial: const Duration(milliseconds: 30)),
        retryFirstOpen: false,
      );
      addTearDown(ssh.close);
      final states = ssh.statuses.listen(
        (s) => trace(
          'hostKind=ssh attempt=${s.attempt} state=${s.phase.name} step=${s.step?.name} elapsedMs=${elapsed.elapsedMilliseconds}',
        ),
      );
      addTearDown(states.cancel);
      final old = await ssh.open();
      await verify(old);
      roads.single.blackhole = true;
      final pending = ssh.clients.first;
      elapsed.reset();
      ssh.kick();
      ssh.retry();
      final replacement = await pending.timeout(const Duration(seconds: 14));
      expect(roads, hasLength(2));
      expect(roads.first.pings, 1);
      expect(roads.first.isClosed, true);
      expect(roads.expand((r) => r.scripts), isEmpty);
      expect(replacement, isNot(same(old)));
      expect(replacement.mux.generation, isNotNull);
      await verify(replacement);
      trace(
        'hostKind=ssh epoch=2 cause=forward-stall ping=ok handshake=ready elapsedMs=${elapsed.elapsedMilliseconds}',
      );
    },
    skip: home == null ? 'requires isolated launcher' : false,
    timeout: const Timeout(Duration(seconds: 50)),
  );
}
