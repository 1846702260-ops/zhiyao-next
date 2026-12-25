import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/chat_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/safe_mode_state.dart' show repairDraftProvider;
import '../../state/sessions_state.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// 目标：大标题、追踪区（状态标识、勾选框、目标标题、进展摘要、更多菜单）
/// 与创建目标分类。读取当前工作会话的真实 goal projection；没有会话/目标时
/// 给出明确空态，不生成假目标。
class GoalsPage extends ConsumerWidget {
  const GoalsPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final theme = Theme.of(context);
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
                  child: Text(
                    l.navGoals,
                    style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 18),
            if (sessionId == null) _empty(context, ref, l) else _GoalView(sessionId: sessionId),
            const SizedBox(height: 22),
            _CreateGoal(ref: ref),
          ],
        ),
      ),
    );
  }

  Widget _empty(BuildContext context, WidgetRef ref, L10n l) {
    final colors = DshColors.of(context);
    return Padding(
      key: const ValueKey('home-goals-empty'),
      padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 12),
      child: Column(
        children: [
          Text(l.homeGoalsEmpty, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          Text(
            l.homeGoalsHint,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.textTertiary),
          ),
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
    final theme = Theme.of(context);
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
    final done = g.phase == GoalPhase.complete;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: Icon(done ? AppIcons.checkboxOn : AppIcons.checkboxOff, size: 20, color: colors.textTertiary),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: SelectableText(
                g.objective,
                key: const ValueKey('home-goal-objective'),
                style: theme.textTheme.bodyLarge,
              ),
            ),
            PopupMenuButton<String>(
              key: const ValueKey('home-goals-more'),
              tooltip: l.homeGoalsMore,
              icon: Icon(AppIcons.more, size: 20, color: colors.textTertiary),
              onSelected: (_) => ref.read(homeTabProvider.notifier).select(HomeTab.chat),
              itemBuilder: (context) => [
                PopupMenuItem(
                  key: const ValueKey('home-goals-open-in-work'),
                  value: 'work',
                  child: Text(l.homeGoalsOpenInWork),
                ),
              ],
            ),
          ],
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            Icon(AppIcons.goal, size: 16, color: theme.colorScheme.primary),
            const SizedBox(width: 6),
            Text(phase, style: theme.textTheme.labelMedium?.copyWith(color: theme.colorScheme.primary)),
            const Spacer(),
            Text(
              g.maxGoalRounds > 0
                  ? l.chatGoalRoundLimit(goal.roundsStarted, g.maxGoalRounds)
                  : l.chatGoalRound(goal.roundsStarted),
              style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
            ),
          ],
        ),
        if (g.blockedReason case final blocked?) ...[
          const SizedBox(height: 8),
          Text(blocked.message, style: theme.textTheme.bodySmall?.copyWith(color: colors.warning)),
        ],
        const SizedBox(height: 10),
        Divider(height: 1, thickness: 0.5, color: theme.dividerColor.withValues(alpha: 0.35)),
      ],
    );
  }
}

/// 创建目标分类：把 `/goal <分类>：` 写进工作草稿并切到工作页（真实入口，不自动发送）。
class _CreateGoal extends StatelessWidget {
  const _CreateGoal({required this.ref});

  final WidgetRef ref;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final cats = [
      (l.homeGoalCatStudy, 'home-goal-cat-study'),
      (l.homeGoalCatWork, 'home-goal-cat-work'),
      (l.homeGoalCatHealth, 'home-goal-cat-health'),
      (l.homeGoalCatFinance, 'home-goal-cat-finance'),
      (l.homeGoalCatCustom, 'home-goal-cat-custom'),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          l.homeGoalsCreate,
          style: theme.textTheme.titleSmall?.copyWith(color: colors.textTertiary, fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 10),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final (label, key) in cats)
              ActionChip(
                key: ValueKey(key),
                label: Text(label),
                onPressed: () {
                  ref.read(repairDraftProvider.notifier).request('/goal $label：');
                  ref.read(homeTabProvider.notifier).select(HomeTab.chat);
                },
              ),
          ],
        ),
      ],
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
      padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 12),
      child: Column(
        children: [
          Text(l.homeGoalsEmpty, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          Text(
            l.homeGoalsHint,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.textTertiary),
          ),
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
