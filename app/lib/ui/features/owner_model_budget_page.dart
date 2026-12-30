// Owner-approved model routes are independent of the shared model catalog
// and of Chat, Work, growth and memory defaults. The Host owns the ledger.
import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../../state/models_state.dart';
import '../../state/read_list_identity.dart';
import '../chat/model_sheet.dart';

const _path = '/dsh-go/v1/owner-budget';
String _s(String zh, String en) => AppLocale.isEnglish ? en : zh;
String get ownerModelBudgetTitle => _s('模型授权', 'Model access');

const _purposes = ['work', 'work-fallback', 'growth'];
String _purpose(String value) => switch (value) {
  'work' => _s('工作执行', 'Work execution'),
  'work-fallback' => _s('工作故障备选', 'Work fallback'),
  'growth' => _s('自主成长后台', 'Background growth'),
  _ => value,
};

String _purposeScope(String value) => switch (value) {
  'work' => _s('自动工作执行及原 Chat 自然回报的实际模型调用。',
      'Actual model calls for automatic Work execution and natural reports in the originating Chat.'),
  'work-fallback' => _s('仅在工作失败后的备选执行中使用，不供原 Chat 回报调用。',
      'Fallback execution only after Work fails; not for reports in the originating Chat.'),
  'growth' => _s('后台成长执行及原 Chat 自然回报的实际模型调用。',
      'Actual model calls for background growth and natural reports in the originating Chat.'),
  _ => value,
};

bool _same(ModelSelection a, ModelSelection b) =>
    a.provider == b.provider && a.model == b.model && a.reasoningEffort == b.reasoningEffort;
String _route(ModelSelection s) =>
    '${s.provider} / ${s.model}${s.reasoningEffort == null ? '' : ' · ${s.reasoningEffort}'}';

class _Grant {
  _Grant.fromJson(Map<String, dynamic> data)
    : id = data['id'] as String,
      selection = ModelSelection.fromJson(data['selection'])!,
      purpose = data['purpose'] as String,
      status = data['status'] as String,
      expiresAt = DateTime.fromMillisecondsSinceEpoch(data['expiresAt'] as int),
      maxCalls = data['maxCallsPerDay'] as int,
      callsToday = data['callsToday'] as int,
      remainingCalls = _count(data['remainingCalls']),
      reservedCalls = _count(data['reservedCalls']) {
    if (id.isEmpty || !_purposes.contains(purpose) ||
        !['approved', 'revoked', 'expired'].contains(status) ||
        data['costClass'] != 'owner-approved-metered' ||
        data['verifiedProviderBalance'] != false ||
        maxCalls < 1 || maxCalls > 100 || callsToday < 0) {
      throw const FormatException('invalid model grant');
    }
  }

  final String id;
  final ModelSelection selection;
  final String purpose, status;
  final DateTime expiresAt;
  final int maxCalls, callsToday;
  final int? remainingCalls, reservedCalls;
  static int? _count(Object? raw) => raw is int && raw >= 0 ? raw : null;
}

class _Snapshot {
  _Snapshot.fromJson(Map<String, dynamic> data)
    : revision = data['revision'] as int,
      legacy = data['legacy'] as Map<String, dynamic>?,
      grants = (data['grants'] as List<dynamic>).map((g) => _Grant.fromJson(g as Map<String, dynamic>)).toList(),
      stopped = data['stopped'] as bool,
      available = data['available'] == true,
      nextResetAt = data['nextResetAt'] is String ? DateTime.tryParse(data['nextResetAt'] as String) : null,
      dayTimeZone = data['dayTimeZone'] == 'UTC' ? 'UTC' : null {
    if (data['v'] != 1 || revision < 0 ||
        grants.map((g) => g.id).toSet().length != grants.length ||
        (legacy != null && legacy!['costClass'] != 'legacy-metered')) {
      throw const FormatException('invalid model ledger');
    }
  }
  final int revision;
  final Map<String, dynamic>? legacy;
  final List<_Grant> grants;
  final bool stopped, available;
  final DateTime? nextResetAt;
  final String? dayTimeZone;
}

/// Owns one Host for the lifetime of this route. Reconnecting to the same
/// Host discards the previous draft; switching Host cannot silently retarget
/// a form or a pending write.
class OwnerModelBudgetPage extends ConsumerStatefulWidget {
  const OwnerModelBudgetPage({super.key, this.initialSelection, this.initialPurpose, this.expectedHost});
  final ModelSelection? initialSelection;
  final String? initialPurpose;
  final HostRef? expectedHost;
  @override
  ConsumerState<OwnerModelBudgetPage> createState() => _OwnerModelBudgetPageState();
}

class _OwnerModelBudgetPageState extends ConsumerState<OwnerModelBudgetPage> {
  late final HostRef _host;

  @override
  void initState() {
    super.initState();
    // Bind before the first async connection/model list refresh.
    _host = widget.expectedHost ?? ref.read(activeHostProvider);
  }

  @override
  Widget build(BuildContext context) {
    final active = ref.watch(activeHostProvider);
    final connection = ref.watch(activeConnectionProvider).asData?.value;
    final live = ref.watch(readListLiveConnectionProvider);
    final scope = ref.watch(modelSelectionScopeProvider);
    final client = connection?.client;
    final matching = active == _host && client != null && identical(client, live?.client);
    return Scaffold(
      appBar: AppBar(title: Text(ownerModelBudgetTitle)),
      body: SafeArea(
        child: !matching
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(20),
                  child: Text(_s('宿主未连接或已切换，请返回后重新打开模型授权。', 'Host disconnected or changed. Reopen model access.')),
                ),
              )
            : _BudgetEditor(key: ObjectKey(scope), client: client, host: _host, scope: scope,
                initialSelection: widget.initialSelection, initialPurpose: widget.initialPurpose),
      ),
    );
  }
}

class _BudgetEditor extends ConsumerStatefulWidget {
  const _BudgetEditor({super.key, required this.client, required this.host, required this.scope, this.initialSelection, this.initialPurpose});
  final DshClient client;
  final HostRef host;
  final Object scope;
  final ModelSelection? initialSelection;
  final String? initialPurpose;

  @override
  ConsumerState<_BudgetEditor> createState() => _BudgetEditorState();
}

class _BudgetEditorState extends ConsumerState<_BudgetEditor> {
  late final Object? _generation;
  final _calls = TextEditingController(text: '5');
  final _days = TextEditingController(text: '7');
  _Snapshot? _snapshot;
  ModelSelection? _selected;
  String _purposeValue = 'work';
  String? _message;
  bool _busy = false, _confirmed = false, _stale = false, _unavailable = false;

  bool get _current => mounted &&
      ref.read(activeHostProvider) == widget.host &&
      identical(widget.client, ref.read(activeConnectionProvider).asData?.value?.client) &&
      identical(widget.client, ref.read(readListLiveConnectionProvider)?.client) &&
      identical(widget.scope, ref.read(modelSelectionScopeProvider)) &&
      identical(_generation, widget.client.mux.generation);

  bool get _authenticated {
    final client = widget.client;
    if (!client.canReachDshGo) return false;
    final c = client.connection;
    return ['127.0.0.1', '::1'].contains(c.baseUri.host) || c.baseUri.scheme == 'https' && c.hasCookie;
  }

  bool _validSelection(ModelCatalog? catalog) {
    if (!isValidModelSelection(catalog, _selected)) return false;
    final model = findModel(catalog, _selected);
    return model != null && (model.efforts.isEmpty || _selected?.reasoningEffort != null);
  }

  int? get _maxCalls => int.tryParse(_calls.text);
  int? get _expiresDays => int.tryParse(_days.text);
  bool get _validLimits => _maxCalls != null && _maxCalls! >= 1 && _maxCalls! <= 100 &&
      _expiresDays != null && _expiresDays! >= 1 && _expiresDays! <= 30;

  @override
  void initState() {
    super.initState();
    _generation = widget.client.mux.generation;
    // Just a draft: no implicit checkbox, authorization or model request.
    _selected = widget.initialSelection;
    if (_purposes.contains(widget.initialPurpose)) _purposeValue = widget.initialPurpose!;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _refresh();
    });
  }

  @override
  void dispose() {
    _calls.dispose();
    _days.dispose();
    super.dispose();
  }

  void _changed() {
    setState(() {
      _confirmed = false;
      _message = null;
    });
  }

  void _unsupported() {
    _snapshot = null;
    _unavailable = true;
    _confirmed = false;
    _message = _s('当前宿主不支持模型授权或服务暂不可用，未能核实授权状态。', 'This host does not support model access or the service is unavailable. Access could not be verified.');
  }

  _Snapshot? _decode(DshHttpResponse response) {
    if ([404, 503].contains(response.statusCode)) {
      _unsupported();
      return null;
    }
    if (response.statusCode != 200) throw const FormatException('owner-budget response');
    final decoded = _Snapshot.fromJson(jsonDecode(utf8.decode(response.body)) as Map<String, dynamic>);
    if (!decoded.available) {
      _unsupported();
      return null;
    }
    return decoded;
  }

  Future<_Snapshot?> _read() async {
    final response = await widget.client.connection.get(_path, timeout: const Duration(seconds: 10));
    if (!_current) return null;
    return _decode(response);
  }

  Future<void> _refresh() async {
    if (_busy || !_current) return;
    if (!_authenticated) {
      setState(_unsupported);
      return;
    }
    setState(() {
      _busy = true;
      _message = null;
      _confirmed = false;
    });
    try {
      final snapshot = await _read();
      if (!_current || snapshot == null) return;
      _snapshot = snapshot;
      _unavailable = false;
      _stale = false;
    } on Object {
      if (_current) {
        _stale = true;
        _message = _s('无法核实宿主授权，请刷新。', 'Could not verify host access. Refresh to try again.');
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  Future<void> _choose() async {
    if (!_current || _busy || _stale || _snapshot?.available != true) return;
    ModelSelection? draft;
    await showModelSheet(
      context,
      current: _selected,
      confirmSelection: true,
      allowAccountSetup: false,
      selectionTitle: _s('选择要授权的模型与档位', 'Choose a model and effort to authorize'),
      onSelected: (value) => draft = value,
    );
    if (!_current || draft == null) return;
    if (!isValidModelSelection(ref.read(currentModelCatalogProvider), draft)) {
      setState(() => _message = _s('模型目录已变化，请重新选择。', 'The model catalog changed. Select again.'));
      return;
    }
    setState(() {
      _selected = draft;
      _confirmed = false;
      _message = null;
    });
  }

  Future<void> _grant() async {
    final selection = _selected;
    final calls = _maxCalls, days = _expiresDays;
    final snapshot = _snapshot;
    if (!_current || !_authenticated || _busy || _stale || snapshot == null || snapshot.stopped ||
        !_confirmed || selection == null || !_validLimits || calls == null || days == null ||
        !_validSelection(ref.read(currentModelCatalogProvider))) {
      return;
    }
    final purpose = _purposeValue;
    await _write(
      {
        'revision': snapshot.revision,
        'action': 'grant',
        'selection': selection.toJson(),
        'purpose': purpose,
        'maxCallsPerDay': calls,
        'expiresInDays': days,
        'confirmProviderCap': true,
      },
      // Match both the returned admission and actual independent GET. The
      // Host is authoritative about its absolute expiration clock.
      (admitted, readback) {
        final accepted = admitted.grants.where((g) =>
            _same(g.selection, selection) && g.purpose == purpose &&
            g.status == 'approved' && g.maxCalls == calls);
        return accepted.any((a) => readback.grants.any((g) =>
            g.id == a.id && _same(g.selection, selection) && g.purpose == purpose &&
            g.status == 'approved' && g.maxCalls == calls && g.expiresAt == a.expiresAt));
      },
    );
  }

  Future<void> _revoke(_Grant grant) async {
    final snapshot = _snapshot;
    if (!_current || !_authenticated || _busy || _stale || snapshot == null || grant.status != 'approved') return;
    final approved = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(_s('撤销模型授权？', 'Revoke model access?')),
        content: Text('${_route(grant.selection)}\n${_purpose(grant.purpose)}'),
        actions: [
          TextButton(onPressed: () => Navigator.of(dialog).pop(false), child: Text(dialog.l10n.commonCancel)),
          FilledButton(
            key: const ValueKey('owner-budget-confirm-revoke'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(_s('撤销', 'Revoke')),
          ),
        ],
      ),
    );
    if (approved != true || !_current || _busy || _stale || !identical(snapshot, _snapshot)) return;
    await _write(
      {'revision': snapshot.revision, 'action': 'revoke', 'grantId': grant.id},
      (admitted, readback) => [admitted, readback].every((s) =>
          s.grants.any((g) => g.id == grant.id && g.status == 'revoked')),
    );
  }

  Future<void> _write(
    Map<String, Object?> body,
    bool Function(_Snapshot admitted, _Snapshot readback) verified,
  ) async {
    if (!_current || !_authenticated || _busy || _stale) return;
    setState(() {
      _busy = true;
      _confirmed = false; // never automatically retry a metered admission
      _message = null;
    });
    try {
      final response = await widget.client.connection.postJson(_path, body, timeout: const Duration(seconds: 10));
      if (!_current) return;
      if (response.statusCode == 409) {
        _stale = true;
        Object? code;
        try {
          code = (jsonDecode(response.text) as Map)['error'];
        } on Object {
          // No external error text is displayed.
        }
        _message = code == 'model-unavailable'
            ? _s('宿主模型已不可用，请刷新并重新选择。', 'The host model is no longer available. Refresh and select again.')
            : _s('授权已在其他会话更新，请刷新后重新确认。', 'Access changed elsewhere. Refresh and confirm again.');
        return;
      }
      final admitted = _decode(response);
      if (admitted == null) return;
      final actual = await _read();
      if (!_current || actual == null) return;
      _snapshot = actual;
      if (admitted.revision <= (body['revision'] as int) ||
          actual.revision < admitted.revision || !verified(admitted, actual)) {
        _stale = true;
        _message = _s('未能确认保存结果，请刷新核实；不会自动重复提交。', 'Could not confirm the save. Refresh to verify; it will not be resubmitted automatically.');
        return;
      }
      _message = _s('授权已保存并核实。', 'Access saved and verified.');
    } on Object {
      if (_current) {
        _stale = true;
        _message = _s('保存结果未确认，请刷新核实；不会自动重复提交。', 'Save unconfirmed. Refresh to verify; it will not be resubmitted automatically.');
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  Widget _limitField(TextEditingController controller, String key, String label, String hint, bool available) =>
      TextField(
        key: ValueKey(key),
        controller: controller,
        enabled: available,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        decoration: InputDecoration(labelText: label, helperText: hint),
        onChanged: (_) => _changed(),
      );

  @override
  Widget build(BuildContext context) {
    final catalog = ref.watch(currentModelCatalogProvider);
    // Watching scope/host inside the route also ensures a stale callback never
    // re-enables a retired editor before the parent replaces it.
    ref.watch(modelSelectionScopeProvider);
    final data = _snapshot;
    final ready = _current && !_busy && !_stale && data?.available == true && !_unavailable;
    final canGrant = ready && data?.stopped == false;
    final headings = Theme.of(context).textTheme.titleMedium;

    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
      children: [
        Text(_s('只授权当前宿主的指定用途，不改变 Chat、Work、后台成长或记忆的默认模型。',
          'Authorize a specific purpose on this host only. Chat, Work, growth and memory defaults are unchanged.')),
        const SizedBox(height: 12),
        Text(_s('模型目录可选不代表已授权或免费；服务商真实费用和余额未知。次数及期限是知遥侧限制，不是金额硬上限。',
          'A model in the catalog is not authorized or necessarily free. Provider charges and balance are unknown. Calls and expiry are local limits, not a monetary cap.')),
        const SizedBox(height: 8),
        Text(_s('同一模型不同档位分别授权、分别计次，多个授权的次数可累加。手动 Chat/Work 不计入此自动额度。',
          'Each effort of the same model is authorized and metered separately; allowances may add up across grants. Manual Chat/Work is not counted against this automatic allowance.'),
          key: const ValueKey('owner-budget-meter-scope')),
        if (_busy) ...[const SizedBox(height: 12), const LinearProgressIndicator()],
        if (_message != null) ...[
          const SizedBox(height: 12),
          Text(_message!, key: const ValueKey('owner-budget-message')),
        ],
        Align(
          alignment: Alignment.centerRight,
          child: OutlinedButton.icon(
            key: const ValueKey('owner-budget-refresh'),
            onPressed: _busy ? null : _refresh,
            icon: const Icon(Icons.refresh),
            label: Text(_s('刷新授权记录', 'Refresh access')),
          ),
        ),
        if (data?.legacy case final legacy?) ...[
          Text(_s('现有宿主模型（原有使用链）', 'Existing host route (legacy)'), style: headings),
          Text('${legacy['provider']} / ${legacy['model']}'),
          Text(_s('原有独立用量，费用未核实。', 'Legacy usage; charges unverified.')),
          const SizedBox(height: 16),
        ],
        if (data?.stopped == true)
          Text(_s('宿主预算已停止；不可新增授权，可查看或撤销已有授权。', 'Host budgeting is stopped. Existing access may be viewed or revoked, but new access cannot be granted.')),
        if (data != null && !_unavailable) ...[
          Text(_s('按用途授权新模型', 'Grant model access by purpose'), style: headings),
          ListTile(
            key: const ValueKey('owner-budget-pick'),
            contentPadding: EdgeInsets.zero,
            title: Text(_selected == null ? _s('选择模型及档位', 'Select model and effort') : modelShortName(_selected, catalog)),
            subtitle: _selected == null ? null : Text(_route(_selected!)),
            trailing: const Icon(Icons.chevron_right),
            onTap: canGrant && catalog != null ? _choose : null,
          ),
          if (catalog == null) Text(_s('尚未取得当前宿主真实模型目录。', 'The current host model catalog is not available yet.')),
          if (_selected != null && !_validSelection(catalog))
            Text(_s('所选模型或档位已失效，请重新选择。', 'Selected model or effort is unavailable. Select again.')),
          DropdownButtonFormField<String>(
            key: const ValueKey('owner-budget-purpose'),
            initialValue: _purposeValue,
            decoration: InputDecoration(labelText: _s('授权用途', 'Purpose')),
            items: [for (final purpose in _purposes) DropdownMenuItem(value: purpose, child: Text(_purpose(purpose)))],
            onChanged: canGrant ? (value) {
              if (value == null || value == _purposeValue) return;
              _purposeValue = value;
              _changed();
            } : null,
          ),
          _limitField(_calls, 'owner-budget-calls', _s('每日最多调用次数', 'Calls per day'), '1–100', canGrant),
          _limitField(_days, 'owner-budget-days', _s('授权有效天数', 'Days until expiry'), '1–30', canGrant),
          CheckboxListTile(
            key: const ValueKey('owner-budget-cap-confirm'),
            contentPadding: EdgeInsets.zero,
            value: _confirmed,
            title: Text(_s('我已在服务商处确认独立额度/限额（包括免费额度），了解实际费用未知。',
              'I have confirmed a separate provider quota or cap (including free quotas) and understand the actual charges are unknown.')),
            subtitle: Text(_purposeScope(_purposeValue), key: const ValueKey('owner-budget-confirm-scope')),
            onChanged: canGrant ? (value) => setState(() => _confirmed = value == true) : null,
          ),
          FilledButton(
            key: const ValueKey('owner-budget-save'),
            onPressed: canGrant && _confirmed && _validLimits && _validSelection(catalog) ? _grant : null,
            child: Text(_s('确认授权', 'Confirm access')),
          ),
          const SizedBox(height: 24),
          Text(_s('宿主授权记录', 'Host access records'), style: headings),
          if (data.grants.isEmpty) Text(_s('暂无新增模型授权。', 'No additional model access has been granted.')),
          if (data.nextResetAt != null && data.dayTimeZone != null)
            Text(_s('日调用授权在 UTC 00:00 重置 · 本地下一次 ${data.nextResetAt!.toLocal().toString().substring(0, 16)}',
              'Daily grants reset at 00:00 UTC · Next local reset ${data.nextResetAt!.toLocal().toString().substring(0, 16)}'),
                key: const ValueKey('owner-budget-reset-time')),
          if (data.nextResetAt == null || data.dayTimeZone == null)
            Text(_s('宿主未报告下一次日切时间。', 'Host has not reported the daily reset.')),
          for (final grant in data.grants) ...[
            const Divider(),
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(_route(grant.selection)),
              subtitle: Text([
                _purpose(grant.purpose),
                _purposeScope(grant.purpose),
                switch (grant.status) {
                  'approved' => _s('已授权', 'Approved'),
                  'revoked' => _s('已撤销', 'Revoked'),
                  _ => _s('已过期', 'Expired'),
                },
                _s('今日 ${grant.callsToday}/${grant.maxCalls} 次', 'Today: ${grant.callsToday}/${grant.maxCalls} calls'),
                if (grant.purpose == 'growth')
                  _s('剩余物理调用：${grant.remainingCalls ?? '待核实'} · 已预留：${grant.reservedCalls ?? '待核实'}',
                    'Physical calls remaining: ${grant.remainingCalls ?? 'Unknown'} · Reserved: ${grant.reservedCalls ?? 'Unknown'}'),
                _s('有效至 ${grant.expiresAt.toLocal().toString().split('.').first}', 'Expires: ${grant.expiresAt.toLocal().toString().split('.').first}'),
                _s('服务商余额/费用未核实', 'Provider balance and charges unverified'),
              ].join('\n')),
              trailing: grant.status == 'approved'
                  ? TextButton(
                      key: ValueKey('owner-budget-revoke-${grant.id}'),
                      onPressed: ready ? () => _revoke(grant) : null,
                      child: Text(_s('撤销', 'Revoke')),
                    )
                  : null,
            ),
          ],
        ],
      ],
    );
  }
}
