import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/zy_life_state.dart';
import '../../zy_life/zy_life_api.dart';
import '../features/owner_model_budget_page.dart';

/// Fresh on-demand owner-authenticated read; no speculative network/model
/// probes. The existing catalog remains the single source of declared powers.
final museRuntimeCatalogProvider = FutureProvider.autoDispose<ZyLifeCatalog>((ref) async {
  return ref.watch(zyLifeApiProvider).catalog();
}, retry: (_, __) => null);

class MuseRuntimeCapabilitiesTile extends StatelessWidget {
  const MuseRuntimeCapabilitiesTile({super.key});

  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return ListTile(
      key: const ValueKey('muse-runtime-capabilities'),
      leading: const Icon(Icons.fact_check_outlined),
      title: Text(zh ? '运行能力' : 'Runtime capabilities'),
      subtitle: Text(zh ? '当前宿主 · 授权、调用额度与状态' : 'Current host · authorization, calls and status'),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => showModalBottomSheet<void>(
        context: context,
        useSafeArea: true,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (_) => const MuseRuntimeCapabilitiesSheet(),
      ),
    );
  }
}

class MuseRuntimeCapabilitiesSheet extends ConsumerWidget {
  const MuseRuntimeCapabilitiesSheet({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final result = ref.watch(museRuntimeCatalogProvider);
    final data = result.asData?.value;
    final theme = Theme.of(context), colors = theme.colorScheme;
    final runtime = data?.runtimeCapabilities;
    String label(String id) => switch (id) {
      'search' => zh ? '公开搜索' : 'Public search',
      'read' => zh ? '网页读取' : 'Web reading',
      'research' => zh ? '公开研究（Work）' : 'Research (Work)',
      'standard-work' => zh ? '原生 Work' : 'Native Work',
      'browser-work' => zh ? '可视化浏览器' : 'Interactive browser',
      'commands' => zh ? '隔离命令执行' : 'Isolated commands',
      'script-workflows' => zh ? '脚本工作流' : 'Scripted workflows',
      'memory-search' => zh ? '长期记忆查询' : 'Memory retrieval',
      'space' => zh ? '空间' : 'Spaces',
      'growth' => zh ? '动态、点子与目标' : 'Feed, ideas and goals',
      _ => id,
    };
    String reason(String? code) => switch (code) {
      'grant-missing' ||
      'model-route-unauthorized' ||
      'not-authorized' => zh ? '需要当前用途授权' : 'Purpose authorization required',
      'daily-limit' || 'budget-exhausted' => zh ? '调用额度不足' : 'Call allowance exhausted',
      'grant-expired' || 'grant-revoked' => zh ? '授权过期或撤销' : 'Grant expired or revoked',
      'owner-disabled' => zh ? '主人已关闭' : 'Disabled by owner',
      'missing-provider' || 'provider-missing' || 'provider_missing' => zh ? '供应商/路线未接通' : 'Provider or route missing',
      'route-unavailable' || 'not-configured' => zh ? '路线未配置或不可用' : 'Route not configured or unavailable',
      'analysis-preset-unavailable' => zh ? '缺少可用的专用研究预设' : 'Dedicated research preset unavailable',
      'provider-not-yet-verified' => zh ? '搜索源尚未实测' : 'Search provider not yet verified',
      'no-recent-relevant-candidates' => zh ? '近期没有核实到相关候选' : 'No recent relevant candidates verified',
      'provider-rate-limited' => zh ? '搜索源当前限流' : 'Search provider rate limited',
      'no-approved-native-model' || 'no-approved-analysis-route' => zh ? '无已授权的执行模型' : 'No authorized execution model',
      'work-model-readiness-unverified' || 'native-preset-unverified' => zh ? '执行准备状态待核实' : 'Execution readiness unverified',
      'isolated-command-not-yet-verified' => zh ? '隔离环境尚未真实启动核验' : 'Isolated launch not yet verified',
      'isolated-command-platform-unavailable' => zh ? '当前平台不支持此隔离方式' : 'Isolation unavailable on this platform',
      'isolated-command-runner-unavailable' => zh ? '隔离执行器当前不可用' : 'Isolated runner unavailable',
      'ptc-isolation-unverified' => zh ? '脚本执行尚无等价隔离保障' : 'Equivalent isolation not verified for scripts',
      'admission_unconfirmed' || 'admission-unknown' => zh ? '受理状态待核实' : 'Admission unverified',
      'unknown' || null => zh ? '原因尚未核实' : 'Reason unverified',
      _ => code!,
    };
    final rows = {for (final item in runtime?.items ?? const <ZyRuntimeCapability>[]) item.id: item};
    String stateLabel(ZyRuntimeState state) => switch (state) {
      ZyRuntimeState.available => zh ? '当前路线配置可用' : 'Route configured as available',
      ZyRuntimeState.notAuthorized => zh ? '未获授权' : 'Not authorized',
      ZyRuntimeState.unavailable => zh ? '不可用' : 'Unavailable',
      ZyRuntimeState.unknown => zh ? '待核实' : 'Unverified',
    };
    String subtitle(String id, ZyRuntimeCapability? row) {
      final state = row?.state ?? ZyRuntimeState.unknown;
      final parts = <String>[
        if ((id == 'commands' || id == 'script-workflows') && state == ZyRuntimeState.available)
          zh ? '隔离执行已核验' : 'Isolated launch verified'
        else
          stateLabel(state),
      ];
      if (state != ZyRuntimeState.available) parts.add(reason(row?.reason));
      if (id == 'search') {
        if (row?.verification == 'candidates-only') {
          parts.add(zh ? '仅候选已验证，正文待验证' : 'Candidates verified only; full text unverified');
        } else if (row?.providerReadiness == 'unknown' && row?.reason != 'provider-not-yet-verified') {
          parts.add(zh ? '搜索源实际响应待核实' : 'Provider response unverified');
        } else if (state == ZyRuntimeState.available && row?.verification == null) {
          parts.add(zh ? '实际搜索结果待核实' : 'Search results unverified');
        }
      }
      if (id == 'standard-work' || id == 'browser-work') {
        if (row?.configured == true && state != ZyRuntimeState.available) {
          parts.add(zh ? '执行组件已配置' : 'Execution components configured');
        }
        if (row?.admission == 'selection-required') {
          parts.add(zh ? '需选择已授权执行模型' : 'Authorized execution model selection required');
        } else if (state == ZyRuntimeState.available) {
          parts.add(zh ? '每次受理须独立核实' : 'Each admission needs verification');
        }
        if (id == 'browser-work' && state == ZyRuntimeState.available) {
          parts.add(zh ? '实际启动及画面须独立验证' : 'Launch and visual frame need verification');
        }
        // The latest accepted/unknown/rejected intent is in Pet Activity;
        // never translate a reusable route declaration into admission success.
      }
      if (id == 'commands') {
        if (state == ZyRuntimeState.available) {
          parts.add(zh ? '每次启动独立核验' : 'Each launch requires verification');
        }
        parts.add(zh ? '仅限隔离临时目录，不可任意操作宿主' : 'Isolated scratch only; no arbitrary host effects');
      }
      if (id == 'script-workflows' && state != ZyRuntimeState.available) {
        parts.add(zh ? '此限制不影响原生 Work 和子代理' : 'This restriction does not affect native Work or subagents');
      }
      return parts.join(' · ');
    }
    final execution = data?.modelExecution;
    final selected = execution?.selection;
    final toolBudget = data?.chatToolBudget;
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .80),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.fromLTRB(18, 0, 18, 24),
          children: [
            Row(
              children: [
                Expanded(child: Text(zh ? '运行能力' : 'Runtime capabilities', style: theme.textTheme.titleLarge)),
                IconButton(
                  key: const ValueKey('muse-runtime-refresh'),
                  tooltip: zh ? '刷新宿主状态' : 'Refresh host',
                  onPressed: result.isLoading ? null : () => ref.invalidate(museRuntimeCatalogProvider),
                  icon: const Icon(Icons.refresh),
                ),
              ],
            ),
            Text(
              zh
                  ? '来自当前宿主，只证明当前路线与授权状态，不代表供应商已响应或任务已完成。'
                  : 'Live host route and authorization evidence, not proof of a provider response or completed task.',
              style: theme.textTheme.bodySmall,
            ),
            if (result.isLoading) const LinearProgressIndicator(),
            if (result.hasError || data == null && !result.isLoading)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Text(
                  zh ? '宿主状态读取失败，能力及额度均待核实。' : 'Host read failed; capability and budget remain unverified.',
                  style: TextStyle(color: colors.error),
                ),
              ),
            if (runtime != null)
              Text(
                zh
                    ? '核验于 ${runtime.verifiedAt.toLocal().toString().split('.').first}'
                    : 'Verified at ${runtime.verifiedAt.toLocal().toString().split('.').first}',
                style: theme.textTheme.labelSmall,
              ),
            if (data != null && runtime == null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  zh
                      ? '旧版宿主只提供功能声明，实际可用性待核实。'
                      : 'Legacy host reports declared features only; actual availability unverified.',
                  key: const ValueKey('muse-runtime-legacy'),
                  style: theme.textTheme.bodySmall,
                ),
              ),
            const SizedBox(height: 12),
            Card(
              elevation: 0,
              margin: EdgeInsets.zero,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(zh ? '宿主当前模型选择' : 'Native selected model', style: theme.textTheme.titleSmall),
                    const SizedBox(height: 4),
                    Text(
                      selected == null
                          ? (zh ? '尚无已核实选择' : 'Selection unverified')
                          : '${selected.provider} / ${selected.model} · ${selected.reasoningEffort ?? (zh ? '档位未报告' : 'Effort not reported')}',
                      key: const ValueKey('muse-runtime-model'),
                    ),
                    Text(
                      zh
                          ? '实际最近请求另见聊天模型；供应商内部档位行为未核实。'
                          : 'See Chat model for the last actual request; provider internals are unverified.',
                      style: theme.textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
            for (final id in ZyRuntimeCapability.ids) ...[
              Builder(
                builder: (context) {
                  final row = rows[id];
                  final state = row?.state ?? ZyRuntimeState.unknown;
                  final color = switch (state) {
                    ZyRuntimeState.available => colors.primary,
                    ZyRuntimeState.notAuthorized => colors.tertiary,
                    ZyRuntimeState.unavailable => colors.error,
                    ZyRuntimeState.unknown => colors.onSurfaceVariant,
                  };
                  final icon = switch (state) {
                    ZyRuntimeState.available => Icons.check_circle_outline,
                    ZyRuntimeState.notAuthorized => Icons.lock_outline,
                    ZyRuntimeState.unavailable => Icons.error_outline,
                    ZyRuntimeState.unknown => Icons.help_outline,
                  };
                  return ListTile(
                    contentPadding: EdgeInsets.zero,
                    dense: true,
                    key: ValueKey('muse-capability-$id'),
                    leading: Icon(icon, color: color),
                    title: Text(label(id)),
                    subtitle: Text(
                      subtitle(id, row),
                    ),
                  );
                },
              ),
              const Divider(height: 1),
            ],
            const SizedBox(height: 14),
            Text(zh ? '工具计数与模型额度' : 'Tool guard and model allowance', style: theme.textTheme.titleMedium),
            const SizedBox(height: 6),
            Text(
              toolBudget == null
                  ? (zh
                        ? '每轮工具护栏剩余未报告，不是模型调用额度。'
                        : 'Per-turn tool guard remaining unreported; not a model-call allowance.')
                  : (zh
                        ? '本轮工具护栏：${toolBudget.remaining ?? '待核实'} / ${toolBudget.limit ?? '待核实'} 次 · 下一轮重置'
                        : 'Turn tool guard: ${toolBudget.remaining ?? 'Unknown'} / ${toolBudget.limit ?? 'Unknown'} calls · resets next turn'),
              key: const ValueKey('muse-runtime-tool-guard'),
            ),
            const SizedBox(height: 6),
            Text(
              zh ? '后台模型实际授权按用途和档位计数，供应商余额/费用未知。请查看模型授权及后台运行预检。' : 'Background model calls are authorized by purpose and effort. Provider balance and charges are unknown; see model grants and growth preflight.',
              style: theme.textTheme.bodySmall,
            ),
            OutlinedButton.icon(
              key: const ValueKey('muse-runtime-model-budget'),
              onPressed: () =>
                  Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const OwnerModelBudgetPage())),
              icon: const Icon(Icons.shield_outlined),
              label: Text(zh ? '查看模型授权' : 'Model access'),
            ),
          ],
        ),
      ),
    );
  }
}
