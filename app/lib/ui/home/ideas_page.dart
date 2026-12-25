import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/community_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/safe_mode_state.dart' show repairDraftProvider;
import '../community/community_widgets.dart' show communityPromptIcon;
import '../theme/theme.dart';

/// 点子：大标题 + 图标/标题/灰色描述的开放式列表（细分割线，非厚重卡片）。
/// 数据来自社区提示词库；点一条把提示词放进工作输入框（不自动发送）。
/// 讨论/采纳/转目标/暂存尚无真实后端，不放假按钮，只给出说明。
class IdeasPage extends ConsumerWidget {
  const IdeasPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final prompts = ref.watch(communityProvider).value?.feed.prompts ?? const <CommunityPrompt>[];
    return Scaffold(
      key: const ValueKey('home-ideas-page'),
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
                    key: const ValueKey('home-ideas-menu'),
                    onPressed: onOpenLeft,
                    icon: const Icon(Icons.menu),
                    tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                  ),
                Expanded(
                  child: Text(
                    l.navIdeas,
                    style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            if (prompts.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 64),
                child: Center(child: Text(l.homeIdeasEmpty, style: theme.textTheme.bodyMedium)),
              )
            else
              for (final prompt in prompts)
                Column(
                  children: [
                    InkWell(
                      onTap: () {
                        ref.read(repairDraftProvider.notifier).request(prompt.prompt);
                        ref.read(homeTabProvider.notifier).select(HomeTab.chat);
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Padding(
                              padding: const EdgeInsets.only(top: 1),
                              child: Icon(
                                communityPromptIcon(prompt.icon),
                                size: 20,
                                color: theme.colorScheme.primary,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(prompt.title, style: theme.textTheme.bodyMedium),
                                  if (prompt.summary?.trim().isNotEmpty ?? false) ...[
                                    const SizedBox(height: 3),
                                    Text(
                                      prompt.summary!,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    Divider(height: 1, thickness: 0.5, color: theme.dividerColor.withValues(alpha: 0.35)),
                  ],
                ),
            if (prompts.isNotEmpty) ...[
              const SizedBox(height: 14),
              Text(l.homeIdeasNote, style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
            ],
          ],
        ),
      ),
    );
  }
}
