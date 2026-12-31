// A dedicated native WebView, never the browser or ordinary dsh-app instance.
// Owner permission is checked in the Host transaction; this bridge validates
// input again and always binds the current page, Space and app revision.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../chat/dsh_ui/dsh_ui_app_document.dart';
import '../chat/dsh_ui/dsh_ui_app_session.dart' show dshAppWebViewSupported;
import '../web/web_view_guard.dart';
import 'rich_space_api.dart';
import 'rich_space_document.dart';
import 'rich_space_isolation.dart';
import 'space_api.dart';
import 'space_strings.dart';

typedef RichMutation = Future<RichSpaceApp> Function(RichSpaceApp expected, List<Map<String, Object?>> ops);

class RichSpaceRenderer extends StatefulWidget {
  const RichSpaceRenderer({
    super.key,
    required this.app,
    required this.onMutate,
    required this.active,
    required this.onRuntimeError,
    required this.onRuntimeReady,
  });
  final RichSpaceApp app;
  final RichMutation onMutate;
  final bool active;
  final VoidCallback onRuntimeError, onRuntimeReady;
  @override
  State<RichSpaceRenderer> createState() => _RichSpaceRendererState();
}

class _RichSpaceRendererState extends State<RichSpaceRenderer> {
  final _nonce = newSpaceRequestId();
  WebViewController? _controller;
  WebViewGuard? _guard;
  bool _started = false, _locked = false, _ready = false, _failed = false, _busy = false, _disposed = false;
  DateTime _rateStart = DateTime.now();
  int _messages = 0;
  Timer? _timeout;
  final Map<String, String> _served = {};
  bool _isCurrent(WebViewController c) =>
      mounted && !_disposed && identical(_controller, c) && widget.active && widget.app.runScripts;
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_started) {
      _started = true;
      if (!dshAppWebViewSupported) {
        _failed = true;
        return;
      }
      final colors = Theme.of(context).colorScheme;
      final look = DshAppLook.of(context, background: colors.surface, well: colors.surfaceContainer);
      unawaited(_open(look));
    }
  }

  Future<void> _open(DshAppLook look) async {
    try {
      final c = _controller = WebViewController(onPermissionRequest: (r) => unawaited(r.deny()));
      final guard = _guard = WebViewGuard(onGone: (_) => _fail());
      await c.setJavaScriptMode(JavaScriptMode.unrestricted);
      await c.setBackgroundColor(Colors.transparent);
      await c.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (request) {
            final url = request.url;
            return url == 'about:blank' || url == 'about:srcdoc'
                ? NavigationDecision.navigate
                : NavigationDecision.prevent;
          },
          onWebResourceError: (error) {
            // Blocked subresource loads are intentional, not a renderer crash.
            if (error.isForMainFrame == true) _fail();
          },
        ),
      );
      await c.setOnJavaScriptAlertDialog((_) async {});
      await c.setOnJavaScriptConfirmDialog((_) async => false);
      await c.setOnJavaScriptTextInputDialog((_) async => '');
      await c.addJavaScriptChannel('SpaceBridge', onMessageReceived: (m) => unawaited(_receive(c, m.message)));
      await guard.attach(c, dark: look.dark, textZoom: look.textZoom);
      if (!_isCurrent(c)) return;
      // The native platform's lock is mandatory. Do not load even a test
      // document on an unsupported or failed native isolation hook.
      final locked = await RichSpaceIsolation.lock(c);
      if (!_isCurrent(c)) return;
      if (!locked) {
        _fail();
        return;
      }
      _locked = true;
      await c.loadHtmlString(richSpaceDocument(source: widget.app.source, nonce: _nonce, baseCss: dshAppBaseCss(look)));
      if (!_isCurrent(c)) return;
      setState(() {});
      _timeout = Timer(const Duration(seconds: 12), () {
        if (!_ready) _fail();
      });
    } catch (_) {
      _fail();
    }
  }

  void _fail() {
    if (!mounted || _disposed || _failed) return;
    _timeout?.cancel();
    setState(() => _failed = true);
    widget.onRuntimeError();
    unawaited(_guard?.pause() ?? Future.value());
  }

  Future<void> _send(WebViewController c, {String? id, bool ok = true, Object? snapshot, String? error}) async {
    if (!_isCurrent(c) || !_locked || _failed) return;
    try {
      await c.runJavaScript(richSpaceResponseScript(_nonce, id: id, ok: ok, snapshot: snapshot, error: error));
    } catch (_) {
      _fail();
    }
  }

  Future<void> _receive(WebViewController c, String message) async {
    if (!_isCurrent(c) || !_locked || _failed || message.length > 65536) return;
    final now = DateTime.now();
    if (now.difference(_rateStart) > const Duration(seconds: 1)) {
      _rateStart = now;
      _messages = 0;
    }
    if (++_messages > 24) return;
    Map<String, Object?> m;
    try {
      m = richMap(jsonDecode(message));
    } catch (_) {
      return;
    }
    if (m['tag'] != richSpaceBridgeTag ||
        m['nonce'] != _nonce ||
        m.keys.any(
          (k) => !const {
            'tag',
            'nonce',
            'id',
            'action',
            'operations',
            'expectedAppRevision',
            'expectedDataRevision',
          }.contains(k),
        ))
      return;
    final id = m['id'], action = m['action'];
    if (id is! String || !RegExp(r'^(?:r[0-9]{1,12}|ready|error|nav)$').hasMatch(id)) return;
    if (action == 'ready') {
      if (id != 'ready' || m.containsKey('operations')) return;
      _timeout?.cancel();
      if (!_ready) {
        setState(() => _ready = true);
        widget.onRuntimeReady();
      }
      await _send(c, snapshot: widget.app.snapshot());
      return;
    }
    if (action == 'renderer-error') {
      if (id != 'error' && id != 'nav') return;
      widget.onRuntimeError();
      return;
    }
    if (!id.startsWith('r') || !const {'snapshot', 'mutate'}.contains(action)) return;
    if (action == 'snapshot') {
      if (m.containsKey('operations')) return;
      await _send(c, id: id, snapshot: widget.app.snapshot());
      return;
    }
    if (_busy) {
      await _send(c, id: id, ok: false, error: 'Another Space update is in progress');
      return;
    }
    if (!widget.app.interactiveWrite || widget.app.space.archived) {
      await _send(c, id: id, ok: false, error: 'Owner has not enabled interactive writes');
      return;
    }
    // IDs are never accepted as host requestId. A renderer cannot replay a
    // previously completed request with changed operations.
    if (_served.containsKey(id)) {
      await _send(
        c,
        id: id,
        ok: false,
        error: 'Request already handled; read current snapshot',
        snapshot: widget.app.snapshot(),
      );
      return;
    }
    final expected = widget.app;
    if (m['expectedAppRevision'] != expected.appRevision || m['expectedDataRevision'] != expected.dataRevision) {
      await _send(
        c,
        id: id,
        ok: false,
        error: 'Space changed; review latest snapshot before retrying',
        snapshot: expected.snapshot(),
      );
      return;
    }
    List<Map<String, Object?>> ops;
    try {
      ops = expected.operations(m['operations']);
    } catch (_) {
      await _send(c, id: id, ok: false, error: 'Invalid typed Space operation');
      return;
    }
    if (_served.length >= 1024) {
      await _send(c, id: id, ok: false, error: 'Reopen Space to continue');
      return;
    }
    _served[id] = 'handled';
    _busy = true;
    try {
      final updated = await widget.onMutate(expected, ops);
      if (_isCurrent(c) && updated.appRevision == widget.app.appRevision) {
        await _send(c, id: id, snapshot: updated.snapshot());
      }
    } catch (_) {
      await _send(c, id: id, ok: false, error: 'Save not confirmed; review the native Space status');
    } finally {
      _busy = false;
    }
  }

  @override
  void didUpdateWidget(covariant RichSpaceRenderer old) {
    super.didUpdateWidget(old);
    final c = _controller;
    if (!widget.active) {
      unawaited(_guard?.pause() ?? Future.value());
      return;
    }
    if (!old.active) unawaited(_guard?.resume() ?? Future.value());
    if (c != null &&
        _ready &&
        _locked &&
        (old.app.dataRevision != widget.app.dataRevision ||
            old.app.interactiveWrite != widget.app.interactiveWrite ||
            jsonEncode(old.app.snapshot()['links']) != jsonEncode(widget.app.snapshot()['links']))) {
      unawaited(_send(c, snapshot: widget.app.snapshot()));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_failed)
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            spText(
              context,
              '当前设备的安全小应用渲染不可用。可切换到原生数据记录，不会丢失数据。',
              'Secure app rendering is unavailable on this device. Open native records instead; data is preserved.',
            ),
          ),
        ),
      );
    final c = _controller;
    if (!_locked || c == null) return const Center(child: CircularProgressIndicator());
    return Stack(
      fit: StackFit.expand,
      children: [
        WebViewWidget(controller: c),
        if (!_ready)
          const ColoredBox(
            color: Colors.transparent,
            child: Center(child: CircularProgressIndicator()),
          ),
      ],
    );
  }

  @override
  void dispose() {
    _disposed = true;
    _timeout?.cancel();
    _guard?.dispose();
    final c = _controller;
    if (c != null) {
      unawaited(c.removeJavaScriptChannel('SpaceBridge').catchError((_) {}));
      WebViewGuard.release(c);
    }
    super.dispose();
  }
}
