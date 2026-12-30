import 'package:flutter/material.dart';

/// Keep the full string in layout and semantics. Only recently appended runs
/// change colour; receiving another chunk never restarts an older run.
class MuseStreamText extends StatefulWidget {
  const MuseStreamText(this.text, {super.key, this.style});

  final String text;
  final TextStyle? style;

  @override
  State<MuseStreamText> createState() => _MuseStreamTextState();
}

class _MuseStreamTextState extends State<MuseStreamText> with SingleTickerProviderStateMixin {
  static const _fade = Duration(milliseconds: 180);
  final _runs = <({int start, Duration at})>[];
  late final _clock = createTicker(_frame);
  Duration _elapsed = Duration.zero;

  void _frame(Duration now) {
    _elapsed = now;
    _runs.removeWhere((run) => now - run.at >= _fade);
    if (_runs.isEmpty) _clock.stop();
    setState(() {});
  }

  @override
  void didUpdateWidget(MuseStreamText oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.text == oldWidget.text) return;
    // Avoid rebuilding multi-page paragraphs every frame. Never split a
    // UTF-16 pair when a transport sends a partial character.
    if (!widget.text.startsWith(oldWidget.text) ||
        widget.text.length > 4096 ||
        (oldWidget.text.isNotEmpty && (oldWidget.text.codeUnitAt(oldWidget.text.length - 1) & 0xfc00) == 0xd800)) {
      _runs.clear();
      _clock.stop();
      return;
    }
    if (!_clock.isActive) {
      _elapsed = Duration.zero;
      _clock.start();
    }
    _runs.add((start: oldWidget.text.length, at: _elapsed));
  }

  @override
  void dispose() {
    _clock.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_runs.isEmpty) return Text(widget.text, style: widget.style);
    final ink =
        widget.style?.color ?? DefaultTextStyle.of(context).style.color ?? Theme.of(context).colorScheme.onSurface;
    final now = _elapsed;
    final spans = <InlineSpan>[];
    for (var i = 0; i < _runs.length; i++) {
      final run = _runs[i];
      final end = i + 1 < _runs.length ? _runs[i + 1].start : widget.text.length;
      final t = (now - run.at).inMicroseconds / _fade.inMicroseconds;
      spans.add(
        TextSpan(
          text: widget.text.substring(run.start, end),
          style: TextStyle(color: ink.withValues(alpha: ink.a * (.24 + .76 * Curves.easeOut.transform(t)))),
        ),
      );
    }
    return Text.rich(
      TextSpan(text: widget.text.substring(0, _runs.first.start), children: spans),
      style: widget.style,
    );
  }
}
