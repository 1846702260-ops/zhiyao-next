import 'package:flutter/material.dart';

import '../../state/text_selection_guard.dart';

/// 聊天里可直接长按选字/复制的纯文本：把选择状态上报给 [TextSelectionGuard]，
/// 选中期间壳层不会把横向滑动误判为拉抽屉。
class GuardedSelectableText extends StatefulWidget {
  const GuardedSelectableText(
    this.data, {
    super.key,
    this.style,
    this.textAlign,
    this.maxLines,
    this.onSelectionChanged,
  });

  final String data;
  final TextStyle? style;
  final TextAlign? textAlign;
  final int? maxLines;
  final ValueChanged<TextSelection>? onSelectionChanged;

  @override
  State<GuardedSelectableText> createState() => _GuardedSelectableTextState();
}

class _GuardedSelectableTextState extends State<GuardedSelectableText> {
  final _guard = SelectionGuardHandle();

  @override
  void dispose() {
    _guard.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SelectableText(
    widget.data,
    style: widget.style,
    textAlign: widget.textAlign,
    maxLines: widget.maxLines,
    onSelectionChanged: (selection, _) {
      _guard.update(!selection.isCollapsed && selection.start >= 0 && selection.end >= 0);
      widget.onSelectionChanged?.call(selection);
    },
  );
}
