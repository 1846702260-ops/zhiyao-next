import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';

import '../../common/chat_status_palette.dart';

/// The reason is produced by the native owner-effect or memory tool for one immutable
/// target and version. No parsing, synthesized preview, or model-provided args.
class OwnerMemoryApprovalCard extends StatefulWidget {
  const OwnerMemoryApprovalCard({super.key, required this.request, required this.onDecision});
  final ApprovalRequest request;
  final Future<void> Function(ApprovalRequest, ApprovalDecision) onDecision;
  @override
  State<OwnerMemoryApprovalCard> createState() => _OwnerMemoryApprovalCardState();
}

class _OwnerMemoryApprovalCardState extends State<OwnerMemoryApprovalCard> {
  bool busy = false;
  ApprovalDecision? sent;
  String? failure;
  String say(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;

  @override
  void didUpdateWidget(OwnerMemoryApprovalCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.request.eventId != widget.request.eventId ||
        oldWidget.request.sessionId != widget.request.sessionId ||
        oldWidget.request.reason != widget.request.reason ||
        oldWidget.request.toolName != widget.request.toolName ||
        oldWidget.request.callId != widget.request.callId) {
      busy = false;
      sent = null;
      failure = null;
    }
  }

  bool matches(ApprovalRequest request) =>
      mounted &&
      widget.request.sessionId == request.sessionId &&
      widget.request.eventId == request.eventId &&
      widget.request.toolName == request.toolName &&
      widget.request.callId == request.callId &&
      widget.request.reason == request.reason;

  Future<void> decide(ApprovalDecision which) async {
    if (busy || sent != null || failure != null) return;
    final request = widget.request;
    setState(() {
      busy = true;
      failure = null;
    });
    try {
      await widget.onDecision(request, which);
      if (matches(request)) {
        setState(() {
          busy = false;
          sent = which;
        });
      }
    } catch (e) {
      if (!matches(request)) return;
      final code = e.toString();
      final message = switch (code) {
        _ when code.contains('http-403') || code.contains('http-401') => say(
          '仅主人可确认。请检查当前宿主和登录。',
          'Owner access required. Check the host and sign-in.',
        ),
        _ when code.contains('http-409') => say(
          '请求已处理或目标版本已变。请刷新核对。',
          'Already decided or target changed. Refresh to check.',
        ),
        _ when code.contains('http-404') || code.contains('http-410') => say(
          '请求不存在或已过期。请刷新核对。',
          'Request expired or no longer exists. Refresh to check.',
        ),
        _ => say(
          '未核实结果。请在宠物的待审批或原会话核对；不会自动重发。',
          'Result not verified. Check pending approvals or the original session; nothing is retried automatically.',
        ),
      };
      setState(() {
        busy = false;
        failure = message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), colors = theme.colorScheme;
    final amber = chatStatusPalette(context, ChatStatusTone.warning).accent;
    final green = chatStatusPalette(context, ChatStatusTone.success).accent;
    final red = chatStatusPalette(context, ChatStatusTone.failure).accent;
    final reason = widget.request.reason;
    final isFile = widget.request.isOwnerDeleteFile;
    final actionZh = isFile ? '删除文件' : '删除记忆';
    final actionEn = isFile ? 'Delete file' : 'Forget memory';
    final keyPrefix = isFile ? 'file-delete' : 'memory-forget';
    final enabled =
        widget.request.requiresExplicitOwnerDecision &&
        !busy &&
        sent == null &&
        failure == null &&
        reason != null &&
        reason.trim().isNotEmpty;
    final tone = failure != null || sent == ApprovalDecision.reject
        ? red
        : sent == null
        ? amber
        : green;
    return Semantics(
      container: true,
      child: Card(
        elevation: 0,
        color: colors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: tone.withValues(alpha: .5)),
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Icon(
                    failure != null
                        ? Icons.error_outline
                        : sent == ApprovalDecision.reject
                        ? Icons.block
                        : sent != null
                        ? Icons.check_circle_outline
                        : Icons.shield_outlined,
                    color: tone,
                    size: 19,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      busy
                          ? say('$actionZh · 提交中', '$actionEn · submitting')
                          : sent == null && failure == null
                          ? say('$actionZh · 待主人确认', '$actionEn · awaiting your decision')
                          : say(actionZh, actionEn),
                      style: theme.textTheme.titleSmall?.copyWith(color: tone),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: (MediaQuery.sizeOf(context).height * .14).clamp(46.0, 120.0)),
                child: SingleChildScrollView(
                  child: Text(
                    reason?.trim().isNotEmpty == true
                        ? reason!
                        : say('宿主未返回有效的删除目标，无法授权。', 'The host did not specify a target. Cannot authorize.'),
                    style: theme.textTheme.bodySmall,
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  say('删除后无法撤销。', 'Deletion cannot be undone.'),
                  style: theme.textTheme.labelMedium?.copyWith(color: red, fontWeight: FontWeight.w600),
                ),
              ),
              if (failure != null || sent != null)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 7),
                  child: Text(
                    failure ??
                        (sent == ApprovalDecision.reject
                            ? say('已拒绝本次请求。', 'Request declined.')
                            : say('已允许本次请求，删除结果以宿主回读为准。', 'Allowed once. Await the verified host result.')),
                    style: theme.textTheme.bodySmall?.copyWith(color: tone),
                  ),
                )
              else
                Wrap(
                  alignment: WrapAlignment.end,
                  spacing: 6,
                  children: [
                    TextButton.icon(
                      key: ValueKey('$keyPrefix-deny'),
                      onPressed: enabled ? () => decide(ApprovalDecision.reject) : null,
                      style: TextButton.styleFrom(foregroundColor: red),
                      icon: const Icon(Icons.close, size: 17),
                      label: Text(say('拒绝', 'Deny')),
                    ),
                    TextButton.icon(
                      key: ValueKey('$keyPrefix-allow'),
                      onPressed: enabled ? () => decide(ApprovalDecision.allowOnce) : null,
                      style: TextButton.styleFrom(foregroundColor: green),
                      icon: const Icon(Icons.check, size: 17),
                      label: Text(say('允许本次', 'Allow once')),
                    ),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}
