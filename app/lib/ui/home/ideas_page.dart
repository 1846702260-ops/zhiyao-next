import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/community_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/safe_mode_state.dart' show repairDraftProvider;
import '../common/list_page_row.dart';
import '../community/community_widgets.dart' show communityPromptIcon;
import '../theme/theme.dart';

/// 点子：来自社区提示词库，点一个就把提示词放进工作输入框（不自动发送）。
class IdeasPage extends ConsumerWidget {
  const IdeasPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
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
                  child: Text(l.navIdeas, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600)),
                ),
              ],
            ),
            const SizedBox(height: 18),
            if (prompts.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 64),
                child: Center(child: Text(l.homeIdeasEmpty, style: Theme.of(context).textTheme.bodyMedium)),
              )
            else
              for (final prompt in prompts)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: GlassSurface(
                    tier: GlassTier.card,
                    borderRadius: AppShape.radiusMd,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    child: ListPageRow(
                      icon: communityPromptIcon(prompt.icon),
                      title: prompt.title,
                      subtitle: prompt.summary,
                      subtitleMaxLines: 2,
                      onTap: () {
                        ref.read(repairDraftProvider.notifier).request(prompt.prompt);
                        ref.read(homeTabProvider.notifier).select(HomeTab.chat);
                      },
                    ),
                  ),
                ),
          ],
        ),
      ),
    );
  }
}
