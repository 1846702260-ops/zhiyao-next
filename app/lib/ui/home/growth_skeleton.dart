import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../theme/theme.dart';

/// A disconnected host is actionable. Only mask it while a connection is pending.
class GrowthUnavailable extends ConsumerWidget {
  const GrowthUnavailable({super.key, required this.tab, required this.error, required this.fallback});
  final String tab;
  final Object error;
  final Widget fallback;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (error is ZyLifeHostUnavailable && ref.watch(activeConnectionProvider).isLoading) {
      return GrowthSkeleton(tab: tab, connecting: true);
    }
    return fallback;
  }
}

class GrowthSkeleton extends StatefulWidget {
  const GrowthSkeleton({super.key, required this.tab, this.connecting = false, this.goalForm = true});
  final String tab;
  final bool connecting;
  final bool goalForm;
  @override
  State<GrowthSkeleton> createState() => _GrowthSkeletonState();
}

class _GrowthSkeletonState extends State<GrowthSkeleton> with SingleTickerProviderStateMixin {
  late final sweep = AnimationController(vsync: this, duration: const Duration(milliseconds: 1550));
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (AppMotion.reduced(context) || !TickerMode.valuesOf(context).enabled) {
      sweep.stop();
    } else if (!sweep.isAnimating) {
      sweep.repeat();
    }
  }

  @override
  void dispose() {
    sweep.dispose();
    super.dispose();
  }

  Widget bar(double height, [double fraction = 1, double radius = 7]) => FractionallySizedBox(
    widthFactor: fraction,
    child: Container(
      height: height,
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(radius)),
    ),
  );

  Widget dot(double size, {bool square = false}) =>
      SizedBox.square(dimension: size, child: bar(size, 1, square ? 4 : size));
  Widget post(int i) => Padding(
    padding: const EdgeInsets.only(bottom: 26),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        dot(38),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (final f in [0.76, 0.98, 0.9, 0.64])
                Padding(padding: const EdgeInsets.only(bottom: 6), child: bar(13, f)),
              const SizedBox(height: 6),
              if (i.isEven)
                AspectRatio(aspectRatio: 1.78, child: bar(140))
              else
                Row(
                  children: [
                    Expanded(child: bar(116)),
                    const SizedBox(width: 8),
                    Expanded(child: bar(116)),
                  ],
                ),
              const SizedBox(height: 14),
              Row(
                children: [
                  dot(16),
                  const SizedBox(width: 14),
                  dot(16),
                  const SizedBox(width: 6),
                  SizedBox(width: 50, child: bar(16)),
                  const Spacer(),
                  dot(16),
                ],
              ),
            ],
          ),
        ),
      ],
    ),
  );
  Widget line() => Padding(
    padding: const EdgeInsets.only(bottom: 18),
    child: Row(
      children: [
        dot(23, square: true),
        const SizedBox(width: 9),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [bar(12, .56), const SizedBox(height: 4), bar(10, .86)],
          ),
        ),
      ],
    ),
  );
  Widget goalRow() => Padding(
    padding: const EdgeInsets.symmetric(vertical: 12),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        dot(20, square: true),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(children: [Expanded(child: bar(16, .76)), const SizedBox(width: 8), SizedBox(width: 36, child: bar(12))]),
              const SizedBox(height: 6),
              Wrap(spacing: 6, runSpacing: 4, children: [
                for (final width in [48.0, 56.0]) SizedBox(width: width, child: bar(20, 1, 7)),
              ]),
              const SizedBox(height: 8),
              bar(12, .86),
              const SizedBox(height: 10),
              SizedBox(width: 100, child: bar(32, 1, 10)),
              const SizedBox(height: 5),
              Row(children: [
                SizedBox(width: 45, child: bar(12)),
                const Spacer(),
                for (var i = 0; i < 2; i++) ...[SizedBox(width: 44, child: bar(30, 1, 9)), const SizedBox(width: 5)],
              ]),
              const SizedBox(height: 5),
              SizedBox(width: 96, child: bar(30, 1, 9)),
            ],
          ),
        ),
      ],
    ),
  );
  Widget shimmer(Widget child) {
    final ink = Theme.of(context).colorScheme.onSurface;
    final base = ink.withValues(alpha: .14);
    return AnimatedBuilder(
      animation: sweep,
      child: child,
      builder: (context, child) => ShaderMask(
        blendMode: BlendMode.srcIn,
        shaderCallback: (bounds) {
          final x = -1.8 + sweep.value * 3.6;
          return LinearGradient(
            begin: Alignment(x - .65, 0),
            end: Alignment(x + .65, 0),
            colors: [
              base,
              ink.withValues(alpha: sweep.isAnimating ? .31 : .14),
              base,
            ],
          ).createShader(bounds);
        },
        child: child,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return Padding(
      key: ValueKey('zy-${widget.tab}-loading'),
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (widget.connecting)
            Center(
              child: Padding(padding: const EdgeInsets.only(bottom: 16), child: Text(l.remoteConnecting)),
            ),
          if (widget.tab == 'feed')
            shimmer(Column(children: List.generate(3, post)))
          else if (widget.tab == 'goals')
            shimmer(Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (widget.goalForm) ...[
                  SizedBox(width: 100, child: bar(15)),
                  const SizedBox(height: 8),
                  bar(46, 1, 16),
                  const SizedBox(height: 10),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (var i = 0; i < 5; i++) SizedBox(width: 50, child: bar(34, 1, 15)),
                  ]),
                  const SizedBox(height: 10),
                  SizedBox(width: 92, child: bar(40, 1, 18)),
                  const SizedBox(height: 18),
                ],
                for (var i = 0; i < 3; i++) ...[goalRow(), const SizedBox(height: 2), bar(1)],
              ],
            ))
          else
            shimmer(
              Column(
                children: [
                  bar(46, 1, 16),
                  const SizedBox(height: 26),
                  for (var i = 0; i < 6; i++) ...[line(), bar(70, 1, 14), const SizedBox(height: 24)],
                ],
              ),
            ),
        ],
      ),
    );
  }
}
