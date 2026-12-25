import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../feel/feel.dart';

/// Visual order. IDs are stable across releases.
enum HomeTab {
  companion,
  chat,
  feed,
  ideas,
  goals;

  String get id => name;

  HomeTab adjacent(int step) => values[(index + step) % values.length];
}

class HomeTabController extends Notifier<HomeTab> {
  @override
  HomeTab build() => HomeTab.companion;

  void select(HomeTab tab) {
    if (state == tab) return;
    state = tab;
    Feel.tick();
  }

  bool step(int direction) {
    if (direction == 0) return false;
    select(state.adjacent(direction.sign));
    return true;
  }
}

final homeTabProvider = NotifierProvider<HomeTabController, HomeTab>(HomeTabController.new);
