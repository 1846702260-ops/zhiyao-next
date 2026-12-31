// One route resolver for the Chat UI, native sender and legacy auxiliary path.
// The Work projection is an input, never a target for a Chat model mutation.
import 'package:dsh_client/dsh_client.dart';

bool sameMuseModel(ModelSelection? a, ModelSelection? b) =>
    a?.provider == b?.provider && a?.model == b?.model && a?.reasoningEffort == b?.reasoningEffort;

bool museModelAvailable(ModelCatalog? catalog, ModelSelection? selection) {
  if (catalog == null || selection == null || !catalog.routableProviders.contains(selection.provider)) {
    return false;
  }
  for (final model in catalog.models) {
    if (model.provider == selection.provider && model.id == selection.model) {
      return selection.reasoningEffort == null || model.efforts.any((e) => e.id == selection.reasoningEffort);
    }
  }
  // Older hosts may report the authoritative default but omit the model
  // directory. Do not infer that a different Work route is supported.
  return catalog.models.isEmpty && sameMuseModel(selection, catalog.defaultSelection);
}

ModelSelection? museModelDefault(ModelCatalog? catalog, ModelSelection? work) => museModelAvailable(catalog, work)
    ? work
    : museModelAvailable(catalog, catalog?.defaultSelection)
    ? catalog!.defaultSelection
    : null;

/// No owner prompt has entered the native inbox when this check fails.
class MuseModelUnverified implements Exception {
  const MuseModelUnverified();
}

/// Only a current, canonical Chat session gets retargeted. Its selection
/// endpoint already verifies the exact provider/model/effort in the response.
/// The legacy native setter must also return the same selection.
Future<bool> reconcileMuseChatModel(
  DshClient client,
  String sessionId,
  ModelSelection? explicit, {
  ModelCatalog? catalog,
  ModelSelection? work,
  bool Function()? currentChat,
  Future<bool> Function(String sessionId, ModelSelection model)? selectModel,
}) async {
  bool currentScope() => currentChat?.call() != false;
  final select = selectModel ?? client.selectChatSessionModel;
  if (!currentScope()) return false;
  try {
    final target = explicit ?? museModelDefault(catalog ?? await client.listModels(), work);
    if (!currentScope() || target == null) return false;
    // Explicit selection is always reconciled against its native setter. The
    // implicit route skips it only when the live Chat projection is identical.
    if (explicit == null) {
      final projection = await client.projections(sessionId);
      if (!currentScope()) return false;
      if (sameMuseModel(projection?.nextModel, target)) return true;
    }
    if (await select(sessionId, target)) return currentScope();
    if (!currentScope()) return false;
    final selected = await client.setModel(
      sessionId,
      provider: target.provider,
      model: target.model,
      reasoningEffort: target.reasoningEffort,
    );
    return currentScope() && sameMuseModel(selected, target);
  } on Object {
    // Reconnect can retire a selection between awaits. Never manufacture a
    // successful verification or silently choose another provider.
    return false;
  }
}

/// The actual last native request is not the next selected model, and says
/// nothing about a provider's private implementation of reasoning.
class MuseRequestedModel {
  const MuseRequestedModel(this.selection, this.at, this.seq);
  final ModelSelection selection;
  final DateTime at;
  final int seq;
}

MuseRequestedModel? museRequestedModelFromEvent(SessionLogEvent event) {
  if (event.type != 'request/header') return null;
  final header = event.data['header'];
  if (header is! Map) return null;
  final config = header['config'];
  if (config is! Map) return null;
  final provider = config['provider'];
  final model = config['model'];
  final effort = config['reasoningEffort'];
  // Keep only structured route metadata, never prompt, tool or header contents.
  bool label(Object? v) => v is String && v.isNotEmpty && v.length <= 160 && RegExp(r'^[A-Za-z0-9._:/-]+$').hasMatch(v);
  if (!label(provider) || !label(model)) return null;
  return MuseRequestedModel(
    ModelSelection(
      provider: provider as String,
      model: model as String,
      reasoningEffort: label(effort) ? effort as String : null,
    ),
    event.time,
    event.seq,
  );
}

/// Incremental native log projection; rebuild only when the actual log
/// incarnation changes (new host/session, replacement or history prepend).
class MuseRequestedModelIndex {
  Object? _scope;
  SessionLogView? _view;
  int? _epoch;
  int? _cursor;
  MuseRequestedModel? _latest;

  MuseRequestedModel? update(Object scope, Iterable<SessionLogEvent> events) {
    final view = events is SessionLogView ? events : null;
    if (_scope != scope || view == null || !identical(view, _view) || _epoch != view.epoch) {
      _scope = scope;
      _view = view;
      _epoch = view?.epoch;
      _cursor = null;
      _latest = null;
    }
    final pending = view != null && _cursor != null ? view.eventsAfter(_cursor!) : events;
    for (final event in pending) {
      // The latest malformed header means its selection is unverified, not
      // evidence that an older request was the one that just ran.
      if (event.type == 'request/header') _latest = museRequestedModelFromEvent(event);
      _cursor = event.seq;
    }
    return _latest;
  }
}
