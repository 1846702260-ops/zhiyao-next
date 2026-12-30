import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../common/header_action.dart';
import '../pets/pet_perch.dart';
import '../pets/pet_stage.dart';
import '../shell/home_header.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// Title/hint/icon for the three distinct non-ready service states.
({String title, String hint, IconData icon, String key}) zyServiceErrorInfo(BuildContext context, Object error) {
  final l = context.l10n;
  return switch (error) {
    ZyLifeHostUnavailable() => (
      title: l.zyNoHostTitle,
      hint: l.zyNoHostHint,
      icon: Icons.cloud_off_outlined,
      key: 'zy-error-host',
    ),
    ZyLifeUnsupported() => (
      title: l.zyUnsupportedTitle,
      hint: l.zyUnsupportedHint,
      icon: Icons.extension_off_outlined,
      key: 'zy-error-unsupported',
    ),
    ZyLifeException(:final message) => (
      title: l.zyLoadFailedTitle,
      hint: l.zyLoadFailedHint(message),
      icon: Icons.error_outline,
      key: 'zy-error-failed',
    ),
    _ => (
      title: l.zyLoadFailedTitle,
      hint: l.zyLoadFailedHint(_brief(error)),
      icon: Icons.error_outline,
      key: 'zy-error-failed',
    ),
  };
}

String _brief(Object error) {
  final text = error.toString();
  return text.length > 160 ? '${text.substring(0, 160)}…' : text;
}

/// Honest service-state block: no host / no zy-life/1 / request failure, each
/// with its own explanation and a real retry button (never an empty list).
class ZyLifeErrorView extends StatelessWidget {
  const ZyLifeErrorView({super.key, required this.error, required this.onRetry});

  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final info = zyServiceErrorInfo(context, error);
    return Padding(
      key: ValueKey(info.key),
      padding: const EdgeInsets.symmetric(vertical: 44, horizontal: 12),
      child: Column(
        children: [
          Icon(info.icon, size: 30, color: colors.textTertiary),
          const SizedBox(height: 12),
          Text(info.title, textAlign: TextAlign.center, style: theme.textTheme.titleMedium),
          const SizedBox(height: 6),
          Text(
            info.hint,
            textAlign: TextAlign.center,
            style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
          ),
          const SizedBox(height: 14),
          TextButton(key: const ValueKey('zy-retry'), onPressed: onRetry, child: Text(l.zyRetry)),
        ],
      ),
    );
  }
}

String zyActionErrorMessage(BuildContext context, Object error) {
  final l = context.l10n;
  if (error is ZyLifeHostUnavailable) return l.zyNoHostTitle;
  if (error is ZyLifeUnsupported) return l.zyUnsupportedTitle;
  if (error is ZyLifeException) return error.message;
  return _brief(error);
}

/// Loading / typed error / empty / list, shared by the three growth pages.
class ZyLifeListBody<T> extends StatelessWidget {
  const ZyLifeListBody({
    super.key,
    required this.async,
    required this.onRetry,
    required this.emptyKey,
    required this.emptyTitle,
    required this.emptyHint,
    required this.itemBuilder,
    required this.onLoadMore,
    required this.loadingKey,
  });

  final AsyncValue<ZyLifeListState<T>> async;
  final Future<void> Function() onRetry;
  final Key emptyKey;
  final String emptyTitle;
  final String emptyHint;
  final List<Widget> Function(BuildContext context, List<T> items) itemBuilder;
  final VoidCallback onLoadMore;
  final Key loadingKey;

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    return async.when(
      loading: () => Padding(
        key: loadingKey,
        padding: const EdgeInsets.symmetric(vertical: 48),
        child: const Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))),
      ),
      error: (error, _) => ZyLifeErrorView(error: error, onRetry: onRetry),
      data: (state) {
        if (state.items.isEmpty) {
          return Padding(
            key: emptyKey,
            padding: const EdgeInsets.symmetric(vertical: 44, horizontal: 12),
            child: Column(
              children: [
                Text(emptyTitle, textAlign: TextAlign.center, style: theme.textTheme.titleMedium),
                const SizedBox(height: 8),
                Text(
                  emptyHint,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                ),
              ],
            ),
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ...itemBuilder(context, state.items),
            if (state.loadMoreError != null)
              Center(
                child: TextButton(
                  key: const ValueKey('zy-load-more-retry'),
                  onPressed: onLoadMore,
                  child: Text(l.zyLoadMoreFailed),
                ),
              )
            else if (state.hasMore)
              Center(
                child: state.loadingMore
                    ? const Padding(
                        padding: EdgeInsets.all(12),
                        child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                      )
                    : TextButton(key: const ValueKey('zy-load-more'), onPressed: onLoadMore, child: Text(l.zyLoadMore)),
              ),
          ],
        );
      },
    );
  }
}

/// Small thin-outline label used for verification / status / phase.
class ZyTag extends StatelessWidget {
  const ZyTag({super.key, required this.label, this.color});

  final String label;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final fg = color ?? colors.textTertiary;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(5),
        border: Border.all(color: fg.withValues(alpha: 0.45), width: 0.6),
      ),
      child: Text(label, style: theme.textTheme.labelSmall?.copyWith(color: fg, fontSize: 11, height: 1.2)),
    );
  }
}

String zyVerificationLabel(L10n l, String? value) => switch (value) {
  'verified' => l.zyFeedVerified,
  'corrected' => l.zyFeedCorrected,
  'rumor' => l.zyFeedRumor,
  _ => l.zyFeedUnverified,
};

String zyIdeaStatusLabel(L10n l, String status) => switch (status) {
  'adopted' => l.zyIdeaStatusAdopted,
  'parked' => l.zyIdeaStatusParked,
  'converted' => l.zyIdeaStatusConverted,
  'archived' => l.zyIdeaStatusArchived,
  _ => l.zyIdeaStatusOpen,
};

String zyGoalStageLabel(L10n l, String stage) => switch (stage) {
  'in_progress' => l.zyGoalStageInProgress,
  'review' => l.zyGoalStageReview,
  'done' => l.zyGoalStageDone,
  'blocked' => l.zyGoalStageBlocked,
  _ => l.zyGoalStagePlanned,
};

String zyGoalPhaseLabel(L10n l, String phase) => switch (phase) {
  'paused' => l.zyGoalPhasePaused,
  'completed' => l.zyGoalPhaseCompleted,
  _ => l.zyGoalPhaseActive,
};

String zyGoalCategoryLabel(L10n l, String category) => switch (category) {
  'study' => l.homeGoalCatStudy,
  'work' => l.homeGoalCatWork,
  'health' => l.homeGoalCatHealth,
  'finance' => l.homeGoalCatFinance,
  'other' => l.homeGoalCatCustom,
  _ => category,
};

/// Refresh button in a page header row.
class ZyRefreshButton extends StatelessWidget {
  const ZyRefreshButton({super.key, required this.onPressed, this.busy = false});

  final VoidCallback onPressed;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return HeaderAction(
      onTap: busy ? null : onPressed,
      tooltip: context.l10n.zyRefresh,
      icon: Icons.refresh,
    );
  }
}

void showZySnack(BuildContext context, String message) {
  final messenger = ScaffoldMessenger.maybeOf(context);
  if (messenger == null) return;
  messenger
    ..removeCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

class GrowthFrame extends StatelessWidget {
  const GrowthFrame({
    super.key,
    required this.tab,
    required this.title,
    required this.onOpenLeft,
    required this.busy,
    required this.onRefresh,
    this.onOpenSettings,
    required this.body,
  });
  final String tab;
  final String title;
  final VoidCallback? onOpenLeft;
  final bool busy;
  final Future<void> Function() onRefresh;
  final VoidCallback? onOpenSettings;
  final Widget body;

  @override
  Widget build(BuildContext context) => Scaffold(
    key: ValueKey('home-$tab-page'),
    backgroundColor: Colors.transparent,
    body: SafeArea(
      bottom: false,
      child: Column(
        children: [
          HomePetBar(
            child: Row(
              children: [
                if (onOpenLeft != null)
                  HeaderAction(
                    key: ValueKey('home-$tab-menu'),
                    onTap: onOpenLeft,
                    icon: AppIcons.menu,
                    tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                  ),
                const SizedBox(width: 8),
                Expanded(
                  child: Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600),
                    ),
                  ),
                ),
                const Spacer(),
                ZyRefreshButton(key: ValueKey('home-$tab-refresh'), busy: busy, onPressed: onRefresh),
                if (onOpenSettings != null)
                  HeaderAction(
                    key: ValueKey('home-$tab-growth-settings'),
                    onTap: onOpenSettings,
                    icon: AppIcons.settings,
                    tooltip: tab == 'feed' ? '动态探索设置' : '后台探索设置',
                  ),
              ],
            ),
          ),
          if (PetPerchScope.maybeOf(context) != null) const PetHeaderSlot(activity: null),
          Expanded(child: body),
        ],
      ),
    ),
  );
}


/// The absence of a useful proposal is a result, not successful production.
String? zyZeroOutputMessage(BuildContext context, String? reason, {bool unknownAsUnverified=true}) {
  final zh = Localizations.localeOf(context).languageCode.startsWith('zh');
  final text = switch (reason) {
    'no-public-query-or-source' => ('暂无可用的公开查询或来源','No usable public query or source'),
    'search-budget-denied' => ('本轮搜索额度不足，未取得公开资料','Search allowance exhausted; no public material obtained'),
    'search-provider-unavailable' => ('搜索服务不可用，未取得公开资料','Search provider unavailable; no public material obtained'),
    'no-acceptable-source' => ('未找到符合要求的公开来源','No acceptable public sources found'),
    'source-check-empty' => ('公开来源读取或核验后没有可用资料','No usable material after reading or verifying sources'),
    'source-no-longer-open' => ('原证据已不再开放，本轮不使用','Original evidence is no longer open; not used'),
    'no-editorial-item' => ('未形成符合要求的动态内容','No qualifying feed item was produced'),
    'no-owner-needs' => ('未发现适合继续准备的开放需求','No eligible open owner need found'),
    'no-eligible-evidence' => ('暂无符合要求的来源证据','No eligible source evidence found'),
    'owner-memory-disabled' => ('主人未启用记忆来源，本轮未使用','Owner memory sources are disabled; not used'),
    'native-memos-not-ready' => ('原生记忆尚未就绪，本轮无法核实机会','Native memory is not ready; opportunities unverified'),
    'budget<2' => ('后台调用额度不足，具体所需见预检','Background allowance insufficient; see call preflight'),
    'model-not-configured' => ('后台模型尚未配置，本轮未生成','Background model not configured; nothing generated'),
    'model-output-limit' => ('模型输出达到上限，本轮未生成可靠内容','Model output limit reached; no reliable item was produced'),
    'invalid-json' => ('模型返回无法解析，本轮未生成可靠内容','Model output could not be parsed; no reliable item produced'),
    'suppressed-by-current-policy' => ('本轮候选被当前主人规则抑制','Current owner rules suppressed the candidates'),
    'candidate-not-admissible' => ('候选未通过来源或内容核验','Candidates did not meet the evidence or content requirements'),
    'publication-limit' => ('达到本轮发布上限，本次没有新增','Reached this run’s publication limit; nothing new published'),
    'no-opportunities' || 'no-new-signal' => ('暂无新的机会线索','No new opportunity signal'),
    'search-provider-rate-limited' => ('免费搜索服务商临时限流，未取得可核实资料','Free search provider rate limited; no verified material'),
    'search-provider-empty' => ('搜索没有返回可核实的资料','Search returned no verifiable material'),
    'search-scope-denied' => ('当前主人授权范围未允许此来源','The source is outside the current owner grant'),
    'no-grounded-item' => ('资料不足以形成可靠成果','Insufficient evidence for a reliable result'),
    'model-found-no-opportunity' => ('没有发现值得打扰你的新机会','No new opportunity worth your attention'),
    'already-covered' => ('已有相似内容或相关任务','Similar information or work already exists'),
    'memos-source-changed' => ('记忆来源已变化，本轮不使用旧证据','Memory sources changed; old evidence was not used'),
    _ => null,
  };
  if (text != null) return zh ? text.$1 : text.$2;
  return !unknownAsUnverified || reason == null || reason.isEmpty ? null :
      (zh ? '本轮未产生可确认的新内容，具体原因待核实' : 'No confirmed new content; exact reason unverified');
}
