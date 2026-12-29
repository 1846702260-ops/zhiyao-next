import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/owner_policy_page.dart';
import 'pet_hub_data.dart';
import 'pet_hub_tabs.dart';

class HubMemoryManagementTab extends HubHostTab {
  const HubMemoryManagementTab({super.key, required super.client, required super.boundHost});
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
    final c = HubRead.capture(() => api.memory(query: {'list': '1', 'limit': '30', 'q': q}));
    final results = (await a, await b, await c);
    if (!mounted) return;
    setState(() {
      busy = false;
      if (!hostCurrent() || generation == null || (g != null && !identical(generation, g))) {
        persona = overview = memory = const HubRead(null, failed: true);
        entries = [];
        next = null;
      } else {
        persona = results.$1;
        overview = results.$2;
        memory = results.$3;
        currentQuery = q;
        final data = hubMap(memory?.value?['data']);
        entries = memory?.value?['status'] == 'ok' && data['listLoaded'] == true ? hubMaps(data['entries']) : [];
        next = memory?.value?['status'] == 'ok' ? hubString(data['nextCursor']) : null;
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
      () => api.memory(query: {'list': '1', 'limit': '30', 'q': q, 'offset': ?offset}),
    );
    if (!mounted) return;
    setState(() {
      pageBusy = false;
      if (!current(g) || response.value?['status'] != 'ok' || hubMap(response.value?['data'])['listLoaded'] != true) {
        pageError = ht('记忆查询未成功，请刷新。', 'Memory query unsuccessful. Refresh.');
        if (!more) {
          memory = response;
          entries = [];
          next = null;
        }
        return;
      }
      final data = hubMap(response.value!['data']);
      final byId = {for (final row in more ? entries : <HubMap>[]) row['id']: row};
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
        'version-conflict' => ht('设置或记忆已变化。请刷新后再编辑。', 'Record changed; refresh before editing.'),
        'quota-confirmation-required' => ht('需要主人明确确认独立模型硬额度。', 'Owner must confirm independent model quota.'),
        'independent-route-unverified' || 'subject-verification-required' => ht(
          '宿主未核实当前独立模型和记忆主体，未确认写入。',
          'Independent model or memory subject is unverified.',
        ),
        'memory-auth-required' => ht('MemOS 尚未在宿主侧完成认证。', 'Host MemOS authentication required.'),
        _ => ht(
          '宿主未证实操作完成（${error.code}）。请刷新核对，不要重复提交。',
          'Host did not verify the action (${error.code}). Refresh before retrying.',
        ),
      };
    }
    return ht('操作结果未知，已停止。请刷新真实记录。', 'Outcome unknown. Refresh actual records.');
  }

  Future<void> changeMemory(HubMap entry, {required bool delete, String? newSummary}) async {
    final g = generation, id = hubString(entry['id']), version = hubString(entry['version']);
    if (!current(g) || changing || id == null || version == null) return;
    setState(() => changing = true);
    try {
      final readback = await api.memoryAction({
        'action': delete ? 'memory.delete' : 'memory.update',
        'requestId': hubRequestId(),
        'id': id,
        'expectedVersion': version,
        if (delete) 'confirm': true else 'patch': {'summary': newSummary},
      });
      if (!current(g)) return;
      if (delete) {
        if (readback['deleted'] != true || readback['id'] != id || hubMap(readback['readback'])['status'] != 404) {
          throw const PetHubActionError('delete-not-verified');
        }
        notice(ht('MemOS 已确认删除此记忆。', 'MemOS verified deletion.'));
      } else {
        if (hubMap(readback['entry'])['id'] != id) throw const PetHubActionError('entry-mismatch');
        notice(ht('MemOS 已确认保存修改。', 'MemOS verified the update.'));
      }
    } catch (e) {
      if (current(g)) notice(actionMessage(e));
    } finally {
      if (mounted) {
        setState(() => changing = false);
        await refresh();
      }
    }
  }

  Future<void> detail(HubMap row) async {
    final g = generation, id = hubString(row['id']);
    if (!current(g) || id == null || changing) return;
    final response = await HubRead.capture(() => api.memory(query: {'detail': id}));
    if (!mounted || !current(g)) return;
    final entry = hubMap(hubMap(response.value?['data'])['entry']);
    if (response.value?['status'] != 'ok' || entry['id'] != id || hubString(entry['version']) == null) {
      notice(ht('无法读取这条记忆的最新版本，请刷新。', 'Cannot read latest memory version. Refresh.'));
      return;
    }
    final choice = await showModalBottomSheet<String>(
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
            Text(ht('长期记忆', 'Long-term memory'), style: Theme.of(c).textTheme.titleLarge),
            const SizedBox(height: 4),
            Text(hubWhen(hubDate(entry['ts']))),
            const SizedBox(height: 12),
            SelectableText(hubString(entry['summary']) ?? ht('无摘要', 'No summary')),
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
                children: (entry['tags'] as List).whereType<String>().map((s) => Chip(label: Text(s))).toList(),
              ),
            ],
            const SizedBox(height: 16),
            Text(
              ht(
                '预览来自当前 MemOS 主体；修改摘要不会改动原始对话。',
                'Preview from current MemOS subject. Editing summary does not rewrite the original conversation.',
              ),
            ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: () => Navigator.of(c).pop('edit'),
              icon: const Icon(Icons.edit_outlined),
              label: Text(ht('编辑摘要', 'Edit summary')),
            ),
            TextButton.icon(
              onPressed: () => Navigator.of(c).pop('delete'),
              icon: Icon(Icons.delete_outline, color: Theme.of(c).colorScheme.error),
              label: Text(ht('删除这条长期记忆', 'Delete this memory'), style: TextStyle(color: Theme.of(c).colorScheme.error)),
            ),
          ],
        ),
      ),
    );
    if (!mounted || !current(g) || choice == null) return;
    if (choice == 'edit') {
      final previous = hubString(entry['summary']) ?? '';
      // Public REST supplies at most 400 characters. A truncated preview
      // cannot silently become the whole saved summary.
      final truncated = previous.endsWith('…') || previous.length >= 400;
      var replacement = truncated ? '' : previous;
      final result = await showDialog<String>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(ht('以新摘要替换旧摘要', 'Replace summary')),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (truncated)
                Text(
                  ht('原摘要可能已截断。请填写完整的新摘要；不会以截断预览覆盖原文。', 'Old preview may be truncated. Enter a complete new summary.'),
                ),
              TextFormField(
                initialValue: replacement,
                onChanged: (value) => replacement = value,
                maxLength: 4000,
                maxLines: 4,
                minLines: 2,
                decoration: InputDecoration(labelText: ht('新摘要', 'New summary')),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c), child: Text(ht('取消', 'Cancel'))),
            FilledButton(
              onPressed: () {
                final text = replacement.trim();
                if (text.isNotEmpty) Navigator.pop(c, text);
              },
              child: Text(ht('保存修改', 'Save')),
            ),
          ],
        ),
      );
      if (result != null && current(g)) await changeMemory(entry, delete: false, newSummary: result);
    } else if (choice == 'delete') {
      final confirm = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(ht('永久删除此长期记忆？', 'Permanently delete this memory?')),
          content: Text(
            ht(
              '仅删除选中的 MemOS 记忆条目。原始会话保留，此操作不可直接撤销。',
              'Deletes only this MemOS entry, not the original conversation. Cannot directly undo.',
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: Text(ht('取消', 'Cancel'))),
            FilledButton(
              onPressed: () => Navigator.pop(c, true),
              style: FilledButton.styleFrom(backgroundColor: Theme.of(c).colorScheme.error),
              child: Text(ht('确认删除', 'Delete')),
            ),
          ],
        ),
      );
      if (confirm == true && current(g)) await changeMemory(entry, delete: true);
    }
  }

  Future<void> editLearning(HubMap learning) async {
    final g = generation;
    if (!current(g) || changing || learning['canEditMode'] != true || hubString(learning['version']) == null) return;
    var mode = learning['mode'] == 'full' ? 'full' : 'lightweight';
    final oldModel = hubString(learning['model']) ?? '';
    var modelText = oldModel;
    bool quota = false;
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
                  decoration: InputDecoration(labelText: ht('学习模式', 'Learning mode')),
                  items: [
                    DropdownMenuItem(value: 'lightweight', child: Text(ht('轻量', 'Lightweight'))),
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
                    decoration: InputDecoration(labelText: ht('独立记忆模型', 'Independent memory model')),
                  ),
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
            TextButton(onPressed: () => Navigator.pop(c), child: Text(ht('取消', 'Cancel'))),
            FilledButton(
              onPressed: (mode == 'full' || modelText.trim() != oldModel) && !quota
                  ? null
                  : () {
                      if (canChangeModel && modelText.trim().isEmpty) return;
                      Navigator.pop(c, {
                        'action': 'memory.learning.update',
                        'requestId': hubRequestId(),
                        'expectedVersion': learning['version'],
                        'mode': mode,
                        'confirm': true,
                        'quotaConfirmed': quota,
                        if (canChangeModel && modelText.trim() != oldModel) 'model': modelText.trim(),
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
      if (readback['configurationSaved'] != true || readback['restartRequired'] != true) {
        throw const PetHubActionError('configuration-not-verified');
      }
      notice(ht('原生配置已回读保存；需重启 MemOS 后才可能生效。', 'Configuration saved and verified; MemOS restart required.'));
    } catch (e) {
      if (current(g)) notice(actionMessage(e));
    } finally {
      if (mounted) {
        setState(() => changing = false);
        await refresh();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = hubMap(hubMap(persona?.value?['data'])['persona']);
    final mem = hubMap(overview?.value?['data']);
    final status = hubMap(mem['status']);
    final learning = hubMap(mem['learning']);
    final listOk = memory?.value?['status'] == 'ok' && hubMap(memory?.value?['data'])['listLoaded'] == true;
    final namespace = hubMap(status['namespace']);
    return ListView(
      // Keep the final memory reachable above the transient status snackbar.
      padding: const EdgeInsets.only(bottom: 80),
      children: [
        HubSectionTitle(
          ht('记忆管理与宿主规则', 'Memory management & owner rules'),
          ht('当前运行人格与实际长期记忆', 'Active persona and actual long-term memory'),
          action: hubRefresh(busy || changing ? null : refresh),
        ),
        if (busy || changing || pageBusy) const LinearProgressIndicator(),
        if (persona == null)
          hubLoading()
        else if (p.isEmpty)
          HubMessage(ht('宿主当前人格无法读取。', 'Active Host persona unavailable.'), error: true, retry: refresh)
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
                    hubString(p['identity']) ?? ht('宿主未提供人格正文。', 'Host did not supply identity text.'),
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
          ht('MemOS 长期记忆', 'MemOS memory'),
          ht('从当前可信宿主直接读取，不使用旧共享记忆', 'Current trusted Host · no legacy shared memory'),
        ),
        if (overview?.failed == true || status.isEmpty && overview != null)
          HubMessage(ht('记忆概览不可读取。', 'Memory overview unavailable.'), error: true, retry: refresh)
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
              onTap: changing || learning['canEditMode'] != true ? null : () => unawaited(editLearning(learning)),
            ),
          )
        else if (overview != null)
          HubMessage(ht('原生学习配置不可读取；不会使用假设置。', 'Native learning settings unavailable.'), icon: Icons.tune),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
          child: TextField(
            controller: query,
            textInputAction: TextInputAction.search,
            maxLength: 200,
            onSubmitted: (_) => unawaited(search()),
            decoration: InputDecoration(
              counterText: '',
              labelText: ht('查找真实记忆', 'Search actual memories'),
              prefixIcon: const Icon(Icons.search),
              suffixIcon: IconButton(
                icon: const Icon(Icons.arrow_forward),
                tooltip: ht('查找', 'Search'),
                onPressed: busy || pageBusy || changing ? null : () => unawaited(search()),
              ),
              border: const OutlineInputBorder(),
            ),
          ),
        ),
        if (pageError != null) HubMessage(pageError!, error: true, retry: () => unawaited(search())),
        if (memory != null && !listOk)
          HubMessage(
            ht('当前无法确认记忆列表，不能判断记忆是否为空。', 'Memory list unavailable; absence cannot be confirmed.'),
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
          HubMessage(ht('当前主体没有符合条件的记忆。', 'No matching memories for this subject.'), icon: Icons.book_outlined),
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
            onPressed: busy || pageBusy || changing ? null : () => unawaited(search(more: true)),
            child: Text(ht('加载更多记忆', 'Load more memories')),
          ),
      ],
    );
  }
}
