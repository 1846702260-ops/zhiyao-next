// 设置 › 隐私与分享 › 改进 DSH Go: the switch for anonymous usage statistics
// (lib/usage/usage_stats.dart) and, under it, what goes out.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/android_features.dart';
import '../../usage/usage_net.dart' show UsageBuild;
import '../../usage/usage_stats.dart';
import 'settings_widgets.dart';

class UsageStatsSection extends ConsumerStatefulWidget {
  const UsageStatsSection({super.key});

  @override
  ConsumerState<UsageStatsSection> createState() => _UsageStatsSectionState();
}

class _UsageStatsSectionState extends ConsumerState<UsageStatsSection> {
  @override
  void initState() {
    super.initState();
    // The switch and its sentence on screen count as being told.
    unawaited(ref.read(usageStatsProvider.notifier).markNoticed());
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final enabled = ref.watch(usageStatsProvider.select((s) => s.enabled));
    // Its report isn't in a shape the server takes yet: every day would be dropped.
    final os = ref.watch(operatingSystemProvider);
    final ohos = os == 'ohos';
    // 知遥 Next（N1 收口，按 #7575167641）：没有配置端点 = 这个构建不具备外发能力。
    // 开关必须显式不可用（禁用 + 说明），不能让主人打开一个永远发不出去的开关。
    final available = UsageBuild.active;
    return SettingsSection(
      title: l10n.usageStatsSection,
      footer: Text(switch (os) {
        'ohos' => l10n.harmonyUsageNotSent,
        _ when !available => l10n.usageStatsNoEndpoint,
        'android' => l10n.usageStatsAndroidFooter,
        _ => l10n.usageStatsFooter,
      }),
      children: [
        SettingsSwitchTile(
          spot: Spots.usageStats,
          value: available && enabled && !ohos,
          onChanged: (ohos || !available) ? null : (on) => unawaited(ref.read(usageStatsProvider.notifier).setEnabled(on)),
        ),
      ],
    );
  }
}
