import 'package:flutter/material.dart';

/// Native admission evidence, separate from the number of tools a Chat may
/// call. A null remaining count is unknown, never unlimited/free.
class GrowthBudgetPreflight {
  const GrowthBudgetPreflight({
    required this.ok,
    required this.requiredCalls,
    this.remainingCalls,
    this.reservedCalls,
    this.code,
    this.resetAt,
    this.resetTimezone,
  });
  final bool ok;
  final int requiredCalls;
  final int? remainingCalls, reservedCalls;
  final String? code, resetTimezone;
  final DateTime? resetAt;

  static GrowthBudgetPreflight? fromJson(Object? value) {
    if (value is! Map ||
        value['ok'] is! bool ||
        value['purpose'] != 'growth' ||
        !const [1, 2, 3].contains(value['requiredCalls']))
      return null;
    int? count(Object? v) => v is int && v >= 0 ? v : null;
    final reset = value['resetAt'] is String ? DateTime.tryParse(value['resetAt'] as String) : null;
    return GrowthBudgetPreflight(
      ok: value['ok'] as bool,
      requiredCalls: value['requiredCalls'] as int,
      remainingCalls: count(value['remainingCalls']),
      reservedCalls: count(value['reservedCalls']),
      code: value['code'] is String ? value['code'] as String : null,
      resetAt: reset,
      resetTimezone: value['resetTimezone'] == 'UTC' ? 'UTC' : null,
    );
  }

  String reason(bool zh) => switch (code) {
    'daily-limit' => zh ? '日调用额度不足' : 'Daily call allowance insufficient',
    'grant-missing' => zh ? '当前用途/模型/档位未授权' : 'No matching purpose/model/effort grant',
    'grant-revoked' => zh ? '授权已撤销' : 'Grant revoked',
    'grant-expired' => zh ? '授权已过期' : 'Grant expired',
    'clock-unconfirmed' => zh ? '日切时间待核实' : 'Daily reset time unverified',
    'stopped' => zh ? '宿主已停止预算' : 'Host budget stopped',
    'ledger-unavailable' => zh ? '授权账本不可用' : 'Grant ledger unavailable',
    _ => zh ? '未获准，原因待核实' : 'Not admitted; reason unverified',
  };

  /// Only a verified refusal can supply an exact reason/amount. Never
  /// manufacture a call count or reset time for older hosts.
  String? denialLabel(bool zh) {
    if (ok) return null;
    final balance = remainingCalls == null
        ? (zh ? '剩余待核实' : 'Remaining unknown')
        : (zh ? '剩余 $remainingCalls 次' : '$remainingCalls calls remaining');
    final need = zh ? '需要 $requiredCalls 次' : 'Needs $requiredCalls calls';
    return [reason(zh), '$need · $balance', if (resetLabel(zh) case final reset?) reset].join('；');
  }

  String? resetLabel(bool zh) {
    if (resetAt == null || resetTimezone == null) return null;
    final local = resetAt!.toLocal().toString().substring(0, 16);
    return zh ? '日切：$local（本地时间，UTC 00:00）' : 'Daily reset: $local (local time; 00:00 UTC)';
  }
}

class GrowthBudgetPreflightCard extends StatelessWidget {
  const GrowthBudgetPreflightCard({super.key, required this.projection});
  final Object? projection;

  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final theme = Theme.of(context), colors = theme.colorScheme;
    final json = projection is Map ? projection as Map : const {};
    final rows = [
      (zh ? '单次生成' : 'One call', GrowthBudgetPreflight.fromJson(json['oneCall'])),
      (zh ? '两阶段探索' : 'Two-stage discovery', GrowthBudgetPreflight.fromJson(json['feedTwoStage'])),
      (zh ? '三阶段探索' : 'Three-stage discovery', GrowthBudgetPreflight.fromJson(json['feedThreeStage'])),
    ];
    final available = rows.map((r) => r.$2).whereType<GrowthBudgetPreflight>().toList();
    final first = available.firstOrNull;
    return Container(
      key: const ValueKey('growth-budget-preflight'),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(14),
        color: colors.surfaceContainerHighest.withValues(alpha: .36),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(zh ? '实际模型调用预检' : 'Model-call preflight', style: theme.textTheme.titleSmall),
          const SizedBox(height: 4),
          if (available.isEmpty)
            Text(
              zh ? '宿主尚未提供三阶段预检，实际剩余待核实。' : 'Host has not reported stage preflight; remaining calls are unverified.',
              style: theme.textTheme.bodySmall,
            ),
          if (available.isNotEmpty) ...[
            for (final row in rows)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 3),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      row.$2 == null
                          ? Icons.help_outline
                          : row.$2!.ok
                          ? Icons.check_circle_outline
                          : Icons.error_outline,
                      size: 17,
                      color: row.$2 == null
                          ? colors.onSurfaceVariant
                          : row.$2!.ok
                          ? colors.primary
                          : colors.error,
                    ),
                    const SizedBox(width: 7),
                    Expanded(
                      child: Text(
                        row.$2 == null
                            ? '${row.$1} · ${zh ? '待核实' : 'Unknown'}'
                            : '${row.$1} · ${zh ? '需' : 'Needs '}${row.$2!.requiredCalls}${zh ? ' 次' : ' calls'}'
                                  ' · ${row.$2!.ok ? (zh ? '已通过预检' : 'Preflight passed') : row.$2!.reason(zh)}',
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                  ],
                ),
              ),
            const Divider(height: 12),
            if (first != null)
              Text(
                zh
                    ? '剩余物理调用：${first.remainingCalls ?? '待核实'} · 已预留：${first.reservedCalls ?? '待核实'}'
                    : 'Physical calls remaining: ${first.remainingCalls ?? 'Unknown'} · Reserved: ${first.reservedCalls ?? 'Unknown'}',
                style: theme.textTheme.bodySmall,
              ),
            if (first?.resetLabel(zh) case final reset?) Text(reset, style: theme.textTheme.bodySmall),
          ],
          const SizedBox(height: 4),
          Text(
            zh ? '通过预检不代表执行成功或供应商免费。' : 'Preflight is not a completed call or proof of free provider usage.',
            style: theme.textTheme.labelSmall?.copyWith(color: colors.onSurfaceVariant),
          ),
        ],
      ),
    );
  }
}
