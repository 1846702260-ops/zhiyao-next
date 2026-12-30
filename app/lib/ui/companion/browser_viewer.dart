import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../pets/pet_page_pet.dart';
import '../../pets/pet_prefs.dart';
import '../../pets/pet_signals.dart';
import '../pets/pet_picker.dart';

const _root = '/dsh-go/v1/browser';
const _viewerHash = 'b0f95437e31f880b59575228c3b8438281e4e2d2470fb5d6785acd95099b40d1';

class BrowserState {
  const BrowserState(
    this.id,
    this.task,
    this.host,
    this.epoch,
    this.state,
    this.seq, {
    this.readOnly = false,
    this.workFinished = false,
    this.ownerOnlyControl = false,
    this.manual = false,
    this.mode,
    this.requestedMode,
    this.modeAuthority,
    this.width,
    this.height,
    this.actionLabel,
    this.domain,
    this.shareUrl,
    this.previewAvailable = false,
    this.presentationIntent,
    this.retainUntil,
    this.frameAcked = false,
  });
  final bool readOnly, manual, previewAvailable, frameAcked;
  // Finished Work never regains Agent control. Only the explicit, live
  // owner-only retention contract permits further owner actions.
  final bool workFinished, ownerOnlyControl;
  bool get retainedOwnerControls => active && readOnly && workFinished && ownerOnlyControl && !manual;
  bool get canOwnerControl => active && (retainedOwnerControls || !readOnly && !workFinished && !ownerOnlyControl);
  bool get finishedView => readOnly || workFinished;
  final String? presentationIntent;
  final int? retainUntil;
  final String? mode, requestedMode, modeAuthority, actionLabel, domain;

  /// An automatic host/agent decision is not a choice pinned by the owner.
  String? get ownerMode => (modeAuthority == 'default' || modeAuthority == 'agent') ? 'auto' : requestedMode;
  final int? width, height;
  final Uri? shareUrl;
  bool get supportsModes => mode != null && width != null && height != null;
  bool get opening => const {'starting', 'handing_over', 'resuming'}.contains(state);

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
  String? retainedLabel(bool zh) {
    if (retainedOwnerControls) {
      return state == 'human'
          ? (zh ? '工作已完成 · 手动控制中' : 'Work completed · manual control')
          : (zh ? '任务已结束 · 可接管' : 'Work completed · can take over');
    }
    if (finishedView && active) return zh ? '已结束 · 暂时可观看' : 'Completed · temporarily viewable';
    if (ownerOnlyControl && !canOwnerControl && active) return zh ? '控制状态待核实' : 'Control state unverified';
    return null;
  }
  String get label => retainedLabel(true) ?? names[state]!;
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
        (origin.scheme != 'https' && !(origin.scheme == 'http' && origin.host == '127.0.0.1'))) {
      return null;
    }
    final effective = ['mobile', 'desktop'].contains(raw['mode']) ? raw['mode'] as String : null;
    final requested = ['auto', 'mobile', 'desktop'].contains(raw['requestedMode'])
        ? raw['requestedMode'] as String
        : null;
    int? pixels(Object? n) => n is int && n >= 100 && n <= 4096 ? n : null;
    final w = pixels(raw['width']), h = pixels(raw['height']);
    final actualDomain = raw['domain'];
    final domain =
        actualDomain is String && actualDomain.length <= 253 && RegExp(r'^[A-Za-z0-9.-]+$').hasMatch(actualDomain)
        ? actualDomain
        : null;
    final action = raw['actionLabel'];
    final label =
        action is String && action.isNotEmpty && action.length <= 60 && !RegExp(r'[\x00-\x1f\x7f]').hasMatch(action)
        ? action
        : null;
    final link = raw['shareUrl'] ?? raw['shareableUrl'];
    final share = link is String && link.length <= 2048 ? Uri.tryParse(link) : null;
    final validShare =
        share != null &&
        share.scheme == 'https' &&
        share.host.contains('.') &&
        (domain == null || share.host.toLowerCase() == domain.toLowerCase()) &&
        share.userInfo.isEmpty &&
        !share.hasPort &&
        !share.hasQuery &&
        !share.hasFragment &&
        !RegExp(
          r'^[0-9.]+$|(^|\.)localhost$|\.(local|internal|lan|home|test|invalid)$',
          caseSensitive: false,
        ).hasMatch(share.host);
    final presentation = raw['presentation'];
    final intent = presentation is Map && const {'show','available'}.contains(presentation['intent'])
        ? presentation['intent'] as String : null;
    final retain = presentation is Map && presentation['retainUntil'] is int
        ? presentation['retainUntil'] as int : null;
    return BrowserState(
      raw['browserId'] as String,
      task,
      origin.host,
      raw['controlEpoch'] as int,
      raw['state'] as String,
      raw['seq'] as int,
      readOnly: raw['readOnly'] == true,
      workFinished: raw['workFinished'] == true,
      ownerOnlyControl: raw['ownerOnlyControl'] == true,
      manual: raw['manual'] == true,
      mode: w != null && h != null ? effective : null,
      requestedMode: requested,
      modeAuthority: ['default', 'agent', 'owner'].contains(raw['modeAuthority'])
          ? raw['modeAuthority'] as String
          : null,
      width: w,
      height: h,
      domain: domain,
      actionLabel: label,
      previewAvailable: raw['previewAvailable'] == true,
      shareUrl: validShare ? share : null,
      presentationIntent: intent,
      retainUntil: retain,
      frameAcked: presentation is Map && presentation['frameAcked'] == true,
    );
  }
}

class BrowserViewer extends ConsumerStatefulWidget {
  const BrowserViewer({super.key, required this.connection, required this.initial, required this.latest});
  final DshConnection connection;
  final BrowserState initial;
  final Future<BrowserState?> Function() latest;
  @override
  ConsumerState<BrowserViewer> createState() => _BrowserViewerState();
}

class _BrowserViewerState extends ConsumerState<BrowserViewer> with WidgetsBindingObserver {
  late BrowserState view = widget.initial;
  late final WebViewController web;
  WebSocket? socket;
  String? lease, error;
  bool busy = false, ready = false, loaded = false, keyboard = false, background = false;
  bool refreshing = false, loadingScreen = false, screenConfigured = false;
  Timer? screenTimeout, firstFrameTimeout;
  int generation = 0;
  ({String id, int epoch, int frame})? _frameTicket;
  bool _frameAcknowledged = false;
  bool _ackPending = false;
  final input = TextEditingController();
  Timer? timer;
  bool get human => lease != null && view.state == 'human' && view.canOwnerControl;
  bool get canMode =>
      view.supportsModes && view.canOwnerControl && !busy && !background && (view.state != 'human' || human);
  String tr(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
  String modeName(String mode) => switch (mode) {
    'mobile' => tr('手机', 'Mobile'),
    'desktop' => tr('电脑', 'Desktop'),
    _ => tr('自动', 'Auto'),
  };
  String get translatedState => view.retainedLabel(Localizations.localeOf(context).languageCode == 'zh') ?? switch (view.state) {
    'starting' => tr('正在启动', 'Starting'),
    'agent' => tr('正在浏览', 'Browsing'),
    'waiting_user' => tr('等待你接管', 'Waiting for you'),
    'human' => tr('手动控制中', 'Manual control'),
    'handing_over' => tr('正在交接', 'Handing over'),
    'resuming' => tr('正在恢复', 'Resuming'),
    'completed' => tr('已完成', 'Completed'),
    'stopped' => tr('已停止', 'Stopped'),
    _ => tr('浏览中断', 'Interrupted'),
  };
  String get currentAction => view.retainedLabel(Localizations.localeOf(context).languageCode == 'zh') != null ? translatedState :
      Localizations.localeOf(context).languageCode == 'zh' ? view.actionLabel ?? translatedState : translatedState;

  String get controllerLabel => view.retainedOwnerControls && view.state == 'human'
    ? human ? tr('你正在使用 · 工作已完成', 'You are using it · Work completed')
        : tr('工作已完成 · 请重新接管', 'Work completed · take over again')
    : view.retainedLabel(Localizations.localeOf(context).languageCode == 'zh') ?? switch (view.state) {
    'agent' => tr('知遥正在使用浏览器', 'ZhiYao is using the browser'),
    'waiting_user' =>
      view.manual
          ? tr('主人手动浏览器 · 等待接管', 'Manual browser · ready to take over')
          : tr('知遥正在等待你接管', 'ZhiYao is waiting for you'),
    'human' =>
      human ? tr('你正在使用浏览器', 'You are using the browser') : tr('手动会话 · 请重新接管', 'Manual session · take over again'),
    _ => translatedState,
  };
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    web = WebViewController();
    unawaited(_load());
    timer = Timer.periodic(const Duration(seconds: 3), (_) => unawaited(_refresh()));
  }

  void _drop() {
    generation++;
    firstFrameTimeout?.cancel();
    unawaited(socket?.close());
    socket = null;
    ready = false;
    _frameTicket = null; _frameAcknowledged = false; _ackPending = false;
    input.clear();
    keyboard = false;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.inactive) {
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
    if (!mounted || background || loaded || loadingScreen) return;
    loadingScreen = true;
    try {
      final r = await widget.connection.getBounded('$_root/screen', maxBytes: 400000, autoUncompress: true);
      if (!mounted) return;
      if (r.statusCode != 200 || sha256.convert(r.body).toString() != _viewerHash) throw const FormatException();
      if (!screenConfigured) {
        await web.setJavaScriptMode(JavaScriptMode.unrestricted);
        await web.setNavigationDelegate(
          NavigationDelegate(
            onNavigationRequest: (r) => r.url == 'about:blank' || r.url.startsWith('data:text/html')
                ? NavigationDecision.navigate
                : NavigationDecision.prevent,
          ),
        );
        await web.addJavaScriptChannel(
          'ZyScreen',
          onMessageReceived: (m) {
            if (!mounted) return;
            if (m.message == 'loaded') {
              screenTimeout?.cancel();
              loadingScreen = false;
              loaded = true;
              unawaited(_connect());
            } else if (m.message.startsWith('frame:')) {
              if (m.message == 'frame:$generation' && socket != null && !background) {
                firstFrameTimeout?.cancel();
                setState(() => ready = true);
                final g = generation;
                WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_ackFrame(g)));
              }
            } else if (m.message != 'closed' && m.message.length < 100000) {
              socket?.add(base64Decode(m.message));
            }
          },
        );
        screenConfigured = true;
      }
      if (!mounted) return;
      screenTimeout?.cancel();
      screenTimeout = Timer(const Duration(seconds: 12), () {
        if (!mounted || !loadingScreen) return;
        loadingScreen = false;
        _fail(tr('真实观看页面未就绪，请重新加载', 'Viewer did not become ready. Reload.'));
      });
      await web.loadHtmlString(utf8.decode(r.body));
    } catch (_) {
      screenTimeout?.cancel();
      loadingScreen = false;
      if (mounted) _fail(tr('观看页面加载失败，请确认客户端与宿主版本一致', 'Viewer load failed. Check host and app versions.'));
    }
  }

  Future<void> _ackFrame(int gen) async {
    final ticket = _frameTicket;
    if (ticket == null || _ackPending || _frameAcknowledged || !mounted ||
        background || gen != generation || !ready || socket == null ||
        !(ModalRoute.of(context)?.isCurrent ?? true)) return;
    _ackPending = true;
    try {
      final r = await widget.connection.postOwnerBrowserControl({
        'action': 'frame_ack', 'taskId': view.task, 'browserId': view.id,
        'epoch': ticket.epoch, 'viewGeneration': ticket.id, 'frameSeq': ticket.frame,
      });
      if (mounted && gen == generation && r.statusCode == 200) {
        final body = jsonDecode(utf8.decode(r.body));
        if (body is Map && body['ack'] == 'rendered') {
          setState(() => _frameAcknowledged = true);
        }
      }
    } catch (_) {
      // Local drawing is independently true; a failed telemetry acknowledgement
      // cannot be reported as an accepted server receipt.
    } finally {
      if (gen == generation) _ackPending = false;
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

  Future<Map<String, dynamic>> _send(String action, {String? mode}) async {
    final r = await widget.connection.postOwnerBrowserControl({
      'taskId': view.task,
      'browserId': view.id,
      'epoch': view.epoch,
      'action': action,
      'mode': ?mode,
      if (lease != null) 'lease': lease,
    });
    if (r.statusCode != 200 || r.contentType != 'application/json') throw StateError('control');
    return jsonDecode(utf8.decode(r.body)) as Map<String, dynamic>;
  }

  Future<void> _refresh({bool reconnect = false}) async {
    if (busy || background || !mounted || refreshing) return;
    refreshing = true;
    final started = view;
    try {
      final latest = await widget.latest();
      if (!mounted ||
          busy ||
          background ||
          latest == null ||
          latest.id != started.id ||
          latest.task != started.task ||
          latest.seq < view.seq ||
          latest.epoch < view.epoch) {
        if (mounted && !busy && !background && reconnect && latest == null) {
          _fail(tr('原浏览器状态无法确认，请返回后重开。', 'Browser state unavailable. Return and reopen.'));
        }
        return;
      }
      final changed =
          latest.epoch != view.epoch ||
          latest.active != view.active ||
          latest.state != view.state ||
          latest.readOnly != view.readOnly ||
          latest.workFinished != view.workFinished ||
          latest.ownerOnlyControl != view.ownerOnlyControl ||
          latest.mode != view.mode ||
          latest.width != view.width ||
          latest.height != view.height;
      setState(() {
        if (changed) {
          lease = null;
          _drop();
        }
        view = latest;
      });
      if (reconnect || changed || (!ready && socket == null && error == null)) {
        if (loaded) {
          unawaited(_connect());
        } else if (view.active) {
          unawaited(_load());
        }
      }
    } catch (_) {
      if (mounted && reconnect) _fail(tr('暂时无法获取浏览器状态', 'Browser state is temporarily unavailable'));
    } finally {
      refreshing = false;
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
      final viewGeneration = ticket['viewGeneration'], frame = ticket['frameSeq'];
      if (gen == generation && viewGeneration is String && viewGeneration.isNotEmpty &&
          viewGeneration.length <= 128 && frame is int && frame >= 0) {
        _frameTicket = (id: viewGeneration, epoch: view.epoch, frame: frame);
      }
      final ws = await widget.connection.connectWebSocket('$_root/live', timeout: const Duration(seconds: 10));
      if (!mounted || gen != generation) {
        await ws.close();
        return;
      }
      // Clear the previous RFB generation before admitting new socket bytes.
      await web.runJavaScript('window.start($human,$gen)');
      if (!mounted || gen != generation) {
        await ws.close();
        return;
      }
      socket = ws;
      ws.add(ticket['ticket'] as String);
      firstFrameTimeout?.cancel();
      firstFrameTimeout = Timer(const Duration(seconds: 15), () {
        if (mounted && gen == generation && !ready) {
          _fail(tr('已连接但未收到真实画面，请重试观看', 'Connected but no actual frame. Reload viewer.'));
        }
      });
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
    if (busy || !view.canOwnerControl) return;
    final retained = view.retainedOwnerControls;
    final epoch = view.epoch;
    final browser = view.id;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(retained ? tr('关闭浏览器？', 'Close browser?') : '停止浏览器任务？'),
        content: Text(retained
            ? tr('只关闭保留的浏览器，不会改变已完成的工作。仅退出画面请直接关闭。',
                'Only the retained browser closes; completed Work is unchanged. Close the view to leave it open.')
            : '停止任务会结束当前浏览执行，已经提交的操作不会撤销。只想退出画面，请直接关闭。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(
            key: const ValueKey('browser-confirm-stop'),
            onPressed: () => Navigator.pop(ctx, true),
            style: FilledButton.styleFrom(backgroundColor: Theme.of(ctx).colorScheme.error),
            child: Text(retained ? tr('确认关闭', 'Close browser') : '确认停止'),
          ),
        ],
      ),
    );
    if (!mounted || confirmed != true || !view.canOwnerControl || retained != view.retainedOwnerControls ||
        view.id != browser || view.epoch != epoch) {
      return;
    }
    await _action('stop');
  }

  Future<void> _action(String action, {String? mode}) async {
    if (busy || background || !view.canOwnerControl) return;
    if (action == 'mode' && (!canMode || !const ['auto', 'mobile', 'desktop'].contains(mode))) return;
    if (action == 'give' && (view.manual || !human)) return;
    final previous = view;
    setState(() {
      busy = true;
      error = null;
      _drop();
    });
    try {
      final data = await _send(action, mode: mode);
      if (!mounted) return;
      final next = BrowserState.parse(data['state'], previous.task);
      if (next == null || next.id != previous.id || next.seq < previous.seq || next.epoch < previous.epoch) {
        throw const FormatException();
      }
      if (action == 'mode' &&
          (next.epoch <= previous.epoch ||
              !next.supportsModes ||
              next.requestedMode != mode ||
              (next.modeAuthority != null && next.modeAuthority != (mode == 'auto' ? 'default' : 'owner')) ||
              (mode != 'auto' && next.mode != mode))) {
        throw const FormatException('unconfirmed native browser mode');
      }
      final nextLease = data['lease'];
      if (previous.retainedOwnerControls && action != 'stop') {
        if (!next.retainedOwnerControls ||
            action == 'give' && (next.state != 'agent' || nextLease != null) ||
            const {'take', 'recover'}.contains(action) &&
                (next.state != 'human' || nextLease is! String || nextLease.isEmpty) ||
            action == 'mode' && previous.state == 'human' &&
                (next.state != 'human' || nextLease is! String || nextLease.isEmpty)) {
          throw const FormatException('owner-only control receipt unconfirmed');
        }
      }
      setState(() {
        view = next;
        lease = nextLease as String?;
        busy = false;
      });
      if (action == 'stop') {
        if (previous.retainedOwnerControls) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(
              tr('已关闭浏览器，原工作保持完成', 'Browser closed; Work remains completed'))));
        } else if (!previous.finishedView && next.state != 'completed') {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text(tr('已停止任务，已提交的操作不会撤销', 'Task stopped. Changes already submitted are not undone.'))),
          );
        }
        Navigator.pop(context);
      } else if (loaded) {
        unawaited(_connect());
      } else {
        unawaited(_load());
      }
    } catch (_) {
      _fail(
        action == 'mode'
            ? tr('切换未确认，正在重新获取实际模式', 'Mode change unconfirmed; reading actual mode')
            : tr('交接未确认，请重新获取状态', 'Control change unconfirmed; refresh'),
      );
      unawaited(_refresh());
    }
  }

  Future<void> _sharePublic() async {
    if (busy || background || view.shareUrl == null) return;
    final current = view;
    try {
      final latest = await widget.latest();
      if (!mounted ||
          background ||
          latest == null ||
          latest.id != current.id ||
          latest.task != current.task ||
          latest.epoch != current.epoch ||
          latest.seq < current.seq ||
          latest.shareUrl == null ||
          latest.shareUrl != current.shareUrl ||
          view.id != current.id ||
          view.epoch != current.epoch ||
          view.shareUrl != current.shareUrl) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text(tr('网页已变化，当前没有已核实的可分享公开链接。', 'Page changed; no verified shareable public URL.'))),
          );
          unawaited(_refresh());
        }
        return;
      }
      final box = context.findRenderObject();
      final rect = box is RenderBox && box.hasSize
          ? box.localToGlobal(Offset.zero) & box.size
          : Offset.zero & MediaQuery.sizeOf(context);
      await SharePlus.instance.share(ShareParams(text: latest.shareUrl.toString(), sharePositionOrigin: rect));
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(tr('暂时不能分享此公开链接。', 'Unable to share this public URL right now.'))));
      }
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
    screenTimeout?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _drop();
    input.dispose();
    super.dispose();
  }

  Widget _modeControl() {
    final effective = view.mode!;
    final requested = view.ownerMode;
    final c = Theme.of(context).colorScheme;
    return PopupMenuButton<String>(
      key: const ValueKey('browser-mode-menu'),
      enabled: canMode,
      onSelected: (mode) {
        if (mode != view.ownerMode && canMode) {
          unawaited(_action('mode', mode: mode));
        }
      },
      tooltip: tr('切换实际浏览器模式', 'Change actual browser mode'),
      itemBuilder: (_) => [
        for (final mode in ['auto', 'mobile', 'desktop'])
          PopupMenuItem<String>(
            key: ValueKey('browser-mode-$mode'),
            value: mode,
            child: Row(
              children: [
                Icon(switch (mode) {
                  'auto' => Icons.auto_awesome_outlined,
                  'mobile' => Icons.smartphone,
                  _ => Icons.desktop_windows_outlined,
                }, size: 19),
                const SizedBox(width: 10),
                Expanded(child: Text(modeName(mode))),
                if (requested == mode) Icon(Icons.check, color: c.primary, size: 19),
              ],
            ),
          ),
      ],
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
        decoration: BoxDecoration(color: c.surfaceContainerHigh, borderRadius: BorderRadius.circular(18)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(effective == 'mobile' ? Icons.smartphone : Icons.desktop_windows_outlined, size: 16),
            const SizedBox(width: 4),
            Text(
              requested == 'auto' ? '${modeName('auto')} · ${modeName(effective)}' : modeName(effective),
              key: const ValueKey('browser-actual-mode'),
              style: Theme.of(context).textTheme.labelMedium,
            ),
            const Icon(Icons.expand_more, size: 16),
          ],
        ),
      ),
    );
  }

  Widget _controlBar() {
    final c = Theme.of(context).colorScheme;
    final pet = ref.watch(petPagePackProvider(petPageChat));
    final enabled = ref.watch(petPrefsProvider).enabled;
    final showTake = view.canOwnerControl && (!human || !view.manual);
    final takeAction = human
        ? 'give'
        : view.state == 'human'
        ? 'recover'
        : 'take';
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
      child: Material(
        color: c.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(20),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  if (pet != null && enabled)
                    SizedBox.square(dimension: 37, child: PetPreview(pack: pet, side: 37))
                  else
                    Icon(view.manual || human ? Icons.person_outline : Icons.public, color: c.primary, size: 27),
                  const SizedBox(width: 9),
                  Expanded(
                    child: Text(
                      controllerLabel,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (showTake) ...[
                    const SizedBox(width: 7),
                    FilledButton(
                      key: const ValueKey('browser-take-or-give'),
                      onPressed: busy || background ? null : () => unawaited(_action(takeAction)),
                      style: FilledButton.styleFrom(visualDensity: VisualDensity.compact),
                      child: Text(human
                          ? view.retainedOwnerControls ? tr('结束接管', 'End control') : tr('交还', 'Return')
                          : tr('接管', 'Take over')),
                    ),
                  ],
                ],
              ),
              if (view.supportsModes) ...[
                const SizedBox(height: 5),
                LayoutBuilder(
                  builder: (context, constraints) => Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    runSpacing: 4,
                    children: [
                      ConstrainedBox(
                        constraints: BoxConstraints(maxWidth: constraints.maxWidth),
                        child: Text(
                          '${view.width} × ${view.height}  ·  ${view.domain ?? tr('域名待确认', 'Domain unverified')}',
                          key: const ValueKey('browser-actual-viewport'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ),
                      _modeControl(),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _stopBar() {
    final c = Theme.of(context).colorScheme;
    if (!view.canOwnerControl) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(14, 8, 14, 10),
        child: OutlinedButton(
          key: const ValueKey('browser-close-view'),
          onPressed: () => Navigator.pop(context),
          child: Text(tr('关闭画面', 'Close view')),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 8, 14, 10),
      child: Row(
        children: [
          if (human) ...[
            IconButton(
              key: const ValueKey('browser-keyboard'),
              tooltip: tr('远程键盘', 'Remote keyboard'),
              icon: Icon(keyboard ? Icons.keyboard_hide : Icons.keyboard),
              onPressed: ready && !busy ? () => setState(() => keyboard = !keyboard) : null,
            ),
            const SizedBox(width: 8),
          ],
          if (view.retainedOwnerControls) ...[
            Expanded(
              child: TextButton(
                key: const ValueKey('browser-close-view'),
                onPressed: () => Navigator.pop(context),
                child: Text(tr('关闭画面', 'Close view')),
              ),
            ),
            const SizedBox(width: 6),
          ],
          Expanded(
            child: OutlinedButton.icon(
              key: const ValueKey('browser-stop-task'),
              onPressed: !view.active || busy || background ? null : _confirmStop,
              style: OutlinedButton.styleFrom(
                foregroundColor: c.error,
                side: BorderSide(color: c.error.withValues(alpha: .65)),
              ),
              icon: const Icon(Icons.stop_circle_outlined),
              label: Text(view.retainedOwnerControls ? tr('关闭浏览器', 'Close browser') : tr('停止任务', 'Stop task')),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        leading: const CloseButton(key: ValueKey('browser-close-route')),
        centerTitle: true,
        title: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              tr('应用内浏览器', 'In-app browser'),
              key: const ValueKey('browser-viewer-title'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
            ),
            Text(
              currentAction,
              key: const ValueKey('browser-current-action'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: c.onSurfaceVariant),
            ),
          ],
        ),
        actions: [
          if (view.shareUrl != null && !background)
            IconButton(
              key: const ValueKey('browser-share-public'),
              tooltip: tr('分享已核实公开链接', 'Share verified public link'),
              icon: const Icon(Icons.ios_share),
              onPressed: busy ? null : _sharePublic,
            )
          else
            const SizedBox(width: 48),
        ],
      ),
      body: SafeArea(
        top: false,
        child: LayoutBuilder(
          builder: (context, constraints) {
            // In landscape while the system keyboard is open, preserve an
            // usable native framebuffer and remote text/stop controls.
            final cramped = human && keyboard && constraints.maxHeight < 300;
            return Column(
              children: [
                if (!cramped) _controlBar(),
                Expanded(
                  child: ClipRect(
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        // Native framebuffer dimensions belong to actual Host. noVNC
                        // scales its complete canvas and preserves coordinate mapping;
                        // rotating the phone or keyboard never changes the website UA.
                        Semantics(
                          key: const ValueKey('browser-native-paint-receipt'),
                          label: _frameAcknowledged ? tr('已确认真实画面','Browser frame displayed') : (ready ? tr('当前浏览画面','Current browser frame') : tr('正在等待画面','Waiting for browser frame')),
                          child: WebViewWidget(key: const ValueKey('browser-native-webview'), controller: web),
                        ),
                        if (!ready || background)
                          ColoredBox(
                            color: Theme.of(context).scaffoldBackgroundColor,
                            child: Center(
                              // A landscape/keyboard viewport can be shorter
                              // than the error and retry controls. Keep them
                              // reachable rather than overflowing the canvas.
                              child: SingleChildScrollView(
                                child: Padding(
                                  padding: const EdgeInsets.all(16),
                                  child: Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      if (error == null && (view.active || view.opening))
                                        const SizedBox.square(
                                          dimension: 22,
                                          child: CircularProgressIndicator(strokeWidth: 2),
                                        ),
                                      const SizedBox(height: 10),
                                      Text(
                                        error ??
                                            (view.active && !ready
                                                ? tr('等待真实画面', 'Waiting for live frame')
                                                : translatedState),
                                        key: const ValueKey('browser-screen-status'),
                                        textAlign: TextAlign.center,
                                      ),
                                      if (error != null && view.active)
                                        TextButton(
                                          onPressed: () => _refresh(reconnect: true),
                                          child: Text(tr('重新连接', 'Reconnect')),
                                        ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
                if (human && keyboard)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: Row(
                      children: [
                        Expanded(
                          child: TextField(
                            key: const ValueKey('browser-remote-text'),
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
                            decoration: InputDecoration(hintText: tr('输入到远程页面', 'Type on remote page')),
                          ),
                        ),
                        IconButton(onPressed: () => _keys('\b'), icon: const Icon(Icons.backspace_outlined)),
                        IconButton(onPressed: () => _keys('\r'), icon: const Icon(Icons.keyboard_return)),
                      ],
                    ),
                  ),
                _stopBar(),
              ],
            );
          },
        ),
      ),
    );
  }
}
