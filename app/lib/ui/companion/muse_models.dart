import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../companion/companion_state.dart';
import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../../state/models_state.dart';
import '../../state/sessions_state.dart';
import '../chat/model_sheet.dart';

// Explicit owner effort selection pins manual mode, rather than letting an
// earlier auto switch silently override that choice. Preserve every other
// owner-policy field through its existing revision CAS.
Future<void> pinMuseManualEffort(
  DshClient? client,
  ModelSelection? selection,
  bool Function() current,
) async {
  if (selection?.reasoningEffort == null) return;
  if (client == null) throw StateError('manual effort not confirmed offline');
  if (!client.canReachDshGo) return;
  final c = client.connection;
  if (!['127.0.0.1','::1'].contains(c.baseUri.host) &&
      (c.baseUri.scheme != 'https' || !c.hasCookie)) {
    throw StateError('owner policy scope');
  }
  const route = '/dsh-go/v1/owner-policy';
  for (var attempt=0; attempt<2; attempt++) {
    if (!current()) throw StateError('owner scope changed');
    final response = await c.get(route, timeout: const Duration(seconds:10));
    if (!current()) throw StateError('owner scope changed');
    if (response.statusCode == 404 || response.statusCode == 501) return; // legacy host
    if (response.statusCode != 200) throw StateError('owner policy read failed');
    final data = jsonDecode(utf8.decode(response.body));
    if (data is! Map) throw const FormatException('owner policy');
    if (!data.containsKey('chatAutoReasoning')) return; // legacy host
    if (data['chatAutoReasoning'] == false) return;
    if (data['chatAutoReasoning'] != true || data['revision'] is! int ||
        data['mode'] is! String || data['rules'] is! String ||
        data['disabled'] is! List || data['sites'] is! List) {
      throw const FormatException('owner policy');
    }
    final saved = await c.postJson(route, {
      for (final key in ['revision','mode','rules','disabled','sites']) key:data[key],
      'chatAutoReasoning':false,
    }, timeout: const Duration(seconds:10));
    if (!current()) throw StateError('owner scope changed');
    if (saved.statusCode == 409) continue;
    if (saved.statusCode != 200) throw StateError('manual effort pin failed');
    final readback = await c.get(route, timeout: const Duration(seconds:10));
    if (!current() || readback.statusCode != 200) throw StateError('manual effort not confirmed');
    final finalPolicy = jsonDecode(utf8.decode(readback.body));
    if (finalPolicy is Map && finalPolicy['chatAutoReasoning'] == false) return;
    throw StateError('manual effort not confirmed');
  }
  throw StateError('owner policy conflict');
}

void _manualUnconfirmed(BuildContext context) {
  final zh=Localizations.localeOf(context).languageCode == 'zh';
  ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content:Text(
    zh ? '已保存所选档，自动档是否关闭尚未核实。' : 'Selected effort saved; automatic mode has not been confirmed off.',
  )));
}

String museModelHostKey(HostRef host) => jsonEncode([host.kind.name, host.id]);

String _modelKey(ModelSelection selection) => jsonEncode(selection.toJson());
String _companionLane(ModelSelection selection) => 'muse-model-v1:${sha256.convert(utf8.encode(_modelKey(selection)))}';

String _prefKey(String host) => 'muse.model.v1.$host';

final museModelPreferenceProvider = FutureProvider.family<ModelSelection?, String>((ref, host) async {
  final raw = (await SharedPreferences.getInstance()).getString(_prefKey(host));
  if (raw == null) return null;
  final selection = ModelSelection.fromJson(jsonDecode(raw));
  if (selection == null || selection.provider.isEmpty || selection.model.isEmpty) {
    throw const FormatException('invalid chat model preference');
  }
  return selection;
});

final _museWorkModelProvider = FutureProvider.autoDispose.family<ModelSelection?, String>((ref, session) async {
  ref.watch(modelSelectionScopeProvider);
  final connection = ref.watch(activeConnectionProvider).asData?.value;
  if (connection == null) return null;
  return (await connection.client.projections(session))?.nextModel;
});

Future<void> saveMuseModelPreference(String host, ModelSelection? selection) async {
  final prefs = await SharedPreferences.getInstance();
  final key = _prefKey(host);
  final ok = selection == null ? await prefs.remove(key) : await prefs.setString(key, _modelKey(selection));
  if (!ok) throw StateError('chat model preference not saved');
}

bool _available(ModelCatalog? catalog, ModelSelection? selection) =>
    selection != null &&
    catalog != null &&
    catalog.routableProviders.contains(selection.provider) &&
    isValidModelSelection(catalog, selection);

ModelSelection? museModelDefault(ModelCatalog? catalog, ModelSelection? work) => _available(catalog, work)
    ? work
    : _available(catalog, catalog?.defaultSelection)
    ? catalog!.defaultSelection
    : null;

/// Route selection does not send a prompt or save a Work/Host default. A clean
/// companion binding can be retargeted once by the existing owner-only bridge.
Future<CompanionAuxiliaryCapability?> museChatCapability({
  required DshClient client,
  required CompanionSessions companion,
  required String? workSession,
  required ModelSelection? explicit,
  required bool Function() current,
}) async {
  if (!client.canReachDshGo) return null;
  final catalog = await client.listModels();
  if (!current()) return null;
  // The Work projection is only read, never updated or used as a chat target.
  final work = explicit == null && workSession != null ? (await client.projections(workSession))?.nextModel : null;
  if (!current()) return null;
  final selection = explicit ?? museModelDefault(catalog, work);
  if (!_available(catalog, selection)) return null;
  final desired = selection!;
  Future<CompanionAuxiliaryCapability?> inspect(ModelSelection target) async {
    if (!current()) return null;
    final binding = await companion.ensureForCharacter(_companionLane(target));
    if (!current() || binding.sessionId == workSession) return null;
    final session = binding.sessionId;
    Future<CompanionAuxiliaryCapability?> restore() async {
      await client.restoreCompanionSessionModel(session, target);
      if (!current()) return null;
      final verified = await client.readCompanionAuxiliaryCapability(session);
      if (!current() || verified?.provider != target.provider || verified?.model != target.model) {
        return null;
      }
      return verified;
    }

    final CompanionAuxiliaryCapability? cap;
    try {
      cap = await client.readCompanionAuxiliaryCapability(session);
    } on CompanionAuxiliaryFailure catch (error) {
      // The pinned bridge emits this exact code only if the recognized companion
      // lane has no current model. Never turn a missing/forbidden route into a write.
      if (error.httpStatus != 409 || error.code != 'companion/auxiliary-model-unavailable') rethrow;
      return current() ? restore() : null;
    }
    if (!current() || cap == null) return null;
    if (cap.provider == target.provider && cap.model == target.model && target.reasoningEffort == null) {
      return cap;
    }
    // Projections expose effort; auxiliary capability only exposes provider/model.
    final projected = await client.projections(session);
    if (!current() || projected == null) return null;
    final active = projected.nextModel ?? catalog.defaultSelection;
    if (active == null || _modelKey(active) != _modelKey(target)) return restore();
    return cap.provider == target.provider && cap.model == target.model ? cap : null;
  }

  final first = await inspect(desired);
  final fallback = catalog.defaultSelection;
  // Only a positive backend response that says this Work route does not support
  // chat allows the automatic preference to follow the Host default instead.
  if (first != null &&
      !first.agentSupported &&
      explicit == null &&
      fallback != null &&
      _available(catalog, fallback) &&
      _modelKey(desired) != _modelKey(fallback)) {
    return inspect(fallback);
  }
  return first;
}

class MuseModelTile extends ConsumerStatefulWidget {
  const MuseModelTile({super.key});
  @override
  ConsumerState<MuseModelTile> createState() => _MuseModelTileState();
}

class _MuseModelTileState extends ConsumerState<MuseModelTile> {
  bool _saving = false;
  bool _failed = false;

  Future<void> _save(String host, Object scope, ModelSelection? selection, {bool effortTouched=false}) async {
    if (!mounted ||
        _saving ||
        museModelHostKey(ref.read(activeHostProvider)) != host ||
        !identical(scope, ref.read(modelSelectionScopeProvider))) {
      return;
    }
    setState(() {
      _saving = true;
      _failed = false;
    });
    try {
      final client = ref.read(activeConnectionProvider).asData?.value?.client;
      bool current() => mounted &&
        museModelHostKey(ref.read(activeHostProvider)) == host &&
        identical(scope,ref.read(modelSelectionScopeProvider)) &&
        identical(client,ref.read(activeConnectionProvider).asData?.value?.client);
      if (!current()) throw StateError('owner scope changed');
      await saveMuseModelPreference(host, selection);
      if (mounted) ref.invalidate(museModelPreferenceProvider(host));
      // Auto defaults attached by model selection are not an explicit owner
      // effort choice. Local preference saves never depend on network CAS.
      if (effortTouched && selection?.reasoningEffort != null) {
        try {
          await pinMuseManualEffort(client,selection,current);
        } on Object {
          if (current()) _manualUnconfirmed(context);
        }
      }
    } on Object {
      if (mounted) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final host = museModelHostKey(ref.watch(activeHostProvider));
    final scope = ref.watch(modelSelectionScopeProvider);
    final preference = ref.watch(museModelPreferenceProvider(host));
    final catalog = ref.watch(currentModelCatalogProvider);
    final session = ref.watch(currentSessionProvider);
    final work = session == null ? null : ref.watch(_museWorkModelProvider(session)).asData?.value;
    final explicit = preference.value;
    final effective = explicit ?? museModelDefault(catalog, work);
    final name = effective == null ? null : modelShortName(effective, catalog);
    final effort = effective?.reasoningEffort;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final effortHint = effort == null ? '' : '\n' +
      (effort == 'off' || effort == 'none' || effort == 'disabled'
        ? (zh ? '已选择关闭请求，实际关闭由供应商协议决定' : 'Off requested; actual effect depends on provider')
        : (zh ? '所选请求档：$effort（以实际模型请求为准）' : 'Selected request effort: $effort'));
    return ListTile(
      key: const ValueKey('muse-chat-model'),
      leading: const Icon(Icons.auto_awesome_outlined),
      title: Text(l.hermesChatModel),
      subtitle: Text(
        _failed || preference.hasError
            ? l.commonSaveFailedRetry
            : explicit != null
            ? '${name!}$effortHint'
            : name == null
            ? l.commonDefault
            : '${l.commonDefault} · $name$effortHint',
      ),
      trailing: _saving || preference.isLoading
          ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
          : explicit == null && !preference.hasError
          ? const Icon(Icons.chevron_right)
          : IconButton(
              key: const ValueKey('muse-reset-chat-model'),
              tooltip: l.commonDefault,
              onPressed: () => unawaited(_save(host, scope, null)),
              icon: const Icon(Icons.restart_alt),
            ),
      onTap: _saving || preference.isLoading
          ? null
          : () => showModelSheet(
              context,
              current: effective,
              onSelected: (selection) => unawaited(_save(host, scope, selection)),
              onSelectedWithEffort: (selection, touched) => unawaited(_save(host,scope,selection,effortTouched:touched)),
              confirmSelection: true,
              selectionTitle: l.hermesChatModel,
              allowAccountSetup: false,
            ),
    );
  }
}


/// The Chat composer's model pill, wired to the same independent Chat model
/// preference as [MuseModelTile] (never the Work session default). Its
/// catalogue and provider/credential list are the shared Work ones.
class MuseChatModelPill extends ConsumerStatefulWidget {
  const MuseChatModelPill({super.key});

  @override
  ConsumerState<MuseChatModelPill> createState() => _MuseChatModelPillState();
}

class _MuseChatModelPillState extends ConsumerState<MuseChatModelPill> {
  bool _saving = false;

  Future<void> _save(String host, Object scope, ModelSelection selection, {bool effortTouched=false}) async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      final client = ref.read(activeConnectionProvider).asData?.value?.client;
      bool current() => mounted &&
        museModelHostKey(ref.read(activeHostProvider)) == host &&
        identical(scope,ref.read(modelSelectionScopeProvider)) &&
        identical(client,ref.read(activeConnectionProvider).asData?.value?.client);
      if (!current()) throw StateError('owner scope changed');
      await saveMuseModelPreference(host, selection);
      if (mounted) ref.invalidate(museModelPreferenceProvider(host));
      if (effortTouched && selection.reasoningEffort != null) {
        try {
          await pinMuseManualEffort(client,selection,current);
        } on Object {
          if (current()) _manualUnconfirmed(context);
        }
      }
    } on Object {
      if (mounted) {
        final l = context.l10n;
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(l.commonSaveFailedRetry)));
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final host = museModelHostKey(ref.watch(activeHostProvider));
    final scope = ref.watch(modelSelectionScopeProvider);
    final preference = ref.watch(museModelPreferenceProvider(host));
    final catalog = ref.watch(currentModelCatalogProvider);
    final session = ref.watch(currentSessionProvider);
    final explicit = preference.value;
    final work = explicit == null && session != null
        ? ref.watch(_museWorkModelProvider(session)).asData?.value
        : null;
    final effective = explicit ?? museModelDefault(catalog, work);
    return ComposerModelPill(
      selection: effective,
      confirmSelection: true,
      selectionTitle: context.l10n.hermesChatModel,
      allowAccountSetup: false,
      onSelectedWithEffort: (selection,touched) {
        if (museModelHostKey(ref.read(activeHostProvider)) != host ||
            !identical(scope,ref.read(modelSelectionScopeProvider))) return;
        unawaited(_save(host,scope,selection,effortTouched:touched));
      },
      onSelected: (selection) {
        if (museModelHostKey(ref.read(activeHostProvider)) != host ||
            !identical(scope, ref.read(modelSelectionScopeProvider))) {
          return;
        }
        unawaited(_save(host, scope, selection));
      },
    );
  }
}
