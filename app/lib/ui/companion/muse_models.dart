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
import '../../state/chat_state.dart';
import '../../state/notify_state.dart' show nativeChatSurfaceProvider;
import '../../state/hosts_state.dart';
import '../../state/models_state.dart';
import '../../state/sessions_state.dart';
import '../chat/model_sheet.dart';
import 'muse_model_route.dart';
export 'muse_model_route.dart' show museModelDefault;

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

final museWorkModelProvider = FutureProvider.autoDispose.family<ModelSelection?, String>((ref, session) async {
  ref.watch(modelSelectionScopeProvider);
  // The Work selector also invalidates this catalogue after a confirmed switch.
  ref.watch(modelCatalogProvider);
  final connection = ref.watch(activeConnectionProvider).asData?.value;
  if (connection == null) return null;
  return (await connection.client.projections(session))?.nextModel;
});


enum MuseModelSource { explicit, work, host, unknown }
typedef MuseEffectiveModel = ({ModelSelection? selection, MuseModelSource source});

final museEffectiveModelProvider = Provider<MuseEffectiveModel>((ref) {
  final host = museModelHostKey(ref.watch(activeHostProvider));
  final preference = ref.watch(museModelPreferenceProvider(host));
  if (preference.isLoading || preference.hasError) {
    return (selection: null, source: MuseModelSource.unknown);
  }
  if (preference.value case final explicit?) {
    return (selection: explicit, source: MuseModelSource.explicit);
  }
  final catalog = ref.watch(currentModelCatalogProvider);
  final session = ref.watch(currentSessionProvider);
  final workStatus = session == null ? null : ref.watch(museWorkModelProvider(session));
  if (catalog == null || workStatus?.isLoading == true || workStatus?.hasError == true) {
    return (selection: null, source: MuseModelSource.unknown);
  }
  final work = workStatus?.asData?.value;
  final effective = museModelDefault(catalog, work);
  return (selection: effective, source: effective == null
      ? MuseModelSource.unknown
      : sameMuseModel(effective, work) ? MuseModelSource.work : MuseModelSource.host);
});

Future<void> saveMuseModelPreference(String host, ModelSelection? selection) async {
  final prefs = await SharedPreferences.getInstance();
  final key = _prefKey(host);
  final ok = selection == null ? await prefs.remove(key) : await prefs.setString(key, _modelKey(selection));
  if (!ok) throw StateError('chat model preference not saved');
}

/// Share the mounted canonical Chat's actual request evidence with the
/// right drawer. No additional session or polling is created.
class MuseRequestedModelController extends Notifier<MuseRequestedModel?> {
  final _index = MuseRequestedModelIndex();

  @override
  MuseRequestedModel? build() {
    final host = ref.watch(activeHostProvider);
    final surface = ref.watch(nativeChatSurfaceProvider);
    final id = surface?.sessionId;
    if (surface == null || surface.host != host || id == null) return null;
    ref.watch(chatProvider(id));
    final events = ref.read(chatProvider(id).notifier).events;
    return _index.update((host, id), events);
  }
}

final museRequestedModelProvider =
    NotifierProvider.autoDispose<MuseRequestedModelController, MuseRequestedModel?>(MuseRequestedModelController.new);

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
  if (!museModelAvailable(catalog, selection)) return null;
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
      museModelAvailable(catalog, fallback) &&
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
    final explicit = preference.value;
    final route = ref.watch(museEffectiveModelProvider);
    final effective = route.selection;
    final name = effective == null ? null : modelShortName(effective, catalog);
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final source = switch (route.source) {
      MuseModelSource.explicit => zh ? '独立选择' : 'Independent',
      MuseModelSource.work => zh ? '跟随 Work' : 'Follow Work',
      MuseModelSource.host => zh ? '宿主默认' : 'Host default',
      MuseModelSource.unknown => zh ? '待核实' : 'Not verified',
    };
    final effort = effective?.reasoningEffort;
    final requestedEffort = effort ?? (zh ? '未指定' : 'Not specified');
    final requested = name == null
        ? source
        : '$source · $name\n${zh ? '下次请求档' : 'Next requested effort'}：$requestedEffort';
    final actual = ref.watch(museRequestedModelProvider);
    final actualSelection = actual?.selection;
    final actualLabel = actualSelection == null
        ? (zh ? '最近实际请求：尚无证据' : 'Last actual request: no evidence')
        : '${zh ? '最近实际请求' : 'Last actual request'}：'
            '${modelShortName(actualSelection, catalog)} · '
            '${actualSelection.reasoningEffort ?? (zh ? '档位未报告' : 'Effort not reported')}';
    final theme = Theme.of(context);
    return ListTile(
      key: const ValueKey('muse-chat-model'),
      leading: const Icon(Icons.auto_awesome_outlined),
      title: Text(l.hermesChatModel),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(_failed || preference.hasError ? l.commonSaveFailedRetry : requested,
              key: const ValueKey('muse-requested-model')),
          const SizedBox(height: 5),
          Tooltip(
            message: actualSelection == null ? (zh ? '尚无实际请求证据' : 'No actual request evidence')
                : '${actualSelection.provider}/${actualSelection.model} · ${actual!.at.toLocal()}',
            child: Text(actualLabel, key: const ValueKey('muse-actual-model'),
                style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
          ),
          if (actualSelection?.reasoningEffort == 'off' || actualSelection?.reasoningEffort == 'none' ||
              actualSelection?.reasoningEffort == 'disabled')
            Text(zh ? '已请求关闭，供应商是否实际关闭未核实。' : 'Off requested; provider behavior is not verified.',
                style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        ],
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
    final effective = ref.watch(museEffectiveModelProvider).selection;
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
