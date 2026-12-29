import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/zy_life_state.dart';
import '../../state/hosts_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../theme/app_icons.dart';
import '../common/chat_status_palette.dart';
import '../theme/theme.dart';
import 'growth_skeleton.dart';
import 'feed_settings.dart';
import 'growth_chat.dart';
import 'zy_growth_widgets.dart';

/// 目标：大标题 + 创建目标 + 开放式列表（细分割线）。
/// 数据来自宿主 `/dsh-go/v1/zy/goals`；空态与错误态按服务实际状态显示。
class GoalsPage extends ConsumerStatefulWidget {
  const GoalsPage({super.key, this.onOpenLeft});

  final VoidCallback? onOpenLeft;

  @override
  ConsumerState<GoalsPage> createState() => _GoalsPageState();
}

class _GoalsPageState extends ConsumerState<GoalsPage> {
  final _title = TextEditingController();
  final _titleFocus = FocusNode();
  final _busy = <String>{};
  final _editNotices = <String, ({String text, bool error})>{};
  final _drafts = <HostRef, ({String title, String category})>{};
  String _category = 'other';
  bool _creating = false;
  int _createEpoch = 0;
  String? _titleError;
  String? _createNotice;
  bool _createNoticeError = false;
  bool _createUnconfirmed = false;

  @override
  void dispose() {
    _title.dispose();
    _titleFocus.dispose();
    super.dispose();
  }

  Future<void> _retry() async {
    ref.invalidate(zyLifeCatalogProvider);
    ref.invalidate(zyGoalsProvider);
    try {
      await ref.read(zyGoalsProvider.future);
    } catch (_) {
      // Shown by the provider's error state.
    }
  }

  Future<void> _refresh() async {
    await ref.read(zyGoalsProvider.notifier).refresh();
  }

  Future<void> _openFollowupSettings() async {
    final host = ref.read(activeHostProvider);
    await openGrowthSettings(context, ref.read(zyLifeApiProvider));
    if (mounted && ref.read(activeHostProvider) == host) {
      await _refresh();
    }
  }

  Future<void> _createGoal() async {
    if (_creating) return;
    final title = _title.text.trim();
    final l = context.l10n;
    if (title.isEmpty || title.length > 140) {
      setState(() {
        _titleError = title.isEmpty ? l.zyGoalTitleRequired : l.zyGoalTitleTooLong;
        _createNotice = null;
        _createUnconfirmed = false;
      });
      _titleFocus.requestFocus();
      return;
    }
    final host = ref.read(activeHostProvider);
    final category = _category;
    final actions = ref.read(zyLifeActionsProvider);
    final epoch = ++_createEpoch;
    bool owns() => mounted && epoch == _createEpoch && host == ref.read(activeHostProvider);
    setState(() {
      _creating = true;
      _titleError = null;
      _createNotice = null;
      _createNoticeError = false;
    });
    // Dismiss the keyboard for the receipt, not the page. Keep the title
    // editable after any failure and never erase an unsettled request.
    _titleFocus.unfocus();
    try {
      final result = await actions.createGoal(title, category: category);
      if (!owns()) return;
      setState(() {
        _title.clear();
        _createUnconfirmed = false;
        _createNotice = l.zyGoalCreated;
      });
      // Wait for the receipt frame. If this page or Host left while the
      // request finished, retaining the key is safer than losing the receipt.
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted ||
          !owns() ||
          !TickerMode.valuesOf(context).enabled ||
          WidgetsBinding.instance.lifecycleState == AppLifecycleState.paused) {
        return;
      }
      final acknowledged = await actions.acknowledgeGoalCreate(
        host: host,
        title: title,
        category: category,
        goalId: result.id,
      );
      if (owns() && !acknowledged) {
        setState(() => _createNotice = l.zyGoalCreatedReceiptRetained);
      }
    } catch (error) {
      if (!owns()) return;
      setState(() {
        _createUnconfirmed =
            error is ZyLifeException &&
            {'zy/goal-create-unconfirmed', 'zy/goal-create-running', 'zy/goal-create-recovery'}.contains(error.code);
        _createNoticeError = true;
        _createNotice = _createUnconfirmed
            ? l.zyGoalCreateUnconfirmed
            : l.zyActionFailed(zyActionErrorMessage(context, error));
      });
    } finally {
      if (owns()) setState(() => _creating = false);
    }
  }

  Future<void> _editDetails(ZyGoal goal) async {
    final version = goal.updatedAtVersion;
    if (version == null || _busy.contains(goal.id)) return;
    final host = ref.read(activeHostProvider), api = ref.read(zyLifeApiProvider);
    bool owns() => mounted && host == ref.read(activeHostProvider) && identical(api, ref.read(zyLifeApiProvider));
    final l = context.l10n;
    var title = goal.title, description = goal.description, next = goal.nextStep;
    final result = await showDialog<({String title, String description, String next})>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, change) => AlertDialog(
          title: Text(l.zyGoalFollowupEdit),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextFormField(
                  key: const ValueKey('goal-edit-title'),
                  initialValue: title,
                  maxLength: 140,
                  decoration: InputDecoration(labelText: l.zyGoalTitleHint),
                  onChanged: (v) => change(() => title = v),
                ),
                TextFormField(
                  key: const ValueKey('goal-edit-description'),
                  initialValue: description,
                  maxLength: 2000,
                  minLines: 2,
                  maxLines: 4,
                  decoration: InputDecoration(labelText: l.zyGoalFollowupDescription),
                  onChanged: (v) => change(() => description = v),
                ),
                TextFormField(
                  key: const ValueKey('goal-edit-next'),
                  initialValue: next,
                  maxLength: 500,
                  minLines: 1,
                  maxLines: 3,
                  decoration: InputDecoration(labelText: l.zyGoalFollowupOwnerStep),
                  onChanged: (v) => change(() => next = v),
                ),
                if (goal.autonomyEnabled) Text(l.zyGoalFollowupEditNote, style: Theme.of(ctx).textTheme.bodySmall),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(l.commonCancel)),
            FilledButton(
              key: const ValueKey('goal-edit-save'),
              onPressed:
                  title.trim().isEmpty ||
                      title.trim().length > 140 ||
                      description.trim().length > 2000 ||
                      next.trim().length > 500 ||
                      (title.trim() == goal.title &&
                          description.trim() == goal.description &&
                          next.trim() == goal.nextStep)
                  ? null
                  : () => Navigator.pop(ctx, (title: title, description: description, next: next)),
              child: Text(l.commonSave),
            ),
          ],
        ),
      ),
    );
    if (result == null || !owns() || _busy.contains(goal.id)) return;
    setState(() {
      _busy.add(goal.id);
      _editNotices.remove(goal.id);
    });
    try {
      final verified = await api.updateGoalDetails(
        goal.id,
        expectedUpdatedAt: version,
        title: result.title,
        description: result.description,
        nextStep: result.next,
      );
      if (!mounted || !owns()) return;
      ref.read(zyGoalsProvider.notifier).replaceItem(verified);
      setState(() => _editNotices[goal.id] = (text: l.zyGoalFollowupEditSaved, error: false));
    } catch (e) {
      if (mounted && owns()) {
        final message = l.zyActionFailed(zyActionErrorMessage(context, e));
        setState(() => _editNotices[goal.id] = (text: message, error: true));
        if (e is ZyLifeException && e.conflict) {
          // Re-read actual current version, never silently apply stale fields.
          unawaited(ref.read(zyGoalsProvider.notifier).refresh());
        }
      }
    } finally {
      if (mounted && host == ref.read(activeHostProvider)) {
        setState(() => _busy.remove(goal.id));
      }
    }
  }

  Future<void> _enableAutonomy(ZyGoal goal) async {
    if (_busy.contains(goal.id)) return;
    final host = ref.read(activeHostProvider), api = ref.read(zyLifeApiProvider);
    var autoComplete = false;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: Text(context.l10n.zyGoalAutonomyEnableTitle),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(goal.title, style: const TextStyle(fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                Text(context.l10n.zyGoalAutonomyEnableBody),
                const SizedBox(height: 8),
                CheckboxListTile(
                  key: const ValueKey('home-goal-autonomy-autocomplete'),
                  contentPadding: EdgeInsets.zero,
                  value: autoComplete,
                  onChanged: (value) => setDialogState(() => autoComplete = value == true),
                  title: Text(context.l10n.zyGoalAutonomyAutoComplete),
                  subtitle: Text(context.l10n.zyGoalAutonomyAutoCompleteHint),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(context.l10n.zyGoalAutonomyCancel)),
            FilledButton(
              key: const ValueKey('home-goal-autonomy-enable-confirm'),
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(context.l10n.zyGoalAutonomyEnableConfirm),
            ),
          ],
        ),
      ),
    );
    if (!mounted ||
        confirmed != true ||
        host != ref.read(activeHostProvider) ||
        !identical(api, ref.read(zyLifeApiProvider))) {
      return;
    }
    await _autonomyAction(goal, 'enable', autoComplete: autoComplete);
  }

  Future<void> _revokeAutonomy(ZyGoal goal) async {
    if (_busy.contains(goal.id)) return;
    final host = ref.read(activeHostProvider), api = ref.read(zyLifeApiProvider);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.l10n.zyGoalAutonomyRevokeTitle),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(goal.title, style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 6),
            Text(context.l10n.zyGoalAutonomyRevokeBody),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(context.l10n.zyGoalAutonomyCancel)),
          FilledButton(
            key: const ValueKey('home-goal-autonomy-revoke-confirm'),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(context.l10n.zyGoalAutonomyRevokeConfirm),
          ),
        ],
      ),
    );
    if (!mounted ||
        ok != true ||
        host != ref.read(activeHostProvider) ||
        !identical(api, ref.read(zyLifeApiProvider))) {
      return;
    }
    await _autonomyAction(goal, 'revoke');
  }

  Future<void> _autonomyAction(ZyGoal goal, String action, {bool? autoComplete}) async {
    if (_busy.contains(goal.id)) return;
    final host = ref.read(activeHostProvider), api = ref.read(zyLifeApiProvider);
    bool owns() => mounted && host == ref.read(activeHostProvider) && identical(api, ref.read(zyLifeApiProvider));
    setState(() => _busy.add(goal.id));
    final l = context.l10n;
    try {
      final confirmed = await ref
          .read(zyLifeActionsProvider)
          .updateGoalAutonomy(
            goal.id,
            action,
            autoComplete: autoComplete,
            expectedPolicyVersion: goal.autonomyPolicyVersion,
          );
      if (!mounted || !owns()) return;
      if (goal.followup != null && confirmed.followup == null) {
        await _refresh();
        if (!mounted || !owns()) return;
      }
      showZySnack(context, switch (action) {
        'enable' => l.zyGoalAutonomyEnabled,
        'pause' => l.zyGoalAutonomyPaused,
        'resume' => l.zyGoalAutonomyResumed,
        'revoke' => l.zyGoalAutonomyRevoked,
        _ => l.zyGoalAutonomyUpdated,
      });
    } catch (error) {
      if (!mounted || !owns()) return;
      showZySnack(context, l.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (owns()) setState(() => _busy.remove(goal.id));
    }
  }

  Future<void> _goalAction(ZyGoal goal, String action) async {
    if (_busy.contains(goal.id)) return;
    setState(() => _busy.add(goal.id));
    final l = context.l10n;
    try {
      if (action == 'work') {
        final api = ref.read(zyLifeApiProvider);
        final ok = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('交给 Work 研究？'),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('${goal.title}\n将使用已授权的模型和额度，结果回到聊天和目标。涉及发送、购买或账户操作仍需另行确认。'),
                  if (goal.targetUrls.isNotEmpty) const Text('允许浏览器访问以下网址'),
                  for (final target in goal.targetUrls) SelectableText(target),
                ],
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('确认交办')),
            ],
          ),
        );
        if (!mounted || ok != true || !identical(api, ref.read(zyLifeApiProvider))) return;
        final chat = await growthChat(ref);
        if (!mounted || !chat.current()) return;
        await api.goalToWork(
          goal.id,
          chat.chatId,
          confirmedTargets: goal.targetUrls,
          expectedVersion: goal.proposalVersion,
        );
        if (!mounted || !chat.current()) return;
        ref.invalidate(zyGoalsProvider);
        ref.invalidate(zyFeedProvider);
        showZySnack(context, '已交给 Work，完成后回到原聊天');
        return;
      }
      await ref.read(zyLifeActionsProvider).goalAction(goal.id, action);
      if (!mounted) return;
      showZySnack(context, switch (action) {
        'pause' => l.zyGoalPaused,
        'resume' => l.zyGoalResumed,
        'complete' => l.zyGoalCompleted,
        _ => l.zyGoalResumed,
      });
    } catch (error) {
      if (!mounted) return;
      showZySnack(context, l.zyActionFailed(zyActionErrorMessage(context, error)));
    } finally {
      if (mounted) setState(() => _busy.remove(goal.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    ref.listen(activeHostProvider, (previous, next) {
      if (previous == null || previous == next || !mounted) return;
      // Form and result are local to one Host. Preserve a draft rather than
      // accidentally creating it in another host after a connection switch.
      _drafts[previous] = (title: _title.text, category: _category);
      final draft = _drafts[next];
      setState(() {
        ++_createEpoch;
        _busy.clear();
        _editNotices.clear();
        _creating = false;
        _title.text = draft?.title ?? '';
        _category = draft?.category ?? 'other';
        _titleError = null;
        _createNotice = null;
        _createNoticeError = false;
        _createUnconfirmed = false;
      });
    });
    final async = zyLifeVisibleList(ref.watch(zyGoalsProvider), ref.watch(activeHostProvider));
    final catalog = ref.watch(zyLifeCatalogProvider);
    final globalStates = (async.value?.items ?? const <ZyGoal>[])
        .map((g) => g.followup?.globalEnabled)
        .whereType<bool>()
        .toSet();
    final globalEnabled = globalStates.length == 1 ? globalStates.single : null;
    // Manual creation is an independent native store write. A failed or
    // slow list read is not a reason to hide the form once the Host has
    // confirmed the service contract.
    final canCreate = async.hasValue || (catalog.hasValue && !catalog.isLoading && !catalog.hasError);
    final unavailable = async.hasError && !canCreate;
    final categories = [
      ('study', l.homeGoalCatStudy, 'home-goal-cat-study'),
      ('work', l.homeGoalCatWork, 'home-goal-cat-work'),
      ('health', l.homeGoalCatHealth, 'home-goal-cat-health'),
      ('finance', l.homeGoalCatFinance, 'home-goal-cat-finance'),
      ('other', l.homeGoalCatCustom, 'home-goal-cat-custom'),
    ];
    return GrowthFrame(
      tab: 'goals',
      title: l.navGoals,
      onOpenLeft: widget.onOpenLeft,
      busy: async.isLoading && async.hasValue,
      onRefresh: _refresh,
      onOpenSettings: _openFollowupSettings,
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            if (!canCreate && async.isLoading)
              const GrowthSkeleton(tab: 'goals')
            else if (unavailable)
              GrowthUnavailable(
                tab: 'goals',
                error: async.error!,
                fallback: ZyLifeErrorView(error: async.error!, onRetry: _retry),
              )
            else ...[
              if (globalEnabled != null) ...[
                Container(
                  key: const ValueKey('goal-global-followup'),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                  decoration: BoxDecoration(
                    color: theme.colorScheme.surfaceContainerLow,
                    borderRadius: AppShape.radiusLg,
                  ),
                  child: Row(
                    children: [
                      Icon(
                        globalEnabled ? Icons.schedule : Icons.pause_circle_outline,
                        size: 18,
                        color: chatStatusPalette(
                          context,
                          globalEnabled ? ChatStatusTone.success : ChatStatusTone.warning,
                        ).accent,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          globalEnabled ? l.zyGoalFollowupGlobalOn : l.zyGoalFollowupGlobalOff,
                          style: theme.textTheme.bodySmall,
                        ),
                      ),
                      TextButton(onPressed: _openFollowupSettings, child: Text(l.zyGoalFollowupSettings)),
                    ],
                  ),
                ),
                const SizedBox(height: 12),
              ],
              Text(
                l.homeGoalsCreate,
                style: theme.textTheme.titleSmall?.copyWith(color: colors.textTertiary, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 8),
              TextField(
                key: const ValueKey('home-goals-title'),
                controller: _title,
                focusNode: _titleFocus,
                enabled: !_creating,
                onChanged: (_) {
                  if (_titleError == null && _createNotice == null && !_createUnconfirmed) return;
                  setState(() {
                    _titleError = null;
                    _createNotice = null;
                    _createUnconfirmed = false;
                  });
                },
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => _createGoal(),
                decoration: InputDecoration(
                  hintText: l.zyGoalTitleHint,
                  errorText: _titleError,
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
                ),
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final (value, label, key) in categories)
                    ChoiceChip(
                      key: ValueKey(key),
                      label: Text(label),
                      selected: _category == value,
                      onSelected: _creating
                          ? null
                          : (_) => setState(() {
                              if (_category != value) {
                                _category = value;
                                _createNotice = null;
                                _createUnconfirmed = false;
                              }
                            }),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              Align(
                alignment: Alignment.centerLeft,
                child: FilledButton.icon(
                  key: const ValueKey('home-goals-create'),
                  onPressed: _creating ? null : _createGoal,
                  icon: _creating
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(AppIcons.goal, size: 17),
                  label: Text(_creating ? l.zyGoalCreating : (_createUnconfirmed ? l.zyGoalRetryCreate : l.zyGoalAdd)),
                ),
              ),
              if (_createNotice != null)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Semantics(
                    liveRegion: true,
                    child: Row(
                      key: const ValueKey('home-goals-create-receipt'),
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(
                          _createNoticeError ? Icons.info_outline : Icons.check_circle_outline,
                          size: 18,
                          color: _createNoticeError ? theme.colorScheme.error : colors.success,
                        ),
                        const SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            _createNotice!,
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: _createNoticeError ? theme.colorScheme.error : colors.success,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              const SizedBox(height: 18),
              if (async.isLoading && !async.hasValue)
                const GrowthSkeleton(tab: 'goals', goalForm: false)
              else if (_createUnconfirmed && async.value?.items.isEmpty == true)
                // The previously empty snapshot cannot establish that an
                // unsettled write created nothing. The receipt above owns
                // the state until it has been confirmed.
                const SizedBox.shrink()
              else
                ZyLifeListBody<ZyGoal>(
                  async: async,
                  onRetry: _retry,
                  loadingKey: const ValueKey('zy-goals-loading'),
                  emptyKey: const ValueKey('zy-goals-empty'),
                  emptyTitle: l.homeGoalsEmpty,
                  emptyHint: l.zyGoalsEmptyHint,
                  onLoadMore: () => ref.read(zyGoalsProvider.notifier).loadMore(),
                  itemBuilder: (context, items) => [
                    for (final goal in items)
                      _GoalRow(
                        goal: goal,
                        busy: _busy.contains(goal.id),
                        editNotice: _editNotices[goal.id],
                        onWork: () => _goalAction(goal, 'work'),
                        onEdit: () => _editDetails(goal),
                        onPause: () => _goalAction(goal, 'pause'),
                        onResume: () => _goalAction(goal, 'resume'),
                        onComplete: () => _goalAction(goal, 'complete'),
                        onAutonomyEnable: () => _enableAutonomy(goal),
                        onAutonomyPause: () => _autonomyAction(goal, 'pause'),
                        onAutonomyResume: () => _autonomyAction(goal, 'resume'),
                        onAutonomyRevoke: () => _revokeAutonomy(goal),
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

String? _zyAutonomyLabel(L10n l, ZyGoal goal) {
  final follow = goal.followup;
  if (follow != null) {
    return switch (follow.state) {
      'manual' => l.zyGoalFollowupManual,
      'disabled' => l.zyGoalFollowupDisabled,
      'blocked' => l.zyGoalAutonomyTagBlocked,
      'scheduled' => l.zyGoalFollowupScheduled,
      'executing' => l.zyGoalFollowupExecuting,
      'paused' => l.zyGoalAutonomyTagPaused,
      'completed' => l.zyGoalFollowupCompleted,
      _ => null,
    };
  }
  // A legacy host's authorization alone is not evidence a timer/model is
  // actually running. Preserve real task states but label idle conservatively.
  return switch (goal.autonomyState) {
    'idle' || 'planning' => goal.autonomyEnabled ? l.zyGoalFollowupLegacy : null,
    'running' || 'verifying' => goal.autonomyEnabled ? l.zyGoalAutonomyTagRunning : null,
    'waiting' => l.zyGoalAutonomyTagWaiting,
    'needs_owner' =>
      goal.autonomyBlockedReason == 'owner-confirm-required'
          ? l.zyGoalAutonomyTagNeedsConfirm
          : l.zyGoalAutonomyTagNeedsOwner,
    'blocked' => l.zyGoalAutonomyTagBlocked,
    'paused' => l.zyGoalAutonomyTagPaused,
    'revoked' => l.zyGoalAutonomyTagRevoked,
    _ => null,
  };
}

String? _followupReason(L10n l, String? code) => switch (code) {
  null => null,
  'goal-autonomy-not-enabled' => l.zyGoalFollowupManualReason,
  'goals-disabled' => l.zyGoalFollowupGoalsOff,
  'schedule-disabled' => l.zyGoalFollowupScheduleOff,
  'emergency-stopped' => l.zyGoalFollowupStopped,
  'model-not-configured' => l.zyGoalFollowupNoModel,
  'model-unavailable' => l.zyGoalFollowupModelUnavailable,
  'goal-planner-unavailable' => l.zyGoalFollowupPlannerUnavailable,
  'owner-paused' => l.zyGoalFollowupOwnerPaused,
  'goal-updated-reapproval-required' => l.zyGoalFollowupReapproval,
  'owner-confirm-required' => l.zyGoalAutonomyTagNeedsConfirm,
  'growth-request-invalid-await-owner' => l.zyGoalFollowupInvalidModel,
  'growth-model-purpose-not-authorized' => l.zyGoalFollowupModelGrant,
  'paid-authorization-required' || 'unknown-cost-not-authorized' => l.zyGoalFollowupCostGrant,
  'model-budget-exhausted' => l.zyGoalFollowupBudget,
  'not-due' => l.zyGoalFollowupNotDue,
  'goal-step-waiting' => l.zyGoalFollowupStepWaiting,
  _ => l.zyGoalFollowupUnknown,
};

class _GoalFollowupDetails extends StatelessWidget {
  const _GoalFollowupDetails(this.goal);
  final ZyGoal goal;
  @override
  Widget build(BuildContext context) {
    final l = context.l10n, f = goal.followup;
    if (f == null) {
      final t = goal.autonomyNextEvaluateAt;
      if (!goal.autonomyEnabled || t == null) return const SizedBox.shrink();
      final local = t.toLocal(), m = MaterialLocalizations.of(context);
      return Padding(
        padding: const EdgeInsets.only(top: 5),
        child: Text(
          '${l.zyGoalFollowupNextCheck} ${m.formatShortDate(local)} ${m.formatTimeOfDay(TimeOfDay.fromDateTime(local))} · ${l.zyGoalFollowupLegacy}',
          style: Theme.of(context).textTheme.bodySmall,
        ),
      );
    }
    if (f.state == 'manual' || f.state == 'completed') return const SizedBox.shrink();
    final reason = _followupReason(l, f.reason);
    final tone = switch (f.state) {
      'blocked' || 'disabled' || 'paused' => ChatStatusTone.warning,
      'scheduled' => ChatStatusTone.info,
      'executing' => ChatStatusTone.reply,
      _ => ChatStatusTone.neutral,
    };
    final palette = chatStatusPalette(context, tone);
    String date(DateTime t) {
      final local = t.toLocal(), m = MaterialLocalizations.of(context);
      return '${m.formatShortDate(local)} ${m.formatTimeOfDay(TimeOfDay.fromDateTime(local), alwaysUse24HourFormat: MediaQuery.alwaysUse24HourFormatOf(context))}';
    }

    final cost = switch (f.modelCostClass) {
      'free' => l.zyGoalFollowupCostFree,
      'paid' => l.zyGoalFollowupCostPaid,
      'unknown' => l.zyGoalFollowupCostUnknown,
      _ => null,
    };
    final lines = [
      ?reason,
      if (f.lastReason != null && f.lastReason != reason) '${l.zyGoalFollowupLastReason} ${f.lastReason}',
      if (f.planObjective != null) '${l.zyGoalFollowupPlan}: ${f.planObjective}',
      if (f.planCriteria != null) '${l.zyGoalFollowupCriteria}: ${f.planCriteria}',
      if (f.planStatus != null)
        '${l.zyGoalFollowupStepState}: ${switch (f.planStatus) {
          'planned' || 'proposed' => l.zyGoalFollowupScheduled,
          'running' || 'dispatched' => l.zyGoalFollowupExecuting,
          'verified' || 'completed' => l.zyGoalFollowupCompleted,
          'waiting' => l.zyGoalAutonomyTagWaiting,
          'blocked' || 'failed' => l.zyGoalAutonomyTagBlocked,
          'paused' => l.zyGoalAutonomyTagPaused,
          _ => l.zyGoalFollowupLegacy,
        }}',
      if (f.nextEvaluateAt != null) '${l.zyGoalFollowupNextCheck} ${date(f.nextEvaluateAt!)}',
      if (f.nextSchedulerAt != null && f.nextEvaluateAt == null)
        '${l.zyGoalFollowupSchedulerCheck} ${date(f.nextSchedulerAt!)}',
      '${l.zyGoalFollowupRemaining} ${f.budgetRemaining}${cost == null ? '' : ' · $cost'}',
    ];
    return Container(
      key: ValueKey('goal-followup-${goal.id}'),
      padding: const EdgeInsets.all(8),
      margin: const EdgeInsets.only(top: 6),
      decoration: BoxDecoration(color: palette.background, borderRadius: BorderRadius.circular(9)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            f.state == 'blocked' || f.state == 'disabled' ? Icons.info_outline : Icons.schedule,
            color: palette.foreground,
            size: 16,
          ),
          const SizedBox(width: 7),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final line in lines)
                  Text(line, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: palette.foreground)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _GoalRow extends StatelessWidget {
  const _GoalRow({
    required this.goal,
    required this.busy,
    this.editNotice,
    required this.onWork,
    required this.onEdit,
    required this.onPause,
    required this.onResume,
    required this.onComplete,
    required this.onAutonomyEnable,
    required this.onAutonomyPause,
    required this.onAutonomyResume,
    required this.onAutonomyRevoke,
  });

  final ZyGoal goal;
  final bool busy;
  final ({String text, bool error})? editNotice;
  final VoidCallback onWork;
  final VoidCallback onEdit;
  final VoidCallback onPause;
  final VoidCallback onResume;
  final VoidCallback onComplete;
  final VoidCallback onAutonomyEnable;
  final VoidCallback onAutonomyPause;
  final VoidCallback onAutonomyResume;
  final VoidCallback onAutonomyRevoke;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final done = goal.phase == 'completed';
    final paused = goal.phase == 'paused';
    final autonomyLabel = _zyAutonomyLabel(l, goal);
    return Column(
      key: ValueKey('zy-goal-item-${goal.id}'),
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
                      done ? AppIcons.checkboxOn : AppIcons.checkboxOff,
                      size: 20,
                      color: done ? theme.colorScheme.primary : colors.textTertiary,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                goal.title,
                                style: theme.textTheme.bodyLarge?.copyWith(
                                  fontWeight: FontWeight.w500,
                                  decoration: done ? TextDecoration.lineThrough : null,
                                ),
                              ),
                            ),
                            Text(
                              zyGoalPhaseLabel(l, goal.phase),
                              style: theme.textTheme.labelMedium?.copyWith(
                                color: done
                                    ? colors.textTertiary
                                    : paused
                                    ? colors.warning
                                    : theme.colorScheme.primary,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 5),
                        Wrap(
                          spacing: 6,
                          runSpacing: 4,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            ZyTag(label: zyGoalStageLabel(l, goal.stage)),
                            ZyTag(label: zyGoalCategoryLabel(l, goal.category)),
                            if (goal.sourceKind == 'idea') ZyTag(label: l.zyGoalFromIdea),
                            if (goal.workTaskId != null) ZyTag(label: l.zyGoalHasWork),
                            if (goal.important) ZyTag(label: l.zyGoalImportant),
                            if (autonomyLabel != null)
                              ZyTag(
                                label: autonomyLabel,
                                color: goal.followup == null
                                    ? null
                                    : chatStatusPalette(context, switch (goal.followup!.state) {
                                        'scheduled' => ChatStatusTone.info,
                                        'executing' => ChatStatusTone.reply,
                                        'completed' => ChatStatusTone.success,
                                        'blocked' || 'disabled' || 'paused' => ChatStatusTone.warning,
                                        _ => ChatStatusTone.neutral,
                                      }).accent,
                              ),
                          ],
                        ),
                        _GoalFollowupDetails(goal),
                        if (goal.description.trim().isNotEmpty) ...[
                          const SizedBox(height: 5),
                          Text(
                            goal.description,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        if (goal.nextStep.trim().isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text(
                            l.zyGoalNextStep(goal.nextStep),
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        if (goal.updatedAtVersion != null)
                          Align(
                            alignment: Alignment.centerLeft,
                            child: TextButton.icon(
                              key: ValueKey('home-goal-edit-${goal.id}'),
                              onPressed: busy ? null : onEdit,
                              icon: const Icon(Icons.edit_outlined, size: 16),
                              label: Text(l.zyGoalFollowupEdit),
                            ),
                          ),
                        if (editNotice case final receipt?)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 4),
                            child: Semantics(
                              liveRegion: true,
                              child: Text(
                                receipt.text,
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: receipt.error ? theme.colorScheme.error : colors.success,
                                ),
                              ),
                            ),
                          ),
                        if (!done && !paused && goal.workTaskId == null)
                          TextButton.icon(
                            onPressed: busy ? null : onWork,
                            icon: const Icon(Icons.assignment_outlined, size: 16),
                            label: const Text('交给 Work'),
                          ),
                        if (goal.latestEvidence != null) ...[
                          const SizedBox(height: 4),
                          Text(
                            goal.latestEvidence!,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                          ),
                        ],
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            Text(
                              l.zyGoalEvidence(goal.evidenceCount),
                              style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                            ),
                            const Spacer(),
                            if (!done && !paused)
                              _GoalAction(
                                key: ValueKey('home-goal-pause-${goal.id}'),
                                label: l.zyGoalPause,
                                onPressed: busy ? null : onPause,
                              ),
                            if (!done && !paused)
                              _GoalAction(
                                key: ValueKey('home-goal-complete-${goal.id}'),
                                label: l.zyGoalComplete,
                                onPressed: busy ? null : onComplete,
                              ),
                            if (paused)
                              _GoalAction(
                                key: ValueKey('home-goal-resume-${goal.id}'),
                                label: l.zyGoalResume,
                                onPressed: busy ? null : onResume,
                              ),
                          ],
                        ),
                        if (!done && !paused) ...[
                          const SizedBox(height: 4),
                          Wrap(
                            spacing: 4,
                            runSpacing: 4,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              if (!goal.autonomyEnabled)
                                _GoalAction(
                                  key: ValueKey('home-goal-autonomy-enable-${goal.id}'),
                                  label: l.zyGoalAutonomyEnable,
                                  onPressed: busy ? null : onAutonomyEnable,
                                )
                              else ...[
                                if (goal.autonomyState == 'paused')
                                  _GoalAction(
                                    key: ValueKey('home-goal-autonomy-resume-${goal.id}'),
                                    label: l.zyGoalAutonomyResume,
                                    onPressed: busy ? null : onAutonomyResume,
                                  )
                                else if (![
                                  'needs_owner',
                                  'revoked',
                                  'disabled',
                                  'completed',
                                  'verifying',
                                ].contains(goal.autonomyState))
                                  _GoalAction(
                                    key: ValueKey('home-goal-autonomy-pause-${goal.id}'),
                                    label: l.zyGoalAutonomyPause,
                                    onPressed: busy ? null : onAutonomyPause,
                                  ),
                                if (goal.autonomyState != 'revoked')
                                  _GoalAction(
                                    key: ValueKey('home-goal-autonomy-revoke-${goal.id}'),
                                    label: l.zyGoalAutonomyRevoke,
                                    onPressed: busy ? null : onAutonomyRevoke,
                                  ),
                              ],
                            ],
                          ),
                        ],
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

class _GoalAction extends StatelessWidget {
  const _GoalAction({super.key, required this.label, required this.onPressed});

  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return TextButton(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        foregroundColor: DshColors.of(context).textTertiary,
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        minimumSize: const Size(0, 32),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        textStyle: theme.textTheme.labelMedium,
      ),
      child: Text(label),
    );
  }
}
