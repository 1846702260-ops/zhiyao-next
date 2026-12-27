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
/// "not supported here" and the caller keeps the legacy path. Callers that must
/// not silently take that path use [museDshChatSupport] instead.
Future<bool> museDshChatAvailable(DshClient client) async =>
    (await museDshChatSupport(client)) == MuseChatSupport.available;

/// Resume the persisted Chat session, or create one with [museChatPresetId].
///
/// The session id is the only Chat state kept on the phone; the transcript
/// stays on the DSH Host. A saved id is reused only when the Host still has it
/// and it still uses the Chat preset, so a Work session is never adopted as
/// Chat by accident.
Future<String> ensureMuseChatSession(
  DshClient client, {
  required String storageKey,
  bool Function()? current,
  bool preserveSaved=false,
}) async {
  final prefs = await SharedPreferences.getInstance();
  final saved = prefs.getString(storageKey);
  if (saved != null && saved.isNotEmpty) {
    try {
      final projections = await client.projections(saved);
      if (projections?.agentPreset == museChatPresetId) return saved;
      if(preserveSaved)throw StateError('请先打开原聊天并确认连接');
    } on Object {
      if(preserveSaved)rethrow;
      // A missing/unreachable session is replaced below; never reuse a
      // different preset.
    }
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
