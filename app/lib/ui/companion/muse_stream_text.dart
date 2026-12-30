import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../common/smooth_size.dart';
import '../theme/motion.dart';

/// Lay out the whole answer immediately. Only the recent tail changes ink.
class MuseStreamText extends StatefulWidget {
  const MuseStreamText(this.text, {super.key, this.style, this.streaming = true});

  final String text;
  final TextStyle? style;
  final bool streaming;

  @override
  State<MuseStreamText> createState() => _MuseStreamTextState();
}

class _MuseStreamTextState extends State<MuseStreamText> with SingleTickerProviderStateMixin {
  final _runs = <({int start, Duration at})>[];
  late final _clock = createTicker(_frame);
  Duration _elapsed = Duration.zero;
  bool _animated = false;

  void _frame(Duration now) {
    _elapsed = now;
    _runs.removeWhere((run) => now - run.at >= AppMotion.replyFade);
    if (_runs.isEmpty) _clock.stop();
    setState(() {});
  }

  @override
  void initState() {
    super.initState();
    // Do not replay an existing long reply when it scrolls back into view.
    if (widget.streaming && widget.text.length <= 64) _append(0);
  }

  void _append(int start) {
    if (start == widget.text.length) return;
    _animated = true;
    if (!_clock.isActive) {
      _elapsed = Duration.zero;
      _clock.start();
    }
    // Short groups share ink. Cap the lead so a large packet cannot make
    // the UI fall seconds behind or overtake the preceding packet.
    final tail = widget.text.substring(start).characters;
    final groups = math.min(12, (tail.length + 2) ~/ 3);
    final step = (tail.length + groups - 1) ~/ groups;
    final base = _runs.isEmpty || _runs.last.at < _elapsed ? _elapsed : _runs.last.at;
    var i = 0;
    var offset = start;
    for (final glyph in tail) {
      if (i % step == 0) {
        final at = base + Duration(milliseconds: 21 * (i ~/ step));
        final time = at > _elapsed + const Duration(milliseconds: 230)
            ? _elapsed + const Duration(milliseconds: 230)
            : at;
        if (_runs.isEmpty || time > _runs.last.at) _runs.add((start: offset, at: time));
      }
      offset += glyph.length;
      i++;
    }
  }

  @override
  void didUpdateWidget(MuseStreamText oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.text == oldWidget.text) return;
    if ((!widget.streaming && !oldWidget.streaming) ||
        !widget.text.startsWith(oldWidget.text) ||
        widget.text.length > 4096 ||
        (oldWidget.text.isNotEmpty && (oldWidget.text.codeUnitAt(oldWidget.text.length - 1) & 0xfc00) == 0xd800)) {
      if (_runs.isNotEmpty) {
        _runs.clear();
        _clock.stop();
      }
      return;
    }
    _append(oldWidget.text.length);
  }

  @override
  void dispose() {
    if (_animated) _clock.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_animated || AppMotion.reduced(context)) return Text(widget.text, style: widget.style);
    return SmoothSize(
      duration: AppMotion.replyLine,
      alignment: AlignmentDirectional.topStart,
      curve: Curves.easeOut,
      child: _runs.isEmpty ? Text(widget.text, style: widget.style) : _fading(context),
    );
  }

  Widget _fading(BuildContext context) {
    final ink =
        widget.style?.color ?? DefaultTextStyle.of(context).style.color ?? Theme.of(context).colorScheme.onSurface;
    final spans = <InlineSpan>[];
    for (var i = 0; i < _runs.length; i++) {
      final run = _runs[i];
      final end = i + 1 < _runs.length ? _runs[i + 1].start : widget.text.length;
      final t = ((_elapsed - run.at).inMicroseconds / AppMotion.replyFade.inMicroseconds).clamp(0.0, 1.0);
      spans.add(
        TextSpan(
          text: widget.text.substring(run.start, end),
          style: TextStyle(color: ink.withValues(alpha: ink.a * Curves.easeInOut.transform(t))),
        ),
      );
    }
    return Text.rich(
      TextSpan(text: widget.text.substring(0, _runs.first.start), children: spans),
      style: widget.style,
    );
  }
}
