import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../community/community_widgets.dart' show communityDate;
import '../theme/theme.dart';
import 'zy_growth_widgets.dart';

/// 点子：大标题 + 新增点子 + 开放式列表（细分割线）。
/// 数据来自宿主 `/dsh-go/v1/zy/ideas`；空态与错误态按服务实际状态显示。
class IdeasPage extends ConsumerStatefulWidget {
  const IdeasPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  ConsumerState<IdeasPage> createState() => _IdeasPageState();
}

class _IdeasPageState extends ConsumerState<IdeasPage> {
  final _title = TextEditingController();
  final _busy = <String>{};
  bool _adding = false;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _retry() async {
    ref.invalidate(zyLifeCatalogProvider);
    ref.invalidate(zyIdeasProvider);
    try {
      await ref.read(zyIdeasProvider.future);
    } catch (_) {
      // Shown by the provider's error state.
    }
  }

  Future<void> _refresh() async {
    await ref.read(zyIdeasProvider.notifier).refresh();
  }

  Future<void> _addIdea() async {
    final title = _title.text.trim();
    if (title.isEmpty || _adding) return;
    setState(() => _adding = true);
    try {
      await ref.read(zyLifeActionsProvider).createIdea(title);
      if (!mounted) return;
      _title.clear();
      showZySnack(context, context.l10n.zyIdeaAdded);
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _adding = false);
    }
  }

  Future<void> _toGoal(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    setState(() => _busy.add(idea.id));
    try {
      await ref.read(zyLifeActionsProvider).ideaToGoal(idea.id);
      if (!mounted) return;
      showZySnack(context, context.l10n.zyIdeaToGoalDone);
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busy.remove(idea.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final async = ref.watch(zyIdeasProvider);
    final unavailable = async.hasError && !async.hasValue;
    return Scaffold(
      key: const ValueKey('home-ideas-page'),
      backgroundColor: Colors.transparent,
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 24),
          children: [
            Row(
              children: [
                if (widget.onOpenLeft != null)
                  IconButton(
                    key: const ValueKey('home-ideas-menu'),
                    onPressed: widget.onOpenLeft,
                    icon: const Icon(Icons.menu),
                    tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                  ),
                Expanded(
                  child: Text(
                    l.navIdeas,
                    style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
                ZyRefreshButton(
                  key: const ValueKey('home-ideas-refresh'),
                  busy: async.isLoading && async.hasValue,
                  onPressed: _refresh,
                ),
              ],
            ),
            const SizedBox(height: 8),
            if (unavailable)
              ZyLifeErrorView(error: async.error!, onRetry: _retry)
            else ...[
              TextField(
                key: const ValueKey('home-ideas-title'),
                controller: _title,
                enabled: !_adding,
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => _addIdea(),
                decoration: InputDecoration(
                  hintText: l.zyIdeaNewHint,
                  isDense: true,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  border: OutlineInputBorder(
                    borderRadius: AppShape.radiusLg,
                    borderSide: BorderSide(color: theme.dividerColor.withValues(alpha: 0.5), width: 0.5),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: AppShape.radiusLg,
                    borderSide: BorderSide(color: theme.dividerColor.withValues(alpha: 0.5), width: 0.5),
                  ),
                  suffixIcon: IconButton(
                    key: const ValueKey('home-ideas-add'),
                    tooltip: l.zyIdeaAdd,
                    onPressed: _adding ? null : _addIdea,
                    icon: _adding
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.add, size: 20),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              ZyLifeListBody<ZyIdea>(
                async: async,
                onRetry: _retry,
                loadingKey: const ValueKey('zy-ideas-loading'),
                emptyKey: const ValueKey('zy-ideas-empty'),
                emptyTitle: l.homeIdeasEmpty,
                emptyHint: l.zyIdeasEmptyHint,
                onLoadMore: () => ref.read(zyIdeasProvider.notifier).loadMore(),
                itemBuilder: (context, items) => [
                  for (final idea in items)
                    _IdeaRow(
                      idea: idea,
                      busy: _busy.contains(idea.id),
                      onToGoal: () => _toGoal(idea),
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

class _IdeaRow extends StatelessWidget {
  const _IdeaRow({required this.idea, required this.busy, required this.onToGoal});

  final ZyIdea idea;
  final bool busy;
  final VoidCallback onToGoal;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final converted = idea.status == 'converted';
    final archived = idea.status == 'archived';
    final convertedLabel = switch (idea.convertedKind) {
      'goal' => l.zyIdeaConvertedGoal,
      'work' => l.zyIdeaConvertedWork,
      _ => l.zyIdeaConverted,
    };
    return Column(
      key: ValueKey('zy-idea-item-${idea.id}'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Icon(Icons.lightbulb_outline, size: 19, color: theme.colorScheme.primary),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                idea.title,
                                style: theme.textTheme.bodyLarge?.copyWith(fontWeight: FontWeight.w500),
                              ),
                            ),
                            if (idea.createdAt != null)
                              Text(
                                communityDate(idea.createdAt!),
                                style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                              ),
                          ],
                        ),
                        const SizedBox(height: 5),
                        Wrap(
                          spacing: 6,
                          runSpacing: 4,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            ZyTag(label: zyIdeaStatusLabel(l, idea.status)),
                            if (idea.sourceKind == 'feed') ZyTag(label: l.zyIdeaFromFeed),
                          ],
                        ),
                        if (idea.description.trim().isNotEmpty) ...[
                          const SizedBox(height: 5),
                          Text(
                            idea.description,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        const SizedBox(height: 2),
                        if (converted)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 6),
                            child: Text(
                              convertedLabel,
                              style: theme.textTheme.labelMedium?.copyWith(color: colors.textTertiary),
                            ),
                          )
                        else if (!archived)
                          TextButton.icon(
                            key: ValueKey('home-idea-to-goal-${idea.id}'),
                            onPressed: busy ? null : onToGoal,
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(horizontal: 0, vertical: 4),
                              minimumSize: const Size(0, 32),
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                              textStyle: theme.textTheme.labelMedium,
                            ),
                            icon: const Icon(Icons.flag_outlined, size: 16),
                            label: Text(l.zyIdeaToGoal),
                          ),
                      ],
                    ),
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
