import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/chat_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/sessions_state.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// 目标：当前工作会话的真实 goal projection；没有会话/目标时给出明确空态。
class GoalsPage extends ConsumerWidget {
  const GoalsPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final sessionId = ref.watch(currentSessionProvider);
    return Scaffold(
      key: const ValueKey('home-goals-page'),
      backgroundColor: Colors.transparent,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 24),
          children: [
            Row(
              children: [
                if (onOpenLeft != null)
                  IconButton(
                    key: const ValueKey('home-goals-menu'),
                    onPressed: onOpenLeft,
                    icon: const Icon(Icons.menu),
                    tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                  ),
                Expanded(
                  child: Text(l.navGoals, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600)),
                ),
              ],
            ),
            const SizedBox(height: 18),
            if (sessionId == null)
              _empty(context, ref, l)
            else
              _GoalView(sessionId: sessionId),
          ],
        ),
      ),
    );
  }

  Widget _empty(BuildContext context, WidgetRef ref, L10n l) {
    final colors = DshColors.of(context);
    return Padding(
      key: const ValueKey('home-goals-empty'),
      padding: const EdgeInsets.symmetric(vertical: 56, horizontal: 12),
      child: Column(
        children: [
          Text(l.homeGoalsEmpty, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          Text(l.homeGoalsHint, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
          const SizedBox(height: 18),
          OutlinedButton.icon(
            key: const ValueKey('home-goals-open-work'),
            onPressed: () => ref.read(homeTabProvider.notifier).select(HomeTab.chat),
            icon: const Icon(AppIcons.newChat, size: 18),
            label: Text(l.homeGoalsOpenWork),
          ),
        ],
      ),
    );
  }
}

class _GoalView extends ConsumerWidget {
  const _GoalView({required this.sessionId});

  final String sessionId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final goal = ref.watch(chatProvider(sessionId).select((s) => s.goal));
    if (goal == null) {
      return ExportableGoalsEmpty(
        l: l,
        onOpen: () => ref.read(homeTabProvider.notifier).select(HomeTab.chat),
      );
    }
    final g = goal.goal;
    final colors = DshColors.of(context);
    final phase = switch (g.phase) {
      GoalPhase.active => l.homeGoalsActive,
      GoalPhase.paused => l.homeGoalsPaused,
      GoalPhase.blocked => l.homeGoalsBlocked,
      GoalPhase.complete => l.homeGoalsComplete,
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: GlassSurface(
        tier: GlassTier.card,
        borderRadius: AppShape.radiusLg,
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(AppIcons.goal, size: 18),
                const SizedBox(width: 8),
                Text(phase, style: Theme.of(context).textTheme.titleSmall),
                const Spacer(),
                Text(
                  g.maxGoalRounds > 0
                      ? l.chatGoalRoundLimit(goal.roundsStarted, g.maxGoalRounds)
                      : l.chatGoalRound(goal.roundsStarted),
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                ),
              ],
            ),
            const SizedBox(height: 12),
            SelectableText(g.objective, key: const ValueKey('home-goal-objective'), style: Theme.of(context).textTheme.bodyMedium),
            if (g.blockedReason case final blocked?) ...[
              const SizedBox(height: 10),
              Text(blocked.message, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.warning)),
            ],
          ],
        ),
      ),
    );
  }
}

class ExportableGoalsEmpty extends StatelessWidget {
  const ExportableGoalsEmpty({super.key, required this.l, required this.onOpen});

  final L10n l;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final colors = DshColors.of(context);
    return Padding(
      key: const ValueKey('home-goals-empty'),
      padding: const EdgeInsets.symmetric(vertical: 56, horizontal: 12),
      child: Column(
        children: [
          Text(l.homeGoalsEmpty, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          Text(l.homeGoalsHint, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
          const SizedBox(height: 18),
          OutlinedButton.icon(
            key: const ValueKey('home-goals-open-work'),
            onPressed: onOpen,
            icon: Icon(AppIcons.newChat, size: 18),
            label: Text(l.homeGoalsOpenWork),
          ),
        ],
      ),
    );
  }
}
