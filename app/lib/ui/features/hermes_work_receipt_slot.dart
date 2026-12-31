import 'package:flutter/widgets.dart';

import '../../state/hermes_work_receipt.dart';
import 'hermes_work_receipt_tile.dart';

class HermesWorkReceiptSlot extends StatelessWidget {
  const HermesWorkReceiptSlot({
    super.key,
    required this.sessionId,
    required this.jobId,
    required this.jobOwner,
    required this.receipts,
  });
  final String sessionId;
  final String jobId;
  final String? jobOwner;
  final Map<String, HermesWorkStatusProjection> receipts;

  @override
  Widget build(BuildContext context) {
    final projection = receipts[jobId];
    if (jobOwner != sessionId || projection == null || projection.sessionId != sessionId) {
      return const SizedBox.shrink();
    }
    return HermesWorkReceiptTile(projection: projection);
  }
}
