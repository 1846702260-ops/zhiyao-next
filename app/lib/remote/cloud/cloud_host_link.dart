// Dsh ZhiYao 自有云主机连接（Cloudflare Tunnel）。
//
// 与 SshHostLink 的区别只在传输层：不再经 SSH 转发到 127.0.0.1，而是直接
// 走 HTTPS/WSS 到对外域名；登录协议完全相同：
//   DshClient.connect(baseUri, token, hostHeader)
// - token：部署机 `dsh web` 启动 URL 里的一次性令牌（由调用方从 SecretStore 取）
// - hostHeader：与 `dsh web --trusted-host <domain>` 一致（默认即域名）
//
// 官方 HostLink 接口（status / open / kick / retry / close）保持原样，
// 断线退避、mux 监听、状态上报与 SshHostLink 同一套模式。

import 'dart:async';
import 'dart:io' show HandshakeException;

import 'package:dsh_client/dsh_client.dart';

import '../../l10n/l10n.dart';
import '../link_status.dart';
import '../mux_recovery.dart';
import 'cloud_host_config.dart';

/// 登录函数；测试可注入替身（照 SshHostLink 的 DshClientConnector 约定）。
typedef CloudClientConnector = Future<DshClient> Function({
  required Uri baseUri,
  required String token,
  required String hostHeader,
});

Future<DshClient> _defaultConnector({required Uri baseUri, required String token, required String hostHeader}) =>
    DshClient.connect(
      baseUri: baseUri,
      token: token,
      hostHeader: hostHeader,
      // Direct HTTP (including tunnel-forwarded SSH) uses the existing
      // bounded worker for list IO/JSON/DTOs, not the UI isolate.
      backgroundLists: true,
    );

/// 读取该云主机的一次性启动令牌（从 SecretStore）。
typedef CloudTokenLoader = Future<String?> Function();

/// 经 Cloudflare Tunnel 连到自有部署机上的 dsh web。
class CloudHostLink implements HostLink {
  CloudHostLink({
    required this._config,
    required this._loadToken,
    CloudClientConnector? connectClient,
    Stream<void>? kicks,
    Backoff? backoff,
    this.retryFirstOpen = true,
  }) : _connectClient = connectClient ?? _defaultConnector,
       _backoff = backoff ?? Backoff() {
    _kickSub = kicks?.listen((_) => kick());
  }

  CloudHostConfig _config;
  final CloudTokenLoader _loadToken;
  final CloudClientConnector _connectClient;
  final Backoff _backoff;
  final bool retryFirstOpen;

  final _statuses = StreamController<HostLinkStatus>.broadcast(sync: true);
  final _clients = StreamController<DshClient>.broadcast();
  final _delay = InterruptibleDelay();

  StreamSubscription<void>? _kickSub;
  final _muxRecovery = MuxRecovery();
  StreamSubscription<DshConnectionState>? _muxSub;

  HostLinkStatus _status = HostLinkStatus.idle;
  DshClient? _client;
  Future<DshClient>? _opening;
  Future<DshClient>? _recovery;
  bool _needsRelogin = false;
  bool _closed = false;

  CloudHostConfig get config => _config;

  /// 重命名/改路径等就地生效；改域名/端口需要重连（由上层以 connectionKey 判断）。
  void updateConfig(CloudHostConfig next) {
    _config = _config.copyWith(name: next.name, path: next.path);
  }

  @override
  HostLinkStatus get status => _muxRecovery.display(_status);

  @override
  DshClient? get currentClient => _status.isConnected ? _client : null;

  @override
  Stream<HostLinkStatus> get statuses => _statuses.stream;

  @override
  Stream<DshClient> get clients => _clients.stream;

  void _emit(HostLinkStatus next) {
    if (_closed && next.phase != HostLinkPhase.idle) return;
    if (!next.isConnected) _muxRecovery.reset();
    _status = next;
    _statuses.add(status);
  }

  void _fail(HostLinkError error) {
    _emit(HostLinkStatus(HostLinkPhase.failed, step: _status.step, completed: _status.completed, error: error));
  }

  void _checkOpen() {
    if (_closed) throw StateError('link closed');
  }

  @override
  Future<DshClient> open() {
    if (_closed) return Future.error(StateError('link closed'));
    final client = _client;
    if (client != null && _status.isConnected && !_needsRelogin) return Future.value(client);
    final recovery = _recovery;
    if (recovery != null) return recovery;
    return _opening ??= _openFirst().whenComplete(() => _opening = null);
  }

  Future<DshClient> _openFirst() async {
    _backoff.reset();
    _emit(const HostLinkStatus(HostLinkPhase.connecting, step: HostLinkStep.connect));
    try {
      return await _connectOnce();
    } on HostLinkError catch (e) {
      if (!e.retryable || !retryFirstOpen) {
        _fail(e);
        rethrow;
      }
      return _recover(e);
    } catch (e) {
      final error = HostLinkError(
        HostLinkErrorKind.unreachable,
        appL10n.cloudErrUnreachable,
        detail: '$e',
        retryable: true,
      );
      if (!retryFirstOpen) {
        _fail(error);
        throw error;
      }
      return _recover(error);
    }
  }

  Future<DshClient> _connectOnce() async {
    _checkOpen();
    _emit(HostLinkStatus(HostLinkPhase.connecting, step: HostLinkStep.connect, detail: _config.domain));

    final token = (await _loadToken().timeout(const Duration(seconds: 10)))?.trim() ?? '';
    _checkOpen();
    if (token.isEmpty) {
      throw HostLinkError(HostLinkErrorKind.loginFailed, appL10n.cloudErrTokenEmpty, retryable: false);
    }

    _emit(HostLinkStatus(HostLinkPhase.connecting, step: HostLinkStep.login));
    final DshClient client;
    try {
      client = await boundedLogin(_connectClient(
        baseUri: _config.baseUri,
        token: token,
        hostHeader: _config.hostHeader,
      ));
    } on DshHttpException catch (e) {
      final status = e.statusCode;
      if (status == 401) {
        throw HostLinkError(
          HostLinkErrorKind.loginFailed,
          appL10n.cloudErrTokenInvalid,
          detail: 'HTTP 401',
          retryable: false,
        );
      }
      if (status == 403) {
        // The Host fence (--trusted-host) or Cloudflare Access refused us.
        throw HostLinkError(
          HostLinkErrorKind.authFailed,
          appL10n.cloudErrRefused,
          detail: 'HTTP 403',
          retryable: false,
        );
      }
      if (status >= 300 && status < 400) {
        throw HostLinkError(
          HostLinkErrorKind.loginFailed,
          appL10n.cloudErrAccessRedirect,
          detail: 'HTTP $status',
          retryable: false,
        );
      }
      throw HostLinkError(
        HostLinkErrorKind.unreachable,
        appL10n.cloudErrUnreachable,
        detail: 'HTTP $status',
        retryable: status >= 500 || status == 408 || status == 429,
      );
    } on DshProtocolException catch (e) {
      // Cloudflare Access (or the wrong prefix) intercepts the login redirect
      // before DSH can set its cookie; retrying the same request won't help.
      throw HostLinkError(
        HostLinkErrorKind.loginFailed,
        appL10n.cloudErrHandshake,
        detail: '$e',
        retryable: false,
      );
    } on DshTransportException catch (e) {
      if (e.cause is HandshakeException) {
        throw HostLinkError(HostLinkErrorKind.authFailed, 'TLS 证书验证或握手失败，请检查主机域名和证书', retryable: false);
      }
      throw HostLinkError(HostLinkErrorKind.unreachable, appL10n.cloudErrUnreachable, retryable: true);
    } on DshException catch (e) {
      throw HostLinkError(HostLinkErrorKind.unreachable, appL10n.cloudErrUnreachable, detail: '$e', retryable: true);
    }
    if (_closed) {
      unawaited(client.close().catchError((_) {}));
      throw StateError('link closed');
    }
    final existing = _client;
    _needsRelogin = false;
    _client = client;
    _watchMux(client);
    if (existing != null && !identical(existing, client)) {
      _clients.add(client);
      unawaited(existing.close().catchError((_) {}));
    }
    _emit(HostLinkStatus(HostLinkPhase.connected, completed: HostLinkStep.values.toSet()));
    return client;
  }

  void _checkMux({bool force = false}) {
    final client = _client;
    if (_closed || client == null || !_status.isConnected) return;
    if (client.mux.state == DshConnectionState.unauthorized) {
      _needsRelogin = true;
      unawaited(client.close().catchError((_) {}));
      _lost(HostLinkError(HostLinkErrorKind.loginFailed, appL10n.cloudErrSessionExpired, retryable: true));
      return;
    }
    _muxRecovery.check(client, () => _statuses.add(status), () {
      if (_closed || !identical(client, _client) || !_status.isConnected) return;
      _needsRelogin = true;
      unawaited(client.close().catchError((_) {}));
      _lost(HostLinkError(HostLinkErrorKind.unreachable, appL10n.commonConnectionFailed, retryable: true));
    }, force: force);
  }

  void _watchMux(DshClient client) {
    _muxRecovery.reset();
    unawaited(_muxSub?.cancel());
    _muxSub = client.mux.states.listen((_) {
      if (identical(client, _client)) _checkMux();
    });
  }

  void _lost(HostLinkError reason) {
    if (_closed || _recovery != null || _status.phase == HostLinkPhase.failed) return;
    if (_status.phase != HostLinkPhase.connected) return;
    // Keep ownership until replacement is published, even after a 401.
    _needsRelogin = true;
    unawaited(_recover(reason).then((_) {}, onError: (_) {}));
  }

  Future<DshClient> _recover(HostLinkError reason) {
    final pending = _recovery;
    if (pending != null) return pending;
    final result = Completer<DshClient>();
    _recovery = result.future;
    result.complete(_runRecovery(reason));
    return result.future;
  }

  Future<DshClient> _runRecovery(HostLinkError reason) async {
    var last = reason;
    try {
      while (!_closed) {
        if (_backoff.exhausted) {
          _fail(last);
          throw last;
        }
        final delay = _backoff.next();
        _emit(
          HostLinkStatus(
            HostLinkPhase.reconnecting,
            attempt: _backoff.attempt,
            error: last,
            nextRetryAt: DateTime.now().add(delay),
          ),
        );
        await _delay.wait(delay);
        if (_closed) break;
        try {
          final client = await _connectOnce();
          _backoff.reset();
          return client;
        } on HostLinkError catch (e) {
          if (_closed) break;
          if (!e.retryable) {
            _fail(e);
            rethrow;
          }
          last = e;
        } catch (e) {
          if (_closed) break;
          last = HostLinkError(HostLinkErrorKind.unreachable, appL10n.cloudErrUnreachable, detail: '$e', retryable: true);
        }
      }
      throw StateError('link closed');
    } finally {
      _recovery = null;
    }
  }

  @override
  void kick() {
    if (_closed) return;
    switch (_status.phase) {
      case HostLinkPhase.connected:
        _checkMux(force: true);
      case HostLinkPhase.reconnecting:
        _backoff.reset();
        _delay.skip();
      case HostLinkPhase.failed:
        if (_status.error?.retryable ?? false) retry();
      case HostLinkPhase.idle || HostLinkPhase.connecting:
        break;
    }
  }

  @override
  void retry() {
    if (_closed || _status.phase == HostLinkPhase.connecting) return;
    if (_status.isConnected) {
      _checkMux(force: true);
      return;
    }
    if (_status.phase == HostLinkPhase.reconnecting) {
      _backoff.reset();
      _delay.skip();
      return;
    }
    if (_status.phase == HostLinkPhase.failed || _status.phase == HostLinkPhase.idle) {
      unawaited(open().then((_) {}, onError: (_) {}));
    }
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _emit(HostLinkStatus.idle);
    _closed = true;
    _delay.cancel();
    await _kickSub?.cancel();
    _muxRecovery.reset();
    await _muxSub?.cancel();
    final client = _client;
    _client = null;
    if (client != null) await client.close().catchError((_) {});
    await _statuses.close();
    await _clients.close();
  }
}
