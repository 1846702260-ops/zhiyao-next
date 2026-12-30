import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/owner_policy_page.dart';
import 'pet_hub_data.dart';
import 'pet_hub_tabs.dart';

class HubMemoryManagementTab extends HubHostTab {
  const HubMemoryManagementTab({
    super.key,
    required super.client,
    required super.boundHost,
  });
  @override
  ConsumerState<HubMemoryManagementTab> createState() => _IdentityState();
}

class _IdentityState extends HubHostState<HubMemoryManagementTab> {
  HubRead<HubMap>? persona, overview, memory;
  final query = TextEditingController();
  String currentQuery = '';
  List<HubMap> entries = [];
  String? next;
  bool busy = false, pageBusy = false, changing = false;
  String? pageError;
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
  }

  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  Future<void> refresh() async {
    if (busy || changing || pageBusy || !hostCurrent()) return;
    setState(() {
      busy = true;
      pageError = null;
    });
    final g = generation;
    final q = query.text.trim();
    final a = HubRead.capture(() => api.memory(query: {'identity': '1'}));
    final b = HubRead.capture(() => api.memory());
    final c = HubRead.capture(
      () => api.memory(query: {'list': '1', 'limit': '30', 'q': q}),
    );
    final results = (await a, await b, await c);
    if (!mounted) return;
    setState(() {
      busy = false;
      if (!hostCurrent() ||
          generation == null ||
          (g != null && !identical(generation, g))) {
        persona = overview = memory = const HubRead(null, failed: true);
        entries = [];
        next = null;
      } else {
        persona = results.$1;
        overview = results.$2;
        memory = results.$3;
        currentQuery = q;
        final data = hubMap(memory?.value?['data']);
        entries = memory?.value?['status'] == 'ok' && data['listLoaded'] == true
            ? hubMaps(data['entries'])
            : [];
        next = memory?.value?['status'] == 'ok'
            ? hubString(data['nextCursor'])
            : null;
      }
    });
  }

  Future<void> search({bool more = false}) async {
    if (busy || pageBusy || changing || !hostCurrent()) return;
    final g = generation;
    final q = more ? currentQuery : query.text.trim();
    final offset = more ? next : null;
    if (more && offset == null) return;
    setState(() {
      pageBusy = true;
      pageError = null;
    });
    final response = await HubRead.capture(
      () => api.memory(
        query: {'list': '1', 'limit': '30', 'q': q, 'offset': ?offset},
      ),
    );
    if (!mounted) return;
    setState(() {
      pageBusy = false;
      if (!current(g) ||
          response.value?['status'] != 'ok' ||
          hubMap(response.value?['data'])['listLoaded'] != true) {
        pageError = ht('记忆查询未成功，请刷新。', 'Memory query unsuccessful. Refresh.');
        if (!more) {
          memory = response;
          entries = [];
          next = null;
        }
        return;
      }
      final data = hubMap(response.value!['data']);
      final byId = {
        for (final row in more ? entries : <HubMap>[]) row['id']: row,
      };
      for (final row in hubMaps(data['entries'])) {
        if (hubString(row['id']) != null) byId[row['id']] = row;
      }
      entries = byId.values.toList();
      next = hubString(data['nextCursor']);
      memory = response;
      currentQuery = q;
    });
  }

  String actionMessage(Object error) {
    if (error is PetHubActionError) {
      return switch (error.code) {
        'version-conflict' => ht(
          '设置或记忆已变化。请刷新后再编辑。',
          'Record changed; refresh before editing.',
        ),
        'quota-confirmation-required' => ht(
          '需要主人明确确认独立模型硬额度。',
          'Owner must confirm independent model quota.',
        ),
        'independent-route-unverified' || 'subject-verification-required' => ht(
          '宿主未核实当前独立模型和记忆主体，未确认写入。',
          'Independent model or memory subject is unverified.',
        ),
        'memory-auth-required' => ht(
          'MemOS 尚未在宿主侧完成认证。',
          'Host MemOS authentication required.',
        ),
        _ => ht(
          '宿主未证实操作完成（${error.code}）。请刷新核对，不要重复提交。',
          'Host did not verify the action (${error.code}). Refresh before retrying.',
        ),
      };
    }
    return ht(
      '操作结果未知，已停止。请刷新真实记录。',
      'Outcome unknown. Refresh actual records.',
    );
  }

  Future<void> detail(HubMap row) async {
    final g = generation, id = hubString(row['id']);
    if (!current(g) || id == null || changing) return;
    final response = await HubRead.capture(
      () => api.memory(query: {'detail': id}),
    );
    if (!mounted || !current(g)) return;
    final entry = hubMap(hubMap(response.value?['data'])['entry']);
    if (response.value?['status'] != 'ok' ||
        entry['id'] != id ||
        hubString(entry['version']) == null) {
      notice(
        ht('无法读取这条记忆的最新版本，请刷新。', 'Cannot read latest memory version. Refresh.'),
      );
      return;
    }
    await showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (c) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: .65,
        maxChildSize: .93,
        builder: (c, scroll) => ListView(
          controller: scroll,
          padding: const EdgeInsets.all(20),
          children: [
            Text(
              ht('运行记忆记录', 'Run memory record'),
              style: Theme.of(c).textTheme.titleLarge,
            ),
            const SizedBox(height: 4),
            Text(hubWhen(hubDate(entry['ts']))),
            const SizedBox(height: 12),
            SelectableText(
              hubString(entry['summary']) ?? ht('无摘要', 'No summary'),
            ),
            for (final field in [
              ('userText', ht('主人原话（预览）', 'Owner text (preview)')),
              ('agentText', ht('知遥回复（预览）', 'Agent text (preview)')),
            ])
              if (hubString(entry[field.$1]) case final value?) ...[
                const SizedBox(height: 14),
                Text(field.$2, style: Theme.of(c).textTheme.labelLarge),
                SelectableText(value),
              ],
            if (entry['tags'] is List) ...[
              const SizedBox(height: 12),
              Wrap(
                spacing: 6,
                children: (entry['tags'] as List)
                    .whereType<String>()
                    .map((s) => Chip(label: Text(s)))
                    .toList(),
              ),
            ],
            const SizedBox(height: 16),
            Text(
              ht(
                '这是原生运行记录，只读查看；不等于主人长期记忆。长期记忆的修改与永久遗忘请使用「全部主人长期记忆」。',
                'Read-only native run trace, not an owner durable memory. Manage durable entries from All owner durable memories.',
              ),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  Future<void> editLearning(HubMap learning) async {
    final g = generation;
    if (!current(g) ||
        changing ||
        learning['canEditMode'] != true ||
        hubString(learning['version']) == null)
      return;
    var mode = learning['mode'] == 'full' ? 'full' : 'lightweight';
    final oldModel = hubString(learning['model']) ?? '';
    var modelText = oldModel;
    bool quota = false;
    final evolution = hubMap(learning['evolution']);
    final hasEvolution = evolution['enabled'] is bool;
    var evolve = evolution['enabled'] == true;
    var calls = '${evolution['maxCallsPerDay'] ?? 24}';
    var tokens = '${evolution['maxTokensPerDay'] ?? 300000}';
    final canChangeModel = learning['canChangeModel'] == true;
    final result = await showDialog<HubMap>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, update) => AlertDialog(
          title: Text(ht('记忆学习配置', 'Memory learning')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  ht(
                    '这是 MemOS 原生配置。只保存设置，运行生效需要重启；不调用模型来测试。',
                    'Native MemOS configuration. Save only; restart required to apply. No model test.',
                  ),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: mode,
                  decoration: InputDecoration(
                    labelText: ht('学习模式', 'Learning mode'),
                  ),
                  items: [
                    DropdownMenuItem(
                      value: 'lightweight',
                      child: Text(ht('轻量', 'Lightweight')),
                    ),
                    DropdownMenuItem(
                      value: 'full',
                      enabled: learning['independentConfigured'] == true,
                      child: Text(ht('完整', 'Full')),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) update(() => mode = v);
                  },
                ),
                if (learning['independentConfigured'] != true)
                  Text(
                    ht(
                      '完整模式需要已核实独立模型、凭据及禁用宿主回退。请先在原生 MemOS 配置中完成。',
                      'Full mode requires a verified independent model/credential and no Host fallback. Set up native MemOS first.',
                    ),
                  ),
                if (canChangeModel)
                  TextFormField(
                    initialValue: oldModel,
                    onChanged: (value) => update(() => modelText = value),
                    decoration: InputDecoration(
                      labelText: ht('独立记忆模型', 'Independent memory model'),
                    ),
                  ),
                if (hasEvolution && mode == 'full') ...[
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(
                      ht('从已核验任务自主学习技能', 'Learn skills from verified tasks'),
                    ),
                    value: evolve,
                    onChanged: (v) => update(() => evolve = v),
                    subtitle: Text(
                      ht(
                        '只在真实任务结果通过机械核验后进入反思与技能学习。普通记忆保留。',
                        'Only mechanically verified task results enter skill evolution. Basic memory remains.',
                      ),
                    ),
                  ),
                  if (evolve) ...[
                    TextFormField(
                      initialValue: calls,
                      keyboardType: TextInputType.number,
                      onChanged: (v) => update(() => calls = v),
                      decoration: InputDecoration(
                        labelText: ht(
                          '每日学习请求上限（1–1000）',
                          'Daily learning requests (1–1000)',
                        ),
                      ),
                    ),
                    TextFormField(
                      initialValue: tokens,
                      keyboardType: TextInputType.number,
                      onChanged: (v) => update(() => tokens = v),
                      decoration: InputDecoration(
                        labelText: ht(
                          '每日保守 Token 预算',
                          'Daily conservative token budget',
                        ),
                      ),
                    ),
                    Text(
                      ht(
                        '限额仅约束新增反思与技能演化，重试也计数；基础摘要和回忆仍使用原记忆模型。不是实际账单。',
                        'Limits cover extra reflection and skill evolution, including retries. Basic summaries and recall still use the memory model. Not a billing estimate.',
                      ),
                    ),
                  ],
                ],
                if (mode == 'full' || modelText.trim() != oldModel)
                  CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    value: quota,
                    onChanged: (v) => update(() => quota = v == true),
                    title: Text(
                      ht(
                        '我确认此独立模型已设置免费或硬额度，宿主不会替我验证实际余额。',
                        'I confirm free or hard quota for this model. The Host cannot verify billing.',
                      ),
                    ),
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(c),
              child: Text(ht('取消', 'Cancel')),
            ),
            FilledButton(
              onPressed:
                  (mode == 'full' || modelText.trim() != oldModel) && !quota
                  ? null
                  : () {
                      if (canChangeModel && modelText.trim().isEmpty) return;
                      final cLimit = int.tryParse(calls),
                          tLimit = int.tryParse(tokens);
                      if (hasEvolution &&
                          (cLimit == null ||
                              cLimit < 1 ||
                              cLimit > 1000 ||
                              tLimit == null ||
                              tLimit < 10000 ||
                              tLimit > 10000000))
                        return;
                      Navigator.pop(c, {
                        'action': 'memory.learning.update',
                        'requestId': hubRequestId(),
                        'expectedVersion': learning['version'],
                        'mode': mode,
                        'confirm': true,
                        'quotaConfirmed': quota,
                        if (hasEvolution)
                          'evolution': {
                            'enabled': mode == 'full' && evolve,
                            'maxCallsPerDay': cLimit!,
                            'maxTokensPerDay': tLimit!,
                          },
                        if (canChangeModel && modelText.trim() != oldModel)
                          'model': modelText.trim(),
                      });
                    },
              child: Text(ht('保存配置', 'Save configuration')),
            ),
          ],
        ),
      ),
    );
    if (result == null || !current(g)) return;
    setState(() => changing = true);
    try {
      final readback = await api.memoryAction(result);
      if (!current(g)) return;
      if (readback['configurationSaved'] != true ||
          readback['restartRequired'] != true) {
        throw const PetHubActionError('configuration-not-verified');
      }
      notice(
        ht(
          '原生配置已回读保存；需重启 MemOS 后才可能生效。',
          'Configuration saved and verified; MemOS restart required.',
        ),
      );
    } catch (e) {
      if (current(g)) notice(actionMessage(e));
    } finally {
      if (mounted) {
        setState(() => changing = false);
        await refresh();
      }
    }
  }

  Future<void> openLearnedSkills() async {
    if (!hostCurrent() || changing) return;
    await showDialog<void>(
      context: context,
      builder: (c) => _LearnedSkillDialog(host: api, stillCurrent: hostCurrent),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = hubMap(hubMap(persona?.value?['data'])['persona']);
    final mem = hubMap(overview?.value?['data']);
    final status = hubMap(mem['status']);
    final learning = hubMap(mem['learning']);
    final listOk =
        memory?.value?['status'] == 'ok' &&
        hubMap(memory?.value?['data'])['listLoaded'] == true;
    final namespace = hubMap(status['namespace']);
    return ListView(
      // Keep the final memory reachable above the transient status snackbar.
      padding: const EdgeInsets.only(bottom: 80),
      children: [
        HubSectionTitle(
          ht('记忆管理与宿主规则', 'Memory management & owner rules'),
          ht(
            '当前运行人格与原生运行记录（只读）',
            'Active persona and native run traces (read-only)',
          ),
          action: hubRefresh(busy || changing ? null : refresh),
        ),
        if (busy || changing || pageBusy) const LinearProgressIndicator(),
        if (persona == null)
          hubLoading()
        else if (p.isEmpty)
          HubMessage(
            ht('宿主当前人格无法读取。', 'Active Host persona unavailable.'),
            error: true,
            retry: refresh,
          )
        else
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ExpansionTile(
              leading: const Icon(Icons.fingerprint),
              title: Text(hubString(p['name']) ?? ht('运行人格', 'Active persona')),
              subtitle: Text(
                '${p['id'] ?? '—'} · ${p['version'] ?? '—'}\n${p['confirmation'] == 'owner-confirmed'
                    ? ht('主人已确认版本', 'Owner-confirmed version')
                    : p['confirmation'] == 'source-pending'
                    ? ht('兼容版本 · 原始人格卡待核', 'Compatibility version · original card pending')
                    : ht('确认状态未提供', 'Confirmation not provided')}',
              ),
              children: [
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: SelectableText(
                    hubString(p['identity']) ??
                        ht('宿主未提供人格正文。', 'Host did not supply identity text.'),
                  ),
                ),
              ],
            ),
          ),
        Card(
          margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
          child: ListTile(
            leading: const Icon(Icons.rule_folder_outlined),
            title: Text(ht('主人规则与权限', 'Owner rules & permissions')),
            subtitle: Text(ht('读取或调整真实宿主规则', 'Manage actual Host policy')),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => push(const OwnerPolicyPage()),
          ),
        ),
        HubSectionTitle(
          ht('MemOS 运行记忆记录', 'MemOS run memory records'),
          ht(
            '原生会话和任务记录，不等于主人长期记忆',
            'Native task/conversation traces, not durable owner memory',
          ),
        ),
        if (overview?.failed == true || status.isEmpty && overview != null)
          HubMessage(
            ht('记忆概览不可读取。', 'Memory overview unavailable.'),
            error: true,
            retry: refresh,
          )
        else if (status.isNotEmpty)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.psychology_outlined),
              title: Text(
                status['state'] == 'healthy'
                    ? ht('记忆服务正常', 'Memory service healthy')
                    : ht('记忆服务状态未完全核实', 'Memory service not fully verified'),
              ),
              subtitle: Text(
                '${ht('记忆主体', 'Subject')}: ${namespace['profileLabel'] ?? namespace['profileId'] ?? '—'}\n${ht('版本', 'Version')}: ${status['version'] ?? '—'}',
              ),
            ),
          ),
        if (learning['available'] == true)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.tune),
              title: Text(ht('学习方式与独立模型', 'Learning mode & independent model')),
              subtitle: Text(
                '${learning['mode'] == 'full' ? ht('完整模式', 'Full mode') : ht('轻量模式', 'Lightweight')} · ${learning['model'] ?? ht('未配置', 'Not configured')}\n${ht('配置值；实际运行需核实', 'Saved configuration; runtime application not proven')}',
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: changing || learning['canEditMode'] != true
                  ? null
                  : () => unawaited(editLearning(learning)),
            ),
          )
        else if (overview != null)
          HubMessage(
            ht('原生学习配置不可读取；不会使用假设置。', 'Native learning settings unavailable.'),
            icon: Icons.tune,
          ),
        if (hubMap(learning['evolution']).isNotEmpty)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              leading: const Icon(Icons.school_outlined),
              title: Text(ht('自主学习技能与证据', 'Learned skills and evidence')),
              subtitle: Text(
                ht(
                  '真实原生版本、支持任务、试用、每日学习限额。不同于预置技能。',
                  'Native versions, independent support, trials and daily learning budget. Separate from built-in skills.',
                ),
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: changing ? null : openLearnedSkills,
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
          child: TextField(
            controller: query,
            textInputAction: TextInputAction.search,
            maxLength: 200,
            onSubmitted: (_) => unawaited(search()),
            decoration: InputDecoration(
              counterText: '',
              labelText: ht('查找运行记录', 'Search run records'),
              prefixIcon: const Icon(Icons.search),
              suffixIcon: IconButton(
                icon: const Icon(Icons.arrow_forward),
                tooltip: ht('查找', 'Search'),
                onPressed: busy || pageBusy || changing
                    ? null
                    : () => unawaited(search()),
              ),
              border: const OutlineInputBorder(),
            ),
          ),
        ),
        if (pageError != null)
          HubMessage(pageError!, error: true, retry: () => unawaited(search())),
        if (memory != null && !listOk)
          HubMessage(
            ht(
              '当前无法确认记忆列表，不能判断记忆是否为空。',
              'Memory list unavailable; absence cannot be confirmed.',
            ),
            error: true,
            retry: refresh,
          ),
        if (listOk)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 4),
            child: Text(
              ht(
                '已读取 ${entries.length} 条 · 总数 ${hubMap(memory?.value?['data'])['total'] ?? '未知'}',
                'Loaded ${entries.length} · total ${hubMap(memory?.value?['data'])['total'] ?? 'unknown'}',
              ),
              style: Theme.of(context).textTheme.labelMedium,
            ),
          ),
        if (listOk && entries.isEmpty)
          HubMessage(
            ht('当前主体没有符合条件的记忆。', 'No matching memories for this subject.'),
            icon: Icons.book_outlined,
          ),
        for (final entry in entries)
          Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: ListTile(
              key: ValueKey('hub-memory-${entry['id']}'),
              leading: const Icon(Icons.bookmark_border),
              title: Text(
                hubString(entry['summary']) ?? ht('无摘要', 'No summary'),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
              ),
              subtitle: Text(hubWhen(hubDate(entry['ts']))),
              trailing: const Icon(Icons.chevron_right),
              onTap: changing ? null : () => unawaited(detail(entry)),
            ),
          ),
        if (next != null)
          TextButton(
            onPressed: busy || pageBusy || changing
                ? null
                : () => unawaited(search(more: true)),
            child: Text(ht('加载更多记忆', 'Load more memories')),
          ),
      ],
    );
  }
}

/// Read the native owner-scoped learning projection on demand; no shadow
/// skill catalog or synthetic "trained" badge. All changes are explicit CAS.
class _LearnedSkillDialog extends StatefulWidget {
  const _LearnedSkillDialog({required this.host, required this.stillCurrent});
  final PetHubHost host;
  final bool Function() stillCurrent;
  @override
  State<_LearnedSkillDialog> createState() => _LearnedSkillDialogState();
}

class _LearnedSkillDialogState extends State<_LearnedSkillDialog> {
  HubMap? value;
  bool busy = true;
  String? error;
  static const route = '/dsh-go/v1/zy/skill-learning';

  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  Future<void> load() async {
    try {
      final result = await widget.host.read(route);
      if (!widget.stillCurrent() ||
          result['ok'] != true ||
          result['items'] is! List) {
        throw const FormatException('native skill state unknown');
      }
      if (mounted)
        setState(() {
          value = result;
          busy = false;
          error = null;
        });
    } catch (_) {
      if (mounted)
        setState(() {
          value = null;
          busy = false;
          error = ht(
            '技能状态未能核实，请刷新。',
            'Could not verify native skills. Refresh.',
          );
        });
    }
  }

  Future<void> change(
    HubMap item,
    String action, {
    String? name,
    String? guide,
  }) async {
    if (busy || !widget.stillCurrent()) return;
    if (await showDialog<bool>(
              context: context,
              builder: (c) => AlertDialog(
                scrollable: true,
                title: Text(ht('确认技能变更', 'Confirm skill change')),
                content: Text(
                  '${item['name']} · v${item['version']}\n${ht('变更保留旧试用记录；停用可恢复。技能不会增加工具权限。', 'Previous trials are retained. Archive is reversible. Skills never grant permissions.')}',
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(c, false),
                    child: Text(ht('取消', 'Cancel')),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.pop(c, true),
                    child: Text(ht('确认', 'Confirm')),
                  ),
                ],
              ),
            ) !=
            true ||
        !mounted ||
        !widget.stillCurrent())
      return;
    setState(() => busy = true);
    try {
      final response = await widget.host.connection.postJson(route, {
        'id': item['id'],
        'expectedRevision': item['revision'],
        'action': action,
        'confirm': true,
        if (name != null) 'name': name,
        if (guide != null) 'guide': guide,
      });
      final reply = hubMap(jsonDecode(utf8.decode(response.body)));
      final saved = hubMap(reply['item']);
      if (response.statusCode != 200 ||
          reply['ok'] != true ||
          saved['id'] != item['id'] ||
          hubString(saved['revision']) == null ||
          saved['revision'] == item['revision']) {
        throw const FormatException('not verified');
      }
      if (!mounted) return;
      await load(); // exact owner readback, no optimistic success
      if (!hubMaps(value?['items']).any(
        (v) => v['id'] == saved['id'] && v['revision'] == saved['revision'],
      )) {
        throw const FormatException('not verified');
      }
    } catch (_) {
      if (mounted) {
        await load();
        if (mounted)
          setState(
            () => error = ht(
              '变更未确认，请核对当前版本。',
              'Change not confirmed. Check current version.',
            ),
          );
      }
    }
  }

  Future<void> edit(HubMap item) async {
    var name = hubString(item['name']) ?? '',
        guide = hubString(item['guide']) ?? '';
    final accepted = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        scrollable: true,
        title: Text(ht('修改技能说明', 'Edit skill guide')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextFormField(
              initialValue: name,
              maxLength: 128,
              onChanged: (s) => name = s,
              decoration: InputDecoration(labelText: ht('名称', 'Name')),
            ),
            TextFormField(
              initialValue: guide,
              maxLength: 6000,
              minLines: 3,
              maxLines: 8,
              onChanged: (s) => guide = s,
              decoration: InputDecoration(
                labelText: ht('使用说明（需重新试用）', 'Guide (requires new trials)'),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c, false),
            child: Text(ht('取消', 'Cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, true),
            child: Text(ht('下一步', 'Continue')),
          ),
        ],
      ),
    );
    if (accepted == true &&
        mounted &&
        name.trim().isNotEmpty &&
        guide.trim().isNotEmpty) {
      await change(item, 'edit', name: name.trim(), guide: guide.trim());
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = hubMap(value?['runtime']), items = hubMaps(value?['items']);
    final limits = hubMap(state['limits']);
    final status = switch (state['state']) {
      'ready' => ht('学习可用 · 等待可信任务', 'Ready for verified tasks'),
      'learning-daily-budget-exhausted' => ht(
        '今日学习限额已用完',
        'Daily evolution budget exhausted',
      ),
      'learning-not-authorized' => ht(
        '学习未授权或尚未生效',
        'Evolution not authorized or not applied',
      ),
      'learning-disabled-or-route-changed' => ht(
        '学习已暂停或模型路线变更',
        'Evolution stopped or route changed',
      ),
      _ => ht('运行状态未核实', 'Runtime state unverified'),
    };
    return AlertDialog(
      scrollable: true,
      title: Text(ht('自主学习技能', 'Learned skills')),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (busy) const LinearProgressIndicator(),
          if (error != null) Text(error!),
          if (value != null) ...[
            Text(status),
            Text(
              '${ht('本日实际学习请求', 'Learning requests today')}: ${state['physicalRequests'] ?? '—'}/${limits['maxCalls'] ?? '—'}',
            ),
            Text(
              '${ht('保守预算', 'Reserved token allowance')}: ${state['reservedTokens'] ?? '—'}/${limits['maxTokens'] ?? '—'}',
            ),
            Text(
              '${ht('供应商已回报 Token', 'Provider-reported tokens')}: ${state['reportedTokens'] ?? '—'} · ${ht('用量未知请求', 'Unknown-usage requests')}: ${state['unknownUsage'] ?? '—'}',
            ),
            Text(
              ht(
                '仅学习链；基础记忆及实际费用另计。UTC 日界。',
                'Evolution only; basic memory and billing separate. UTC day.',
              ),
            ),
            const Divider(),
            if (items.isEmpty)
              Text(
                ht('没有可展示的原生自主学习技能。', 'No native learned skills to display.'),
              ),
            for (final item in items)
              ExpansionTile(
                tilePadding: EdgeInsets.zero,
                title: Text(hubString(item['name']) ?? '—'),
                subtitle: Text(
                  'v${item['version']} · ${switch (item['status']) {
                    'active' => ht('已验证试用', 'Trial validated'),
                    'candidate' => ht('候选待试用', 'Candidate'),
                    'archived' => ht('已停用', 'Archived'),
                    _ => ht('状态未知', 'Unknown'),
                  }}\n${ht('支持任务', 'Support')}: ${item['support']} · ${ht('试用通过', 'Passed trials')}: ${item['trialsPassed']}/${item['trialsAttempted']}',
                ),
                children: [
                  SelectableText(hubString(item['guide']) ?? '—'),
                  Text(
                    '${ht('依据策略', 'Source policies')}: ${(item['sourcePolicyIds'] as List? ?? []).join(', ')}',
                  ),
                  if (item['reusable'] != true)
                    Text(
                      ht(
                        '来源不可用于当前自动复用。',
                        'Source not eligible for automated reuse.',
                      ),
                    ),
                  Wrap(
                    children: [
                      TextButton(
                        onPressed: busy ? null : () => edit(item),
                        child: Text(ht('修改', 'Edit')),
                      ),
                      TextButton(
                        onPressed: busy
                            ? null
                            : () => change(
                                item,
                                item['status'] == 'archived'
                                    ? 'restore'
                                    : 'archive',
                              ),
                        child: Text(
                          item['status'] == 'archived'
                              ? ht('恢复候选', 'Restore candidate')
                              : ht('停用', 'Archive'),
                        ),
                      ),
                      if (item['hasPrevious'] == true)
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => change(item, 'rollback'),
                          child: Text(ht('撤回上次修改', 'Roll back edit')),
                        ),
                    ],
                  ),
                ],
              ),
          ],
        ],
      ),
      actions: [
        TextButton(
          onPressed: busy
              ? null
              : () {
                  setState(() => busy = true);
                  unawaited(load());
                },
          child: Text(ht('刷新', 'Refresh')),
        ),
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(ht('关闭', 'Close')),
        ),
      ],
    );
  }
}
