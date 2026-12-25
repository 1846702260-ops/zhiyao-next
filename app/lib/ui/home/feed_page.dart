import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/community_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/safe_mode_state.dart' show repairDraftProvider;
import '../../state/shell_skin_state.dart';
import '../community/community_widgets.dart' show communityDate, openCommunityLink;
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// 动态：大标题、兴趣输入入口、开放式信息流（细分割线，非厚重卡片）。
/// 数据来自已有的社区源；没有内容时明确空态，不生成假动态。
class FeedPage extends ConsumerStatefulWidget {
  const FeedPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  ConsumerState<FeedPage> createState() => _FeedPageState();
}

class _FeedPageState extends ConsumerState<FeedPage> {
  final _interest = TextEditingController();

  @override
  void dispose() {
    _interest.dispose();
    super.dispose();
  }

  void _draftInterest() {
    final text = _interest.text.trim();
    if (text.isEmpty) return;
    ref.read(repairDraftProvider.notifier).request(text);
    _interest.clear();
    ref.read(homeTabProvider.notifier).select(HomeTab.chat);
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final glass = ref.watch(glassSkinProvider);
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
                if (widget.onOpenLeft != null)
                  IconButton(
                    key: const ValueKey('home-feed-menu'),
                    onPressed: widget.onOpenLeft,
                    icon: const Icon(Icons.menu),
                    tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                  ),
                Expanded(
                  child: Text(
                    l.navFeed,
                    style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            if (feed?.tagline case final tagline? when tagline.trim().isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                tagline,
                style: theme.textTheme.bodyMedium?.copyWith(color: colors.textTertiary),
              ),
            ],
            const SizedBox(height: 14),
            // 兴趣输入入口：把方向写成真实工作草稿（不自动发送，不伪造业务数据）。
            TextField(
              key: const ValueKey('home-feed-interest'),
              controller: _interest,
              textInputAction: TextInputAction.send,
              onSubmitted: (_) => _draftInterest(),
              decoration: InputDecoration(
                hintText: l.homeFeedInterestHint,
                prefixIcon: const Icon(AppIcons.search, size: 20),
                suffixIcon: IconButton(
                  key: const ValueKey('home-feed-interest-send'),
                  tooltip: l.homeFeedInterestSend,
                  icon: const Icon(AppIcons.send, size: 19),
                  onPressed: _draftInterest,
                ),
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                filled: glass,
                fillColor: glass ? theme.colorScheme.surface.withValues(alpha: 0.55) : null,
                border: OutlineInputBorder(
                  borderRadius: AppShape.radiusLg,
                  borderSide: BorderSide(color: theme.dividerColor.withValues(alpha: 0.5), width: 0.5),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: AppShape.radiusLg,
                  borderSide: BorderSide(color: theme.dividerColor.withValues(alpha: 0.5), width: 0.5),
                ),
              ),
            ),
            const SizedBox(height: 18),
            if (empty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 64),
                child: Center(child: Text(l.homeFeedEmpty, style: theme.textTheme.bodyMedium)),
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
                const SizedBox(height: 14),
              ],
              if (updates.isNotEmpty) ...[
                _Section(title: l.botsUpdates),
                for (final update in updates.take(8))
                  _Row(
                    leading: AppIcons.announcement,
                    title: update.title,
                    subtitle: update.summary,
                    trailing: communityDate(update.date),
                    onTap: update.url == null ? null : () => unawaited(openCommunityLink(context, update.url!)),
                  ),
                const SizedBox(height: 14),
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
    padding: const EdgeInsets.fromLTRB(4, 0, 4, 4),
    child: Text(
      title,
      style: Theme.of(context).textTheme.titleSmall?.copyWith(
        color: DshColors.of(context).textTertiary,
        fontWeight: FontWeight.w600,
      ),
    ),
  );
}

/// 开放式信息流的一行：左侧小图标，右侧标题/正文/时间，无外卡片，细分割线。
class _Row extends StatelessWidget {
  const _Row({required this.leading, required this.title, this.subtitle, this.trailing, this.onTap});

  final IconData leading;
  final String title;
  final String? subtitle;
  final String? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final row = Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(leading, size: 19, color: theme.colorScheme.primary),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium),
                    ),
                    if (trailing != null) ...[
                      const SizedBox(width: 8),
                      Text(trailing!, style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
                    ],
                  ],
                ),
                if (subtitle != null && subtitle!.trim().isNotEmpty) ...[
                  const SizedBox(height: 3),
                  Text(
                    subtitle!,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                  ),
                ],
              ],
            ),
          ),
          if (onTap != null) ...[
            const SizedBox(width: 6),
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Icon(AppIcons.disclosure, size: 15, color: colors.textTertiary),
            ),
          ],
        ],
      ),
    );
    return Column(
      children: [
        if (onTap == null) row else InkWell(onTap: onTap, child: row),
        Divider(height: 1, thickness: 0.5, indent: 31, color: theme.dividerColor.withValues(alpha: 0.35)),
      ],
    );
  }
}
