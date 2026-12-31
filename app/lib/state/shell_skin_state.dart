import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 壳体视觉风格，独立于明暗（[ThemeMode]）、配色与主题包：
///
/// * [classic]：经典蓝灰主题，底栏开放式（无外胶囊），选中项圆润高亮。
/// * [glass]：玻璃质感主题，悬浮半透明磨砂胶囊底栏、内部独立选中胶囊，
///   输入框与底栏分离，抽屉/顶栏/新页面走真实背景模糊与细高光边缘。
enum ShellSkin { classic, glass }

class ShellSkinController extends Notifier<ShellSkin> {
  static const _key = 'appearance.shell_skin';

  @override
  ShellSkin build() {
    _load();
    return ShellSkin.classic;
  }

  Future<void> _load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = ShellSkin.values.asNameMap()[prefs.getString(_key)];
      if (saved != null) state = saved;
    } catch (_) {
      // No preferences backend (tests): keep the classic skin.
    }
  }

  Future<void> select(ShellSkin skin) async {
    state = skin;
    try {
      await (await SharedPreferences.getInstance()).setString(_key, skin.name);
    } catch (_) {
      // Kept for this run only.
    }
  }

  Future<void> toggleGlass() => select(state == ShellSkin.glass ? ShellSkin.classic : ShellSkin.glass);
}

final shellSkinProvider = NotifierProvider<ShellSkinController, ShellSkin>(ShellSkinController.new);

/// 玻璃主题是否生效；经典主题下全部走原有页面/底栏组件。
final glassSkinProvider = Provider<bool>((ref) => ref.watch(shellSkinProvider) == ShellSkin.glass);

/// 把当前壳体风格放进 widget 树，供没有 [WidgetRef] 的纯展示组件
/// （消息气泡、输入框装饰等）同步切换；不在壳内时默认经典。
class ShellSkinScope extends InheritedWidget {
  const ShellSkinScope({super.key, required this.glass, required super.child});

  final bool glass;

  static bool glassOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<ShellSkinScope>()?.glass ?? false;

  @override
  bool updateShouldNotify(ShellSkinScope oldWidget) => oldWidget.glass != glass;
}
