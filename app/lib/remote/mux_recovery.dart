import 'dart:async';

import 'package:dsh_client/dsh_client.dart';

import 'link_status.dart';

/// One per HostLink. The link owns transport recovery and auth, the mux owns
/// socket retries. A lost socket gets one bounded chance before escalating.
class MuxRecovery {
  static const deadline = Duration(seconds: 8);
  Timer? _timer;

  HostLinkStatus display(HostLinkStatus raw) => _timer != null && raw.isConnected
      ? const HostLinkStatus(HostLinkPhase.reconnecting, step: HostLinkStep.login)
      : raw;

  void reset() {
    _timer?.cancel();
    _timer = null;
  }

  void check(DshClient client, void Function() changed, void Function() expired, {bool force = false}) {
    final mux = client.mux;
    if (mux.lastReadyGenerationNumber == 0) return; // Lazy, never started.
    if (!force && mux.generation != null) {
      if (_timer != null) {
        reset();
        changed();
      }
      return;
    }
    if (_timer == null) {
      _timer = Timer(deadline, () {
        reset();
        if (mux.generation == null) {
          expired();
        } else {
          changed();
        }
      });
      changed();
    }
    if (force && !mux.renewalPending && _timer != null) mux.reconnect();
  }
}

/// A timer does not cancel a login. Close any client produced after expiry.
Future<DshClient> boundedLogin(Future<DshClient> login) {
  var expired = false;
  return login
      .then((client) {
        if (expired) {
          unawaited(client.close().catchError((_) {}));
          throw const DshClosedException('superseded login');
        }
        return client;
      })
      .timeout(
        const Duration(seconds: 35),
        onTimeout: () {
          expired = true;
          throw const DshTransportException('login deadline');
        },
      );
}
