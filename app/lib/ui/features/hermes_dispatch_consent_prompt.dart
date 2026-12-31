import 'package:flutter/material.dart';

import '../../state/hermes_dispatch_consent.dart';

/// Minimal Flutter button example.
///
/// The caller creates [HermesDispatchConsentController] with the real
/// authenticated transport and keeps enabled=false until the host advertises
/// the capability. This widget never creates a transport, never sends a
/// network request on build, and never parses chat text.
class HermesDispatchConsentPrompt extends StatefulWidget {
  const HermesDispatchConsentPrompt({
    super.key,
    required this.controller,
    required this.hostLabel,
    required this.sessionLabel,
    this.onResult,
  });

  final HermesDispatchConsentController controller;
  final String hostLabel;
  final String sessionLabel;
  final ValueChanged<HermesDispatchDecision>? onResult;

  @override
  State<HermesDispatchConsentPrompt> createState() => _HermesDispatchConsentPromptState();
}

class _HermesDispatchConsentPromptState extends State<HermesDispatchConsentPrompt> {
  Future<void> _approve(HermesDispatchProposal proposal) async {
    final controller = widget.controller;
    final pending = controller.approve(displayedProposal: proposal);
    setState(() {});
    final result = await pending;
    if (mounted && identical(controller, widget.controller)) {
      setState(() {});
      widget.onResult?.call(result);
    }
  }

  void _reject(HermesDispatchProposal proposal) {
    widget.controller.reject(displayedProposal: proposal);
    setState(() {});
    widget.onResult?.call(HermesDispatchDecision.rejectedNoProposal);
  }

  @override
  Widget build(BuildContext context) {
    if (widget.hostLabel.trim().isEmpty || widget.sessionLabel.trim().isEmpty) {
      return const SizedBox.shrink();
    }
    if (widget.controller.isApprovalPending) {
      return const Text('正在确认，尚未收到任务回执');
    }
    final HermesDispatchProposal? proposal = widget.controller.visibleProposal;
    if (proposal == null) {
      return const SizedBox.shrink();
    }

    final bool pending = widget.controller.isApprovalPending;

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Text('允许在此已认证会话中运行固定合成只读清单？'),
            Text(widget.hostLabel),
            Text(widget.sessionLabel),
            const SizedBox(height: 8),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: <Widget>[
                TextButton(onPressed: pending ? null : () => _reject(proposal), child: const Text('拒绝')),
                const SizedBox(width: 8),
                FilledButton(onPressed: pending ? null : () => _approve(proposal), child: const Text('批准')),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
