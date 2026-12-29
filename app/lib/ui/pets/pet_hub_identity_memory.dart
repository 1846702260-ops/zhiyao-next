import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/hosts_state.dart';
import '../../state/connection_state.dart';
import 'pet_hub_data.dart';
import 'pet_hub_identity_api.dart';
import 'pet_hub_identity_common.dart';
import 'pet_hub_tabs.dart';

class HubCuratedMemoryPage extends HubHostTab {
  const HubCuratedMemoryPage({super.key, required super.client, required super.boundHost, this.durable = false});
  final bool durable;
  @override
  ConsumerState<HubCuratedMemoryPage> createState() => _CuratedMemoryState();
}

class _CuratedMemoryState extends IdentityBoundState<HubCuratedMemoryPage> {
  String category = 'all', currentQuery = '';
  final query = TextEditingController();
  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  List<HubMap> entries = [];
  List<String> markdownPages = [];
  String? next, error;
  Object? updatedAt;
  bool hasResult = false;
  int serial = 0;
  @override
  void initState() {
    super.initState();
    unawaited(refresh());
  }

  Future<void> refresh({bool more = false, String? select}) async {
    if (saving || !hostCurrent() || generation == null || (more && (next == null || loading))) return;
    final g = generation, ticket = ++serial;
    final requested = select ?? category, cursor = more ? next : null;
    final q = widget.durable ? (more ? currentQuery : query.text.trim()) : '';
    final clear =
        !more && (!hasResult || requested != category || q != currentQuery || !identical(g, loadedGeneration));
    setState(() {
      loading = true;
      error = null;
      category = requested;
      currentQuery = q;
      if (clear) {
        entries = [];
        markdownPages = [];
        next = null;
        hasResult = false;
        updatedAt = null;
      }
    });
    try {
      final result = await identity.memories(category: requested, cursor: cursor, durable: widget.durable, query: q);
      if (!current(g) || ticket != serial) return;
      setState(() {
        final byId = {
          if (more)
            for (final row in entries) row['id']: row,
        };
        for (final row in hubMaps(result['entries'])) {
          byId[row['id']] = row;
        }
        entries = byId.values.toList(growable: false);
        markdownPages = [if (more) ...markdownPages, result['markdown'] as String];
        next = hubString(result['nextCursor']);
        updatedAt = result['updatedAt'];
        hasResult = true;
        loadedGeneration = g;
      });
    } catch (e) {
      if (current(g) && ticket == serial) {
        setState(() {
          error = identityError(e);
          loadedGeneration = g;
          if (!more) {
            entries = [];
            markdownPages = [];
            next = null;
            hasResult = false;
            updatedAt = null;
          }
        });
      }
    } finally {
      if (mounted && ticket == serial) setState(() => loading = false);
    }
  }

  Future<void> change(HubMap entry, {required bool forget}) async {
    if (saving || loading || !dataCurrent) return;
    final g = generation, id = hubString(entry['id']), version = entry['version'];
    String? text, chosenCategory;
    if (id == null || !validHubRevision(version)) return;
    if (forget) {
      final yes = await confirmIdentity(
        context,
        ht('忘记这条长期记忆？', 'Forget this memory?'),
        ht(
          '永久遗忘此精确版本（${entry['version']}），不可直接撤销。原始聊天仍保留。\n\n${entry['text']}',
          'Permanently forget this exact version (${entry['version']}). Cannot undo directly; original chat remains.\n\n${entry['text']}',
        ),
        action: ht('确认遗忘', 'Confirm forget'),
      );
      if (!yes) return;
    } else if (entry['category'] == 'uncategorized') {
      chosenCategory = await showDialog<String>(
        context: context,
        builder: (c) => SimpleDialog(
          title: Text(ht('明确这条记忆的类别', 'Select this memory category')),
          children: [
            Padding(padding: const EdgeInsets.all(16), child: SelectableText(entry['text'] as String)),
            for (final kind in memoryCategories.skip(1))
              SimpleDialogOption(onPressed: () => Navigator.pop(c, kind), child: Text(memoryCategoryLabel(kind))),
          ],
        ),
      );
      if (chosenCategory == null) return;
      text = entry['text'] as String;
    } else {
      var draft = entry['text'] as String;
      text = await showDialog<String>(
        context: context,
        builder: (c) => StatefulBuilder(
          builder: (c, setDialog) => AlertDialog(
            title: Text(ht('编辑精选记忆', 'Edit curated memory')),
            content: SingleChildScrollView(
              child: TextFormField(
                key: const ValueKey('identity-memory-edit-input'),
                initialValue: draft,
                onChanged: (v) => setDialog(() => draft = v),
                maxLength: 140,
                maxLengthEnforcement: MaxLengthEnforcement.none,
                minLines: 3,
                maxLines: 9,
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.of(c).pop(), child: Text(ht('取消', 'Cancel'))),
              FilledButton(
                key: const ValueKey('identity-memory-edit-save'),
                onPressed: draft.trim().length < 3 || draft.trim().length > 140 || draft.trim() == entry['text']
                    ? null
                    : () => Navigator.of(c).pop(draft.trim()),
                child: Text(ht('保存修改', 'Save edit')),
              ),
            ],
          ),
        ),
      );
      if (text == null) return;
    }
    if (!mounted || !current(g) || !dataCurrent) return;
    setState(() => saving = true);
    String? failed;
    try {
      final body = <String, Object?>{
        'action': forget ? 'entry.forget' : 'entry.update',
        'id': id,
        'expectedVersion': version,
        'confirm': true,
        if (widget.durable) 'view': 'durable',
        if (!forget) 'text': text,
        'category': ?chosenCategory,
      };
      final receipt = await identity.memoryAction(body);
      if (!current(g)) return;
      if (forget) {
        setState(() => entries = entries.where((r) => r['id'] != receipt['deletedId']).toList());
      } else {
        final changed = hubMap(receipt['entry']);
        setState(() => entries = entries.map((r) => r['id'] == id ? changed : r).toList());
      }
      notice(
        forget ? ht('原生 MemOS 已确认遗忘。', 'Verified native forget.') : ht('原生 MemOS 已确认修改。', 'Verified native update.'),
      );
    } catch (e) {
      if (current(g)) {
        failed = identityError(e);
        notice(failed);
      }
    } finally {
      if (mounted) {
        setState(() => saving = false);
        await refresh();
        if (current(g) && failed != null && mounted) {
          setState(() => error = failed);
          if (!forget && text != null) {
            await showDialog<void>(
              context: context,
              builder: (c) => AlertDialog(
                title: Text(ht('修改未获核实', 'Edit not verified')),
                content: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(failed!),
                      const SizedBox(height: 12),
                      Text(ht('未确认的草稿（可复制）', 'Unverified draft (copyable)')),
                      SelectableText(text!),
                    ],
                  ),
                ),
                actions: [TextButton(onPressed: () => Navigator.of(c).pop(), child: Text(ht('关闭', 'Close')))],
              ),
            );
          }
        }
      }
    }
  }

  Future<void> detail(HubMap row) async {
    final g = generation, id = hubString(row['id']);
    if (id == null || !dataCurrent || loading || saving) return;
    try {
      final entry = await identity.durableDetail(id);
      if (!mounted || !current(g)) return;
      final choice = await showModalBottomSheet<String>(
        context: context,
        useSafeArea: true,
        isScrollControlled: true,
        builder: (c) => StreamBuilder<DshConnectionState>(
          stream: client.mux.states,
          initialData: client.mux.state,
          builder: (c, state) => Consumer(
            builder: (c, sheetRef, _) {
              sheetRef.watch(activeHostProvider);
              sheetRef.watch(activeConnectionProvider.select((value) => value.asData?.value?.client));
              // The previously loaded private text must not remain exposed on a
              // retained modal after the owner Host or session generation moves.
              if (!current(g) || state.data != DshConnectionState.connected) {
                return Padding(padding: const EdgeInsets.all(20), child: unavailable);
              }
              return DraggableScrollableSheet(
                expand: false,
                initialChildSize: .65,
                maxChildSize: .93,
                builder: (c, scroll) => ListView(
                  controller: scroll,
                  padding: const EdgeInsets.all(20),
                  children: [
                    Text(memoryCategoryLabel(entry['category'] as String), style: Theme.of(c).textTheme.titleLarge),
                    const SizedBox(height: 8),
                    SelectableText(entry['text'] as String),
                    const SizedBox(height: 12),
                    Text(sourceLabel(entry)),
                    Text(ht('当前版本：${entry['version']}', 'Current version: ${entry['version']}')),
                    OutlinedButton(
                      onPressed: () => Navigator.pop(c, 'edit'),
                      child: Text(entry['category'] == 'uncategorized' ? ht('确认分类', 'Classify') : ht('编辑', 'Edit')),
                    ),
                    TextButton(
                      onPressed: () => Navigator.pop(c, 'forget'),
                      child: Text(ht('永久遗忘', 'Forget permanently')),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
      );
      if (!mounted || !current(g) || choice == null) return;
      await change(entry, forget: choice == 'forget');
    } catch (e) {
      if (mounted && current(g)) notice(identityError(e));
    }
  }

  Future<void> document() async {
    final g = generation;
    if (!dataCurrent || !hasResult) return;
    await push(
      _MemoryDocumentPage(
        client: client,
        boundHost: widget.boundHost,
        initialGeneration: g,
        markdown: markdownPages.join('\n\n'),
        partial: next != null,
        loaded: entries.length,
      ),
    );
  }

  String sourceLabel(HubMap entry) {
    final s = hubMap(entry['source']);
    final k = hubString(s['kind']);
    final label = switch (k) {
      'owner' || 'user' || 'owner-message' => ht('主人原话', 'Owner statement'),
      'native-memos' => ht('原生记忆', 'Native memory'),
      'manual-owner' || 'owner-ui' => ht('主人修改', 'Owner edit'),
      _ => ht('宿主记录来源', 'Recorded source'),
    };
    final time = identityTimestamp(entry['updatedAt'] ?? entry['observedAt']);
    final reliability = switch (entry['reliability']) {
      'owner-exact' => ht('主人原始表达', 'Exact owner wording'),
      'owner-confirmed' => ht('主人确认', 'Owner-confirmed'),
      _ => ht('可靠度待核实', 'Reliability unverified'),
    };
    return '$label · $reliability · $time';
  }

  @override
  Widget build(BuildContext context) {
    final connected = watchOwner(reload: refresh), show = connected && dataCurrent && hasResult;
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.durable ? ht('全部长期记忆', 'All durable memories') : ht('记忆 · MEMORY.md', 'Memory · MEMORY.md')),
        actions: [
          IconButton(
            tooltip: ht('刷新宿主', 'Refresh Host'),
            icon: const Icon(Icons.refresh),
            onPressed: loading || saving ? null : () => unawaited(refresh()),
          ),
        ],
      ),
      body: !connected
          ? ListView(children: [unavailable])
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
              children: [
                Text(
                  widget.durable ? ht('主人长期记忆', 'Owner durable memories') : ht('长期精选记忆', 'Curated long-term memory'),
                  style: theme.textTheme.titleLarge,
                ),
                const SizedBox(height: 6),
                Text(
                  widget.durable
                      ? ht(
                          '仅列出有真实主人来源的耐久记忆，包括未分类条目；普通任务及会话运行记录不算长期记忆。',
                          'Only durable memories with verified owner sources, including uncategorized entries; excludes ordinary task and conversation traces.',
                        )
                      : ht(
                          '从当前宿主的真实 MemOS 精选记录读取。事实、偏好和约定按条修改；Markdown 是同一记录的文档视图，不是另一个记忆库。',
                          'Read curated facts, preferences and commitments from real native MemOS. Edit individual records; Markdown is a view of the same store.',
                        ),
                  style: theme.textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
                if (widget.durable)
                  TextField(
                    key: const ValueKey('identity-durable-search'),
                    controller: query,
                    maxLength: 200,
                    textInputAction: TextInputAction.search,
                    onSubmitted: (_) => unawaited(refresh()),
                    decoration: InputDecoration(
                      counterText: '',
                      prefixIcon: const Icon(Icons.search),
                      labelText: ht('搜索全部主人长期记忆', 'Search all durable memories'),
                      suffixIcon: IconButton(
                        onPressed: loading || saving ? null : () => unawaited(refresh()),
                        icon: const Icon(Icons.arrow_forward),
                      ),
                    ),
                  ),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    for (final c in widget.durable ? durableMemoryCategories : memoryCategories)
                      ChoiceChip(
                        key: ValueKey('identity-memory-category-$c'),
                        label: Text(memoryCategoryLabel(c)),
                        selected: category == c,
                        onSelected: saving ? null : (_) => unawaited(refresh(select: c)),
                      ),
                  ],
                ),
                if (loading || saving) const LinearProgressIndicator(),
                if (error != null) HubMessage(error!, error: true, retry: saving ? null : refresh),
                if (show) ...[
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${ht('已读取', 'Loaded')} ${entries.length} ${ht('条', 'entries')} · ${identityTimestamp(updatedAt)}',
                          style: theme.textTheme.bodySmall,
                        ),
                      ),
                      if (!widget.durable)
                        TextButton.icon(
                          key: const ValueKey('identity-memory-markdown'),
                          onPressed: document,
                          icon: const Icon(Icons.description_outlined, size: 18),
                          label: Text(ht('查看原文', 'Markdown')),
                        ),
                    ],
                  ),
                  if (entries.isEmpty && next == null)
                    HubMessage(
                      widget.durable
                          ? ht('当前查询没有符合条件的长期记忆。', 'No matching durable memories.')
                          : ht('当前分类没有符合条件的精选记忆。', 'No curated memories in this category.'),
                      icon: Icons.inbox_outlined,
                    ),
                  for (final entry in entries)
                    if (widget.durable)
                      Card(
                        key: ValueKey('identity-durable-${entry['id']}'),
                        child: ListTile(
                          title: Text(entry['text'] as String, maxLines: 3, overflow: TextOverflow.ellipsis),
                          subtitle: Text('${memoryCategoryLabel(entry['category'] as String)} · ${sourceLabel(entry)}'),
                          trailing: const Icon(Icons.chevron_right),
                          onTap: loading || saving ? null : () => unawaited(detail(entry)),
                        ),
                      )
                    else
                      Card(
                        key: ValueKey('identity-curated-${entry['id']}'),
                        margin: const EdgeInsets.symmetric(vertical: 6),
                        elevation: 0,
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(memoryCategoryLabel(entry['category'] as String), style: theme.textTheme.titleSmall),
                              const SizedBox(height: 5),
                              SelectableText(entry['text'] as String),
                              const SizedBox(height: 8),
                              Text(sourceLabel(entry), style: theme.textTheme.bodySmall),
                              if (entry['category'] == 'commitment' && entry['state'] != null)
                                Text(switch (entry['state']) {
                                  'open' => ht('待完成约定', 'Open commitment'),
                                  'resolved' => ht('已解决', 'Resolved'),
                                  'declined' => ht('已拒绝', 'Declined'),
                                  _ => ht('状态未核实', 'State unverified'),
                                }, style: theme.textTheme.bodySmall),
                              Row(
                                mainAxisAlignment: MainAxisAlignment.end,
                                children: [
                                  TextButton.icon(
                                    onPressed: saving || loading ? null : () => unawaited(change(entry, forget: false)),
                                    icon: const Icon(Icons.edit_outlined, size: 17),
                                    label: Text(ht('编辑', 'Edit')),
                                  ),
                                  TextButton(
                                    onPressed: saving || loading ? null : () => unawaited(change(entry, forget: true)),
                                    child: Text(ht('遗忘', 'Forget')),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                  if (next != null)
                    OutlinedButton(
                      key: const ValueKey('identity-memory-more'),
                      onPressed: loading || saving ? null : () => unawaited(refresh(more: true)),
                      child: Text(ht('加载更多', 'Load more')),
                    ),
                ],
              ],
            ),
    );
  }
}

class _MemoryDocumentPage extends HubHostTab {
  const _MemoryDocumentPage({
    required super.client,
    required super.boundHost,
    required this.markdown,
    required this.partial,
    required this.loaded,
    required this.initialGeneration,
  });
  final String markdown;
  final bool partial;
  final int loaded;
  final MuxGeneration? initialGeneration;
  @override
  ConsumerState<_MemoryDocumentPage> createState() => _MemoryDocumentState();
}

class _MemoryDocumentState extends IdentityBoundState<_MemoryDocumentPage> {
  @override
  Widget build(BuildContext context) {
    final connected = watchOwner(
      reload: () async {
        loadedGeneration = generation;
      },
    );
    final valid = connected && current(widget.initialGeneration);
    return Scaffold(
      appBar: AppBar(title: const Text('MEMORY.md')),
      body: !valid
          ? ListView(children: [unavailable])
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(
                  widget.partial
                      ? ht(
                          '此文档包含当前已加载的精选条目；返回列表可继续加载。',
                          'This document contains the loaded curated records. Return to load more.',
                        )
                      : ht(
                          '当前核实的精选记忆原文。返回列表逐条编辑，修改将写回真实MemOS。',
                          'Verified curated-memory source. Edit individual records in the list; changes update native MemOS.',
                        ),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
                IdentityMarkdown(text: widget.markdown),
              ],
            ),
    );
  }
}
