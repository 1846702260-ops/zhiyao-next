import 'package:flutter/material.dart';

import '../../state/hermes_work_receipt.dart';

/// A pure display widget for an already-validated Hermes work receipt projection.
///
/// The caller owns authentication, receipt lookup, and session/task validation.
/// This widget performs no I/O, no network access, no log search, no storage,
/// and no state mutation. It exposes no callbacks and never renders task/session
/// IDs or raw transport fields.
class HermesWorkReceiptTile extends StatelessWidget {
  const HermesWorkReceiptTile({super.key, required this.projection});

  final HermesWorkStatusProjection projection;

  static const Key tileKey = Key('hermes-work-receipt-tile');

  static const String completedDeliveredLabel = '工作完成并已交付';
  static const String completedUnconfirmedLabel = '工作完成，交付未确认';
  static const String failedLabel = '工作失败';
  static const String cancelledLabel = '工作已取消';
  static const String unknownLabel = '工作状态未知';

  @override
  Widget build(BuildContext context) {
    final _HermesWorkReceiptVisual? visual = _visualFor(projection);
    if (visual == null) {
      return const SizedBox.shrink();
    }

    return Semantics(
      container: true,
      excludeSemantics: true,
      label: visual.label,
      child: Container(
        key: tileKey,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: visual.background,
          border: Border.all(color: visual.border),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Icon(visual.icon, size: 20, color: visual.foreground),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                visual.label,
                style: TextStyle(
                  color: visual.foreground,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _HermesWorkReceiptVisual {
  const _HermesWorkReceiptVisual({
    required this.label,
    required this.icon,
    required this.foreground,
    required this.background,
    required this.border,
  });

  final String label;
  final IconData icon;
  final Color foreground;
  final Color background;
  final Color border;
}

_HermesWorkReceiptVisual? _visualFor(HermesWorkStatusProjection projection) {
  switch (projection.status) {
    case HermesWorkStatus.completedDelivered:
      if (!projection.isCompletedAndDelivered) {
        return null;
      }
      return const _HermesWorkReceiptVisual(
        label: HermesWorkReceiptTile.completedDeliveredLabel,
        icon: Icons.check_circle_outline,
        foreground: Color(0xFF1B5E20),
        background: Color(0xFFE8F5E9),
        border: Color(0xFFA5D6A7),
      );

    case HermesWorkStatus.completedUnconfirmed:
      if (projection.isCompletedAndDelivered) {
        return null;
      }
      return const _HermesWorkReceiptVisual(
        label: HermesWorkReceiptTile.completedUnconfirmedLabel,
        icon: Icons.hourglass_empty,
        foreground: Color(0xFF8D6E00),
        background: Color(0xFFFFF8E1),
        border: Color(0xFFFFE082),
      );

    case HermesWorkStatus.failed:
      return const _HermesWorkReceiptVisual(
        label: HermesWorkReceiptTile.failedLabel,
        icon: Icons.error_outline,
        foreground: Color(0xFFB71C1C),
        background: Color(0xFFFFEBEE),
        border: Color(0xFFEF9A9A),
      );

    case HermesWorkStatus.cancelled:
      return const _HermesWorkReceiptVisual(
        label: HermesWorkReceiptTile.cancelledLabel,
        icon: Icons.cancel,
        foreground: Color(0xFF4E342E),
        background: Color(0xFFEFEBE9),
        border: Color(0xFFBCAAA4),
      );

    case HermesWorkStatus.unknown:
      return const _HermesWorkReceiptVisual(
        label: HermesWorkReceiptTile.unknownLabel,
        icon: Icons.help_outline,
        foreground: Color(0xFF37474F),
        background: Color(0xFFECEFF1),
        border: Color(0xFFB0BEC5),
      );

    case HermesWorkStatus.noReceipt:
    case HermesWorkStatus.rejected:
      return null;
  }
}
