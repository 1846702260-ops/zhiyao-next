// 总览：本机 / 远程主机的状态、最近的会话、常用入口。
//
// 只读已有状态：不新建会话、不主动连接、不重试、不发请求。主机没连上就照实
// 写「未连接 / 离线」，会话列表为空就写空态 —— 不拿占位数据充数。

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../state/home_tabs_state.dart';
import '../../state/hosts_state.dart';
import '../../state/quick_panel_state.dart';
import '../../state/sessions_state.dart';
import '../shell/drawer/drawer_destination.dart';
import '../shell/quick_panel.dart' show DrawerDestinationLook;
import '../shell/sessions_drawer.dart' show sessionTitle;
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// The 总览 page. [onOpen] opens a destination the way the drawer does;
/// [onOpenSettings] is the shortcut bar's settings sheet.
class OverviewPage extends ConsumerWidget {
  const OverviewPage({super.key, required this.onOpen, required this.onOpenSettings});

  final ValueChanged<DrawerDestination> onOpen;
  final VoidCallback onOpenSettings;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    final host = ref.watch(activeHostProvider);
    final connection = ref.watch(activeConnectionProvider);
    final sessions = ref.watch(sessionsProvider);
    final items = ref.watch(quickPanelProvider.select((p) => p.items));
    final recent = switch (sessions) {
      AsyncData(:final value) => value.where((s) => !s.blank && s.parentSessionId == null).take(4).toList(),
      _ => const <SessionSummary>[],
    };

    final (statusText, statusColor) = switch (connection) {
      AsyncError() => (l10n.navHostOffline, colors.danger),
      AsyncLoading() => (l10n.navHostConnecting, colors.textTertiary),
      AsyncData(:final value) when value != null => (l10n.navHostConnected, colors.success),
      _ => (l10n.navHostNotConnected, colors.textTertiary),
    };
    final hostName = ref.watch(hostNameProvider(host)) ?? (host.isLocal ? l10n.commonThisPhone : host.name ?? host.id);

    return SafeArea(
      bottom: false,
      child: ListView(
        key: const ValueKey('overview-page'),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 14),
            child: Text(l10n.navOverview, style: theme.textTheme.headlineSmall?.copyWith(fontSize: 24)),
          ),
          GlassSurface(
            tier: GlassTier.card,
            borderRadius: AppShape.radiusLg,
            padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
            child: InkWell(
              key: const ValueKey('overview-host'),
              borderRadius: BorderRadius.circular(AppShape.md),
              onTap: () => onOpen(DrawerDestination.remote),
              child: Row(
                children: [
                  Icon(host.isLocal ? AppIcons.engine : AppIcons.remoteHosts, size: 22, color: theme.colorScheme.onSurfaceVariant),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l10n.navOverviewHost,
                          style: theme.textTheme.labelMedium?.copyWith(color: colors.textTertiary),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          hostName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: theme.textTheme.titleMedium?.copyWith(fontSize: 17),
                        ),
                      ],
                    ),
                  ),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 8,
                        height: 8,
                        decoration: BoxDecoration(color: statusColor, shape: BoxShape.circle),
                      ),
                      const SizedBox(width: 6),
                      Text(statusText, style: theme.textTheme.bodySmall?.copyWith(color: statusColor)),
                      const SizedBox(width: 4),
                      Icon(AppIcons.disclosure, size: 16, color: colors.textTertiary),
                    ],
                  ),
                ],
              ),
            ),
          ),
          if (connection is! AsyncData || connection.value == null)
            Padding(
              padding: const EdgeInsets.fromLTRB(6, 8, 6, 0),
              child: Text(
                l10n.navOverviewOfflineHint,
                style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
              ),
            ),
          const SizedBox(height: 22),
          _SectionTitle(text: l10n.navOverviewRecent),
          GlassSurface(
            tier: GlassTier.card,
            borderRadius: AppShape.radiusLg,
            child: recent.isEmpty
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(16, 18, 16, 18),
                    child: Text(
                      l10n.navOverviewRecentEmpty,
                      key: const ValueKey('overview-recent-empty'),
                      style: theme.textTheme.bodyMedium?.copyWith(color: colors.textTertiary),
                    ),
                  )
                : Column(
                    children: [
                      for (var i = 0; i < recent.length; i++) ...[
                        if (i > 0) const Divider(height: 1, indent: 16, endIndent: 16),
                        _RecentRow(
                          title: sessionTitle(recent[i]),
                          running: recent[i].running,
                          updatedAt: recent[i].updatedAt,
                          onTap: () {
                            ref.read(currentSessionProvider.notifier).select(recent[i].sessionId);
                            ref.read(homeTabProvider.notifier).select(HomeTab.chat);
                          },
                        ),
                      ],
                    ],
                  ),
          ),
          const SizedBox(height: 22),
          _SectionTitle(
            text: l10n.navOverviewQuick,
            action: l10n.navQuickPillsAdd,
            onAction: onOpenSettings,
          ),
          GlassSurface(
            tier: GlassTier.card,
            borderRadius: AppShape.radiusLg,
            padding: const EdgeInsets.all(10),
            child: items.isEmpty
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(6, 8, 6, 8),
                    child: Text(
                      l10n.navOverviewQuickEmpty,
                      key: const ValueKey('overview-quick-empty'),
                      style: theme.textTheme.bodyMedium?.copyWith(color: colors.textTertiary),
                    ),
                  )
                : Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final destination in items)
                        GlassSurface(
                          tier: GlassTier.pill,
                          stadium: true,
                          onTap: () => onOpen(destination),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(destination.icon, size: 17, color: theme.colorScheme.onSurfaceVariant),
                                const SizedBox(width: 7),
                                Text(destination.label(l10n), style: theme.textTheme.bodyMedium),
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle({required this.text, this.action, this.onAction});

  final String text;
  final String? action;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 0, 2, 8),
      child: Row(
        children: [
          Expanded(
            child: Text(
              text,
              style: theme.textTheme.titleSmall?.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ),
          if (action != null)
            TextButton(
              onPressed: onAction,
              style: TextButton.styleFrom(
                minimumSize: const Size(0, 32),
                padding: const EdgeInsets.symmetric(horizontal: 8),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: Text(action!),
            ),
        ],
      ),
    );
  }
}

class _RecentRow extends StatelessWidget {
  const _RecentRow({required this.title, required this.running, required this.updatedAt, required this.onTap});

  final String title;
  final bool running;
  final DateTime updatedAt;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = DshColors.of(context);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
                  const SizedBox(height: 3),
                  Text(_ago(context, updatedAt), style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary)),
                ],
              ),
            ),
            if (running)
              Padding(
                padding: const EdgeInsets.only(left: 8),
                child: Icon(AppIcons.inProgress, size: 16, color: theme.colorScheme.primary),
              ),
            Icon(AppIcons.disclosure, size: 16, color: colors.textTertiary),
          ],
        ),
      ),
    );
  }

  static String _ago(BuildContext context, DateTime at) {
    final l10n = context.l10n;
    final delta = DateTime.now().difference(at);
    if (delta.inMinutes < 1) return l10n.remoteForumJustNow;
    if (delta.inHours < 1) return l10n.remoteForumMinutesAgo(delta.inMinutes);
    if (delta.inDays < 1) return l10n.remoteForumHoursAgo(delta.inHours);
    if (delta.inDays < 7) return l10n.remoteForumDaysAgo(delta.inDays);
    return '${at.year}-${at.month.toString().padLeft(2, '0')}-${at.day.toString().padLeft(2, '0')}';
  }
}
