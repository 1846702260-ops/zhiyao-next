import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import 'growth_chat.dart';
import '../../state/work_session_source_state.dart';
import '../../state/shell_skin_state.dart';
import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../community/community_widgets.dart' show communityDate, openCommunityLink;
import '../theme/theme.dart';
import 'growth_skeleton.dart';
import 'feed_settings.dart';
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
  bool _applyingInstruction = false;
  String? _syncScheduledFor;
  bool _savingInstruction = false;
  bool _exploring = false;

  @override
  void initState() {
    super.initState();
    _instruction.addListener(() {
      if (!_applyingInstruction) _instructionDirty = true;
    });
  }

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
      _applyingInstruction = true;
      if (_instruction.text != instruction.text) _instruction.text = instruction.text;
      _applyingInstruction = false;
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
          ? 0 : (result.items.isNotEmpty ? result.items.length : result.run.produced);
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
      if (error.code == 'zy/conflict' && (error.details?['status'] != null || error.message.contains('正在运行'))) {
        showZySnack(context, l.zyFeedExploreBusy);
      } else if (['zy/model-not-configured', 'zy/model-unavailable', 'zy/model-purpose-not-authorized',
          'zy/model-budget-exhausted'].contains(error.code)) {
        final message = switch (error.code) {
          'zy/model-not-configured' => '请先设置独立后台模型',
          'zy/model-unavailable' => '后台模型不可用，请检查配置',
          'zy/model-purpose-not-authorized' => '后台用途授权未生效，请核对模型、档位及剩余次数',
          _ => '今日探索额度不足，每轮至少需要 2 次调用',
        };
        ScaffoldMessenger.of(context)..removeCurrentSnackBar()..showSnackBar(SnackBar(
          content: Text(message),
          action: identical(api, ref.read(zyLifeApiProvider)) ? SnackBarAction(label: '去设置', onPressed: () {
            if (mounted && identical(api, ref.read(zyLifeApiProvider))) {
              openGrowthSettings(context, api);
            }
          }) : null,
        ));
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
    final glass = ref.watch(glassSkinProvider);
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
              if (instruction.hasValue) ...[
                TextField(
                  key: const ValueKey('home-feed-interest'),
                  controller: _instruction,
                  enabled: !_savingInstruction && !_exploring,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _saveInstruction(),
                  decoration: InputDecoration(
                    hintText: l.homeFeedInterestHint,
                    prefixIcon: const Icon(Icons.search, size: 20),
                    suffixIcon: IconButton(
                      key: const ValueKey('home-feed-interest-send'),
                      tooltip: l.zySave,
                      icon: _savingInstruction
                          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.send, size: 19),
                      onPressed: _savingInstruction ? null : _saveInstruction,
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
                const SizedBox(height: 6),
                Text(
                  instruction.value?.text.isEmpty == true
                      ? instruction.value?.note ?? l.zyFeedInstructionNote
                      : l.zyFeedInstructionNote,
                  style: theme.textTheme.bodySmall?.copyWith(color: DshColors.of(context).textTertiary),
                ),
              ] else if (instruction.hasError) ...[
                Text(
                  l.zyLoadFailedHint(zyActionErrorMessage(context, instruction.error!)),
                  style: theme.textTheme.bodySmall?.copyWith(color: DshColors.of(context).textTertiary),
                ),
              ],
              const SizedBox(height: 12),
              Row(
                children: [
                  OutlinedButton.icon(
                    key: const ValueKey('home-feed-explore'),
                    onPressed: _exploring ? null : _explore,
                    icon: _exploring
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.auto_awesome_outlined, size: 18),
                    label: Text(_exploring ? l.zyFeedExploring : l.zyFeedExplore),
                  ),
                  const Spacer(),
                ],
              ),
              const SizedBox(height: 14),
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

class _FeedRow extends StatelessWidget {
  const _FeedRow({
    required this.item,
    required this.busy,
    required this.onOpenSource,
    required this.onDiscuss,
    required this.onBrowser,
    required this.onLike,
    required this.onDislike,
    required this.onToIdea,
  });

  final ZyFeedItem item;
  final bool busy;
  final VoidCallback? onOpenSource;
  final VoidCallback onDiscuss;
  final VoidCallback onBrowser;
  final VoidCallback onLike;
  final VoidCallback onDislike;
  final VoidCallback? onToIdea;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final date = item.createdAt ?? item.publishedAt;
    final badgeColor = switch (item.verification) {
      'verified' => theme.colorScheme.primary,
      'corrected' => colors.warning,
      'rumor' => theme.colorScheme.error,
      _ => colors.textTertiary,
    };
    final liked = item.feedback == 'like';
    final disliked = item.feedback == 'dislike';
    final canOpenSource = onOpenSource != null && _httpsUri(item.sourceUrl);
    return Column(
      key: ValueKey('zy-feed-item-${item.id}'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  ZyTag(label: zyVerificationLabel(l, item.verification), color: badgeColor),
                  if (item.freshness == 'background') ...[
                    const SizedBox(width: 6),
                    ZyTag(label: l.zyFeedBackground),
                  ] else if (item.freshness == 'unknown-date') ...[
                    const SizedBox(width: 6),
                    ZyTag(label: l.zyFeedTimeUnknown),
                  ],
                  const Spacer(),
                  if (date != null)
                    Text(communityDate(date), style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
                ],
              ),
              const SizedBox(height: 7),
              if (!item.read && !item.unreadUpdate) const ZyTag(label: '未读'),
              if (item.majorUpdate) const ZyTag(label: "目标重大进展"),
              if (item.unreadUpdate) ZyTag(label: "有更新 · 第 ${item.eventVersion} 版"),
              Text(item.title, style: theme.textTheme.bodyLarge?.copyWith(fontWeight: FontWeight.w500)),
              if (item.summary.trim().isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(item.summary, style: theme.textTheme.bodyMedium),
              ],
              if (item.whyCreated.trim().isNotEmpty) ...[
                const SizedBox(height: 5),
                Text(
                  l.zyFeedWhy(item.whyCreated),
                  style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                ),
              ],
              if (item.timeNotice != null && item.timeNotice!.trim().isNotEmpty) ...[
                const SizedBox(height: 3),
                Text(item.timeNotice!, style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
              ],
              if (item.verification == 'corrected' && item.previousTitle != null) ...[
                const SizedBox(height: 3),
                Text(
                  l.zyFeedPrevious(item.previousTitle!),
                  style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                ),
              ],
              if (canOpenSource) ...[
                const SizedBox(height: 4),
                InkWell(
                  key: ValueKey('home-feed-source-${item.id}'),
                  onTap: onOpenSource,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 2),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.link, size: 15, color: theme.colorScheme.primary),
                        const SizedBox(width: 4),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 240),
                          child: Text(
                            item.sourceTitle ?? l.zyFeedSource,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.primary),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
              if (canOpenSource && item.needsBrowser)
                TextButton(onPressed: busy ? null : onBrowser, child: const Text('去聊天确认浏览器查阅')),
              const SizedBox(height: 4),
              Wrap(
                spacing: 2,
                runSpacing: 2,
                children: [
                  _ActionButton(
                    key: ValueKey('home-feed-like-${item.id}'),
                    icon: liked ? Icons.thumb_up : Icons.thumb_up_outlined,
                    label: l.zyFeedLike,
                    active: liked,
                    onPressed: busy ? null : onLike,
                  ),
                  _ActionButton(
                    key: ValueKey('home-feed-dislike-${item.id}'),
                    icon: disliked ? Icons.thumb_down : Icons.thumb_down_outlined,
                    label: l.zyFeedDislike,
                    active: disliked,
                    onPressed: busy ? null : onDislike,
                  ),
                  _ActionButton(
                    key: ValueKey('feed-discuss-${item.id}'),
                    icon: Icons.chat_bubble_outline,
                    label: '讨论',
                    onPressed: busy ? null : onDiscuss,
                  ),
                  if (onToIdea == null)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
                      child: Text(
                        l.zyFeedToIdeaAlready,
                        style: theme.textTheme.labelMedium?.copyWith(color: colors.textTertiary),
                      ),
                    )
                  else
                    _ActionButton(
                      key: ValueKey('home-feed-to-idea-${item.id}'),
                      icon: Icons.lightbulb_outline,
                      label: l.zyFeedToIdea,
                      onPressed: busy ? null : onToIdea,
                    ),
                ],
              ),
            ],
          ),
        ),
        Divider(height: 1, thickness: 0.5, color: theme.dividerColor.withValues(alpha: 0.35)),
      ],
    );
  }
}

class _ActionButton extends StatelessWidget {
  const _ActionButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.active = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = active ? theme.colorScheme.primary : DshColors.of(context).textTertiary;
    return TextButton.icon(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        foregroundColor: color,
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        minimumSize: const Size(0, 32),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        textStyle: theme.textTheme.labelMedium,
      ),
      icon: Icon(icon, size: 16),
      label: Text(label),
    );
  }
}

bool _httpsUri(String? value) {
  if (value == null) return false;
  final uri = Uri.tryParse(value);
  return uri != null && uri.scheme == 'https';
}
