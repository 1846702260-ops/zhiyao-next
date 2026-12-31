import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../desktop/platform.dart' show isDesktop;
import '../../pets/pet_page_pet.dart';
import '../../pets/pet_prefs.dart';
import '../../pets/pet_signals.dart';
import '../common/header_action.dart';
import '../pets/pet_perch.dart';
import '../pets/pet_sprite.dart';
import '../pets/pet_stage.dart';

/// Reserve the same height across tabs even when Chat and Work use different packs.
class HomeHeader extends InheritedWidget {
  const HomeHeader({super.key, required this.height, this.bottomOverlap = 0, required super.child});

  final double height;
  final double bottomOverlap;

  static double overlapOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<HomeHeader>()?.bottomOverlap ?? 0;

  static double of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<HomeHeader>()?.height ?? 56;

  static double measure(BuildContext context, WidgetRef ref) {
    final prefs = ref.watch(petPrefsProvider);
    final scaler = MediaQuery.textScalerOf(context);
    var height = math.max(56.0, scaler.scale(15) * 1.3 + scaler.scale(11) * 1.25 + 20);
    for (final page in [petPageChat, petPageWork]) {
      final pack = ref.watch(petPagePackProvider(page));
      if (pack != null && prefs.enabled) {
        final scale = petScale(
          pack,
          prefs.size,
          MediaQuery.devicePixelRatioOf(context),
          customHeight: prefs.customHeight,
        );
        height = math.max(height, (pack.baseline - pack.contentBox.top) * scale + 8);
      }
    }
    return height;
  }

  @override
  bool updateShouldNotify(HomeHeader oldWidget) =>
      oldWidget.height != height || oldWidget.bottomOverlap != bottomOverlap;
}

/// The native Work toolbar already paints its own safe inset and actions.
class WorkPetStage extends StatelessWidget {
  const WorkPetStage({super.key, required this.child, required this.sessionId});
  final Widget child;
  final String? sessionId;

  @override
  Widget build(BuildContext context) => PetStage(
    sessionId: sessionId,
    page: petPageWork,
    child: Stack(
      fit: StackFit.expand,
      children: [
        child,
        Positioned(
          top: MediaQuery.paddingOf(context).top + HomeHeader.of(context) - 4,
          left: 0,
          right: 0,
          child: const PetPerch(kind: PerchKind.header, child: SizedBox(height: 1)),
        ),
      ],
    ),
  );
}

/// Pinned bar inside a SafeArea. The center stays clear for the pet.
class HomePetBar extends StatelessWidget {
  const HomePetBar({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => SizedBox(
    height: HomeHeader.of(context),
    child: Stack(
      fit: StackFit.expand,
      children: [
        LayoutBuilder(
          builder: (context, constraints) => Padding(
            padding: EdgeInsets.symmetric(horizontal: HeaderAction.inset(constraints.maxWidth, isDesktop)),
            child: BackdropGroup(child: child),
          ),
        ),
        const Positioned(
          bottom: 3,
          left: 0,
          right: 0,
          child: PetPerch(kind: PerchKind.header, child: SizedBox(height: 1)),
        ),
      ],
    ),
  );
}
