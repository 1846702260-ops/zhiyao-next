// 首页的三页：总览 / 对话 / 陪聊。
//
// 对话永远是中间那张，也是默认：这一层只记「现在看哪一页」，不碰会话、草稿、
// 连接或主机。切页只换 IndexedStack 的下标，三页都留在树上，所以草稿、滚动
// 位置和进行中的回复原样保留。
//
// 手势只切**相邻**页（总览→对话→陪聊），到头不循环；抽屉打开时不切。

import 'package:flutter_riverpod/flutter_riverpod.dart';

/// 首页的三页，顺序即左右顺序。
enum HomeTab {
  overview,
  chat,
  companion;

  /// 抽屉与总览里的短名。
  String get id => name;

  /// 相邻页：[-1] 上一页、[+1] 下一页，到头返回 null（不循环）。
  HomeTab? adjacent(int step) {
    final next = index + step;
    if (next < 0 || next >= HomeTab.values.length) return null;
    return HomeTab.values[next];
  }
}

class HomeTabController extends Notifier<HomeTab> {
  @override
  HomeTab build() => HomeTab.chat;

  /// 直接选一页（抽屉里的入口、总览里的卡片）。
  void select(HomeTab tab) {
    if (state == tab) return;
    state = tab;
  }

  /// 横向滑动：只走一步，到头不动。
  bool step(int direction) {
    final next = state.adjacent(direction.sign);
    if (next == null) return false;
    state = next;
    return true;
  }
}

final homeTabProvider = NotifierProvider<HomeTabController, HomeTab>(HomeTabController.new);
