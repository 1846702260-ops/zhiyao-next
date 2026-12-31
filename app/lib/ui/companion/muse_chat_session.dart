// DSH-session-backed Chat.
//
// Chat is a real DSH session with the bridge's no-tool `dsh-go-companion`
// preset, so it shares the same DSH core, model routing and profile memory
// hooks as Work while staying a separate conversation. Older hosts without
// that preset keep the existing auxiliary companion path.

import 'package:dsh_client/dsh_client.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../state/sessions_state.dart' show chatSessionTitlePrefix;

/// The bridge's Chat-only preset: persona, no tools.
const museChatPresetId = 'dsh-go-companion';

/// What the preset probe learned about the no-tool Chat preset on this Host.
enum MuseChatSupport {
  /// The preset exists and is not broken.
  available,

  /// The Host answered without a usable preset (an older Host).
  absent,

  /// The probe itself failed. This is not "absent": falling back to the
  /// auxiliary path here would report a Chat reply from a different channel.
  unknown,
}

Future<MuseChatSupport> museDshChatSupport(DshClient client) async {
  try {
    final presets = await client.listAgentPresets();
    final preset = presets.where((p) => p.id == museChatPresetId).firstOrNull;
    return preset != null && preset.broken == null ? MuseChatSupport.available : MuseChatSupport.absent;
  } on Object catch (error) {
    // A Host that does not export the endpoint is an older Host; any other
    // failure is real and must not be papered over with the auxiliary path.
    return client.isOptionalEndpointAbsent(error, 'agentPresets/list')
        ? MuseChatSupport.absent
        : MuseChatSupport.unknown;
  }
}

/// Whether this Host exposes the no-tool Chat preset. A failed probe means
/// "no result here" and the caller keeps the legacy path. Callers that must
/// not silently take that path use [museDshChatSupport] instead.
Future<bool> museDshChatAvailable(DshClient client) async =>
    (await museDshChatSupport(client)) == MuseChatSupport.available;

/// Result of resolving a persisted Chat session after a cold start. The
/// persisted id is never rewritten by a transient connection or probe failure.
enum MuseChatRestoreStatus {
  /// No Chat id was saved on this Host.
  none,

  /// The saved id is still a Chat-preset session on this Host.
  restored,

  /// The Host could not be asked right now (offline, timeout, probe failure).
  /// Callers keep the saved id and retry later; they never create a new Chat.
  transient,

  /// The saved id is permanently unusable: the Host answered that the session
  /// is gone or no longer uses the Chat preset. Callers keep the persisted
  /// value and wait for an explicit user choice before starting a new Chat.
  invalid,

  /// This Host has no Chat preset at all (older Host); the legacy path applies.
  absent,
}

class MuseChatRestore {
  const MuseChatRestore(this.status, this.sessionId);
  final MuseChatRestoreStatus status;
  final String? sessionId;
}

/// Look up the persisted Chat session without creating or replacing anything.
///
/// Transient failures are reported as [MuseChatRestoreStatus.transient] so a
/// cold start or reconnect race can retry the same Chat instead of starting a
/// new one. Only a definitive Host answer (missing session or a different
/// preset) yields [MuseChatRestoreStatus.invalid].
Future<MuseChatRestore> restoreMuseChatSession(DshClient client, {required String storageKey}) async {
  final prefs = await SharedPreferences.getInstance();
  final saved = prefs.getString(storageKey);
  if (saved == null || saved.isEmpty) {
    return const MuseChatRestore(MuseChatRestoreStatus.none, null);
  }
  final support = await museDshChatSupport(client);
  if (support == MuseChatSupport.unknown) {
    return MuseChatRestore(MuseChatRestoreStatus.transient, saved);
  }
  if (support == MuseChatSupport.absent) {
    return MuseChatRestore(MuseChatRestoreStatus.absent, saved);
  }
  try {
    final projections = await client.projections(saved);
    if (projections?.agentPreset == museChatPresetId) {
      return MuseChatRestore(MuseChatRestoreStatus.restored, saved);
    }
    return MuseChatRestore(MuseChatRestoreStatus.invalid, saved);
  } on Object {
    // A connection drop / timeout while reading the projection is not proof
    // that the session disappeared: keep the saved id and retry.
    return MuseChatRestore(MuseChatRestoreStatus.transient, saved);
  }
}

/// Resume the persisted Chat session, or create one with [museChatPresetId].
///
/// The session id is the only Chat state kept on the phone; the transcript
/// stays on the DSH Host. A saved id is reused only when the Host still has it
/// and it still uses the Chat preset, so a Work session is never adopted as
/// Chat by accident. A transient failure while checking a saved id throws and
/// never falls through to creating a replacement session; [preserveSaved]
/// additionally keeps a permanently mismatched id for an explicit decision.
Future<String> ensureMuseChatSession(
  DshClient client, {
  required String storageKey,
  bool Function()? current,
  bool preserveSaved=false,
  MuseChatSupport? knownSupport,
}) async {
  final prefs = await SharedPreferences.getInstance();
  final saved = prefs.getString(storageKey);
  if (saved != null && saved.isNotEmpty) {
    final support = knownSupport ?? await museDshChatSupport(client);
    if (support == MuseChatSupport.unknown) {
      // Do not create a new Chat while the Host cannot confirm the old one.
      throw StateError('chat preset probe failed');
    }
    if (support == MuseChatSupport.available) {
      final SessionProjections? projections;
      try {
        projections = await client.projections(saved);
      } on Object {
        // Same rule as the probe: a failed read keeps the saved identity.
        throw StateError('chat session lookup failed');
      }
      if (projections?.agentPreset == museChatPresetId) return saved;
      if (preserveSaved) {
        throw StateError(projections == null ? '原聊天记录不存在或不属于此主机' : '原会话不是聊天会话');
      }
    }
    // Host absent or a definitive non-Chat/missing projection: only then may
    // a fresh Chat session replace the saved id.
  }
  if (current?.call() == false) throw StateError('chat selection changed');
  final created = await client.createSession(agentPreset: museChatPresetId);
  if (created.sessionId.isEmpty) throw StateError('chat session not created');
  if (created.agentPreset != null && created.agentPreset != museChatPresetId) {
    throw StateError('chat preset not selected');
  }
  // A pinned title lets the Work list hide this Chat session even when a
  // Host omits agentPreset from session/list projections. A rename failure is
  // not fatal: the preset check above still protects reuse.
  try {
    await client.renameSession(
      created.sessionId,
      '$chatSessionTitlePrefix${DateTime.now().toUtc().toIso8601String()}',
    );
  } on Object {
    // Optional list-filter hint only.
  }
  if (current?.call() == false) throw StateError('chat selection changed');
  if (!await prefs.setString(storageKey, created.sessionId)) {
    throw StateError('chat session not saved');
  }
  return created.sessionId;
}
