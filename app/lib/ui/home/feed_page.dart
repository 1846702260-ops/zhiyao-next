import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/community_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/safe_mode_state.dart' show repairDraftProvider;
import '../common/list_page_row.dart';
import '../community/community_widgets.dart' show communityDate, openCommunityLink;
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// 动态：更新、精选插件与玩法提示，数据来自已有的社区源，没有内容时明确空态。
class FeedPage extends ConsumerWidget {
  const FeedPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final feed = ref.watch(communityProvider).value?.feed;
    final updates = (feed?.updates.toList() ?? <CommunityUpdate>[])..sort((a, b) => b.date.compareTo(a.date));
    final plugins = feed?.plugins ?? const <CommunityPlugin>[];
    final prompts = feed?.prompts ?? const <CommunityPrompt>[];
    final empty = updates.isEmpty && plugins.isEmpty && prompts.isEmpty;
    return Scaffold(
      key: const ValueKey('home-feed-page'),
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
                    key: const ValueKey('home-feed-menu'),
                    onPressed: onOpenLeft,
                    icon: const Icon(Icons.menu),
                    tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                  ),
                Expanded(
                  child: Text(l.navFeed, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600)),
                ),
              ],
            ),
            if (feed?.tagline case final tagline? when tagline.trim().isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(tagline, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: DshColors.of(context).textTertiary)),
            ],
            const SizedBox(height: 18),
            if (empty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 64),
                child: Center(child: Text(l.homeFeedEmpty, style: Theme.of(context).textTheme.bodyMedium)),
              )
            else ...[
              if (plugins.isNotEmpty) ...[
                _Section(title: l.botsFeaturedPlugins),
                for (final plugin in plugins.take(6))
                  _Row(
                    leading: AppIcons.plugin,
                    title: plugin.name,
                    subtitle: plugin.note,
                  ),
                const SizedBox(height: 16),
              ],
              if (updates.isNotEmpty) ...[
                _Section(title: l.botsUpdates),
                for (final update in updates.take(8))
                  ListPageRow(
                    title: update.title,
                    subtitle: update.summary,
                    subtitleMaxLines: 2,
                    meta: communityDate(update.date),
                    chevron: false,
                    onTap: update.url == null ? null : () => unawaited(openCommunityLink(context, update.url!)),
                  ),
                const SizedBox(height: 16),
              ],
              if (prompts.isNotEmpty) ...[
                _Section(title: l.botsPromptIdeas),
                for (final prompt in prompts.take(6))
                  _Row(
                    leading: AppIcons.tip,
                    title: prompt.title,
                    subtitle: prompt.summary,
                    onTap: () {
                      ref.read(repairDraftProvider.notifier).request(prompt.prompt);
                      ref.read(homeTabProvider.notifier).select(HomeTab.chat);
                    },
                  ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
    child: Text(
      title,
      style: Theme.of(context).textTheme.titleSmall?.copyWith(color: DshColors.of(context).textTertiary, fontWeight: FontWeight.w600),
    ),
  );
}

class _Row extends StatelessWidget {
  const _Row({required this.leading, required this.title, this.subtitle, this.onTap});

  final IconData leading;
  final String title;
  final String? subtitle;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = DshColors.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: GlassSurface(
        tier: GlassTier.card,
        borderRadius: AppShape.radiusMd,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        child: InkWell(
          onTap: onTap,
          child: Row(
            children: [
              Icon(leading, size: 20, color: Theme.of(context).colorScheme.primary),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodyMedium),
                    if (subtitle != null && subtitle!.trim().isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(subtitle!, maxLines: 2, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
                    ],
                  ],
                ),
              ),
              if (onTap != null) Icon(AppIcons.disclosure, size: 16, color: colors.textTertiary),
            ],
          ),
        ),
      ),
    );
  }
}
