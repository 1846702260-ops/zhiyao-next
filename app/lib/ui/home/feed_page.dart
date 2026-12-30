import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import 'growth_chat.dart';
import '../../state/work_session_source_state.dart';
import 'feed_source_art.dart';
import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../community/community_widgets.dart' show communityDate, openCommunityLink;
import '../theme/theme.dart';
import 'growth_skeleton.dart';
import 'feed_settings.dart';
import 'growth_budget_preflight.dart';
import 'zy_growth_widgets.dart';

/// 动态：大标题 + 探索指令 + 手动触发探索 + 开放式列表（细分割线）。
/// 数据来自宿主 `/dsh-go/v1/zy`，没有内容时按服务状态给出真实空态，不生成假动态。
class FeedPage extends ConsumerStatefulWidget {
  const FeedPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  ConsumerState<FeedPage> createState() => _FeedPageState();
}

class _FeedPageState extends ConsumerState<FeedPage> {
  final _instruction = TextEditingController();
  final _busyItems = <String>{};
  int? _instructionVersion;
  bool _instructionDirty = false;
  String? _syncScheduledFor;
  bool _savingInstruction = false;
  bool _exploring = false;

  @override
  void dispose() {
    _instruction.dispose();
    super.dispose();
  }

  void _scheduleInstructionSync(ZyFeedInstruction? instruction) {
    if (instruction == null || _instructionDirty) return;
    if (_instructionVersion == instruction.version && _instruction.text == instruction.text) return;
    final stamp = '${instruction.version}:${instruction.text}';
    if (_syncScheduledFor == stamp) return;
    _syncScheduledFor = stamp;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _instructionDirty) return;
      if (_instruction.text != instruction.text) _instruction.text = instruction.text;
      _instructionVersion = instruction.version;
    });
  }

  Future<void> _retry() async {
    ref.invalidate(zyLifeCatalogProvider);
    ref.invalidate(zyFeedInstructionProvider);
    ref.invalidate(zyFeedProvider);
    try {
      await ref.read(zyFeedProvider.future);
    } catch (_) {
      // Displayed through the provider's error state.
    }
  }

  Future<void> _refresh() async {
    ref.invalidate(zyFeedInstructionProvider);
    await ref.read(zyFeedProvider.notifier).refresh();
  }

  Future<void> _saveInstruction() async {
    if (_savingInstruction) return;
    final text = _instruction.text.trim();
    setState(() => _savingInstruction = true);
    try {
      final saved = await ref
          .read(zyLifeActionsProvider)
          .saveFeedInstruction(text, expectedVersion: _instructionVersion);
      if (!mounted) return;
      _instructionDirty = false;
      _instructionVersion = saved.version;
      showZySnack(context, context.l10n.zyFeedInstructionSaved);
    } on ZyLifeException catch (error) {
      if (!mounted) return;
      if (error.conflict) {
        _instructionDirty = false;
        ref.invalidate(zyFeedInstructionProvider);
        showZySnack(context, context.l10n.zyFeedInstructionConflict);
      } else {
        showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
      }
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _savingInstruction = false);
    }
  }

  Future<void> _explore() async {
    if (_exploring) return;
    setState(() => _exploring = true);
    final api = ref.read(zyLifeApiProvider);
    try {
      final result = await ref
          .read(zyLifeActionsProvider)
          .exploreFeed(
            confirm: (scope) async {
              if (!mounted) return false;
              return await showDialog<bool>(
                    context: context,
                    builder: (ctx) => AlertDialog(
                      title: const Text('仅授权本次探索？'),
                      content: Text(
                        "${scope['provider']} / ${scope['model']} · ${scope['reasoningEffort'] ?? '默认档位'}\n${scope['costClass'] == 'unknown' ? '费率未知，可能产生费用' : '计量模型，可能产生费用'}。最多调用 3 次，只使用已批准额度，不追加额度。",
                      ),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
                        TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('仅本次允许')),
                      ],
                    ),
                  ) ??
                  false;
            },
          );
      if (!mounted) return;
      final newCount = result.run.zeroOutputReason != null && result.run.produced == 0
          ? 0
          : (result.items.isNotEmpty ? result.items.length : result.run.produced);
      final updated = result.run.updated;
      final l = context.l10n;
      final message = switch ((newCount, updated)) {
        (> 0, > 0) => l.zyFeedExploreMixed(newCount, updated),
        (_, > 0) => l.zyFeedExploreUpdated(updated),
        (> 0, _) => l.zyFeedExploreDone(newCount),
        _ => zyZeroOutputMessage(context, result.run.zeroOutputReason) ?? l.zyFeedExploreEmpty,
      };
      showZySnack(context, message);
    } on ZyLifeException catch (error) {
      if (!mounted) return;
      final l = context.l10n;
      final preflight = GrowthBudgetPreflight.fromJson(error.details?['budgetPreflight']);
      final denial = preflight?.denialLabel(Localizations.localeOf(context).languageCode == 'zh');
      final rawReason=error.details?['zeroOutputReason'] ?? error.details?['reason'];
      final zeroReason = error.code=='zy/explore-failed' && rawReason is String
          ? zyZeroOutputMessage(context,rawReason,unknownAsUnverified:false) : null;
      if (denial != null) {
        showZySnack(context, denial);
      } else if (zeroReason != null) {
        showZySnack(context, l.zyFeedExploreFailed(zeroReason));
      } else if (error.code == 'zy/conflict' && (error.details?['status'] != null || error.message.contains('正在运行'))) {
        showZySnack(context, l.zyFeedExploreBusy);
      } else if ([
        'zy/model-not-configured',
        'zy/model-unavailable',
        'zy/model-purpose-not-authorized',
        'zy/model-budget-exhausted',
      ].contains(error.code)) {
        final message = switch (error.code) {
          'zy/model-not-configured' => '请先设置独立后台模型',
          'zy/model-unavailable' => '后台模型不可用，请检查配置',
          'zy/model-purpose-not-authorized' => '后台用途授权未生效，请核对模型、档位及剩余次数',
          _ => '今日探索额度不足，实际所需次数请查看模型调用预检',
        };
        ScaffoldMessenger.of(context)
          ..removeCurrentSnackBar()
          ..showSnackBar(
            SnackBar(
              content: Text(message),
              action: identical(api, ref.read(zyLifeApiProvider))
                  ? SnackBarAction(
                      label: '去设置',
                      onPressed: () {
                        if (mounted && identical(api, ref.read(zyLifeApiProvider))) {
                          openGrowthSettings(context, api);
                        }
                      },
                    )
                  : null,
            ),
          );
      } else if (error.code.startsWith('zy/model-') ||
          error.conflict ||
          ['zy/running', 'zy/not-received', 'zy/declined', 'zy/recovery'].contains(error.code)) {
        showZySnack(context, error.message);
      } else if (error.code == 'zy/explore-failed' || error.status == 502) {
        showZySnack(context, l.zyFeedExploreFailed(error.message));
      } else {
        showZySnack(context, l.zyActionFailed(zyActionErrorMessage(context, error)));
      }
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _exploring = false);
    }
  }

  Future<void> _requestBrowser(ZyFeedItem item) async {
    final url = Uri.tryParse(item.sourceUrl ?? '');
    if (url == null || url.scheme != 'https' || !item.needsBrowser) return;
    final (:host, :chatId, :current) = await growthChat(ref);
    if (!current()) return;
    ref
        .read(museChatOpenProvider.notifier)
        .open(MuseChatOpenRequest(hostKey: host, chatSessionId: chatId, browserSource: url));
    ref.read(homeTabProvider.notifier).select(HomeTab.companion);
  }

  Future<void> _discuss(ZyFeedItem item) async {
    final (:host, :chatId, :current) = await growthChat(ref);
    final key = await ref.read(zyLifeApiProvider).discuss(item.id, chatId, eventVersion: item.eventVersion);
    if (!current()) return;
    ref.invalidate(zyFeedProvider);
    ref
        .read(museChatOpenProvider.notifier)
        .open(MuseChatOpenRequest(hostKey: host, chatSessionId: chatId, discussionKey: key));
    ref.read(homeTabProvider.notifier).select(HomeTab.companion);
  }

  Future<void> _itemAction(String key, Future<void> Function() action, {String? done}) async {
    if (_busyItems.contains(key)) return;
    setState(() => _busyItems.add(key));
    try {
      await action();
      if (!mounted) return;
      if (done != null) showZySnack(context, done);
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busyItems.remove(key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final palette = theme.colorScheme;
    final feedAsync = zyLifeVisibleList(ref.watch(zyFeedProvider), ref.watch(activeHostProvider));
    final instruction = ref.watch(zyFeedInstructionProvider);
    _scheduleInstructionSync(instruction.value);
    final unavailable = feedAsync.hasError && !feedAsync.hasValue;
    final actions = ref.read(zyLifeActionsProvider);

    return GrowthFrame(
      tab: 'feed',
      title: l.navFeed,
      onOpenLeft: widget.onOpenLeft,
      busy: feedAsync.isLoading && feedAsync.hasValue,
      onRefresh: _refresh,
      onOpenSettings: () => openGrowthSettings(context, ref.read(zyLifeApiProvider)),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            if (feedAsync.isLoading && !feedAsync.hasValue)
              const GrowthSkeleton(tab: 'feed')
            else if (unavailable)
              GrowthUnavailable(
                tab: 'feed',
                error: feedAsync.error!,
                fallback: ZyLifeErrorView(error: feedAsync.error!, onRetry: _retry),
              )
            else ...[
              Row(
                children: [
                  Expanded(
                    child: Text(
                      Localizations.localeOf(context).languageCode == 'zh' ? '为你发现' : 'Discover',
                      style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                    ),
                  ),
                  FilledButton.icon(
                    style: FilledButton.styleFrom(
                      shape: const StadiumBorder(),
                      minimumSize: const Size(0, 38),
                      padding: const EdgeInsets.symmetric(horizontal: 15),
                      textStyle: theme.textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w600),
                    ),
                    key: const ValueKey('home-feed-explore'),
                    onPressed: _exploring ? null : _explore,
                    icon: _exploring
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.auto_awesome_outlined, size: 18),
                    label: Text(_exploring ? l.zyFeedExploring : l.zyFeedExplore),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              if (instruction.hasValue) ...[
                TextField(
                  key: const ValueKey('home-feed-interest'),
                  controller: _instruction,
                  onChanged: (_) {
                    if (!_instructionDirty) setState(() => _instructionDirty = true);
                  },
                  minLines: 1,
                  maxLines: 3,
                  style: theme.textTheme.bodyMedium?.copyWith(height: 1.45),
                  enabled: !_savingInstruction && !_exploring,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _saveInstruction(),
                  decoration: InputDecoration(
                    hintText: l.homeFeedInterestHint,
                    prefixIcon: const Icon(Icons.tune_rounded, size: 20),
                    suffixIcon: IconButton(
                      key: const ValueKey('home-feed-interest-send'),
                      tooltip: l.zySave,
                      icon: _savingInstruction
                          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.check_circle_outline_rounded, size: 22),
                      onPressed: _savingInstruction ? null : _saveInstruction,
                    ),
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                    filled: true,
                    fillColor: palette.surfaceContainerHighest.withValues(alpha: .45),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(24),
                      borderSide: BorderSide.none,
                    ),
                  ),
                ),
                if (_instructionDirty || instruction.value?.text.isEmpty == true)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Text(instruction.value?.note ?? l.zyFeedInstructionNote, style: theme.textTheme.bodySmall),
                  ),
              ] else if (instruction.hasError) ...[
                Text(
                  l.zyLoadFailedHint(zyActionErrorMessage(context, instruction.error!)),
                  style: theme.textTheme.bodySmall?.copyWith(color: DshColors.of(context).textTertiary),
                ),
              ],
              const SizedBox(height: 4),
              ZyLifeListBody<ZyFeedItem>(
                async: feedAsync,
                onRetry: _retry,
                loadingKey: const ValueKey('zy-feed-loading'),
                emptyKey: const ValueKey('zy-feed-empty'),
                emptyTitle: l.zyFeedEmpty,
                emptyHint: l.zyFeedEmptyHint,
                onLoadMore: () => ref.read(zyFeedProvider.notifier).loadMore(),
                itemBuilder: (context, items) => [
                  for (final item in items)
                    _FeedRow(
                      key: ValueKey((item.id, item.eventVersion)),
                      lead: identical(item, items.first),
                      item: item,
                      busy: _busyItems.contains(item.id),
                      onOpenSource: item.sourceUrl == null
                          ? null
                          : () => _itemAction(item.id, () async {
                              final api = ref.read(zyLifeApiProvider);
                              if (await openCommunityLink(context, item.sourceUrl!) &&
                                  mounted &&
                                  !item.read &&
                                  identical(api, ref.read(zyLifeApiProvider))) {
                                await actions.setFeedFeedback(item.id, 'read', eventVersion: item.eventVersion);
                              }
                            }),
                      onBrowser: () => _itemAction(item.id, () => _requestBrowser(item)),
                      onDiscuss: () => _itemAction(item.id, () => _discuss(item)),
                      onLike: () => _itemAction(
                        item.id,
                        () => actions.setFeedFeedback(item.id, 'like', eventVersion: item.eventVersion),
                      ),
                      onDislike: () => _itemAction(
                        item.id,
                        () => actions.setFeedFeedback(item.id, 'dislike', eventVersion: item.eventVersion),
                      ),
                      onToIdea: item.linkedIdeaId != null
                          ? null
                          : () => _itemAction(item.id, () => actions.feedToIdea(item.id), done: l.zyFeedToIdeaDone),
                    ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _FeedRow extends StatefulWidget {
  const _FeedRow({
    super.key,
    required this.lead,
    required this.item,
    required this.busy,
    required this.onOpenSource,
    required this.onDiscuss,
    required this.onBrowser,
    required this.onLike,
    required this.onDislike,
    required this.onToIdea,
  });

  final bool lead;
  final ZyFeedItem item;
  final bool busy;
  final VoidCallback? onOpenSource;
  final VoidCallback onDiscuss;
  final VoidCallback onBrowser;
  final VoidCallback onLike;
  final VoidCallback onDislike;
  final VoidCallback? onToIdea;

  @override
  State<_FeedRow> createState() => _FeedRowState();
}

class _FeedRowState extends State<_FeedRow> {
  bool expanded = false;

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final l = context.l10n;
    final theme = Theme.of(context);
    final type = theme.textTheme;
    final colors = theme.colorScheme;
    final muted = colors.onSurfaceVariant;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final date = (item.createdAt ?? item.publishedAt)?.toLocal();
    final liked = item.feedback == 'like';
    final disliked = item.feedback == 'dislike';
    final canOpenSource = widget.onOpenSource != null && _httpsUri(item.sourceUrl);
    final (statusIcon, tone) = switch (item.verification) {
      'verified' => (
        Icons.verified_rounded,
        theme.brightness == Brightness.dark ? const Color(0xff74dcc6) : const Color(0xff067963),
      ),
      'corrected' => (Icons.history_rounded, DshColors.of(context).warning),
      'rumor' => (Icons.warning_amber_rounded, colors.error),
      _ => (Icons.help_outline_rounded, muted),
    };
    final small = type.bodySmall?.copyWith(color: muted);
    final hasReason = item.whyCreated.trim().isNotEmpty;
    final why = zh ? '为什么推荐' : 'Why this post';
    Widget action(String id, IconData icon, String label, VoidCallback callback, {bool active = false}) => IconButton(
      key: ValueKey('$id-${item.id}'),
      tooltip: label,
      color: active ? colors.primary : muted,
      icon: Icon(icon, size: 21),
      onPressed: widget.busy ? null : callback,
    );
    return Column(
      key: ValueKey('zy-feed-item-${item.id}'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 18),
        Wrap(
          spacing: 10,
          runSpacing: 5,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(statusIcon, size: 16, color: tone),
                const SizedBox(width: 4),
                Text(
                  zyVerificationLabel(l, item.verification),
                  style: small?.copyWith(color: tone, fontWeight: FontWeight.w600),
                ),
              ],
            ),
            if (date != null)
              Text(
                '${communityDate(date)}  ${MaterialLocalizations.of(context).formatTimeOfDay(TimeOfDay.fromDateTime(date), alwaysUse24HourFormat: true)}',
                style: small,
              ),
            if (!item.read && !item.unreadUpdate)
              Semantics(
                label: zh ? '未读' : 'Unread',
                child: Icon(Icons.circle, size: 7, color: colors.primary),
              ),
            if (item.freshness == 'background') Text(l.zyFeedBackground, style: small),
            if (item.freshness == 'unknown-date') Text(l.zyFeedTimeUnknown, style: small),
            if (item.majorUpdate) const ZyTag(label: '目标重大进展'),
            if (item.unreadUpdate) ZyTag(label: '有更新 · 第 ${item.eventVersion} 版'),
          ],
        ),
        const SizedBox(height: 8),
        Text(
          item.title,
          style: type.titleLarge?.copyWith(fontSize: widget.lead ? 21 : 18, height: 1.36, fontWeight: FontWeight.w700),
        ),
        if (item.summary.trim().isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(
            item.summary,
            style: type.bodyLarge?.copyWith(
              fontSize: 15.5,
              height: 1.58,
              color: colors.onSurface.withValues(alpha: .86),
            ),
          ),
        ],
        if (item.timeNotice?.trim().isNotEmpty == true) Text(item.timeNotice!, style: small),
        if (item.verification == 'corrected' && item.previousTitle != null)
          Text(l.zyFeedPrevious(item.previousTitle!), style: small),
        if (canOpenSource) ...[
          const SizedBox(height: 12),
          Material(
            color: colors.surfaceContainerHighest.withValues(alpha: .48),
            borderRadius: BorderRadius.circular(16),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              key: ValueKey('home-feed-source-${item.id}'),
              onTap: widget.onOpenSource,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (widget.lead)
                    const RepaintBoundary(
                      child: AspectRatio(
                        aspectRatio: 360 / 128,
                        child: ClipRect(child: CustomPaint(painter: FeedSourceArt())),
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 12),
                    child: Row(
                      children: [
                        Icon(Icons.article_outlined, size: 18, color: colors.primary),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            item.sourceTitle ?? l.zyFeedSource,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: type.labelLarge?.copyWith(color: colors.onSurface),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Icon(Icons.arrow_outward_rounded, size: 17, color: colors.primary),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (item.needsBrowser)
            TextButton(onPressed: widget.busy ? null : widget.onBrowser, child: const Text('去聊天确认浏览器查阅')),
        ],
        if (hasReason && expanded)
          Container(
            margin: const EdgeInsets.only(top: 12),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: colors.primary.withValues(alpha: .07),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.auto_awesome_outlined, size: 16, color: colors.primary),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        why,
                        style: type.labelLarge?.copyWith(color: colors.primary, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 5),
                Text(item.whyCreated, style: type.bodyMedium?.copyWith(height: 1.5, color: muted)),
              ],
            ),
          ),
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              action(
                'home-feed-like',
                liked ? Icons.thumb_up : Icons.thumb_up_outlined,
                l.zyFeedLike,
                widget.onLike,
                active: liked,
              ),
              action(
                'home-feed-dislike',
                disliked ? Icons.thumb_down : Icons.thumb_down_outlined,
                l.zyFeedDislike,
                widget.onDislike,
                active: disliked,
              ),
              TextButton.icon(
                key: ValueKey('feed-discuss-${item.id}'),
                style: TextButton.styleFrom(foregroundColor: muted, padding: const EdgeInsets.symmetric(horizontal: 6)),
                icon: const Icon(Icons.chat_bubble_outline_rounded, size: 19),
                label: Text(zh ? '讨论' : 'Discuss'),
                onPressed: widget.busy ? null : widget.onDiscuss,
              ),
              if (widget.onToIdea == null)
                Text(l.zyFeedToIdeaAlready, style: small)
              else
                TextButton.icon(
                  key: ValueKey('home-feed-to-idea-${item.id}'),
                  style: TextButton.styleFrom(
                    foregroundColor: muted,
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                  ),
                  icon: const Icon(Icons.lightbulb_outline_rounded, size: 21),
                  label: Text(l.zyFeedToIdea),
                  onPressed: widget.busy ? null : widget.onToIdea,
                ),
              if (hasReason)
                Semantics(
                  expanded: expanded,
                  child: IconButton(
                    key: ValueKey('feed-why-${item.id}'),
                    tooltip: why,
                    icon: Icon(
                      expanded ? Icons.info_rounded : Icons.info_outline_rounded,
                      size: 21,
                      color: expanded ? colors.primary : muted,
                    ),
                    onPressed: () => setState(() => expanded = !expanded),
                  ),
                ),
            ],
          ),
        ),
        Divider(height: 1, thickness: .7, color: colors.outlineVariant.withValues(alpha: .66)),
      ],
    );
  }
}

bool _httpsUri(String? value) {
  if (value == null) return false;
  final uri = Uri.tryParse(value);
  return uri != null && uri.scheme == 'https';
}
