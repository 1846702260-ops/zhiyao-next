import 'growth_budget_preflight.dart';
import 'zy_growth_widgets.dart' show zyZeroOutputMessage;
import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/hosts_state.dart';
import '../../state/models_state.dart';
import '../../state/read_list_cache.dart';
import '../../state/read_list_identity.dart';
import '../../zy_life/zy_life_api.dart';
import '../chat/model_sheet.dart';
import '../features/owner_model_budget_page.dart';

Future<void> openGrowthSettings(BuildContext context, ZyLifeApi api) =>
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => FeedSettings(api: api)));

class FeedSettings extends ConsumerStatefulWidget {
  const FeedSettings({super.key, required this.api});
  final ZyLifeApi api;
  @override
  ConsumerState<FeedSettings> createState() => _FeedSettingsState();
}

class _FeedSettingsState extends ConsumerState<FeedSettings> {
  Map<String, Object?>? data;
  String? error;
  bool busy = false;
  bool _limitsExpanded = false;
  bool _scheduleUncertain = false;
  int revision = 0;
  final _scroll = ScrollController();
  Object? _scope;
  ModelSelection? savedModel;
  ModelSelection? selectedModel;
  bool? goalsEnabled;
  bool? _preparationEnabled;
  int? _preparationVersion;
  bool _preparationUncertain = false;

  bool sameModel(ModelSelection? a, ModelSelection? b) =>
      a?.provider == b?.provider && a?.model == b?.model && a?.reasoningEffort == b?.reasoningEffort;

  bool get sameClient =>
      widget.api.client != null && identical(widget.api.client, ref.read(readListLiveConnectionProvider)?.client);
  bool get currentScope => sameClient && identical(_scope, ref.read(modelSelectionScopeProvider));
  bool get modelChanged => !sameModel(savedModel, selectedModel);
  final values = <String, String>{};
  String mode = 'off';
  bool majorUpdates = false;
  bool paid = false, unknown = false, unattended = false;
  bool ideasEnabled = false;
  int ideasRefreshMinutes = 360;
  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  // Compare only saved owner choices. Runtime counters and authorization
  // readbacks may legitimately change while the separate grant page is open.
  String settingsFingerprint(Map<String, Object?>? value) => jsonEncode({
    for (final key in [
      'mode',
      'timezone',
      'timeWindow',
      'budget',
      'custom',
      'approvals',
      'growthModelSelection',
      'proactivePreparation',
      'emergencyStopped',
    ])
      key: value?[key],
    'ideasEnabled': (value?['ideas'] as Map?)?['enabled'],
    'ideasRefresh': (value?['ideas'] as Map?)?['refreshMinutes'],
    'goalsEnabled': (value?['goals'] as Map?)?['enabled'],
  });

  Future<void> load({String? action, Map<String, Object?>? patch, bool preserveDraft = false}) async {
    if (busy) return;
    // Never write a retained page into the previous host or an earlier connection generation.
    if (!sameClient || ((patch != null || action == 'resume') && !currentScope)) {
      setState(() => error = '当前宿主连接已失效或切换，请刷新或返回重新打开设置');
      return;
    }
    final scope = ref.read(modelSelectionScopeProvider);
    // Refresh/explicit emergency stop can rebind the SAME client after reconnect.
    // Other setting writes require a fresh readback from that generation.
    _scope = scope;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.api.schedule(action: action, patch: patch);
      if (!mounted) return;
      if (!currentScope || !identical(scope, _scope)) {
        setState(() => error = '宿主连接已变化，请重新读取后台设置');
        return;
      }
      _scheduleUncertain = false;
      if (preserveDraft && settingsFingerprint(data) == settingsFingerprint(result)) {
        data = result;
        _readPreparation(result);
        return;
      }
      if (preserveDraft) {
        error = '宿主设置已在别处变更，已读取最新设置，请核对后再保存。';
      }
      values.clear();
      data = result;
      _readPreparation(result);
      mode = result['mode'] as String;
      savedModel = ModelSelection.fromJson(result['growthModelSelection']);
      selectedModel = savedModel;
      for (final group in ['timeWindow', 'budget', 'custom']) {
        final fields = result[group] as Map?;
        fields?.forEach((k, v) => values['$group.$k'] = v.toString());
      }
      values['budget.maxRemindersPerDay'] ??= '2';
      values['budget.maxReads'] ??= '3';
      values['budget.maxQueries'] ??= '5';
      final approvals = result['approvals'] as Map;
      paid = approvals['paidModel'] == true;
      unknown = approvals['unknownCost'] == true;
      majorUpdates = approvals['majorUpdates'] == true;
      unattended = approvals['unattendedRun'] == true;
      final ideas = result['ideas'] as Map?;
      ideasEnabled = ideas?['enabled'] == true;
      final goals = result['goals'] as Map?;
      goalsEnabled = goals?['enabled'] is bool ? goals!['enabled'] as bool : null;
      ideasRefreshMinutes = ideas?['refreshMinutes'] is num ? (ideas?['refreshMinutes'] as num).round() : 360;
      revision++;
      if (patch != null) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('后台设置已保存')));
      if (patch != null || action != null) {
        // Verify the saved state immediately instead of leaving the owner
        // looking at the old settings deep in the scroller.
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _scroll.hasClients) _scroll.jumpTo(0);
        });
      }
    } catch (e) {
      _scheduleUncertain = true;
      if (_preparationEnabled != null) _preparationUncertain = true;
      error = e is ZyLifeException ? e.message : '暂时无法读取或更新后台设置，请刷新确认';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  // The host supplies a setting-specific CAS version, not this view's form
  // rebuild counter. Missing/malformed data cannot authorize a write.
  ({bool enabled, int version})? _preparationOf(Map<String, Object?> schedule) {
    final value = schedule['proactivePreparation'];
    if (value is! Map || value['enabled'] is! bool || value['version'] is! int || (value['version'] as int) < 0) {
      return null;
    }
    return (enabled: value['enabled'] as bool, version: value['version'] as int);
  }

  void _readPreparation(Map<String, Object?> schedule) {
    final setting = _preparationOf(schedule);
    _preparationEnabled = setting?.enabled;
    _preparationVersion = setting?.version;
    _preparationUncertain = false;
  }

  Future<void> _changePreparation(bool enabled) async {
    final version = _preparationVersion;
    final scope = _scope;
    if (busy ||
        !currentScope ||
        _scheduleUncertain ||
        _preparationUncertain ||
        version == null ||
        _preparationEnabled == null ||
        _preparationEnabled == enabled ||
        (enabled && data?['emergencyStopped'] == true)) {
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    bool owns() => mounted && currentScope && identical(scope, _scope);
    try {
      // A switch changes only this setting. In particular it cannot enable
      // the global scheduler, approve a model, or save another form draft.
      final admitted = _preparationOf(
        await widget.api.schedule(
          patch: {
            'proactivePreparation': {'enabled': enabled, 'expectedVersion': version},
          },
        ),
      );
      if (!owns()) {
        if (mounted) {
          setState(() {
            _preparationUncertain = true;
            error = '宿主连接已变化，闲时主动准备未能核实，请刷新确认';
          });
        }
        return;
      }
      final readback = await widget.api.schedule();
      if (!owns()) {
        if (mounted) {
          setState(() {
            _preparationUncertain = true;
            error = '宿主连接已变化，闲时主动准备未能核实，请刷新确认';
          });
        }
        return;
      }
      final actual = _preparationOf(readback);
      // Display the last independently observed state, never a requested
      // value. A mismatched/absent reply requires a fresh owner read.
      if (actual != null) {
        _readPreparation(readback);
        data = {...?data, 'proactivePreparation': readback['proactivePreparation']};
      }
      if (admitted == null ||
          admitted.version <= version ||
          admitted.enabled != enabled ||
          actual == null ||
          actual.enabled != enabled ||
          actual.version < admitted.version) {
        _preparationUncertain = true;
        error = '闲时主动准备保存结果未确认，请刷新；不会自动重试';
        return;
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(enabled ? '闲时主动准备已开启并核实' : '闲时主动准备已关闭并核实')));
    } catch (_) {
      if (mounted) {
        _preparationUncertain = true;
        error = '闲时主动准备保存结果未确认，请刷新；不会自动重试';
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String field(String key) => values[key]?.trim() ?? '';
  int number(String key) => int.tryParse(field(key)) ?? -1;
  Future<void> chooseModel() async {
    if (!currentScope || busy) return;
    final scope = _scope;
    ModelSelection? picked;
    await showModelSheet(
      context,
      current: selectedModel,
      confirmSelection: true,
      allowAccountSetup: false,
      selectionTitle: '选择独立后台模型',
      onSelected: (selection) => picked = selection,
    );
    if (!mounted || picked == null) return;
    if (!currentScope || !identical(scope, _scope)) {
      setState(() => error = '宿主连接已变化，未选择模型。请刷新设置');
      return;
    }
    if (!isValidModelSelection(ref.read(currentModelCatalogProvider), picked)) {
      setState(() => error = '模型目录或思考档位已变化，请重新选择');
      return;
    }
    if (sameModel(selectedModel, picked)) return;
    setState(() {
      selectedModel = picked;
      paid = false;
      unknown = false;
      error = null;
    });
  }

  void clearModel() {
    if (!currentScope) return;
    setState(() {
      selectedModel = null;
      paid = false;
      unknown = false;
    });
  }

  void save() {
    if (!currentScope || _scheduleUncertain) {
      setState(() => error = '请先刷新当前宿主的后台设置');
      return;
    }
    if (mode != 'off' && selectedModel == null) {
      setState(() => error = '请先选择独立后台模型，或关闭自动探索');
      return;
    }
    if (modelChanged &&
        selectedModel != null &&
        !isValidModelSelection(ref.read(currentModelCatalogProvider), selectedModel)) {
      setState(() => error = '模型目录尚未确认或选择已失效，请重新选择');
      return;
    }
    final ranges = <String, (String, int, int?)>{
      'budget.maxModelUnitsPerDay': ('每日模型调用上限', 0, null),
      'budget.maxRunsPerDay': ('每日探索上限', 1, 96),
      'budget.maxItemsPerRun': ('每轮动态上限', 1, 20),
      'budget.maxReads': ('每轮正文上限', 1, 6),
      'budget.maxQueries': ('每轮搜索上限', 1, 6),
      'budget.maxRemindersPerDay': ('每日标记上限', 0, 24),
      'timeWindow.startHour': ('开始时间', 0, 23),
      'timeWindow.endHour': ('结束时间', 1, 24),
      if (mode == 'custom') 'custom.intervalMinutes': ('探索间隔', 5, 1440),
    };
    for (final entry in ranges.entries) {
      final (label, min, max) = entry.value;
      final value = number(entry.key);
      if (value < min || (max != null && value > max)) {
        setState(() => error = '$label须为${max == null ? '不小于 $min 的整数' : '$min–$max'}');
        return;
      }
    }
    if (number('timeWindow.startHour') == number('timeWindow.endHour')) {
      setState(() => error = '开始时间和结束时间不能相同');
      return;
    }
    FocusScope.of(context).unfocus();
    load(
      patch: {
        'mode': mode,
        if (modelChanged) 'growthModelSelection': selectedModel?.toJson(),
        'timeWindow': {
          for (final key in ['startHour', 'endHour']) key: number('timeWindow.$key'),
        },
        'budget': {
          for (final key in [
            'maxModelUnitsPerDay',
            'maxRunsPerDay',
            'maxItemsPerRun',
            'maxQueries',
            'maxReads',
            'maxRemindersPerDay',
          ])
            key: number('budget.$key'),
        },
        if (mode == 'custom')
          'custom': {
            'intervalMinutes': number('custom.intervalMinutes'),
            'maxRunsPerDay': number('budget.maxRunsPerDay'),
            'maxItemsPerRun': number('budget.maxItemsPerRun'),
          },
        'approvals': {
          'paidModel': paid,
          'unknownCost': unknown && paid && unattended,
          'unattendedRun': unattended,
          'majorUpdates': majorUpdates,
          if (!unattended) 'externalSideEffects': false,
        },
        // Ideas autonomous discovery is an independent, opt-in toggle (default off). It shares
        // the same scheduler slot/quota/stop with Feed; disabling it never affects Feed.
        'ideas': {'enabled': ideasEnabled, 'refreshMinutes': ideasRefreshMinutes},
        if (goalsEnabled != null && goalsEnabled != (data?['goals'] as Map?)?['enabled'])
          'goals': {'enabled': goalsEnabled},
      },
    );
  }

  Future<void> openAuthorization() async {
    if (!currentScope || busy || _scheduleUncertain || selectedModel == null) return;
    final scope = _scope;
    final host = ref.read(activeHostProvider);
    final selection = selectedModel;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => OwnerModelBudgetPage(initialSelection: selection, initialPurpose: 'growth', expectedHost: host),
      ),
    );
    if (!mounted) return;
    if (!currentScope || !identical(scope, _scope)) {
      setState(() => error = '宿主连接已变化，请刷新后确认授权');
      return;
    }
    // Independent authoritative GET on return; do not silently apply draft
    // settings or erase unrelated local inputs.
    await load(preserveDraft: true);
  }

  ColorScheme get colors => Theme.of(context).colorScheme;
  TextTheme get type => Theme.of(context).textTheme;

  Widget input(String key, String label, String range) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: type.bodyLarge),
              Text(range, style: type.bodySmall?.copyWith(color: colors.onSurfaceVariant)),
            ],
          ),
        ),
        const SizedBox(width: 8),
        SizedBox(
          width: 88,
          child: Semantics(
            label: label,
            child: TextFormField(
              key: ValueKey('$revision.$key'),
              initialValue: field(key),
              keyboardType: TextInputType.number,
              textInputAction: TextInputAction.done,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              textAlign: TextAlign.center,
              decoration: InputDecoration(
                filled: true,
                fillColor: colors.surfaceContainerHighest.withValues(alpha: .52),
                contentPadding: const EdgeInsets.symmetric(horizontal: 6, vertical: 12),
                border: OutlineInputBorder(borderSide: BorderSide.none, borderRadius: BorderRadius.circular(14)),
              ),
              onChanged: (v) => values[key] = v,
            ),
          ),
        ),
      ],
    ),
  );

  Widget subtext(String text) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 3, 16, 6),
    child: Text(text, style: type.bodySmall?.copyWith(height: 1.5, color: colors.onSurfaceVariant)),
  );

  Widget section(String title, IconData icon, List<Widget> children) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Material(
      color: colors.surfaceContainerLowest,
      borderRadius: BorderRadius.circular(22),
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 5, 16, 7),
              child: Row(
                children: [
                  Icon(icon, size: 20, color: colors.primary),
                  const SizedBox(width: 9),
                  Expanded(
                    child: Text(title, style: type.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
                  ),
                ],
              ),
            ),
            AbsorbPointer(
              absorbing: busy || !currentScope || _scheduleUncertain,
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
            ),
          ],
        ),
      ),
    ),
  );

  String hourLabel(int hour) => '${hour.toString().padLeft(2, '0')}:00';
  Widget hourPicker(String key, String label, int first) {
    final current = number(key);
    return Expanded(
      child: DropdownButtonFormField<int>(
        key: ValueKey('$revision.$key'),
        initialValue: current >= first && current < first + 24 ? current : null,
        decoration: InputDecoration(
          labelText: label,
          filled: true,
          fillColor: colors.surfaceContainerHighest.withValues(alpha: .45),
          contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          border: OutlineInputBorder(borderSide: BorderSide.none, borderRadius: BorderRadius.circular(14)),
        ),
        menuMaxHeight: 340,
        isExpanded: true,
        items: [for (int h = first; h < first + 24; h++) DropdownMenuItem(value: h, child: Text(hourLabel(h)))],
        onChanged: (h) {
          if (h != null) setState(() => values[key] = '$h');
        },
      ),
    );
  }

  String authorizationText(Map? status) {
    if (selectedModel == null) return '选择模型后才能确认后台授权';
    if (modelChanged) return '保存后更新授权状态';
    if (status?['available'] != true) return '模型不可用，授权状态无法确认';
    final grant = status?['authorizationGrant'] as Map?;
    if (status?['automationAuthorized'] == true) {
      return grant == null ? '已授权' : '已授权 · 今日已用 ${grant['callsToday']}/${grant['maxCallsPerDay']} 次';
    }
    if (status?['automationAuthorized'] != false) return '宿主尚未提供可核实的授权状态';
    final efforts = status?['authorizedOtherEfforts'];
    return switch (status?['authorizationReason']) {
      'effort-mismatch' when efforts is List =>
        '所选档位未授权；同一模型已授权：${efforts.map((e) => e is String ? effortLabel(e) : '默认档位').join('、')}。可更换档位或授权当前档位。',
      'revoked' => '当前模型与档位的后台授权已撤销',
      'expired' => '当前模型与档位的后台授权已过期',
      'daily-grant-exhausted' => '当前档位授权的今日次数已用完（${grant?['callsToday'] ?? '—'}/${grant?['maxCallsPerDay'] ?? '—'}）',
      'budget-stopped' => '宿主模型预算已停止，可查看或撤销授权',
      'ledger-unavailable' => '宿主授权账本暂不可用，请刷新核实',
      _ => '请授权当前模型和思考档位。',
    };
  }

  Widget modelEditor(Map? status, ReadListView<ModelCatalog>? view, bool online, bool active) {
    final selected = selectedModel;
    final model = findModel(view?.value, selected);
    final catalogReady = active && view != null && !view.readOnly && view.value != null;
    final String state;
    if (!online || !active) {
      state = '尚未在线复核，请刷新当前宿主';
    } else if (modelChanged) {
      state = '待保存 · 费率尚未核实，不会自动调用';
    } else if (selected == null) {
      state = '不影响聊天和工作的模型';
    } else if (catalogReady && model == null) {
      state = '已保存模型不在当前宿主目录，请重新选择';
    } else if (status?['available'] != true) {
      state = '已保存模型不可用，请检查宿主配置';
    } else {
      state = '可用 · ${{'free': '免费', 'paid': '计量'}[status?['costClass']] ?? '费率未知'}';
    }
    final effort = selected?.reasoningEffort;
    final colors = Theme.of(context).colorScheme;
    return section('后台模型', Icons.layers_outlined, [
      ListTile(
        key: const ValueKey('growth-model-picker'),
        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
        enabled: active && !busy,
        onTap: active && !busy ? chooseModel : null,
        dense: true,
        titleTextStyle: type.titleSmall?.copyWith(color: colors.onSurface, fontWeight: FontWeight.w600),
        title: Text(
          selected == null ? '选择独立后台模型' : model?.name ?? selected.model,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
        ),
        subtitle: selected == null
            ? const Text('仅用于动态、点子和目标')
            : Text('思考深度 · ${effort == null ? '默认' : effortLabel(effort)}'),
        trailing: const Icon(Icons.chevron_right),
      ),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Text(state, key: const ValueKey('growth-model-status'), style: Theme.of(context).textTheme.bodySmall),
      ),
      if (online && active && view?.readOnly == true) subtext('模型目录缓存仅供查看，可打开选择器刷新。'),
      if (model != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
          child: Text(
            model.efforts.isEmpty
                ? '当前模型没有独立思考档位'
                : '可选深度：${model.efforts.map((e) => effortLabel(e.id, e.name)).join('、')}',
            key: const ValueKey('growth-model-efforts'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ),
      if (selected != null) ...[
        const Divider(height: 16),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 2),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    active && !modelChanged && status?['automationAuthorized'] == true
                        ? Icons.verified_user_outlined
                        : Icons.shield_outlined,
                    size: 19,
                    color: active && !modelChanged && status?['automationAuthorized'] == true
                        ? colors.primary
                        : colors.tertiary,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      active ? authorizationText(status) : '授权状态待核实，请刷新',
                      key: const ValueKey('growth-authorization-status'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              GrowthBudgetPreflightCard(
                projection: active && !modelChanged ? (status?['budgetPreflight']) : null),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  OutlinedButton.icon(
                    key: const ValueKey('growth-model-purpose-authorization'),
                    onPressed: active && !busy ? openAuthorization : null,
                    icon: const Icon(Icons.shield_outlined, size: 17),
                    label: Text(!modelChanged && status?['automationAuthorized'] == true ? '管理授权' : '去授权'),
                  ),
                  TextButton(
                    key: const ValueKey('growth-model-clear'),
                    onPressed: active && !busy ? clearModel : null,
                    child: const Text('移除模型'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
      if (modelChanged) subtext('保存后会重置付费许可。'),
    ]);
  }

  int remainingUnits(Map d) {
    final budget = d['budget'] as Map?;
    final ledger = d['runsToday'] as Map?;
    int n(Object? v) => v is num ? v.toInt() : 0;
    final additions = ledger?['additions'];
    final extra = additions is List
        ? additions.fold<int>(0, (sum, item) => sum + n(item is Map ? item['units'] : null))
        : 0;
    final left = n(budget?['maxModelUnitsPerDay']) + extra - n(ledger?['modelUnits']) - n(ledger?['reservedUnits']);
    return left < 0 ? 0 : left;
  }

  String? blocker(Map d, Map? status, bool active) {
    if (!active) return '连接待核实';
    if (d['emergencyStopped'] == true) return '紧急停止中';
    if (savedModel == null) return '尚未选择后台模型';
    if (d['growthAutomaticBlock'] is Map) return '后台模型自动运行已暂停，需确认请求配置';
    if (status?['available'] != true) return '后台模型不可用';
    if (status?['automationAuthorized'] == false) return '后台授权未生效';
    if (status?['automationAuthorized'] != true) return '授权状态待核实';
    final preflight = status?['budgetPreflight'];
    final twoStage = GrowthBudgetPreflight.fromJson(preflight is Map ? preflight['feedTwoStage'] : null);
    if (twoStage != null && !twoStage.ok) return twoStage.reason(true);
    if (twoStage == null) {
      if (remainingUnits(d) < 2) return '旧版宿主探索额度不足（至少 2 次）';
      final grant = status?['authorizationGrant'] as Map?;
      final limit = grant?['maxCallsPerDay'], used = grant?['callsToday'];
      if (limit is num && used is num && limit - used < 2) return '当前档位授权剩余不足 2 次';
    }
    final flags = d['approvals'] as Map?;
    final cost = status?['costClass'];
    if (cost != 'free' && (flags?['unattendedRun'] != true || flags?['paidModel'] != true)) return '尚未允许无人值守计量调用';
    if (cost == 'unknown' && flags?['unknownCost'] != true) return '未知费用尚未允许';
    return null;
  }

  Widget statusCard(Map d, Map? status, bool active) {
    final ledger = d['runsToday'] as Map?;
    final budget = d['budget'] as Map?;
    final stopped = d['emergencyStopped'] == true;
    final enabled = d['enabled'] == true;
    final reason = blocker(d, status, active);
    final effective = d['effective'] as Map?;
    final timezone = d['timezone'] is String ? d['timezone'] as String : null;
    final next = DateTime.tryParse(d['nextRunAt']?.toString() ?? '')?.toUtc();
    final nextLocal = d['nextRunLocal'] is String ? d['nextRunLocal'] as String : null;
    final nextLabel = next == null ? null
        : nextLocal != null && RegExp(r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$').hasMatch(nextLocal) && timezone != null
        ? '${nextLocal.substring(5)}  $timezone'
        : timezone == null
        ? '${next.add(const Duration(hours: 8)).toString().substring(5, 16)}  北京时间'
        : '${next.toString().substring(5, 16)}  UTC';
    final warning = active && (stopped || enabled && reason != null);
    final accent = warning ? colors.error : colors.primary;
    final label = !active
        ? '状态待确认'
        : stopped
        ? '已紧急停止'
        : !enabled
        ? '自动探索已关闭'
        : reason == null
        ? '自动探索已开启'
        : '自动探索待处理';
    Widget metric(String name, Object count) => Expanded(
      child: Column(
        children: [
          FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              '$count',
              style: type.headlineSmall?.copyWith(fontWeight: FontWeight.w700, color: colors.onSurface),
            ),
          ),
          Text(
            name,
            style: type.bodySmall?.copyWith(color: colors.onSurfaceVariant),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
    return Container(
      padding: const EdgeInsets.all(16),
      margin: const EdgeInsets.only(bottom: 14),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(22),
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            Color.alphaBlend(accent.withValues(alpha: .15), colors.surfaceContainerLowest),
            Color.alphaBlend(accent.withValues(alpha: .045), colors.surfaceContainerLowest),
          ],
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                warning
                    ? Icons.info_outline
                    : active && enabled
                    ? Icons.radar
                    : Icons.pause_circle_outline,
                color: accent,
              ),
              const SizedBox(width: 9),
              Expanded(
                child: Text(
                  label,
                  key: const ValueKey('growth-runtime-status'),
                  style: type.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            !active
                ? '请刷新以确认最新状态'
                : stopped
                ? '解除急停后才能恢复探索'
                : !enabled
                ? '定时任务已关闭，可在动态页手动发起'
                : reason ?? (nextLabel == null ? '按设定的时段和额度运行' : '下次检查  $nextLabel'),
            style: type.bodyMedium?.copyWith(color: warning ? accent : colors.onSurfaceVariant),
          ),
          if (active && d['growthAutomaticBlock'] is Map)
            const Text('已暂停重试，请检查后台模型。手动验证成功后恢复。', key: ValueKey('growth-automatic-block')),
          const SizedBox(height: 16),
          Row(
            children: [
              metric('今日已用', ledger?['modelUnits'] ?? 0),
              metric('已预留', ledger?['reservedUnits'] ?? 0),
              metric('剩余调用', remainingUnits(d)),
            ],
          ),
          if (budget?['maxModelUnitsPerDay'] == 0)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Text('每日上限为 0，手动探索也没有可用额度。', style: type.bodySmall),
            ),
          if (effective != null && enabled) ...[
            const Divider(height: 24),
            Text(
              '每 ${effective['intervalMinutes']} 分钟 · 每天最多 ${effective['maxRunsPerDay']} 轮 · 每轮 ${effective['maxItemsPerRun']} 条',
              style: type.bodySmall,
            ),
          ],
          if (d['lastResult'] case final Map last) Text('上次探索 · ${_runResult(last)}', style: type.bodySmall),
        ],
      ),
    );
  }

  String _runResult(Map last) {
    final usage = last['usage'];
    final preflight = GrowthBudgetPreflight.fromJson(usage is Map ? usage['budgetPreflight'] : last['budgetPreflight']);
    if (preflight?.denialLabel(true) case final denial?) return '未执行 · $denial';
    final raw = last['reason']?.toString();
    final reason = switch (raw) {
      'growth-model-purpose-not-authorized' => '后台模型授权未生效',
      'model-budget-exhausted' => '探索额度不足',
      'paid-authorization-required' => '未允许按量付费',
      'unknown-cost-not-authorized' => '未允许未知费用',
      'growth-model-not-configured' => '未选择后台模型',
      _ => raw,
    };
    final explicitReason = last['zeroOutputReason'] is String ? last['zeroOutputReason'] as String : null;
    final specific = zyZeroOutputMessage(context, explicitReason ?? raw,unknownAsUnverified:explicitReason!=null);
    final result = switch (last['result']) {
      'running' => '运行中',
      'completed' => '已完成',
      'skipped' => '已跳过',
      'failed' => '失败',
      _ => last['result']?.toString() ?? '—',
    };
    final explanation=specific??reason;
    return explanation == null || explanation.isEmpty ? result : '$result · $explanation';
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    final status = d?['growthModelStatus'] as Map?;
    final stopped = d?['emergencyStopped'] == true;
    final online =
        widget.api.client != null && identical(widget.api.client, ref.watch(readListLiveConnectionProvider)?.client);
    final active = online && identical(_scope, ref.watch(modelSelectionScopeProvider));
    final verified = active && !_scheduleUncertain;
    final modelView = online ? ref.watch(modelListViewProvider) : null;
    return Scaffold(
      backgroundColor: colors.surfaceContainerLow,
      appBar: AppBar(
        backgroundColor: colors.surfaceContainerLow,
        centerTitle: true,
        titleTextStyle: type.titleMedium?.copyWith(color: colors.onSurface, fontWeight: FontWeight.w700),
        title: const Text('动态探索设置'),
        actions: [
          IconButton(onPressed: busy ? null : () => load(), icon: const Icon(Icons.refresh), tooltip: '刷新状态'),
          TextButton(
            onPressed: busy || !online || (stopped && !active) ? null : () => load(action: stopped ? 'resume' : 'stop'),
            style: TextButton.styleFrom(foregroundColor: stopped ? colors.primary : colors.error),
            child: Text(stopped ? '解除急停' : '紧急停止'),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (busy) const LinearProgressIndicator(),
            Expanded(
              child: ListView(
                controller: _scroll,
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 10),
                keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
                    child: Row(
                      children: [
                        Icon(
                          online && active ? Icons.circle : Icons.cloud_off_outlined,
                          size: 12,
                          color: online && active
                              ? Theme.of(context).colorScheme.primary
                              : Theme.of(context).colorScheme.error,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            online
                                ? (active ? (_scheduleUncertain ? '当前宿主在线 · 状态待核实' : '当前宿主在线') : '宿主已重连，请刷新确认')
                                : '当前宿主未连接或已经切换',
                            key: const ValueKey('growth-host-status'),
                            style: Theme.of(context).textTheme.bodySmall,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (d != null) ...[
                    statusCard(d, status, verified),
                    modelEditor(status, modelView, online, verified),
                    section('探索计划', Icons.schedule_outlined, [
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: DropdownButtonFormField<String>(
                          key: ValueKey(revision),
                          initialValue: mode,
                          decoration: InputDecoration(
                            labelText: '探索频率',
                            filled: true,
                            fillColor: colors.surfaceContainerHighest.withValues(alpha: .45),
                            border: OutlineInputBorder(
                              borderSide: BorderSide.none,
                              borderRadius: BorderRadius.circular(14),
                            ),
                          ),
                          isExpanded: true,
                          items: [
                            for (final e in const {
                              'off': '关闭',
                              'eco': '节省',
                              'balanced': '均衡',
                              'active': '活跃',
                              'custom': '自定义',
                            }.entries)
                              DropdownMenuItem(value: e.key, child: Text(e.value)),
                          ],
                          onChanged: stopped ? null : (v) => setState(() => mode = v!),
                        ),
                      ),
                      if (mode == 'custom') input('custom.intervalMinutes', '探索间隔（分钟）', '5–1440'),
                      const SizedBox(height: 12),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        child: Row(
                          children: [
                            hourPicker('timeWindow.startHour', '开始', 0),
                            const Padding(padding: EdgeInsets.symmetric(horizontal: 10), child: Text('至')),
                            hourPicker('timeWindow.endHour', '结束', 1),
                          ],
                        ),
                      ),
                      subtext('按宿主时区 ${d['timezone'] ?? 'Asia/Shanghai'} 运行，可跨午夜；起止不能相同'),
                      input('budget.maxModelUnitsPerDay', '每日调用上限', '含手动探索，0 表示停用额度'),
                      subtext('每轮通常调用模型 2–3 次。次数不等于费用。'),
                      ExpansionTile(
                        initiallyExpanded: _limitsExpanded,
                        onExpansionChanged: (expanded) => _limitsExpanded = expanded,
                        title: const Text('更多限制 · 轮数、条数与搜索'),
                        children: [
                          input('budget.maxRunsPerDay', '每天最多探索', '1–96 轮'),
                          input('budget.maxItemsPerRun', '每轮动态', '1–20 条'),
                          input('budget.maxQueries', '每轮搜索', '1–6 次'),
                          input('budget.maxReads', '每轮阅读', '1–6 篇正文'),
                          subtext('实际轮数和条数还受探索频率限制。'),
                        ],
                      ),
                    ]),
                    section('运行与费用', Icons.tune, [
                      SwitchListTile(
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                        title: const Text('自动在后台运行'),
                        subtitle: const Text('无需每次手动确认'),
                        value: unattended,
                        onChanged: (v) => setState(() {
                          unattended = v;
                          if (!v) {
                            paid = false;
                            unknown = false;
                          }
                        }),
                      ),
                      SwitchListTile(
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                        title: const Text('允许按量付费'),
                        subtitle: Text(unattended ? '定时探索和交办目标可能产生费用' : '仅限手动确认的目标，可能产生费用'),
                        value: paid,
                        onChanged: (v) => setState(() {
                          paid = v;
                          if (!v) unknown = false;
                        }),
                      ),
                      SwitchListTile(
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                        title: const Text('价格未知时也允许调用'),
                        value: unknown,
                        onChanged: !paid || !unattended ? null : (v) => setState(() => unknown = v),
                      ),
                      subtext('需另行授权模型。实际费用以服务商账单为准。'),
                    ]),
                    section('知遥可以做什么', Icons.lightbulb_outline, [
                      SwitchListTile(
                        key: const ValueKey('settings-ideas-enabled'),
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                        title: const Text('定时发现点子'),
                        subtitle: Text(
                          '与动态共用额度，同一线索 ${ideasRefreshMinutes % 60 == 0 ? "${ideasRefreshMinutes ~/ 60} 小时" : "$ideasRefreshMinutes 分钟"}内不重复。'
                          '${ideasEnabled && mode == 'off' ? '\n开启自动探索后生效。' : ''}',
                        ),
                        value: ideasEnabled,
                        onChanged: stopped ? null : (v) => setState(() => ideasEnabled = v),
                      ),
                      if (d['runKinds'] case {'ideas': {'lastResult': final Map last}})
                        subtext('上次发现点子 · ${_runResult(last)}'),
                      if (goalsEnabled != null)
                        SwitchListTile(
                          key: const ValueKey('settings-goals-enabled'),
                          dense: true,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                          title: const Text('自动推进目标'),
                          subtitle: const Text('只推进已授权的目标。'),
                          value: goalsEnabled!,
                          onChanged: stopped ? null : (v) => setState(() => goalsEnabled = v),
                        ),
                      SwitchListTile(
                        key: const ValueKey('settings-proactive-preparation-enabled'),
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                        title: const Text('闲时主动准备'),
                        subtitle: Text(
                          _preparationEnabled == null
                              ? '当前宿主暂不可用。'
                              : '提前准备方案或文件，每天最多 1 项。不会直接安装或执行，也不外发。'
                                    '关闭后停止准备和通知。'
                                    '\n开关立即生效。'
                                    '${_preparationUncertain ? "\n上次已核实状态；当前保存结果待确认，请刷新。" : ""}'
                                    '${d["enabled"] != true || d["mode"] == "off" ? "\n不会自动开启总调度。" : ""}',
                        ),
                        value: _preparationEnabled ?? false,
                        onChanged:
                            !active ||
                                busy ||
                                _preparationUncertain ||
                                _preparationVersion == null ||
                                (stopped && _preparationEnabled != true)
                            ? null
                            : _changePreparation,
                      ),
                    ]),
                    section('提醒', Icons.notifications_none_rounded, [
                      SwitchListTile(
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                        title: const Text('标记目标重大更新'),
                        subtitle: const Text('仅在允许时段标记，其他更新保留未读。不发系统通知。'),
                        value: majorUpdates,
                        onChanged: (v) => setState(() => majorUpdates = v),
                      ),
                      if (majorUpdates) input('budget.maxRemindersPerDay', '每日标记上限', '0–24 次；0 为关闭'),
                    ]),
                  ],
                ],
              ),
            ),
            if (error != null)
              Flexible(
                flex: 0,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 2, 12, 4),
                  child: Text(
                    error!,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: Theme.of(context).colorScheme.error),
                  ),
                ),
              ),
            if (d != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 10),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    key: const ValueKey('growth-settings-save'),
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                    onPressed: busy || !verified ? null : save,
                    child: const Text('保存后台设置'),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
