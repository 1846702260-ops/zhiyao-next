import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../../l10n/l10n.dart';
import 'browser_tasks_api.dart';
import 'browser_viewer.dart';

const _previewPath = '/dsh-go/v1/browser/preview';
const _maxJpegBytes = 75 * 1024;
const _maxEnvelopeBytes = 110 * 1024;
const _maxPreviewEdge = 320;

class BrowserPreviewFrame {
  const BrowserPreviewFrame(this.bytes, this.seq, this.capturedAt, this.width, this.height);
  final Uint8List bytes;
  final int seq, width, height;
  final DateTime capturedAt;

  /// Strict metadata and JPEG header checks before the Flutter decoder sees
  /// untrusted Host data. No SVG, PNG, multi-frame formats or remote URLs.
  static BrowserPreviewFrame parse(Object? raw, BrowserState browser) {
    if (raw is! Map ||
        raw['taskId'] != browser.task ||
        raw['browserId'] != browser.id ||
        raw['controlEpoch'] != browser.epoch ||
        raw['mime'] != 'image/jpeg' ||
        raw['mode'] != browser.mode ||
        !const {'mobile', 'desktop'}.contains(raw['mode'])) {
      throw const FormatException('preview identity changed');
    }
    final seq = raw['seq'], w = raw['previewWidth'], h = raw['previewHeight'], data = raw['data'];
    final time = raw['capturedAt'];
    final captured = time is String
        ? DateTime.tryParse(time)
        : time is int && time > 0 && time <= 8640000000000000
        ? DateTime.fromMillisecondsSinceEpoch(time, isUtc: true)
        : null;
    if (seq is! int ||
        seq < browser.seq ||
        raw['width'] != browser.width ||
        raw['height'] != browser.height ||
        w is! int ||
        h is! int ||
        w < 1 ||
        h < 1 ||
        w > _maxPreviewEdge ||
        h > _maxPreviewEdge ||
        captured == null ||
        captured.millisecondsSinceEpoch <= 0 ||
        data is! String ||
        data.isEmpty ||
        data.length > ((_maxJpegBytes + 2) ~/ 3) * 4) {
      throw const FormatException('invalid preview metadata');
    }
    final bytes = base64Decode(data);
    if (bytes.length > _maxJpegBytes || bytes.length < 12) {
      throw const FormatException('invalid JPEG size');
    }
    final dimensions = _jpegSize(bytes);
    if (dimensions != (w, h)) throw const FormatException('JPEG dimensions differ from metadata');
    return BrowserPreviewFrame(bytes, seq, captured, w, h);
  }

  static (int, int) _jpegSize(Uint8List bytes) {
    if (bytes[0] != 0xff || bytes[1] != 0xd8 || bytes[bytes.length - 2] != 0xff || bytes.last != 0xd9) {
      throw const FormatException('not a JPEG');
    }
    var i = 2;
    while (i + 3 < bytes.length) {
      if (bytes[i++] != 0xff) throw const FormatException('invalid JPEG marker');
      while (i < bytes.length && bytes[i] == 0xff) {
        i++;
      }
      if (i >= bytes.length) break;
      final marker = bytes[i++];
      // Stop at SOS; all legitimate JPEG frame headers precede scan data.
      if (marker == 0xda || marker == 0xd9) break;
      if (marker == 0xd8 || marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 1 >= bytes.length) break;
      final len = (bytes[i] << 8) | bytes[i + 1];
      if (len < 2 || i + len > bytes.length) throw const FormatException('invalid JPEG segment');
      if (const {0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf}.contains(marker)) {
        if (len < 8 || bytes[i + 2] != 8) throw const FormatException('invalid JPEG frame');
        return ((bytes[i + 5] << 8) | bytes[i + 6], (bytes[i + 3] << 8) | bytes[i + 4]);
      }
      i += len;
    }
    throw const FormatException('JPEG frame missing');
  }
}

/// A bounded, ephemeral screenshot in the current owner's real browser task.
/// Nothing is persisted or fetched while obscured, scrolled away or inactive.
/// Missing frames are represented honestly, not by stale pictures.
class BrowserPreview extends StatefulWidget {
  const BrowserPreview({
    super.key,
    required this.connection,
    required this.browser,
    required this.current,
    this.aspectRatio,
  });
  final DshConnection connection;
  final BrowserState browser;
  final bool current;
  final double? aspectRatio;
  @override
  State<BrowserPreview> createState() => _BrowserPreviewState();
}

class _BrowserPreviewState extends State<BrowserPreview> with WidgetsBindingObserver {
  MemoryImage? _image;
  Timer? _timer;
  DshHttpAbort? _abort;
  ScrollPosition? _position;
  bool _routeCurrent = false, _inViewport = false, _foreground = true;
  int _generation = 0, _highestSeq = -1;
  Object? _ownerCookie;
  DateTime? _highestCapture;
  final Stopwatch _sinceRequest = Stopwatch()..start();
  bool _everRequested = false;

  bool get _eligible =>
      mounted &&
      widget.current &&
      _routeCurrent &&
      _inViewport &&
      _foreground &&
      browserTrustedConnection(widget.connection) &&
      widget.browser.previewAvailable &&
      !widget.browser.finishedView &&
      !widget.browser.ownerOnlyControl &&
      const {'agent', 'waiting_user'}.contains(widget.browser.state) &&
      widget.browser.supportsModes;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    _ownerCookie = widget.connection.cookie;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _routeCurrent = (ModalRoute.isCurrentOf(context) ?? true) && TickerMode.valuesOf(context).enabled;
    final next = Scrollable.maybeOf(context)?.position;
    if (!identical(next, _position)) {
      _position?.removeListener(_measureLater);
      _position = next;
      _position?.addListener(_measureLater);
    }
    if (!_routeCurrent) _retire();
    _measureLater();
  }

  @override
  void didUpdateWidget(covariant BrowserPreview oldWidget) {
    super.didUpdateWidget(oldWidget);
    final old = oldWidget.browser, now = widget.browser;
    final changedIdentity =
        !identical(oldWidget.connection, widget.connection) ||
        old.task != now.task ||
        old.id != now.id ||
        old.epoch != now.epoch ||
        old.mode != now.mode ||
        !identical(_ownerCookie, widget.connection.cookie);
    if (changedIdentity ||
        old.state != now.state ||
        old.readOnly != now.readOnly ||
        old.workFinished != now.workFinished ||
        old.ownerOnlyControl != now.ownerOnlyControl ||
        old.previewAvailable != now.previewAvailable ||
        old.manual != now.manual ||
        !widget.current) {
      _retire(resetSequence: changedIdentity);
      _ownerCookie = widget.connection.cookie;
    }
    if (now.seq > _highestSeq && _image != null) _retire();
    _measureLater();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (!_foreground) {
      setState(_retire);
    } else {
      _measureLater();
    }
  }

  void _measureLater() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final box = context.findRenderObject();
      var visible = false;
      if (box is RenderBox && box.attached && box.hasSize) {
        final screen = Offset.zero & MediaQuery.sizeOf(context);
        var clipped = (box.localToGlobal(Offset.zero) & box.size).intersect(screen);
        // Every nested scroll viewport must overlap; cacheExtent is not proof
        // that the item is currently visible.
        RenderObject? node = box;
        while (node != null) {
          if (node is RenderAbstractViewport && node is RenderBox && (node as RenderBox).hasSize) {
            clipped = clipped.intersect((node as RenderBox).localToGlobal(Offset.zero) & (node as RenderBox).size);
          }
          node = node.parent is RenderObject ? node.parent as RenderObject : null;
        }
        visible = clipped.width > 0 && clipped.height > 0;
      }
      if (visible != _inViewport) {
        setState(() {
          _inViewport = visible;
          if (!visible) _retire();
        });
      }
      _schedule();
    });
    // Scroll listeners occur inside frame processing; the explicitly
    // scheduled frame also covers programmatic viewport changes.
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  void _clear() {
    final old = _image;
    _image = null;
    if (old != null) unawaited(old.evict());
  }

  void _retire({bool resetSequence = false}) {
    _generation++;
    _timer?.cancel();
    _timer = null;
    _abort?.abort();
    _abort = null;
    _clear();
    if (resetSequence) {
      _highestSeq = -1;
      _highestCapture = null;
    }
  }

  void _schedule() {
    if (!_eligible || _timer != null || _abort != null) return;
    // At most one request per two seconds per visible widget. Remounting or
    // returning after scope loss may request once immediately.
    final elapsed = _sinceRequest.elapsed;
    final delay = !_everRequested || elapsed >= const Duration(seconds: 2)
        ? Duration.zero
        : const Duration(seconds: 2) - elapsed;
    _timer = Timer(delay, () {
      _timer = null;
      if (_eligible) {
        unawaited(_read());
      } else if (mounted && _image != null) {
        setState(_retire);
      }
    });
  }

  Future<void> _read() async {
    if (!_eligible || _abort != null) return;
    if (!identical(_ownerCookie, widget.connection.cookie)) {
      setState(() => _retire(resetSequence: true));
      _ownerCookie = widget.connection.cookie;
    }
    final connection = widget.connection, browser = widget.browser, cookie = connection.cookie, g = _generation;
    final abort = DshHttpAbort();
    _abort = abort;
    _everRequested = true;
    _sinceRequest.reset();
    try {
      final reply = await connection.getBoundedCancellable(
        _previewPath,
        query: {'taskId': browser.task, 'browserId': browser.id, 'epoch': '${browser.epoch}'},
        abort: abort,
        maxBytes: _maxEnvelopeBytes,
        autoUncompress: true,
        timeout: const Duration(seconds: 2),
      );
      if (!_accept(g, connection, browser, cookie)) return;
      if (reply.statusCode != 200 || reply.contentType != 'application/json') {
        setState(_clear); // 204/404/authorization/error: no verified frame
        return;
      }
      final frame = BrowserPreviewFrame.parse(jsonDecode(utf8.decode(reply.body)), browser);
      if (!_accept(g, connection, browser, cookie)) return;
      if (frame.seq < _highestSeq || (_highestCapture != null && !frame.capturedAt.isAfter(_highestCapture!))) {
        // Do not relabel a cached/replayed frame as current. A repeated
        // sequence can repeat only when the Host captured a newer frame.
        // Host and phone clocks need not agree: the authenticated endpoint
        // captures on demand; local transport timing is bounded separately.
        setState(_clear);
        return;
      }
      _highestSeq = frame.seq;
      _highestCapture = frame.capturedAt;
      setState(() {
        _clear();
        _image = MemoryImage(frame.bytes);
      });
    } catch (_) {
      if (_accept(g, connection, browser, cookie)) setState(_clear);
    } finally {
      if (identical(_abort, abort)) {
        _abort = null;
        if (mounted && (!_eligible || !identical(widget.connection.cookie, cookie))) {
          setState(() => _retire(resetSequence: !identical(widget.connection.cookie, cookie)));
        }
        _schedule();
      }
    }
  }

  bool _accept(int g, DshConnection c, BrowserState b, Object? cookie) =>
      _eligible &&
      g == _generation &&
      identical(widget.connection, c) &&
      identical(widget.connection.cookie, cookie) &&
      widget.browser.task == b.task &&
      widget.browser.id == b.id &&
      widget.browser.epoch == b.epoch &&
      widget.browser.mode == b.mode;

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _position?.removeListener(_measureLater);
    _retire();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final b = widget.browser, colors = Theme.of(context).colorScheme;
    final image = _eligible ? _image : null;
    final ratio = widget.aspectRatio ?? (b.mode == 'mobile' ? 9 / 16 : 16 / 9);
    String tr(String zh, String en) => AppLocale.isEnglish ? en : zh;
    Widget placeholder() => Center(
      child: Padding(
        padding: const EdgeInsets.all(5),
        child: FittedBox(
          fit: BoxFit.scaleDown,
          child: SizedBox(
            width: 90,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(b.mode == 'mobile' ? Icons.smartphone : Icons.language, size: 20, color: colors.onSurfaceVariant),
                const SizedBox(height: 2),
                Text(
                  tr('暂无实时预览', 'No live preview'),
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.labelSmall,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
        ),
      ),
    );
    return ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: AspectRatio(
        aspectRatio: ratio.clamp(.4, 3).toDouble(),
        child: ColoredBox(
          color: colors.surfaceContainerHighest,
          child: image == null
              ? placeholder()
              : Image(
                  image: image,
                  fit: BoxFit.contain,
                  gaplessPlayback: false,
                  semanticLabel: tr('当前浏览画面', 'Current browser frame'),
                  frameBuilder: (_, child, frame, synchronous) => synchronous || frame != null ? child : placeholder(),
                  errorBuilder: (_, _, _) => placeholder(),
                ),
        ),
      ),
    );
  }
}
