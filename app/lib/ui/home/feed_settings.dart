import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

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
  int revision = 0;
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

  Future<void> load({String? action, Map<String, Object?>? patch}) async {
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
    } catch (e) {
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
    if (busy || !currentScope || _preparationUncertain || version == null ||
        _preparationEnabled == null || _preparationEnabled == enabled ||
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
      final admitted = _preparationOf(await widget.api.schedule(
        patch: {'proactivePreparation': {'enabled': enabled, 'expectedVersion': version}},
      ));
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
      if (admitted == null || admitted.version <= version || admitted.enabled != enabled ||
          actual == null || actual.enabled != enabled || actual.version < admitted.version) {
        _preparationUncertain = true;
        error = '闲时主动准备保存结果未确认，请刷新；不会自动重试';
        return;
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(enabled ? '闲时主动准备已开启并核实' : '闲时主动准备已关闭并核实'),
      ));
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
    if (!currentScope) {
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

  Widget input(String key, String label) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: TextFormField(
      key: ValueKey('$revision.$key'),
      initialValue: field(key),
      autocorrect: false,
      keyboardType: TextInputType.number,
      decoration: InputDecoration(labelText: label),
      onChanged: (v) => values[key] = v,
    ),
  );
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
      state = '未配置，不会使用聊天或工作模型';
    } else if (catalogReady && model == null) {
      state = '已保存模型不在当前宿主目录，请重新选择';
    } else if (status?['available'] != true) {
      state = '已保存模型不可用，请检查宿主配置';
    } else {
      state = '已保存模型可用 · ${{'free': '免费', 'paid': '计量'}[status?['costClass']] ?? '费率未知'}';
    }
    final effort = selected?.reasoningEffort;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('独立后台模型', style: Theme.of(context).textTheme.titleMedium),
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 6),
          child: Text('动态、点子、自主目标共用此后台模型；不改变 Chat / Work 当前选择，也不自动启用。'),
        ),
        Text(state, key: const ValueKey('growth-model-status')),
        if (online && active && view?.readOnly == true) const Text('模型目录尚未实时确认，缓存仅供查看；可打开选择器刷新。'),
        Card(
          margin: const EdgeInsets.symmetric(vertical: 10),
          child: ListTile(
            key: const ValueKey('growth-model-picker'),
            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            enabled: active && !busy,
            onTap: active && !busy ? chooseModel : null,
            leading: const Icon(Icons.smart_toy_outlined),
            title: Text(
              selected == null ? '选择独立后台模型' : model?.name ?? selected.model,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            subtitle: selected == null
                ? const Text('使用当前宿主的真实模型目录')
                : Text('${selected.provider} / ${selected.model}\n思考：${effort == null ? '默认档位' : effortLabel(effort)}'),
            trailing: const Icon(Icons.chevron_right),
          ),
        ),
        if (model != null)
          Text(
            model.efforts.isEmpty
                ? '当前模型没有独立思考档位'
                : '支持档位：${model.efforts.map((e) => effortLabel(e.id, e.name)).join('、')}',
            key: const ValueKey('growth-model-efforts'),
          ),
        if (selected != null)
          TextButton(
            key: const ValueKey('growth-model-clear'),
            onPressed: active && !busy ? clearModel : null,
            child: const Text('清除后台模型选择'),
          ),
        if (modelChanged) const Text('更换模型后须重新确认计量/未知费用授权；确认选择仅修改待保存设置。'),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    final status = d?['growthModelStatus'] as Map?;
    final ledger = d?['runsToday'] as Map?;
    final last = d?['lastResult'] as Map?;
    final stopped = d?['emergencyStopped'] == true;
    final online =
        widget.api.client != null && identical(widget.api.client, ref.watch(readListLiveConnectionProvider)?.client);
    final active = online && identical(_scope, ref.watch(modelSelectionScopeProvider));
    final modelView = online ? ref.watch(modelListViewProvider) : null;
    return Scaffold(
      appBar: AppBar(
        title: const Text('动态探索设置'),
        actions: [
          IconButton(onPressed: busy ? null : () => load(), icon: const Icon(Icons.refresh), tooltip: '刷新状态'),
          TextButton(
            onPressed: busy || !online || (stopped && !active) ? null : () => load(action: stopped ? 'resume' : 'stop'),
            child: Text(stopped ? '解除急停' : '紧急停止'),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (busy) const LinearProgressIndicator(),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Text(
                online ? (active ? '当前宿主在线' : '宿主已重连，请刷新确认') : '当前宿主未连接或已经切换',
                key: const ValueKey('growth-host-status'),
              ),
            ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ),
            if (d != null) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 6, 18, 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      stopped
                          ? '已紧急停止'
                          : d['enabled'] == true
                          ? '已开启自动探索'
                          : '自动探索已关闭',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    Text('今日已用 ${ledger?['modelUnits'] ?? 0} 次，预留 ${ledger?['reservedUnits'] ?? 0} 次'),
                  ],
                ),
              ),
              Expanded(
                child: AbsorbPointer(
                  absorbing: busy || !active,
                  child: ListView(
                    padding: const EdgeInsets.all(18),
                    children: [
                      if (last != null) Text('最近探索  ${last['result']}  ${last['reason'] ?? ''}'),
                      if (d['nextRunAt'] != null)
                        Text('下次探索  ${DateTime.tryParse(d['nextRunAt'].toString())?.toLocal()}'),
                      const SizedBox(height: 16),
                      modelEditor(status, modelView, online, active),
                      if (status?['automationAuthorized'] == false && sameModel(selectedModel, savedModel))
                        Card(
                          child: ListTile(
                            key: const ValueKey('growth-model-purpose-authorization'),
                            leading: const Icon(Icons.shield_outlined),
                            title: const Text('后台模型已配置，但未批准后台用途'),
                            subtitle: const Text('原生目录可见不代表自动使用已授权。完成主人授权后请刷新确认；独立后台选模保持不变。'),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: active && !busy
                                ? () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const OwnerModelBudgetPage()))
                                : null,
                          ),
                        ),
                      DropdownButtonFormField<String>(
                        key: ValueKey(revision),
                        initialValue: mode,
                        decoration: const InputDecoration(labelText: '自动探索'),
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
                      if (mode == 'custom') input('custom.intervalMinutes', '间隔分钟（5–1440）'),
                      input('budget.maxModelUnitsPerDay', '每日模型调用上限（含手动探索）'),
                      input('budget.maxRunsPerDay', '每日最多探索次数'),
                      input('budget.maxItemsPerRun', '每轮最多动态条数'),
                      input('budget.maxQueries', '每轮最多搜索次数（1–6）'),
                      input('budget.maxReads', '每轮最多选读正文数（1–6）'),
                      input('timeWindow.startHour', '北京时间开始小时（0–23）'),
                      input('timeWindow.endHour', '北京时间结束小时（1–24）'),
                      const SizedBox(height: 12),
                      Text('Ideas 自主发现（独立开关）', style: Theme.of(context).textTheme.titleMedium),
                      SwitchListTile(
                        key: const ValueKey('settings-ideas-enabled'),
                        title: const Text('允许定时主动发现点子'),
                        subtitle: Text(
                          '默认关闭；与动态 Feed 共用同一调度器、额度与急停，两者都开启时按槽位公平轮转（Feed 不会被挤占）。'
                          '关闭不影响动态探索。当前每个 slot：${d['lastRunKind'] ?? '首次尚未运行'}。'
                          '同一信号在 $ideasRefreshMinutes 分钟内不重复调用模型。',
                        ),
                        value: ideasEnabled,
                        onChanged: stopped ? null : (v) => setState(() => ideasEnabled = v),
                      ),
                      if (ideasEnabled && mode == 'off')
                        const Padding(
                          padding: EdgeInsets.only(left: 16, bottom: 6),
                          child: Text('总调度当前为“关闭”，Ideas 需在保持总调度开启（或手动点击“为我发现”）时才会定时运行。'),
                        ),
                      if ((d['runKinds'] as Map?) != null) ...[
                        Text(
                          '最近槽位：Feed ${((d['runKinds'] as Map)['feed'] as Map?)?['lastResult']?['result'] ?? '—'} / '
                          'Ideas ${((d['runKinds'] as Map)['ideas'] as Map?)?['lastResult']?['result'] ?? '—'}',
                        ),
                      ],
                      if (goalsEnabled != null)
                        SwitchListTile(
                          key: const ValueKey('settings-goals-enabled'),
                          title: const Text('允许自主推进目标'),
                          subtitle: const Text('仅开启现有目标调度入口；每个目标仍按原有授权和进度规则执行。'),
                          value: goalsEnabled!,
                          onChanged: stopped ? null : (v) => setState(() => goalsEnabled = v),
                        ),
                      const SizedBox(height: 12),
                      SwitchListTile(
                        key: const ValueKey('settings-proactive-preparation-enabled'),
                        title: const Text('闲时主动准备'),
                        subtitle: Text(
                          _preparationEnabled == null
                              ? '当前宿主未提供可核实的闲时主动准备设置，暂不可用。'
                              : '理解你曾提及的未解决困扰，闲时使用已有授权额度研究，在隔离工作区准备方案或文件，验收后回到原 Chat。'
                                  '不会直接安装或执行方案、清理设备或对外发送。每天最多 1 项，共用原后台额度、时间窗及急停。'
                                  '关闭后停止新的准备、后续自主步骤与通知。此开关单独即时保存，不改变模型或总调度。'
                                  '${_preparationUncertain ? "\n上次已核实状态；当前保存结果待确认，请刷新。" : ""}'
                                  '${d["enabled"] != true || d["mode"] == "off" ? "\n已保存总调度关闭，本开关不会自动开启总调度。" : ""}',
                        ),
                        value: _preparationEnabled ?? false,
                        onChanged: !active || busy || _preparationUncertain || _preparationVersion == null ||
                            (stopped && _preparationEnabled != true) ? null : _changePreparation,
                      ),
                      SwitchListTile(
                        title: const Text('标记目标重大更新'),
                        subtitle: const Text('仅在上述时段标记已核实的进展，其他更新保留未读。无系统推送'),
                        value: majorUpdates,
                        onChanged: (v) => setState(() => majorUpdates = v),
                      ),
                      if (majorUpdates) input('budget.maxRemindersPerDay', '每日标记上限（0–24，0 为关闭）'),
                      SwitchListTile(
                        title: const Text('允许无人值守运行'),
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
                        title: const Text('允许后台计量调用'),
                        subtitle: Text(unattended ? '适用于定时探索和目标交办，可能产生费用' : '仅供手动确认的目标交办使用，可能产生费用'),
                        value: paid,
                        onChanged: (v) => setState(() {
                          paid = v;
                          if (!v) unknown = false;
                        }),
                      ),
                      SwitchListTile(
                        title: const Text('费率未知时也允许调用'),
                        value: unknown,
                        onChanged: !paid || !unattended ? null : (v) => setState(() => unknown = v),
                      ),
                    ],
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 8, 18, 12),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    key: const ValueKey('growth-settings-save'),
                    onPressed: busy || !active ? null : save,
                    child: const Text('保存后台设置'),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
