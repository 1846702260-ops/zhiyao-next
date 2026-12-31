// 全局文本选择状态：任一处可复制文本处于选中状态时，壳层的抽屉/侧栏
// 拖拽手势必须让位，不能在选字、拖选择手柄或调整选区时被误判成开抽屉。

abstract final class TextSelectionGuard {
  static int _active = 0;

  /// 是否有一处或多处文本正在被选择。
  static bool get active => _active > 0;

  /// 测试隔离用：清空计数（widget 树销毁时各句柄也会归还）。
  static void reset() => _active = 0;

  static void _acquire() => _active++;

  static void _release() {
    if (_active > 0) _active--;
  }
}

/// 单个可选中文本组件的上报句柄：把「开始/结束选择」折算成全局计数，
/// 重复调用与销毁时都会安全回落，不会泄漏计数。
class SelectionGuardHandle {
  bool _held = false;

  void update(bool selecting) {
    if (selecting == _held) return;
    _held = selecting;
    if (selecting) {
      TextSelectionGuard._acquire();
    } else {
      TextSelectionGuard._release();
    }
  }

  void dispose() => update(false);
}
