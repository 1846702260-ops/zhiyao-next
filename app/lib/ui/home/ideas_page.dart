import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/work_session_source_state.dart';
import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../community/community_widgets.dart' show communityDate;
import '../theme/theme.dart';
import 'growth_chat.dart';
import 'growth_skeleton.dart';
import 'feed_settings.dart';
import 'growth_budget_preflight.dart';
import 'zy_growth_widgets.dart';

String _t(BuildContext context, String zh, String en) =>
    Localizations.localeOf(context).languageCode.startsWith('zh') ? zh : en;

/// 点子：主人手记 + 知遥主动发现的可交付机会提案（自动发现 / 手动记下 / 来自动态）。
/// 数据来自宿主 `/dsh-go/v1/zy/ideas`；点子只是提案，不是执行授权。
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
  bool _discovering = false;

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

  void _showResult(ZyIdeaGenerateResult result) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final denial = GrowthBudgetPreflight.fromJson(result.budgetPreflight)?.denialLabel(zh);
    if (denial != null) {
      showZySnack(context, denial);
      return;
    }
    if (result.result == 'failed' || result.result == 'rejected-budget') {
      final reason=zyZeroOutputMessage(context,result.zeroOutputReason??result.reason);
      showZySnack(context, zh ? '点子发现未完成 · ${reason ?? '原因待核实'}'
          : 'Discovery did not complete · ${reason ?? 'Reason unverified'}');
      return;
    }
    final count = result.ideas.length;
    final zeroReason = zyZeroOutputMessage(context,result.zeroOutputReason);
    if (zeroReason != null && result.produced == 0 && result.updated == 0) {
      showZySnack(context, zeroReason);
    } else if (result.skipped == 'no-new-signal') {
      showZySnack(context, _t(context, '暂时没有新的机会信号，保持安静', 'No new opportunity signal right now'));
    } else if (count > 0) {
      showZySnack(context, _t(context, '发现了 $count 条可以替你做的事', 'Found $count things I can do for you'));
    } else if (result.suppressed > 0 || result.duplicates > 0) {
      showZySnack(context, _t(context, '没有新的提案（已有相似或正在进行的任务）', 'No new proposals (similar or active work exists)'));
    } else {
      showZySnack(context, _t(context, '暂时没有值得占用你注意力的提议', 'Nothing worth your attention right now'));
    }
  }

  /// Reused one-time model/cost confirmation for paid/unknown background models. Never
  /// auto-approves and never increases quota; the same requestId is resent with the scope.
  Future<bool> _confirmModelScope(Map<String, Object?> scope) async {
    if (!mounted) return false;
    final cost = scope['costClass'];
    final units = scope['budgetUnits'];
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_t(context, '仅授权本次点子发现？', 'Approve this ideas run only?')),
        content: Text(
          '${scope['provider']} / ${scope['model']} · ${scope['reasoningEffort'] ?? _t(context, '默认档位', 'default effort')}\n\n'
          '${cost == 'unknown' ? _t(context, '费率未知，可能产生费用。', 'Cost is unknown; charges may occur.') : _t(context, '计量模型，可能产生费用。', 'Metered model; charges may occur.')}'
          '${_t(context, '最多调用 $units 次，只使用已批准额度，不追加额度；拒绝不会发起调用。', 'Uses at most $units call, only within approved quota, no extra quota; declining makes no call.')}',
        ),
        actions: [
          TextButton(
            key: const ValueKey('home-idea-model-decline'),
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(_t(context, '取消', 'Cancel')),
          ),
          TextButton(
            key: const ValueKey('home-idea-model-approve'),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(_t(context, '仅本次允许', 'Allow once')),
          ),
        ],
      ),
    );
    return ok ?? false;
  }

  void _showIdeaError(ZyLifeException error) {
    if (!mounted) return;
    if (error.code == 'zy/declined') return;
    final denial = GrowthBudgetPreflight.fromJson(error.details?['budgetPreflight'])
        ?.denialLabel(Localizations.localeOf(context).languageCode == 'zh');
    final rawReason=error.details?['zeroOutputReason'] ?? error.details?['reason'];
    final failureReason=error.status==502 && rawReason is String ? zyZeroOutputMessage(context,rawReason,unknownAsUnverified:false) : null;
    final message = denial ?? failureReason ?? (switch (error.code) {
      'zy/model-not-configured' => _t(context, '请先在动态设置中配置独立后台模型', 'Configure the independent background model first'),
      'zy/model-unavailable' => _t(context, '后台模型不可用，请检查配置', 'Background model unavailable'),
      'zy/model-budget-exhausted' => _t(context, '今日批准额度不足，至少需要 1 次调用', 'No approved model quota left (needs 1 call)'),
      'zy/model-authorization-required' || 'zy/model-cost-unknown' => _t(context, '该后台模型需要本次显式授权', 'This background model needs explicit approval'),
      'zy/not-received' => _t(context, '宿主未收到上次请求，请再次点击重试', 'Host did not receive the last request; tap again to retry'),
      'zy/running' => _t(context, '上次发现仍在运行，请稍后查看', 'Previous discovery is still running'),
      _ => error.message,
    });
    showZySnack(context, message);
  }

  Future<void> _discover() async {
    if (_discovering) return;
    setState(() => _discovering = true);
    try {
      final result = await ref.read(zyLifeActionsProvider).generateIdeas(confirm: _confirmModelScope);
      if (!mounted) return;
      _showResult(result);
    } on ZyLifeException catch (error) {
      _showIdeaError(error);
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _discovering = false);
    }
  }

  Future<void> _moreLike(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    setState(() => _busy.add(idea.id));
    try {
      final result = await ref.read(zyLifeActionsProvider).moreLikeIdea(
            idea.id,
            expectedVersion: idea.proposalVersion,
            confirm: _confirmModelScope,
          );
      if (!mounted) return;
      _showResult(result);
    } on ZyLifeException catch (error) {
      _showIdeaError(error);
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busy.remove(idea.id));
    }
  }

  Future<void> _reject(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    final scope = await showDialog<String>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: Text(_t(context, '不感兴趣的是？', 'Not interested in…?')),
        children: [
          SimpleDialogOption(
            key: ValueKey('home-idea-reject-idea-${idea.id}'),
            onPressed: () => Navigator.pop(ctx, 'idea'),
            child: Text(_t(context, '只是这条建议', 'Just this suggestion')),
          ),
          SimpleDialogOption(
            key: ValueKey('home-idea-reject-topic-${idea.id}'),
            onPressed: () => Navigator.pop(ctx, 'topic'),
            child: Text(_t(context, '不要再推荐这个主题', 'This topic in general')),
          ),
        ],
      ),
    );
    if (scope == null || !mounted) return;
    setState(() => _busy.add(idea.id));
    try {
      await ref.read(zyLifeActionsProvider).ideaFeedback(
        idea.id,
        'not-interested',
        scope: scope,
        expectedVersion: idea.proposalVersion,
      );
      if (!mounted) return;
      showZySnack(context, _t(context, '已记录，之后少推荐类似内容', 'Noted; fewer suggestions like this'));
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busy.remove(idea.id));
    }
  }

  Future<void> _save(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    setState(() => _busy.add(idea.id));
    try {
      await ref.read(zyLifeActionsProvider).ideaFeedback(idea.id, 'save', expectedVersion: idea.proposalVersion);
      if (!mounted) return;
      showZySnack(context, _t(context, '已保存', 'Saved'));
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busy.remove(idea.id));
    }
  }

  Future<void> _discuss(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    setState(() => _busy.add(idea.id));
    try {
      final (:host, :chatId, :current) = await growthChat(ref);
      final key = await ref.read(zyLifeActionsProvider).discussIdea(idea.id, chatId);
      if (!current() || !mounted) return;
      ref
          .read(museChatOpenProvider.notifier)
          .open(MuseChatOpenRequest(hostKey: host, chatSessionId: chatId, discussionKey: key));
      ref.read(homeTabProvider.notifier).select(HomeTab.companion);
    } catch (error) {
      if (!mounted) return;
      final msg = error is ZyLifeException && error.code == 'zy/chat-ref-rejected'
          ? _t(context, '当前聊天会话无法验证，请重新连接后再讨论', 'Cannot verify the current chat session')
          : zyActionErrorMessage(context, error);
      showZySnack(context, context.l10n.zyActionFailed(msg));
    } finally {
      if (mounted) setState(() => _busy.remove(idea.id));
    }
  }

  /// Returns a VERIFIED current companion Chat session id, or null. Never fabricates a binding.
  Future<String?> _verifiedChatId() async {
    try {
      final chat = await growthChat(ref);
      if (!chat.current()) return null;
      return chat.chatId;
    } catch (_) {
      return null;
    }
  }

  Future<void> _toGoal(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    setState(() => _busy.add(idea.id));
    try {
      String? chatId = idea.chatSessionId;
      if (idea.sourceKind == 'assistant' && (chatId == null || chatId.isEmpty)) {
        // Assistant ideas must keep a verifiable source Chat for later result return.
        chatId = await _verifiedChatId();
        if (chatId == null) {
          if (mounted) {
            showZySnack(context, _t(context, '无法验证当前对话，未转换；请先讨论绑定对话后再试',
                'Cannot verify the current chat; discuss this idea first, then retry'));
          }
          return;
        }
      }
      await ref.read(zyLifeActionsProvider).ideaToGoal(
            idea.id,
            chatId: chatId,
            expectedVersion: idea.proposalVersion,
          );
      if (!mounted) return;
      final adjusted = idea.proposalType == 'goal-adjustment';
      showZySnack(context, adjusted ? _t(context, '已更新现有目标', 'Updated the existing goal') : context.l10n.zyIdeaToGoalDone);
    } on ZyLifeException catch (error) {
      if (!mounted) return;
      final msg = switch (error.code) {
        'zy/idea-stale' => _t(context, '点子已更新，请刷新后再操作', 'This idea changed; refresh and try again'),
        'zy/idea-converting' => _t(context, '正在转换中，请稍候', 'Conversion in progress'),
        'zy/idea-archived' => _t(context, '该点子已归档', 'This idea is archived'),
        'zy/idea-expired' => _t(context, '该点子已过期，请重新发现', 'This idea expired'),
        _ => zyActionErrorMessage(context, error),
      };
      showZySnack(context, context.l10n.zyActionFailed(msg));
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busy.remove(idea.id));
    }
  }

  Future<void> _start(ZyIdea idea) async {
    if (_busy.contains(idea.id)) return;
    // Legacy manual/feed ideas keep the original one-tap "turn into goal" path.
    if (idea.sourceKind != 'assistant' && idea.proposalType == null) {
      await _toGoal(idea);
      return;
    }
    final knowsChat = idea.proposalType == 'work' || idea.proposalType == 'chat' || idea.proposalType == null;
    String? verifiedChatId;
    if (knowsChat) {
      verifiedChatId = await _verifiedChatId();
      if (verifiedChatId == null) {
        if (mounted) {
          showZySnack(context, _t(context, '无法验证当前对话，已取消派发；请重新连接后再试',
              'Cannot verify the current chat; dispatch cancelled, reconnect and retry'));
        }
        return;
      }
    }
    if (!mounted) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_t(context, '确认开始做？', 'Start working on this?')),
        content: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(idea.title, style: Theme.of(ctx).textTheme.titleSmall),
              if (knowsChat && idea.targetUrls.isNotEmpty) ...[
                Text(_t(context, '允许浏览器访问以下网址', 'Allow browser access to these URLs')),
                for (final target in idea.targetUrls) SelectableText(target),
              ],
              if ((idea.deliverable ?? '').isNotEmpty) ...[
                const SizedBox(height: 8),
                Text('${_t(context, '交付物：', 'Deliverable: ')}${idea.deliverable}'),
              ],
              if ((idea.firstStep ?? '').isNotEmpty) ...[
                const SizedBox(height: 6),
                Text('${_t(context, '第一步：', 'First step: ')}${idea.firstStep}'),
              ],
              const SizedBox(height: 10),
              Text(
                knowsChat
                    ? _t(context, '确认后交给现有 Work 执行；使用已批准的后台模型与共享额度，结果回原会话。不会自动执行外发、购买或删除。',
                        'Handed to existing Work after confirmation, using the approved background model/quota; the result returns to the original chat. No outbound/purchase/delete happens automatically.')
                    : _t(context, '确认后转为目标或调整现有目标，不自动派发任务。',
                        'Turns into a goal (or adjusts the existing goal); no Work is dispatched automatically.'),
                style: Theme.of(ctx).textTheme.bodySmall,
              ),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(_t(context, '取消', 'Cancel'))),
          FilledButton(
            key: const ValueKey('home-idea-confirm-start'),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(_t(context, '确认', 'Confirm')),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _busy.add(idea.id));
    try {
      final actions = ref.read(zyLifeActionsProvider);
      if (knowsChat) {
        // Chat binding was verified before confirmation; never dispatch unbound or claim a return.
        await actions.ideaToWork(idea.id, confirmedTargets: idea.targetUrls, chatId: verifiedChatId, expectedVersion: idea.proposalVersion);
        if (!mounted) return;
        showZySnack(context, _t(context, '已提交给 Work，完成后回原会话', 'Sent to Work; the result returns to the original chat'));
      } else {
        final goalChat = (idea.chatSessionId?.isNotEmpty ?? false) ? idea.chatSessionId : await _verifiedChatId();
        await actions.ideaToGoal(idea.id, chatId: goalChat, expectedVersion: idea.proposalVersion);
        if (!mounted) return;
        showZySnack(context, idea.proposalType == 'goal-adjustment'
            ? _t(context, '已更新现有目标', 'Updated the existing goal')
            : context.l10n.zyIdeaToGoalDone);
      }
    } on ZyLifeException catch (error) {
      if (!mounted) return;
      if (error.code == 'zy/work-unconfirmed' && knowsChat) {
        // Offer explicit probe/retry with the SAME persistent requestId; never silently re-create.
        final retry = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(_t(context, '任务受理状态待确认', 'Task acceptance unconfirmed')),
            content: Text(_t(
              context,
              '宿主尚未确认是否已受理该任务。可稍后复查（不会重复创建或扣费），或在你确认未被受理后，用同一请求编号重试。',
              'The host has not confirmed acceptance. Check again later (no duplicate task/charge), or retry with the same request id once you confirm it was not accepted.',
            )),
            actions: [
              TextButton(
                key: const ValueKey('home-idea-unconfirmed-later'),
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(_t(context, '稍后复查', 'Check later')),
              ),
              TextButton(
                key: const ValueKey('home-idea-unconfirmed-retry'),
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(_t(context, '确认未受理并重试', 'Not accepted — retry')),
              ),
            ],
          ),
        );
        if (retry == true && mounted) {
          try {
            await ref.read(zyLifeActionsProvider).ideaToWork(
                  idea.id,
                  confirmedTargets: idea.targetUrls,
                  chatId: verifiedChatId,
                  expectedVersion: idea.proposalVersion,
                  retry: true,
                );
            if (mounted) showZySnack(context, _t(context, '已用同一请求编号重试', 'Retried with the same request id'));
          } catch (e) {
            if (mounted) showZySnack(context, context.l10n.zyActionFailed(zyActionErrorMessage(context, e)));
          }
        }
        return;
      }
      final msg = switch (error.code) {
        'zy/idea-stale' => _t(context, '点子已更新，请刷新后再操作', 'This idea changed; refresh and try again'),
        'zy/idea-archived' => _t(context, '该点子已归档', 'This idea is archived'),
        'zy/idea-expired' => _t(context, '该点子已过期，请重新发现', 'This idea expired'),
        'zy/idea-converting' => _t(context, '正在转换中，请稍候', 'Conversion in progress'),
        'zy/work-model-revoked' || 'zy/work-model-unavailable' => _t(context, '后台模型授权已变化，未发起任务', 'Background model authorization changed; no task was started'),
        _ => error.message,
      };
      showZySnack(context, msg);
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
    final colors = DshColors.of(context);
    final async = zyLifeVisibleList(ref.watch(zyIdeasProvider), ref.watch(activeHostProvider));
    final unavailable = async.hasError && !async.hasValue;
    return GrowthFrame(
      tab: 'ideas',
      title: l.navIdeas,
      onOpenLeft: widget.onOpenLeft,
      busy: async.isLoading && async.hasValue,
      onRefresh: _refresh,
      onOpenSettings: () => openGrowthSettings(context, ref.read(zyLifeApiProvider)),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            if (async.isLoading && !async.hasValue)
              const GrowthSkeleton(tab: 'ideas')
            else if (unavailable)
              GrowthUnavailable(
                tab: 'ideas',
                error: async.error!,
                fallback: ZyLifeErrorView(error: async.error!, onRetry: _retry),
              )
            else ...[
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Text(
                      _t(context, '我想到了一些可以替你做的事', 'Some things I could do for you'),
                      style: theme.textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w500),
                    ),
                  ),
                  TextButton.icon(
                    key: const ValueKey('home-ideas-discover'),
                    onPressed: _discovering ? null : _discover,
                    icon: _discovering
                        ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.auto_awesome_outlined, size: 17),
                    label: Text(_t(context, '为我发现', 'Find ideas')),
                  ),
                ],
              ),
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Text(
                  _t(context, '自动发现、手动记下、来自动态三种来源；点子只是提案，确认后才会执行。',
                      'Auto-discovered, noted by you, or from feed; ideas are proposals until you confirm.'),
                  style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                ),
              ),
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
                      onStart: () => _start(idea),
                      onMore: () => _moreLike(idea),
                      onReject: () => _reject(idea),
                      onSave: () => _save(idea),
                      onDiscuss: () => _discuss(idea),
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
  const _IdeaRow({
    required this.idea,
    required this.busy,
    required this.onToGoal,
    required this.onStart,
    required this.onMore,
    required this.onReject,
    required this.onSave,
    required this.onDiscuss,
  });

  final ZyIdea idea;
  final bool busy;
  final VoidCallback onToGoal;
  final VoidCallback onStart;
  final VoidCallback onMore;
  final VoidCallback onReject;
  final VoidCallback onSave;
  final VoidCallback onDiscuss;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final converted = idea.status == 'converted';
    final archived = idea.status == 'archived';
    final assistant = idea.sourceKind == 'assistant';
    final legacy = !assistant && idea.proposalType == null;
    final convertedLabel = switch (idea.convertedKind) {
      'goal' => idea.proposalType == 'goal-adjustment'
          ? _t(context, '已更新目标', 'Goal updated')
          : l.zyIdeaConvertedGoal,
      'work' => l.zyIdeaConvertedWork,
      _ => l.zyIdeaConverted,
    };
    final feasibilityLabel = switch (idea.feasibility) {
      'ready' => _t(context, '可直接做', 'Ready'),
      'needs-input' => _t(context, '需补充资料', 'Needs input'),
      'needs-permission' => _t(context, '需先授权', 'Needs permission'),
      'unavailable' => _t(context, '暂不可用', 'Unavailable'),
      _ => null,
    };
    final sourceLabel = assistant
        ? _t(context, '知遥提议', 'From 知遥')
        : idea.sourceKind == 'feed'
            ? l.zyIdeaFromFeed
            : null;
    final actionStyle = TextButton.styleFrom(
      padding: const EdgeInsets.symmetric(horizontal: 0, vertical: 4),
      minimumSize: const Size(0, 32),
      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      textStyle: theme.textTheme.labelMedium,
    );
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
                    child: Icon(
                      assistant ? Icons.auto_awesome_outlined : Icons.lightbulb_outline,
                      size: 19,
                      color: theme.colorScheme.primary,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            if (idea.unreadUpdate && !archived) ...[
                              Container(
                                key: ValueKey('home-idea-unread-${idea.id}'),
                                width: 6,
                                height: 6,
                                margin: const EdgeInsets.only(right: 6),
                                decoration: BoxDecoration(color: theme.colorScheme.primary, shape: BoxShape.circle),
                              ),
                            ],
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
                            if (sourceLabel != null) ZyTag(label: sourceLabel),
                            if (assistant && (idea.category ?? '').isNotEmpty) ZyTag(label: idea.category!),
                            if (assistant && feasibilityLabel != null) ZyTag(label: feasibilityLabel),
                            if (idea.proposalVersion > 1) ZyTag(label: _t(context, '第 ${idea.proposalVersion} 版', 'v${idea.proposalVersion}')),
                          ],
                        ),
                        if (idea.description.trim().isNotEmpty) ...[
                          const SizedBox(height: 5),
                          Text(
                            idea.description,
                            maxLines: assistant ? 4 : 3,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        if (assistant && (idea.deliverable ?? '').isNotEmpty) ...[
                          const SizedBox(height: 5),
                          Text(
                            '${_t(context, '交付：', 'Deliverable: ')}${idea.deliverable}',
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        if (assistant && (idea.whyRelevant ?? '').isNotEmpty) ...[
                          const SizedBox(height: 3),
                          Text(
                            '${_t(context, '为何适合：', 'Why you: ')}${idea.whyRelevant}',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        if (idea.resultSummary != null && idea.resultSummary!.isNotEmpty) ...[
                          const SizedBox(height: 6),
                          Text(
                            '${_t(context, '结果：', 'Result: ')}${idea.resultSummary}',
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall,
                          ),
                        ],
                        if (idea.capabilityGaps.isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text(
                            _t(context, '缺少前置条件：', 'Needs first: ') + idea.capabilityGaps.join('、'),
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
                        else if (archived)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 6),
                            child: Text(
                              idea.feedbackDecision == 'rejected'
                                  ? _t(context, '已标记不感兴趣', 'Marked not interested')
                                  : l.zyIdeaStatusArchived,
                              style: theme.textTheme.labelMedium?.copyWith(color: colors.textTertiary),
                            ),
                          )
                        else
                          Wrap(
                            spacing: 12,
                            runSpacing: 0,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              if (legacy)
                                TextButton.icon(
                                  key: ValueKey('home-idea-to-goal-${idea.id}'),
                                  onPressed: busy ? null : onToGoal,
                                  style: actionStyle,
                                  icon: const Icon(Icons.flag_outlined, size: 16),
                                  label: Text(l.zyIdeaToGoal),
                                )
                              else if (assistant) ...[
                                TextButton.icon(
                                  key: ValueKey('home-idea-start-${idea.id}'),
                                  onPressed: busy ? null : onStart,
                                  style: actionStyle,
                                  icon: const Icon(Icons.play_arrow_outlined, size: 16),
                                  label: Text(_t(context, '开始做', "Let's do it")),
                                ),
                                TextButton.icon(
                                  key: ValueKey('home-idea-to-goal-${idea.id}'),
                                  onPressed: busy ? null : onToGoal,
                                  style: actionStyle,
                                  icon: const Icon(Icons.flag_outlined, size: 16),
                                  label: Text(_t(context, '转为目标', 'To goal')),
                                ),
                              ],
                              if (assistant && idea.feedbackDecision != 'rejected') ...[
                                TextButton(
                                  key: ValueKey('home-idea-more-${idea.id}'),
                                  onPressed: busy ? null : onMore,
                                  style: actionStyle,
                                  child: Text(_t(context, '更多类似', 'More like this')),
                                ),
                                TextButton(
                                  key: ValueKey('home-idea-discuss-${idea.id}'),
                                  onPressed: busy ? null : onDiscuss,
                                  style: actionStyle,
                                  child: Text(_t(context, '讨论', 'Discuss')),
                                ),
                                if (idea.feedbackDecision != 'saved')
                                  TextButton(
                                    key: ValueKey('home-idea-save-${idea.id}'),
                                    onPressed: busy ? null : onSave,
                                    style: actionStyle,
                                    child: Text(_t(context, '保存', 'Save')),
                                  ),
                              ],
                              if (assistant && idea.feedbackDecision != 'rejected')
                                TextButton(
                                  key: ValueKey('home-idea-reject-${idea.id}'),
                                  onPressed: busy ? null : onReject,
                                  style: actionStyle,
                                  child: Text(_t(context, '不感兴趣', 'Not interested')),
                                ),
                            ],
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
