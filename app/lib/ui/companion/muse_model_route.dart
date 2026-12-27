// Session model reconciliation for Chat: pure Dart (no Flutter imports) so
// both the app and isolated real-API probes can exercise the exact logic.
import 'package:dsh_client/dsh_client.dart';

/// Reconcile one Chat session's model with the explicit per-Host preference.
/// Returns whether the route was verified (callers cache only on true).
/// Explicit selection is applied directly; following the Host default also
/// corrects a session that was previously pinned to an old explicit model.
Future<bool> reconcileMuseChatModel(
  DshClient client,
  String sessionId,
  ModelSelection? explicit, {
  Future<bool> Function(String sessionId, ModelSelection model)? selectModel,
}) async {
  final select = selectModel ?? client.selectChatSessionModel;
  if (explicit != null) {
    if (!await select(sessionId, explicit)) {
      await client.setModel(
        sessionId,
        provider: explicit.provider,
        model: explicit.model,
        reasoningEffort: explicit.reasoningEffort,
      );
    }
    return true;
  }
  try {
    final catalog = await client.listModels();
    final fallback = catalog.defaultSelection;
    final projection = await client.projections(sessionId);
    final current = projection?.nextModel;
    if (fallback != null &&
        current != null &&
        (current.provider != fallback.provider ||
            current.model != fallback.model ||
            current.reasoningEffort != fallback.reasoningEffort)) {
      if (!await select(sessionId, fallback)) {
        await client.setModel(
          sessionId,
          provider: fallback.provider,
          model: fallback.model,
          reasoningEffort: fallback.reasoningEffort,
        );
      }
    }
    return true;
  } on Object {
    // Model metadata is optional for a reply; retry on the next send.
    return false;
  }
}

