import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

const _root = '/dsh-go/v1/browser';
const _viewerHash =
    'b0f95437e31f880b59575228c3b8438281e4e2d2470fb5d6785acd95099b40d1';

class BrowserState {
  const BrowserState(
    this.id,
    this.task,
    this.host,
    this.epoch,
    this.state,
    this.seq, {
    this.readOnly = false,
    this.manual = false,
    this.mode,
    this.requestedMode,
    this.width,
    this.height,
    this.actionLabel,
    this.domain,
    this.shareUrl,
    this.previewAvailable = false,
  });
  final bool readOnly, manual, previewAvailable;
  final String? mode, requestedMode, actionLabel, domain;
  final int? width, height;
  final Uri? shareUrl;
  bool get supportsModes => mode != null && width != null && height != null;
  bool get opening =>
      const {'starting', 'handing_over', 'resuming'}.contains(state);

  /// Only the host's actual committed domain is used on the new contract.
  String get displayDomain => domain ?? (supportsModes ? '域名待确认' : host);
  bool get viewable => active;

  final String id, task, host, state;
  final int epoch, seq;
  static const names = {
    'starting': '正在启动',
    'agent': '正在浏览',
    'waiting_user': '等待你接管',
    'human': '手动控制中',
    'handing_over': '正在交接',
    'resuming': '正在恢复',
    'completed': '已完成',
    'stopped': '已停止',
    'failed': '浏览中断',
  };
  String get label => names[state]!;
  bool get active => const {'agent', 'human', 'waiting_user'}.contains(state);
  static BrowserState? parse(Object? raw, String task) {
    if (raw is! Map ||
        raw['taskId'] != task ||
        raw['browserId'] is! String ||
        raw['origin'] is! String ||
        raw['seq'] is! int ||
        raw['controlEpoch'] is! int ||
        !names.containsKey(raw['state'])) {
      return null;
    }
    final origin = Uri.tryParse(raw['origin'] as String);
    if (origin == null ||
        origin.host.isEmpty ||
        origin.userInfo.isNotEmpty ||
        (origin.scheme != 'https' &&
            !(origin.scheme == 'http' && origin.host == '127.0.0.1'))) {
      return null;
    }
    final effective = ['mobile', 'desktop'].contains(raw['mode'])
        ? raw['mode'] as String
        : null;
    final requested =
        ['auto', 'mobile', 'desktop'].contains(raw['requestedMode'])
        ? raw['requestedMode'] as String
        : null;
    int? pixels(Object? n) => n is int && n >= 100 && n <= 4096 ? n : null;
    final w = pixels(raw['width']), h = pixels(raw['height']);
    final actualDomain = raw['domain'];
    final domain =
        actualDomain is String &&
            actualDomain.length <= 253 &&
            RegExp(r'^[A-Za-z0-9.-]+$').hasMatch(actualDomain)
        ? actualDomain
        : null;
    final action = raw['actionLabel'];
    final label =
        action is String &&
            action.isNotEmpty &&
            action.length <= 60 &&
            !RegExp(r'[\x00-\x1f\x7f]').hasMatch(action)
        ? action
        : null;
    final link = raw['shareUrl'] ?? raw['shareableUrl'];
    final share = link is String && link.length <= 2048
        ? Uri.tryParse(link)
        : null;
    final validShare =
        share != null &&
        share.scheme == 'https' &&
        share.host.contains('.') &&
        share.userInfo.isEmpty &&
        !share.hasPort &&
        !share.hasQuery &&
        !share.hasFragment &&
        !RegExp(
          r'^[0-9.]+$|(^|\.)localhost$|\.(local|internal|lan|home|test|invalid)$',
          caseSensitive: false,
        ).hasMatch(share.host);
    return BrowserState(
      raw['browserId'] as String,
      task,
      origin.host,
      raw['controlEpoch'] as int,
      raw['state'] as String,
      raw['seq'] as int,
      readOnly: raw['readOnly'] == true,
      manual: raw['manual'] == true,
      mode: w != null && h != null ? effective : null,
      requestedMode: requested,
      width: w,
      height: h,
      domain: domain,
      actionLabel: label,
      previewAvailable: raw['previewAvailable'] == true,
      shareUrl: validShare ? share : null,
    );
  }
}

class BrowserViewer extends StatefulWidget {
  const BrowserViewer({
    super.key,
    required this.connection,
    required this.initial,
    required this.latest,
  });
  final DshConnection connection;
  final BrowserState initial;
  final Future<BrowserState?> Function() latest;
  @override
  State<BrowserViewer> createState() => _BrowserViewerState();
}

class _BrowserViewerState extends State<BrowserViewer>
    with WidgetsBindingObserver {
  late BrowserState view = widget.initial;
  late final WebViewController web;
  WebSocket? socket;
  String? lease, error;
  bool busy = false,
      ready = false,
      loaded = false,
      keyboard = false,
      background = false;
  int generation = 0;
  final input = TextEditingController();
  Timer? timer;
  bool get human => lease != null && view.state == 'human';
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    web = WebViewController();
    unawaited(_load());
    timer = Timer.periodic(
      const Duration(seconds: 3),
      (_) => unawaited(_refresh()),
    );
  }

  void _drop() {
    generation++;
    unawaited(socket?.close());
    socket = null;
    ready = false;
    input.clear();
    keyboard = false;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive) {
      background = true;
      setState(() {
        _drop();
        busy = false;
      });
    } else if (state == AppLifecycleState.resumed) {
      background = false;
      unawaited(_refresh(reconnect: true));
    }
  }

  Future<void> _load() async {
    try {
      final r = await widget.connection.getBounded(
        '$_root/screen',
        maxBytes: 400000,
        autoUncompress: true,
      );
      if (!mounted) return;
      if (r.statusCode != 200 ||
          sha256.convert(r.body).toString() != _viewerHash)
        throw const FormatException();
      await web.setJavaScriptMode(JavaScriptMode.unrestricted);
      await web.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (r) =>
              r.url == 'about:blank' || r.url.startsWith('data:text/html')
              ? NavigationDecision.navigate
              : NavigationDecision.prevent,
        ),
      );
      await web.addJavaScriptChannel(
        'ZyScreen',
        onMessageReceived: (m) {
          if (!mounted) return;
          if (m.message == 'loaded') {
            loaded = true;
            unawaited(_connect());
          } else if (m.message.startsWith('frame:')) {
            if (m.message == 'frame:$generation' &&
                socket != null &&
                !background)
              setState(() => ready = true);
          } else if (m.message != 'closed' && m.message.length < 100000) {
            socket?.add(base64Decode(m.message));
          }
        },
      );
      await web.loadHtmlString(utf8.decode(r.body));
    } catch (_) {
      _fail('观看页面加载失败，请确认客户端与宿主版本一致');
    }
  }

  void _fail(String message) {
    if (mounted) {
      setState(() {
        _drop();
        error = message;
        busy = false;
      });
    }
  }

  Future<Map<String, dynamic>> _send(String action) async {
    final r = await widget.connection.postJson('$_root/control', {
      'taskId': view.task,
      'browserId': view.id,
      'epoch': view.epoch,
      'action': action,
      if (lease != null) 'lease': lease,
    }, timeout: const Duration(seconds: 25));
    if (r.statusCode != 200) throw StateError('control');
    return jsonDecode(utf8.decode(r.body)) as Map<String, dynamic>;
  }

  Future<void> _refresh({bool reconnect = false}) async {
    if (busy || background || !mounted) return;
    try {
      final latest = await widget.latest();
      if (!mounted ||
          busy ||
          latest == null ||
          latest.id != view.id ||
          latest.seq < view.seq)
        return;
      final changed =
          latest.epoch != view.epoch || latest.active != view.active;
      setState(() {
        if (changed) {
          lease = null;
          _drop();
        }
        view = latest;
      });
      if ((reconnect || changed) && loaded) await _connect();
    } catch (_) {
      if (reconnect) _fail('暂时无法获取浏览器状态');
    }
  }

  Future<void> _connect() async {
    if (!mounted || background || !loaded || !view.active || busy) return;
    if (view.state == 'human' && !human) {
      _fail('手动操作已暂停，请重新接管');
      return;
    }
    setState(() {
      _drop();
      error = null;
      busy = true;
    });
    final gen = generation;
    try {
      final ticket = await _send('ticket');
      if (ticket['input'] != human) throw StateError('lease');
      final ws = await widget.connection.connectWebSocket(
        '$_root/live',
        timeout: const Duration(seconds: 10),
      );
      if (!mounted || gen != generation) {
        await ws.close();
        return;
      }
      socket = ws;
      await web.runJavaScript('window.start($human,$gen)');
      if (!mounted || gen != generation) {
        await ws.close();
        return;
      }
      ws.add(ticket['ticket'] as String);
      setState(() => busy = false);
      await for (final data in ws) {
        if (gen != generation || !mounted) return;
        if (data is! List<int>) throw const FormatException();
        await web.runJavaScript("window.receive('${base64Encode(data)}')");
      }
    } catch (_) {
      // Never put WebSocket errors, cookies or screen bytes in the UI log.
    } finally {
      if (gen == generation && mounted) _fail('画面连接已断开');
    }
  }

  Future<void> _confirmStop() async {
    if (busy || !view.active || view.readOnly) return;
    final epoch = view.epoch;
    final browser = view.id;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('停止浏览器任务？'),
        content: const Text('停止任务会结束当前浏览执行，已经提交的操作不会撤销。只想退出画面，请直接关闭。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('取消'),
          ),
          FilledButton(
            key: const ValueKey('browser-confirm-stop'),
            onPressed: () => Navigator.pop(ctx, true),
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(ctx).colorScheme.error,
            ),
            child: const Text('确认停止'),
          ),
        ],
      ),
    );
    if (!mounted ||
        confirmed != true ||
        view.readOnly ||
        !view.active ||
        view.id != browser ||
        view.epoch != epoch) {
      return;
    }
    await _action('stop');
  }

  Future<void> _action(String action) async {
    if (busy || (view.readOnly && action != 'ticket')) return;
    setState(() {
      busy = true;
      error = null;
      _drop();
    });
    try {
      final data = await _send(action);
      if (!mounted) return;
      final next = BrowserState.parse(data['state'], view.task);
      if (next == null || next.id != view.id) throw const FormatException();
      setState(() {
        view = next;
        lease = data['lease'] as String?;
        busy = false;
      });
      if (action == 'stop') {
        if (!widget.initial.readOnly && next.state != 'completed') {
          ScaffoldMessenger.of(context)
              .showSnackBar(const SnackBar(content: Text('已停止任务，已提交的操作不会撤销')));
        }
        Navigator.pop(context);
      } else {
        unawaited(_connect());
      }
    } catch (_) {
      _fail('交接未确认，请重新获取状态');
      unawaited(_refresh());
    }
  }

  void _keys(String value) {
    if (!human || !ready) return;
    input.clear();
    for (final code in value.runes) {
      final key = switch (code) {
        8 => 0xff08,
        13 => 0xff0d,
        _ => code > 255 ? 0x1000000 | code : code,
      };
      for (final down in [1, 0]) {
        final data = ByteData(8)
          ..setUint8(0, 4)
          ..setUint8(1, down)
          ..setUint32(4, key);
        socket?.add(data.buffer.asUint8List());
      }
    }
  }

  @override
  void dispose() {
    timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _drop();
    input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      leading: const CloseButton(),
      title: Text(view.host, overflow: TextOverflow.ellipsis),
      actions: [
        if (view.active && !view.readOnly)
          TextButton(
            onPressed: busy
                ? null
                : () => _action(
                    human
                        ? 'give'
                        : view.state == 'human'
                        ? 'recover'
                        : 'take',
                  ),
            child: Text(human ? '交还控制' : '接管'),
          ),
      ],
    ),
    body: SafeArea(
      child: Column(
        children: [
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: [
                WebViewWidget(controller: web),
                if (!ready || background)
                  ColoredBox(
                    color: Theme.of(context).scaffoldBackgroundColor,
                    child: Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (error == null && view.active)
                            const CircularProgressIndicator(),
                          Text(error ?? view.label),
                          if (error != null && loaded && view.active)
                            TextButton(
                              onPressed: () => _refresh(reconnect: true),
                              child: const Text('重新连接'),
                            ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
          if (human && keyboard)
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: input,
                    autofocus: true,
                    obscureText: true,
                    enableSuggestions: false,
                    autocorrect: false,
                    enableIMEPersonalizedLearning: false,
                    onChanged: (v) {
                      if (input.value.composing.isCollapsed) _keys(v);
                    },
                    onSubmitted: (_) => _keys('\r'),
                    decoration: const InputDecoration(hintText: '输入到远程页面'),
                  ),
                ),
                IconButton(
                  onPressed: () => _keys('\b'),
                  icon: const Icon(Icons.backspace_outlined),
                ),
                IconButton(
                  onPressed: () => _keys('\r'),
                  icon: const Icon(Icons.keyboard_return),
                ),
              ],
            ),
          Row(
            children: [
              const SizedBox(width: 16),
              Expanded(child: Text(human ? '你正在使用' : view.label)),
              if (human)
                IconButton(
                  icon: const Icon(Icons.keyboard),
                  onPressed: () => setState(() => keyboard = !keyboard),
                ),
              if (view.readOnly)
                TextButton(
                  key: const ValueKey('browser-close-view'),
                  onPressed: () => Navigator.pop(context),
                  child: Text(
                    MaterialLocalizations.of(context).closeButtonTooltip,
                  ),
                )
              else
                TextButton(
                  key: const ValueKey('browser-stop-task'),
                  onPressed: !view.active || busy ? null : _confirmStop,
                  child: Text(
                    '停止任务',
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    ),
  );
}
