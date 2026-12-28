import 'package:flutter/material.dart';

import '../../zy_life/zy_life_api.dart';

class FeedSettings extends StatefulWidget {
  const FeedSettings({super.key, required this.api});
  final ZyLifeApi api;
  @override
  State<FeedSettings> createState() => _FeedSettingsState();
}

class _FeedSettingsState extends State<FeedSettings> {
  Map<String, Object?>? data;
  String? error;
  bool busy = false;
  int revision = 0;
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
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.api.schedule(action: action, patch: patch);
      if (!mounted) return;
      values.clear();
      data = result;
      mode = result['mode'] as String;
      for (final group in ['growthModelSelection', 'timeWindow', 'budget', 'custom']) {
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
      ideasRefreshMinutes = ideas?['refreshMinutes'] is num ? (ideas?['refreshMinutes'] as num).round() : 360;
      revision++;
      if (patch != null) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('后台设置已保存')));
    } catch (e) {
      error = e is ZyLifeException ? e.message : '暂时无法读取或更新后台设置，请刷新确认';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String field(String key) => values[key]?.trim() ?? '';
  int number(String key) => int.tryParse(field(key)) ?? -1;
  void save() {
    final provider = field('growthModelSelection.provider'), model = field('growthModelSelection.model');
    if (provider.isEmpty != model.isEmpty || (mode != 'off' && model.isEmpty)) {
      setState(() => error = '请同时填写服务商和模型标识');
      return;
    }
    final effort = field('growthModelSelection.reasoningEffort');
    load(
      patch: {
        'mode': mode,
        'growthModelSelection': model.isEmpty
            ? null
            : {'provider': provider, 'model': model, if (effort.isNotEmpty) 'reasoningEffort': effort},
        'timeWindow': {
          for (final key in ['startHour', 'endHour']) key: number('timeWindow.$key'),
        },
        'budget': {
          for (final key in ['maxModelUnitsPerDay', 'maxRunsPerDay', 'maxItemsPerRun', 'maxQueries', 'maxReads', 'maxRemindersPerDay'])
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
      },
    );
  }

  Widget input(String key, String label, {bool numeric = true}) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: TextFormField(
      key: ValueKey('$revision.$key'),
      initialValue: field(key),
      autocorrect: false,
      keyboardType: numeric ? TextInputType.number : TextInputType.text,
      decoration: InputDecoration(labelText: label),
      onChanged: (v) {
        values[key] = v;
        if (!numeric) {
          setState(() {
            paid = false;
            unknown = false;
          });
        }
      },
    ),
  );
  @override
  Widget build(BuildContext context) {
    final d = data;
    final status = d?['growthModelStatus'] as Map?;
    final ledger = d?['runsToday'] as Map?;
    final last = d?['lastResult'] as Map?;
    final stopped = d?['emergencyStopped'] == true;
    return Scaffold(
      appBar: AppBar(
        title: const Text('动态探索设置'),
        actions: [
          IconButton(onPressed: busy ? null : () => load(), icon: const Icon(Icons.refresh), tooltip: '刷新状态'),
          TextButton(
            onPressed: busy ? null : () => load(action: stopped ? 'resume' : 'stop'),
            child: Text(stopped ? '解除急停' : '紧急停止'),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (busy) const LinearProgressIndicator(),
            if (error != null)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ),
            if (d != null)
              Expanded(
                child: AbsorbPointer(
                  absorbing: busy,
                  child: ListView(
                    padding: const EdgeInsets.all(18),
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
                      if (last != null) Text('最近探索  ${last['result']}  ${last['reason'] ?? ''}'),
                      if (d['nextRunAt'] != null)
                        Text('下次探索  ${DateTime.tryParse(d['nextRunAt'].toString())?.toLocal()}'),
                      const SizedBox(height: 16),
                      Text('独立后台模型', style: Theme.of(context).textTheme.titleMedium),
                      Text(
                        status?['configured'] != true
                            ? '未配置，不会使用聊天模型'
                            : status?['available'] != true
                            ? '已保存的模型不可用'
                            : '已保存模型可用 · ${{'free': '免费', 'paid': '计量'}[status?['costClass']] ?? '费率未知'}',
                      ),
                      input('growthModelSelection.provider', '宿主服务商标识', numeric: false),
                      input('growthModelSelection.model', '模型标识', numeric: false),
                      input('growthModelSelection.reasoningEffort', '思考档位标识（可选）', numeric: false),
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
                      FilledButton(onPressed: save, child: const Text('保存后台设置')),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
